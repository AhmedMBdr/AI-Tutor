from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.models.session import SessionMode
from app.vault.exam_models import AlignmentMode, QuizItem
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import ObjectiveChunk

GradedVia = Literal["answer_key", "text_rubric", "vision", "verbal_fallback"]


class QuizGradeResult(BaseModel):
    item_id: str
    passed: bool
    feedback: str
    correct_answer: str | None = None
    mistake_notes: list[str] = Field(default_factory=list)
    board_actions: list[dict[str, Any]] = Field(default_factory=list)
    graded_via: GradedVia
    answering_style_notes: str = ""
    hints_used: int = 0
    attempt_number: int = 1
    can_retry: bool = True
    has_next_item: bool = False
    next_index: int | None = None


class NeedsVerbalFallback(BaseModel):
    item_id: str
    reason: str
    prompt: str


class ActiveQuizState(BaseModel):
    objective_number: int
    items: list[QuizItem]
    current_index: int = 0
    attempts_by_item: dict[str, int] = Field(default_factory=dict)
    hints_by_item: dict[str, int] = Field(default_factory=dict)
    passed_items: set[str] = Field(default_factory=set)
    lesson_board_filename: str | None = None
    awaiting_verbal_walkthrough: bool = False
    pending_student_elements: list[dict[str, Any]] = Field(default_factory=list)
    exam_slug: str | None = None
    exam_title: str = ""
    alignment_mode: AlignmentMode = "none"
    prior_mode: SessionMode = "main"


def _default_whiteboard_item(objective: ObjectiveChunk) -> QuizItem:
    prompt = (
        objective.quiz_prompt.strip()
        or f"Draw and label the key diagram for {objective.title}."
    )
    return QuizItem(
        item_id=f"obj-{objective.number:02d}-wb-1",
        format="whiteboard_draw",
        source="default_whiteboard",
        exam_question_id=None,
        prompt=prompt,
        options=[],
        correct_answer="",
        rubric=list(objective.quiz_rubric),
        explanation_hint="",
        starter_actions=[],
    )


class QuizManager:
    """Manages active objective quiz state, alignment loading, and answer-key redaction."""

    def __init__(self, vault: VaultManager, lecture_slug: str) -> None:
        self._vault = vault
        self._store = ExamVaultStore(vault)
        self._lecture_slug = lecture_slug
        self._active: ActiveQuizState | None = None

    @property
    def active(self) -> ActiveQuizState | None:
        return self._active

    def start_quiz(
        self,
        objective: ObjectiveChunk,
        *,
        lesson_board_filename: str | None,
        format_override: Literal["whiteboard_draw"] | None = None,
        prior_mode: SessionMode = "main",
    ) -> ActiveQuizState:
        alignment = self._store.read_lecture_exam_alignment(self._lecture_slug)
        items: list[QuizItem] = []
        if format_override != "whiteboard_draw" and alignment is not None:
            raw_items = alignment.objective_quizzes.get(objective.number, [])
            items = [item.model_copy(deep=True) for item in raw_items]
        if not items:
            items = [_default_whiteboard_item(objective)]

        self._active = ActiveQuizState(
            objective_number=objective.number,
            items=items,
            current_index=0,
            lesson_board_filename=lesson_board_filename,
            exam_slug=alignment.exam_slug if alignment is not None else None,
            exam_title=alignment.exam_title if alignment is not None else "",
            alignment_mode=alignment.alignment_mode if alignment is not None else "none",
            prior_mode=prior_mode,
        )
        return self._active

    def current_item(self) -> QuizItem | None:
        if self._active is None:
            return None
        idx = self._active.current_index
        if 0 <= idx < len(self._active.items):
            return self._active.items[idx]
        return None

    def get_item(self, item_id: str) -> QuizItem | None:
        if self._active is None:
            return None
        for item in self._active.items:
            if item.item_id == item_id:
                return item
        return None

    def record_hint(self, item_id: str | None = None) -> int:
        if self._active is None:
            return 0
        target_id = item_id
        if target_id is None:
            current = self.current_item()
            if current is None:
                return 0
            target_id = current.item_id
        count = self._active.hints_by_item.get(target_id, 0) + 1
        self._active.hints_by_item[target_id] = count
        return count

    def record_attempt(self, item_id: str, passed: bool) -> int:
        if self._active is None:
            return 0
        count = self._active.attempts_by_item.get(item_id, 0) + 1
        self._active.attempts_by_item[item_id] = count
        if passed:
            self._active.passed_items.add(item_id)
        return count

    def advance_item(self) -> tuple[bool, int | None]:
        if self._active is None:
            return False, None
        next_idx = self._active.current_index + 1
        if next_idx < len(self._active.items):
            self._active.current_index = next_idx
            self._active.awaiting_verbal_walkthrough = False
            self._active.pending_student_elements = []
            return True, next_idx
        return False, None

    def client_items(self) -> list[dict[str, Any]]:
        """Serialize active items for the client while strictly omitting correct_answer."""
        if self._active is None:
            return []
        return [
            item.model_dump(exclude={"correct_answer"})
            for item in self._active.items
        ]

    def close_quiz(self) -> dict[str, Any]:
        state = self._active
        self._active = None
        if state is None:
            return {
                "objective_number": None,
                "total_items": 0,
                "passed_count": 0,
                "passed_items": [],
                "attempts_by_item": {},
                "hints_by_item": {},
                "total_attempts": 0,
                "total_hints": 0,
                "lesson_board_filename": None,
                "exam_slug": None,
                "exam_title": "",
                "alignment_mode": "none",
                "all_passed": False,
                "prior_mode": None,
            }
        return {
            "objective_number": state.objective_number,
            "total_items": len(state.items),
            "passed_count": len(state.passed_items),
            "passed_items": sorted(state.passed_items),
            "attempts_by_item": dict(state.attempts_by_item),
            "hints_by_item": dict(state.hints_by_item),
            "total_attempts": sum(state.attempts_by_item.values()),
            "total_hints": sum(state.hints_by_item.values()),
            "lesson_board_filename": state.lesson_board_filename,
            "exam_slug": state.exam_slug,
            "exam_title": state.exam_title,
            "alignment_mode": state.alignment_mode,
            "all_passed": bool(state.items) and len(state.passed_items) >= len(state.items),
            "prior_mode": state.prior_mode,
        }
