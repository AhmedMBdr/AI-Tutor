from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator
import json
from pathlib import Path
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
    VisionProvider,
    VisionRequest,
    VisionResponse,
)
from app.providers.errors import ModelNotInstalledError, VisionUnavailableError
from app.session.orchestrator import SessionRegistry
from app.vault.exam_models import ExamOption, LectureExamAlignment, QuizItem
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)

_TINY_PNG_B64 = base64.b64encode(b"\x89PNG\r\n\x1a\nfake-png-bytes").decode("ascii")
_FAKE_WAV_B64 = base64.b64encode(b"RIFF\x00\x00\x00\x00WAVEfmt ").decode("ascii")


def _seed_quiz_vault(
    tmp_path: Path,
    *,
    with_alignment: bool = True,
    items: list[QuizItem] | None = None,
) -> tuple[VaultManager, SettingsStore]:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()

    obj1 = ObjectiveChunk(
        number=1,
        slug="paging-basics",
        title="Paging & Address Translation",
        source_pages=[1, 2],
        concepts_md="Virtual addresses split into VPN and offset; the page table maps VPN to physical frame.",
        code_and_equations=["physical_addr = (frame << 12) | offset"],
        diagram_refs=["diag-01"],
        visual_sequence=[
            "Draw virtual address split into VPN and offset.",
            "Trace page table lookup to physical frame.",
        ],
        quiz_prompt="Draw how a 16-bit virtual address translates with 4KB pages.",
        quiz_rubric=["Shows VPN and 12-bit offset", "Maps VPN through page table to frame"],
        token_count=90,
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

    if with_alignment:
        quiz_items = items or [
            QuizItem(
                item_id="obj-01-q1",
                format="mcq",
                source="exam_matched",
                exam_question_id="Q1",
                prompt="How many offset bits are required for a 4KB page?",
                options=[
                    ExamOption(label="A", text="10 bits"),
                    ExamOption(label="B", text="12 bits"),
                    ExamOption(label="C", text="14 bits"),
                    ExamOption(label="D", text="16 bits"),
                ],
                correct_answer="B",
                rubric=["4KB = 2^12 bytes"],
                explanation_hint="4KB equals 2^12 bytes, so 12 offset bits are needed.",
            ),
            QuizItem(
                item_id="obj-01-q2",
                format="whiteboard_draw",
                source="exam_style_generated",
                exam_question_id=None,
                prompt="Draw the virtual-to-physical translation path for a 4KB page.",
                options=[],
                correct_answer="",
                rubric=["VPN maps via page table", "Offset passes through unchanged"],
            ),
        ]
        alignment = LectureExamAlignment(
            exam_slug="midterm-2025",
            exam_title="OS Midterm 2025",
            alignment_mode="matched_questions",
            style_summary="4-option conceptual MCQs and diagram questions.",
            matched_question_ids=["Q1"],
            objective_quizzes={1: quiz_items},
            updated_at="2026-12-29T10:00:00Z",
        )
        ExamVaultStore(vault).write_lecture_exam_alignment("os-paging", alignment)

    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault_dir)))
    return vault, store


class _FakeLLM(LLMProvider):
    def __init__(
        self,
        *,
        complete_texts: list[str] | None = None,
        streams: list[list[str]] | None = None,
    ) -> None:
        self._complete_texts = list(complete_texts or [])
        self._streams = list(streams or [])
        self.complete_requests: list[LLMRequest] = []
        self.stream_requests: list[LLMRequest] = []

    @property
    def provider_id(self) -> str:
        return "local_llama"

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        self.complete_requests.append(request)
        text = self._complete_texts.pop(0) if self._complete_texts else "{}"
        return LLMResponse(text=text, completion_tokens=40, model="local")

    async def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        self.stream_requests.append(request)
        chunks = self._streams.pop(0) if self._streams else []
        for chunk in chunks:
            yield LLMStreamChunk(text=chunk, is_final=False)
            await asyncio.sleep(0)
        yield LLMStreamChunk(text="", is_final=True)


class _FakeTTS(TTSProvider):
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
        self.calls.append((text, language))
        if self._error is not None:
            raise self._error
        return TTSResult(
            audio_bytes=b"RIFF\x00\x00\x00\x00WAVEfmt ",
            media_type="audio/wav",
            voice="en_US-lessac-medium",
        )


class _FakeSTT(STTProvider):
    def __init__(self, transcripts: list[str]) -> None:
        self._transcripts = list(transcripts)

    @property
    def provider_id(self) -> str:
        return "faster_whisper_cpu"

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        text = self._transcripts.pop(0) if len(self._transcripts) > 1 else self._transcripts[0]
        return STTResult(text=text, language=language, duration_s=1.1)


class _FakeVision(VisionProvider):
    def __init__(
        self,
        *,
        response_text: str = "{}",
        error: Exception | None = None,
        available: bool = True,
    ) -> None:
        self._response_text = response_text
        self._error = error
        self._available = available
        self.requests: list[VisionRequest] = []

    @property
    def provider_id(self) -> str:
        return "local_llama_vision"

    def is_available(self) -> bool:
        return self._available

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        self.requests.append(request)
        if self._error is not None:
            raise self._error
        return VisionResponse(text=self._response_text, model="vision-local")


class _FakeProviders:
    def __init__(
        self,
        llm: LLMProvider,
        tts: TTSProvider,
        stt: STTProvider,
        vision: VisionProvider | None = None,
    ) -> None:
        self._llm = llm
        self._tts = tts
        self._stt = stt
        self._vision = vision

    def get_llm(self) -> LLMProvider:
        return self._llm

    def get_tts(self) -> TTSProvider:
        return self._tts

    def get_stt(self) -> STTProvider:
        return self._stt

    def get_vision(self) -> VisionProvider:
        if self._vision is None:
            raise VisionUnavailableError("Vision not configured")
        return self._vision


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


def _read_telemetry(vault: VaultManager, session_id: str) -> list[dict[str, Any]]:
    path = vault.root / "telemetry" / f"{session_id}.jsonl"
    if not path.is_file():
        return []
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def test_ws_start_quiz_saves_board_and_hides_correct_answers(tmp_path: Path) -> None:
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=True)
    llm = _FakeLLM()
    tts = _FakeTTS()
    stt = _FakeSTT(["hello"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    board_scene = {
        "type": "excalidraw",
        "version": 2,
        "source": "local-ai-tutor",
        "elements": [{"id": "va", "type": "rectangle"}],
        "appState": {},
        "files": {},
    }

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "START_QUIZ", "board_scene": board_scene})
                quiz_started = ws.receive_json()

                assert quiz_started["type"] == "QUIZ_STARTED"
                assert quiz_started["current_index"] == 0
                assert quiz_started["vision_available"] is True
                assert quiz_started["exam_alignment_mode"] == "matched_questions"
                assert quiz_started["exam_title"] == "OS Midterm 2025"

                board_filename = quiz_started["lesson_board_filename"]
                assert isinstance(board_filename, str) and board_filename.endswith(".excalidraw")
                saved_board = vault.root / "boards" / board_filename
                assert saved_board.is_file()
                assert json.loads(saved_board.read_text(encoding="utf-8"))["elements"][0]["id"] == "va"

                items = quiz_started["items"]
                assert len(items) == 2
                assert all("correct_answer" not in item for item in items)

                quiz_state = ws.receive_json()
                assert quiz_state["type"] == "SESSION_STATE"
                assert quiz_state["snapshot"]["mode"] == "quiz"
                assert quiz_state["snapshot"]["active_quiz_item_id"] == "obj-01-q1"
    finally:
        app.dependency_overrides.clear()


def test_ws_voice_finish_emits_quiz_finish_requested(tmp_path: Path) -> None:
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=True)
    hint_reply = (
        '{"topic":"Paging","beats":[{"beat_id":"h1","speech_text":"Think about what power of 2 equals 4096 bytes.",'
        '"actions":[{"type":"add_node","id":"hint1","kind":"note","label":"4KB = 4096 B"}]}]}'
    )
    llm = _FakeLLM(streams=[[hint_reply]])
    tts = _FakeTTS()
    stt = _FakeSTT(["I'm finished", "خلصت", "I'm not finished yet"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # 1. English "I'm finished" -> QUIZ_FINISH_REQUESTED (no LLM turn).
                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": _FAKE_WAV_B64})
                en_msgs = _receive_until(ws, "QUIZ_FINISH_REQUESTED")
                assert [m["type"] for m in en_msgs] == ["VOICE_TRANSCRIPT", "QUIZ_FINISH_REQUESTED"]
                assert isinstance(en_msgs[1].get("turn_seq"), int)
                assert en_msgs[1]["item_id"] == "obj-01-q1"
                assert en_msgs[1]["transcript"] == "I'm finished"
                assert len(llm.stream_requests) == 0

                # 2. Arabic "خلصت" -> QUIZ_FINISH_REQUESTED (no LLM turn).
                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": _FAKE_WAV_B64})
                ar_msgs = _receive_until(ws, "QUIZ_FINISH_REQUESTED")
                assert [m["type"] for m in ar_msgs] == ["VOICE_TRANSCRIPT", "QUIZ_FINISH_REQUESTED"]
                assert ar_msgs[1]["item_id"] == "obj-01-q1"
                assert ar_msgs[1]["transcript"] == "خلصت"
                assert len(llm.stream_requests) == 0

                # 3. Negated "I'm not finished yet" -> quiz_hint via TurnRunner + hints_used + telemetry.
                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": _FAKE_WAV_B64})
                hint_msgs = _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                msg_types = [m["type"] for m in hint_msgs]
                assert "VOICE_TRANSCRIPT" in msg_types
                assert "TURN_STARTED" in msg_types
                assert "BEAT_ACTIONS" in msg_types
                assert "QUIZ_FINISH_REQUESTED" not in msg_types

                turn_started = next(m for m in hint_msgs if m["type"] == "TURN_STARTED")
                assert turn_started["trigger"] == "quiz_hint"
                assert len(llm.stream_requests) == 1
                prompt_text = "\n".join(m.content for m in llm.stream_requests[0].messages)
                assert "How many offset bits are required for a 4KB page?" in prompt_text
                assert "never reveal" in prompt_text.lower()

                orch = session_registry.get_session(session_id)
                assert orch.quiz_manager.active is not None
                assert orch.quiz_manager.active.hints_by_item.get("obj-01-q1") == 1

            events = _read_telemetry(vault, session_id)
            hint_events = [ev for ev in events if ev.get("event") == "quiz_hint"]
            assert len(hint_events) == 1
            assert hint_events[0]["item_id"] == "obj-01-q1"
            assert hint_events[0]["hints_used"] == 1
    finally:
        app.dependency_overrides.clear()


def test_ws_submit_mcq_logs_dual_telemetry_and_emits_tts(tmp_path: Path) -> None:
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=True)
    explain_json = json.dumps(
        {
            "explanation": "4KB is 4096 bytes, which is 2^12, so option B (12 bits) is right rather than 10 bits.",
            "answering_style_notes": "Confused 1KB (10 bits) with 4KB (12 bits)",
        }
    )
    llm = _FakeLLM(complete_texts=[explain_json])
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json(
                    {
                        "type": "SUBMIT_QUIZ",
                        "item_id": "obj-01-q1",
                        "selected_option": "A",
                    }
                )
                result_msg = ws.receive_json()
                audio_msg = ws.receive_json()

                assert result_msg["type"] == "QUIZ_RESULT"
                assert result_msg["item_id"] == "obj-01-q1"
                assert result_msg["passed"] is False
                assert result_msg["graded_via"] == "answer_key"
                assert result_msg["correct_answer"] == "B"
                assert result_msg["can_retry"] is True
                assert result_msg["has_next_item"] is True
                assert result_msg["next_index"] == 1

                assert audio_msg["type"] == "QUIZ_FEEDBACK_AUDIO"
                assert audio_msg["item_id"] == "obj-01-q1"
                assert audio_msg["media_type"] == "audio/wav"
                assert audio_msg["voice"] == "en_US-lessac-medium"
                assert base64.b64decode(audio_msg["audio_b64"]).startswith(b"RIFF")

                # Verify RETRY_QUIZ_ITEM & NEXT_QUIZ_ITEM strip correct_answer.
                ws.send_json({"type": "RETRY_QUIZ_ITEM"})
                retry_ready = ws.receive_json()
                assert ws.receive_json()["type"] == "SESSION_STATE"
                assert retry_ready["type"] == "QUIZ_ITEM_READY"
                assert isinstance(retry_ready.get("turn_seq"), int)
                assert retry_ready["is_retry"] is True
                assert retry_ready["current_index"] == 0
                assert "correct_answer" not in retry_ready["item"]

                ws.send_json({"type": "NEXT_QUIZ_ITEM"})
                next_ready = ws.receive_json()
                next_state = ws.receive_json()
                assert next_ready["type"] == "QUIZ_ITEM_READY"
                assert next_ready["is_retry"] is False
                assert next_ready["current_index"] == 1
                assert next_ready["item"]["item_id"] == "obj-01-q2"
                assert "correct_answer" not in next_ready["item"]
                assert next_state["snapshot"]["active_quiz_item_id"] == "obj-01-q2"

            events = _read_telemetry(vault, session_id)
            attempts = [ev for ev in events if ev.get("event") == "quiz_attempt"]
            assert len(attempts) == 1
            ev = attempts[0]
            assert ev["teaching_style_failure"] is True
            assert ev["hints_used"] == 0
            assert ev["answering_style_notes"] == "Confused 1KB (10 bits) with 4KB (12 bits)"
            assert ev["graded_via"] == "answer_key"
            assert ev["format"] == "mcq"
            assert ev["source"] == "exam_matched"
            assert ev["exam_slug"] == "midterm-2025"
            assert ev["exam_question_id"] == "Q1"
    finally:
        app.dependency_overrides.clear()


def test_ws_submit_drawing_no_vision_verbal_walkthrough_flow(tmp_path: Path) -> None:
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=False)
    verbal_grade_json = json.dumps(
        {
            "passed": True,
            "feedback": "Great explanation! You correctly split VPN and 12-bit offset and mapped VPN via the page table.",
            "mistake_notes": [],
            "board_annotations": [{"target_label": "VPN", "note": "Maps to physical frame"}],
            "answering_style_notes": "Clear step-by-step verbal walkthrough",
        }
    )
    llm = _FakeLLM(complete_texts=[verbal_grade_json])
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(
        error=VisionUnavailableError("mmproj disabled on local server"),
        available=False,
    )
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    student_elements = [
        {"type": "rectangle", "text": "VPN", "customData": {"semanticId": "vpn_box", "label": "VPN"}},
        {"type": "rectangle", "text": "Offset 12b", "customData": {"semanticId": "off_box"}},
    ]

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                started = ws.receive_json()
                assert started["type"] == "QUIZ_STARTED"
                assert started["vision_available"] is False
                item_id = started["items"][0]["item_id"]
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json(
                    {
                        "type": "SUBMIT_QUIZ",
                        "item_id": item_id,
                        "canvas_png_b64": _TINY_PNG_B64,
                        "student_elements": student_elements,
                    }
                )
                fallback_msg = ws.receive_json()
                assert fallback_msg["type"] == "QUIZ_NEEDS_VERBAL_WALKTHROUGH"
                assert isinstance(fallback_msg.get("turn_seq"), int)
                assert fallback_msg["item_id"] == item_id
                assert "mmproj" in fallback_msg["reason"]
                assert fallback_msg["prompt"]

                # Next USER_TEXT is routed directly as verbal_walkthrough using pending_student_elements.
                ws.send_json(
                    {
                        "type": "USER_TEXT",
                        "text": "I split the 16-bit VA into a 4-bit VPN that indexes the page table and a 12-bit offset.",
                    }
                )
                result_msg = ws.receive_json()
                audio_msg = ws.receive_json()

                assert result_msg["type"] == "QUIZ_RESULT"
                assert result_msg["item_id"] == item_id
                assert result_msg["passed"] is True
                assert result_msg["graded_via"] == "verbal_fallback"
                assert len(result_msg["board_actions"]) == 1
                assert result_msg["board_actions"][0]["type"] == "annotate"
                assert result_msg["board_actions"][0]["target_id"] == "vpn_box"
                assert audio_msg["type"] == "QUIZ_FEEDBACK_AUDIO"
                assert len(llm.stream_requests) == 0

            events = _read_telemetry(vault, session_id)
            attempts = [ev for ev in events if ev.get("event") == "quiz_attempt"]
            assert len(attempts) == 1
            assert attempts[0]["graded_via"] == "verbal_fallback"
            assert attempts[0]["teaching_style_failure"] is False
            assert attempts[0]["answering_style_notes"] == "Clear step-by-step verbal walkthrough"
    finally:
        app.dependency_overrides.clear()


def test_ws_voice_verbal_walkthrough_and_tts_graceful_skip(tmp_path: Path) -> None:
    _, store = _seed_quiz_vault(tmp_path, with_alignment=False)
    verbal_grade_json = json.dumps(
        {
            "passed": True,
            "feedback": "Nice voice walkthrough.",
            "mistake_notes": [],
            "board_annotations": [],
            "answering_style_notes": "Voice explanation accurate",
        }
    )
    llm = _FakeLLM(complete_texts=[verbal_grade_json])
    tts = _FakeTTS(error=ModelNotInstalledError("Piper missing"))
    stt = _FakeSTT(["The VPN indexes the page table and the 12-bit offset stays unchanged."])
    vision = _FakeVision(error=VisionUnavailableError("no vision"), available=False)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                item_id = ws.receive_json()["items"][0]["item_id"]
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # Invalid base64 returns recoverable error without crashing.
                ws.send_json(
                    {"type": "SUBMIT_QUIZ", "item_id": item_id, "canvas_png_b64": "%%%bad%%%"}
                )
                err = ws.receive_json()
                assert err["type"] == "ERROR"
                assert err["recoverable"] is True

                ws.send_json(
                    {"type": "SUBMIT_QUIZ", "item_id": item_id, "canvas_png_b64": _TINY_PNG_B64}
                )
                assert ws.receive_json()["type"] == "QUIZ_NEEDS_VERBAL_WALKTHROUGH"

                ws.send_json({"type": "USER_VOICE_AUDIO", "audio_b64": _FAKE_WAV_B64})
                msgs = _receive_until(ws, "QUIZ_RESULT")
                assert [m["type"] for m in msgs] == ["VOICE_TRANSCRIPT", "QUIZ_RESULT"]
                assert msgs[1]["graded_via"] == "verbal_fallback"
                assert msgs[1]["passed"] is True

                # TTS failure skipped gracefully; socket remains usable for EXIT_QUIZ.
                ws.send_json({"type": "EXIT_QUIZ"})
                closed = ws.receive_json()
                assert closed["type"] == "QUIZ_CLOSED"
                assert closed["passed_count"] == 1
                assert ws.receive_json()["type"] == "SESSION_STATE"
    finally:
        app.dependency_overrides.clear()


def test_ws_exit_quiz_restores_objective_complete_mode(tmp_path: Path) -> None:
    _, store = _seed_quiz_vault(tmp_path, with_alignment=False)
    llm = _FakeLLM()
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    board_scene = {
        "type": "excalidraw",
        "version": 2,
        "source": "local-ai-tutor",
        "elements": [{"id": "n1", "type": "rectangle"}],
        "appState": {},
        "files": {},
    }

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]
            session_registry.get_session(session_id).mode = "objective_complete"

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ", "board_scene": board_scene})
                started = ws.receive_json()
                saved_filename = started["lesson_board_filename"]
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # NEXT_QUIZ_ITEM on the last item auto-exits into QUIZ_CLOSED + objective_complete.
                ws.send_json({"type": "NEXT_QUIZ_ITEM"})
                closed_msg = ws.receive_json()
                final_state = ws.receive_json()

                assert closed_msg["type"] == "QUIZ_CLOSED"
                assert closed_msg["passed_count"] == 0
                assert closed_msg["total_count"] == 1
                assert closed_msg["restore_board_filename"] == saved_filename

                assert final_state["type"] == "SESSION_STATE"
                assert final_state["snapshot"]["mode"] == "objective_complete"
                assert final_state["snapshot"]["active_quiz_item_id"] is None

                # Also verify explicit EXIT_QUIZ directly.
                ws.send_json({"type": "START_QUIZ", "board_scene": board_scene})
                started2 = ws.receive_json()
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "EXIT_QUIZ"})
                closed2 = ws.receive_json()
                state2 = ws.receive_json()
                assert closed2["type"] == "QUIZ_CLOSED"
                assert closed2["restore_board_filename"] == started2["lesson_board_filename"]
                assert state2["snapshot"]["mode"] == "objective_complete"
    finally:
        app.dependency_overrides.clear()


def test_ws_quiz_hint_after_objective_complete_preserves_quiz_mode_and_finish_phrase(
    tmp_path: Path,
) -> None:
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=False)
    hint_turn = json.dumps(
        {
            "beats": [
                {
                    "beat_id": "b-hint-1",
                    "speech_text": "Think about how many bits represent 4KB before drawing the split.",
                    "actions": [],
                }
            ]
        }
    )
    llm = _FakeLLM(streams=[[hint_turn]])
    tts = _FakeTTS()
    stt = _FakeSTT(["I'm finished"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            # Simulate post-objective-complete state (visual_step_index == total_steps)
            orch = session_registry.get_session(session_id)
            orch.visual_step_index = len(orch.current_objective.visual_sequence)
            orch.mode = "objective_complete"

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                started = ws.receive_json()
                item_id = started["items"][0]["item_id"]
                assert ws.receive_json()["snapshot"]["mode"] == "quiz"

                ws.send_json({"type": "USER_TEXT", "text": "Give me a hint please"})
                msgs = _receive_until(ws, "TURN_DONE")
                turn_done = msgs[-1]
                assert turn_done["objective_complete"] is False

                # Prompt must NOT tell LLM to draw initial nodes on empty canvas, and must ask for actions: []
                assert len(llm.stream_requests) == 1
                user_prompt = llm.stream_requests[0].messages[-1].content
                assert "Canvas is currently empty" not in user_prompt
                assert "actions: []" in user_prompt

                # Orchestrator must STILL be in quiz mode (not reverted to objective_complete)
                post_hint_state = ws.receive_json()
                assert post_hint_state["type"] == "SESSION_STATE"
                assert post_hint_state["snapshot"]["mode"] == "quiz"
                assert orch.mode == "quiz"
                assert orch.visual_step_index == len(orch.current_objective.visual_sequence)

                # Subsequent finish phrase must still be intercepted as QUIZ_FINISH_REQUESTED
                ws.send_json({"type": "USER_TEXT", "text": "I'm finished"})
                finish_msg = ws.receive_json()
                assert finish_msg["type"] == "QUIZ_FINISH_REQUESTED"
                assert finish_msg["item_id"] == item_id

            events = _read_telemetry(vault, session_id)
            assert [e for e in events if e.get("event") == "objective_completed"] == []
    finally:
        app.dependency_overrides.clear()


def test_ws_start_objective_mid_quiz_closes_quiz_and_resets_mode(tmp_path: Path) -> None:
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=True)
    # Add a second objective to test both same-index and different-index START_OBJECTIVE.
    detail = vault.read_lecture_detail("os-paging")
    obj2 = ObjectiveChunk(
        number=2,
        slug="tlb-caching",
        title="TLB Caching",
        source_pages=[3],
        concepts_md="The TLB caches VPN-to-frame translations.",
        visual_sequence=[
            "Draw TLB lookup before page table.",
            "Show TLB hit returning physical frame directly.",
        ],
        quiz_prompt="Draw TLB hit vs miss.",
        quiz_rubric=["Shows TLB hit path"],
        token_count=60,
    )
    index = detail.index.model_copy(
        update={
            "objectives": [
                *detail.index.objectives,
                ObjectiveSummary(
                    number=2,
                    slug=obj2.slug,
                    title=obj2.title,
                    filename=f"obj-02-{obj2.slug}.md",
                    token_count=obj2.token_count,
                    source_pages=obj2.source_pages,
                ),
            ]
        }
    )
    vault.write_lecture(index, [*detail.objectives, obj2], detail.diagrams)

    lesson_beat = json.dumps(
        {"beats": [{"beat_id": "b-1", "speech_text": "Back to the lesson.", "actions": []}]}
    )
    llm = _FakeLLM(streams=[[lesson_beat], [lesson_beat]])
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]
            orch = session_registry.get_session(session_id)

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # 1. Start quiz, then click SAME objective (0)
                ws.send_json({"type": "START_QUIZ"})
                started = ws.receive_json()
                item_id = started["items"][0]["item_id"]
                assert ws.receive_json()["snapshot"]["mode"] == "quiz"

                ws.send_json({"type": "START_OBJECTIVE", "objective_index": 0})
                _receive_until(ws, "TURN_DONE")
                state_after_obj0 = ws.receive_json()
                assert state_after_obj0["type"] == "SESSION_STATE"
                assert state_after_obj0["snapshot"]["mode"] == "main"
                assert orch.mode == "main"
                assert orch.quiz_manager.active is None

                # Stale quiz commands must be rejected and EXIT_QUIZ must not corrupt mode
                ws.send_json({"type": "SUBMIT_QUIZ", "item_id": item_id, "selected_option": "B"})
                err = ws.receive_json()
                assert err["type"] == "ERROR"
                assert err["code"] == "quiz_not_active"

                ws.send_json({"type": "EXIT_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_CLOSED"
                state_after_exit = ws.receive_json()
                assert state_after_exit["snapshot"]["mode"] == "main"

                # 2. Start quiz again, then switch to DIFFERENT objective (1)
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["snapshot"]["mode"] == "quiz"

                ws.send_json({"type": "START_OBJECTIVE", "objective_index": 1})
                _receive_until(ws, "TURN_DONE")
                state_after_obj1 = ws.receive_json()
                assert state_after_obj1["type"] == "SESSION_STATE"
                assert state_after_obj1["snapshot"]["mode"] == "main"
                assert orch.current_objective_index == 1
                assert orch.mode == "main"
                assert orch.quiz_manager.active is None
    finally:
        app.dependency_overrides.clear()


def test_exit_quiz_interrupts_slow_grading_without_blocking_ws_loop(tmp_path: Path) -> None:
    import time

    _, store = _seed_quiz_vault(tmp_path, with_alignment=True)

    class _SlowLLM(_FakeLLM):
        def __init__(self) -> None:
            super().__init__()
            self.started = asyncio.Event()
            self.received_cancel_events: list[asyncio.Event | None] = []

        async def complete(
            self, request: LLMRequest, cancel_event: asyncio.Event | None = None
        ) -> LLMResponse:
            self.received_cancel_events.append(cancel_event)
            self.started.set()
            await asyncio.sleep(5.0)
            return LLMResponse(
                text='{"explanation":"stale","answering_style_notes":"stale"}',
                completion_tokens=10,
                model="local",
            )

    llm = _SlowLLM()
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                started = ws.receive_json()
                assert started["type"] == "QUIZ_STARTED"
                assert isinstance(started.get("turn_seq"), int)
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # Trigger wrong MCQ so grading calls slow LLM explanation.
                ws.send_json(
                    {"type": "SUBMIT_QUIZ", "item_id": "obj-01-q1", "selected_option": "A"}
                )
                time.sleep(0.05)
                t0 = time.monotonic()
                ws.send_json({"type": "EXIT_QUIZ"})
                closed = ws.receive_json()
                elapsed = time.monotonic() - t0
                state = ws.receive_json()

                assert closed["type"] == "QUIZ_CLOSED"
                assert elapsed < 0.5, f"EXIT_QUIZ blocked WS loop for {elapsed:.2f}s"
                assert llm.started.is_set()
                assert llm.received_cancel_events and llm.received_cancel_events[0] is not None
                assert llm.received_cancel_events[0].is_set()
                assert isinstance(closed.get("turn_seq"), int)
                assert closed["turn_seq"] > started["turn_seq"]
                assert state["type"] == "SESSION_STATE"
                assert state["snapshot"]["mode"] == "main"

                # Verify no stale QUIZ_RESULT or QUIZ_FEEDBACK_AUDIO arrives afterwards.
                ws.send_json({"type": "EXIT_QUIZ"})
                follow_up = ws.receive_json()
                assert follow_up["type"] == "QUIZ_CLOSED"
                assert ws.receive_json()["type"] == "SESSION_STATE"
                assert tts.calls == []
    finally:
        app.dependency_overrides.clear()


def test_quiz_hint_strips_whiteboard_and_branch_actions_server_side(tmp_path: Path) -> None:
    _, store = _seed_quiz_vault(tmp_path, with_alignment=True)
    hint_with_actions = json.dumps(
        {
            "beats": [
                {
                    "beat_id": "h-strip-1",
                    "speech_text": "Remember that 4KB is 4096 bytes.",
                    "actions": [
                        {
                            "type": "open_branch",
                            "title": "Powers of Two",
                        },
                        {
                            "type": "add_node",
                            "id": "hint_leak",
                            "kind": "note",
                            "label": "Should be stripped",
                        },
                    ],
                }
            ]
        }
    )
    llm = _FakeLLM(streams=[[hint_with_actions]])
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]
            orch = session_registry.get_session(session_id)

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "USER_TEXT", "text": "Give me a hint"})
                msgs = _receive_until(ws, "TURN_DONE")
                state = ws.receive_json()

                beat_actions = [m for m in msgs if m["type"] == "BEAT_ACTIONS"]
                assert len(beat_actions) == 1
                assert beat_actions[0]["beat"]["actions"] == []
                assert all(m["type"] != "BRANCH_OPENED" for m in msgs)
                assert orch.mode == "quiz"
                assert orch.branch_stack == []
                assert state["snapshot"]["mode"] == "quiz"
    finally:
        app.dependency_overrides.clear()


def test_exit_quiz_restores_prior_mode_when_started_mid_objective_or_branch(
    tmp_path: Path,
) -> None:
    from app.models.session import BranchRecord

    single_mcq = [
        QuizItem(
            item_id="obj-01-q1",
            format="mcq",
            source="exam_matched",
            exam_question_id="Q1",
            prompt="How many offset bits are required for a 4KB page?",
            options=[
                ExamOption(label="A", text="10 bits"),
                ExamOption(label="B", text="12 bits"),
            ],
            correct_answer="B",
            rubric=["4KB = 2^12 bytes"],
        )
    ]
    _, store = _seed_quiz_vault(tmp_path, with_alignment=True, items=single_mcq)
    llm = _FakeLLM()
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]
            orch = session_registry.get_session(session_id)

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                assert orch.mode == "main"

                # 1. Started while mode=="main", exit without passing all -> restores "main".
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["snapshot"]["mode"] == "quiz"

                ws.send_json({"type": "EXIT_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_CLOSED"
                state1 = ws.receive_json()
                assert state1["snapshot"]["mode"] == "main"
                assert orch.mode == "main"

                # 2. Started while mode=="branch", exit without passing all -> restores "branch".
                orch.branch_stack.append(BranchRecord(branch_id="b1", title="Page size math"))
                orch.mode = "branch"
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["snapshot"]["mode"] == "quiz"

                ws.send_json({"type": "EXIT_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_CLOSED"
                state2 = ws.receive_json()
                assert state2["snapshot"]["mode"] == "branch"
                assert orch.mode == "branch"

                # 3. Started while mode=="main", pass ALL items -> EXIT_QUIZ sets "objective_complete".
                orch.branch_stack.clear()
                orch.mode = "main"
                ws.send_json({"type": "START_QUIZ"})
                started3 = ws.receive_json()
                assert ws.receive_json()["snapshot"]["mode"] == "quiz"

                ws.send_json(
                    {"type": "SUBMIT_QUIZ", "item_id": "obj-01-q1", "selected_option": "B"}
                )
                res = ws.receive_json()
                audio = ws.receive_json()
                assert res["type"] == "QUIZ_RESULT"
                assert res["passed"] is True
                assert isinstance(res.get("turn_seq"), int)
                assert res["turn_seq"] > started3["turn_seq"]
                assert audio["type"] == "QUIZ_FEEDBACK_AUDIO"
                assert audio.get("turn_seq") == res["turn_seq"]

                ws.send_json({"type": "EXIT_QUIZ"})
                closed3 = ws.receive_json()
                state3 = ws.receive_json()
                assert closed3["type"] == "QUIZ_CLOSED"
                assert closed3["turn_seq"] > res["turn_seq"]
                assert state3["snapshot"]["mode"] == "objective_complete"
                assert orch.mode == "objective_complete"
    finally:
        app.dependency_overrides.clear()


def test_submit_quiz_rejects_mismatched_current_item_id(tmp_path: Path) -> None:
    _, store = _seed_quiz_vault(tmp_path, with_alignment=True)
    llm = _FakeLLM()
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                started = ws.receive_json()
                assert started["current_index"] == 0
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # Submitting item 2 while current_index == 0 must be rejected.
                ws.send_json(
                    {
                        "type": "SUBMIT_QUIZ",
                        "item_id": "obj-01-q2",
                        "verbal_walkthrough": "Skipping ahead",
                    }
                )
                err = ws.receive_json()
                assert err["type"] == "ERROR"
                assert err["code"] == "invalid_quiz_item"
                assert err["recoverable"] is True
    finally:
        app.dependency_overrides.clear()


def test_ws_multi_exam_quiz_telemetry_attributes_item_source_exam_slug(
    tmp_path: Path,
) -> None:
    multi_items = [
        QuizItem(
            item_id="obj-01-q1",
            format="mcq",
            source="exam_matched",
            exam_question_id="Q7",
            source_exam_slug="exam-b",
            prompt="How many offset bits are required for a 4KB page?",
            options=[
                ExamOption(label="A", text="10 bits"),
                ExamOption(label="B", text="12 bits"),
            ],
            correct_answer="B",
            rubric=["4KB = 2^12 bytes"],
        )
    ]
    vault, store = _seed_quiz_vault(tmp_path, with_alignment=False)
    alignment = LectureExamAlignment(
        exam_slug="exam-a",
        exam_title="Exam A",
        exam_slugs=["exam-a", "exam-b"],
        exam_titles=["Exam A", "Exam B"],
        alignment_mode="matched_questions",
        matched_question_ids=["Q7"],
        objective_quizzes={1: multi_items},
        updated_at="2026-12-30T10:00:00Z",
    )
    ExamVaultStore(vault).write_lecture_exam_alignment("os-paging", alignment)

    hint_reply = (
        '{"topic":"Paging","beats":[{"beat_id":"h1","speech_text":"Recall 4KB = 4096 bytes.",'
        '"actions":[{"type":"add_node","id":"hint1","kind":"note","label":"4KB = 2^12"}]}]}'
    )
    llm = _FakeLLM(streams=[[hint_reply]])
    tts = _FakeTTS()
    stt = _FakeSTT(["unused"])
    vision = _FakeVision(available=True)
    session_registry = SessionRegistry(store)
    providers = _FakeProviders(llm, tts, stt, vision)

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: providers
    try:
        with TestClient(app) as client:
            session_id = client.post(
                "/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}
            ).json()["session_id"]

            with client.websocket_connect(f"/ws/session/{session_id}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                assert ws.receive_json()["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # 1. Ask a quiz hint question -> should log exam_slug == "exam-b".
                ws.send_json({"type": "USER_TEXT", "text": "Can you give me a hint?"})
                _receive_until(ws, "TURN_DONE")
                assert ws.receive_json()["type"] == "SESSION_STATE"

                # 2. Submit answer -> should log exam_slug == "exam-b".
                ws.send_json(
                    {"type": "SUBMIT_QUIZ", "item_id": "obj-01-q1", "selected_option": "B"}
                )
                res = ws.receive_json()
                assert res["type"] == "QUIZ_RESULT"
                assert res["passed"] is True
                assert ws.receive_json()["type"] == "QUIZ_FEEDBACK_AUDIO"

            events = _read_telemetry(vault, session_id)
            hint_events = [ev for ev in events if ev.get("event") == "quiz_hint"]
            attempt_events = [ev for ev in events if ev.get("event") == "quiz_attempt"]
            assert len(hint_events) == 1
            assert hint_events[0]["exam_slug"] == "exam-b"
            assert len(attempt_events) == 1
            assert attempt_events[0]["exam_slug"] == "exam-b"
    finally:
        app.dependency_overrides.clear()
