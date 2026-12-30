from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from typing import Any

import pytest

from app.prep.exam_parser import (
    parse_and_profile_exam,
    parse_exam_deterministically,
    parse_exam_with_llm,
    profile_exam_style,
)
from app.prep.token_budget import estimate_tokens
from app.providers.base import LLMProvider, LLMRequest, LLMResponse, LLMStreamChunk
from app.providers.errors import ProviderUnavailableError


class FakeLLM(LLMProvider):
    def __init__(
        self,
        responses: list[str | Exception] | None = None,
        *,
        provider_id: str = "local_llama",
    ) -> None:
        self._provider_id = provider_id
        self._responses = list(responses or [])
        self.requests: list[LLMRequest] = []
        self.schema_names: list[str | None] = []

    @property
    def provider_id(self) -> str:
        return self._provider_id

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        self.requests.append(request)
        fmt = request.response_format or {}
        schema_name = (
            fmt.get("json_schema", {}).get("name")
            if isinstance(fmt, dict)
            else None
        )
        self.schema_names.append(schema_name)
        if not self._responses:
            raise AssertionError("FakeLLM received an unexpected request")
        nxt = self._responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return LLMResponse(text=nxt, completion_tokens=64, model="fake-qwen")

    def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        raise NotImplementedError


def _build_60_question_mock_exam() -> str:
    chapters = [
        (1, 10, "Chapter 1 – Introduction"),
        (11, 20, "Chapter 3 – Processes"),
        (21, 32, "Chapter 4 – Threads & Concurrency"),
        (33, 44, "Chapter 5 – CPU Scheduling"),
        (45, 56, "Chapter 6 – Synchronization Tools"),
        (57, 60, "Chapter 2 – Operating-System Structures"),
    ]
    answers = {i: ["A", "B", "C", "D"][i % 4] for i in range(1, 61)}
    answers[1] = "A"
    answers[2] = "C"
    answers[3] = "B"
    answers[4] = "B"
    answers[5] = "B"
    answers[58] = "C"
    answers[60] = "A"

    lines: list[str] = [
        "# AI-Generated Operating Systems Mock Exam",
        "AI-Generated Operating Systems Mock Exam Page 1",
        "",
    ]
    page = 1
    for start, end, header in chapters:
        lines.append(header)
        lines.append("")
        for num in range(start, end + 1):
            if num > 1 and num % 5 == 1:
                page += 1
                lines.append(f"AI-Generated Operating Systems Mock Exam Page {page}")
                lines.append("")
            if num == 56:
                lines.append(
                    "56. Which synchronization primitive prevents busy waiting while"
                )
                lines.append("AI-Generated Operating Systems Mock Exam Page 11")
                lines.append(
                    "suspending blocked threads until a signal arrives?"
                )
                lines.append("A) Spinlock loop with atomic test-and-set")
                lines.append(
                    "B) Blocking semaphore with a kernel wait queue\n"
                    "that wakes waiting threads on signal"
                )
                lines.append("C) User-level polling counter")
                lines.append("D) Interrupt masking across all cores")
                lines.append("")
                continue
            if num == 59:
                lines.append(
                    "59. How does a microkernel architecture differ from a monolithic kernel?"
                )
                lines.append(
                    "A) It moves nonessential services into user space\n"
                    "communicating via message passing"
                )
                lines.append("AI-Generated Operating Systems Mock Exam Page 12")
                lines.append("B) It eliminates system calls completely")
                lines.append("C) It forbids virtual memory paging")
                lines.append("D) It runs every application in ring 0")
                lines.append("")
                continue
            lines.append(
                f"{num}. Which statement best describes concept {num} in {header}?"
            )
            lines.append(
                f"A) Option A for question {num} explaining the primary mechanism\n"
                f"wrapped onto a continuation line."
            )
            lines.append(f"B) Option B for question {num} with an alternate behavior.")
            lines.append(f"C) Option C for question {num} describing a kernel trap.")
            lines.append(f"D) Option D for question {num} describing user space.")
            lines.append("")

    lines.append("End of mock exam")
    lines.append("")
    lines.append("ANSWER KEY")
    for row_start in range(1, 61, 5):
        row = " ".join(
            f"{i}. {answers[i]}" for i in range(row_start, min(row_start + 5, 61))
        )
        lines.append(row)
    return "\n".join(lines)


@pytest.mark.asyncio
async def test_parse_60_question_mock_exam_with_multicolumn_key() -> None:
    markdown = _build_60_question_mock_exam()
    style_json = json.dumps(
        {
            "difficulty": "conceptual",
            "phrasing_style": "Direct conceptual stems asking for best descriptions.",
            "distractor_style": "Plausible OS mechanism alternatives.",
            "style_summary": "60-question conceptual OS MCQ exam with 4 choices per item.",
        }
    )
    fake_llm = FakeLLM([style_json])

    questions, style, _warnings = await parse_and_profile_exam(
        markdown, exam_title="OS Mock Exam", llm_provider=fake_llm
    )

    assert len(questions) == 60
    assert "exam_parse" not in fake_llm.schema_names
    assert fake_llm.schema_names == ["exam_style"]

    by_id = {q.question_id: q for q in questions}
    for q_id in ("q-057", "q-058", "q-059", "q-060"):
        assert by_id[q_id].section_hint == "Chapter 2 – Operating-System Structures"

    assert all(q.correct_answer != "" for q in questions)
    assert by_id["q-058"].correct_answer == "C"
    assert by_id["q-060"].correct_answer == "A"
    assert by_id["q-001"].correct_answer == "A"
    assert by_id["q-002"].correct_answer == "C"

    # Cross-page Q56 and Q59 must not retain running page headers in stem/options.
    assert "Page 11" not in by_id["q-056"].stem
    assert "suspending blocked threads" in by_id["q-056"].stem
    assert "wrapped onto a continuation line." in by_id["q-001"].options[0].text
    assert "Page 12" not in by_id["q-059"].options[0].text
    assert len(by_id["q-059"].options) == 4
    assert style.dominant_format == "mcq"
    assert style.option_count == 4
    assert style.has_answer_key is True


def test_parse_markdown_exam_with_inline_answers() -> None:
    markdown = """
## Paging
1. What structure caches recent virtual-to-physical page translations?
A) Translation Lookaside Buffer (TLB)
B) Interrupt Descriptor Table
C) Process Control Block
D) DMA Controller

2. Draw a two-level page table mapping a 32-bit virtual address.

3. Explain why thrashing degrades CPU utilization.

## Answers
1. A
3. Processes spend more time swapping pages than executing instructions.
""".strip()

    questions, _warnings = parse_exam_deterministically(markdown)

    assert len(questions) == 3
    assert questions[0].question_id == "q-001"
    assert questions[0].section_hint == "Paging"
    assert questions[0].question_type == "mcq"
    assert len(questions[0].options) == 4
    assert questions[0].correct_answer == "A"
    assert "paging" in questions[0].topic_tags

    assert questions[1].question_type == "whiteboard_draw"
    assert questions[1].options == []

    assert questions[2].question_type == "short_answer"
    assert "swapping pages" in questions[2].correct_answer


@pytest.mark.asyncio
async def test_unstructured_exam_triggers_llm_fallback() -> None:
    markdown = """
CS301 Midterm Review Sheet

Discuss how demand paging reduces process startup latency and explain the role of valid-invalid bits.

Sketch the state transition diagram of a process moving between ready, running, and waiting queues.
""".strip()

    parse_payload = json.dumps(
        {
            "questions": [
                {
                    "number": 1,
                    "section_hint": "Virtual Memory",
                    "question_type": "short_answer",
                    "stem": "Discuss how demand paging reduces process startup latency and explain valid-invalid bits.",
                    "options": [],
                    "correct_answer": "",
                    "explanation_hint": "",
                    "topic_tags": ["demand paging", "valid-invalid bit"],
                },
                {
                    "number": 2,
                    "section_hint": "Processes",
                    "question_type": "whiteboard_draw",
                    "stem": "Sketch the state transition diagram of a process moving between ready, running, and waiting queues.",
                    "options": [],
                    "correct_answer": "",
                    "explanation_hint": "",
                    "topic_tags": ["process states", "scheduling"],
                },
            ]
        }
    )
    style_payload = json.dumps(
        {
            "difficulty": "applied",
            "phrasing_style": "Open-ended conceptual and diagram prompts.",
            "distractor_style": "",
            "style_summary": "Unstructured midterm mixing short-answer explanations and diagram sketches.",
        }
    )
    fake_llm = FakeLLM([parse_payload, style_payload])

    questions, style, _warnings = await parse_and_profile_exam(
        markdown, exam_title="CS301 Midterm", llm_provider=fake_llm
    )

    assert fake_llm.schema_names == ["exam_parse", "exam_style"]
    assert len(questions) == 2
    assert questions[0].question_type == "short_answer"
    assert questions[1].question_type == "whiteboard_draw"
    assert questions[0].question_id == "q-001"
    assert questions[1].question_id == "q-002"
    assert style.dominant_format == "mixed"


@pytest.mark.asyncio
async def test_style_profiler_falls_back_deterministically_on_llm_error() -> None:
    markdown = """
## CPU Scheduling
1. Which scheduling algorithm minimizes average waiting time?
A) First-Come, First-Served
B) Shortest-Job-First
C) Round Robin
D) Multilevel Feedback Queue

2. What causes starvation in priority scheduling?
A) Aging is enabled too aggressively
B) High-priority processes keep arriving indefinitely
C) Time quantum is too large
D) Context switches are disabled

## Answer Key
1. B 2. B
""".strip()

    fake_llm = FakeLLM([ProviderUnavailableError("llama-server unreachable")])

    questions, style, warnings = await parse_and_profile_exam(
        markdown, exam_title="Scheduling Quiz", llm_provider=fake_llm
    )

    assert len(questions) == 2
    assert style.dominant_format == "mcq"
    assert style.option_count == 4
    assert style.has_answer_key is True
    assert style.style_summary.strip() != ""
    assert any("style" in w.lower() or "fallback" in w.lower() for w in warnings)

    # Direct profile_exam_style call with failing LLM also returns valid fallback.
    direct_style = await profile_exam_style(
        questions,
        exam_title="Scheduling Quiz",
        llm_provider=FakeLLM([ProviderUnavailableError("offline")]),
    )
    assert direct_style.dominant_format == "mcq"
    assert direct_style.option_count == 4


def test_monotonic_numbering_ignores_embedded_list_and_parses_table_key() -> None:
    markdown = """
## Processes
1. Consider a pipeline of stages:
A) Fetch
B) Decode
C) Execute
D) Writeback

2. Given the following steps:
1. Acquire lock A
2. Acquire lock B
What hazard can occur if another thread acquires B then A?
A) Thrashing
B) Deadlock
C) Fragmentation
D) Starvation

## Answer Key
| Q | Ans | Q | Ans |
| --- | --- | --- | --- |
| 1 | B | 2 | B |
""".strip()

    questions, _warnings = parse_exam_deterministically(markdown)

    assert len(questions) == 2
    assert "Acquire lock A" in questions[1].stem
    assert "Acquire lock B" in questions[1].stem
    assert questions[0].correct_answer == "B"
    assert questions[1].correct_answer == "B"


@pytest.mark.asyncio
async def test_unstructured_large_exam_chunks_llm_parse_within_2400_tokens() -> None:
    paragraph = (
        "Explain the interaction between page replacement policies, working set size, "
        "and translation lookaside buffer shootdowns in multicore operating systems. "
    ) * 40
    large_markdown = "\n\n".join(
        [f"## Topic {i}\n{paragraph}" for i in range(1, 6)]
    )
    assert estimate_tokens(large_markdown) > 2400

    empty_payload = json.dumps({"questions": []})
    one_q_payload = json.dumps(
        {
            "questions": [
                {
                    "number": 1,
                    "section_hint": "Topic 1",
                    "question_type": "short_answer",
                    "stem": "Explain TLB shootdowns in multicore systems.",
                    "options": [],
                    "correct_answer": "",
                    "explanation_hint": "",
                    "topic_tags": ["tlb", "multicore"],
                }
            ]
        }
    )
    # Provide plenty of responses for chunks
    fake_llm = FakeLLM([one_q_payload] + [empty_payload] * 10)

    questions = await parse_exam_with_llm(
        large_markdown, exam_title="Large Unstructured", llm_provider=fake_llm
    )

    assert len(fake_llm.requests) >= 2
    assert all(name == "exam_parse" for name in fake_llm.schema_names)
    for req in fake_llm.requests:
        user_msg = req.messages[-1].content
        assert estimate_tokens(user_msg) <= 2600
    assert len(questions) == 1


def test_structured_llm_schemas_require_all_properties() -> None:
    from pydantic import ValidationError

    from app.prep.exam_parser import (
        _RawExamOption,
        _RawExamParseResult,
        _RawExamQuestion,
        _RawExamStyle,
    )

    for model_cls in (
        _RawExamOption,
        _RawExamQuestion,
        _RawExamParseResult,
        _RawExamStyle,
    ):
        schema = model_cls.model_json_schema()
        assert schema.get("additionalProperties") is False
        assert set(schema.get("required", [])) == set(schema["properties"])
        for def_schema in schema.get("$defs", {}).values():
            if "properties" in def_schema:
                assert def_schema.get("additionalProperties") is False
                assert set(def_schema.get("required", [])) == set(def_schema["properties"])

    with pytest.raises(ValidationError):
        _RawExamStyle.model_validate({})


def test_short_answer_keys_starting_with_a_to_e_are_not_truncated() -> None:
    markdown = """
## Concurrency & Memory
1. What is a deadlock?
2. Why are B-trees used in filesystems?
3. When do C++ templates instantiate?
4. Why use multi-level paging?
5. Which letter is the correct MCQ choice?
A) Alpha
B) Beta
C) Gamma
D) Delta

## Answers
1. A deadlock occurs when processes wait cyclically.
2. B-trees keep keys sorted in balanced multi-way nodes.
3. C++ templates instantiate at compile time.
4. A 2-level page table reduces memory overhead.
5. D
""".strip()

    questions, _warnings = parse_exam_deterministically(markdown)

    assert len(questions) == 5
    assert questions[0].correct_answer == "A deadlock occurs when processes wait cyclically."
    assert questions[1].correct_answer == "B-trees keep keys sorted in balanced multi-way nodes."
    assert questions[2].correct_answer == "C++ templates instantiate at compile time."
    assert questions[3].correct_answer == "A 2-level page table reduces memory overhead."
    assert questions[4].correct_answer == "D"


def test_deterministic_parser_handles_section_numbering_restart() -> None:
    markdown = """
## Part 1: Processes
1. What structure stores a process's CPU registers during a context switch?
A) Page Table
B) Process Control Block
C) Translation Lookaside Buffer
D) Inode Table

2. Which system call creates a duplicate child process in POSIX?
A) exec()
B) wait()
C) fork()
D) exit()

## Part 2: Memory
1. Which hardware cache accelerates virtual-to-physical page translation?
A) TLB
B) DMA
C) ALU
D) PIC

2. What happens when a process accesses a page not currently in physical RAM?
A) Context switch
B) Page fault
C) Deadlock
D) Bus error
""".strip()

    questions, _warnings = parse_exam_deterministically(markdown)

    assert len(questions) == 4
    assert len({q.question_id for q in questions}) == 4
    assert [q.question_id for q in questions] == ["q-001", "q-002", "q-003", "q-004"]
    assert [q.section_hint for q in questions] == [
        "Part 1: Processes",
        "Part 1: Processes",
        "Part 2: Memory",
        "Part 2: Memory",
    ]
    assert "fork" in questions[1].stem or "duplicate child process" in questions[1].stem
    assert "virtual-to-physical" not in questions[1].stem
    assert "virtual-to-physical" in questions[2].stem
    assert "not currently in physical RAM" in questions[3].stem
    assert all(q.question_type == "mcq" and len(q.options) == 4 for q in questions)
