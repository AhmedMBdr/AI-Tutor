from __future__ import annotations

from pathlib import Path

import pytest

from app.config import SettingsStore
from app.models.settings import AppSettings
from app.prep.token_budget import estimate_tokens
from app.reflection.telemetry_summary import summarize_session_telemetry
from app.session.orchestrator import SessionRegistry
from app.vault.manager import VaultManager, dump_frontmatter
from app.vault.models import LectureIndex, ObjectiveChunk, ObjectiveSummary


def _seed_vault(tmp_path: Path) -> tuple[VaultManager, SettingsStore]:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()

    obj1 = ObjectiveChunk(
        number=1,
        slug="paging-basics",
        title="Paging & Address Translation",
        source_pages=[1, 2],
        concepts_md="Virtual memory maps virtual pages to physical frames via the page table.",
        code_and_equations=["physical_addr = (frame << offset_bits) | offset"],
        diagram_refs=[],
        visual_sequence=["Draw virtual address split.", "Trace page table lookup."],
        quiz_prompt="How many offset bits for a 4KB page?",
        quiz_rubric=["12 bits"],
        token_count=estimate_tokens("Virtual memory maps virtual pages to physical frames."),
    )
    index = LectureIndex(
        slug="os-paging",
        title="Operating Systems: Paging",
        source_filename="os-paging.pdf",
        source_hash="sha256:test",
        created_at="2026-12-30T00:00:00Z",
        updated_at="2026-12-30T00:00:00Z",
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                filename="obj-01-paging-basics.md",
                title=obj1.title,
                token_count=obj1.token_count,
                source_pages=[1, 2],
            )
        ],
    )
    vault.write_lecture(index, [obj1])

    cfg_path = tmp_path / "config.local.json"
    store = SettingsStore(cfg_path)
    store.save(AppSettings(obsidian_vault_path=str(vault_dir), default_language="en"))
    return vault, store


def test_summarize_aggregates_interruptions_branches_and_exam_quiz_breakdown(
    tmp_path: Path,
) -> None:
    vault, _ = _seed_vault(tmp_path)
    sid = "2026-12-30-os-paging-001"
    events = [
        {"event": "session_started", "timestamp": "2026-12-30T10:00:00Z", "session_id": sid},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:10Z", "session_id": sid, "trigger": "confusion"},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:20Z", "session_id": sid, "trigger": "confusion"},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:30Z", "session_id": sid, "trigger": "simplify"},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:40Z", "session_id": sid, "trigger": "simplify"},
        {"event": "branch_opened", "timestamp": "2026-12-30T10:00:45Z", "session_id": sid, "branch_id": "br-1", "title": "Frame table analogy"},
        {"event": "branch_closed", "timestamp": "2026-12-30T10:01:30Z", "session_id": sid, "branch_id": "br-1", "title": "Frame table analogy", "duration_s": 45.0},
        {"event": "objective_completed", "timestamp": "2026-12-30T10:01:40Z", "session_id": sid, "objective_number": 1},
        {"event": "quiz_hint", "timestamp": "2026-12-30T10:01:45Z", "session_id": sid, "item_id": "q1"},
        {"event": "quiz_hint", "timestamp": "2026-12-30T10:01:50Z", "session_id": sid, "item_id": "q1"},
        {
            "event": "quiz_attempt",
            "timestamp": "2026-12-30T10:01:55Z",
            "session_id": sid,
            "item_id": "q1",
            "passed": False,
            "teaching_style_failure": True,
            "source": "exam_matched",
            "exam_slug": "os-mock",
            "answering_style_notes": "Confused MMU with shell",
        },
        {
            "event": "quiz_attempt",
            "timestamp": "2026-12-30T10:02:00Z",
            "session_id": sid,
            "item_id": "q2",
            "passed": True,
            "teaching_style_failure": False,
            "source": "default_whiteboard",
            "exam_slug": None,
            "answering_style_notes": "",
        },
    ]
    for ev in events:
        vault.append_telemetry_event(sid, ev)

    summary = summarize_session_telemetry(
        vault,
        session_id=sid,
        lecture_slug="os-paging",
        language="en",
        existing_profile_md="- Prefer step-by-step diagrams.",
    )

    assert summary.session_id == sid
    assert summary.session_chain_ids == [sid]
    assert summary.lecture_slug == "os-paging"
    assert summary.lecture_title == "Operating Systems: Paging"
    assert summary.total_objectives == 1
    assert summary.total_interruptions == 4
    assert summary.triggers == {"confusion": 2, "simplify": 2}
    assert len(summary.branches) == 1
    assert summary.branches[0].title == "Frame table analogy"
    assert summary.branches[0].duration_s == pytest.approx(45.0)
    assert summary.completed_objectives == [1]
    assert summary.quiz.total_hints == 2
    assert summary.quiz.total_attempts == 2
    assert summary.quiz.passed_count == 1
    assert summary.quiz.failed_count == 1
    assert summary.quiz.teaching_style_failures == 1
    assert summary.quiz.by_source["exam_matched"] == {"attempts": 1, "passed": 0, "failed": 1}
    assert summary.quiz.by_source["default_whiteboard"] == {"attempts": 1, "passed": 1, "failed": 0}
    assert summary.quiz.exam_slugs == ["os-mock"]
    assert summary.quiz.answering_style_notes == ["Confused MMU with shell"]
    assert summary.duration_s == pytest.approx(120.0)
    assert summary.is_empty_session is False
    assert len(summary.ambiguity_signals) >= 1


def test_summarize_detects_empty_session_and_handles_missing_jsonl(tmp_path: Path) -> None:
    vault, _ = _seed_vault(tmp_path)
    summary = summarize_session_telemetry(
        vault,
        session_id="nonexistent-session",
        lecture_slug="os-paging",
        language="en",
    )
    assert summary.is_empty_session is True
    assert summary.ambiguity_signals == []
    assert summary.total_interruptions == 0
    assert summary.quiz.total_attempts == 0
    assert summary.duration_s == 0.0


def test_summarize_chains_prior_language_switch_sessions(tmp_path: Path) -> None:
    vault, _ = _seed_vault(tmp_path)
    vault.append_telemetry_event(
        "session-en",
        {"event": "interruption", "timestamp": "2026-12-30T10:00:00Z", "trigger": "confusion"},
    )
    vault.append_telemetry_event(
        "session-en",
        {"event": "interruption", "timestamp": "2026-12-30T10:01:00Z", "trigger": "redraw_simpler"},
    )
    vault.append_telemetry_event(
        "session-ar",
        {"event": "quiz_attempt", "timestamp": "2026-12-30T10:05:00Z", "passed": False, "source": "default_whiteboard"},
    )
    vault.append_telemetry_event(
        "session-ar",
        {"event": "session_ended", "timestamp": "2026-12-30T10:05:30Z"},
    )

    summary = summarize_session_telemetry(
        vault,
        session_id="session-ar",
        lecture_slug="os-paging",
        language="ar-EG",
        prior_session_ids=["session-en"],
    )
    assert summary.session_chain_ids == ["session-en", "session-ar"]
    assert summary.total_interruptions == 2
    assert summary.quiz.failed_count == 1
    assert summary.duration_s == pytest.approx(90.0, abs=1.0)

    # Also verify reading prior_session_ids from handoff frontmatter when not passed explicitly.
    handoff_name = "session-ar-h01-session_end.md"
    handoff_md = dump_frontmatter(
        {
            "session_id": "session-ar",
            "lecture_slug": "os-paging",
            "language": "ar-EG",
            "prior_session_ids": ["session-en", "session-en"],
            "reason": "session_end",
        },
        "# Session Handoff",
    )
    vault.write_session_handoff(handoff_name, handoff_md)

    from_handoff = summarize_session_telemetry(
        vault,
        session_id="session-ar",
        lecture_slug="os-paging",
        language="ar-EG",
        handoff_filename=handoff_name,
    )
    assert from_handoff.session_chain_ids == ["session-en", "session-ar"]
    assert from_handoff.total_interruptions == 2
    assert from_handoff.quiz.failed_count == 1
    assert from_handoff.duration_s == pytest.approx(90.0, abs=1.0)


def test_orchestrator_propagates_prior_session_ids_only_on_language_switch(
    tmp_path: Path,
) -> None:
    _, store = _seed_vault(tmp_path)
    registry = SessionRegistry(store)

    first = registry.create_session("os-paging", language="en")
    first_id = first.session_id
    handoff_lang = registry.end_session(first_id, reason="language_switch")
    resumed_lang = registry.resume_from_handoff(
        handoff_lang.handoff_filename,
        override_language="ar-EG",
    )
    assert resumed_lang.snapshot().prior_session_ids == [first_id]

    handoff_end = registry.end_session(resumed_lang.session_id, reason="session_end")
    resumed_end = registry.resume_from_handoff(handoff_end.handoff_filename)
    assert resumed_end.snapshot().prior_session_ids == []
