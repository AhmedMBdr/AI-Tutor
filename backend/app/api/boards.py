from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.api.system import SettingsStoreDep
from app.config import SettingsStore
from app.vault.manager import (
    VaultManager,
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
)

router = APIRouter(prefix="/api", tags=["boards"])


class BoardScenePayload(BaseModel):
    model_config = ConfigDict(extra="allow")

    type: Literal["excalidraw"]
    version: int = 2
    source: str = "local-ai-tutor"
    elements: list[dict[str, Any]] = Field(default_factory=list)
    appState: dict[str, Any] = Field(default_factory=dict)
    files: dict[str, Any] = Field(default_factory=dict)


class BoardSaveResponse(BaseModel):
    filename: str
    path: str
    element_count: int


def _get_vault_manager(store: SettingsStore) -> VaultManager:
    try:
        return VaultManager(store.current.obsidian_vault_path)
    except VaultNotConfiguredError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/boards")
def list_boards(store: SettingsStoreDep) -> list[str]:
    vm = _get_vault_manager(store)
    boards_dir = vm.root / "boards"
    if not boards_dir.is_dir():
        return []
    return sorted(p.name for p in boards_dir.glob("*.excalidraw") if p.is_file())


@router.post("/boards/{filename}")
def save_board(
    filename: str,
    payload: BoardScenePayload,
    store: SettingsStoreDep,
) -> BoardSaveResponse:
    vm = _get_vault_manager(store)
    try:
        vm.ensure_structure()
        written = vm.write_board(filename, payload.model_dump(mode="json"))
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return BoardSaveResponse(
        filename=written.name,
        path=str(written),
        element_count=len(payload.elements),
    )


@router.get("/boards/{filename}")
def load_board(filename: str, store: SettingsStoreDep) -> dict[str, Any]:
    vm = _get_vault_manager(store)
    try:
        scene = vm.read_board(filename)
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if scene is None:
        raise HTTPException(status_code=422, detail=f"Board file is corrupt: {filename}")
    return scene
