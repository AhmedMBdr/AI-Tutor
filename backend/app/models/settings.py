from typing import Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

EquationRenderMode = Literal["unicode", "svg"]
ReasoningMode = Literal["off", "low", "default"]


class ProviderSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    llm_provider: Literal["local_llama", "openai_compatible"] = "local_llama"
    llm_base_url: str = ""
    llm_model: str = ""
    llm_api_key: str = ""
    prep_reasoning_mode: ReasoningMode = "low"
    live_reasoning_mode: ReasoningMode = "low"
    llm_ctx_size: int = Field(default=16384, ge=2048, le=262144)

    vision_provider: Literal[
        "local_llama_vision", "openai_compatible_vision", "gemini_free_vision"
    ] = "local_llama_vision"
    vision_base_url: str = ""
    vision_model: str = ""
    vision_api_key: str = ""

    stt_provider: Literal["faster_whisper_cpu", "openai_compatible_stt"] = "faster_whisper_cpu"
    stt_base_url: str = ""
    stt_model: str = ""
    stt_api_key: str = ""

    tts_provider: Literal["piper_local", "edge_tts", "kokoro_local"] = "edge_tts"
    piper_voice_en: str = "en_US-lessac-medium.onnx"
    piper_voice_ar: str = "ar_JO-kareem-medium.onnx"
    edge_voice_en: str = "en-US-AndrewNeural"
    edge_voice_ar: str = "ar-EG-ShakirNeural"
    kokoro_voice_en: str = "af_heart"


class AppSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    obsidian_vault_path: str = ""
    default_language: Literal["en", "ar-EG"] = "en"
    equation_render_mode: EquationRenderMode = "unicode"
    llama_server_url: str = "http://127.0.0.1:8081"
    llama_server_exe: str = r"C:\local-ai\llama\llama-server.exe"
    llama_model_path: str = r"C:\local-ai\models\qwen3.5-4b-uncensored.gguf"
    llama_mmproj_path: str = (
        r"C:\local-ai\models\mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf"
    )
    enable_local_vision: bool = True
    llama_ctx_size: int = Field(default=6144, ge=2048, le=8192)
    llama_gpu_layers: int = Field(default=99, ge=0, le=999)
    stt_cache_root: str = r"D:\ai-cache"
    docling_cache_dir: str = r"D:\ai-cache\docling"
    piper_voices_dir: str = r"D:\ai-cache\piper-voices"
    kokoro_models_dir: str = r"D:\ai-cache\kokoro"
    providers: ProviderSettings = Field(default_factory=ProviderSettings)

    @field_validator("llama_server_url")
    @classmethod
    def _validate_llama_url(cls, value: str) -> str:
        cleaned = value.strip().rstrip("/")
        parsed = urlparse(cleaned)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError("llama_server_url must be a valid http:// or https:// URL")
        return cleaned


class AssetStatus(BaseModel):
    status: Literal["ready", "not_downloaded", "missing", "available_online"]
    path: str | None = None
    detail: str = ""
    install_command: str | None = None


class LlamaHealthStatus(BaseModel):
    status: Literal["ok", "unreachable"]
    url: str
    models: list[str] = Field(default_factory=list)
    managed: bool = False
    pid: int | None = None
    detail: str = ""


class VaultHealthStatus(BaseModel):
    status: Literal["unconfigured", "valid", "invalid"]
    path: str = ""
    detail: str = ""


class ActiveProvidersSummary(BaseModel):
    llm: str
    vision: str
    stt: str
    tts: str


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    backend_status: Literal["ok"] = "ok"
    llama_server: LlamaHealthStatus
    obsidian_vault: VaultHealthStatus
    stt: dict[str, AssetStatus]
    tts: dict[str, AssetStatus]
    active_providers: ActiveProvidersSummary
    equation_render_mode: EquationRenderMode = "unicode"


class LlamaActionResponse(BaseModel):
    state: Literal[
        "started",
        "already_running_managed",
        "already_running_external",
        "stopped",
        "not_running",
    ]
    pid: int | None = None
    url: str = ""
    models: list[str] = Field(default_factory=list)
    detail: str = ""
