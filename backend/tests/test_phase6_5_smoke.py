from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import shutil
import time

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
import pymupdf
import pytest

from app.api.ws_session import get_session_registry, get_ws_provider_registry
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings
from app.prep.fast_pdf_extractor import extract_digital_pdf_fast
from app.prep.jobs import PrepJobManager
from app.providers.base import LLMProvider, LLMRequest, LLMResponse
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import SessionRegistry
from app.session.telemetry import StageTimer
from app.vault.manager import VaultManager
from tests.test_ws_quiz import _FakeLLM as _QuizFakeLLM
from tests.test_ws_quiz import _FakeProviders as _QuizFakeProviders
from tests.test_ws_quiz import _FakeSTT as _QuizFakeSTT
from tests.test_ws_quiz import _FakeTTS as _QuizFakeTTS
from tests.test_ws_quiz import _FakeVision as _QuizFakeVision
from tests.test_ws_quiz import _seed_quiz_vault
from tests.test_ws_session import (
    _FakeProviderRegistry,
    _FakeSTTProvider,
    _FakeTTSProvider,
    _ScriptedLLMProvider,
    _receive_until,
    _seed_test_vault,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SAMPLE_PDF_CANDIDATES = (
    _REPO_ROOT / "docs" / "lecs-test" / "W-ch02.pdf",
    Path(r"D:\projects\local-ai-tutor\docs\lecs-test\W-ch02.pdf"),
)


def _find_sample_pdf() -> Path | None:
    for candidate in _SAMPLE_PDF_CANDIDATES:
        if candidate.is_file():
            return candidate
    return None


def _build_pdf_with_logo_and_diagram(pdf_path: Path) -> None:
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_text(
        (72, 72),
        "Operating Systems Lecture 1: Processes and System Calls. "
        "This born-digital page introduces process states, scheduling, and kernel interfaces.",
        fontsize=12,
    )
    # Tiny solid logo (should be dropped by image_filter)
    logo = Image.new("RGB", (24, 24), color=(10, 40, 120))
    logo_path = pdf_path.parent / "tiny_logo.png"
    logo.save(logo_path)
    page.insert_image(pymupdf.Rect(520, 20, 544, 44), filename=str(logo_path))

    # Real diagram with distinct structure (should be kept)
    diag = Image.new("RGB", (480, 320), color=(255, 255, 255))
    draw = ImageDraw.Draw(diag)
    draw.rectangle([30, 50, 170, 140], outline=(0, 0, 0), width=4)
    draw.rectangle([280, 50, 440, 140], outline=(0, 80, 180), width=4)
    draw.line([170, 95, 280, 95], fill=(200, 0, 0), width=4)
    draw.ellipse([150, 190, 330, 290], outline=(0, 140, 60), width=4)
    diag_path = pdf_path.parent / "real_diagram.png"
    diag.save(diag_path)
    page.insert_image(pymupdf.Rect(72, 160, 432, 400), filename=str(diag_path))

    doc.save(pdf_path)
    doc.close()


class _FastStubLLM(LLMProvider):
    @property
    def provider_id(self) -> str:
        return "fast_stub_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        prompt_text = request.messages[0].content if request.messages else ""
        if "lesson outline" in prompt_text:
            payload = {
                "objectives": [
                    {
                        "title": "Processes and System Calls",
                        "goal": "Trace how user code invokes kernel services via system calls.",
                        "parts": [1],
                        "prerequisites": ["Basic programming"],
                    }
                ]
            }
        else:
            payload = {
                "title": "Processes and System Calls",
                "why_it_matters": "Lets applications safely request hardware and OS services.",
                "intuition": "Like submitting a request slip at a bank counter.",
                "prerequisites": ["Basic programming"],
                "concepts_md": "System calls transition from user mode to kernel mode safely.",
                "worked_example": "Shell calls fork() and exec() to launch a command.",
                "code_and_equations": ["pid = fork()"],
                "teaching_steps": [
                    {"goal": "Introduce syscall boundary", "draw": "App -> Syscall -> Kernel", "say": "Syscalls cross the boundary."}
                ],
                "misconceptions": ["User apps cannot directly touch kernel memory."],
                "quiz_prompt": "Draw the path from a user API call to the OS kernel.",
                "quiz_rubric": ["Shows user/kernel boundary"],
                "diagram_refs": [],
                "source_pages": [1],
            }
        return LLMResponse(text=json.dumps(payload), completion_tokens=120, model="stub")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


class _FixedRegistry:
    def __init__(self, llm: LLMProvider) -> None:
        self._llm = llm
        self.prep_reasoning_mode = "off"
        self.live_reasoning_mode = "off"
        self.llm_ctx_size = 8192

    def get_llm(self) -> LLMProvider:
        return self._llm

    def get_vision(self):
        raise AssertionError("Vision must not run when vision_mode='skip'")


async def test_fast_prep_real_cs_pdf_extracts_under_5_seconds(tmp_path: Path) -> None:
    pdf_path = _find_sample_pdf()
    if pdf_path is None:
        pytest.skip("Sample PDF docs/lecs-test/W-ch02.pdf not found")

    # Benchmark a 10-page real CS slide deck slice (matches the 10-page live smoke target).
    timer = StageTimer()
    timer.start("extract_ms")
    result = await asyncio.to_thread(
        extract_digital_pdf_fast, pdf_path, tmp_path / "assets", pages=list(range(1, 11))
    )
    timer.stop("extract_ms")
    timings = timer.as_dict()

    assert result.ocr_engine_used == "pymupdf_fast"
    assert result.page_count == 10
    assert result.extract_ms is not None
    assert result.extract_ms < 5000.0, f"10-page fast extract took {result.extract_ms}ms (>5000ms)"
    assert result.figure_filter_ms is not None
    assert result.dropped_diagram_count > 0
    assert timings["extract_ms"] > 0
    assert timings["total_prep_ms"] >= timings["extract_ms"] - 1.0


async def test_offline_prep_image_filter_and_stage_timings(tmp_path: Path) -> None:
    pdf_path = tmp_path / "lecture.pdf"
    _build_pdf_with_logo_and_diagram(pdf_path)

    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault_dir)))

    manager = PrepJobManager(store, _FixedRegistry(_FastStubLLM()))  # type: ignore[arg-type]
    status = manager.start_job(pdf_path, "smoke-lec.pdf", vision_mode="skip")
    final = await manager.wait_for_job(status.job_id)

    assert final.stage == "ready", f"Expected ready, got {final.stage}: {final.error}"
    assert final.lecture_slug
    assert "extract_ms" in final.stage_timings_ms
    assert "total_prep_ms" in final.stage_timings_ms
    assert final.stage_timings_ms["extract_ms"] < 5000.0

    # Verify junk logo was filtered while real diagram was preserved.
    assets_dir = VaultManager(vault_dir).lecture_assets_dir(final.lecture_slug)
    kept_pngs = list(assets_dir.glob("*.png"))
    assert len(kept_pngs) == 1, f"Expected 1 kept diagram, got {[p.name for p in kept_pngs]}"
    with Image.open(kept_pngs[0]) as img:
        assert max(img.size) >= 100


def test_offline_ws_turn_seq_telemetry_and_non_blocking_exit_quiz(tmp_path: Path) -> None:
    # 1. Verify monotonic turn_seq + TurnMetrics timings payload across two live turns.
    _, store_a = _seed_test_vault(tmp_path / "ws_turns")
    session_registry = SessionRegistry(store_a)
    streams = [
        ['{"beats":[{"beat_id":"b1","speech_text":"First turn.","actions":[]}],"objective_complete":false}'],
        ['{"beats":[{"beat_id":"b2","speech_text":"Second turn.","actions":[]}],"objective_complete":false}'],
    ]
    llm = _ScriptedLLMProvider(streams=streams)
    fake_providers = _FakeProviderRegistry(llm=llm, tts=_FakeTTSProvider(), stt=_FakeSTTProvider())

    app.dependency_overrides[get_session_registry] = lambda: session_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: fake_providers
    try:
        with TestClient(app) as client:
            sid = client.post("/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}).json()["session_id"]
            with client.websocket_connect(f"/ws/session/{sid}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "USER_TEXT", "text": "Start"})
                msgs1 = _receive_until(ws, "TURN_DONE")
                ws.send_json({"type": "USER_TEXT", "text": "Continue"})
                msgs2 = _receive_until(ws, "TURN_DONE")

            s1 = next(m for m in msgs1 if m["type"] == "TURN_STARTED")["turn_seq"]
            s2 = next(m for m in msgs2 if m["type"] == "TURN_STARTED")["turn_seq"]
            assert s2 > s1
            done2 = next(m for m in msgs2 if m["type"] == "TURN_DONE")
            assert done2["timings"]["turn_seq"] == s2
            assert done2["timings"]["total_ms"] >= 0
    finally:
        app.dependency_overrides.clear()

    # 2. Verify slow quiz grading cancels immediately on EXIT_QUIZ without blocking WS loop.
    _, store_b = _seed_quiz_vault(tmp_path / "ws_quiz", with_alignment=True)

    class _SlowGradingLLM(_QuizFakeLLM):
        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            await asyncio.sleep(5.0)
            return LLMResponse(text='{"explanation":"stale","answering_style_notes":"stale"}', completion_tokens=8, model="local")

    quiz_registry = SessionRegistry(store_b)
    quiz_providers = _QuizFakeProviders(_SlowGradingLLM(), _QuizFakeTTS(), _QuizFakeSTT(["unused"]), _QuizFakeVision(available=True))
    app.dependency_overrides[get_session_registry] = lambda: quiz_registry
    app.dependency_overrides[get_ws_provider_registry] = lambda: quiz_providers
    try:
        with TestClient(app) as client:
            sid = client.post("/api/sessions", json={"lecture_slug": "os-paging", "language": "en"}).json()["session_id"]
            with client.websocket_connect(f"/ws/session/{sid}") as ws:
                assert ws.receive_json()["type"] == "SESSION_STATE"
                ws.send_json({"type": "START_QUIZ"})
                started = ws.receive_json()
                assert started["type"] == "QUIZ_STARTED"
                assert ws.receive_json()["type"] == "SESSION_STATE"

                ws.send_json({"type": "SUBMIT_QUIZ", "item_id": "obj-01-q1", "selected_option": "A"})
                time.sleep(0.05)
                t0 = time.monotonic()
                ws.send_json({"type": "EXIT_QUIZ"})
                closed = ws.receive_json()
                elapsed = time.monotonic() - t0
                assert closed["type"] == "QUIZ_CLOSED"
                assert closed["turn_seq"] > started["turn_seq"]
                assert elapsed < 0.5
                assert ws.receive_json()["type"] == "SESSION_STATE"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.live
async def test_live_phase6_5_prep_and_turn_smoke(tmp_path: Path) -> None:
    if os.environ.get("RUN_LIVE_SMOKE") != "1":
        pytest.skip("Set RUN_LIVE_SMOKE=1 to run live Phase 6.5 runtime smoke benchmark")

    pdf_path = _find_sample_pdf()
    if pdf_path is None:
        pytest.skip("Sample PDF docs/lecs-test/W-ch02.pdf not found")

    cfg_path = _REPO_ROOT / "backend" / "config.local.json"
    if not cfg_path.is_file():
        cfg_path = Path(r"D:\projects\local-ai-tutor\backend\config.local.json")
    if not cfg_path.is_file():
        pytest.skip("config.local.json not found for live smoke test")

    settings = SettingsStore(cfg_path).load()
    vault_dir = tmp_path / "live_vault"
    vault_dir.mkdir()
    settings_copy = settings.model_copy(update={"obsidian_vault_path": str(vault_dir)})
    live_store = SettingsStore(tmp_path / "live.config.json")
    live_store.save(settings_copy)

    providers = ProviderRegistry(settings_copy)
    try:
        copied_pdf = tmp_path / "W-ch02.pdf"
        shutil.copy2(pdf_path, copied_pdf)
        manager = PrepJobManager(live_store, providers)
        status = manager.start_job(copied_pdf, "W-ch02.pdf", vision_mode="skip")
        final = await manager.wait_for_job(status.job_id)
        assert final.stage == "ready", f"Live prep failed: {final.error}"
        assert final.lecture_slug
        assert final.stage_timings_ms.get("extract_ms", 999999.0) < 20000.0
        assert final.stage_timings_ms.get("total_prep_ms", 999999.0) < 45000.0

        # Exercise one real-server live turn over WS using a fresh ProviderRegistry
        # bound to TestClient's event loop to avoid cross-loop httpx.AsyncClient reuse.
        live_sessions = SessionRegistry(live_store)
        ws_providers = ProviderRegistry(settings_copy)
        prev_overrides = app.dependency_overrides.copy()
        app.dependency_overrides[get_session_registry] = lambda: live_sessions
        app.dependency_overrides[get_ws_provider_registry] = lambda: ws_providers
        try:
            with TestClient(app) as client:
                try:
                    created = client.post(
                        "/api/sessions",
                        json={"lecture_slug": final.lecture_slug, "language": "en"},
                    )
                    assert created.status_code == 200, f"Session create failed: {created.text}"
                    sid = created.json()["session_id"]
                    with client.websocket_connect(f"/ws/session/{sid}") as ws:
                        assert ws.receive_json()["type"] == "SESSION_STATE"
                        ws.send_json(
                            {"type": "USER_TEXT", "text": "Introduce the first objective briefly."}
                        )
                        msgs = _receive_until(ws, "TURN_DONE")
                finally:
                    assert client.portal is not None
                    client.portal.call(ws_providers.aclose)

            started = next(m for m in msgs if m["type"] == "TURN_STARTED")
            done = next(m for m in msgs if m["type"] == "TURN_DONE")
            assert started["turn_seq"] >= 1
            assert done["timings"]["turn_seq"] == started["turn_seq"]
            assert done["timings"]["total_ms"] > 0
            assert done["timings"]["llm_ttft_ms"] is not None
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(prev_overrides)
    finally:
        await providers.aclose()
