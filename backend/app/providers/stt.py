import asyncio
from collections.abc import Callable
import io
import logging
from pathlib import Path
import threading
from typing import Any
import wave

import httpx
import numpy as np

from app.providers.base import STTProvider, STTResult
from app.providers.errors import ModelNotInstalledError, ProviderUnavailableError
from app.providers.llm import _sanitize

logger = logging.getLogger(__name__)

_SILENCE_PEAK_THRESHOLD = 0.001
_QUIET_PEAK_THRESHOLD = 0.35
_TARGET_PEAK = 0.5
_MAX_GAIN = 20.0

STT_LANGUAGE_MODELS: dict[str, tuple[str, str]] = {
    "en": ("small.en", "Systran/faster-whisper-small.en"),
    "ar-EG": ("ar-eg", "moeshawky/faster-whisper-small-egyptian-arabic"),
}


def resolve_stt_model_dir(lang: str, cache_root: Path) -> Path:
    if lang not in STT_LANGUAGE_MODELS:
        supported = ", ".join(STT_LANGUAGE_MODELS)
        raise ModelNotInstalledError(f"Unsupported STT language '{lang}'. Supported: {supported}")
    folder, repo = STT_LANGUAGE_MODELS[lang]
    model_dir = Path(cache_root) / folder
    if not (model_dir / "model.bin").is_file():
        raise ModelNotInstalledError(
            f"STT model for '{lang}' not installed at {model_dir}. "
            f"Install with: hf download {repo} --local-dir {model_dir}"
        )
    return model_dir


def decode_wav_to_16k_float32(audio_bytes: bytes, target_sr: int = 16000) -> tuple[np.ndarray, float]:
    # Decode PCM WAV with stdlib wave + numpy to bypass PyAV 19.x incompatibilities.
    try:
        with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
            n_channels = wf.getnchannels()
            sample_width = wf.getsampwidth()
            sample_rate = wf.getframerate()
            raw_frames = wf.readframes(wf.getnframes())
    except (wave.Error, EOFError) as exc:
        raise ProviderUnavailableError(f"Invalid WAV audio payload: {exc}") from exc

    if sample_width != 2 or n_channels < 1 or sample_rate <= 0:
        raise ProviderUnavailableError(
            f"Expected 16-bit PCM WAV (got width={sample_width}, ch={n_channels}, sr={sample_rate})"
        )

    samples = np.frombuffer(raw_frames, dtype=np.int16).astype(np.float32) / 32768.0
    if n_channels > 1:
        samples = samples.reshape(-1, n_channels).mean(axis=1)

    if samples.size == 0:
        return np.zeros(0, dtype=np.float32), 0.0

    duration_s = float(samples.size / sample_rate)
    if sample_rate != target_sr:
        target_len = int(round(samples.size * target_sr / sample_rate))
        if target_len == 0:
            return np.zeros(0, dtype=np.float32), duration_s
        x_old = np.linspace(0.0, duration_s, num=samples.size, endpoint=False)
        x_new = np.linspace(0.0, duration_s, num=target_len, endpoint=False)
        samples = np.interp(x_new, x_old, samples).astype(np.float32)

    return np.ascontiguousarray(samples, dtype=np.float32), duration_s


def _transcriptions_url(base_url: str) -> str:
    cleaned = base_url.rstrip("/")
    return (
        f"{cleaned}/audio/transcriptions"
        if cleaned.endswith("/v1")
        else f"{cleaned}/v1/audio/transcriptions"
    )


class FasterWhisperCPUProvider(STTProvider):
    def __init__(
        self,
        cache_root: Path,
        model_factory: Callable[..., Any] | None = None,
    ) -> None:
        self._cache_root = Path(cache_root)
        self._model_factory = model_factory
        self._models: dict[str, Any] = {}
        self._lock = threading.Lock()

    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    def _get_or_load_model(self, language: str, model_dir: Path) -> Any:
        with self._lock:
            if language not in self._models:
                if self._model_factory is not None:
                    factory = self._model_factory
                else:
                    from faster_whisper import WhisperModel

                    factory = WhisperModel
                self._models[language] = factory(
                    str(model_dir),
                    device="cpu",
                    compute_type="int8",
                    local_files_only=True,
                )
            return self._models[language]

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        model_dir = resolve_stt_model_dir(language, self._cache_root)
        audio_16k, duration_s = decode_wav_to_16k_float32(audio_bytes)
        if audio_16k.size == 0:
            return STTResult(text="", language=language, duration_s=duration_s)

        peak = float(np.max(np.abs(audio_16k)))
        rms = float(np.sqrt(np.mean(np.square(audio_16k))))
        is_silent = peak < _SILENCE_PEAK_THRESHOLD
        if is_silent:
            logger.warning(
                "STT clip is effectively silent (dur=%.2fs peak=%.6f rms=%.6f); check microphone input.",
                duration_s,
                peak,
                rms,
            )

        audio_input = audio_16k
        if not is_silent and peak < _QUIET_PEAK_THRESHOLD:
            gain = min(_MAX_GAIN, _TARGET_PEAK / peak)
            audio_input = np.clip(audio_16k * gain, -1.0, 1.0).astype(np.float32)

        model = await asyncio.to_thread(self._get_or_load_model, language, model_dir)
        lang_code = language.split("-")[0] or None

        def _join(segments: Any) -> str:
            return " ".join(s.text.strip() for s in segments if s.text and s.text.strip()).strip()

        def _run() -> str:
            segments, _ = model.transcribe(
                audio_input,
                language=lang_code,
                vad_filter=True,
                vad_parameters={"threshold": 0.35, "min_silence_duration_ms": 500, "speech_pad_ms": 250},
                beam_size=1,
            )
            text = _join(segments)
            if not text and not is_silent:
                logger.info(
                    "STT vad_filter=True returned empty (dur=%.2fs peak=%.4f rms=%.4f); retrying with vad_filter=False",
                    duration_s,
                    peak,
                    rms,
                )
                segments, _ = model.transcribe(
                    audio_input,
                    language=lang_code,
                    vad_filter=False,
                    condition_on_previous_text=False,
                    beam_size=1,
                )
                text = _join(segments)
            return text

        text = await asyncio.to_thread(_run)
        if not text:
            logger.warning(
                "STT returned empty transcript after fallback (dur=%.2fs peak=%.4f rms=%.4f lang=%s)",
                duration_s,
                peak,
                rms,
                language,
            )
        return STTResult(text=text, language=language, duration_s=duration_s)


class OpenAICompatibleSTTProvider(STTProvider):
    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str = "",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 60.0,
    ) -> None:
        if not base_url.strip() or not model.strip():
            raise ProviderUnavailableError(
                "openai_compatible_stt requires non-empty base_url and model"
            )
        self._base_url = base_url.strip().rstrip("/")
        self._model = model.strip()
        self._api_key = api_key
        self._client = client
        self._owns_client = client is None
        self._timeout_s = timeout_s

    @property
    def provider_id(self) -> str:
        return "openai_compatible_stt"

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout_s)
        return self._client

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        url = _transcriptions_url(self._base_url)
        headers = {"Authorization": f"Bearer {self._api_key}"} if self._api_key else {}
        files = {"file": (filename, audio_bytes, "audio/wav")}
        data = {"model": self._model, "language": language.split("-")[0]}

        try:
            resp = await self._get_client().post(url, headers=headers, files=files, data=data)
        except httpx.HTTPError as exc:
            raise ProviderUnavailableError(
                f"{self.provider_id} request failed: {_sanitize(str(exc), self._api_key)}"
            ) from exc

        if resp.status_code >= 400:
            raise ProviderUnavailableError(f"{self.provider_id} returned HTTP {resp.status_code}")

        try:
            payload = resp.json()
            text = payload["text"]
            if not isinstance(text, str):
                raise TypeError("text is not a string")
        except (ValueError, KeyError, TypeError) as exc:
            raise ProviderUnavailableError(
                f"{self.provider_id} returned malformed response"
            ) from exc

        return STTResult(text=text.strip(), language=language)

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None
