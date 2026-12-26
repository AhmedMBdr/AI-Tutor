import os
from pathlib import Path

import pytest

from app.models.settings import AppSettings
from app.vault.manager import (
    VaultManager,
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
    resolve_ai_tutor_root,
    slugify,
)
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)


def test_vault_isolation_prevents_double_nesting_and_path_traversal(tmp_path: Path):
    assert AppSettings().docling_cache_dir == r"D:\ai-cache\docling"

    # Unconfigured or missing directory raises VaultNotConfiguredError
    with pytest.raises(VaultNotConfiguredError):
        resolve_ai_tutor_root("")
    with pytest.raises(VaultNotConfiguredError):
        resolve_ai_tutor_root("   ")
    with pytest.raises(VaultNotConfiguredError):
        resolve_ai_tutor_root(tmp_path / "does-not-exist")

    # Sibling folders in vault must stay untouched
    obsidian = tmp_path / ".obsidian"
    agent_dir = tmp_path / "_agent"
    obsidian.mkdir()
    agent_dir.mkdir()
    sentinel = obsidian / "app.json"
    sentinel.write_text('{"keep": true}', encoding="utf-8")

    mgr_root = VaultManager(tmp_path)
    mgr_root.ensure_structure()
    for sub in ("profile", "lectures", "sessions", "boards", "telemetry"):
        assert (tmp_path / "AI-Tutor" / sub).is_dir()

    # Passing <Vault>/AI-Tutor directly must NOT create AI-Tutor/AI-Tutor
    mgr_direct = VaultManager(tmp_path / "AI-Tutor")
    assert mgr_direct.root == mgr_root.root
    assert not (tmp_path / "AI-Tutor" / "AI-Tutor").exists()
    assert sentinel.read_text(encoding="utf-8") == '{"keep": true}'

    # Path traversal, empty segments, drive letters, and separators must raise VaultPathEscapeError
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir("../.obsidian")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir("")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir("a/b")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir(r"a\b")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir(r"C:\Windows")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir("C:foo")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.resolve_lecture_asset("os-09", "../../.obsidian/app.json")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.resolve_lecture_asset("os-09", r"sub\fig.png")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.write_session_handoff("../escape.md", "bad")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.write_board(r"..\escape", {"type": "excalidraw"})
    with pytest.raises(VaultPathEscapeError):
        mgr_root.append_telemetry_event("../escape", {"event": "bad"})
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir("..")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir(".")


def test_symlink_escape_rejected(tmp_path: Path):
    vault = tmp_path / "vault"
    outside = tmp_path / "outside"
    vault.mkdir()
    outside.mkdir()
    target = outside / "secret.txt"
    target.write_text("secret", encoding="utf-8")

    mgr = VaultManager(vault)
    mgr.ensure_structure()
    link = mgr.root / "lectures" / "escape-link"
    try:
        os.symlink(outside, link, target_is_directory=True)
    except OSError as exc:
        pytest.skip(f"Symlink creation unavailable on this host: {exc}")

    with pytest.raises(VaultPathEscapeError):
        mgr.resolve_lecture_asset("escape-link", "secret.txt")
    with pytest.raises(VaultPathEscapeError):
        mgr.lecture_dir("escape-link")


def test_slug_uniqueness_and_lecture_roundtrip(tmp_path: Path):
    mgr = VaultManager(tmp_path)
    mgr.ensure_structure()

    assert slugify("Lab 9 - Greedy Algorithms.pdf") == "lab-9-greedy-algorithms-pdf"
    slug1 = mgr.allocate_lecture_slug("OS Lecture 09: Paging!")
    assert slug1 == "os-lecture-09-paging"
    mgr.lecture_dir(slug1).mkdir(parents=True)
    slug2 = mgr.allocate_lecture_slug("OS Lecture 09: Paging!")
    assert slug2 == "os-lecture-09-paging-2"

    obj1 = ObjectiveChunk(
        number=1,
        slug="page-tables",
        title="Page Tables & Address Translation",
        source_pages=[2, 3],
        concepts_md="Virtual addresses split into VPN and offset.\n\n## Example\nVPN selects a frame.",
        code_and_equations=["PA = frame * page_size + offset"],
        diagram_refs=["fig-001"],
        visual_sequence=["Draw VA split box", "Connect VPN to Page Table"],
        quiz_prompt="Translate VA 0x14 given 16-byte pages.",
        quiz_rubric=["Shows VPN=1, offset=4", "Maps frame from table"],
        token_count=120,
    )
    diag1 = DiagramDescription(
        diagram_id="fig-001",
        filename="fig-001.png",
        page_number=2,
        caption="Paging hardware",
        status="grounded",
        summary="CPU emits VA split into p and d.",
        components=["CPU", "Page Table", "Physical Memory"],
        relationships=["VPN indexes Page Table -> Frame"],
        labels=["p", "d", "f"],
    )
    diag2 = DiagramDescription(
        diagram_id="fig-002",
        filename="fig-002.png",
        page_number=3,
        caption="TLB miss flow",
        status="vision_skipped",
        skip_reason="vision disabled",
    )
    index = LectureIndex(
        slug=slug1,
        title="OS-09 Paging",
        source_filename="OS-09.pdf",
        source_hash="abc123",
        created_at="2026-12-26T12:00:00Z",
        updated_at="2026-12-26T12:00:00Z",
        ocr_mode="standard",
        ocr_engine_used="rapidocr",
        diagram_count=2,
        warnings=["Minor OCR noise on page 3"],
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                filename="obj-01-page-tables.md",
                title=obj1.title,
                token_count=obj1.token_count,
                source_pages=obj1.source_pages,
            )
        ],
    )

    mgr.write_lecture(index, [obj1], [diag1, diag2])
    lectures = mgr.list_lectures()
    assert len(lectures) == 1 and lectures[0].slug == slug1
    assert lectures[0].objective_count == 1
    assert lectures[0].diagram_count == 2
    assert lectures[0].warnings == ["Minor OCR noise on page 3"]

    detail = mgr.read_lecture_detail(slug1)
    assert detail.index.source_hash == "abc123"
    assert detail.objectives[0].concepts_md == obj1.concepts_md
    assert detail.objectives[0].code_and_equations == obj1.code_and_equations
    assert detail.objectives[0].diagram_refs == obj1.diagram_refs
    assert detail.objectives[0].visual_sequence == obj1.visual_sequence
    assert detail.objectives[0].quiz_prompt == obj1.quiz_prompt
    assert detail.objectives[0].quiz_rubric == obj1.quiz_rubric
    assert detail.diagrams[0].components == diag1.components
    assert detail.diagrams[0].relationships == diag1.relationships
    assert detail.diagrams[1].status == "vision_skipped"
    assert detail.diagrams[1].skip_reason == "vision disabled"

    # Update objective 1 and confirm index + file stay in sync
    edited = obj1.model_copy(update={"title": "Updated Paging", "token_count": 135})
    mgr.write_objective(slug1, edited)
    reloaded = mgr.read_objective(slug1, 1)
    assert reloaded.title == "Updated Paging"
    assert reloaded.token_count == 135
    updated_index = mgr.read_lecture_index(slug1)
    assert updated_index.objectives[0].title == "Updated Paging"
    assert updated_index.objectives[0].token_count == 135

    with pytest.raises(VaultNotFoundError):
        mgr.read_objective(slug1, 99)
    with pytest.raises(VaultNotFoundError):
        mgr.read_lecture_index("missing-lecture")


def test_profile_session_board_and_telemetry_roundtrip(tmp_path: Path):
    mgr = VaultManager(tmp_path)
    mgr.ensure_structure()

    assert mgr.read_learning_profile() == ""
    assert mgr.read_reflection_history() == ""
    assert mgr.read_telemetry_events("sess-empty") == []

    mgr.write_learning_profile("# Profile\n- Prefer concrete numbers.")
    assert "concrete numbers" in mgr.read_learning_profile()

    mgr.append_reflection_entry("## 2026-12-26\n- Slow down on TLB misses.")
    mgr.append_reflection_entry("## 2026-12-27\n- More memory tables.")
    hist = mgr.read_reflection_history()
    assert "2026-12-26" in hist and "2026-12-27" in hist

    mgr.write_session_handoff("2026-12-26-os-09-en.md", "# Handoff\nObj 1 beat 2")
    assert "beat 2" in mgr.read_session_handoff("2026-12-26-os-09-en.md")

    board_path = mgr.write_board("2026-12-26-os-09-obj01", {"type": "excalidraw", "elements": []})
    assert board_path.suffix == ".excalidraw"
    assert mgr.read_board("2026-12-26-os-09-obj01")["type"] == "excalidraw"
    assert mgr.read_board("2026-12-26-os-09-obj01.excalidraw")["type"] == "excalidraw"

    mgr.append_telemetry_event("sess-1", {"event": "interrupt", "beat": 2})
    mgr.append_telemetry_event("sess-1", {"event": "quiz", "passed": True})
    events = mgr.read_telemetry_events("sess-1")
    assert len(events) == 2 and events[1]["passed"] is True

    with pytest.raises(VaultNotFoundError):
        mgr.read_session_handoff("missing.md")
    with pytest.raises(VaultNotFoundError):
        mgr.read_board("missing")
