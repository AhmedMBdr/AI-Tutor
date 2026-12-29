import pytest
from pydantic import BaseModel

from app.prep.structured_llm import complete_structured
from app.prompts import load_prompt, render_prompt
from app.providers.base import ChatMessage, LLMProvider, LLMRequest, LLMResponse, json_schema_format
from app.providers.errors import ProviderUnavailableError

ALL_PROMPTS = (
    "live_system",
    "prep_outline",
    "prep_objective",
    "vision_diagram",
    "prep_exam_parse",
    "prep_exam_style",
    "prep_exam_align",
    "prep_quiz_style",
    "quiz_grade_vision",
    "quiz_grade_text",
    "quiz_grade_verbal",
    "quiz_explain_mistake",
)


def test_load_prompt_reads_packaged_files():
    for name in ALL_PROMPTS:
        assert load_prompt(name).strip()


def test_render_prompt_substitutes_and_rejects_leftovers_and_unused():
    out = render_prompt("prep_outline", min_objectives=3, max_objectives=8)
    assert "3-8 objectives" in out and "{{" not in out
    with pytest.raises(KeyError, match="max_objectives"):
        render_prompt("prep_outline", min_objectives=3)
    with pytest.raises(KeyError, match="extra_key"):
        render_prompt("prep_outline", min_objectives=3, max_objectives=8, extra_key="x")


def test_render_prompt_preserves_literal_json_braces():
    out = render_prompt("vision_diagram", page_hint=" (Page 2)", caption_hint="")
    assert '{"summary":' in out and "(Page 2)" in out


def test_render_prompt_prep_objective_substitutes_max_tokens():
    out = render_prompt("prep_objective", max_tokens=1200)
    assert "under 1200 tokens" in out and "{{" not in out


def test_render_phase6_prompts_substitute_and_preserve_literal_braces():
    align = render_prompt("prep_exam_align", max_matches=5)
    assert "5" in align and "{{" not in align

    quiz_style = render_prompt(
        "prep_quiz_style", item_count=2, dominant_format="mcq", option_count=4
    )
    assert "2" in quiz_style and "mcq" in quiz_style and "4" in quiz_style and "{{" not in quiz_style

    lang = "Respond in English."
    vision = render_prompt("quiz_grade_vision", language_rule=lang)
    assert lang in vision and "{{" not in vision and '"board_annotations":' in vision

    text = render_prompt("quiz_grade_text", language_rule=lang)
    assert lang in text and "{{" not in text and '"mistake_notes":' in text

    verbal = render_prompt("quiz_grade_verbal", language_rule=lang)
    assert lang in verbal and "{{" not in verbal and '"board_annotations":' in verbal

    explain = render_prompt("quiz_explain_mistake", language_rule=lang)
    assert lang in explain and "{{" not in explain and '"answering_style_notes":' in explain

    with pytest.raises(KeyError, match="max_matches"):
        render_prompt("prep_exam_align")


def test_prep_exam_align_enforces_pure_content_depth_rule():
    prompt = render_prompt("prep_exam_align", max_matches=4).lower()
    assert "overview" in prompt or "intro" in prompt
    assert "chapter number" in prompt
    assert "matched_questions" in prompt
    assert "lecture_focus_notes" in prompt


def test_json_schema_format_shape():
    f = json_schema_format("x", {"type": "object"})
    assert f == {
        "type": "json_schema",
        "json_schema": {"name": "x", "strict": True, "schema": {"type": "object"}},
    }


async def test_complete_structured_fallback_and_retry_error_format():
    class _MiniModel(BaseModel):
        value: str

    class _StubLLM(LLMProvider):
        def __init__(self, outcomes: list[str | Exception], *, provider_id: str = "openai_compatible"):
            self._outcomes = list(outcomes)
            self._provider_id = provider_id
            self.calls: list[LLMRequest] = []

        @property
        def provider_id(self) -> str:
            return self._provider_id

        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            self.calls.append(request)
            item = self._outcomes[min(len(self.calls) - 1, len(self._outcomes) - 1)]
            if isinstance(item, Exception):
                raise item
            return LLMResponse(text=item, completion_tokens=20, model="stub")

        async def stream(self, request: LLMRequest, cancel_event=None):
            yield  # pragma: no cover

    fallback_llm = _StubLLM(
        [
            ProviderUnavailableError("HTTP 400: json_schema unsupported"),
            ProviderUnavailableError("HTTP 400: json_object unsupported"),
            '{"value": "ok"}',
        ]
    )
    res = await complete_structured(
        fallback_llm,
        [ChatMessage(role="user", content="hi")],
        max_tokens=100,
        schema_name="mini",
        model_cls=_MiniModel,
        context_label="Midterm 1",
        pass_name="exam parse",
    )
    assert res.value == "ok"
    assert [c.response_format["type"] if c.response_format else None for c in fallback_llm.calls] == [
        "json_schema",
        "json_object",
        None,
    ]
    assert all(c.enable_thinking is False for c in fallback_llm.calls)

    failing_llm = _StubLLM(["not json", "{bad}"], provider_id="local_llama")
    with pytest.raises(
        ProviderUnavailableError,
        match="LLM failed to produce valid exam parse JSON for 'Midterm 1':",
    ):
        await complete_structured(
            failing_llm,
            [ChatMessage(role="user", content="hi")],
            max_tokens=100,
            schema_name="mini",
            model_cls=_MiniModel,
            context_label="Midterm 1",
            pass_name="exam parse",
        )
    assert len(failing_llm.calls) == 2
