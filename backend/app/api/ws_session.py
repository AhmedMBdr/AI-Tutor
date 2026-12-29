from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, WebSocket
from starlette.requests import HTTPConnection

from app.api.ws_session_handlers import SessionSocketHandler
from app.models.session import (
    CreateSessionRequest,
    ResumeSessionRequest,
    SessionHandoffMeta,
    SessionStateSnapshot,
)
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import SessionRegistry
from app.vault.manager import (
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
)

router = APIRouter(tags=["sessions"])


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
    handler = SessionSocketHandler(
        websocket,
        orchestrator,
        None,
        provider_registry,
        session_id=session_id,
        registry=registry,
    )
    await handler.run()
