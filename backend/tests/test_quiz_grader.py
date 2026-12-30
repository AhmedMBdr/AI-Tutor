from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter
import pytest

from app.models.dsl import LeafAction
from app.providers.base import (
    LLMProvider,
    LLMRequest,
    LLMResponse,
    LLMStreamChunk,
    VisionProvider,
    VisionRequest,
    VisionResponse,
)
from app.providers.errors import ProviderUnavailableError, VisionUnavailableError
from app.session.quiz_grader import (
    _BoardAnnotation,
    _CanvasGradeResponse,
    _McqMistakeResponse,
    _TextGradeResponse,
    grade_quiz_submission,
)
from app.session.quiz_manager import (
    ActiveQuizState,
    NeedsVerbalFallback,
    QuizGradeResult,
    QuizManager,
)
from app.vault.exam_models import (
    ExamOption,
    LectureExamAlignment,
    QuizItem,
)
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import ObjectiveChunk

_LEAF_ACTION_ADAPTER = TypeAdapter(LeafAction)
_COORD_KEYS = {"x", "y", "width", "height"}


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


class FakeVision(VisionProvider):
    def __init__(self, responses: list[str | Exception] | None = None) -> None:
        self._responses = list(responses or [])
        self.requests: list[VisionRequest] = []

    @property
    def provider_id(self) -> str:
        return "fake_vision"

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        self.requests.append(request)
        if not self._responses:
            raise AssertionError("FakeVision received an unexpected request")
        nxt = self._responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return VisionResponse(text=nxt, model="fake-vision")


def _sample_objective(number: int = 1) -> ObjectiveChunk:
    return ObjectiveChunk(
        number=number,
        slug="os-shell-and-kernel",
        title="OS Shell and Kernel Roles",
        concepts_md=(
            "The shell is the command interpreter between users and the OS kernel. "
            "The MMU handles virtual-to-physical address translation in hardware."
        ),
        quiz_prompt="Draw the relationship between User, Shell, Kernel, and Hardware.",
        quiz_rubric=[
            "Shows User -> Shell -> Kernel -> Hardware",
            "Labels Shell as command interpreter",
            "Labels Kernel as resource manager",
        ],
    )


def _sample_mcq_item(*, correct_answer: str = "A") -> QuizItem:
    return QuizItem(
        item_id="obj-01-q1",
        format="mcq",
        source="exam_matched",
        exam_question_id="q-1",
        prompt="Which OS component acts primarily as the command interpreter?",
        options=[
            ExamOption(label="A", text="Shell"),
            ExamOption(label="B", text="MMU"),
            ExamOption(label="C", text="Scheduler"),
            ExamOption(label="D", text="DMA controller"),
        ],
        correct_answer=correct_answer,
        rubric=["Identifies the shell as the command interpreter"],
        explanation_hint="The shell interprets user commands; the MMU translates virtual addresses.",
    )


def _assert_valid_dsl_actions(
    actions: list[dict[str, Any]], *, allowed_target_ids: set[str] | None = None
) -> None:
    allowed = allowed_target_ids or set()
    for raw in actions:
        assert not (_COORD_KEYS & raw.keys()), f"Raw coordinate keys leaked: {raw}"
        parsed = _LEAF_ACTION_ADAPTER.validate_python(raw)
        if parsed.type == "annotate":
            assert parsed.target_id in allowed, (
                f"annotate referenced nonexistent target_id {parsed.target_id!r}"
            )


def test_quiz_manager_loads_exam_alignment_and_strips_correct_answer(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    store = ExamVaultStore(vault)
    lecture_slug = "os-ch1"
    mcq = _sample_mcq_item(correct_answer="A")
    short = QuizItem(
        item_id="obj-01-q2",
        format="short_answer",
        source="exam_style_generated",
        prompt="Explain why dual-mode operation protects the kernel.",
        correct_answer="Privileged instructions trap when executed in user mode.",
        rubric=["Mentions user mode vs kernel mode", "Mentions trap on privileged instruction"],
    )
    alignment = LectureExamAlignment(
        exam_slug="os-midterm-2025",
        exam_title="OS Midterm 2025",
        alignment_mode="matched_questions",
        style_summary="4-option conceptual MCQs and concise short answers.",
        matched_question_ids=["q-1"],
        objective_quizzes={1: [mcq, short]},
    )
    store.write_lecture_exam_alignment(lecture_slug, alignment)

    mgr = QuizManager(vault, lecture_slug)
    assert mgr.active is None

    state = mgr.start_quiz(_sample_objective(1), lesson_board_filename="board-01.excalidraw")
    assert isinstance(state, ActiveQuizState)
    assert mgr.active is state
    assert state.exam_slug == "os-midterm-2025"
    assert state.alignment_mode == "matched_questions"
    assert state.lesson_board_filename == "board-01.excalidraw"
    assert len(state.items) == 2
    assert mgr.current_item() is not None
    assert mgr.current_item().item_id == "obj-01-q1"
    assert mgr.get_item("obj-01-q2") is not None

    # Security guardrail: client_items MUST omit correct_answer
    client_items = mgr.client_items()
    assert len(client_items) == 2
    for payload in client_items:
        assert "prompt" in payload
        assert "options" in payload
        assert "correct_answer" not in payload
    assert [opt["label"] for opt in client_items[0]["options"]] == ["A", "B", "C", "D"]

    # Telemetry & progression
    assert mgr.record_hint() == 1
    assert mgr.record_hint("obj-01-q1") == 2
    assert mgr.record_attempt("obj-01-q1", passed=False) == 1
    assert mgr.record_attempt("obj-01-q1", passed=True) == 2
    assert "obj-01-q1" in state.passed_items

    has_next, next_idx = mgr.advance_item()
    assert (has_next, next_idx) == (True, 1)
    assert mgr.current_item().item_id == "obj-01-q2"
    assert mgr.advance_item() == (False, None)

    summary = mgr.close_quiz()
    assert mgr.active is None
    assert summary["objective_number"] == 1
    assert summary["passed_count"] == 1
    assert summary["total_items"] == 2
    assert summary["lesson_board_filename"] == "board-01.excalidraw"


def test_quiz_manager_falls_back_to_default_whiteboard_when_unaligned(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    mgr = QuizManager(vault, "legacy-lecture")
    obj = _sample_objective(2)

    state = mgr.start_quiz(obj, lesson_board_filename=None)
    assert state.alignment_mode == "none"
    assert state.exam_slug is None
    assert len(state.items) == 1
    item = state.items[0]
    assert item.format == "whiteboard_draw"
    assert item.source == "default_whiteboard"
    assert item.starter_actions == []
    assert item.prompt == obj.quiz_prompt
    assert item.rubric == obj.quiz_rubric

    # Even with alignment present, format_override="whiteboard_draw" forces whiteboard quiz
    store = ExamVaultStore(vault)
    store.write_lecture_exam_alignment(
        "legacy-lecture",
        LectureExamAlignment(
            exam_slug="exam-1",
            exam_title="Exam 1",
            alignment_mode="matched_questions",
            objective_quizzes={2: [_sample_mcq_item()]},
        ),
    )
    override_state = mgr.start_quiz(
        obj, lesson_board_filename="b.excalidraw", format_override="whiteboard_draw"
    )
    assert len(override_state.items) == 1
    assert override_state.items[0].format == "whiteboard_draw"
    assert override_state.items[0].source == "default_whiteboard"


def test_grade_mcq_exact_match_and_wrong_distractor_explanation() -> None:
    obj = _sample_objective(1)
    item = _sample_mcq_item(correct_answer="A")

    # 1. Exact match (with lowercase + punctuation normalization) -> 0 Vision, 0 LLM calls
    llm_unused = FakeLLM([])
    vision_unused = FakeVision([])
    pass_res = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm_unused,
            vision_provider=vision_unused,
            selected_option="a)",
            attempt_number=1,
            hints_used=0,
            has_next_item=True,
            next_index=1,
        )
    )
    assert isinstance(pass_res, QuizGradeResult)
    assert pass_res.passed is True
    assert pass_res.graded_via == "answer_key"
    assert pass_res.correct_answer == "A"
    assert pass_res.answering_style_notes != ""
    assert pass_res.has_next_item is True
    assert pass_res.next_index == 1
    assert pass_res.can_retry is False
    assert len(vision_unused.requests) == 0
    assert len(llm_unused.requests) == 0

    # 2. Wrong distractor -> calls quiz_explain_mistake.md via complete_structured
    llm_explain = FakeLLM(
        [
            json.dumps(
                {
                    "explanation": "The MMU translates virtual addresses, while the Shell interprets user commands.",
                    "answering_style_notes": "Selected option B (MMU) instead of A (Shell)",
                }
            )
        ]
    )
    miss_res = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm_explain,
            vision_provider=vision_unused,
            selected_option="B",
            attempt_number=1,
            hints_used=1,
        )
    )
    assert isinstance(miss_res, QuizGradeResult)
    assert miss_res.passed is False
    assert miss_res.graded_via == "answer_key"
    assert miss_res.correct_answer == "A"
    assert "MMU" in miss_res.feedback
    assert "Shell" in miss_res.feedback
    assert miss_res.answering_style_notes == "Selected option B (MMU) instead of A (Shell)"
    assert miss_res.hints_used == 1
    assert miss_res.can_retry is True
    assert len(vision_unused.requests) == 0
    assert len(llm_explain.requests) == 1

    # 3. Deterministic fallback if LLM fails during distractor explanation
    llm_broken = FakeLLM([ProviderUnavailableError("local server busy")])
    fallback_res = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm_broken,
            vision_provider=None,
            selected_option="MMU",  # option text match!
            attempt_number=2,
        )
    )
    assert isinstance(fallback_res, QuizGradeResult)
    assert fallback_res.passed is False
    assert fallback_res.graded_via == "answer_key"
    assert fallback_res.correct_answer == "A"
    assert item.explanation_hint in fallback_res.feedback
    assert "B" in fallback_res.answering_style_notes
    assert "A" in fallback_res.answering_style_notes

    # 4. Multi-word text starting with "A " must NOT falsely normalize to option "A"
    timer_item = QuizItem(
        item_id="obj-01-q-timer",
        format="mcq",
        source="exam_matched",
        prompt="Which component acts as the command interpreter?",
        options=[
            ExamOption(label="A", text="Shell"),
            ExamOption(label="B", text="A hardware timer."),
        ],
        correct_answer="A",
        explanation_hint="The shell interprets commands.",
    )
    llm_timer = FakeLLM([ProviderUnavailableError("skip")])
    timer_res = asyncio.run(
        grade_quiz_submission(
            item=timer_item,
            objective=obj,
            language="en",
            llm_provider=llm_timer,
            vision_provider=None,
            selected_option="A hardware timer",
        )
    )
    assert isinstance(timer_res, QuizGradeResult)
    assert timer_res.passed is False
    assert timer_res.graded_via == "answer_key"

    # 5. Keyless MCQ (no correct_answer in exam) grades via text_rubric
    keyless_item = _sample_mcq_item(correct_answer="")
    llm_keyless = FakeLLM(
        [
            json.dumps(
                {
                    "passed": True,
                    "feedback": "Shell is indeed the command interpreter.",
                    "mistake_notes": [],
                    "answering_style_notes": "Solid conceptual match on keyless MCQ",
                }
            )
        ]
    )
    keyless_res = asyncio.run(
        grade_quiz_submission(
            item=keyless_item,
            objective=obj,
            language="en",
            llm_provider=llm_keyless,
            vision_provider=None,
            selected_option="A",
        )
    )
    assert isinstance(keyless_res, QuizGradeResult)
    assert keyless_res.passed is True
    assert keyless_res.graded_via == "text_rubric"
    assert keyless_res.correct_answer is None


def test_grade_short_answer_via_text_rubric() -> None:
    obj = _sample_objective(1)
    item = QuizItem(
        item_id="obj-01-sa1",
        format="short_answer",
        source="exam_style_generated",
        prompt="Why does the OS separate user mode from kernel mode?",
        correct_answer="To stop user programs from running privileged hardware instructions directly.",
        rubric=[
            "Distinguishes user mode and kernel mode",
            "Explains hardware protection of privileged instructions",
        ],
    )
    llm = FakeLLM(
        [
            json.dumps(
                {
                    "passed": True,
                    "feedback": "Good explanation of mode bit protection against privileged instructions.",
                    "mistake_notes": [],
                    "answering_style_notes": "Concise and accurate short answer",
                }
            )
        ]
    )
    res = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm,
            vision_provider=None,
            text_answer="User mode blocks privileged instructions so apps cannot corrupt hardware directly.",
            attempt_number=1,
            hints_used=0,
        )
    )
    assert isinstance(res, QuizGradeResult)
    assert res.passed is True
    assert res.graded_via == "text_rubric"
    assert res.answering_style_notes == "Concise and accurate short answer"
    assert res.correct_answer == item.correct_answer
    assert len(llm.requests) == 1
    assert llm.requests[0].enable_thinking is False


def test_grade_whiteboard_draw_vision_success_and_mistake_annotations() -> None:
    obj = _sample_objective(1)
    item = QuizItem(
        item_id="obj-01-wb1",
        format="whiteboard_draw",
        source="default_whiteboard",
        prompt=obj.quiz_prompt,
        rubric=obj.quiz_rubric,
        starter_actions=[
            {"type": "add_node", "id": "user_node", "kind": "box", "label": "User", "zone": "left"}
        ],
    )
    vision_json = json.dumps(
        {
            "passed": False,
            "feedback": "You drew User and Kernel, but missed the Shell layer in between.",
            "mistake_notes": ["Missing Shell node between User and Kernel"],
            "board_annotations": [
                {"target_label": "User", "note": "Connect User to Shell first"},
                {"target_label": "Kernel", "note": "Label Kernel as resource manager"},
            ],
            "answering_style_notes": "Skips intermediate layers and edge labels",
        }
    )
    vision = FakeVision([f"<think>checking diagram</think>\n```json\n{vision_json}\n```"])
    llm_unused = FakeLLM([])

    res = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm_unused,
            vision_provider=vision,
            canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake-png-bytes",
            student_elements=[{"id": "raw-1", "type": "text", "text": "Kernel"}],
            attempt_number=1,
            hints_used=1,
        )
    )
    assert isinstance(res, QuizGradeResult)
    assert res.passed is False
    assert res.graded_via == "vision"
    assert res.answering_style_notes == "Skips intermediate layers and edge labels"
    assert len(res.mistake_notes) == 1
    assert len(res.board_actions) == 2
    # "User" matches starter semanticId "user_node" -> annotate; "Kernel" has no semanticId -> safe note
    assert res.board_actions[0]["type"] == "annotate"
    assert res.board_actions[0]["target_id"] == "user_node"
    assert res.board_actions[1]["type"] == "add_node"
    assert res.board_actions[1]["kind"] == "note"
    assert res.board_actions[1]["zone"] == "bottom"
    _assert_valid_dsl_actions(res.board_actions, allowed_target_ids={"user_node"})
    assert len(vision.requests) == 1
    assert vision.requests[0].max_tokens == 600
    assert len(llm_unused.requests) == 0


def test_grade_whiteboard_draw_vision_unavailable_triggers_verbal_fallback() -> None:
    obj = _sample_objective(1)
    item = QuizItem(
        item_id="obj-01-wb1",
        format="whiteboard_draw",
        source="default_whiteboard",
        prompt=obj.quiz_prompt,
        rubric=obj.quiz_rubric,
        starter_actions=[],
    )
    vision_down = FakeVision([VisionUnavailableError("mmproj not loaded")])
    llm = FakeLLM(
        [
            json.dumps(
                {
                    "passed": False,
                    "feedback": "Good start explaining the shell, but add the kernel layer to hardware.",
                    "mistake_notes": ["Did not mention kernel resource management"],
                    "board_annotations": [
                        {"target_label": "Shell", "note": "Point Shell arrow into Kernel"}
                    ],
                    "answering_style_notes": "Verbal explanation omits kernel role",
                }
            )
        ]
    )

    # 1. Vision raises VisionUnavailableError -> NeedsVerbalFallback
    step1 = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm,
            vision_provider=vision_down,
            canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake",
            student_elements=[{"type": "text", "text": "Shell"}],
        )
    )
    assert isinstance(step1, NeedsVerbalFallback)
    assert step1.item_id == item.item_id
    assert "mmproj" in step1.reason
    assert step1.prompt.strip() != ""

    # 2. vision_provider=None also triggers NeedsVerbalFallback
    step_none = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="ar-EG",
            llm_provider=llm,
            vision_provider=None,
            canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake",
        )
    )
    assert isinstance(step_none, NeedsVerbalFallback)
    assert step_none.item_id == item.item_id

    # 3. Submitting verbal_walkthrough grades via FakeLLM with graded_via="verbal_fallback"
    step2 = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=llm,
            vision_provider=vision_down,
            student_elements=[{"type": "text", "text": "Shell"}],
            verbal_walkthrough="I drew the user sending commands to the shell and then straight to hardware.",
            attempt_number=2,
        )
    )
    assert isinstance(step2, QuizGradeResult)
    assert step2.passed is False
    assert step2.graded_via == "verbal_fallback"
    assert step2.answering_style_notes == "Verbal explanation omits kernel role"
    assert len(step2.board_actions) == 1
    assert step2.board_actions[0]["type"] == "add_node"
    assert step2.board_actions[0]["kind"] == "note"
    assert step2.board_actions[0]["zone"] == "bottom"
    _assert_valid_dsl_actions(step2.board_actions)
    assert len(llm.requests) == 1


def test_parse_vision_grade_handles_single_object_string_and_scalar_fields() -> None:
    obj = _sample_objective(1)
    item = QuizItem(
        item_id="obj-01-wb-malformed",
        format="whiteboard_draw",
        source="default_whiteboard",
        prompt=obj.quiz_prompt,
        rubric=obj.quiz_rubric,
        starter_actions=[],
    )
    # 1. Single dict for board_annotations + scalar mistake_notes
    single_obj_json = json.dumps(
        {
            "passed": False,
            "feedback": "Add an arrow from Shell to Kernel.",
            "mistake_notes": 123,
            "board_annotations": {"target_label": "Shell", "note": "Add arrow to Kernel"},
            "answering_style_notes": "Omits arrows",
        }
    )
    res1 = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=FakeLLM([]),
            vision_provider=FakeVision([single_obj_json]),
            canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake",
        )
    )
    assert isinstance(res1, QuizGradeResult)
    assert res1.passed is False
    assert res1.mistake_notes == []
    assert len(res1.board_actions) == 1
    assert "Add arrow to Kernel" in res1.board_actions[0]["label"]
    _assert_valid_dsl_actions(res1.board_actions)

    # 2. String board_annotations (must produce 1 note, not per-character notes) + bool scalar
    str_ann_json = json.dumps(
        {
            "passed": False,
            "feedback": "Label the kernel box.",
            "mistake_notes": "Missing label",
            "board_annotations": "Label Kernel box",
            "answering_style_notes": "",
        }
    )
    res2 = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=FakeLLM([]),
            vision_provider=FakeVision([str_ann_json]),
            canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake",
        )
    )
    assert isinstance(res2, QuizGradeResult)
    assert len(res2.board_actions) == 1
    assert res2.board_actions[0]["label"] == "Label Kernel box"

    # 3. Non-iterable scalar board_annotations (true / 0) must not crash
    scalar_json = json.dumps(
        {
            "passed": True,
            "feedback": "Looks complete.",
            "mistake_notes": True,
            "board_annotations": True,
            "answering_style_notes": "",
        }
    )
    res3 = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=FakeLLM([]),
            vision_provider=FakeVision([scalar_json]),
            canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake",
        )
    )
    assert isinstance(res3, QuizGradeResult)
    assert res3.passed is True
    assert res3.mistake_notes == []
    assert res3.board_actions == []


def test_structured_response_schemas_are_strict_and_all_required() -> None:
    for cls in (_McqMistakeResponse, _TextGradeResponse, _BoardAnnotation, _CanvasGradeResponse):
        schema = cls.model_json_schema()
        assert schema.get("additionalProperties") is False, f"{cls.__name__} must forbid extra"
        props = set(schema.get("properties", {}).keys())
        required = set(schema.get("required", []))
        assert props == required, f"{cls.__name__} must require every property without defaults"


def test_whiteboard_missing_canvas_with_vision_available_uses_empty_snapshot_prompt() -> None:
    obj = _sample_objective(1)
    item = QuizItem(
        item_id="obj-01-wb-empty",
        format="whiteboard_draw",
        source="default_whiteboard",
        prompt="Draw the shell-to-kernel interaction.",
        rubric=["Shows User -> Shell -> Kernel"],
    )
    vision = FakeVision([])

    res = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="en",
            llm_provider=FakeLLM([]),
            vision_provider=vision,
            canvas_png_bytes=None,
            student_elements=[],
        )
    )
    assert isinstance(res, NeedsVerbalFallback)
    assert "unavailable" not in res.prompt.lower()
    assert "empty" in res.prompt.lower() or "snapshot" in res.prompt.lower()
    assert len(vision.requests) == 0


def test_vision_empty_content_triggers_verbal_fallback_not_silent_fail() -> None:
    obj = _sample_objective(1)
    item = QuizItem(
        item_id="obj-01-wb-empty-resp",
        format="whiteboard_draw",
        source="default_whiteboard",
        prompt="Draw the shell-to-kernel interaction.",
        rubric=["Shows User -> Shell -> Kernel"],
    )

    for raw_text in ("", "   ", "<think>Exhausted thinking tokens with no final answer.</think>"):
        vision = FakeVision([raw_text])
        res = asyncio.run(
            grade_quiz_submission(
                item=item,
                objective=obj,
                language="en",
                llm_provider=FakeLLM([]),
                vision_provider=vision,
                canvas_png_bytes=b"\x89PNG\r\n\x1a\nfake",
            )
        )
        assert isinstance(res, NeedsVerbalFallback), f"Expected NeedsVerbalFallback for raw={raw_text!r}, got {res!r}"
        assert res.item_id == item.item_id
        assert "empty" in res.reason.lower()


def test_student_elements_summary_preserves_spatial_coords_and_ar_eg_feedback_localized(
    caplog: pytest.LogCaptureFixture,
) -> None:
    import logging
    from app.session.quiz_grader import _summarize_student_elements

    elements = [
        {
            "id": "rect-1",
            "type": "rectangle",
            "text": "VPN",
            "x": 120.4,
            "y": 45.7,
            "width": 160.2,
            "height": 64.9,
            "customData": {"semanticId": "vpn_box", "label": "VPN"},
        }
    ]
    parsed = json.loads(_summarize_student_elements(elements))
    assert len(parsed) == 1
    assert parsed[0]["id"] == "rect-1"
    for key in ("x", "y", "width", "height"):
        assert key in parsed[0], f"Missing spatial coordinate {key!r} in summary: {parsed[0]}"
        assert isinstance(parsed[0][key], (int, float))

    obj = _sample_objective(1)
    item = _sample_mcq_item(correct_answer="A")

    # Correct MCQ in ar-EG must return Arabic feedback (not hardcoded English "Correct!").
    ar_pass = asyncio.run(
        grade_quiz_submission(
            item=item,
            objective=obj,
            language="ar-EG",
            llm_provider=FakeLLM([]),
            vision_provider=None,
            selected_option="A",
        )
    )
    assert isinstance(ar_pass, QuizGradeResult)
    assert ar_pass.passed is True
    assert "Correct!" not in ar_pass.feedback
    assert any("\u0600" <= ch <= "\u06ff" for ch in ar_pass.feedback)

    # Wrong MCQ fallback in ar-EG must localize feedback AND log warning on LLM explain error.
    with caplog.at_level(logging.WARNING, logger="app.session.quiz_grader"):
        ar_miss = asyncio.run(
            grade_quiz_submission(
                item=item,
                objective=obj,
                language="ar-EG",
                llm_provider=FakeLLM([ProviderUnavailableError("llm timeout")]),
                vision_provider=None,
                selected_option="B",
            )
        )
    assert isinstance(ar_miss, QuizGradeResult)
    assert ar_miss.passed is False
    assert "Not quite" not in ar_miss.feedback
    assert any("\u0600" <= ch <= "\u06ff" for ch in ar_miss.feedback)
    assert any("llm timeout" in rec.getMessage() for rec in caplog.records)

    # cancel_event must be accepted by grade_quiz_submission and passed to llm.complete.
    received_events: list[asyncio.Event | None] = []

    class _RecordingLLM(FakeLLM):
        async def complete(
            self, request: LLMRequest, cancel_event: asyncio.Event | None = None
        ) -> LLMResponse:
            received_events.append(cancel_event)
            return await super().complete(request, cancel_event=cancel_event)

    cancel_ev = asyncio.Event()
    llm_rec = _RecordingLLM(
        [
            json.dumps(
                {
                    "passed": True,
                    "feedback": "Good.",
                    "mistake_notes": [],
                    "answering_style_notes": "Clear",
                }
            )
        ]
    )
    short_item = QuizItem(
        item_id="obj-01-sa-cancel",
        format="short_answer",
        source="exam_style_generated",
        prompt="What does the shell do?",
        rubric=["Command interpreter"],
    )
    sa_res = asyncio.run(
        grade_quiz_submission(
            item=short_item,
            objective=obj,
            language="en",
            llm_provider=llm_rec,
            vision_provider=None,
            text_answer="It interprets commands.",
            cancel_event=cancel_ev,
        )
    )
    assert isinstance(sa_res, QuizGradeResult)
    assert received_events == [cancel_ev]


def test_live_quiz_grading_forces_reasoning_mode_off() -> None:
    obj = _sample_objective()
    llm = FakeLLM(
        [
            json.dumps(
                {
                    "passed": True,
                    "feedback": "Accurate summary.",
                    "mistake_notes": [],
                    "answering_style_notes": "Concise",
                }
            ),
            json.dumps(
                {
                    "explanation": "Option A is the command interpreter.",
                    "answering_style_notes": "Confused kernel and shell.",
                }
            ),
        ]
    )
    short_item = QuizItem(
        item_id="obj-01-sa-reason",
        format="short_answer",
        source="exam_style_generated",
        prompt="What is the shell's role?",
        rubric=["Command interpreter"],
    )
    mcq_item = QuizItem(
        item_id="obj-01-mcq-reason",
        format="mcq",
        source="exam_matched",
        prompt="Which component interprets user commands?",
        options=[ExamOption(label="A", text="Shell"), ExamOption(label="B", text="MMU")],
        correct_answer="A",
    )

    sa_res = asyncio.run(
        grade_quiz_submission(
            item=short_item,
            objective=obj,
            language="en",
            llm_provider=llm,
            vision_provider=None,
            text_answer="The shell interprets user commands.",
        )
    )
    mcq_res = asyncio.run(
        grade_quiz_submission(
            item=mcq_item,
            objective=obj,
            language="en",
            llm_provider=llm,
            vision_provider=None,
            selected_option="B",
        )
    )
    assert isinstance(sa_res, QuizGradeResult) and sa_res.passed is True
    assert isinstance(mcq_res, QuizGradeResult) and mcq_res.passed is False
    assert len(llm.requests) == 2
    assert all(req.reasoning_mode == "off" for req in llm.requests)
    assert all(req.enable_thinking is False for req in llm.requests)
