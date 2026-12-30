from __future__ import annotations

import json
from typing import Any

import pytest

from app.prep.objective_builder import (
    MAX_EXPAND_MATERIAL_TOKENS,
    OBJECTIVE_MAX_TOKENS,
    OUTLINE_MAX_TOKENS,
    build_objectives,
    chunk_digest,
    expand_material,
)
from app.prep.token_budget import estimate_tokens
from app.providers.base import LLMProvider, LLMRequest, LLMResponse
from app.providers.errors import ProviderUnavailableError


def _raw_objective_payload(
    title: str,
    *,
    draw_steps: list[str] | None = None,
    pages: list[int] | None = None,
) -> dict[str, Any]:
    draws = draw_steps or [
        "Draw array [2, 5, 8, 12] with low=0, high=3",
        "Highlight mid=1 (value 5) and compare to target=8",
        "Update low=2 and highlight mid=2 (value 8)",
    ]
    return {
        "title": title,
        "why_it_matters": "Cuts search work from linear to logarithmic.",
        "intuition": "Like opening a sorted dictionary in the middle.",
        "prerequisites": ["Sorted array"],
        "concepts_md": "Compare the middle element to discard half the range each step.",
        "worked_example": "Target 8 in [2, 5, 8, 12]:\n1. mid=1 -> 5 < 8\n2. low=2, mid=2 -> found 8.",
        "code_and_equations": ["mid = (low + high) // 2"],
        "teaching_steps": [
            {"goal": f"Step {i}", "draw": draw, "say": f"Explain {draw}."}
            for i, draw in enumerate(draws, start=1)
        ],
        "misconceptions": ["Forgetting to update low to mid + 1"],
        "quiz_prompt": "Trace target=12 on [2, 5, 8, 12].",
        "quiz_rubric": ["Checks mid=1 first", "Updates low=2 then low=3"],
        "source_pages": pages if pages is not None else [1],
        "diagram_refs": [],
    }


class _RecordingLLM(LLMProvider):
    def __init__(self, responses: list[str | Exception], *, provider_id: str = "local_llama"):
        self._responses = list(responses)
        self._provider_id = provider_id
        self.calls: list[LLMRequest] = []

    @property
    def provider_id(self) -> str:
        return self._provider_id

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        self.calls.append(request)
        item = self._responses[min(len(self.calls) - 1, len(self._responses) - 1)]
        if isinstance(item, Exception):
            raise item
        return LLMResponse(text=item, completion_tokens=120, model="stub")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


def _assert_strict_object_schemas(schema: dict[str, Any]) -> None:
    assert schema.get("additionalProperties") is False
    for def_schema in schema.get("$defs", {}).values():
        if def_schema.get("type") == "object":
            assert def_schema.get("additionalProperties") is False


def test_chunk_digest_keeps_headings_and_caps_tokens():
    chunk = "\n".join(
        [
            "# Virtual Memory",
            "# Virtual Memory",
            "Paging splits addresses into a page number and offset. Extra filler sentence ignored.",
            "Key definition: **Page Table** maps VPN to PFN.",
            "",
            "## TLB Lookup",
            "Figure 2.1: TLB sits in front of the page table.",
            "**Fig. 2.2** shows a two-level lookup.",
            "",
            "Another paragraph starts here. " + ("Verbose trailing sentence. " * 200),
        ]
    )

    digest = chunk_digest(chunk, max_tokens=250)
    assert "# Virtual Memory" in digest
    assert digest.count("# Virtual Memory") == 1
    assert "## TLB Lookup" in digest
    assert "**Page Table**" in digest
    assert "Figure 2.1" in digest
    assert "**Fig. 2.2**" in digest
    assert "Paging splits addresses into a page number and offset." in digest
    assert "Extra filler sentence ignored." not in digest
    assert estimate_tokens(digest) <= 250

    tight = chunk_digest(chunk, max_tokens=30)
    assert estimate_tokens(tight) <= 30


def test_expand_material_clamps_invalid_parts():
    chunks = ["Alpha content", "Beta content", "Gamma content"]

    clamped = expand_material(chunks, [0, 9], position=2)
    assert clamped.startswith("[Part 2]")
    assert "Beta content" in clamped
    assert "Alpha content" not in clamped

    ordered = expand_material(chunks, [3, 1, 3, -1, 99], position=2)
    assert ordered.index("[Part 3]") < ordered.index("[Part 1]")
    assert ordered.count("[Part 3]") == 1

    huge_chunks = ["word " * 2000, "other " * 2000]
    capped = expand_material(huge_chunks, [1, 2], position=1)
    assert estimate_tokens(capped) <= MAX_EXPAND_MATERIAL_TOKENS


async def test_build_objectives_two_pass_calls_and_schema():
    outline = {
        "objectives": [
            {
                "title": "Binary Search Range",
                "goal": "Maintain [low, high] invariant.",
                "parts": [1],
                "prerequisites": ["Sorted array"],
            },
            {
                "title": "Binary Search Trace",
                "goal": "Trace midpoint updates on concrete values.",
                "parts": [1],
                "prerequisites": ["Binary Search Range"],
            },
        ]
    }
    obj1 = _raw_objective_payload("Binary Search Range", pages=[1])
    obj2 = _raw_objective_payload(
        "Binary Search Trace",
        draw_steps=["Draw [1, 4, 9] with target=9", "Move low=2 to hit 9"],
        pages=[2],
    )
    llm = _RecordingLLM(
        [json.dumps(outline), json.dumps(obj1), json.dumps(obj2)],
        provider_id="local_llama",
    )

    objs = await build_objectives(
        "# Binary Search\n[page 1]\nSorted array halving.",
        lecture_title="Search Lecture",
        llm_provider=llm,
    )

    assert len(objs) == 2
    assert len(llm.calls) == 3

    outline_call = llm.calls[0]
    assert outline_call.enable_thinking is False
    assert outline_call.max_tokens == OUTLINE_MAX_TOKENS
    assert outline_call.temperature == 0.2
    assert outline_call.response_format is not None
    assert outline_call.response_format["type"] == "json_schema"
    assert outline_call.response_format["json_schema"]["name"] == "lesson_outline"
    assert outline_call.response_format["json_schema"]["strict"] is True
    _assert_strict_object_schemas(outline_call.response_format["json_schema"]["schema"])

    for call in llm.calls[1:]:
        assert call.enable_thinking is False
        assert call.max_tokens == OBJECTIVE_MAX_TOKENS
        assert call.temperature == 0.2
        assert call.response_format is not None
        assert call.response_format["type"] == "json_schema"
        assert call.response_format["json_schema"]["name"] == "lesson_objective"
        assert call.response_format["json_schema"]["strict"] is True
        _assert_strict_object_schemas(call.response_format["json_schema"]["schema"])

    assert "ALREADY TAUGHT: nothing yet" in llm.calls[1].messages[1].content
    assert "ALREADY TAUGHT: Binary Search Range" in llm.calls[2].messages[1].content

    for obj in objs:
        assert obj.visual_sequence == [step.draw for step in obj.teaching_steps]
        assert obj.token_count > 0


async def test_outline_retry_then_clear_error():
    bad_outline_llm = _RecordingLLM(["not json", "{still broken"])
    with pytest.raises(ProviderUnavailableError, match="valid outline JSON for 'Lec'"):
        await build_objectives("# Intro\nBody.", lecture_title="Lec", llm_provider=bad_outline_llm)
    assert len(bad_outline_llm.calls) == 2

    valid_outline = json.dumps(
        {
            "objectives": [
                {
                    "title": "Single Idea",
                    "goal": "Explain one idea.",
                    "parts": [1],
                    "prerequisites": [],
                }
            ]
        }
    )
    bad_obj_llm = _RecordingLLM([valid_outline, "bad json", "{missing_fields: true}"])
    with pytest.raises(ProviderUnavailableError, match="valid objective 1 JSON for 'Lec'"):
        await build_objectives("# Intro\nBody.", lecture_title="Lec", llm_provider=bad_obj_llm)
    assert len(bad_obj_llm.calls) == 3


async def test_openai_compatible_400_falls_back_from_json_schema():
    outline_json = json.dumps(
        {
            "objectives": [
                {
                    "title": "Hash Table Buckets",
                    "goal": "Map keys to buckets with modulo.",
                    "parts": [1],
                    "prerequisites": [],
                }
            ]
        }
    )
    obj_json = json.dumps(_raw_objective_payload("Hash Table Buckets"))

    class _FallbackProvider(LLMProvider):
        def __init__(self, *, reject_json_object: bool = False, provider_id: str = "openai_compatible"):
            self._reject_json_object = reject_json_object
            self._provider_id = provider_id
            self.calls: list[LLMRequest] = []

        @property
        def provider_id(self) -> str:
            return self._provider_id

        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            self.calls.append(request)
            fmt = request.response_format
            if fmt is not None and fmt.get("type") == "json_schema":
                raise ProviderUnavailableError("HTTP 400: json_schema is not supported")
            if self._reject_json_object and fmt is not None and fmt.get("type") == "json_object":
                raise ProviderUnavailableError("HTTP 400: json_object is not supported")
            is_outline = "lesson outline" in request.messages[0].content
            return LLMResponse(
                text=outline_json if is_outline else obj_json,
                completion_tokens=100,
                model="compat",
            )

        async def stream(self, request: LLMRequest, cancel_event=None):
            yield  # pragma: no cover

    compat_json_obj = _FallbackProvider(reject_json_object=False)
    objs = await build_objectives("# Hashing\nMod buckets.", lecture_title="Hash", llm_provider=compat_json_obj)
    assert len(objs) == 1
    assert [c.response_format["type"] if c.response_format else None for c in compat_json_obj.calls] == [
        "json_schema",
        "json_object",
        "json_schema",
        "json_object",
    ]

    compat_none = _FallbackProvider(reject_json_object=True)
    objs2 = await build_objectives("# Hashing\nMod buckets.", lecture_title="Hash", llm_provider=compat_none)
    assert len(objs2) == 1
    assert [c.response_format["type"] if c.response_format else None for c in compat_none.calls] == [
        "json_schema",
        "json_object",
        None,
        "json_schema",
        "json_object",
        None,
    ]

    local_no_fallback = _FallbackProvider(provider_id="local_llama")
    with pytest.raises(ProviderUnavailableError, match="400"):
        await build_objectives("# Hashing\nMod buckets.", lecture_title="Hash", llm_provider=local_no_fallback)
    assert len(local_no_fallback.calls) == 1


async def test_openai_compatible_thinking_exhaustion_retries_with_higher_budget_and_fallback():
    outline_json = json.dumps(
        {
            "objectives": [
                {
                    "title": "CPU Performance",
                    "goal": "Relate instructions, CPI, and clock cycle time.",
                    "parts": [1],
                    "prerequisites": [],
                }
            ]
        }
    )
    obj_json = json.dumps(_raw_objective_payload("CPU Performance"))

    class _ThinkingCloudProvider(LLMProvider):
        def __init__(self, *, fail_both: bool = False):
            self._fail_both = fail_both
            self.calls: list[LLMRequest] = []

        @property
        def provider_id(self) -> str:
            return "openai_compatible"

        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            self.calls.append(request)
            if "lesson outline" in request.messages[0].content:
                return LLMResponse(text=outline_json, completion_tokens=200, model="qwen-cloud")
            if self._fail_both or len(self.calls) == 2:
                return LLMResponse(
                    text="",
                    completion_tokens=request.max_tokens,
                    had_think_leak=True,
                    model="qwen-cloud",
                )
            return LLMResponse(text=obj_json, completion_tokens=900, model="qwen-cloud")

        async def stream(self, request: LLMRequest, cancel_event=None):
            yield  # pragma: no cover

    recovering = _ThinkingCloudProvider(fail_both=False)
    objs = await build_objectives("# CPU\nPerformance factors.", lecture_title="4.1", llm_provider=recovering)
    assert len(objs) == 1
    assert recovering.calls[0].max_tokens == 800
    assert recovering.calls[1].max_tokens == 1600
    assert recovering.calls[2].max_tokens == 1600 + 1024
    assert recovering.calls[2].response_format == {"type": "json_object"}

    exhausted = _ThinkingCloudProvider(fail_both=True)
    with pytest.raises(ProviderUnavailableError, match="thinking tokens exhausted"):
        await build_objectives("# CPU\nPerformance factors.", lecture_title="4.1", llm_provider=exhausted)


async def test_structured_llm_no_longer_forces_4096_for_remote_with_reasoning_control():
    from pydantic import BaseModel, ConfigDict

    from app.prep.structured_llm import complete_structured
    from app.providers.base import ChatMessage

    class _Simple(BaseModel):
        model_config = ConfigDict(extra="forbid")
        ok: bool

    class _RemoteStub(LLMProvider):
        def __init__(self, responses: list[LLMResponse]):
            self._responses = list(responses)
            self.calls: list[LLMRequest] = []

        @property
        def provider_id(self) -> str:
            return "openai_compatible"

        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            self.calls.append(request)
            return self._responses.pop(0)

        async def stream(self, request: LLMRequest, cancel_event=None):
            yield  # pragma: no cover

    # Normal call sends exact max_tokens=800 (never forced to 4096) and forwards reasoning_mode
    normal_llm = _RemoteStub([LLMResponse(text='{"ok": true}', completion_tokens=10, model="qwen4")])
    res = await complete_structured(
        normal_llm,
        [ChatMessage(role="user", content="ping")],
        max_tokens=800,
        schema_name="simple",
        model_cls=_Simple,
        context_label="test",
        pass_name="simple",
        reasoning_mode="low",
    )
    assert res.ok is True
    assert normal_llm.calls[0].max_tokens == 800
    assert normal_llm.calls[0].reasoning_mode == "low"

    # Empty response with had_think_leak=True bumps by +1024 only on retry (capped at 4096)
    leak_llm = _RemoteStub(
        [
            LLMResponse(text="", completion_tokens=800, had_think_leak=True, model="qwen4"),
            LLMResponse(text='{"ok": true}', completion_tokens=20, model="qwen4"),
        ]
    )
    res2 = await complete_structured(
        leak_llm,
        [ChatMessage(role="user", content="ping")],
        max_tokens=800,
        schema_name="simple",
        model_cls=_Simple,
        context_label="test",
        pass_name="simple",
        reasoning_mode="low",
    )
    assert res2.ok is True
    assert [c.max_tokens for c in leak_llm.calls] == [800, 1824]

    # Empty response WITHOUT had_think_leak does NOT bump max_tokens
    non_leak_llm = _RemoteStub(
        [
            LLMResponse(text="", completion_tokens=0, had_think_leak=False, model="qwen4"),
            LLMResponse(text='{"ok": true}', completion_tokens=20, model="qwen4"),
        ]
    )
    res3 = await complete_structured(
        non_leak_llm,
        [ChatMessage(role="user", content="ping")],
        max_tokens=800,
        schema_name="simple",
        model_cls=_Simple,
        context_label="test",
        pass_name="simple",
    )
    assert res3.ok is True
    assert [c.max_tokens for c in non_leak_llm.calls] == [800, 800]


def test_extract_json_object_repairs_common_llm_json_quirks():
    from app.prep.text_utils import _extract_json_object

    # 1. Trailing comma + raw newline inside string + unescaped LaTeX backslash
    messy = '{\n  "title": "Greedy\\nChoice",\n  "eq": "a \\le b\nline2",\n  "items": ["x",],\n}'
    parsed = _extract_json_object(messy)
    assert parsed["items"] == ["x"]
    assert "\\le" in parsed["eq"] and "line2" in parsed["eq"]

    # 2. Balanced JSON object followed by trailing prose containing braces
    with_trailing = 'Here it is:\n{"ok": true, "n": 1}\nNote: set {a, b} is greedy.'
    assert _extract_json_object(with_trailing) == {"ok": True, "n": 1}


async def test_retry_prompt_includes_previous_json_parse_error():
    bad_llm = _RecordingLLM(['{"objectives": [1, 2 "oops"]}', "still not json"])
    with pytest.raises(ProviderUnavailableError, match="valid outline JSON"):
        await build_objectives("# Greedy\nBody.", lecture_title="Lab 9", llm_provider=bad_llm)
    assert len(bad_llm.calls) == 2
    retry_msg = bad_llm.calls[1].messages[-1].content
    assert "Expecting ',' delimiter" in retry_msg
    assert 'escape' in retry_msg.lower()


def test_exam_focus_block_ignores_stopwords_when_matching_cues():
    from app.prep.exam_aligner import ExamAlignmentPlan, MatchedExamCue
    from app.prep.objective_builder import _exam_focus_block
    from app.vault.exam_models import ExamStyleProfile

    plan = ExamAlignmentPlan(
        exam_slug="os-midterm",
        exam_title="OS Midterm",
        alignment_mode="matched_questions",
        style_profile=ExamStyleProfile(),
        matched_cues=[
            MatchedExamCue(
                question_id="q-deadlock",
                target_objective_number=None,
                target_topic="Deadlock avoidance",
                teaching_emphasis="Explain the banker algorithm and wait for graph with resources",
                distractor_trap="Confusing starvation with deadlock",
            ),
            MatchedExamCue(
                question_id="q-cache",
                target_objective_number=None,
                target_topic="TLB caching",
                teaching_emphasis="Highlight TLB hit rate impact on effective access time",
                distractor_trap="Ignoring page table walk penalty on miss",
            ),
        ],
        lecture_focus_notes=[],
    )

    # Shares only stopwords ("the", "and", "for", "with") with q-deadlock, but shares "tlb"/"caching" with q-cache.
    block = _exam_focus_block(
        plan,
        objective_number=1,
        objective_text="The design and tradeoffs for TLB caching with hardware lookup",
    )
    assert "TLB hit rate" in block
    assert "banker algorithm" not in block

    # Shares ONLY stopwords with q-deadlock and nothing with q-cache -> no unrelated cue matched.
    unrelated = _exam_focus_block(
        plan,
        objective_number=2,
        objective_text="The architecture and design for systems with pipelines",
    )
    assert "banker algorithm" not in unrelated
    assert "TLB hit rate" not in unrelated


async def test_build_objectives_runs_pass2_in_parallel_for_remote_and_serial_for_local():
    import asyncio

    from app.prep.objective_builder import (
        LOCAL_OBJECTIVE_CONCURRENCY,
        REMOTE_OBJECTIVE_CONCURRENCY,
    )

    assert REMOTE_OBJECTIVE_CONCURRENCY == 3
    assert LOCAL_OBJECTIVE_CONCURRENCY == 1

    outline_titles = [
        "Process States",
        "Context Switching",
        "CPU Scheduling",
        "Shared Topic",
        "Shared Topic",
    ]
    outline = {
        "objectives": [
            {
                "title": title,
                "goal": f"Understand {title}.",
                "parts": [1],
                "prerequisites": [outline_titles[idx - 1]] if idx > 0 else [],
            }
            for idx, title in enumerate(outline_titles)
        ]
    }

    class _ConcurrentTrackingLLM(LLMProvider):
        def __init__(self, provider_id: str) -> None:
            self._provider_id = provider_id
            self.in_flight = 0
            self.peak_concurrency = 0
            self.objective_prompts: dict[int, str] = {}

        @property
        def provider_id(self) -> str:
            return self._provider_id

        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            user_text = request.messages[1].content
            if "PART DIGESTS:" in user_text:
                return LLMResponse(text=json.dumps(outline), completion_tokens=100, model="stub")

            self.in_flight += 1
            self.peak_concurrency = max(self.peak_concurrency, self.in_flight)
            try:
                await asyncio.sleep(0.03)
                # Extract "OBJECTIVE N OF 5: <title>"
                header = next(
                    ln for ln in user_text.splitlines() if ln.startswith("OBJECTIVE ")
                )
                num = int(header.split()[1])
                self.objective_prompts[num] = user_text
                payload = _raw_objective_payload(outline_titles[num - 1], pages=[num])
                return LLMResponse(text=json.dumps(payload), completion_tokens=120, model="stub")
            finally:
                self.in_flight -= 1

        async def stream(self, request: LLMRequest, cancel_event=None):
            yield  # pragma: no cover

    remote_llm = _ConcurrentTrackingLLM("openai_compatible")
    remote_objs = await build_objectives(
        "# OS Processes\nProcesses, switching, and scheduling.",
        lecture_title="OS Lecture",
        llm_provider=remote_llm,
    )
    assert 2 <= remote_llm.peak_concurrency <= 3
    assert [o.number for o in remote_objs] == [1, 2, 3, 4, 5]
    assert len({o.slug for o in remote_objs}) == 5
    assert remote_objs[3].slug == "shared-topic"
    assert remote_objs[4].slug == "shared-topic-2"
    assert "ALREADY TAUGHT: Process States, Context Switching" in remote_llm.objective_prompts[3]

    local_llm = _ConcurrentTrackingLLM("local_llama")
    local_objs = await build_objectives(
        "# OS Processes\nProcesses, switching, and scheduling.",
        lecture_title="OS Lecture",
        llm_provider=local_llm,
    )
    assert local_llm.peak_concurrency == 1
    assert [o.number for o in local_objs] == [1, 2, 3, 4, 5]
    assert len({o.slug for o in local_objs}) == 5
    assert "ALREADY TAUGHT: Process States, Context Switching" in local_llm.objective_prompts[3]


@pytest.mark.asyncio
async def test_build_objectives_defaults_omitted_prerequisites_in_outline_and_pass2() -> None:
    outline_without_prereqs = {
        "objectives": [
            {
                "title": "Services an operating system provides",
                "goal": "Explain the core services an OS gives programs and users.",
                "parts": [1],
            }
        ]
    }
    raw_without_optional_lists = {
        "title": "Services an operating system provides",
        "why_it_matters": "Every program relies on OS services for I/O and safety.",
        "intuition": "The OS acts as a referee and shared toolkit for all apps.",
        "concepts_md": "An OS provides UI, program execution, I/O, and protection.",
        "worked_example": "Opening a file asks the kernel via a system call.",
        "teaching_steps": [
            {
                "goal": "Show user-facing vs system-facing OS services",
                "draw": "Two columns: user services and system services",
                "say": "Let's group OS services into user helpers and resource managers.",
            }
        ],
        "quiz_prompt": "Name two OS services that protect shared resources.",
    }
    llm = _RecordingLLM(
        [
            json.dumps(outline_without_prereqs),
            json.dumps(raw_without_optional_lists),
        ],
        provider_id="openai_compatible",
    )

    objectives = await build_objectives(
        "# OS Structures\nOperating systems provide services to users and programs.",
        lecture_title="W-ch02",
        llm_provider=llm,
    )

    assert len(objectives) == 1
    assert objectives[0].title == "Services an operating system provides"
    assert objectives[0].prerequisites == []
    assert objectives[0].code_and_equations == []
    assert objectives[0].diagram_refs == []


def test_extract_json_object_repairs_missing_commas_and_unescaped_quotes() -> None:
    from app.prep.text_utils import _extract_json_object

    missing_comma_json = (
        '{\n'
        '  "title": "OS Services"\n'
        '  "concepts_md": "The OS runs \\"ls\\" via fork."\n'
        '  "teaching_steps": [\n'
        '    {"goal": "g1", "draw": "d1", "say": "s1"}\n'
        '    {"goal": "g2", "draw": "d2", "say": "s2"}\n'
        '  ]\n'
        '  "source_pages": [1, 2]\n'
        '}'
    )
    parsed = _extract_json_object(missing_comma_json)
    assert parsed["title"] == "OS Services"
    assert len(parsed["teaching_steps"]) == 2
    assert parsed["source_pages"] == [1, 2]

    unescaped_quote_json = (
        '{\n'
        '  "title": "System Calls",\n'
        '  "worked_example": "The shell runs "ls -l" via fork and exec."\n'
        '}'
    )
    parsed_quotes = _extract_json_object(unescaped_quote_json)
    assert parsed_quotes["title"] == "System Calls"
    assert '"ls -l"' in parsed_quotes["worked_example"]


@pytest.mark.asyncio
async def test_complete_structured_bumps_max_tokens_on_truncated_json_retry() -> None:
    from app.prep.objective_builder import LessonOutline
    from app.prep.structured_llm import complete_structured
    from app.providers.base import ChatMessage

    class _TruncatingLLM(LLMProvider):
        def __init__(self) -> None:
            self.calls: list[LLMRequest] = []

        @property
        def provider_id(self) -> str:
            return "openai_compatible"

        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            self.calls.append(request)
            if len(self.calls) == 1:
                return LLMResponse(
                    text='{"objectives": [{"title": "OS Services", "goal": "Explain',
                    completion_tokens=request.max_tokens,
                    had_think_leak=False,
                    model="stub",
                )
            return LLMResponse(
                text=json.dumps(
                    {
                        "objectives": [
                            {"title": "OS Services", "goal": "Explain OS services.", "parts": [1]}
                        ]
                    }
                ),
                completion_tokens=80,
                had_think_leak=False,
                model="stub",
            )

        async def stream(self, request: LLMRequest, cancel_event=None):
            yield  # pragma: no cover

    llm = _TruncatingLLM()
    outline = await complete_structured(
        llm,
        [ChatMessage(role="user", content="outline")],
        max_tokens=1600,
        schema_name="lesson_outline",
        model_cls=LessonOutline,
        context_label="W-ch02",
        pass_name="outline",
    )
    assert len(outline.objectives) == 1
    assert len(llm.calls) == 2
    assert llm.calls[0].max_tokens == 1600
    assert llm.calls[1].max_tokens == 2624
