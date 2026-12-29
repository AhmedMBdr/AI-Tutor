import asyncio
import io
from pathlib import Path
import wave
import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.system import get_health_http_client, get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings, ProviderSettings
from app.providers.errors import ModelNotInstalledError, ProviderCancelledError
from app.providers.registry import ProviderRegistry
from app.providers.stt import FasterWhisperCPUProvider, OpenAICompatibleSTTProvider, decode_wav_to_16k_float32
from app.providers.tts import EdgeTTSProvider, PiperLocalTTSProvider


def _make_pcm_wav(sample_rate: int = 22050, duration_s: float = 0.25) -> bytes:
    buf = io.BytesIO()
    n = int(sample_rate * duration_s)
    samples = np.zeros(n, dtype=np.int16)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


async def test_whisper_cpu_bypasses_pyav_and_raises_model_not_installed_for_ar_eg(tmp_path: Path):
    (tmp_path / "small.en").mkdir()
    (tmp_path / "small.en" / "model.bin").write_bytes(b"fake")

    loaded_kwargs = []
    transcribed_types = []

    class FakeSeg:
        text = "  Page table lookup. "

    class FakeWhisper:
        def transcribe(self, audio, **kw):
            transcribed_types.append((type(audio), getattr(audio, "dtype", None), kw.get("vad_filter")))
            return [FakeSeg()], object()

    def fake_factory(model_dir, **kw):
        loaded_kwargs.append((model_dir, kw))
        return FakeWhisper()

    prov = FasterWhisperCPUProvider(cache_root=tmp_path, model_factory=fake_factory)
    # Lazy: not loaded on init
    assert loaded_kwargs == []

    wav = _make_pcm_wav(sample_rate=22050, duration_s=0.5)
    audio_16k, dur = decode_wav_to_16k_float32(wav)
    assert audio_16k.dtype == np.float32
    assert len(audio_16k) == 8000
    assert pytest.approx(dur, rel=0.05) == 0.5

    res = await prov.transcribe(wav, language="en")
    assert res.text == "Page table lookup."
    assert loaded_kwargs[0][1]["device"] == "cpu"
    assert loaded_kwargs[0][1]["compute_type"] == "int8"
    assert loaded_kwargs[0][1]["local_files_only"] is True
    assert transcribed_types[0] == (np.ndarray, np.float32, True)

    with pytest.raises(ModelNotInstalledError) as exc:
        await prov.transcribe(wav, language="ar-EG")
    assert "moeshawky/faster-whisper-small-egyptian-arabic" in str(exc.value)


async def test_faster_whisper_normalizes_quiet_audio_and_falls_back_when_vad_empty(tmp_path: Path):
    en_dir = tmp_path / "small.en"
    en_dir.mkdir()
    (en_dir / "model.bin").write_bytes(b"fake")

    calls: list[tuple[bool | None, str | None, float]] = []

    class FakeSeg:
        text = "Explain virtual memory."

    class FakeWhisper:
        def transcribe(self, audio, **kw):
            calls.append((kw.get("vad_filter"), kw.get("language"), float(np.max(np.abs(audio)))))
            if kw.get("vad_filter"):
                return [], object()
            return [FakeSeg()], object()

    prov = FasterWhisperCPUProvider(cache_root=tmp_path, model_factory=lambda *a, **kw: FakeWhisper())

    # Quiet non-silent 16kHz clip (~0.02 peak) should be normalized and fall back to vad_filter=False
    quiet_samples = (np.sin(np.linspace(0, 100, 8000)) * 0.02 * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(quiet_samples.tobytes())
    quiet_wav = buf.getvalue()

    res = await prov.transcribe(quiet_wav, language="en")
    assert res.text == "Explain virtual memory."
    assert len(calls) == 2
    assert calls[0][0] is True and calls[0][1] == "en"
    assert calls[0][2] > 0.35  # gain-normalized before transcribe
    assert calls[1][0] is False and calls[1][1] == "en"

    # Flat-zero silence does not amplify or trigger the vad_filter=False fallback
    calls.clear()
    silent_buf = io.BytesIO()
    with wave.open(silent_buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(np.zeros(4000, dtype="<i2").tobytes())
    silent_res = await prov.transcribe(silent_buf.getvalue(), language="en")
    assert silent_res.text == ""
    assert len(calls) == 1 and calls[0][0] is True and calls[0][2] == 0.0


async def test_openai_compatible_stt_posts_multipart():
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"text": "hello cpu"}))
    ) as c:
        prov = OpenAICompatibleSTTProvider("https://api.example.com/v1", model="whisper-1", api_key="k", client=c)
        res = await prov.transcribe(_make_pcm_wav(), language="en")
    assert res.text == "hello cpu"


async def test_piper_and_edge_tts_and_cancellation(tmp_path: Path):
    onnx_en = tmp_path / "en_US-lessac-medium.onnx"
    onnx_en.write_bytes(b"fake")

    loaded = []

    class FakeVoice:
        def synthesize_wav(self, text: str, wf):
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(22050)
            wf.writeframes(b"\x00\x00" * 100)

    def fake_loader(path: str, *, use_cuda: bool):
        assert use_cuda is False
        loaded.append(path)
        return FakeVoice()

    piper = PiperLocalTTSProvider(voices_dir=tmp_path, voice_loader=fake_loader)
    out = await piper.synthesize("Hello", language="en")
    assert out.media_type == "audio/wav"
    assert out.audio_bytes.startswith(b"RIFF")
    assert len(loaded) == 1

    with pytest.raises(ModelNotInstalledError):
        await piper.synthesize("مرحبا", language="ar-EG")

    # Edge TTS MP3 collection + mid-stream cancellation
    class FakeComm:
        def __init__(self, text, voice):
            self.voice = voice

        async def stream(self):
            yield {"type": "audio", "data": b"ID3part1"}
            yield {"type": "WordBoundary", "text": "hi"}
            yield {"type": "audio", "data": b"part2"}

    edge = EdgeTTSProvider(communicate_factory=FakeComm)
    mp3 = await edge.synthesize("Ahlan", language="ar-EG")
    assert mp3.media_type == "audio/mpeg"
    assert mp3.audio_bytes == b"ID3part1part2"
    assert mp3.voice == "ar-EG-ShakirNeural"


async def test_tts_cancellation_aborts_cleanly(tmp_path: Path):
    cancel = asyncio.Event()

    class SlowComm:
        def __init__(self, text, voice):
            pass

        async def stream(self):
            yield {"type": "audio", "data": b"a"}
            cancel.set()
            await asyncio.sleep(5)
            yield {"type": "audio", "data": b"b"}

    edge = EdgeTTSProvider(communicate_factory=SlowComm)
    with pytest.raises(ProviderCancelledError):
        await asyncio.wait_for(edge.synthesize("stop me", language="en", cancel_event=cancel), timeout=1.0)

    onnx_en = tmp_path / "en_US-lessac-medium.onnx"
    onnx_en.write_bytes(b"fake")
    piper = PiperLocalTTSProvider(voices_dir=tmp_path)
    with pytest.raises(ProviderCancelledError):
        await piper.synthesize("stop me", language="en", cancel_event=cancel)


async def test_settings_put_hot_swaps_provider_registry_and_health_masks_keys(tmp_path: Path):
    store = SettingsStore(tmp_path / "config.local.json")
    initial = AppSettings(
        stt_cache_root=str(tmp_path),
        piper_voices_dir=str(tmp_path),
        providers=ProviderSettings(tts_provider="piper_local", llm_api_key="sk-top-secret"),
    )
    store.save(initial)
    registry = ProviderRegistry(initial)
    mock_http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"data": [{"id": "qwen"}]}))
    )

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: registry
    app.dependency_overrides[get_health_http_client] = lambda: mock_http
    try:
        assert registry.get_tts().provider_id == "piper_local"
        with TestClient(app) as client:
            updated = initial.model_copy(
                update={"providers": initial.providers.model_copy(update={"tts_provider": "edge_tts"})}
            )
            r_put = client.put("/api/settings", json=updated.model_dump())
            assert r_put.status_code == 200
            assert registry.get_tts().provider_id == "edge_tts"

            r_health = client.get("/api/health")
            assert r_health.status_code == 200
            assert r_health.json()["active_providers"]["tts"] == "edge_tts"
            assert "sk-top-secret" not in r_health.text
    finally:
        app.dependency_overrides.clear()
        await registry.aclose()
        await mock_http.aclose()


async def test_settings_put_incomplete_openai_vision_returns_400_without_overwriting(tmp_path: Path):
    store = SettingsStore(tmp_path / "config.local.json")
    initial = AppSettings(
        stt_cache_root=str(tmp_path),
        piper_voices_dir=str(tmp_path),
        providers=ProviderSettings(
            vision_provider="local_llama_vision",
            vision_api_key="sk-vision-secret",
        ),
    )
    store.save(initial)
    registry = ProviderRegistry(initial)

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: registry
    try:
        with TestClient(app) as client:
            bad = initial.model_copy(
                update={
                    "providers": initial.providers.model_copy(
                        update={
                            "vision_provider": "openai_compatible_vision",
                            "vision_base_url": "",
                            "vision_model": "",
                        }
                    )
                }
            )
            r_put = client.put("/api/settings", json=bad.model_dump())
            assert r_put.status_code == 400
            assert "sk-vision-secret" not in r_put.text
            assert store.load().providers.vision_provider == "local_llama_vision"
            assert registry.get_vision().provider_id == "local_llama_vision"
    finally:
        app.dependency_overrides.clear()
        await registry.aclose()


@pytest.mark.live
async def test_live_local_piper_and_whisper_roundtrip():
    piper_dir = Path(r"D:\ai-cache\piper-voices")
    stt_root = Path(r"D:\ai-cache")
    if not (piper_dir / "en_US-lessac-medium.onnx").is_file() or not (stt_root / "small.en" / "model.bin").is_file():
        pytest.skip("Local Piper or Whisper small.en assets not present")
    tts = PiperLocalTTSProvider(voices_dir=piper_dir)
    stt = FasterWhisperCPUProvider(cache_root=stt_root)
    audio = await tts.synthesize("Virtual memory uses a page table.", language="en")
    assert audio.audio_bytes.startswith(b"RIFF")
    result = await stt.transcribe(audio.audio_bytes, language="en")
    assert "page" in result.text.lower()
