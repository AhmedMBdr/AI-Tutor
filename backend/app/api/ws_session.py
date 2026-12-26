from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import logging
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from starlette.requests import HTTPConnection

from app.models.session import (
    CreateSessionRequest,
    HandoffReason,
    PointedContext,
    ResumeSessionRequest,
    SessionHandoffMeta,
    SessionStateSnapshot,
)
from app.providers.errors import ModelNotInstalledError, ProviderUnavailableError
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import SessionRegistry
from app.session.turn_runner import TurnRunner
from app.vault.manager import (
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
)

router = APIRouter(tags=["sessions"])
logger = logging.getLogger(__name__)


def _consume_voice_task_result(done_task: asyncio.Task[None]) -> None:
    with contextlib.suppress(asyncio.CancelledError):
        exc = done_task.exception()
        if exc is not None:
            logger.warning("Background voice STT task failed: %s", exc)


def get_session_registry(conn: HTTPConnection) -> SessionRegistry:
    return conn.app.state.session_registry


def get_ws_provider_registry(conn: HTTPConnection) -> ProviderRegistry:
    return conn.app.state.provider_registry


SessionRegistryDep = Annotated[SessionRegistry, Depends(get_session_registry)]
WsProviderRegistryDep = Annotated[ProviderRegistry, Depends(get_ws_provider_registry)]


@router.get("/api/sessions")
def list_sessions(registry: SessionRegistryDep) -> list[SessionHandoffMeta]:
    try:
        return registry.list_handoffs()
    except (VaultNotConfiguredError, VaultPathEscapeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/api/sessions")
def create_session(
    payload: CreateSessionRequest,
    registry: SessionRegistryDep,
) -> SessionStateSnapshot:
    try:
        orchestrator = registry.create_session(
            payload.lecture_slug,
            language=payload.language,
            objective_index=payload.objective_index,
        )
    except (VaultNotConfiguredError, VaultPathEscapeError, ValueError, IndexError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return orchestrator.snapshot()


@router.post("/api/sessions/resume")
def resume_session(
    payload: ResumeSessionRequest,
    registry: SessionRegistryDep,
) -> SessionStateSnapshot:
    try:
        orchestrator = registry.resume_from_handoff(
            payload.handoff_filename,
            override_language=payload.override_language,
        )
    except (VaultNotConfiguredError, VaultPathEscapeError, ValueError, IndexError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return orchestrator.snapshot()


@router.get("/api/sessions/{session_id}")
def get_session_state(
    session_id: str,
    registry: SessionRegistryDep,
) -> SessionStateSnapshot:
    try:
        return registry.get_session(session_id).snapshot()
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _parse_pointed_element(raw: Any) -> PointedContext | None:
    if not isinstance(raw, dict):
        return None
    try:
        return PointedContext.model_validate(raw)
    except ValidationError:
        return None


@router.websocket("/ws/session/{session_id}")
async def session_websocket(
    websocket: WebSocket,
    session_id: str,
    registry: SessionRegistryDep,
    provider_registry: WsProviderRegistryDep,
) -> None:
    try:
        orchestrator = registry.get_session(session_id)
    except KeyError:
        await websocket.close(code=4404, reason="Session not found")
        return

    await websocket.accept()
    send_lock = asyncio.Lock()

    async def safe_send(payload: dict[str, Any]) -> None:
        async with send_lock:
            try:
                await websocket.send_json(payload)
            except (WebSocketDisconnect, RuntimeError):
                pass

    turn_runner = TurnRunner(
        orchestrator=orchestrator,
        provider_registry=provider_registry,
        emit=safe_send,
    )
    active_voice_task: asyncio.Task[None] | None = None
    active_voice_cancel: asyncio.Event | None = None

    async def cancel_pending_voice(*, teardown_timeout_s: float | None = None) -> None:
        nonlocal active_voice_task, active_voice_cancel
        task = active_voice_task
        cancel_ev = active_voice_cancel
        active_voice_task = None
        active_voice_cancel = None
        if cancel_ev is not None:
            cancel_ev.set()
        if task is not None and not task.done():
            task.cancel()
            if teardown_timeout_s is not None and teardown_timeout_s > 0:
                await asyncio.wait({task}, timeout=teardown_timeout_s)
            else:
                await asyncio.sleep(0)

    async def _handle_voice_turn(
        *,
        audio_bytes: bytes,
        filename: str,
        pointed: PointedContext | None,
        cancel_ev: asyncio.Event,
    ) -> None:
        nonlocal active_voice_task, active_voice_cancel
        current = asyncio.current_task()
        try:
            stt = provider_registry.get_stt()
            try:
                stt_result = await stt.transcribe(
                    audio_bytes,
                    language=orchestrator.language,
                    filename=filename,
                )
            except asyncio.CancelledError:
                raise
            except ModelNotInstalledError as exc:
                if not cancel_ev.is_set():
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "stt_not_installed",
                            "message": str(exc),
                            "recoverable": True,
                        }
                    )
                return
            except ProviderUnavailableError as exc:
                if not cancel_ev.is_set():
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "stt_unavailable",
                            "message": str(exc),
                            "recoverable": True,
                        }
                    )
                return
            except Exception as exc:
                if not cancel_ev.is_set():
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "stt_unavailable",
                            "message": str(exc) or exc.__class__.__name__,
                            "recoverable": True,
                        }
                    )
                return

            if cancel_ev.is_set() or (
                current is not None and (current.cancelled() or current.cancelling() > 0)
            ):
                return

            transcript = stt_result.text.strip()
            if not transcript:
                await safe_send(
                    {
                        "type": "ERROR",
                        "code": "empty_transcript",
                        "message": "No speech detected in audio clip.",
                        "recoverable": True,
                    }
                )
                return

            await safe_send(
                {
                    "type": "VOICE_TRANSCRIPT",
                    "text": transcript,
                    "language": orchestrator.language,
                    "duration_s": round(stt_result.duration_s, 3),
                }
            )
            if cancel_ev.is_set() or (
                current is not None and (current.cancelled() or current.cancelling() > 0)
            ):
                return

            prepared = orchestrator.prepare_user_turn(
                transcript,
                pointed_element=pointed,
                source="voice",
            )
            await turn_runner.start_turn(prepared)
        finally:
            if active_voice_task is current:
                active_voice_task = None
                active_voice_cancel = None

    try:
        await safe_send(
            {
                "type": "SESSION_STATE",
                "snapshot": orchestrator.snapshot().model_dump(mode="json"),
            }
        )

        while True:
            raw_msg = await websocket.receive_json()
            if not isinstance(raw_msg, dict):
                await safe_send(
                    {
                        "type": "ERROR",
                        "code": "invalid_message",
                        "message": "WebSocket payload must be a JSON object.",
                        "recoverable": True,
                    }
                )
                continue

            msg_type = raw_msg.get("type")

            if msg_type == "CANCEL_TURN":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                continue

            if msg_type == "COMMITTED_BOARD_SYNC":
                board_summary = raw_msg.get("board_summary")
                if isinstance(board_summary, str):
                    orchestrator.sync_board_summary(board_summary)
                active_ids = raw_msg.get("active_canvas_ids")
                if isinstance(active_ids, list):
                    orchestrator.active_canvas_ids = {
                        item for item in active_ids if isinstance(item, str) and item
                    }
                continue

            if msg_type == "START_OBJECTIVE":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                obj_idx = raw_msg.get("objective_index")
                board_scene = raw_msg.get("board_scene")
                try:
                    prepared = orchestrator.prepare_start_objective(
                        objective_index=obj_idx
                        if isinstance(obj_idx, int) and not isinstance(obj_idx, bool)
                        else None,
                        board_scene=board_scene if isinstance(board_scene, dict) else None,
                    )
                except IndexError as exc:
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "invalid_objective",
                            "message": str(exc),
                            "recoverable": True,
                        }
                    )
                    continue
                await turn_runner.start_turn(prepared)
                continue

            if msg_type == "NEXT_BEAT":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                prepared = orchestrator.prepare_next_beat()
                await turn_runner.start_turn(prepared)
                continue

            if msg_type == "USER_TEXT":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                text = raw_msg.get("text")
                if not isinstance(text, str) or not text.strip():
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "empty_message",
                            "message": "USER_TEXT requires non-empty text.",
                            "recoverable": True,
                        }
                    )
                    continue
                pointed = _parse_pointed_element(raw_msg.get("pointed_element"))
                prepared = orchestrator.prepare_user_turn(
                    text.strip(),
                    pointed_element=pointed,
                    source="text",
                )
                await turn_runner.start_turn(prepared)
                continue

            if msg_type == "USER_VOICE_AUDIO":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                raw_b64 = raw_msg.get("audio_b64") or raw_msg.get("audio")
                if not isinstance(raw_b64, str) or not raw_b64.strip():
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "invalid_audio",
                            "message": "USER_VOICE_AUDIO requires base64 audio_b64.",
                            "recoverable": True,
                        }
                    )
                    continue
                try:
                    cleaned_b64 = "".join(raw_b64.split())
                    audio_bytes = base64.b64decode(cleaned_b64, validate=True)
                except (ValueError, binascii.Error) as exc:
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "invalid_audio",
                            "message": f"Invalid base64 audio: {exc}",
                            "recoverable": True,
                        }
                    )
                    continue
                if not audio_bytes:
                    await safe_send(
                        {
                            "type": "ERROR",
                            "code": "invalid_audio",
                            "message": "Decoded audio payload is empty.",
                            "recoverable": True,
                        }
                    )
                    continue

                filename = raw_msg.get("filename")
                safe_filename = filename if isinstance(filename, str) and filename else "audio.wav"
                pointed = _parse_pointed_element(raw_msg.get("pointed_element"))
                voice_cancel = asyncio.Event()
                active_voice_cancel = voice_cancel
                active_voice_task = asyncio.create_task(
                    _handle_voice_turn(
                        audio_bytes=audio_bytes,
                        filename=safe_filename,
                        pointed=pointed,
                        cancel_ev=voice_cancel,
                    )
                )
                active_voice_task.add_done_callback(_consume_voice_task_result)
                continue

            if msg_type == "RETURN_FROM_BRANCH":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                if orchestrator.branch_stack:
                    closed, duration_s = orchestrator._pop_branch()
                    await safe_send(
                        {
                            "type": "BRANCH_CLOSED",
                            "branch": closed.model_dump(mode="json"),
                            "duration_s": round(duration_s, 3),
                        }
                    )
                await safe_send(
                    {
                        "type": "SESSION_STATE",
                        "snapshot": orchestrator.snapshot().model_dump(mode="json"),
                    }
                )
                continue

            if msg_type == "START_QUIZ":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                await safe_send(
                    {
                        "type": "QUIZ_STARTED",
                        "objective_number": orchestrator.current_objective.number,
                        "quiz_prompt": orchestrator.current_objective.quiz_prompt,
                    }
                )
                continue

            if msg_type == "SUBMIT_QUIZ":
                await safe_send(
                    {
                        "type": "QUIZ_RESULT",
                        "passed": False,
                        "feedback": "Interactive whiteboard quiz grading is enabled in Phase 6.",
                        "recoverable": True,
                    }
                )
                continue

            if msg_type == "END_SESSION":
                await cancel_pending_voice()
                await turn_runner.cancel_active_turn()
                switch_to_language = raw_msg.get("switch_to_language")
                board_scene = raw_msg.get("board_scene")
                handoff_reason: HandoffReason = (
                    "language_switch"
                    if switch_to_language in ("en", "ar-EG")
                    else "session_end"
                )
                try:
                    handoff = registry.end_session(
                        session_id,
                        board_scene=board_scene if isinstance(board_scene, dict) else None,
                        reason=handoff_reason,
                    )
                except KeyError:
                    handoff = orchestrator.end_session(
                        board_scene=board_scene if isinstance(board_scene, dict) else None,
                        reason=handoff_reason,
                    )
                await safe_send(
                    {
                        "type": "HANDOFF_WRITTEN",
                        "handoff": handoff.model_dump(mode="json"),
                        "switch_to_language": switch_to_language
                        if switch_to_language in ("en", "ar-EG")
                        else None,
                    }
                )
                await safe_send(
                    {
                        "type": "SESSION_STATE",
                        "snapshot": orchestrator.snapshot().model_dump(mode="json"),
                    }
                )
                continue

            await safe_send(
                {
                    "type": "ERROR",
                    "code": "unknown_message_type",
                    "message": f"Unsupported WebSocket message type: {msg_type!r}",
                    "recoverable": True,
                }
            )
    except WebSocketDisconnect:
        pass
    finally:
        await cancel_pending_voice(teardown_timeout_s=0.05)
        await turn_runner.aclose()
