from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator
import io
import json
from pathlib import Path
import threading
import time
from typing import Any
import wave

from fastapi.testclient import TestClient
import numpy as np

from app.api.ws_session import get_session_registry, get_ws_provider_registry
from app.config import SettingsStore
from app.main import app
from app.models.dsl import AddNodeAction, Beat, OpenBranchAction
from app.models.settings import AppSettings
from app.providers.base import (
    LLMProvider,
    LLMRequest,
    LLMResponse,
    LLMStreamChunk,
    STTProvider,
    STTResult,
    TTSProvider,
    TTSResult,
)
from app.providers.errors import ProviderCancelledError
from app.providers.stt import decode_wav_to_16k_float32
from app.session.orchestrator import SessionRegistry
from app.session.prompts import build_turn_instruction, classify_user_utterance
from app.vault.manager import VaultManager
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)


def _make_pcm16_wav_bytes(duration_s: float = 0.25, sample_rate: int = 16000) -> bytes:
    n_samples = int(round(duration_s * sample_rate))
    t = np.linspace(0.0, duration_s, num=n_samples, endpoint=False, dtype=np.float32)
    pcm16 = (0.2 * np.sin(2.0 * np.pi * 440.0 * t) * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    wav_bytes = buf.getvalue()
    samples, decoded_dur = decode_wav_to_16k_float32(wav_bytes)
    assert samples.size == n_samples
    assert abs(decoded_dur - duration_s) < 1e-3
    return wav_bytes


def _make_objective() -> ObjectiveChunk:
    return ObjectiveChunk(
        number=1,
        slug="paging-basics",
        title="Paging & Address Translation",
        source_pages=[1, 2],
        concepts_md="Virtual addresses split into VPN and offset; the page table maps VPN to frame.",
        code_and_equations=["physical_addr = (frame << 12) | offset"],
        diagram_refs=["diag-01"],
        visual_sequence=[
            "Draw virtual address split into VPN and offset.",
            "Trace page table lookup to physical frame.",
        ],
        quiz_prompt="Draw how a 16-bit virtual address translates with 4KB pages.",
        quiz_rubric=["4-bit VPN, 12-bit offset, page table lookup"],
        token_count=80,
    )


def _seed_test_vault(tmp_path: Path) -> tuple[VaultManager, SettingsStore]:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()

    obj1 = _make_objective()
    diagrams = [
        DiagramDescription(
            diagram_id="diag-01",
            filename="paging.png",
            page_number=1,
            caption="Paging flow",
            status="grounded",
            summary="Virtual address splits into VPN and offset.",
        )
    ]
    index = LectureIndex(
        slug="os-paging",
        title="Operating Systems: Paging",
        source_filename="os-paging.pdf",
        source_hash="hash123",
        created_at="2026-12-26T10:00:00Z",
        updated_at="2026-12-26T10:00:00Z",
        diagram_count=1,
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                title=obj1.title,
                filename=f"obj-01-{obj1.slug}.md",
                token_count=obj1.token_count,
                source_pages=obj1.source_pages,
            )
        ],
    )
    vault.write_lecture(index, [obj1], diagrams)

    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault_dir)))
    return vault, store


class _FakeProviderRegistry:
    def __init__(self, llm: LLMProvider, tts: TTSProvider, stt: STTProvider) -> None:
        self._llm = llm
        self._tts = tts
        self._stt = stt

    def get_llm(self) -> LLMProvider:
        return self._llm

    def get_tts(self) -> TTSProvider:
        return self._tts

    def get_stt(self) -> STTProvider:
        return self._stt


class _ScriptedLLMProvider(LLMProvider):
    def __init__(self, streams: list[list[str]]) -> None:
        self._streams = list(streams)
        self.requests: list[LLMRequest] = []

    @property
    def provider_id(self) -> str:
        return "local_llama"

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        raise NotImplementedError

    async def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        self.requests.append(request)
        script = self._streams.pop(0) if self._streams else []
        for chunk in script:
            if cancel_event is not None and cancel_event.is_set():
                raise ProviderCancelledError("cancelled")
            yield LLMStreamChunk(text=chunk, is_final=False)
            await asyncio.sleep(0)
        yield LLMStreamChunk(text="", is_final=True)


class _FakeTTSProvider(TTSProvider):
    @property
    def provider_id(self) -> str:
        return "piper_local"

    async def synthesize(
        self,
        text: str,
        language: str = "en",
        voice: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> TTSResult:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError("tts cancelled")
        return TTSResult(
            audio_bytes=b"RIFF\x00\x00\x00\x00WAVEfmt ",
            media_type="audio/wav",
            voice="en_US-lessac-medium",
        )


class _StaticSTTProvider(STTProvider):
    def __init__(self, text: str | list[str], *, duration_s: float = 1.84) -> None:
        self._texts = [text] if isinstance(text, str) else list(text)
        self._duration_s = duration_s
        self.calls: list[tuple[bytes, str, str]] = []

    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        self.calls.append((audio_bytes, language, filename))
        text = self._texts.pop(0) if len(self._texts) > 1 else self._texts[0]
        return STTResult(text=text, language=language, duration_s=self._duration_s)


class _GatedSlowSTTProvider(STTProvider):
    def __init__(self, transcript: str = "Stale transcript") -> None:
        self._transcript = transcript
        self.stt_started = asyncio.Event()
        self.release_stt = asyncio.Event()
        self._started_signal = threading.Event()
        self._cancelled_signal = threading.Event()
        self._loop: asyncio.AbstractEventLoop | None = None

    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    def wait_until_started(self, timeout: float = 2.0) -> bool:
        return self._started_signal.wait(timeout=timeout)

    def wait_until_cancelled(self, timeout: float = 0.2) -> bool:
        return self._cancelled_signal.wait(timeout=timeout)

    def release(self) -> None:
        if self._loop is not None:
            self._loop.call_soon_threadsafe(self.release_stt.set)
        else:
            self.release_stt.set()

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        self._loop = asyncio.get_running_loop()
        self.stt_started.set()
        self._started_signal.set()
        try:
            await asyncio.wait_for(self.release_stt.wait(), timeout=2.0)
        except asyncio.CancelledError:
            self._cancelled_signal.set()
            raise
        return STTResult(text=self._transcript, language=language, duration_s=1.5)


class _ThreadBlockedSTTProvider(STTProvider):
    def __init__(self, transcript: str = "Stale thread transcript") -> None:
        self._transcript = transcript
        self.thread_started = threading.Event()
        self.release_thread = threading.Event()
        self.thread_finished = threading.Event()

    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    def _blocking_worker(self) -> str:
        self.thread_started.set()
        self.release_thread.wait(timeout=1.0)
        self.thread_finished.set()
        return self._transcript

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        worker_task = asyncio.create_task(asyncio.to_thread(self._blocking_worker))
        try:
            text = await asyncio.shield(worker_task)
        except asyncio.CancelledError:
            text = await worker_task
        return STTResult(text=text, language=language, duration_s=1.4)


def _receive_until(ws: Any, target_type: str, *, limit: int = 30) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = []
    for _ in range(limit):
        msg = ws.receive_json()
        messages.append(msg)
        if msg.get("type") == target_type:
            return messages
    raise AssertionError(
        f"Did not receive {target_type!r} within {limit} messages; got {[m.get('type') for m in messages]}"
    )


def test_classify_user_utterance_quiz_intents_and_negation_guards(tmp_path: Path) -> None:
    for finish_phrase in ("I'm finished", "submit my drawing", "خلصت", "انتهيت تمام"):
        assert classify_user_utterance(finish_phrase, in_quiz=True) == "quiz_finish"

    for negated_phrase in (
        "I'm not finished yet",
        "haven't finished",
        "لسه ما خلصتش",
        "مش جاهز",
    ):
        assert classify_user_utterance(negated_phrase, in_quiz=True) == "quiz_hint"

    for hint_phrase in ("Can I get a hint on the offset?", "ممكن تلميح؟"):
        assert classify_user_utterance(hint_phrase, in_quiz=True) == "quiz_hint"

    obj = _make_objective()
    hint_instruction = build_turn_instruction(
        mode="quiz",
        trigger="quiz_hint",
        user_text="Can I get a hint on the offset?",
        objective=obj,
        visual_step_index=0,
        active_canvas_ids=["va"],
        language="en",
    )
    assert "hint" in hint_instruction.lower()
    assert "without revealing" in hint_instruction.lower()

    finish_instruction = build_turn_instruction(
        mode="quiz",
        trigger="quiz_finish",
        user_text="I'm finished",
        objective=obj,
        visual_step_index=0,
        active_canvas_ids=["va"],
        language="en",
    )
    assert "submit" in finish_instruction.lower()

    for non_quiz_phrase in ("I'm finished", "خلصت"):
        result_main = classify_user_utterance(non_quiz_phrase, in_quiz=False)
        assert result_main not in ("quiz_finish", "quiz_hint")
        assert result_main == "general_question"

    _, store = _seed_test_vault(tmp_path)
    orch = SessionRegistry(store).create_session("os-paging", language="en")
    assert orch.prepare_user_turn("I'm finished", source="voice").trigger == "general_question"
    orch.mode = "quiz"
    assert orch.prepare_user_turn("I'm finished", source="voice").trigger == "quiz_finish"
    assert orch.prepare_user_turn("I'm not finished yet", source="voice").trigger == "quiz_hint"


def test_ws_voice_audio_emits_voice_transcript_before_turn_started_and_logs_voice_telemetry(
    tmp_path: Path,
) -> None:
    vault, store = _seed_test_vault(tmp_path)
    llm_reply = (
        '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"That arrow maps the VPN into the page table.",'
        '"actions":[{"type":"highlight","ids":["arrow_va_pt"],"style":"focus"}]}]}'
    )
    llm = _ScriptedLLMProvider(streams=[[llm_reply]])
    tts = _FakeTTSProvider()
    stt = _StaticSTTProvider(
        ["Wait, I don't understand that arrow", "   "],
        duration_s=1.84,
    )
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    wav_b64 = base64.b64encode(_make_pcm16_wav_bytes()).decode("ascii")

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json(
                    {
                        "type": "COMMITTED_BOARD_SYNC",
                        "active_canvas_ids": ["va", "pt", "arrow_va_pt"],
                        "board_summary": "VA connected to PT via arrow_va_pt",
                    }
                )
                ws.send_json(
                    {
                        "type": "USER_VOICE_AUDIO",
                        "audio_b64": wav_b64,
                        "pointed_element": {
                            "semanticId": "arrow_va_pt",
                            "label": "VA to PT Arrow",
                            "kind": "arrow",
                        },
                    }
                )

                msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                msg_types = [m["type"] for m in msgs]
                assert "VOICE_TRANSCRIPT" in msg_types
                assert "TURN_STARTED" in msg_types
                vt_idx = msg_types.index("VOICE_TRANSCRIPT")
                ts_idx = msg_types.index("TURN_STARTED")
                assert vt_idx < ts_idx

                assert msgs[vt_idx] == {
                    "type": "VOICE_TRANSCRIPT",
                    "text": "Wait, I don't understand that arrow",
                    "language": "en",
                    "duration_s": 1.84,
                }
                assert msgs[ts_idx]["trigger"] == "confusion"

                assert len(llm.requests) == 1
                req = llm.requests[0]
                assert req.enable_thinking is False
                prompt_blob = "\n".join(m.content for m in req.messages)
                assert "VA to PT Arrow" in prompt_blob
                assert "id=arrow_va_pt" in prompt_blob

                # Recoverable invalid_audio and empty_transcript errors do not record turns or close WS.
                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": "%%%bad-base64%%%"})
                bad_audio_err = ws.receive_json()
                assert bad_audio_err["type"] == "ERROR"
                assert bad_audio_err["code"] == "invalid_audio"
                assert bad_audio_err["recoverable"] is True

                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": wav_b64})
                empty_stt_err = ws.receive_json()
                assert empty_stt_err["type"] == "ERROR"
                assert empty_stt_err["code"] == "empty_transcript"
                assert empty_stt_err["recoverable"] is True
                assert len(llm.requests) == 1

            telemetry_path = vault.root / "telemetry" / f"{session_id}.jsonl"
            assert telemetry_path.is_file()
            telemetry_records = [
                json.loads(line)
                for line in telemetry_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            interruption_events = [
                ev for ev in telemetry_records if ev.get("event") == "interruption"
            ]
            assert len(interruption_events) == 1
            assert interruption_events[0]["source"] == "voice"
            assert interruption_events[0]["trigger"] == "confusion"
            assert interruption_events[0]["pointed_id"] == "arrow_va_pt"
    finally:
        app.dependency_overrides.clear()


def test_ws_cancel_turn_during_slow_stt_aborts_before_llm_starts(tmp_path: Path) -> None:
    _, store = _seed_test_vault(tmp_path)
    fresh_reply = (
        '{"topic":"Paging","beats":[{"beat_id":"b_fresh","speech_text":"Answering your fresh question.",'
        '"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]}]}'
    )
    llm = _ScriptedLLMProvider(streams=[[fresh_reply]])
    tts = _FakeTTSProvider()
    stt = _GatedSlowSTTProvider(transcript="Stale transcript")
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    wav_b64 = base64.b64encode(_make_pcm16_wav_bytes()).decode("ascii")

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": wav_b64})
                assert stt.wait_until_started(timeout=2.0) is True
                assert stt.stt_started.is_set() is True
                assert stt.release_stt.is_set() is False

                t0 = time.perf_counter()
                ws.send_json({"type": "CANCEL_TURN"})
                cancelled_fast = stt.wait_until_cancelled(timeout=0.2)
                cancel_elapsed_s = time.perf_counter() - t0

                # Release gate after CANCEL_TURN, then send a fresh USER_TEXT turn.
                stt.release()
                ws.send_json({"type": "USER_TEXT", "text": "Fresh question"})
                msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                assert cancelled_fast is True
                assert cancel_elapsed_s < 0.05
                assert all(m.get("type") != "VOICE_TRANSCRIPT" for m in msgs)
                turn_starts = [m for m in msgs if m.get("type") == "TURN_STARTED"]
                assert len(turn_starts) == 1
                assert len(llm.requests) == 1
                prompt_blob = "\n".join(m.content for m in llm.requests[0].messages)
                assert "Stale transcript" not in prompt_blob
                assert "Fresh question" in prompt_blob
    finally:
        app.dependency_overrides.clear()


def test_ws_voice_branch_return_phrase_closes_branch_immediately(tmp_path: Path) -> None:
    _, store = _seed_test_vault(tmp_path)
    resume_main_reply = (
        '{"topic":"Paging","beats":[{"beat_id":"b_main","speech_text":"نكمل شرح جدول الصفحات.",'
        '"actions":[{"type":"highlight","ids":["va"],"style":"focus"}]}]}'
    )
    llm = _ScriptedLLMProvider(streams=[[resume_main_reply]])
    tts = _FakeTTSProvider()
    stt = _StaticSTTProvider("فهمت", duration_s=0.92)
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    wav_b64 = base64.b64encode(_make_pcm16_wav_bytes()).decode("ascii")

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "ar-EG"}
            ).json()["session_id"]
            orchestrator = session_registry.get_session(session_id)
            orchestrator.record_committed_beat(
                Beat(
                    beat_id="b_init",
                    speech_text="Main board",
                    actions=[AddNodeAction(type="add_node", id="va", kind="box", label="VA")],
                )
            )
            orchestrator.record_committed_beat(
                Beat(
                    beat_id="b_branch",
                    speech_text="Opening side branch",
                    actions=[
                        OpenBranchAction(type="open_branch", title="TLB Miss"),
                        AddNodeAction(type="add_node", id="tlb", kind="box", label="TLB"),
                    ],
                )
            )
            assert orchestrator.snapshot().mode == "branch"

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                init_state = ws.receive_json()
                assert init_state["type"] == "SESSION_STATE"
                assert init_state["snapshot"]["mode"] == "branch"

                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": wav_b64})
                msgs = _receive_until(ws, "TURN_DONE")
                final_state = ws.receive_json()
                assert final_state["type"] == "SESSION_STATE"
                assert final_state["snapshot"]["mode"] == "main"

                msg_types = [m["type"] for m in msgs]
                vt_idx = msg_types.index("VOICE_TRANSCRIPT")
                bc_idx = msg_types.index("BRANCH_CLOSED")
                ts_idx = msg_types.index("TURN_STARTED")
                td_idx = msg_types.index("TURN_DONE")
                assert vt_idx < bc_idx < ts_idx < td_idx

                assert msgs[vt_idx]["text"] == "فهمت"
                assert msgs[vt_idx]["language"] == "ar-EG"
                assert msgs[bc_idx]["branch"]["title"] == "TLB Miss"
                assert msgs[ts_idx]["trigger"] == "return_from_branch"
    finally:
        app.dependency_overrides.clear()


def test_ws_cancel_turn_detaches_blocked_stt_thread_and_drops_late_result(
    tmp_path: Path,
) -> None:
    _, store = _seed_test_vault(tmp_path)
    fresh_reply = (
        '{"topic":"Paging","beats":[{"beat_id":"b_thread_fresh","speech_text":"Prompt reply while STT worker is still blocked.",'
        '"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]}]}'
    )
    llm = _ScriptedLLMProvider(streams=[[fresh_reply]])
    tts = _FakeTTSProvider()
    stt = _ThreadBlockedSTTProvider(transcript="Stale thread transcript")
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    wav_b64 = base64.b64encode(_make_pcm16_wav_bytes()).decode("ascii")

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": wav_b64})
                assert stt.thread_started.wait(timeout=2.0) is True
                assert stt.release_thread.is_set() is False

                t0 = time.perf_counter()
                ws.send_json({"type": "CANCEL_TURN"})
                ws.send_json(
                    {"type": "USER_TEXT", "text": "Fresh question while STT blocked"}
                )
                turn_started = ws.receive_json()
                started_elapsed_s = time.perf_counter() - t0
                stale_still_blocked_at_turn_start = not stt.thread_finished.is_set()

                rest_msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                assert turn_started["type"] == "TURN_STARTED"
                assert stale_still_blocked_at_turn_start is True
                assert started_elapsed_s < 0.2

                # Now release the blocked stale worker thread and verify zero stale events leak.
                stt.release_thread.set()
                assert stt.thread_finished.wait(timeout=2.0) is True
                time.sleep(0.03)
                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                flush_msgs = _receive_until(ws, "SESSION_STATE")

                all_msgs = [turn_started, *rest_msgs, *flush_msgs]
                assert all(m.get("type") != "VOICE_TRANSCRIPT" for m in all_msgs)
                turn_starts = [m for m in all_msgs if m.get("type") == "TURN_STARTED"]
                assert len(turn_starts) == 1
                assert len(llm.requests) == 1
                prompt_blob = "\n".join(m.content for m in llm.requests[0].messages)
                assert "Stale thread transcript" not in prompt_blob
                assert "Fresh question while STT blocked" in prompt_blob
    finally:
        stt.release_thread.set()
        app.dependency_overrides.clear()
