from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.api.system import ProviderRegistryDep, SettingsStoreDep
from app.config import SettingsStore
from app.prep.token_budget import estimate_tokens
from app.reflection.models import (
    ReflectSessionRequest,
    ReflectSessionResponse,
    SubmitReflectionFeedbackRequest,
    SubmitReflectionFeedbackResponse,
)
from app.reflection.reflector import fold_reflection_feedback, reflect_session
from app.vault.manager import VaultManager, VaultNotConfiguredError, VaultPathEscapeError

router = APIRouter(prefix="/api", tags=["reflection"])


class ProfileResponse(BaseModel):
    learning_profile_md: str
    token_count: int
    reflection_history_md: str


def _get_vault(store: SettingsStore) -> VaultManager:
    try:
        return VaultManager(store.current.obsidian_vault_path)
    except VaultNotConfiguredError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/sessions/{session_id}/reflect")
async def post_session_reflect(
    session_id: str,
    payload: ReflectSessionRequest,
    store: SettingsStoreDep,
    registry: ProviderRegistryDep,
) -> ReflectSessionResponse:
    vault = _get_vault(store)
    llm = registry.get_llm()
    reasoning_mode = "off" if llm.provider_id == "local_llama" else registry.prep_reasoning_mode
    try:
        return await reflect_session(
            vault=vault,
            llm_provider=llm,
            request=payload,
            session_id=session_id,
            reasoning_mode=reasoning_mode,
        )
    except (VaultNotConfiguredError, VaultPathEscapeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/sessions/{session_id}/reflection/feedback")
async def post_session_reflection_feedback(
    session_id: str,
    payload: SubmitReflectionFeedbackRequest,
    store: SettingsStoreDep,
    registry: ProviderRegistryDep,
) -> SubmitReflectionFeedbackResponse:
    vault = _get_vault(store)
    llm = registry.get_llm()
    reasoning_mode = "off" if llm.provider_id == "local_llama" else registry.prep_reasoning_mode
    try:
        return await fold_reflection_feedback(
            vault=vault,
            llm_provider=llm,
            session_id=session_id,
            request=payload,
            reasoning_mode=reasoning_mode,
        )
    except (VaultNotConfiguredError, VaultPathEscapeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/profile")
def get_profile(store: SettingsStoreDep) -> ProfileResponse:
    vault = _get_vault(store)
    profile_md = vault.read_learning_profile()
    history_md = vault.read_reflection_history()
    return ProfileResponse(
        learning_profile_md=profile_md,
        token_count=estimate_tokens(profile_md),
        reflection_history_md=history_md,
    )
