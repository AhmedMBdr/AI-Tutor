import asyncio
from collections.abc import Callable
import io
from pathlib import Path
import threading
from typing import Any
import wave

import numpy as np

from app.providers.base import TTSProvider, TTSResult
from app.providers.errors import (
    ModelNotInstalledError,
    ProviderCancelledError,
    ProviderError,
    ProviderUnavailableError,
)

KOKORO_INT8_FILENAME = "kokoro-v1.0.int8.onnx"
KOKORO_FP32_FILENAME = "kokoro-v1.0.onnx"
KOKORO_VOICES_FILENAME = "voices-v1.0.bin"


def resolve_kokoro_model_paths(models_dir: Path) -> tuple[Path, Path]:
    root = Path(models_dir)
    int8_path = root / KOKORO_INT8_FILENAME
    onnx_path = int8_path if int8_path.is_file() else root / KOKORO_FP32_FILENAME
    voices_path = root / KOKORO_VOICES_FILENAME
    if not onnx_path.is_file() or not voices_path.is_file():
        raise ModelNotInstalledError(
            f"Kokoro local TTS assets missing in {root}. "
            f"Download {KOKORO_INT8_FILENAME} and {KOKORO_VOICES_FILENAME} "
            f"from github.com/thewh1teagle/kokoro-onnx/releases into {root}."
        )
    return onnx_path, voices_path


class KokoroLocalTTSProvider(TTSProvider):
    def __init__(
        self,
        models_dir: Path,
        voice_en: str = "af_heart",
        model_loader: Callable[[Path, Path], Any] | None = None,
    ) -> None:
        self._models_dir = Path(models_dir)
        self._voice_en = voice_en
        self._model_loader = model_loader
        self._model: Any | None = None
        self._lock = threading.Lock()

    @property
    def provider_id(self) -> str:
        return "kokoro_local"

    def resolve_model_paths(self) -> tuple[Path, Path]:
        return resolve_kokoro_model_paths(self._models_dir)

    def _get_or_load(self) -> Any:
        with self._lock:
            if self._model is not None:
                return self._model
            onnx_path, voices_path = self.resolve_model_paths()
            if self._model_loader is not None:
                self._model = self._model_loader(onnx_path, voices_path)
                return self._model
            try:
                import onnxruntime as ort
                from kokoro_onnx import Kokoro
            except ImportError as exc:
                raise ModelNotInstalledError(
                    "kokoro-onnx is not installed. Install optional CPU package: pip install kokoro-onnx"
                ) from exc

            sess_options = ort.SessionOptions()
            sess_options.intra_op_num_threads = 4
            session = ort.InferenceSession(
                str(onnx_path), sess_options=sess_options, providers=["CPUExecutionProvider"]
            )
            self._model = (
                Kokoro.from_session(session, str(voices_path))
                if hasattr(Kokoro, "from_session")
                else Kokoro(str(onnx_path), str(voices_path))
            )
            return self._model

    async def synthesize(
        self,
        text: str,
        language: str = "en",
        voice: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> TTSResult:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")
        if language != "en":
            raise ModelNotInstalledError(f"Kokoro local TTS only supports English ('en'), got '{language}'")

        self.resolve_model_paths()
        selected_voice = voice or self._voice_en

        def _run() -> bytes:
            try:
                model = self._get_or_load()
                samples, sample_rate = (
                    model.create(text, voice=selected_voice, speed=1.0, lang="en-us")
                    if hasattr(model, "create")
                    else model(text, selected_voice)
                )
            except ProviderError:
                raise
            except Exception as exc:
                raise ProviderUnavailableError(f"{self.provider_id} failed: {exc}") from exc

            pcm = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
            if pcm.size == 0:
                raise ProviderUnavailableError(f"{self.provider_id} returned empty audio")
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(int(sample_rate))
                wf.writeframes((pcm * 32767.0).astype("<i2").tobytes())
            return buf.getvalue()

        wav_bytes = await asyncio.to_thread(_run)
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")
        return TTSResult(audio_bytes=wav_bytes, media_type="audio/wav", voice=selected_voice)
