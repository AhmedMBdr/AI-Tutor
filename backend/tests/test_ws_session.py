from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator
from pathlib import Path
import time
from typing import Any

from fastapi.testclient import TestClient

from app.api.ws_session import get_session_registry, get_ws_provider_registry
from app.config import SettingsStore
from app.main import app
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
from app.providers.errors import (
    ModelNotInstalledError,
    ProviderCancelledError,
    ProviderUnavailableError,
)
from app.session.orchestrator import SessionRegistry
from app.session.turn_runner import IncrementalBeatExtractor
from app.vault.manager import VaultManager
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)


def _seed_test_vault(tmp_path: Path) -> tuple[VaultManager, SettingsStore]:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()

    obj1 = ObjectiveChunk(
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
        quiz_prompt="How many bits form the offset for a 4KB page?",
        quiz_rubric=["12 bits"],
        token_count=80,
    )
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
    def __init__(
        self,
        llm: LLMProvider,
        tts: TTSProvider,
        stt: STTProvider,
    ) -> None:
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
    def __init__(
        self,
        *,
        provider_id_name: str = "local_llama",
        streams: list[list[str | tuple[str, asyncio.Event]]] | None = None,
        fail_400_on_response_format: bool = False,
    ) -> None:
        self._provider_id = provider_id_name
        self._streams = list(streams or [])
        self._fail_400_on_response_format = fail_400_on_response_format
        self.requests: list[LLMRequest] = []
        self.cancel_events: list[asyncio.Event | None] = []

    @property
    def provider_id(self) -> str:
        return self._provider_id

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        raise NotImplementedError

    async def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        self.requests.append(request)
        self.cancel_events.append(cancel_event)

        if self._fail_400_on_response_format and request.response_format is not None:
            raise ProviderUnavailableError(f"{self._provider_id} returned HTTP 400")

        script = self._streams.pop(0) if self._streams else []
        for item in script:
            if cancel_event is not None and cancel_event.is_set():
                raise ProviderCancelledError("cancelled")
            if isinstance(item, tuple) and item[0] == "WAIT":
                gate = item[1]
                wait_gate = asyncio.create_task(gate.wait())
                if cancel_event is not None:
                    wait_cancel = asyncio.create_task(cancel_event.wait())
                    done, pending = await asyncio.wait(
                        {wait_gate, wait_cancel},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for task in pending:
                        task.cancel()
                    if wait_cancel in done:
                        raise ProviderCancelledError("cancelled while waiting")
                else:
                    await wait_gate
                continue
            assert isinstance(item, str)
            yield LLMStreamChunk(text=item, is_final=False)
            await asyncio.sleep(0)
        yield LLMStreamChunk(text="", is_final=True)


class _FakeTTSProvider(TTSProvider):
    def __init__(self, *, error: Exception | None = None) -> None:
        self._error = error
        self.calls: list[tuple[str, str]] = []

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
        self.calls.append((text, language))
        if self._error is not None:
            raise self._error
        return TTSResult(
            audio_bytes=b"RIFF\x00\x00\x00\x00WAVEfmt ",
            media_type="audio/wav",
            voice="en_US-lessac-medium",
        )


class _FakeSTTProvider(STTProvider):
    def __init__(
        self,
        *,
        transcript: str = "What is the offset?",
        error_by_language: dict[str, Exception] | None = None,
    ) -> None:
        self._transcript = transcript
        self._error_by_language = error_by_language or {}
        self.calls: list[tuple[bytes, str, str]] = []

    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        self.calls.append((audio_bytes, language, filename))
        if language in self._error_by_language:
            raise self._error_by_language[language]
        return STTResult(text=self._transcript, language=language, duration_s=1.2)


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


def test_ws_incremental_beat_streaming_and_instant_cancel_zero_leak(tmp_path: Path):
    _, store = _seed_test_vault(tmp_path)
    hold_beat_2 = asyncio.Event()

    beat1_part1 = '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Virtual address '
    beat1_part2 = 'splits into VPN and offset.","pause_ms":400,"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]}'
    beat2_tail = ',{"beat_id":"b2","speech_text":"Beat two should never leak.","pause_ms":300,"actions":[{"type":"add_node","id":"pt","kind":"box","label":"Page Table"}]}]}'

    llm = _ScriptedLLMProvider(
        streams=[[beat1_part1, beat1_part2, ("WAIT", hold_beat_2), beat2_tail]]
    )
    tts = _FakeTTSProvider()
    stt = _FakeSTTProvider()
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            resp = client.post("/api/sessions", json={"lecture_slug": "os-paging", "language": "en"})
            assert resp.status_code == 200
            session_id = resp.json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                init_msg = ws.receive_json()
                assert init_msg["type"] == "SESSION_STATE"
                assert init_msg["snapshot"]["session_id"] == session_id

                ws.send_json({"type": "START_OBJECTIVE"})
                beat1_msgs = _receive_until(ws, "BEAT_DONE")
                assert not hold_beat_2.is_set(), "Beat 1 must finish streaming while Beat 2 is still blocked"

                msg_types = [m["type"] for m in beat1_msgs]
                assert msg_types == ["TURN_STARTED", "BEAT_ACTIONS", "TTS_AUDIO_CHUNK", "BEAT_DONE"]
                assert beat1_msgs[1]["beat"]["beat_id"] == "b1"
                assert beat1_msgs[1]["beat"]["actions"][0]["id"] == "va"
                assert beat1_msgs[2]["beat_id"] == "b1"
                assert base64.b64decode(beat1_msgs[2]["audio_b64"]).startswith(b"RIFF")
                assert beat1_msgs[3]["beat_id"] == "b1"

                t0 = time.perf_counter()
                ws.send_json({"type": "CANCEL_TURN"})
                cancel_msgs = _receive_until(ws, "TURN_CANCELLED")
                elapsed_s = time.perf_counter() - t0
                assert elapsed_s < 0.2
                assert cancel_msgs[-1]["turn_id"] == beat1_msgs[0]["turn_id"]
                assert llm.cancel_events[0] is not None
                assert llm.cancel_events[0].is_set() is True

                # Release the gate and send a benign command to flush any stray frames.
                hold_beat_2.set()
                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                after_cancel = _receive_until(ws, "SESSION_STATE")
                leaked = [
                    m
                    for m in after_cancel
                    if m.get("type") in ("BEAT_ACTIONS", "TTS_AUDIO_CHUNK")
                    and (
                        m.get("beat_id") == "b2"
                        or (isinstance(m.get("beat"), dict) and m["beat"].get("beat_id") == "b2")
                    )
                ]
                assert leaked == []
                assert all(m.get("type") != "TURN_DONE" for m in after_cancel)
    finally:
        app.dependency_overrides.clear()


def test_ws_tts_unavailable_degrades_to_visual_beats_without_crashing(tmp_path: Path):
    _, store = _seed_test_vault(tmp_path)
    two_beat_json = (
        '{"topic":"Paging","beats":['
        '{"beat_id":"b1","speech_text":"First beat visual only.","pause_ms":300,'
        '"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]},'
        '{"beat_id":"b2","speech_text":"Second beat visual only.","pause_ms":300,'
        '"actions":[{"type":"highlight","ids":["va"],"style":"focus"}]}'
        "]}"
    )
    llm = _ScriptedLLMProvider(streams=[[two_beat_json]])
    tts = _FakeTTSProvider(error=ModelNotInstalledError("Piper voice missing"))
    stt = _FakeSTTProvider()
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_OBJECTIVE"})
                msgs = _receive_until(ws, "TURN_DONE")
                state_after = ws.receive_json()
                assert state_after["type"] == "SESSION_STATE"

                beat_actions = [m for m in msgs if m["type"] == "BEAT_ACTIONS"]
                beat_dones = [m for m in msgs if m["type"] == "BEAT_DONE"]
                tts_chunks = [m for m in msgs if m["type"] == "TTS_AUDIO_CHUNK"]
                errors = [m for m in msgs if m["type"] == "ERROR"]

                assert [m["beat"]["beat_id"] for m in beat_actions] == ["b1", "b2"]
                assert [m["beat_id"] for m in beat_dones] == ["b1", "b2"]
                assert tts_chunks == []
                assert len(errors) == 1
                assert errors[0]["code"] == "tts_unavailable"
                assert errors[0]["recoverable"] is True

                # Socket remains usable after recoverable TTS error.
                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                assert ws.receive_json()["type"] == "SESSION_STATE"
    finally:
        app.dependency_overrides.clear()


def test_ws_fenced_or_repaired_json_falls_back_to_whole_turn_sanitizer_and_strips_think(
    tmp_path: Path,
):
    _, store = _seed_test_vault(tmp_path)
    # Split <think> tag across chunks + fenced JSON with trailing commas.
    fenced_chunks = [
        "<thi",
        "nk>hidden draft</thi",
        "nk>\n```json\n",
        '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Clean beat.",',
        '"actions":[{"type":"add_node","id":"n1","kind":"box","label":"N1",},],}]}',
        "\n```",
    ]
    llm = _ScriptedLLMProvider(
        provider_id_name="openai_compatible",
        streams=[fenced_chunks],
        fail_400_on_response_format=True,
    )
    tts = _FakeTTSProvider()
    stt = _FakeSTTProvider()
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_OBJECTIVE"})
                msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # OpenAI-compatible 400 retried once with response_format=None.
                assert len(llm.requests) == 2
                assert llm.requests[0].response_format is not None
                assert llm.requests[1].response_format is None
                assert all(req.enable_thinking is False for req in llm.requests)

                beat_actions = [m for m in msgs if m["type"] == "BEAT_ACTIONS"]
                assert len(beat_actions) == 1
                assert beat_actions[0]["beat"]["beat_id"] == "b1"
                assert beat_actions[0]["beat"]["speech_text"] == "Clean beat."
                assert "hidden draft" not in str(msgs)
                assert "<think>" not in str(msgs)
    finally:
        app.dependency_overrides.clear()

    # Direct extractor fallback check when incremental scan sees 0 beats until finalize().
    fallback_extractor = IncrementalBeatExtractor(existing_ids=[], branch_depth=0)
    assert (
        fallback_extractor.feed(
            '<think>unclosed draft\n```json\n{"topic":"T","beats":[{"beat_id":"b1","speech_text":"Ok","actions":[{"type":"add_node","id":"x","kind":"box","label":"X",},]}]}\n```'
        )
        == []
    )
    repaired_beats = fallback_extractor.finalize()
    assert len(repaired_beats) == 1
    assert repaired_beats[0].beat_id == "b1"
    assert fallback_extractor.had_think_leak is True


def test_ws_user_text_pointer_voice_stt_and_branch_return(tmp_path: Path):
    _, store = _seed_test_vault(tmp_path)
    reply_user_text = (
        '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"VA holds the virtual page number.",'
        '"actions":[{"type":"highlight","ids":["va"],"style":"focus"}]}]}'
    )
    reply_open_branch = (
        '{"topic":"Paging","beats":[{"beat_id":"b2","speech_text":"Let us branch to binary offsets.",'
        '"actions":[{"type":"open_branch","title":"Binary Offsets"},'
        '{"type":"add_node","id":"bits","kind":"box","label":"12-bit Offset"}]}]}'
    )
    llm = _ScriptedLLMProvider(streams=[[reply_user_text], [reply_open_branch]])
    tts = _FakeTTSProvider()
    stt = _FakeSTTProvider(
        transcript="Wait, can we open a branch on binary offsets?",
        error_by_language={"ar-EG": ModelNotInstalledError("Arabic STT model missing")},
    )
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # 1. Committed board sync + USER_TEXT with camelCase semanticId pointer.
                ws.send_json(
                    {
                        "type": "COMMITTED_BOARD_SYNC",
                        "active_canvas_ids": ["va"],
                        "board_summary": "Nodes: VA (va)",
                    }
                )
                ws.send_json(
                    {
                        "type": "USER_TEXT",
                        "text": "What does this box mean?",
                        "pointed_element": {"semanticId": "va", "label": "VA", "kind": "box"},
                    }
                )
                _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                assert len(llm.requests) == 1
                req = llm.requests[0]
                assert req.enable_thinking is False
                joined_prompt = "\n".join(m.content for m in req.messages)
                assert '[Student is pointing at: "VA" (id=va, kind=box)]' in joined_prompt

                # 2. USER_VOICE_AUDIO -> STT -> opens a branch.
                wav_b64 = base64.b64encode(b"RIFFfakewav").decode("ascii")
                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": wav_b64})
                voice_msgs = _receive_until(ws, "TURN_DONE")
                branch_state = ws.receive_json()
                assert branch_state["type"] == "SESSION_STATE"
                assert branch_state["snapshot"]["mode"] == "branch"
                assert branch_state["snapshot"]["active_canvas_ids"] == ["bits"]
                assert any(m["type"] == "BRANCH_OPENED" for m in voice_msgs)
                assert len(stt.calls) == 1
                assert stt.calls[0][0] == b"RIFFfakewav"
                assert stt.calls[0][1] == "en"

                # 3. RETURN_FROM_BRANCH restores Main Canvas IDs verbatim.
                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                closed_msg = ws.receive_json()
                restored_state = ws.receive_json()
                assert closed_msg["type"] == "BRANCH_CLOSED"
                assert restored_state["type"] == "SESSION_STATE"
                assert restored_state["snapshot"]["mode"] == "main"
                assert restored_state["snapshot"]["active_canvas_ids"] == ["va"]

            # 4. ar-EG STT ModelNotInstalledError -> recoverable ERROR (stt_not_installed).
            ar_session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "ar-EG"}
            ).json()["session_id"]
            with client.websocket_connect(f"/ws/session/{ar_session_id}") as ws_ar:
                assert ws_ar.receive_json()["type"] == "SESSION_STATE"
                ws_ar.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": wav_b64})
                err_msg = ws_ar.receive_json()
                assert err_msg["type"] == "ERROR"
                assert err_msg["code"] == "stt_not_installed"
                assert err_msg["recoverable"] is True
                # Socket stays open.
                ws_ar.send_json({"type": "RETURN_FROM_BRANCH"})
                assert ws_ar.receive_json()["type"] == "SESSION_STATE"
    finally:
        app.dependency_overrides.clear()


def test_end_and_switch_language_handoff_resume_roundtrip(tmp_path: Path):
    _, store = _seed_test_vault(tmp_path)
    llm = _ScriptedLLMProvider()
    tts = _FakeTTSProvider()
    stt = _FakeSTTProvider()
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            created = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            )
            assert created.status_code == 200
            session_id = created.json()["session_id"]

            r_get = client.get(f"/api/sessions/{session_id}")
            assert r_get.status_code == 200
            assert r_get.json()["session_id"] == session_id

            board_scene = {
                "type": "excalidraw",
                "version": 2,
                "source": "local-ai-tutor",
                "elements": [{"id": "va", "type": "rectangle"}],
                "appState": {},
                "files": {},
            }

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json(
                    {
                        "type": "END_SESSION",
                        "switch_to_language": "ar-EG",
                        "board_scene": board_scene,
                    }
                )
                handoff_msg = ws.receive_json()
                assert handoff_msg["type"] == "HANDOFF_WRITTEN"
                assert handoff_msg["switch_to_language"] == "ar-EG"
                handoff_filename = handoff_msg["handoff"]["handoff_filename"]
                assert handoff_filename.endswith(".md")

            r_list = client.get("/api/sessions")
            assert r_list.status_code == 200
            listed = r_list.json()
            assert any(item["handoff_filename"] == handoff_filename for item in listed)

            r_resume = client.post(
                "/api/sessions/resume",
                json={
                    "handoff_filename": handoff_filename,
                    "override_language": "ar-EG",
                },
            )
            assert r_resume.status_code == 200
            resumed = r_resume.json()
            assert resumed["language"] == "ar-EG"
            assert resumed["restored_board_scene"]["elements"][0]["id"] == "va"

            # Error mappings: missing session / handoff -> 404, unconfigured vault -> 400.
            assert client.get("/api/sessions/no-such-session").status_code == 404
            assert (
                client.post(
                    "/api/sessions/resume",
                    json={"handoff_filename": "missing.md"},
                ).status_code
                == 404
            )
            store.save(AppSettings(obsidian_vault_path=""))
            assert client.get("/api/sessions").status_code == 400
    finally:
        app.dependency_overrides.clear()


def test_end_session_compacts_uncompacted_dialogue_and_closed_branch_notes_below_75pct(
    tmp_path: Path,
):
    _, store = _seed_test_vault(tmp_path)
    reply_main = (
        '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Virtual address splits into VPN and offset.",'
        '"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]}]}'
    )
    reply_open_branch = (
        '{"topic":"Paging","beats":[{"beat_id":"b2","speech_text":"Opening a side board on page faults.",'
        '"actions":[{"type":"open_branch","title":"Page Faults"},'
        '{"type":"add_node","id":"pf","kind":"box","label":"Page Fault"}]}]}'
    )
    llm = _ScriptedLLMProvider(streams=[[reply_main], [reply_open_branch]])
    tts = _FakeTTSProvider()
    stt = _FakeSTTProvider()
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # One short user turn + one opened-and-closed branch, well below 75% auto-handoff threshold.
                ws.send_json({"type": "USER_TEXT", "text": "Explain VPN and offset briefly."})
                _receive_until(ws, "TURN_DONE")
                state1 = ws.receive_json()
                assert state1["snapshot"]["compressed_summary"] == ""

                ws.send_json({"type": "USER_TEXT", "text": "Can we branch to page faults?"})
                _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                assert ws.receive_json()["type"] == "BRANCH_CLOSED"
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "END_SESSION", "switch_to_language": "ar-EG"})
                handoff_msg = ws.receive_json()
                assert handoff_msg["type"] == "HANDOFF_WRITTEN"
                handoff = handoff_msg["handoff"]
                assert handoff["reason"] == "language_switch"
                assert handoff["compressed_summary"].strip() != ""
                assert "Page Faults" in handoff["compressed_summary"]
                handoff_filename = handoff["handoff_filename"]

            resumed = client.post(
                "/api/sessions/resume",
                json={"handoff_filename": handoff_filename, "override_language": "ar-EG"},
            )
            assert resumed.status_code == 200
            resumed_snap = resumed.json()
            assert resumed_snap["compressed_summary"] == handoff["compressed_summary"]
            assert "VPN" in resumed_snap["compressed_summary"]
    finally:
        app.dependency_overrides.clear()


class _ErrorLLMProvider(LLMProvider):
    def __init__(self, exc: Exception) -> None:
        self._exc = exc

    @property
    def provider_id(self) -> str:
        return "local_llama"

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        raise self._exc

    async def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        raise self._exc
        yield LLMStreamChunk(text="", is_final=True)  # pragma: no cover


def test_ws_unexpected_llm_exception_emits_error_and_turn_cancelled(tmp_path: Path):
    _, store = _seed_test_vault(tmp_path)
    llm = _ErrorLLMProvider(RuntimeError("llama socket reset mid-stream"))
    tts = _FakeTTSProvider()
    stt = _FakeSTTProvider()
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, stt)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_OBJECTIVE"})

                turn_started = ws.receive_json()
                assert turn_started["type"] == "TURN_STARTED"
                time.sleep(0.05)
                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                msgs = _receive_until(ws, "SESSION_STATE")

                error_msgs = [m for m in msgs if m["type"] == "ERROR"]
                cancelled_msgs = [m for m in msgs if m["type"] == "TURN_CANCELLED"]
                assert len(error_msgs) == 1
                assert error_msgs[0]["turn_id"] == turn_started["turn_id"]
                assert error_msgs[0]["code"] == "llm_error"
                assert "llama socket reset mid-stream" in error_msgs[0]["message"]
                assert error_msgs[0]["recoverable"] is True
                assert len(cancelled_msgs) == 1
                assert cancelled_msgs[0]["turn_id"] == turn_started["turn_id"]
    finally:
        app.dependency_overrides.clear()


def test_incremental_beat_extractor_enforces_max_beats_per_turn() -> None:
    import json

    def _build_stream(count: int) -> str:
        beats = [
            {
                "beat_id": f"b{i}",
                "speech_text": f"Beat {i} explanation.",
                "actions": [
                    {"type": "add_node", "id": f"n{i}", "kind": "box", "label": f"Node {i}"}
                ],
            }
            for i in range(1, count + 1)
        ]
        return json.dumps({"topic": "Paging", "beats": beats})

    raw_eight = _build_stream(8)
    extractor = IncrementalBeatExtractor(existing_ids=[], branch_depth=0)
    emitted = []
    for pos in range(0, len(raw_eight), 37):
        emitted.extend(extractor.feed(raw_eight[pos : pos + 37]))
    emitted.extend(extractor.finalize())

    assert [b.beat_id for b in emitted] == ["b1", "b2", "b3", "b4", "b5", "b6"]
    cap_warnings = [w for w in extractor.warnings if "beat cap" in w.lower()]
    assert len(cap_warnings) == 1

    # Exactly 6 beats should emit cleanly without a beat-cap warning.
    raw_six = _build_stream(6)
    extractor_six = IncrementalBeatExtractor(existing_ids=[], branch_depth=0)
    emitted_six = []
    for pos in range(0, len(raw_six), 37):
        emitted_six.extend(extractor_six.feed(raw_six[pos : pos + 37]))
    emitted_six.extend(extractor_six.finalize())
    assert [b.beat_id for b in emitted_six] == ["b1", "b2", "b3", "b4", "b5", "b6"]
    assert not [w for w in extractor_six.warnings if "beat cap" in w.lower()]
