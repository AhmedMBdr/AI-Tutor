from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator
import json
from pathlib import Path
import time
from typing import Any

from fastapi.testclient import TestClient
import httpx

from app.api.exams import get_exam_job_manager
from app.api.prep import get_prep_job_manager
from app.api.system import (
    get_health_http_client,
    get_provider_registry,
    get_settings_store,
)
from app.api.ws_session import get_session_registry, get_ws_provider_registry
from app.config import SettingsStore
from app.main import app
from app.models.session import SessionHandoffMeta
from app.models.settings import AppSettings, ProviderSettings
from app.prep.exam_jobs import ExamJobManager
from app.prep.jobs import PrepJobManager
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.token_budget import estimate_tokens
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
from app.providers.registry import ProviderRegistry
from app.reflection.reflector import MAX_LEARNING_PROFILE_TOKENS
from app.session.context_budget import MAX_ACTIVE_PROMPT_TOKENS
from app.session.orchestrator import SessionRegistry
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import LectureIndex, ObjectiveChunk, ObjectiveSummary
from app.vault.parser_utils import parse_frontmatter_tolerant

_PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)
_FAKE_WAV = b"RIFF\x00\x00\x00\x00WAVEfmt "
_PROFILE_SENTINEL = "Always draw a 4-byte address split first before naming formulas."

_MOCK_EXAM_1_MD = """# Operating Systems Mock Exam

Note: Chapter 1 is not covered on this exam and appears only as background reference.

## Chapter 2 - Paging & Address Translation
[page 1]
1. Refer to the diagram below: ![Diagram 1](assets/fig-001.png)
How many offset bits are required for a 4KB page?
A. 10 bits
B. 12 bits
C. 14 bits
D. 16 bits

## Answer Key
1. B
"""

_MOCK_EXAM_2_MD = """# Chapter 2 Quiz Bank

## Chapter 2 - Paging & TLB
1. What does a TLB hit avoid during virtual address translation?
A. Accessing the page table in RAM
B. Computing the page offset
C. Reading the physical word
D. Using a virtual address

## Answer Key
1. A
"""


def _oversized_profile_md(sentinel: str) -> str:
    lines = [
        "## Explanation Style",
        f"- {sentinel}",
        "## Pacing & Visuals",
        "- Slow down when pointer or confusion interruptions appear.",
        "## Quiz & Exam Habits",
    ]
    for i in range(45):
        lines.append(
            f"- Rule {i + 1}: Contrast page size with frame count and verify bit-shift width."
        )
    text = "\n".join(lines)
    assert estimate_tokens(text) > 650
    return text


class _ClosedLoopLLM(LLMProvider):
    """Deterministic offline LLM handling exams, alignment, WS turns, quiz, and reflection."""

    def __init__(self) -> None:
        self.complete_calls: list[LLMRequest] = []
        self.stream_calls: list[LLMRequest] = []
        self.align_calls = 0

    @property
    def provider_id(self) -> str:
        return "local_llama"

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        self.complete_calls.append(request)
        schema = (request.response_format or {}).get("json_schema", {}).get("name", "")
        sys_text = request.messages[0].content if request.messages else ""

        if schema == "exam_alignment":
            self.align_calls += 1
            return LLMResponse(
                text=json.dumps(
                    {
                        "matched_questions": [
                            {
                                "question_id": "os-mock-exam::q-001",
                                "target_objective_number": 1,
                                "target_topic": "Paging & Address Translation",
                                "teaching_emphasis": "Emphasize 4KB = 2^12 offset bits.",
                                "distractor_trap": "Confusing 1KB (10 bits) with 4KB (12 bits).",
                            },
                            {
                                "question_id": "ch2-quiz-bank::q-001",
                                "target_objective_number": 1,
                                "target_topic": "Paging & Address Translation",
                                "teaching_emphasis": "Highlight skipping RAM page-table walk on TLB hit.",
                                "distractor_trap": "Thinking TLB skips offset calculation.",
                            },
                        ],
                        "lecture_focus_notes": ["Drill 4KB page offset bits and TLB hits."],
                    }
                ),
                completion_tokens=120,
                model="fake-local",
            )

        if schema == "quiz_style_items":
            return LLMResponse(
                text=json.dumps(
                    {
                        "items": [
                            {
                                "format": "mcq",
                                "prompt": "Which privilege mode protects hardware resources from user programs?",
                                "options": [
                                    {"label": "A", "text": "Kernel mode"},
                                    {"label": "B", "text": "User mode"},
                                    {"label": "C", "text": "Cache mode"},
                                    {"label": "D", "text": "Batch mode"},
                                ],
                                "correct_answer": "A",
                                "rubric": ["Identifies kernel mode"],
                                "explanation_hint": "Kernel mode restricts privileged CPU instructions.",
                            }
                        ]
                    }
                ),
                completion_tokens=96,
                model="fake-local",
            )

        if schema == "exam_style_profile" or "style_summary" in sys_text.lower():
            return LLMResponse(
                text=json.dumps(
                    {
                        "difficulty": "conceptual",
                        "phrasing_style": "Short numerical paging stems.",
                        "distractor_style": "Off-by-one bit-width distractors.",
                        "style_summary": "4-option conceptual MCQs covering paging and TLB.",
                    }
                ),
                completion_tokens=64,
                model="fake-local",
            )

        if "feedback_questions" in sys_text or schema == "session_reflection":
            return LLMResponse(
                text=json.dumps(
                    {
                        "study_summary_md": "- Practiced 4KB paging offset bits.\n- Revisit TLB hit path.",
                        "critique_md": "Confusion interruption and failed exam_matched MCQ show distractor trap on bit widths.",
                        "should_update_profile": True,
                        "updated_profile_md": _oversized_profile_md("Start with concrete byte-level traces."),
                        "profile_changes": ["Added concrete trace rule", "Added distractor check"],
                        "feedback_questions": [
                            {
                                "question_id": "q1",
                                "prompt": "Should we draw a byte split before naming formulas?",
                                "choices": ["Yes, always", "Only for hard topics"],
                                "reason": "Early confusion interruption before diagram.",
                            },
                            {
                                "question_id": "q2",
                                "prompt": "Add an exam distractor check after each objective?",
                                "choices": ["Yes", "Skip"],
                                "reason": "Failed exam_matched MCQ on offset bits.",
                            },
                            {
                                "question_id": "q3",
                                "prompt": "Extra question that must be dropped",
                                "choices": ["A", "B"],
                                "reason": "Exceeds cap of 2.",
                            },
                        ],
                    }
                ),
                completion_tokens=200,
                model="fake-local",
            )

        if "profile_changes" in sys_text or schema == "reflection_feedback":
            return LLMResponse(
                text=json.dumps(
                    {
                        "updated_profile_md": _oversized_profile_md(_PROFILE_SENTINEL),
                        "profile_changes": ["Pinned 4-byte split rule before formulas"],
                    }
                ),
                completion_tokens=160,
                model="fake-local",
            )

        return LLMResponse(
            text=json.dumps(
                {
                    "explanation": "4KB is 2^12 bytes, so the offset needs 12 bits (option B), not 10 bits.",
                    "answering_style_notes": "Confused 1KB (10 bits) with 4KB (12 bits).",
                }
            ),
            completion_tokens=60,
            model="fake-local",
        )

    async def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        self.stream_calls.append(request)
        call_idx = len(self.stream_calls)
        if call_idx == 1:
            payload = {
                "topic": "Paging",
                "beats": [
                    {
                        "beat_id": "b1",
                        "speech_text": "Virtual addresses split into VPN and 12-bit offset.",
                        "actions": [
                            {"type": "add_node", "id": "va", "kind": "box", "label": "VA Split"}
                        ],
                    }
                ],
            }
        elif call_idx == 2:
            payload = {
                "topic": "Paging",
                "beats": [
                    {
                        "beat_id": "b2",
                        "speech_text": "Let us branch briefly to check binary offsets.",
                        "actions": [
                            {"type": "open_branch", "title": "Binary Offsets"},
                            {"type": "add_node", "id": "bits", "kind": "box", "label": "12-bit Offset"},
                        ],
                    }
                ],
            }
        else:
            payload = {
                "topic": "Paging",
                "beats": [
                    {
                        "beat_id": f"b{call_idx}",
                        "speech_text": "Starting with a concrete 4-byte address split.",
                        "actions": [
                            {"type": "add_node", "id": "split4", "kind": "box", "label": "4-byte Split"}
                        ],
                    }
                ],
            }
        yield LLMStreamChunk(text=json.dumps(payload), done=True)


class _FakeTTS(TTSProvider):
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
        return TTSResult(audio_bytes=_FAKE_WAV, media_type="audio/wav", voice=voice or "fake-en")


class _FakeSTT(STTProvider):
    @property
    def provider_id(self) -> str:
        return "whisper_local"

    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult:
        return STTResult(
            text="Wait, I am confused — can we open a branch on binary offsets?",
            language=language,
            duration_s=1.2,
        )


class _FakeVision(VisionProvider):
    @property
    def provider_id(self) -> str:
        return "local_llama_vision"

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        return VisionResponse(text="Paging diagram showing VPN and offset.", model="fake-vision")


class _WsFakeProviders:
    def __init__(self, llm: LLMProvider, tts: TTSProvider, stt: STTProvider, vision: VisionProvider) -> None:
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
        return self._vision


def _seed_lecture(vm: VaultManager, *, filename: str, title: str, obj_title: str, concepts: str) -> str:
    slug = vm.allocate_lecture_slug(Path(filename).stem)
    obj = ObjectiveChunk(
        number=1,
        slug="core-concept",
        title=obj_title,
        source_pages=[1, 2],
        concepts_md=concepts,
        worked_example="VA 0x1024 with 4KB pages gives VPN 1 and offset 0x024.",
        code_and_equations=["PA = (frame << 12) | offset"],
        diagram_refs=[],
        visual_sequence=["Draw VA split.", "Trace page table lookup."],
        quiz_prompt="How many offset bits for a 4KB page?",
        quiz_rubric=["12 bits"],
        token_count=estimate_tokens(concepts),
    )
    index = LectureIndex(
        slug=slug,
        title=title,
        source_filename=filename,
        source_hash=f"sha256:{slug}",
        created_at="2026-12-30T00:00:00Z",
        updated_at="2026-12-30T00:00:00Z",
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj.slug,
                filename=f"obj-01-{obj.slug}.md",
                title=obj.title,
                token_count=obj.token_count,
                source_pages=[1, 2],
            )
        ],
    )
    vm.write_lecture(index, [obj])
    return slug


def _poll_until_done(client: TestClient, url: str) -> dict[str, Any]:
    for _ in range(150):
        resp = client.get(url)
        assert resp.status_code == 200
        data = resp.json()
        if data["stage"] in ("ready", "failed"):
            return data
        time.sleep(0.01)
    raise AssertionError(f"Job at {url} did not finish in time")


def _receive_until(ws, target_type: str, limit: int = 40) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = []
    for _ in range(limit):
        msg = ws.receive_json()
        messages.append(msg)
        if msg.get("type") == target_type:
            return messages
    raise AssertionError(f"Did not receive {target_type}; saw {[m.get('type') for m in messages]}")


def test_phase7_closed_loop_exam_session_reflection_profile_reload_and_tts_hotswap(
    tmp_path: Path,
    monkeypatch,
) -> None:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vm = VaultManager(vault_dir)
    vm.ensure_structure()

    settings = AppSettings(
        obsidian_vault_path=str(vault_dir),
        default_language="en",
        stt_cache_root=str(tmp_path),
        piper_voices_dir=str(tmp_path / "piper"),
        kokoro_models_dir=str(tmp_path / "kokoro"),
        providers=ProviderSettings(tts_provider="piper_local"),
    )
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(settings)

    fake_llm = _ClosedLoopLLM()
    real_registry = ProviderRegistry(settings)
    monkeypatch.setattr(real_registry, "get_llm", lambda: fake_llm)

    async def _fake_exam_extractor(
        source_path: Path, assets_dir: Path, *, ocr_mode: str = "standard", cache_dir: Path | None = None
    ) -> ExtractionResult:
        if "os-mock-exam" in source_path.name or source_path.read_text(encoding="utf-8").startswith("# Operating Systems Mock Exam"):
            assets_dir.mkdir(parents=True, exist_ok=True)
            (assets_dir / "fig-001.png").write_bytes(_PNG_1X1)
            return ExtractionResult(
                markdown=_MOCK_EXAM_1_MD,
                diagrams=[
                    ExtractedDiagram(
                        diagram_id="fig-001",
                        filename="fig-001.png",
                        page_number=1,
                        caption="Page table address split",
                    )
                ],
                page_count=1,
            )
        return ExtractionResult(markdown=_MOCK_EXAM_2_MD, diagrams=[], page_count=1)

    exam_mgr = ExamJobManager(store, real_registry, extractor=_fake_exam_extractor)
    prep_mgr = PrepJobManager(store, real_registry, extractor=_fake_exam_extractor)
    session_registry = SessionRegistry(store)
    ws_providers = _WsFakeProviders(fake_llm, _FakeTTS(), _FakeSTT(), _FakeVision())
    mock_http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"data": [{"id": "qwen"}]}))
    )

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: real_registry
    app.dependency_overrides[get_health_http_client] = lambda: mock_http
    app.dependency_overrides[get_exam_job_manager] = lambda: exam_mgr
    app.dependency_overrides[get_prep_job_manager] = lambda: prep_mgr
    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: ws_providers
    try:
        with TestClient(app) as client:
            orig_store = app.state.settings_store
            orig_reg = app.state.provider_registry
            orig_http = app.state.health_http_client
            app.state.settings_store = store
            app.state.provider_registry = real_registry
            app.state.health_http_client = mock_http
            try:
                # 1. Upload 2 mock exams (one with fig-001.png + Ch 1 excluded note; one Ch 2 quiz).
                up1 = client.post(
                    "/api/exams/upload",
                    files={"file": ("os-mock-exam.md", _MOCK_EXAM_1_MD.encode("utf-8"), "text/markdown")},
                    data={"ocr_mode": "standard"},
                )
                assert up1.status_code == 202
                st1 = _poll_until_done(client, f"/api/exams/jobs/{up1.json()['job_id']}")
                assert st1["stage"] == "ready", st1
                exam1_slug = st1["exam_slug"]

                up2 = client.post(
                    "/api/exams/upload",
                    files={"file": ("ch2-quiz-bank.md", _MOCK_EXAM_2_MD.encode("utf-8"), "text/markdown")},
                    data={"ocr_mode": "standard"},
                )
                assert up2.status_code == 202
                st2 = _poll_until_done(client, f"/api/exams/jobs/{up2.json()['job_id']}")
                assert st2["stage"] == "ready", st2
                exam2_slug = st2["exam_slug"]

                fig_resp = client.get(f"/api/exams/{exam1_slug}/assets/fig-001.png")
                assert fig_resp.status_code == 200
                assert fig_resp.content == _PNG_1X1

                exam1_detail = client.get(f"/api/exams/{exam1_slug}").json()
                assert 1 in exam1_detail["style_profile"]["excluded_chapters"]
                assert exam1_detail["questions"][0]["figure_refs"] == ["fig-001.png"]

                # 2. Seed Ch 2 & Ch 1 lectures; multi-exam align Ch 2; verify Ch 1 -> style_only (0 LLM calls).
                ch2_slug = _seed_lecture(
                    vm,
                    filename="W-ch02.pdf",
                    title="Chapter 2: Paging & TLB",
                    obj_title="Paging & Address Translation",
                    concepts="Virtual addresses split into VPN and 12-bit offset for 4KB pages; TLB caches translations.",
                )
                ch1_slug = _seed_lecture(
                    vm,
                    filename="W-ch01.pdf",
                    title="Chapter 1: OS Introduction",
                    obj_title="Kernel & System Calls",
                    concepts="Introduction to operating systems, dual mode, and system calls.",
                )

                align_ch2 = client.post(
                    f"/api/lectures/{ch2_slug}/align-exam",
                    json={"exam_slugs": [exam1_slug, exam2_slug], "mode": "auto"},
                )
                assert align_ch2.status_code == 202
                align_ch2_done = _poll_until_done(client, f"/api/prep/jobs/{align_ch2.json()['job_id']}")
                assert align_ch2_done["stage"] == "ready", align_ch2_done

                ch2_alignment = client.get(f"/api/lectures/{ch2_slug}/exam-alignment").json()
                assert ch2_alignment["alignment_mode"] == "matched_questions"
                assert set(ch2_alignment["exam_slugs"]) == {exam1_slug, exam2_slug}
                obj1_items = ch2_alignment["objective_quizzes"]["1"]
                assert any(item["source"] == "exam_matched" for item in obj1_items)
                assert any(f"/api/exams/{exam1_slug}/assets/fig-001.png" in item.get("figure_urls", []) for item in obj1_items)

                calls_before_ch1 = len(fake_llm.complete_calls)
                align_ch1 = client.post(
                    f"/api/lectures/{ch1_slug}/align-exam",
                    json={"exam_slugs": [exam1_slug], "mode": "auto"},
                )
                assert align_ch1.status_code == 202
                align_ch1_done = _poll_until_done(client, f"/api/prep/jobs/{align_ch1.json()['job_id']}")
                assert align_ch1_done["stage"] == "ready", align_ch1_done
                ch1_calls = fake_llm.complete_calls[calls_before_ch1:]
                ch1_schemas = [
                    (req.response_format or {}).get("json_schema", {}).get("name", "")
                    for req in ch1_calls
                ]
                assert "exam_alignment" not in ch1_schemas
                assert all(s == "quiz_style_items" for s in ch1_schemas)

                ch1_alignment = client.get(f"/api/lectures/{ch1_slug}/exam-alignment").json()
                assert ch1_alignment["alignment_mode"] == "style_only"
                assert ch1_alignment["matched_question_ids"] == []
                assert any("Chapter 1" in w for w in align_ch1_done["warnings"])

                # 3. Live WS session: interruption -> branch -> return -> failed exam_matched quiz -> END_SESSION.
                sid1 = client.post(
                    "/api/sessions", json={"lecture_slug": ch2_slug, "language": "en"}
                ).json()["session_id"]

                board_scene = {
                    "type": "excalidraw",
                    "version": 2,
                    "source": "local-ai-tutor",
                    "elements": [{"id": "va", "type": "rectangle"}],
                    "appState": {},
                    "files": {},
                }
                with client.websocket_connect(f"/ws/session/{sid1}") as ws:
                    assert ws.receive_json()["type"] == "SESSION_STATE"

                    ws.send_json(
                        {
                            "type": "USER_TEXT",
                            "text": "I am confused — simplify the VA split?",
                            "pointed_element": {"semanticId": "va", "label": "VA Split", "kind": "box"},
                        }
                    )
                    _receive_until(ws, "TURN_DONE")
                    assert ws.receive_json()["type"] == "SESSION_STATE"

                    ws.send_json(
                        {
                            "type": "USER_VOICE_AUDIO",
                            "audio_b64": base64.b64encode(_FAKE_WAV).decode("ascii"),
                        }
                    )
                    voice_msgs = _receive_until(ws, "TURN_DONE")
                    assert any(m["type"] == "BRANCH_OPENED" for m in voice_msgs)
                    branch_state = ws.receive_json()
                    assert branch_state["snapshot"]["mode"] == "branch"

                    ws.send_json({"type": "RETURN_FROM_BRANCH"})
                    assert ws.receive_json()["type"] == "BRANCH_CLOSED"
                    assert ws.receive_json()["snapshot"]["mode"] == "main"

                    ws.send_json({"type": "START_QUIZ"})
                    quiz_started = ws.receive_json()
                    assert quiz_started["type"] == "QUIZ_STARTED"
                    assert ws.receive_json()["type"] == "SESSION_STATE"
                    first_item = quiz_started["items"][0]
                    assert first_item["source"] == "exam_matched"

                    # Pick an option guaranteed not to be correct (B for exam1 q-001, A for exam2 q-001).
                    matched_correct = (
                        ExamVaultStore(vm).read_lecture_exam_alignment(ch2_slug).objective_quizzes[1][0].correct_answer
                    )
                    wrong_opt = next(
                        opt["label"] for opt in first_item["options"] if opt["label"] != matched_correct
                    )
                    ws.send_json(
                        {
                            "type": "SUBMIT_QUIZ",
                            "item_id": first_item["item_id"],
                            "selected_option": wrong_opt,
                        }
                    )
                    quiz_result = ws.receive_json()
                    assert quiz_result["type"] == "QUIZ_RESULT"
                    assert quiz_result["passed"] is False
                    assert ws.receive_json()["type"] == "QUIZ_FEEDBACK_AUDIO"

                    ws.send_json({"type": "END_SESSION", "board_scene": board_scene})
                    handoff_msg = ws.receive_json()
                    assert handoff_msg["type"] == "HANDOFF_WRITTEN"
                    handoff_filename = handoff_msg["handoff"]["handoff_filename"]

                excalidraw_files = list((vault_dir / "AI-Tutor" / "boards").glob("*.excalidraw"))
                assert excalidraw_files

                # 4. Reflect session -> profile <= 400 tokens, history appended, valid handoff, <= 2 questions.
                r_reflect = client.post(
                    f"/api/sessions/{sid1}/reflect",
                    json={
                        "lecture_slug": ch2_slug,
                        "handoff_filename": handoff_filename,
                        "language": "en",
                    },
                )
                assert r_reflect.status_code == 200
                reflect_data = r_reflect.json()
                assert reflect_data["profile_updated"] is True
                assert reflect_data["profile_token_count"] <= MAX_LEARNING_PROFILE_TOKENS == 400
                assert len(reflect_data["feedback_questions"]) <= 2
                assert estimate_tokens(vm.read_learning_profile()) <= 400
                assert "distractor trap" in vm.read_reflection_history().lower()

                fm, _ = parse_frontmatter_tolerant(vm.read_session_handoff(handoff_filename))
                parsed_meta = SessionHandoffMeta.model_validate(fm)
                assert parsed_meta.session_id == sid1
                assert (
                    client.post(
                        "/api/sessions/resume",
                        json={"handoff_filename": handoff_filename},
                    ).status_code
                    == 200
                )

                # 5. Submit feedback -> profile stays <= 400 tokens with sentinel saved.
                r_fb = client.post(
                    f"/api/sessions/{sid1}/reflection/feedback",
                    json={
                        "answers": [
                            {
                                "question_id": "q1",
                                "prompt": "Should we draw a byte split before naming formulas?",
                                "selected_choice": "Yes, always",
                                "free_text": _PROFILE_SENTINEL,
                            }
                        ]
                    },
                )
                assert r_fb.status_code == 200
                fb_data = r_fb.json()
                assert fb_data["profile_updated"] is True
                assert fb_data["profile_token_count"] <= 400
                saved_profile = vm.read_learning_profile()
                assert estimate_tokens(saved_profile) <= 400
                assert _PROFILE_SENTINEL in saved_profile

                # 6. Second session injects updated learning-profile.md via assemble_live_prompt.
                sid2 = client.post(
                    "/api/sessions", json={"lecture_slug": ch2_slug, "language": "en"}
                ).json()["session_id"]
                with client.websocket_connect(f"/ws/session/{sid2}") as ws2:
                    assert ws2.receive_json()["type"] == "SESSION_STATE"
                    ws2.send_json({"type": "START_OBJECTIVE", "objective_index": 0})
                    _receive_until(ws2, "TURN_DONE")
                assert fake_llm.stream_calls
                prompt_text = "\n".join(m.content for m in fake_llm.stream_calls[-1].messages)
                assert "## Learning Profile" in prompt_text
                assert _PROFILE_SENTINEL in prompt_text
                assert estimate_tokens(prompt_text) <= MAX_ACTIVE_PROMPT_TOKENS

                # 7. Hot-swap TTS provider (piper_local -> edge_tts) without restarting FastAPI.
                assert app.state.provider_registry.get_tts().provider_id == "piper_local"
                assert client.get("/api/health").json()["active_providers"]["tts"] == "piper_local"

                updated_payload = settings.model_dump()
                updated_payload["providers"]["tts_provider"] = "edge_tts"
                r_put = client.put("/api/settings", json=updated_payload)
                assert r_put.status_code == 200
                assert app.state.provider_registry.get_tts().provider_id == "edge_tts"
                assert client.get("/api/health").json()["active_providers"]["tts"] == "edge_tts"
            finally:
                app.state.settings_store = orig_store
                app.state.provider_registry = orig_reg
                app.state.health_http_client = orig_http
    finally:
        app.dependency_overrides.clear()
