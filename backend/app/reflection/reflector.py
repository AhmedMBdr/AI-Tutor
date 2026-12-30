from __future__ import annotations

from datetime import datetime, timezone
import json
import re

from pydantic import BaseModel, Field

from app.models.settings import ReasoningMode
from app.prep.structured_llm import complete_structured
from app.prep.token_budget import estimate_tokens, trim_to_tokens
from app.prompts import render_prompt
from app.providers.base import ChatMessage, LLMProvider
from app.providers.errors import ProviderUnavailableError
from app.reflection.models import (
    ReflectSessionRequest, ReflectSessionResponse, ReflectionFeedbackAnswer,
    ReflectionFeedbackQuestion, SessionTelemetrySummary,
    SubmitReflectionFeedbackRequest, SubmitReflectionFeedbackResponse,
)
from app.reflection.telemetry_summary import summarize_session_telemetry
from app.vault.manager import VaultManager, VaultNotFoundError
from app.vault.parser_utils import dump_frontmatter, parse_frontmatter_tolerant

MAX_LEARNING_PROFILE_TOKENS: int = 400
_LOCAL_MAX_TOKENS = 1200
_REMOTE_MAX_TOKENS = 2000
_MAX_FEEDBACK_QUESTIONS = 2
_REFLECTION_HEADING = "## Session Reflection & Study Summary"
_REFLECTION_SECTION_RE = re.compile(
    r"(?:^|\n)##[ \t]+Session Reflection & Study Summary[ \t]*\n.*?(?=\n##[ \t]+|\Z)",
    re.DOTALL,
)


class _RawReflectionQuestion(BaseModel):
    question_id: str = ""
    prompt: str = ""
    choices: list[str] = Field(default_factory=list)
    reason: str = ""


class _RawReflectionOutput(BaseModel):
    study_summary_md: str = ""
    critique_md: str = ""
    should_update_profile: bool = True
    updated_profile_md: str = ""
    profile_changes: list[str] = Field(default_factory=list)
    feedback_questions: list[_RawReflectionQuestion] = Field(default_factory=list)


class _RawFeedbackFoldOutput(BaseModel):
    updated_profile_md: str = ""
    profile_changes: list[str] = Field(default_factory=list)


def _utc_date() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _effective_mode(llm_provider: LLMProvider, mode: ReasoningMode | None) -> ReasoningMode:
    return "off" if llm_provider.provider_id == "local_llama" else (mode or "low")


def _cap_profile_md(text: str) -> str:
    trimmed = trim_to_tokens(text, MAX_LEARNING_PROFILE_TOKENS)
    if not trimmed:
        return ""
    with_nl = f"{trimmed}\n"
    return with_nl if estimate_tokens(with_nl) <= MAX_LEARNING_PROFILE_TOKENS else trimmed


def _validate_inputs(
    vault: VaultManager, session_id: str, handoff_filename: str | None = None,
    prior_session_ids: list[str] | None = None,
) -> None:
    vault._safe_path("telemetry", session_id)
    for sid in prior_session_ids or []:
        if sid.strip():
            vault._safe_path("telemetry", sid.strip())
    if handoff_filename:
        vault._safe_path("sessions", handoff_filename)


def _deterministic_study_summary(s: SessionTelemetrySummary) -> str:
    lecture = s.lecture_title or s.lecture_slug
    trig = ", ".join(f"{k}: {v}" for k, v in sorted(s.triggers.items()))
    lines = [
        f"- **Lecture:** {lecture} (`{s.lecture_slug}`)",
        f"- **Duration:** {round(s.duration_s)}s | **Objectives completed:** {len(s.completed_objectives)}/{s.total_objectives or len(s.completed_objectives)}",
        f"- **Interruptions:** {s.total_interruptions}" + (f" ({trig})" if trig else ""),
    ]
    if s.branches:
        lines.append("- **Side branches:** " + ", ".join(f"{b.title} ({round(b.duration_s)}s)" for b in s.branches))
    q = s.quiz
    if q.total_attempts or q.total_hints:
        lines.append(
            f"- **Quiz:** {q.passed_count}/{q.total_attempts} passed, {q.failed_count} failed, "
            f"{q.teaching_style_failures} teaching-style failures, {q.total_hints} hints"
        )
        if q.by_source:
            src = ", ".join(f"{k}: {v['passed']}/{v['attempts']} passed" for k, v in sorted(q.by_source.items()))
            lines.append(f"- **Quiz by source:** {src}")
        if q.answering_style_notes:
            lines.append(f"- **Quiz notes:** {'; '.join(q.answering_style_notes[:3])}")
    return "\n".join(lines)


def _update_handoff(vault: VaultManager, filename: str | None, summary_md: str) -> str | None:
    if not filename or not summary_md.strip():
        return filename
    try:
        raw = vault.read_session_handoff(filename)
    except VaultNotFoundError:
        return None
    fm, body = parse_frontmatter_tolerant(raw)
    cleaned = _REFLECTION_SECTION_RE.sub("", body).strip()
    section = f"{_REFLECTION_HEADING}\n\n{summary_md.strip()}"
    merged = f"{cleaned}\n\n{section}" if cleaned else section
    vault.write_session_handoff(filename, dump_frontmatter(fm, merged))
    return filename


def _history_entry(s: SessionTelemetrySummary, critique: str, changes: list[str], *, degraded: bool = False) -> str:
    lecture = s.lecture_title or s.lecture_slug
    tag = " [offline deterministic summary]" if degraded else ""
    lines = [f"## {_utc_date()} — {lecture} (`{s.session_id}`){tag}", "", critique.strip()]
    if changes:
        lines.extend(["", "**Profile changes:**", *(f"- {c}" for c in changes)])
    return "\n".join(lines)


def _sanitize_questions(
    raw_questions: list[_RawReflectionQuestion], ambiguity_signals: list[str]
) -> list[ReflectionFeedbackQuestion]:
    if not ambiguity_signals:
        return []
    out: list[ReflectionFeedbackQuestion] = []
    for idx, q in enumerate(raw_questions, 1):
        prompt = q.prompt.strip()
        if not prompt:
            continue
        out.append(ReflectionFeedbackQuestion(
            question_id=q.question_id.strip() or f"q{idx}", prompt=prompt,
            choices=[c.strip() for c in q.choices if c.strip()][:4], reason=q.reason.strip(),
        ))
        if len(out) >= _MAX_FEEDBACK_QUESTIONS:
            break
    return out


def _feedback_history_entry(
    session_id: str, answers: list[ReflectionFeedbackAnswer], changes: list[str], *, fallback: bool = False
) -> str:
    tag = " [deterministic fallback]" if fallback else ""
    lines = [f"### Student Feedback ({_utc_date()}, `{session_id}`){tag}"]
    for ans in answers:
        label = ans.prompt.strip() or ans.question_id
        parts = [p for p in (ans.selected_choice.strip(), ans.free_text.strip()) if p]
        lines.append(f"- **{label}:** {' — '.join(parts)}")
    if changes:
        lines.append(f"- **Profile updates:** {'; '.join(changes)}")
    return "\n".join(lines)


def _fallback_fold_profile(existing: str, answers: list[ReflectionFeedbackAnswer]) -> tuple[str, list[str]]:
    bullets, changes = [], []
    for ans in answers:
        parts = [p for p in (ans.selected_choice.strip(), ans.free_text.strip()) if p]
        if parts:
            rule = "; ".join(parts)
            bullets.append(f"- Student preference: {rule}")
            changes.append(f"Recorded preference: {rule[:80]}")
    addition = "\n".join(bullets)
    base = existing.strip()
    if not base:
        return _cap_profile_md(f"## Explanation Style\n{addition}"), changes
    sep = "\n" if "## Explanation Style" in base else "\n\n## Student Preferences\n"
    merged = f"{base}{sep}{addition}"
    if estimate_tokens(merged) > MAX_LEARNING_PROFILE_TOKENS:
        # Preserve new explicit student feedback even if existing profile is already at the cap.
        add_tokens = estimate_tokens(f"{sep}{addition}")
        trimmed_base = trim_to_tokens(base, max(0, MAX_LEARNING_PROFILE_TOKENS - add_tokens - 4))
        merged = f"{trimmed_base}{sep}{addition}" if trimmed_base else f"## Explanation Style\n{addition}"
    return _cap_profile_md(merged), changes


async def reflect_session(
    *, vault: VaultManager, llm_provider: LLMProvider, request: ReflectSessionRequest,
    session_id: str, reasoning_mode: ReasoningMode | None = None,
) -> ReflectSessionResponse:
    _validate_inputs(vault, session_id, request.handoff_filename, request.prior_session_ids)
    existing_profile = vault.read_learning_profile()
    summary = summarize_session_telemetry(
        vault, session_id=session_id, lecture_slug=request.lecture_slug,
        language=request.language, handoff_filename=request.handoff_filename,
        prior_session_ids=request.prior_session_ids, existing_profile_md=existing_profile,
    )
    if summary.is_empty_session:
        return ReflectSessionResponse(
            session_id=session_id, skipped_llm=True, summary=summary,
            handoff_filename=request.handoff_filename, profile_updated=False,
            profile_token_count=estimate_tokens(existing_profile),
        )

    eff_mode = _effective_mode(llm_provider, reasoning_mode)
    sys_prompt = render_prompt("post_session_reflection", max_profile_tokens=MAX_LEARNING_PROFILE_TOKENS)
    user_payload = (
        f"## Session Telemetry Summary (JSON)\n```json\n"
        f"{json.dumps(summary.model_dump(), ensure_ascii=False, indent=2)}\n```\n\n"
        f"## Existing Learning Profile\n{existing_profile.strip() or '_Empty_'}"
    )

    try:
        raw = await complete_structured(
            llm_provider,
            [ChatMessage(role="system", content=sys_prompt), ChatMessage(role="user", content=user_payload)],
            max_tokens=_LOCAL_MAX_TOKENS if eff_mode == "off" else _REMOTE_MAX_TOKENS,
            schema_name="post_session_reflection", model_cls=_RawReflectionOutput,
            context_label=summary.lecture_title or summary.lecture_slug,
            pass_name="post-session reflection", enable_thinking=False, reasoning_mode=eff_mode,
        )
    except ProviderUnavailableError as exc:
        det_summary = _deterministic_study_summary(summary)
        vault.append_reflection_entry(_history_entry(summary, det_summary, [], degraded=True))
        handoff = _update_handoff(vault, request.handoff_filename, det_summary)
        return ReflectSessionResponse(
            session_id=session_id, degraded=True,
            warning=f"LLM unavailable during reflection; saved deterministic summary only: {exc}",
            summary=summary, handoff_filename=handoff, study_summary_md=det_summary,
            profile_updated=False, profile_token_count=estimate_tokens(existing_profile),
        )

    study_summary = raw.study_summary_md.strip() or _deterministic_study_summary(summary)
    critique = raw.critique_md.strip() or study_summary
    changes = [c.strip() for c in raw.profile_changes if c.strip()]
    profile_updated, profile_tokens = False, estimate_tokens(existing_profile)
    if raw.should_update_profile and raw.updated_profile_md.strip():
        capped = _cap_profile_md(raw.updated_profile_md)
        if capped and capped.strip() != existing_profile.strip():
            vault.write_learning_profile(capped)
            profile_updated, profile_tokens = True, estimate_tokens(capped)

    vault.append_reflection_entry(_history_entry(summary, critique, changes if profile_updated else []))
    handoff = _update_handoff(vault, request.handoff_filename, study_summary)
    return ReflectSessionResponse(
        session_id=session_id, summary=summary, handoff_filename=handoff,
        study_summary_md=study_summary, profile_updated=profile_updated,
        profile_token_count=profile_tokens, profile_changes=changes if profile_updated else [],
        feedback_questions=_sanitize_questions(raw.feedback_questions, summary.ambiguity_signals),
    )


async def fold_reflection_feedback(
    *, vault: VaultManager, llm_provider: LLMProvider, session_id: str,
    request: SubmitReflectionFeedbackRequest, reasoning_mode: ReasoningMode | None = None,
) -> SubmitReflectionFeedbackResponse:
    _validate_inputs(vault, session_id)
    existing_profile = vault.read_learning_profile()
    answered = [a for a in request.answers if a.selected_choice.strip() or a.free_text.strip()]
    if not answered:
        return SubmitReflectionFeedbackResponse(
            profile_updated=False, profile_token_count=estimate_tokens(existing_profile),
        )

    eff_mode = _effective_mode(llm_provider, reasoning_mode)
    sys_prompt = render_prompt("reflection_feedback_fold", max_profile_tokens=MAX_LEARNING_PROFILE_TOKENS)
    answers_json = json.dumps([a.model_dump() for a in answered], ensure_ascii=False, indent=2)
    user_payload = (
        f"## Existing Learning Profile\n{existing_profile.strip() or '_Empty_'}\n\n"
        f"## Student Feedback Answers (JSON)\n```json\n{answers_json}\n```"
    )

    fallback = False
    try:
        raw = await complete_structured(
            llm_provider,
            [ChatMessage(role="system", content=sys_prompt), ChatMessage(role="user", content=user_payload)],
            max_tokens=_LOCAL_MAX_TOKENS if eff_mode == "off" else _REMOTE_MAX_TOKENS,
            schema_name="reflection_feedback_fold", model_cls=_RawFeedbackFoldOutput,
            context_label=session_id, pass_name="reflection feedback fold",
            enable_thinking=False, reasoning_mode=eff_mode,
        )
        capped = _cap_profile_md(raw.updated_profile_md)
        changes = [c.strip() for c in raw.profile_changes if c.strip()]
    except ProviderUnavailableError:
        fallback = True
        capped, changes = _fallback_fold_profile(existing_profile, answered)

    profile_updated, token_count = False, estimate_tokens(existing_profile)
    if capped and capped.strip() != existing_profile.strip():
        vault.write_learning_profile(capped)
        profile_updated, token_count = True, estimate_tokens(capped)

    vault.append_reflection_entry(
        _feedback_history_entry(session_id, answered, changes if profile_updated else [], fallback=fallback)
    )
    return SubmitReflectionFeedbackResponse(
        profile_updated=profile_updated, profile_token_count=token_count,
        profile_changes=changes if profile_updated else [],
    )
