from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from pathlib import Path
import time
from typing import Any

from fastapi.testclient import TestClient

from app.api.ws_session import get_session_registry, get_ws_provider_registry
from app.config import SettingsStore
from app.main import app
from app.models.dsl import AddNodeAction, AddTableAction, Beat, ReplaceSimplifiedAction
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
from app.session.canvas_tracker import apply_actions_to_canvas_ids
from app.session.orchestrator import SessionRegistry
from app.session.tts_prefetch import TTSPrefetchPipeline, tts_concurrency_for
from app.vault.manager import VaultManager
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)


def _make_beat(beat_id: str, text: str) -> Beat:
    return Beat(
        beat_id=beat_id,
        speech_text=text,
        pause_ms=300,
        actions=[AddNodeAction(type="add_node", id=f"node-{beat_id}", kind="box", label=beat_id)],
    )


class _TimedTTSProvider(TTSProvider):
    def __init__(
        self,
        *,
        provider_id_name: str,
        delays_by_text: dict[str, float] | None = None,
        default_delay: float = 0.0,
        errors_by_text: dict[str, Exception] | None = None,
    ) -> None:
        self._provider_id = provider_id_name
        self._delays = delays_by_text or {}
        self._default_delay = default_delay
        self._errors = errors_by_text or {}
        self.active = 0
        self.peak_active = 0
        self.calls: list[str] = []

    @property
    def provider_id(self) -> str:
        return self._provider_id

    async def synthesize(
        self,
        text: str,
        language: str = "en",
        voice: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> TTSResult:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError("cancelled before start")
        self.active += 1
        self.peak_active = max(self.peak_active, self.active)
        self.calls.append(text)
        try:
            delay = self._delays.get(text, self._default_delay)
            if delay > 0:
                if cancel_event is not None:
                    sleep_task = asyncio.create_task(asyncio.sleep(delay))
                    cancel_task = asyncio.create_task(cancel_event.wait())
                    done, pending = await asyncio.wait(
                        {sleep_task, cancel_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for task in pending:
                        task.cancel()
                    if cancel_task in done:
                        raise ProviderCancelledError("cancelled during sleep")
                else:
                    await asyncio.sleep(delay)
            if text in self._errors:
                raise self._errors[text]
            return TTSResult(
                audio_bytes=f"AUDIO:{text}".encode("utf-8"),
                media_type="audio/mpeg" if self._provider_id == "edge_tts" else "audio/wav",
                voice=f"{self._provider_id}-voice",
            )
        finally:
            self.active -= 1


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


class _ScriptedLLM(LLMProvider):
    def __init__(self, turns: list[str]) -> None:
        self._turns = list(turns)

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
        text = self._turns.pop(0)
        yield LLMStreamChunk(text=text, is_final=False)
        await asyncio.sleep(0)
        yield LLMStreamChunk(text="", is_final=True)


class _DummySTT(STTProvider):
    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        return STTResult(text="ok", language=language, duration_s=0.5)


def _seed_vault(tmp_path: Path) -> SettingsStore:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()
    obj1 = ObjectiveChunk(
        number=1,
        slug="paging-basics",
        title="Paging Basics",
        source_pages=[1],
        concepts_md="Virtual addresses map to frames.",
        visual_sequence=["Draw VA", "Draw Page Table"],
        quiz_prompt="What is VPN?",
        quiz_rubric=["Virtual Page Number"],
        token_count=40,
    )
    index = LectureIndex(
        slug="os-paging",
        title="OS Paging",
        source_filename="os-paging.pdf",
        source_hash="abc123",
        created_at="2026-12-30T10:00:00Z",
        updated_at="2026-12-30T10:00:00Z",
        diagram_count=0,
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                title=obj1.title,
                filename=f"obj-01-{obj1.slug}.md",
                token_count=obj1.token_count,
                source_pages=[1],
            )
        ],
    )
    vault.write_lecture(index, [obj1], [])
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault_dir)))
    return store


def _receive_until(ws: Any, target_type: str, *, limit: int = 40) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = []
    for _ in range(limit):
        msg = ws.receive_json()
        messages.append(msg)
        if msg.get("type") == target_type:
            return messages
    raise AssertionError(f"Did not receive {target_type!r}; got {[m.get('type') for m in messages]}")


async def test_prefetch_synthesizes_beats_concurrently_and_emits_in_order() -> None:
    tts = _TimedTTSProvider(
        provider_id_name="edge_tts",
        delays_by_text={"Beat one": 0.14, "Beat two": 0.10},
    )
    assert tts_concurrency_for(tts) == 3

    cancel_event = asyncio.Event()
    pipeline = TTSPrefetchPipeline(
        tts=tts,
        language="en",
        cancel_event=cancel_event,
        max_concurrency=tts_concurrency_for(tts),
    )
    beat1 = _make_beat("b1", "Beat one")
    beat2 = _make_beat("b2", "Beat two")

    t0 = time.perf_counter()
    pipeline.enqueue(0, beat1)
    pipeline.enqueue(1, beat2)
    pipeline.finish()

    results = [item async for item in pipeline.iter_ordered_results()]
    elapsed = time.perf_counter() - t0

    assert tts.peak_active == 2
    assert [(idx, beat.beat_id) for idx, beat, _, _, _ in results] == [(0, "b1"), (1, "b2")]
    assert results[0][2] is not None and results[0][2].audio_bytes == b"AUDIO:Beat one"
    assert results[1][2] is not None and results[1][2].audio_bytes == b"AUDIO:Beat two"
    assert results[0][3] is None and results[1][3] is None
    assert elapsed < 0.22, f"Expected concurrent prefetch <0.22s (serial >=0.24s), got {elapsed:.3f}s"


async def test_prefetch_bounds_local_cpu_tts_concurrency_to_1() -> None:
    piper = _TimedTTSProvider(provider_id_name="piper_local", default_delay=0.02)
    kokoro = _TimedTTSProvider(provider_id_name="kokoro_local", default_delay=0.02)

    assert tts_concurrency_for(piper) == 1
    assert tts_concurrency_for(kokoro) == 1

    cancel_event = asyncio.Event()
    pipeline = TTSPrefetchPipeline(
        tts=piper,
        language="en",
        cancel_event=cancel_event,
        max_concurrency=tts_concurrency_for(piper),
    )
    pipeline.enqueue(0, _make_beat("b1", "First local beat"))
    pipeline.enqueue(1, _make_beat("b2", "Second local beat"))
    pipeline.finish()

    results = [item async for item in pipeline.iter_ordered_results()]
    assert piper.peak_active == 1
    assert [idx for idx, _, _, _, _ in results] == [0, 1]


async def test_prefetch_cancels_inflight_tasks_within_200ms() -> None:
    tts = _TimedTTSProvider(provider_id_name="edge_tts", default_delay=2.0)
    cancel_event = asyncio.Event()
    pipeline = TTSPrefetchPipeline(
        tts=tts,
        language="en",
        cancel_event=cancel_event,
        max_concurrency=3,
    )
    pipeline.enqueue(0, _make_beat("b1", "Slow one"))
    pipeline.enqueue(1, _make_beat("b2", "Slow two"))
    pipeline.enqueue(2, _make_beat("b3", "Slow three"))

    # Allow tasks to enter synthesize()
    await asyncio.sleep(0.02)
    assert tts.peak_active >= 2

    leaked: list[Any] = []

    async def _consume() -> None:
        async for item in pipeline.iter_ordered_results():
            leaked.append(item)

    consumer = asyncio.create_task(_consume())
    await asyncio.sleep(0.01)

    t0 = time.perf_counter()
    cancel_event.set()
    await pipeline.cancel_and_drain()
    await consumer
    elapsed = time.perf_counter() - t0

    assert elapsed < 0.2, f"Expected cancel_and_drain <0.2s, got {elapsed:.3f}s"
    assert leaked == []


def test_transient_tts_failure_on_beat1_still_synthesizes_beat2(tmp_path: Path) -> None:
    store = _seed_vault(tmp_path)
    two_beats = (
        '{"topic":"Paging","beats":['
        '{"beat_id":"b1","speech_text":"Transient fail beat.","pause_ms":300,'
        '"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]},'
        '{"beat_id":"b2","speech_text":"Healthy second beat.","pause_ms":300,'
        '"actions":[{"type":"add_node","id":"pt","kind":"box","label":"PT"}]}'
        "]}"
    )

    # 1. Transient ProviderUnavailableError on Beat 1 does not kill Beat 2 audio.
    llm = _ScriptedLLM([two_beats])
    tts = _TimedTTSProvider(
        provider_id_name="edge_tts",
        errors_by_text={"Transient fail beat.": ProviderUnavailableError("timeout")},
    )
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, _DummySTT())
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

                beat_actions = [m["beat_id"] for m in msgs if m["type"] == "BEAT_ACTIONS"]
                beat_dones = [m["beat_id"] for m in msgs if m["type"] == "BEAT_DONE"]
                audio_chunks = [m["beat_id"] for m in msgs if m["type"] == "TTS_AUDIO_CHUNK"]

                assert beat_actions == ["b1", "b2"]
                assert beat_dones == ["b1", "b2"]
                assert audio_chunks == ["b2"]
    finally:
        app.dependency_overrides.clear()

    # 2. ModelNotInstalledError still suppresses duplicate ERROR frames to 1.
    llm2 = _ScriptedLLM([two_beats])
    missing_err = ModelNotInstalledError("Piper voice missing")
    tts2 = _TimedTTSProvider(
        provider_id_name="edge_tts",
        errors_by_text={
            "Transient fail beat.": missing_err,
            "Healthy second beat.": missing_err,
        },
    )
    session_registry2 = SessionRegistry(store)
    provider_registry2 = _FakeProviderRegistry(llm2, tts2, _DummySTT())
    app.dependency_overrides[get_session_registry] = lambda: session_registry2
    app.dependency_overrides[get_ws_provider_registry] = lambda: provider_registry2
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

                errors = [m for m in msgs if m["type"] == "ERROR"]
                assert len(errors) == 1
                assert errors[0]["code"] == "tts_unavailable"
                assert [m["beat_id"] for m in msgs if m["type"] == "BEAT_DONE"] == ["b1", "b2"]
    finally:
        app.dependency_overrides.clear()


def test_turn_seq_is_strictly_monotonic_across_turns(tmp_path: Path) -> None:
    store = _seed_vault(tmp_path)
    turn1_json = (
        '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Turn one beat.",'
        '"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]}]}'
    )
    turn2_json = (
        '{"topic":"Paging","beats":[{"beat_id":"b2","speech_text":"Turn two beat.",'
        '"actions":[{"type":"add_node","id":"pt","kind":"box","label":"PT"}]}]}'
    )
    llm = _ScriptedLLM([turn1_json, turn2_json])
    tts = _TimedTTSProvider(provider_id_name="edge_tts")
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, _DummySTT())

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
                turn1_msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "NEXT_BEAT"})
                turn2_msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                expected_types = [
                    "TURN_STARTED",
                    "BEAT_ACTIONS",
                    "TTS_AUDIO_CHUNK",
                    "BEAT_DONE",
                    "TURN_DONE",
                ]
                assert [m["type"] for m in turn1_msgs] == expected_types
                assert [m["type"] for m in turn2_msgs] == expected_types
                assert all(m["turn_seq"] == 1 for m in turn1_msgs)
                assert all(m["turn_seq"] == 2 for m in turn2_msgs)
                assert turn1_msgs[-1]["timings"]["turn_seq"] == 1
                assert turn2_msgs[-1]["timings"]["turn_seq"] == 2

                ws.send_json({"type": "USER_TEXT", "text": ""})
                err_msg = ws.receive_json()
                assert err_msg["type"] == "ERROR"
                assert err_msg["turn_seq"] == 3
    finally:
        app.dependency_overrides.clear()


def test_pre_turn_error_and_return_from_branch_advance_turn_seq(tmp_path: Path) -> None:
    import base64

    class _EmptySTT(STTProvider):
        @property
        def provider_id(self) -> str:
            return "faster_whisper_cpu"

        async def transcribe(
            self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
        ) -> STTResult:
            return STTResult(text="", language=language, duration_s=0.2)

    store = _seed_vault(tmp_path)
    turn1_json = (
        '{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Opening branch.",'
        '"actions":[{"type":"open_branch","title":"Offsets"},'
        '{"type":"add_node","id":"off","kind":"box","label":"Offset"}]}]}'
    )
    llm = _ScriptedLLM([turn1_json])
    tts = _TimedTTSProvider(provider_id_name="edge_tts")
    session_registry = SessionRegistry(store)
    provider_registry = _FakeProviderRegistry(llm, tts, _EmptySTT())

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
                turn1_msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"
                assert all(m["turn_seq"] == 1 for m in turn1_msgs)

                # Voice barge-in hits empty_transcript after Turn #1 -> must advance turn_seq to 2.
                ws.send_json({"type": "CANCEL_TURN"})
                ws.send_json(
                    {
                        "type": "USER_VOICE_AUDIO",
                        "audio_b64": base64.b64encode(b"RIFFdata").decode("ascii"),
                        "filename": "speech.wav",
                    }
                )
                err_msg = ws.receive_json()
                assert err_msg["type"] == "ERROR"
                assert err_msg["code"] == "empty_transcript"
                assert err_msg["turn_seq"] == 2

                # RETURN_FROM_BRANCH must also advance turn_seq past 2 -> 3.
                ws.send_json({"type": "RETURN_FROM_BRANCH"})
                branch_closed = ws.receive_json()
                assert branch_closed["type"] == "BRANCH_CLOSED"
                assert branch_closed["turn_seq"] == 3
                assert ws.receive_json()["type"] == "SESSION_STATE"
    finally:
        app.dependency_overrides.clear()


def test_canvas_tracker_and_orchestrator_helpers(tmp_path: Path) -> None:
    active_ids: list[str] = []
    apply_actions_to_canvas_ids(
        active_ids,
        [
            AddNodeAction(type="add_node", id="va", kind="box", label="VA"),
            AddTableAction(type="add_table", id="pt", headers=["VPN"], rows=[["0"]]),
            AddNodeAction(type="add_node", id="va", kind="box", label="VA dup"),
        ],
    )
    assert active_ids == ["va", "pt"]

    apply_actions_to_canvas_ids(
        active_ids,
        [
            ReplaceSimplifiedAction(
                type="replace_simplified",
                actions=[AddNodeAction(type="add_node", id="simple", kind="box", label="Simple")],
            )
        ],
    )
    assert active_ids == ["simple"]

    store = _seed_vault(tmp_path)
    registry = SessionRegistry(store)
    orch = registry.create_session("os-paging")
    assert orch.next_turn_seq() == 1
    assert orch.next_turn_seq() == 2

    new_diags = [
        DiagramDescription(
            diagram_id="diag-01",
            filename="page1.png",
            page_number=1,
            caption="Paging",
            status="grounded",
            summary="Shows VPN to PFN translation",
        )
    ]
    orch.reload_diagrams(new_diags)
    assert [d.diagram_id for d in orch.lecture.diagrams] == ["diag-01"]
