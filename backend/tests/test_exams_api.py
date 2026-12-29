from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from pathlib import Path
import time

from fastapi.testclient import TestClient

from app.api import exams as exams_api
from app.api.exams import get_exam_job_manager
from app.api.system import get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings, ProviderSettings
from app.prep.exam_jobs import ExamJobManager
from app.providers.base import LLMProvider, LLMRequest, LLMResponse, LLMStreamChunk
from app.providers.registry import ProviderRegistry

_SAMPLE_EXAM_MD = """# Operating Systems Mock Exam

## Chapter 1 - Processes & Threads
1. Which structure holds CPU registers during a context switch?
A. Page table
B. Process Control Block (PCB)
C. File descriptor table
D. TLB

2. Which scheduling algorithm can cause starvation for long jobs?
A. Round Robin
B. FIFO
C. Shortest Job First (SJF)
D. Multilevel Feedback Queue with aging

3. Sketch the state transition diagram for a process moving between Ready, Running, and Waiting.

## Answer Key
1. B
2. C
3. Ready -> Running (dispatch) -> Waiting (I/O) -> Ready (I/O complete)
"""


class FakeExamLLM(LLMProvider):
    @property
    def provider_id(self) -> str:
        return "fake_exam_llm"

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        payload = {
            "difficulty": "conceptual",
            "phrasing_style": "Concise OS concept and scenario stems.",
            "distractor_style": "Plausible kernel data structures and scheduling policies.",
            "style_summary": "Mostly 4-option conceptual MCQs with one diagram sketch.",
        }
        return LLMResponse(text=json.dumps(payload), completion_tokens=64, model="fake")

    def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        raise NotImplementedError


def _poll_job_until_done(client: TestClient, job_id: str) -> dict:
    status: dict | None = None
    for _ in range(100):
        resp = client.get(f"/api/exams/jobs/{job_id}")
        assert resp.status_code == 200
        status = resp.json()
        if status["stage"] in ("ready", "failed"):
            return status
        time.sleep(0.01)
    raise AssertionError(f"Exam job {job_id} did not finish in time: {status}")


def test_upload_markdown_exam_list_get_and_delete(tmp_path: Path, monkeypatch) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)
    monkeypatch.setattr(reg, "get_llm", lambda: FakeExamLLM())
    mgr = ExamJobManager(store, reg)

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_exam_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            resp = client.post(
                "/api/exams/upload",
                files={"file": ("os-mock-exam.md", _SAMPLE_EXAM_MD.encode("utf-8"), "text/markdown")},
                data={"ocr_mode": "standard"},
            )
            assert resp.status_code == 202
            job_id = resp.json()["job_id"]

            done = _poll_job_until_done(client, job_id)
            assert done["stage"] == "ready", done
            assert done["question_count"] == 3
            slug = done["exam_slug"]
            assert slug

            listed = client.get("/api/exams")
            assert listed.status_code == 200
            exams = listed.json()
            assert len(exams) == 1
            assert exams[0]["slug"] == slug
            assert exams[0]["question_count"] == 3

            detail = client.get(f"/api/exams/{slug}")
            assert detail.status_code == 200
            body = detail.json()
            assert len(body["questions"]) == 3
            assert body["questions"][0]["correct_answer"] == "B"
            assert body["questions"][2]["question_type"] == "whiteboard_draw"
            assert body["style_profile"]["dominant_format"] == "mcq"
            assert body["style_profile"]["has_answer_key"] is True

            assert client.get("/api/exams/..%2Fsecret").status_code in (400, 404)

            deleted = client.delete(f"/api/exams/{slug}")
            assert deleted.status_code == 200
            assert deleted.json() == {"deleted": slug}

            assert client.get(f"/api/exams/{slug}").status_code == 404
            assert client.delete(f"/api/exams/{slug}").status_code == 404
            assert client.get("/api/exams").json() == []
    finally:
        app.dependency_overrides.clear()


def test_upload_exam_rejects_unsupported_extension_and_empty_file(
    tmp_path: Path, monkeypatch
) -> None:
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=""))
    reg = ProviderRegistry(store.current)
    mgr = ExamJobManager(store, reg)

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_exam_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_unconf = client.post(
                "/api/exams/upload",
                files={"file": ("exam.md", b"# Q1", "text/markdown")},
            )
            assert r_unconf.status_code == 400
            assert client.get("/api/exams").status_code == 400

            vault = tmp_path / "vault"
            vault.mkdir()
            store.save(AppSettings(obsidian_vault_path=str(vault)))

            r_ext = client.post(
                "/api/exams/upload",
                files={"file": ("malware.exe", b"MZ", "application/octet-stream")},
            )
            assert r_ext.status_code == 400

            r_empty = client.post(
                "/api/exams/upload",
                files={"file": ("empty.md", b"", "text/markdown")},
            )
            assert r_empty.status_code == 400

            monkeypatch.setattr(exams_api, "MAX_UPLOAD_BYTES", 16)
            r_big = client.post(
                "/api/exams/upload",
                files={"file": ("big.md", b"x" * 32, "text/markdown")},
            )
            assert r_big.status_code == 413
            monkeypatch.setattr(exams_api, "MAX_UPLOAD_BYTES", 25 * 1024 * 1024)

            assert client.get("/api/exams/jobs/unknown-job").status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_exam_job_cleans_up_temp_file_and_partial_dir_on_failure(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    secret_key = "sk-super-secret-exam-key"
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(
        AppSettings(
            obsidian_vault_path=str(vault),
            providers=ProviderSettings(llm_api_key=secret_key),
        )
    )
    reg = ProviderRegistry(store.current)
    seen_temp_paths: list[Path] = []
    seen_kwargs: list[dict] = []

    async def failing_extractor(input_path: Path, assets_dir: Path, **kw):
        seen_temp_paths.append(input_path)
        seen_kwargs.append(kw)
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / "partial.png").write_bytes(b"partial")
        raise RuntimeError(f"upstream failed with bearer {secret_key}")

    mgr = ExamJobManager(store, reg, extractor=failing_extractor)
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_exam_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_up = client.post(
                "/api/exams/upload",
                files={"file": ("broken-exam.pdf", b"%PDF-1.4 broken", "application/pdf")},
                data={"ocr_mode": "scanned_arabic"},
            )
            assert r_up.status_code == 202
            done = _poll_job_until_done(client, r_up.json()["job_id"])
            assert done["stage"] == "failed"
            assert done["error"] is not None
            assert secret_key not in done["error"]
            assert "***" in done["error"]
    finally:
        app.dependency_overrides.clear()

    assert len(seen_temp_paths) == 1
    assert not seen_temp_paths[0].exists()
    assert seen_kwargs[0]["ocr_mode"] == "scanned_arabic"
    exams_root = vault / "AI-Tutor" / "exams"
    assert not exams_root.exists() or list(exams_root.iterdir()) == []
