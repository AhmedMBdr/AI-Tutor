from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import ValidationError

from app.reflection.models import (
    BranchSummaryItem,
    QuizTelemetryBreakdown,
    SessionTelemetrySummary,
)
from app.vault.manager import VaultError, VaultManager
from app.vault.parser_utils import parse_frontmatter_tolerant

_MAX_STYLE_NOTES = 12


def _parse_ts_seconds(raw: Any) -> float | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return float(raw)
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).timestamp()
    except ValueError:
        return None


def _clean_str_list(items: Any) -> list[str]:
    if not isinstance(items, list):
        return []
    return [s.strip() for s in items if isinstance(s, str) and s.strip()]


def _resolve_prior_session_ids(
    vault: VaultManager,
    handoff_filename: str | None,
    prior_session_ids: list[str] | None,
) -> list[str]:
    if prior_session_ids:
        return _clean_str_list(prior_session_ids)
    if not handoff_filename:
        return []
    try:
        fm, _ = parse_frontmatter_tolerant(vault.read_session_handoff(handoff_filename))
    except (VaultError, ValueError, OSError):
        return []
    return _clean_str_list(fm.get("prior_session_ids"))


def _add_unique(items: list[str], seen: set[str], raw: Any, limit: int | None = None) -> None:
    if not isinstance(raw, str) or (limit is not None and len(items) >= limit):
        return
    val = raw.strip()
    if val and val not in seen:
        seen.add(val)
        items.append(val)


def _detect_ambiguity_signals(
    is_empty: bool,
    existing_profile_md: str,
    total_interruptions: int,
    triggers: dict[str, int],
    quiz: QuizTelemetryBreakdown,
) -> list[str]:
    if is_empty:
        return []
    signals: list[str] = []
    if not existing_profile_md.strip() and (total_interruptions >= 3 or quiz.failed_count >= 1):
        signals.append("new_profile_with_friction")
    competing: set[str] = set()
    for trigger, count in triggers.items():
        if count <= 0:
            continue
        low = trigger.lower()
        if "confusion" in low:
            competing.add("confusion")
        if "simpl" in low:
            competing.add("simplify")
        if "branch" in low and "return_from_branch" not in low:
            competing.add("branch")
    if total_interruptions >= 4 and len(competing) >= 2:
        signals.append(f"competing_interruption_triggers ({', '.join(sorted(competing))})")
    if quiz.teaching_style_failures >= 2:
        signals.append("repeated_teaching_style_failures")
    return signals


def _safe_duration(raw: Any) -> float:
    try:
        return round(max(0.0, float(raw or 0.0)), 2)
    except (TypeError, ValueError):
        return 0.0


def summarize_session_telemetry(
    vault: VaultManager,
    *,
    session_id: str,
    lecture_slug: str,
    language: Literal["en", "ar-EG"] = "en",
    handoff_filename: str | None = None,
    prior_session_ids: list[str] | None = None,
    existing_profile_md: str = "",
) -> SessionTelemetrySummary:
    lecture_title, total_objectives = "", 0
    try:
        index = vault.read_lecture_index(lecture_slug)
        lecture_title, total_objectives = index.title, len(index.objectives)
    except (VaultError, ValidationError, ValueError, OSError):
        pass

    priors = _resolve_prior_session_ids(vault, handoff_filename, prior_session_ids)
    chain_ids = [sid for sid in dict.fromkeys([*priors, session_id.strip()]) if sid]

    total_duration_s = 0.0
    total_interruptions = 0
    triggers: dict[str, int] = {}
    branches: list[BranchSummaryItem] = []
    open_branch_idx: dict[str, int] = {}
    completed_objectives: set[int] = set()
    by_source: dict[str, dict[str, int]] = {}
    exam_slugs: list[str] = []
    seen_exams: set[str] = set()
    style_notes: list[str] = []
    seen_notes: set[str] = set()
    total_attempts = passed_count = failed_count = teaching_style_failures = total_hints = 0

    for sid in chain_ids:
        try:
            events = vault.read_telemetry_events(sid)
        except (VaultError, ValueError, OSError):
            continue
        seg_times: list[float] = []
        for ev in events:
            ts = _parse_ts_seconds(ev.get("timestamp") if "timestamp" in ev else ev.get("ts"))
            if ts is not None:
                seg_times.append(ts)
            kind = str(ev.get("event") or "").strip()
            if kind == "interruption":
                total_interruptions += 1
                trigger = str(ev.get("trigger") or "unknown").strip() or "unknown"
                triggers[trigger] = triggers.get(trigger, 0) + 1
            elif kind == "branch_opened":
                title = str(ev.get("title") or "Branch").strip() or "Branch"
                key = str(ev.get("branch_id") or title).strip() or title
                open_branch_idx[key] = len(branches)
                branches.append(BranchSummaryItem(title=title, duration_s=0.0))
            elif kind == "branch_closed":
                title = str(ev.get("title") or "Branch").strip() or "Branch"
                key = str(ev.get("branch_id") or title).strip() or title
                dur = _safe_duration(ev.get("duration_s"))
                if key in open_branch_idx:
                    idx = open_branch_idx.pop(key)
                    branches[idx] = BranchSummaryItem(title=branches[idx].title, duration_s=dur)
                else:
                    branches.append(BranchSummaryItem(title=title, duration_s=dur))
            elif kind == "objective_completed":
                obj_num = ev.get("objective_number")
                if isinstance(obj_num, int) and not isinstance(obj_num, bool):
                    completed_objectives.add(obj_num)
            elif kind == "quiz_hint":
                total_hints += 1
            elif kind == "quiz_attempt":
                total_attempts += 1
                passed = bool(ev.get("passed"))
                source = str(ev.get("source") or "default_whiteboard").strip() or "default_whiteboard"
                bucket = by_source.setdefault(source, {"attempts": 0, "passed": 0, "failed": 0})
                bucket["attempts"] += 1
                if passed:
                    passed_count += 1
                    bucket["passed"] += 1
                else:
                    failed_count += 1
                    bucket["failed"] += 1
                if ev.get("teaching_style_failure"):
                    teaching_style_failures += 1
                _add_unique(exam_slugs, seen_exams, ev.get("exam_slug"))
                _add_unique(style_notes, seen_notes, ev.get("answering_style_notes"), _MAX_STYLE_NOTES)
        if len(seg_times) >= 2:
            total_duration_s += max(0.0, max(seg_times) - min(seg_times))

    quiz = QuizTelemetryBreakdown(
        total_attempts=total_attempts, passed_count=passed_count, failed_count=failed_count,
        teaching_style_failures=teaching_style_failures, total_hints=total_hints,
        by_source=by_source, exam_slugs=exam_slugs, answering_style_notes=style_notes,
    )
    is_empty = not (
        total_interruptions or branches or completed_objectives or total_attempts or total_hints
    )
    return SessionTelemetrySummary(
        session_id=session_id, session_chain_ids=chain_ids, lecture_slug=lecture_slug,
        lecture_title=lecture_title, language=language, duration_s=round(total_duration_s, 2),
        total_interruptions=total_interruptions, triggers=triggers, branches=branches,
        completed_objectives=sorted(completed_objectives), total_objectives=total_objectives,
        quiz=quiz, is_empty_session=is_empty,
        ambiguity_signals=_detect_ambiguity_signals(
            is_empty, existing_profile_md, total_interruptions, triggers, quiz
        ),
    )
