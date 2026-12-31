from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable
import contextlib
import logging
import time
from typing import Any, Literal

from app.models.session import SessionMode
from app.providers.base import VisionProvider
from app.providers.errors import ModelNotInstalledError, ProviderCancelledError, ProviderUnavailableError
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import SessionOrchestrator
from app.session.prompts import classify_user_utterance
from app.session.quiz_grader import grade_quiz_submission
from app.session.quiz_manager import ActiveQuizState, NeedsVerbalFallback, QuizGradeResult
from app.vault.exam_models import QuizItem

logger = logging.getLogger(__name__)


def _consume_quiz_task_result(done_task: asyncio.Task[None]) -> None:
    with contextlib.suppress(asyncio.CancelledError):
        exc = done_task.exception()
        if exc is not None:
            logger.warning("Background quiz grading task failed: %s", exc)

_MAX_CANVAS_PNG_BYTES = 6 * 1024 * 1024
_MAX_CANVAS_B64_CHARS = 9 * 1024 * 1024


def _resolve_vision(providers: ProviderRegistry) -> VisionProvider | None:
    getter = getattr(providers, "get_vision", None)
    if not callable(getter):
        return None
    try:
        return getter()
    except Exception:
        return None


def _is_vision_available(vision: VisionProvider | None) -> bool:
    if vision is None:
        return False
    checker = getattr(vision, "is_available", None)
    if callable(checker):
        try:
            return bool(checker())
        except Exception:
            return False
    if getattr(vision, "_mmproj_enabled", True) is False:
        return False
    pid = getattr(vision, "provider_id", "")
    if pid == "gemini_free_vision" and not str(getattr(vision, "_api_key", "")).strip():
        return False
    if pid in ("local_llama_vision", "openai_compatible_vision"):
        base_url = getattr(vision, "_base_url", None)
        return base_url is None or bool(str(base_url).strip())
    return True


def _decode_canvas_png(raw_b64: Any) -> bytes | None:
    if raw_b64 is None:
        return None
    if not isinstance(raw_b64, str):
        raise ValueError("canvas_png_b64 must be a base64 string.")
    text = raw_b64.strip()
    if not text:
        return None
    if "," in text and text.lower().startswith("data:"):
        text = text.split(",", 1)[1].strip()
    if len(text) > _MAX_CANVAS_B64_CHARS:
        raise ValueError("Canvas PNG payload exceeds maximum allowed size.")
    try:
        data = base64.b64decode("".join(text.split()), validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValueError(f"Invalid base64 canvas PNG: {exc}") from exc
    if len(data) > _MAX_CANVAS_PNG_BYTES:
        raise ValueError("Decoded canvas PNG exceeds maximum allowed size.")
    return data or None


def _opt_str(raw: Any) -> str | None:
    return raw if isinstance(raw, str) else None


class QuizWsHandlers:
    def __init__(
        self,
        orchestrator: SessionOrchestrator,
        providers: ProviderRegistry,
        safe_send: Callable[[dict[str, Any]], Awaitable[None]],
        cancel_active_work: Callable[[], Awaitable[None]],
        send_error: Callable[[str, str], Awaitable[None]],
        send_session_state: Callable[[], Awaitable[None]],
    ) -> None:
        self.orchestrator = orchestrator
        self.providers = providers
        self._safe_send = safe_send
        self._cancel_active_work = cancel_active_work
        self._send_error = send_error
        self._send_session_state = send_session_state
        self._active_quiz_task: asyncio.Task[None] | None = None
        self._active_quiz_cancel: asyncio.Event | None = None

    async def cancel_active_quiz_task(self) -> None:
        task = self._active_quiz_task
        cancel_ev = self._active_quiz_cancel
        self._active_quiz_task = None
        self._active_quiz_cancel = None
        if cancel_ev is not None:
            cancel_ev.set()
        if task is not None and not task.done():
            task.cancel()
            await asyncio.wait({task}, timeout=0.05)

    async def _emit_item_ready(self, active: ActiveQuizState, *, is_retry: bool) -> None:
        items = self.orchestrator.quiz_manager.client_items()
        await self._safe_send({
            "type": "QUIZ_ITEM_READY",
            "turn_seq": self.orchestrator.next_turn_seq(),
            "objective_number": active.objective_number,
            "item": items[active.current_index],
            "current_index": active.current_index,
            "total_items": len(items),
            "is_retry": is_retry,
        })
        await self._send_session_state()

    async def on_start_quiz(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        existing = self.orchestrator.quiz_manager.active
        prior_mode: SessionMode = (
            existing.prior_mode if existing is not None and existing.prior_mode != "quiz"
            else (self.orchestrator.mode if self.orchestrator.mode != "quiz" else "main")
        )
        board_scene = raw_msg.get("board_scene")
        lesson_board = self.orchestrator.save_board_for_quiz(board_scene) if isinstance(board_scene, dict) else None
        fmt_override = "whiteboard_draw" if raw_msg.get("format_override") == "whiteboard_draw" else None
        state = self.orchestrator.quiz_manager.start_quiz(
            self.orchestrator.current_objective,
            lesson_board_filename=lesson_board, format_override=fmt_override, prior_mode=prior_mode,
        )
        self.orchestrator.mode = "quiz"
        items = self.orchestrator.quiz_manager.client_items()
        await self._safe_send({
            "type": "QUIZ_STARTED",
            "turn_seq": self.orchestrator.next_turn_seq(),
            "objective_number": state.objective_number,
            "quiz_prompt": items[0]["prompt"] if items else self.orchestrator.current_objective.quiz_prompt,
            "items": items,
            "current_index": state.current_index,
            "vision_available": _is_vision_available(_resolve_vision(self.providers)),
            "exam_alignment_mode": state.alignment_mode,
            "exam_title": state.exam_title,
            "lesson_board_filename": state.lesson_board_filename,
        })
        await self._send_session_state()

    async def on_submit_quiz(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        await self._spawn_submission(raw_msg)

    async def _spawn_submission(self, raw_msg: dict[str, Any]) -> None:
        active = self.orchestrator.quiz_manager.active
        if self.orchestrator.mode != "quiz" or active is None:
            await self._send_error("quiz_not_active", "No active quiz session.")
            return
        raw_item_id = _opt_str(raw_msg.get("item_id"))
        if not raw_item_id or not raw_item_id.strip():
            await self._send_error("invalid_quiz_item", "SUBMIT_QUIZ requires a valid item_id.")
            return
        item = self.orchestrator.quiz_manager.get_item(raw_item_id.strip())
        if item is None:
            await self._send_error("invalid_quiz_item", f"Unknown quiz item: {raw_item_id!r}")
            return
        current_item = self.orchestrator.quiz_manager.current_item()
        if current_item is None or item.item_id != current_item.item_id:
            await self._send_error(
                "invalid_quiz_item",
                f"Submitted item {item.item_id!r} does not match current quiz item {current_item.item_id if current_item else None!r}.",
            )
            return
        try:
            canvas_png_bytes = _decode_canvas_png(raw_msg.get("canvas_png_b64"))
        except ValueError as exc:
            await self._send_error("invalid_canvas_png", str(exc))
            return

        await self.cancel_active_quiz_task()
        cancel_ev = asyncio.Event()
        turn_seq = self.orchestrator.next_turn_seq()
        self._active_quiz_cancel = cancel_ev
        task = asyncio.create_task(
            self._grade_and_emit_submission(
                active=active, item=item, raw_msg=raw_msg,
                canvas_png_bytes=canvas_png_bytes, cancel_ev=cancel_ev, turn_seq=turn_seq,
            )
        )
        self._active_quiz_task = task
        task.add_done_callback(_consume_quiz_task_result)

    async def _grade_and_emit_submission(
        self, *, active: ActiveQuizState, item: QuizItem, raw_msg: dict[str, Any],
        canvas_png_bytes: bytes | None, cancel_ev: asyncio.Event, turn_seq: int,
    ) -> None:
        current_task = asyncio.current_task()

        def _is_stale() -> bool:
            return cancel_ev.is_set() or self.orchestrator.mode != "quiz" or self.orchestrator.quiz_manager.active is not active

        raw_els = raw_msg.get("student_elements")
        student_elements = [e for e in raw_els if isinstance(e, dict)] if isinstance(raw_els, list) else None
        item_idx = active.current_index
        has_next = (item_idx + 1) < len(active.items)
        t_grade = time.perf_counter()
        try:
            outcome = await grade_quiz_submission(
                item=item, objective=self.orchestrator.current_objective,
                language=self.orchestrator.language, llm_provider=self.providers.get_llm(),
                vision_provider=_resolve_vision(self.providers),
                selected_option=_opt_str(raw_msg.get("selected_option")),
                text_answer=_opt_str(raw_msg.get("text_answer")),
                canvas_png_bytes=canvas_png_bytes, student_elements=student_elements,
                verbal_walkthrough=_opt_str(raw_msg.get("verbal_walkthrough")),
                attempt_number=active.attempts_by_item.get(item.item_id, 0) + 1,
                hints_used=active.hints_by_item.get(item.item_id, 0),
                has_next_item=has_next, next_index=(item_idx + 1) if has_next else None,
                cancel_event=cancel_ev,
            )
            if _is_stale():
                return
            quiz_grade_ms = round((time.perf_counter() - t_grade) * 1000.0, 2)
            if isinstance(outcome, NeedsVerbalFallback):
                active.awaiting_verbal_walkthrough = True
                active.pending_student_elements = list(student_elements or [])
                await self._safe_send({
                    "type": "QUIZ_NEEDS_VERBAL_WALKTHROUGH", "turn_seq": turn_seq,
                    "item_id": outcome.item_id, "reason": outcome.reason, "prompt": outcome.prompt,
                })
                return

            assert isinstance(outcome, QuizGradeResult)
            audio_payload, quiz_tts_ms = await self._synthesize_feedback_audio(
                item.item_id, outcome.feedback, turn_seq=turn_seq, cancel_event=cancel_ev
            )
            if _is_stale():
                return
            active.awaiting_verbal_walkthrough = False
            active.pending_student_elements = []
            self.orchestrator.quiz_manager.record_attempt(item.item_id, outcome.passed)
            logger.info("[Quiz %s] grade=%.2fms tts=%.2fms", item.item_id, quiz_grade_ms, quiz_tts_ms)
            self.orchestrator.log_quiz_event(
                "quiz_attempt", objective_number=active.objective_number, item_id=item.item_id,
                passed=outcome.passed, attempt_number=outcome.attempt_number,
                teaching_style_failure=not outcome.passed, hints_used=outcome.hints_used,
                answering_style_notes=outcome.answering_style_notes, graded_via=outcome.graded_via,
                format=item.format, source=item.source,
                exam_slug=item.source_exam_slug or active.exam_slug, exam_question_id=item.exam_question_id,
            )
            await self._safe_send({
                "type": "QUIZ_RESULT", "turn_seq": turn_seq, **outcome.model_dump(mode="json"),
                "timings": {"quiz_grade_ms": quiz_grade_ms, "quiz_tts_ms": quiz_tts_ms},
            })
            if audio_payload is not None and not _is_stale():
                await self._safe_send(audio_payload)
        except (asyncio.CancelledError, ProviderCancelledError):
            return
        except Exception as exc:
            if not _is_stale():
                await self._send_error("quiz_grade_error", str(exc) or exc.__class__.__name__)
        finally:
            if self._active_quiz_task is current_task:
                self._active_quiz_task = None
                self._active_quiz_cancel = None

    async def _synthesize_feedback_audio(
        self, item_id: str, feedback: str, *, turn_seq: int, cancel_event: asyncio.Event | None = None
    ) -> tuple[dict[str, Any] | None, float]:
        text = feedback.strip()
        if not text:
            return None, 0.0
        t_tts = time.perf_counter()
        try:
            tts_res = await self.providers.get_tts().synthesize(
                text, language=self.orchestrator.language, cancel_event=cancel_event
            )
        except (asyncio.CancelledError, ProviderCancelledError):
            raise
        except (ModelNotInstalledError, ProviderUnavailableError, Exception) as exc:
            logger.info("Skipping quiz feedback TTS: %s", exc)
            return None, round((time.perf_counter() - t_tts) * 1000.0, 2)
        tts_ms = round((time.perf_counter() - t_tts) * 1000.0, 2)
        if not tts_res.audio_bytes:
            return None, tts_ms
        return {
            "type": "QUIZ_FEEDBACK_AUDIO", "turn_seq": turn_seq, "item_id": item_id,
            "media_type": tts_res.media_type, "voice": tts_res.voice,
            "audio_b64": base64.b64encode(tts_res.audio_bytes).decode("ascii"),
        }, tts_ms

    async def on_retry_quiz_item(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        active = self.orchestrator.quiz_manager.active
        if self.orchestrator.mode != "quiz" or active is None:
            await self._send_error("quiz_not_active", "No active quiz session.")
            return
        active.awaiting_verbal_walkthrough = False
        active.pending_student_elements = []
        await self._emit_item_ready(active, is_retry=True)

    async def on_next_quiz_item(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        active = self.orchestrator.quiz_manager.active
        if self.orchestrator.mode != "quiz" or active is None:
            await self._send_error("quiz_not_active", "No active quiz session.")
            return
        advanced, next_idx = self.orchestrator.quiz_manager.advance_item()
        if not advanced or next_idx is None:
            await self.on_exit_quiz(raw_msg)
            return
        await self._emit_item_ready(active, is_retry=False)

    async def on_exit_quiz(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        was_in_quiz = self.orchestrator.mode == "quiz" or self.orchestrator.quiz_manager.active is not None
        summary = self.orchestrator.quiz_manager.close_quiz()
        if was_in_quiz:
            prior_mode = summary.get("prior_mode")
            if summary.get("all_passed"):
                self.orchestrator.mode = "objective_complete"
            elif prior_mode == "branch" and not self.orchestrator.branch_stack:
                self.orchestrator.mode = "main"
            else:
                self.orchestrator.mode = prior_mode if prior_mode and prior_mode != "quiz" else "main"
        await self._safe_send({
            "type": "QUIZ_CLOSED", "turn_seq": self.orchestrator.next_turn_seq(),
            "objective_number": summary["objective_number"] or self.orchestrator.current_objective.number,
            "passed_count": summary["passed_count"], "total_count": summary["total_items"],
            "restore_board_filename": summary["lesson_board_filename"],
        })
        await self._send_session_state()

    async def maybe_intercept_quiz_utterance(
        self, transcript: str, *, source: Literal["voice", "text"]
    ) -> bool:
        active = self.orchestrator.quiz_manager.active
        current = self.orchestrator.quiz_manager.current_item() if active is not None else None
        if self.orchestrator.mode != "quiz" or active is None or current is None:
            return False
        cleaned = transcript.strip()
        if active.awaiting_verbal_walkthrough:
            await self._spawn_submission({
                "item_id": current.item_id, "verbal_walkthrough": cleaned,
                "student_elements": list(active.pending_student_elements),
            })
            return True
        if classify_user_utterance(cleaned, in_quiz=True) == "quiz_finish":
            await self._safe_send({
                "type": "QUIZ_FINISH_REQUESTED",
                "turn_seq": self.orchestrator.next_turn_seq(),
                "item_id": current.item_id,
                "transcript": cleaned, "source": source,
            })
            return True
        hints_used = self.orchestrator.quiz_manager.record_hint(current.item_id)
        self.orchestrator.log_quiz_event(
            "quiz_hint", objective_number=active.objective_number, item_id=current.item_id,
            hints_used=hints_used, source=source, transcript=cleaned, format=current.format,
            exam_slug=current.source_exam_slug or active.exam_slug, exam_question_id=current.exam_question_id,
        )
        return False
