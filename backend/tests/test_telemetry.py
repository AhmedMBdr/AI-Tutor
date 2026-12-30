from __future__ import annotations

import base64
from pathlib import Path
import time

from fastapi.testclient import TestClient

from app.api.ws_session import get_session_registry, get_ws_provider_registry
from app.main import app
from app.providers.base import STTProvider, STTResult
from app.session.orchestrator import SessionRegistry
from app.session.telemetry import StageTimer, TurnMetrics
from tests.test_ws_session import (
    _FakeProviderRegistry,
    _FakeTTSProvider,
    _ScriptedLLMProvider,
    _receive_until,
    _seed_test_vault,
)


class _NoneDurationSTTProvider(STTProvider):
    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        return STTResult(text="explain paging", language=language, duration_s=None)


def test_turn_metrics_payload_and_single_line_summary() -> None:
    metrics = TurnMetrics(
        turn_id="turn-1",
        turn_seq=3,
        llm_ttft_ms=420.5,
        llm_total_ms=1800.2,
        tts_beat_ms=[290.0, 310.5],
        total_ms=2150.0,
        warnings_count=1,
        dropped_actions_count=2,
    )
    payload = metrics.to_payload()
    assert payload
    assert payload["turn_id"] == "turn-1"
    assert payload["turn_seq"] == 3
    assert payload["llm_ttft_ms"] == 420.5
    assert payload["llm_total_ms"] == 1800.2
    assert payload["tts_beat_ms"] == [290.0, 310.5]
    assert payload["warnings_count"] == 1
    assert payload["dropped_actions_count"] == 2

    summary = metrics.format_summary()
    assert "\n" not in summary
    assert "[Turn #3]" in summary
    assert "LLM: 1.80s (ttft 0.42s)" in summary
    assert "TTS: [0.29s, 0.31s]" in summary
    assert "warn=1" in summary
    assert "dropped=2" in summary


def test_stage_timer_records_prep_stages() -> None:
    timer = StageTimer()
    timer.start("extract_ms")
    time.sleep(0.01)
    elapsed_extract = timer.stop("extract_ms")
    timer.start("objective_build_ms")
    time.sleep(0.01)
    elapsed_obj = timer.stop("objective_build_ms")

    assert elapsed_extract > 0
    assert elapsed_obj > 0

    timings = timer.as_dict()
    assert timings["extract_ms"] > 0
    assert timings["objective_build_ms"] > 0
    assert timings["total_prep_ms"] >= timings["extract_ms"] + timings["objective_build_ms"] - 0.5
    for val in timings.values():
        assert isinstance(val, float)
        assert val == round(val, 2)

    summary = timer.format_summary("prep:test")
    assert "\n" not in summary
    assert "prep:test" in summary
    assert "extract_ms=" in summary
    assert "total_prep_ms=" in summary


def test_ws_voice_handles_none_stt_duration_and_emits_turn_timings(tmp_path: Path) -> None:
    _, store = _seed_test_vault(tmp_path)
    registry = SessionRegistry(store)
    stream = [
        '{"beats":[{"beat_id":"b1","speech_text":"Paging splits addresses into VPN and offset.","actions":[]}],"objective_complete":false}'
    ]
    llm = _ScriptedLLMProvider(streams=[stream])
    tts = _FakeTTSProvider()
    stt = _NoneDurationSTTProvider()
    fake_providers = _FakeProviderRegistry(llm=llm, tts=tts, stt=stt)

    app.dependency_overrides[get_session_registry] = lambda: registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: fake_providers
    try:
        with TestClient(app) as client:
            created = client.post(
                "/api/sessions",
                json={"lecture_slug": "os-paging", "language": "en"},
            )
            assert created.status_code == 200
            session_id = created.json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                _ = ws.receive_json()  # initial SESSION_STATE
                audio_b64 = base64.b64encode(b"RIFF\x00\x00\x00\x00WAVE").decode("ascii")
                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": audio_b64})
                msgs = _receive_until(ws, "TURN_DONE")

            transcript_msg = next(m for m in msgs if m["type"] == "VOICE_TRANSCRIPT")
            assert transcript_msg["text"] == "explain paging"
            assert transcript_msg["duration_s"] is None

            done_msg = next(m for m in msgs if m["type"] == "TURN_DONE")
            timings = done_msg["timings"]
            assert timings["stt_ms"] >= 0
            assert timings["llm_ttft_ms"] >= 0
            assert timings["llm_total_ms"] >= 0
            assert len(timings["tts_beat_ms"]) >= 1
    finally:
        app.dependency_overrides.pop(get_session_registry, None)
        app.dependency_overrides.pop(get_ws_provider_registry, None)
