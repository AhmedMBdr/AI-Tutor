import asyncio
from pathlib import Path

from app.models.settings import ActiveProvidersSummary, AppSettings, ReasoningMode
from app.providers.base import LLMProvider, STTProvider, TTSProvider, VisionProvider
from app.providers.llm import LocalLlamaProvider, OpenAICompatibleLLMProvider
from app.providers.stt import FasterWhisperCPUProvider, OpenAICompatibleSTTProvider
from app.providers.tts import EdgeTTSProvider, FallbackTTSProvider, PiperLocalTTSProvider
from app.providers.tts_kokoro import KokoroLocalTTSProvider
from app.providers.vision import (
    GeminiFreeVisionProvider,
    LocalLlamaVisionProvider,
    OpenAICompatibleVisionProvider,
)


def _build_all(
    settings: AppSettings,
) -> tuple[LLMProvider, VisionProvider, STTProvider, TTSProvider]:
    p = settings.providers

    if p.llm_provider == "local_llama":
        llm: LLMProvider = LocalLlamaProvider(
            base_url=settings.llama_server_url,
            default_model=p.llm_model or "local",
            default_reasoning_mode="off",
        )
    else:
        llm = OpenAICompatibleLLMProvider(
            base_url=p.llm_base_url,
            model=p.llm_model,
            api_key=p.llm_api_key,
            default_reasoning_mode=p.prep_reasoning_mode,
        )

    if p.vision_provider == "local_llama_vision":
        vision: VisionProvider = LocalLlamaVisionProvider(
            base_url=settings.llama_server_url,
            default_model=p.vision_model or "local",
            mmproj_enabled=settings.enable_local_vision,
            default_reasoning_mode="off",
        )
    elif p.vision_provider == "openai_compatible_vision":
        vision = OpenAICompatibleVisionProvider(
            base_url=p.vision_base_url,
            model=p.vision_model,
            api_key=p.vision_api_key,
            default_reasoning_mode="off",
        )
    else:
        vision = GeminiFreeVisionProvider(
            api_key=p.vision_api_key,
            model=p.vision_model or "gemini-2.5-flash",
        )

    if p.stt_provider == "faster_whisper_cpu":
        stt: STTProvider = FasterWhisperCPUProvider(cache_root=Path(settings.stt_cache_root))
    else:
        stt = OpenAICompatibleSTTProvider(
            base_url=p.stt_base_url,
            model=p.stt_model,
            api_key=p.stt_api_key,
        )

    piper = PiperLocalTTSProvider(
        voices_dir=Path(settings.piper_voices_dir),
        voice_en=p.piper_voice_en,
        voice_ar_eg=p.piper_voice_ar,
    )
    kokoro = KokoroLocalTTSProvider(
        models_dir=Path(settings.kokoro_models_dir),
        voice_en=p.kokoro_voice_en,
    )
    if p.tts_provider == "piper_local":
        tts: TTSProvider = piper
    elif p.tts_provider == "kokoro_local":
        tts = FallbackTTSProvider(
            primary=kokoro,
            fallbacks=(piper,),
            fallback_on_missing_languages=frozenset({"ar-EG"}),
        )
    else:
        edge = EdgeTTSProvider(
            voice_en=p.edge_voice_en,
            voice_ar_eg=p.edge_voice_ar,
        )
        tts = FallbackTTSProvider(
            primary=edge,
            fallbacks=(kokoro, piper),
        )

    return llm, vision, stt, tts


async def _close_all(
    providers: tuple[LLMProvider, VisionProvider, STTProvider, TTSProvider],
) -> None:
    for provider in providers:
        try:
            await provider.aclose()
        except Exception:
            pass


class ProviderRegistry:
    def __init__(self, settings: AppSettings) -> None:
        self._lock = asyncio.Lock()
        self._settings = settings
        self._llm, self._vision, self._stt, self._tts = _build_all(settings)

    @property
    def prep_reasoning_mode(self) -> ReasoningMode:
        return self._settings.providers.prep_reasoning_mode

    @property
    def live_reasoning_mode(self) -> ReasoningMode:
        return self._settings.providers.live_reasoning_mode

    @property
    def llm_ctx_size(self) -> int:
        if self._settings.providers.llm_provider == "local_llama":
            return self._settings.llama_ctx_size
        return self._settings.providers.llm_ctx_size

    def get_llm(self) -> LLMProvider:
        return self._llm

    def get_vision(self) -> VisionProvider:
        return self._vision

    def get_stt(self) -> STTProvider:
        return self._stt

    def get_tts(self) -> TTSProvider:
        return self._tts

    async def reload(self, settings: AppSettings) -> None:
        async with self._lock:
            new_providers = _build_all(settings)
            old_providers = (self._llm, self._vision, self._stt, self._tts)
            self._settings = settings
            self._llm, self._vision, self._stt, self._tts = new_providers
        await _close_all(old_providers)

    def describe_active(self) -> ActiveProvidersSummary:
        return ActiveProvidersSummary(
            llm=self._llm.provider_id,
            vision=self._vision.provider_id,
            stt=self._stt.provider_id,
            tts=self._tts.provider_id,
        )

    async def aclose(self) -> None:
        async with self._lock:
            providers = (self._llm, self._vision, self._stt, self._tts)
        await _close_all(providers)
