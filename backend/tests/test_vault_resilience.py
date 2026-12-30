from __future__ import annotations

import logging
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.api.system import get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings
from app.session.orchestrator import SessionRegistry
from app.session.quiz_manager import QuizManager
from app.vault.exam_models import (
    ExamDocument,
    ExamIndex,
    ExamOption,
    ExamQuestion,
    ExamStyleProfile,
)
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultError, VaultManager
from app.vault.models import LectureIndex, ObjectiveChunk, ObjectiveSummary
from app.vault.parser_utils import (
    extract_markdown_sections,
    load_json_safe,
    load_jsonl_safe,
    parse_frontmatter_tolerant,
)


def _make_lecture(vault: VaultManager, slug: str = "os-01") -> None:
    obj1 = ObjectiveChunk(
        number=1,
        slug="paging",
        title="Paging",
        why_it_matters="Original why.",
        concepts_md="Original concepts.",
        worked_example="Original example.",
        quiz_prompt="Draw a page table.",
        quiz_rubric=["Shows VPN"],
        token_count=40,
    )
    obj2 = ObjectiveChunk(
        number=2,
        slug="tlb",
        title="TLB",
        concepts_md="TLB caches translations.",
        quiz_prompt="Draw a TLB hit.",
        quiz_rubric=["Shows tag match"],
        token_count=30,
    )
    index = LectureIndex(
        slug=slug,
        title="OS 01",
        source_filename="os01.pdf",
        source_hash="hash1",
        created_at="2026-12-30T10:00:00Z",
        updated_at="2026-12-30T10:00:00Z",
        vision_status="done",
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                filename="obj-01-paging.md",
                title=obj1.title,
                token_count=obj1.token_count,
            ),
            ObjectiveSummary(
                number=2,
                slug=obj2.slug,
                filename="obj-02-tlb.md",
                title=obj2.title,
                token_count=obj2.token_count,
            ),
        ],
    )
    vault.write_lecture(index, [obj1, obj2])


def _make_exam(store: ExamVaultStore, slug: str = "os-mock") -> None:
    doc = ExamDocument(
        index=ExamIndex(
            slug=slug,
            title="OS Mock",
            source_filename="mock.pdf",
            source_hash="beef",
            question_count=1,
            has_answer_key=True,
            dominant_format="mcq",
            created_at="2026-12-30T10:00:00Z",
            updated_at="2026-12-30T10:00:00Z",
        ),
        style_profile=ExamStyleProfile(dominant_format="mcq"),
        questions=[
            ExamQuestion(
                question_id="q1",
                number=1,
                question_type="mcq",
                stem="Offset bits for 4 KB?",
                options=[ExamOption(label="A", text="12")],
                correct_answer="A",
            )
        ],
    )
    store.write_exam(doc)


def test_frontmatter_handles_utf8_bom_and_trailing_spaces() -> None:
    raw = "\ufeff\n   \n---   \ntitle: Paging\ncount: 2\n---  \r\n\r\n## Core Concepts  \r\nHello world.\r\n"
    data, body = parse_frontmatter_tolerant(raw)
    assert data == {"title": "Paging", "count": 2}
    sections = extract_markdown_sections(body)
    assert sections["core concepts"] == "Hello world."

    with pytest.raises(VaultError):
        parse_frontmatter_tolerant("---\ntitle: [unterminated\n---\nbody")

    with pytest.raises(VaultError):
        parse_frontmatter_tolerant("---\n- not-a-mapping\n---\nbody")


def test_extract_markdown_sections_ignores_fenced_headings() -> None:
    body = (
        "## Core Concepts\n\n"
        "```python\n## not a heading\nx = 1\n```\n\n"
        "## Why It Matters  \n\nMatters.\n"
    )
    sections = extract_markdown_sections(body)
    assert "## not a heading" in sections["core concepts"]
    assert sections["why it matters"] == "Matters."


def test_list_lectures_and_list_exams_skip_corrupt_entries_instead_of_500(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    store = ExamVaultStore(vault)

    _make_lecture(vault, "valid-lec")
    corrupt_lec = vault.lecture_dir("corrupt-lec")
    corrupt_lec.mkdir(parents=True)
    (corrupt_lec / "index.md").write_text("---\ntitle: [bad yaml\n---\n", encoding="utf-8")

    _make_exam(store, "valid-exam")
    corrupt_exam = store.exam_dir("corrupt-exam")
    corrupt_exam.mkdir(parents=True)
    (corrupt_exam / "exam.json").write_text("{broken json", encoding="utf-8")

    with caplog.at_level(logging.WARNING):
        lectures = vault.list_lectures()
        exams = store.list_exams()

    assert [lec.slug for lec in lectures] == ["valid-lec"]
    assert lectures[0].vision_status == "done"
    assert [ex.slug for ex in exams] == ["valid-exam"]
    assert any("corrupt-lec" in rec.message for rec in caplog.records)
    assert any("corrupt-exam" in rec.message for rec in caplog.records)


def test_read_lecture_detail_survives_deleted_objective_and_manual_body_edit(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    _make_lecture(vault, "os-01")

    lec_dir = vault.lecture_dir("os-01")
    (lec_dir / "obj-02-tlb.md").unlink()

    obj1_path = lec_dir / "obj-01-paging.md"
    edited = (
        obj1_path.read_text(encoding="utf-8")
        .replace("## Core Concepts\n\nOriginal concepts.", "## Core Concepts  \n\nEdited core concepts.")
        .replace("## Why It Matters\n\nOriginal why.", "## Why It Matters  \n\nEdited why it matters.")
        .replace("## Worked Example\n\nOriginal example.", "## Worked Example  \n\nEdited worked example.")
    )
    obj1_path.write_text("\ufeff" + edited, encoding="utf-8")

    with caplog.at_level(logging.WARNING):
        detail = vault.read_lecture_detail("os-01")

    assert [o.number for o in detail.objectives] == [1]
    assert detail.objectives[0].concepts_md == "Edited core concepts."
    assert detail.objectives[0].why_it_matters == "Edited why it matters."
    assert detail.objectives[0].worked_example == "Edited worked example."
    assert any("2" in rec.message and "os-01" in rec.message for rec in caplog.records)


def test_corrupt_telemetry_board_and_exam_alignment_degrade_gracefully(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    store = ExamVaultStore(vault)
    _make_lecture(vault, "os-01")

    # 1. Corrupt telemetry JSONL line skipped
    tel_path = vault._safe_path("telemetry", "sess-bad.jsonl")
    tel_path.write_text(
        '{"event": "ok", "n": 1}\n{"event": "truncated\n[1, 2, 3]\n{"event": "after", "n": 2}\n',
        encoding="utf-8",
    )
    with caplog.at_level(logging.WARNING):
        events = vault.read_telemetry_events("sess-bad")
    assert events == [{"event": "ok", "n": 1}, {"event": "after", "n": 2}]
    assert load_jsonl_safe(tmp_path / "missing.jsonl") == []

    # 2. Corrupt board JSON returns None and does not crash resume_from_handoff
    corrupt_board = vault._safe_path("boards", "broken.excalidraw")
    corrupt_board.write_text("{not valid json", encoding="utf-8")
    assert load_json_safe(corrupt_board) is None
    assert vault.read_board("broken.excalidraw") is None

    handoff_md = (
        "---\n"
        "session_id: sess-old\n"
        "lecture_slug: os-01\n"
        "language: en\n"
        "reason: session_end\n"
        "created_at: '2026-12-30T10:00:00Z'\n"
        "current_objective_index: 0\n"
        "board_filename: broken.excalidraw\n"
        "---\n\n# Handoff\n"
    )
    vault.write_session_handoff("2026-12-30-os-01.md", handoff_md)
    settings_store = SettingsStore(tmp_path / "config.local.json")
    settings_store.save(AppSettings(obsidian_vault_path=str(tmp_path)))
    mgr = SessionRegistry(settings_store)
    orch = mgr.resume_from_handoff("2026-12-30-os-01.md")
    assert orch.session_id

    # 3. Corrupt exam-alignment.json returns None and QuizManager falls back to default whiteboard quiz
    align_path = vault._safe_path("lectures", "os-01", "exam-alignment.json")
    align_path.write_text("{corrupt", encoding="utf-8")
    assert store.read_lecture_exam_alignment("os-01") is None

    obj = vault.read_objective("os-01", 1)
    qm = QuizManager(vault, "os-01")
    active = qm.start_quiz(obj, lesson_board_filename=None)
    assert len(active.items) == 1
    assert active.items[0].format == "whiteboard_draw"
    assert active.alignment_mode == "none"

    # Schema-invalid JSON object also returns None safely
    align_path.write_text('{"objective_quizzes": "not-a-dict"}', encoding="utf-8")
    assert store.read_lecture_exam_alignment("os-01") is None


def test_get_corrupt_board_returns_422_instead_of_500(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    corrupt_board = vault._safe_path("boards", "broken.excalidraw")
    corrupt_board.write_text("{not valid json", encoding="utf-8")

    settings_store = SettingsStore(tmp_path / "config.local.json")
    settings_store.save(AppSettings(obsidian_vault_path=str(tmp_path)))

    app.dependency_overrides[get_settings_store] = lambda: settings_store
    try:
        with TestClient(app) as client:
            resp = client.get("/api/boards/broken.excalidraw")
    finally:
        app.dependency_overrides.pop(get_settings_store, None)

    assert resp.status_code == 422
    assert "broken.excalidraw" in resp.json()["detail"]


def test_read_diagram_descriptions_handles_null_and_scalar_diagrams(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    _make_lecture(vault, "os-01")
    diagrams_path = vault._safe_path("lectures", "os-01", "diagrams.md")

    diagrams_path.write_text("---\ndiagrams:\n---\n\n# Diagrams\n", encoding="utf-8")
    assert vault.read_diagram_descriptions("os-01") == []

    diagrams_path.write_text('---\ndiagrams: "not-a-list"\n---\n\n# Diagrams\n', encoding="utf-8")
    assert vault.read_diagram_descriptions("os-01") == []
