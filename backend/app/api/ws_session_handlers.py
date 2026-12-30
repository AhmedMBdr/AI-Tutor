from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable
import contextlib
import logging
import time
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.api.ws_quiz_handlers import QuizWsHandlers
from app.models.session import HandoffReason, PointedContext
from app.providers.errors import ModelNotInstalledError, ProviderUnavailableError
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import SessionOrchestrator, SessionRegistry
from app.session.turn_runner import TurnRunner

logger = logging.getLogger(__name__)


def _consume_voice_task_result(done_task: asyncio.Task[None]) -> None:
    with contextlib.suppress(asyncio.CancelledError):
        exc = done_task.exception()
        if exc is not None:
            logger.warning("Background voice STT task failed: %s", exc)


def _parse_pointed_element(raw: Any) -> PointedContext | None:
    if not isinstance(raw, dict):
        return None
    try:
        return PointedContext.model_validate(raw)
    except ValidationError:
        return None


class SessionSocketHandler:
    def __init__(
        self,
        websocket: WebSocket,
        orchestrator: SessionOrchestrator,
        runner: TurnRunner | None,
        providers: ProviderRegistry,
        *,
        session_id: str | None = None,
        registry: SessionRegistry | None = None,
    ) -> None:
        self.websocket = websocket
        self.orchestrator = orchestrator
        self.providers = providers
        self.session_id = session_id or getattr(orchestrator, "session_id", "")
        self.registry = registry
        self._send_lock = asyncio.Lock()
        self.runner = runner or TurnRunner(
            orchestrator=orchestrator,
            provider_registry=providers,
            emit=self.safe_send,
        )
        self._active_voice_task: asyncio.Task[None] | None = None
        self._active_voice_cancel: asyncio.Event | None = None
        self.quiz = QuizWsHandlers(
            orchestrator,
            providers,
            self.safe_send,
            self._cancel_active_work,
            self._send_error,
            self._send_session_state,
        )
        self._dispatch: dict[str, Callable[[dict[str, Any]], Awaitable[None]]] = {
            "CANCEL_TURN": self.on_cancel_turn,
            "COMMITTED_BOARD_SYNC": self.on_committed_board_sync,
            "START_OBJECTIVE": self.on_start_objective,
            "NEXT_BEAT": self.on_next_beat,
            "USER_TEXT": self.on_user_text,
            "USER_VOICE_AUDIO": self.on_user_voice_audio,
            "RETURN_FROM_BRANCH": self.on_return_from_branch,
            "START_QUIZ": self.quiz.on_start_quiz,
            "SUBMIT_QUIZ": self.quiz.on_submit_quiz,
            "RETRY_QUIZ_ITEM": self.quiz.on_retry_quiz_item,
            "NEXT_QUIZ_ITEM": self.quiz.on_next_quiz_item,
            "EXIT_QUIZ": self.quiz.on_exit_quiz,
            "END_SESSION": self.on_end_session,
        }

    async def safe_send(self, payload: dict[str, Any]) -> None:
        async with self._send_lock:
            try:
                await self.websocket.send_json(payload)
            except (WebSocketDisconnect, RuntimeError):
                pass

    async def _send_error(self, code: str, message: str) -> None:
        await self.safe_send(
            {
                "type": "ERROR",
                "turn_seq": self.orchestrator.current_turn_seq,
                "code": code,
                "message": message,
                "recoverable": True,
            }
        )

    async def _send_session_state(self) -> None:
        await self.safe_send(
            {
                "type": "SESSION_STATE",
                "snapshot": self.orchestrator.snapshot().model_dump(mode="json"),
            }
        )

    async def cancel_pending_voice(self, *, teardown_timeout_s: float | None = None) -> None:
        task = self._active_voice_task
        cancel_ev = self._active_voice_cancel
        self._active_voice_task = None
        self._active_voice_cancel = None
        if cancel_ev is not None:
            cancel_ev.set()
        if task is not None and not task.done():
            task.cancel()
            if teardown_timeout_s is not None and teardown_timeout_s > 0:
                await asyncio.wait({task}, timeout=teardown_timeout_s)
            else:
                await asyncio.sleep(0)

    async def _cancel_active_work(self) -> None:
        await self.cancel_pending_voice()
        await self.quiz.cancel_active_quiz_task()
        await self.runner.cancel_active_turn()

    async def _handle_voice_turn(
        self,
        *,
        audio_bytes: bytes,
        filename: str,
        pointed: PointedContext | None,
        cancel_ev: asyncio.Event,
    ) -> None:
        current = asyncio.current_task()
        try:
            stt = self.providers.get_stt()
            t_stt = time.perf_counter()
            try:
                stt_result = await stt.transcribe(
                    audio_bytes,
                    language=self.orchestrator.language,
                    filename=filename,
                )
            except asyncio.CancelledError:
                raise
            except ModelNotInstalledError as exc:
                if not cancel_ev.is_set():
                    await self._send_error("stt_not_installed", str(exc))
                return
            except ProviderUnavailableError as exc:
                if not cancel_ev.is_set():
                    await self._send_error("stt_unavailable", str(exc))
                return
            except Exception as exc:
                if not cancel_ev.is_set():
                    await self._send_error("stt_unavailable", str(exc) or exc.__class__.__name__)
                return
            stt_ms = round((time.perf_counter() - t_stt) * 1000.0, 2)

            if cancel_ev.is_set() or (
                current is not None and (current.cancelled() or current.cancelling() > 0)
            ):
                return

            transcript = stt_result.text.strip()
            if not transcript:
                await self._send_error("empty_transcript", "No speech detected in audio clip.")
                return

            await self.safe_send(
                {
                    "type": "VOICE_TRANSCRIPT",
                    "text": transcript,
                    "language": self.orchestrator.language,
                    "duration_s": (
                        round(stt_result.duration_s, 3)
                        if stt_result.duration_s is not None
                        else None
                    ),
                }
            )
            if cancel_ev.is_set() or (
                current is not None and (current.cancelled() or current.cancelling() > 0)
            ):
                return

            if await self.quiz.maybe_intercept_quiz_utterance(transcript, source="voice"):
                return

            prepared = self.orchestrator.prepare_user_turn(
                transcript,
                pointed_element=pointed,
                source="voice",
            )
            await self.runner.start_turn(prepared, stt_ms=stt_ms)
        finally:
            if self._active_voice_task is current:
                self._active_voice_task = None
                self._active_voice_cancel = None

    async def on_cancel_turn(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()

    async def on_committed_board_sync(self, raw_msg: dict[str, Any]) -> None:
        board_summary = raw_msg.get("board_summary")
        if isinstance(board_summary, str):
            self.orchestrator.sync_board_summary(board_summary)
        active_ids = raw_msg.get("active_canvas_ids")
        if isinstance(active_ids, list):
            self.orchestrator.active_canvas_ids = {
                item for item in active_ids if isinstance(item, str) and item
            }

    async def on_start_objective(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        obj_idx = raw_msg.get("objective_index")
        board_scene = raw_msg.get("board_scene")
        try:
            prepared = self.orchestrator.prepare_start_objective(
                objective_index=obj_idx
                if isinstance(obj_idx, int) and not isinstance(obj_idx, bool)
                else None,
                board_scene=board_scene if isinstance(board_scene, dict) else None,
            )
        except IndexError as exc:
            await self._send_error("invalid_objective", str(exc))
            return
        await self.runner.start_turn(prepared)

    async def on_next_beat(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        prepared = self.orchestrator.prepare_next_beat()
        await self.runner.start_turn(prepared)

    async def on_user_text(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        text = raw_msg.get("text")
        if not isinstance(text, str) or not text.strip():
            await self._send_error("empty_message", "USER_TEXT requires non-empty text.")
            return
        if await self.quiz.maybe_intercept_quiz_utterance(text.strip(), source="text"):
            return
        pointed = _parse_pointed_element(raw_msg.get("pointed_element"))
        prepared = self.orchestrator.prepare_user_turn(
            text.strip(),
            pointed_element=pointed,
            source="text",
        )
        await self.runner.start_turn(prepared)

    async def on_user_voice_audio(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        raw_b64 = raw_msg.get("audio_b64") or raw_msg.get("audio")
        if not isinstance(raw_b64, str) or not raw_b64.strip():
            await self._send_error("invalid_audio", "USER_VOICE_AUDIO requires base64 audio_b64.")
            return
        try:
            cleaned_b64 = "".join(raw_b64.split())
            audio_bytes = base64.b64decode(cleaned_b64, validate=True)
        except (ValueError, binascii.Error) as exc:
            await self._send_error("invalid_audio", f"Invalid base64 audio: {exc}")
            return
        if not audio_bytes:
            await self._send_error("invalid_audio", "Decoded audio payload is empty.")
            return

        filename = raw_msg.get("filename")
        safe_filename = filename if isinstance(filename, str) and filename else "audio.wav"
        pointed = _parse_pointed_element(raw_msg.get("pointed_element"))
        voice_cancel = asyncio.Event()
        self._active_voice_cancel = voice_cancel
        self._active_voice_task = asyncio.create_task(
            self._handle_voice_turn(
                audio_bytes=audio_bytes,
                filename=safe_filename,
                pointed=pointed,
                cancel_ev=voice_cancel,
            )
        )
        self._active_voice_task.add_done_callback(_consume_voice_task_result)

    async def on_return_from_branch(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        if self.orchestrator.branch_stack:
            closed, duration_s = self.orchestrator._pop_branch()
            await self.safe_send(
                {
                    "type": "BRANCH_CLOSED",
                    "turn_seq": self.orchestrator.current_turn_seq,
                    "branch": closed.model_dump(mode="json"),
                    "duration_s": round(duration_s, 3),
                }
            )
        await self._send_session_state()

    async def on_end_session(self, raw_msg: dict[str, Any]) -> None:
        await self._cancel_active_work()
        switch_to_language = raw_msg.get("switch_to_language")
        board_scene = raw_msg.get("board_scene")
        scene_arg = board_scene if isinstance(board_scene, dict) else None
        handoff_reason: HandoffReason = (
            "language_switch" if switch_to_language in ("en", "ar-EG") else "session_end"
        )
        if self.registry is not None and self.session_id:
            try:
                handoff = self.registry.end_session(
                    self.session_id,
                    board_scene=scene_arg,
                    reason=handoff_reason,
                )
            except KeyError:
                handoff = self.orchestrator.end_session(
                    board_scene=scene_arg,
                    reason=handoff_reason,
                )
        else:
            handoff = self.orchestrator.end_session(
                board_scene=scene_arg,
                reason=handoff_reason,
            )

        await self.safe_send(
            {
                "type": "HANDOFF_WRITTEN",
                "handoff": handoff.model_dump(mode="json"),
                "switch_to_language": switch_to_language
                if switch_to_language in ("en", "ar-EG")
                else None,
            }
        )
        await self._send_session_state()

    async def run(self) -> None:
        try:
            await self._send_session_state()
            while True:
                raw_msg = await self.websocket.receive_json()
                if not isinstance(raw_msg, dict):
                    await self._send_error(
                        "invalid_message", "WebSocket payload must be a JSON object."
                    )
                    continue

                msg_type = raw_msg.get("type")
                handler = self._dispatch.get(msg_type) if isinstance(msg_type, str) else None
                if handler is None:
                    await self._send_error(
                        "unknown_message_type",
                        f"Unsupported WebSocket message type: {msg_type!r}",
                    )
                    continue
                await handler(raw_msg)
        except WebSocketDisconnect:
            pass
        finally:
            await self.cancel_pending_voice(teardown_timeout_s=0.05)
            await self.quiz.cancel_active_quiz_task()
            await self.runner.aclose()
