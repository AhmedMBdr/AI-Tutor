from pathlib import Path
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from app.config import SettingsStore
from app.llama_manager import (
    LlamaLaunchError,
    LlamaPortConflictError,
    LlamaProcessManager,
    check_llama_models,
)
from app.models.settings import (
    AppSettings,
    AssetStatus,
    HealthResponse,
    LlamaActionResponse,
    LlamaHealthStatus,
    VaultHealthStatus,
)
from app.providers.errors import (
    ModelNotInstalledError,
    ProviderUnavailableError,
    VisionUnavailableError,
)
from app.providers.registry import ProviderRegistry
from app.providers.tts_kokoro import (
    KOKORO_INT8_FILENAME,
    KOKORO_VOICES_FILENAME,
    resolve_kokoro_model_paths,
)

router = APIRouter(prefix="/api", tags=["system"])


def get_settings_store(request: Request) -> SettingsStore:
    return request.app.state.settings_store


def get_llama_manager(request: Request) -> LlamaProcessManager:
    return request.app.state.llama_manager


def get_health_http_client(request: Request) -> httpx.AsyncClient:
    return request.app.state.health_http_client


def get_provider_registry(request: Request) -> ProviderRegistry:
    return request.app.state.provider_registry


SettingsStoreDep = Annotated[SettingsStore, Depends(get_settings_store)]
LlamaManagerDep = Annotated[LlamaProcessManager, Depends(get_llama_manager)]
HealthHttpClientDep = Annotated[httpx.AsyncClient, Depends(get_health_http_client)]
ProviderRegistryDep = Annotated[ProviderRegistry, Depends(get_provider_registry)]


def _check_vault(vault_path: str) -> VaultHealthStatus:
    cleaned = vault_path.strip()
    if not cleaned:
        return VaultHealthStatus(status="unconfigured", detail="Obsidian vault path not set")
    p = Path(cleaned)
    if p.is_dir():
        return VaultHealthStatus(status="valid", path=cleaned)
    return VaultHealthStatus(status="invalid", path=cleaned, detail="Directory does not exist")


def _check_stt(settings: AppSettings) -> dict[str, AssetStatus]:
    root = Path(settings.stt_cache_root)
    en_bin = root / "small.en" / "model.bin"
    ar_dir = root / "ar-eg"
    ar_bin = ar_dir / "model.bin"
    return {
        "en": AssetStatus(
            status="ready" if en_bin.is_file() else "not_downloaded",
            path=str(en_bin),
            detail="" if en_bin.is_file() else "English Whisper model.bin not found",
        ),
        "ar-EG": AssetStatus(
            status="ready" if ar_bin.is_file() else "not_downloaded",
            path=str(ar_bin),
            detail="" if ar_bin.is_file() else "Egyptian Arabic Whisper model not installed",
            install_command=None
            if ar_bin.is_file()
            else f"hf download moeshawky/faster-whisper-small-egyptian-arabic --local-dir {ar_dir}",
        ),
    }


def _check_tts(settings: AppSettings) -> dict[str, AssetStatus]:
    voices_dir = Path(settings.piper_voices_dir)
    en_voice = voices_dir / settings.providers.piper_voice_en
    ar_voice = voices_dir / settings.providers.piper_voice_ar
    kokoro_dir = Path(settings.kokoro_models_dir)
    try:
        kokoro_onnx, _ = resolve_kokoro_model_paths(kokoro_dir)
        kokoro_status = AssetStatus(
            status="ready",
            path=str(kokoro_onnx),
            detail=(
                "Kokoro-82M INT8 offline English TTS"
                if kokoro_onnx.name == KOKORO_INT8_FILENAME
                else "Kokoro-82M offline English TTS"
            ),
        )
    except ModelNotInstalledError:
        kokoro_status = AssetStatus(
            status="not_downloaded",
            path=str(kokoro_dir / KOKORO_INT8_FILENAME),
            detail=f"Download {KOKORO_INT8_FILENAME} and {KOKORO_VOICES_FILENAME} into {kokoro_dir}",
        )
    return {
        "en": AssetStatus(
            status="ready" if en_voice.is_file() else "missing",
            path=str(en_voice),
            detail="" if en_voice.is_file() else "Piper English voice not found",
        ),
        "ar-EG": AssetStatus(
            status="ready" if ar_voice.is_file() else "missing",
            path=str(ar_voice),
            detail="" if ar_voice.is_file() else "Piper Arabic voice not found",
        ),
        "kokoro_local": kokoro_status,
        "edge_tts": AssetStatus(
            status="available_online",
            detail="Online neural TTS (falls back to Kokoro/Piper offline)",
        ),
    }


@router.get("/health")
async def get_health(
    store: SettingsStoreDep,
    llama_manager: LlamaManagerDep,
    http_client: HealthHttpClientDep,
    registry: ProviderRegistryDep,
) -> HealthResponse:
    settings = store.current
    healthy, models, detail = await check_llama_models(
        settings.llama_server_url, client=http_client
    )
    llama_status = LlamaHealthStatus(
        status="ok" if healthy else "unreachable",
        url=settings.llama_server_url,
        models=models,
        managed=llama_manager.is_managed_running,
        pid=llama_manager.managed_pid,
        detail=detail,
    )
    vault_status = _check_vault(settings.obsidian_vault_path)
    overall = "ok" if llama_status.status == "ok" and vault_status.status == "valid" else "degraded"
    return HealthResponse(
        status=overall,
        llama_server=llama_status,
        obsidian_vault=vault_status,
        stt=_check_stt(settings),
        tts=_check_tts(settings),
        active_providers=registry.describe_active(),
        equation_render_mode=settings.equation_render_mode,
    )


@router.get("/settings")
def get_settings(store: SettingsStoreDep) -> AppSettings:
    return store.load()


@router.put("/settings")
async def update_settings(
    payload: AppSettings,
    store: SettingsStoreDep,
    registry: ProviderRegistryDep,
) -> AppSettings:
    try:
        await registry.reload(payload)
    except (ProviderUnavailableError, VisionUnavailableError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return store.save(payload)


@router.post("/llama/start")
async def start_llama(
    store: SettingsStoreDep,
    llama_manager: LlamaManagerDep,
) -> LlamaActionResponse:
    try:
        return await llama_manager.start(store.current)
    except LlamaPortConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LlamaLaunchError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/llama/stop")
async def stop_llama(llama_manager: LlamaManagerDep) -> LlamaActionResponse:
    return await llama_manager.stop()
