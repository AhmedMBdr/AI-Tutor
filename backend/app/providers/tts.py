import asyncio
from collections.abc import Callable
import contextlib
import io
from pathlib import Path
import threading
from typing import Any
import wave

from app.providers.base import TTSProvider, TTSResult
from app.providers.errors import ModelNotInstalledError, ProviderCancelledError


class PiperLocalTTSProvider(TTSProvider):
    def __init__(
        self,
        voices_dir: Path,
        voice_en: str = "en_US-lessac-medium.onnx",
        voice_ar_eg: str = "ar_JO-kareem-medium.onnx",
        voice_loader: Callable[..., Any] | None = None,
    ) -> None:
        self._voices_dir = Path(voices_dir)
        self._voice_en = voice_en
        self._voice_ar_eg = voice_ar_eg
        self._voice_loader = voice_loader
        self._voices: dict[Path, Any] = {}
        self._lock = threading.Lock()

    @property
    def provider_id(self) -> str:
        return "piper_local"

    def _resolve_voice_path(self, language: str, voice: str | None) -> Path:
        if voice:
            filename = voice
        elif language == "en":
            filename = self._voice_en
        elif language == "ar-EG":
            filename = self._voice_ar_eg
        else:
            raise ModelNotInstalledError(f"Unsupported Piper TTS language '{language}'")
        onnx_path = self._voices_dir / filename
        if not onnx_path.is_file():
            raise ModelNotInstalledError(
                f"Piper voice '{filename}' not found at {onnx_path}"
            )
        return onnx_path

    def _get_or_load_voice(self, onnx_path: Path) -> Any:
        with self._lock:
            if onnx_path not in self._voices:
                if self._voice_loader is not None:
                    loader = self._voice_loader
                else:
                    from piper_tts.voice import PiperVoice

                    loader = PiperVoice.load
                self._voices[onnx_path] = loader(str(onnx_path), use_cuda=False)
            return self._voices[onnx_path]

    async def synthesize(
        self,
        text: str,
        language: str = "en",
        voice: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> TTSResult:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")

        onnx_path = self._resolve_voice_path(language, voice)

        def _run() -> bytes:
            piper_voice = self._get_or_load_voice(onnx_path)
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                piper_voice.synthesize_wav(text, wf)
            return buf.getvalue()

        wav_bytes = await asyncio.to_thread(_run)
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")
        return TTSResult(audio_bytes=wav_bytes, media_type="audio/wav", voice=onnx_path.stem)


class EdgeTTSProvider(TTSProvider):
    def __init__(
        self,
        voice_en: str = "en-US-AndrewNeural",
        voice_ar_eg: str = "ar-EG-ShakirNeural",
        communicate_factory: Callable[[str, str], Any] | None = None,
    ) -> None:
        self._voice_en = voice_en
        self._voice_ar_eg = voice_ar_eg
        self._communicate_factory = communicate_factory

    @property
    def provider_id(self) -> str:
        return "edge_tts"

    async def synthesize(
        self,
        text: str,
        language: str = "en",
        voice: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> TTSResult:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")

        selected_voice = voice or (self._voice_ar_eg if language == "ar-EG" else self._voice_en)
        if self._communicate_factory is not None:
            comm = self._communicate_factory(text, selected_voice)
        else:
            import edge_tts

            comm = edge_tts.Communicate(text, voice=selected_voice)

        chunks: list[bytes] = []
        stream_iter = comm.stream().__aiter__()
        try:
            while True:
                if cancel_event is not None:
                    if cancel_event.is_set():
                        raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")
                    next_task = asyncio.create_task(anext(stream_iter))
                    cancel_task = asyncio.create_task(cancel_event.wait())
                    try:
                        done, _ = await asyncio.wait(
                            {next_task, cancel_task}, return_when=asyncio.FIRST_COMPLETED
                        )
                        if cancel_task in done:
                            next_task.cancel()
                            with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                                await next_task
                            raise ProviderCancelledError(f"{self.provider_id} synthesis cancelled")
                        chunk = next_task.result()
                    except StopAsyncIteration:
                        break
                    finally:
                        if not next_task.done():
                            next_task.cancel()
                            with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                                await next_task
                        if not cancel_task.done():
                            cancel_task.cancel()
                            with contextlib.suppress(asyncio.CancelledError):
                                await cancel_task
                else:
                    try:
                        chunk = await anext(stream_iter)
                    except StopAsyncIteration:
                        break

                if isinstance(chunk, dict) and chunk.get("type") == "audio":
                    data = chunk.get("data")
                    if isinstance(data, (bytes, bytearray)):
                        chunks.append(bytes(data))
        finally:
            aclose = getattr(stream_iter, "aclose", None)
            if callable(aclose):
                with contextlib.suppress(Exception):
                    await aclose()

        return TTSResult(audio_bytes=b"".join(chunks), media_type="audio/mpeg", voice=selected_voice)
