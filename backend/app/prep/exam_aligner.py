from __future__ import annotations

import asyncio
from datetime import UTC, datetime
import math
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.prep.exam_parser import _SHORT_CS_TERMS, _STOPWORDS as _PARSER_STOPWORDS
from app.prep.exam_scope import (
    detect_lecture_chapter, filter_exam_questions_by_scope,
    resolve_effective_style_format, resolve_question_figures,
    sanitize_focus_text as _sanitize_focus_text,
)
from app.prep.objective_builder import chunk_digest
from app.prep.structured_llm import complete_structured
from app.prep.token_budget import MAX_OBJECTIVE_TOKENS, enforce_objective_token_cap, trim_to_tokens
from app.prompts import render_prompt
from app.providers.base import ChatMessage, LLMProvider, ReasoningMode
from app.providers.errors import ProviderUnavailableError
from app.vault.exam_models import (
    AlignmentMode, ExamDocument, ExamOption, ExamQuestion, ExamStyleProfile,
    LectureExamAlignment, QuizFormat, QuizItem,
)
from app.vault.models import ObjectiveChunk

LOCAL_ALIGNMENT_CANDIDATE_CAP: int = 15
API_ALIGNMENT_CANDIDATE_CAP: int = 60
MAX_EXAM_ITEMS_PER_OBJECTIVE: int = 3

_ALIGN_MAX_TOKENS, _STYLE_QUIZ_MAX_TOKENS = 1000, 900
_LOCAL_DIGEST_CAP, _API_DIGEST_CAP = 1600, 2800
_LOCAL_CANDIDATE_BLOCK_CAP, _API_CANDIDATE_BLOCK_CAP = 2600, 9000

_WORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9]+")
_HEADING_RE = re.compile(r"^#{1,6}\s+(.+)$", re.MULTILINE)
_BOLD_RE = re.compile(r"\*\*([^*]+)\*\*")
_STOPWORDS = _PARSER_STOPWORDS | frozenset({"introduction", "overview", "review", "summary"})


class MatchedExamCue(BaseModel):
    question_id: str
    target_objective_number: int | None = None
    target_topic: str = ""
    teaching_emphasis: str = ""
    distractor_trap: str = ""


class ExamAlignmentPlan(BaseModel):
    exam_slug: str
    exam_title: str
    exam_slugs: list[str] = Field(default_factory=list)
    exam_titles: list[str] = Field(default_factory=list)
    alignment_mode: AlignmentMode
    style_profile: ExamStyleProfile
    matched_cues: list[MatchedExamCue] = Field(default_factory=list)
    lecture_focus_notes: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

class _RawMatchedQuestion(_StrictModel):
    question_id: str
    target_objective_number: int | None
    target_topic: str
    teaching_emphasis: str
    distractor_trap: str

class _RawExamAlignmentResult(_StrictModel):
    matched_questions: list[_RawMatchedQuestion]
    lecture_focus_notes: list[str]

    @field_validator("lecture_focus_notes", mode="before")
    @classmethod
    def _coerce_notes(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [ln.lstrip("-*• ").strip() for ln in value.splitlines() if ln.strip()]
        return value

class _RawQuizOption(_StrictModel):
    label: str
    text: str

class _RawGeneratedQuizItem(_StrictModel):
    format: QuizFormat
    prompt: str
    options: list[_RawQuizOption]
    correct_answer: str
    rubric: list[str]
    explanation_hint: str

class _RawGeneratedQuizBatch(_StrictModel):
    items: list[_RawGeneratedQuizItem]


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _tokenize(text: str) -> set[str]:
    out: set[str] = set()
    for raw in _WORD_RE.findall(text.lower()):
        if raw in _STOPWORDS or (len(raw) < 3 and raw not in _SHORT_CS_TERMS):
            continue
        if len(raw) > 4:
            if raw.endswith("ies"):
                raw = f"{raw[:-3]}y"
            elif raw.endswith(("ses", "xes", "ches", "shes")):
                raw = raw[:-2]
            elif raw.endswith("s") and not raw.endswith(("ss", "us", "is")):
                raw = raw[:-1]
        if raw not in _STOPWORDS:
            out.add(raw)
    return out


def _lecture_term_weights(lecture_title: str, lecture_text: str) -> dict[str, float]:
    weights = {tok: 1.0 for tok in _tokenize(lecture_text)}
    salient = " ".join(_HEADING_RE.findall(lecture_text) + _BOLD_RE.findall(lecture_text))
    for tok in _tokenize(salient):
        weights[tok] = max(weights.get(tok, 0.0), 2.0)
    for tok in _tokenize(lecture_title):
        weights[tok] = 3.0
    return weights


def shortlist_exam_candidates(
    lecture_title: str, lecture_text: str, questions: list[ExamQuestion], *, cap: int
) -> list[ExamQuestion]:
    if not questions or cap <= 0:
        return []
    weights = _lecture_term_weights(lecture_title, lecture_text)
    n_docs = len(questions)
    doc_freq: dict[str, int] = {}
    q_tokens = [(_tokenize(q.stem), _tokenize(" ".join(q.topic_tags)), _tokenize(q.section_hint)) for q in questions]
    for stem_t, tag_t, hint_t in q_tokens:
        for tok in stem_t | tag_t | hint_t:
            doc_freq[tok] = doc_freq.get(tok, 0) + 1

    def _sum_w(toks: set[str]) -> float:
        return sum(weights[t] * (math.log((n_docs + 1) / (doc_freq.get(t, 0) + 1)) + 1.0) for t in toks if t in weights)

    scored: list[tuple[float, int, ExamQuestion]] = []
    for idx, (q, (stem_t, tag_t, hint_t)) in enumerate(zip(questions, q_tokens)):
        score = _sum_w(stem_t) + 1.2 * _sum_w(tag_t) + 0.5 * _sum_w(hint_t)
        if score <= 0.0:
            continue
        scored.append((score, idx, q))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return [q for _, _, q in scored[:cap]]


def _alignment_caps(is_local: bool, ctx_size: int | None) -> tuple[int, int, int]:
    if is_local or (ctx_size is not None and ctx_size <= 8192):
        return LOCAL_ALIGNMENT_CANDIDATE_CAP, _LOCAL_DIGEST_CAP, _LOCAL_CANDIDATE_BLOCK_CAP
    if ctx_size is not None and ctx_size < 16384:
        return 30, 2200, 5200
    return API_ALIGNMENT_CANDIDATE_CAP, _API_DIGEST_CAP, _API_CANDIDATE_BLOCK_CAP


def _build_lecture_context(chunks: list[str], existing_objectives: list[ObjectiveChunk] | None) -> tuple[str, str]:
    obj_blocks = [f"## {o.number}. {o.title}\n{o.concepts_md}\n{o.worked_example}" for o in (existing_objectives or [])]
    parts: list[str] = []
    if existing_objectives:
        parts.append("OBJECTIVES:\n" + "\n".join(f"{o.number}. {o.title} — {trim_to_tokens(o.concepts_md, 80)}" for o in existing_objectives))
    if chunks:
        parts.append("LECTURE DIGEST:\n" + "\n\n".join(f"[Part {i}]\n{chunk_digest(c)}" for i, c in enumerate(chunks, 1)))
    return "\n\n".join([*chunks, *obj_blocks]).strip(), "\n\n".join(parts)


async def align_exam_to_lecture(
    exam: ExamDocument, *, lecture_title: str, chunks: list[str], llm_provider: LLMProvider,
    mode: Literal["auto", "style_only"] = "auto", existing_objectives: list[ObjectiveChunk] | None = None,
    ctx_size: int | None = None, reasoning_mode: ReasoningMode | None = None,
) -> ExamAlignmentPlan:
    base = dict(exam_slug=exam.index.slug, exam_title=exam.index.title, style_profile=exam.style_profile)
    if mode == "style_only" or not exam.questions:
        return ExamAlignmentPlan(alignment_mode="style_only", **base)

    is_local = llm_provider.provider_id == "local_llama"
    cand_cap, digest_cap, block_cap = _alignment_caps(is_local, ctx_size)
    lecture_text, digest_text = _build_lecture_context(chunks, existing_objectives)
    scoped_questions, scope_warn = filter_exam_questions_by_scope(
        exam, detect_lecture_chapter(lecture_title, lecture_text)
    )
    base_warnings = [scope_warn] if scope_warn else []
    if not scoped_questions:
        return ExamAlignmentPlan(alignment_mode="style_only", warnings=base_warnings, **base)
    candidates = shortlist_exam_candidates(lecture_title, lecture_text, scoped_questions, cap=cand_cap)
    if not candidates:
        return ExamAlignmentPlan(alignment_mode="style_only", warnings=base_warnings, **base)

    obj_count = len(existing_objectives) if existing_objectives else max(4, len(chunks))
    max_matches = min(len(candidates), max(MAX_EXAM_ITEMS_PER_OBJECTIVE, obj_count * MAX_EXAM_ITEMS_PER_OBJECTIVE))
    cand_block = "\n".join(
        f"- [{q.question_id}] ({q.section_hint or 'General'}) {q.stem}"
        + (f" [tags: {', '.join(q.topic_tags)}]" if q.topic_tags else "")
        for q in candidates
    )
    user_prompt = f"LECTURE: {lecture_title}\n\n{trim_to_tokens(digest_text, digest_cap)}\n\nCANDIDATE EXAM QUESTIONS:\n{trim_to_tokens(cand_block, block_cap)}"
    try:
        raw = await complete_structured(
            llm_provider,
            [ChatMessage(role="system", content=render_prompt("prep_exam_align", max_matches=max_matches)),
             ChatMessage(role="user", content=user_prompt)],
            max_tokens=_ALIGN_MAX_TOKENS, schema_name="exam_alignment", model_cls=_RawExamAlignmentResult,
            context_label=lecture_title, pass_name="exam_align", enable_thinking=False, reasoning_mode=reasoning_mode,
        )
    except ProviderUnavailableError as exc:
        return ExamAlignmentPlan(alignment_mode="style_only", warnings=[*base_warnings, f"Exam alignment fell back to style-only mode: {exc}"], **base)

    valid_ids = {q.question_id for q in candidates}
    valid_obj_nums = {o.number for o in existing_objectives} if existing_objectives is not None else None
    seen_ids: set[str] = set()
    validated: list[MatchedExamCue] = []
    for item in raw.matched_questions:
        qid = item.question_id.strip()
        if qid not in valid_ids or qid in seen_ids:
            continue
        seen_ids.add(qid)
        tnum = None if existing_objectives is None else item.target_objective_number
        if tnum is not None and (tnum <= 0 or (valid_obj_nums is not None and tnum not in valid_obj_nums)):
            tnum = None
        validated.append(MatchedExamCue(
            question_id=qid, target_objective_number=tnum, target_topic=item.target_topic.strip(),
            teaching_emphasis=item.teaching_emphasis.strip(), distractor_trap=item.distractor_trap.strip(),
        ))
        if len(validated) >= max_matches:
            break

    if not validated:
        return ExamAlignmentPlan(alignment_mode="style_only", warnings=base_warnings, **base)
    return ExamAlignmentPlan(
        alignment_mode="matched_questions", matched_cues=validated, warnings=base_warnings,
        lecture_focus_notes=[n.strip() for n in raw.lecture_focus_notes if n.strip()][:5], **base,
    )


def _best_objective_for_question(q: ExamQuestion, cue: MatchedExamCue, objectives: list[ObjectiveChunk]) -> int:
    q_toks = _tokenize(f"{q.stem} {' '.join(q.topic_tags)} {cue.target_topic}")
    best_num, best_score = objectives[0].number, -1.0
    for obj in objectives:
        body = _tokenize(f"{obj.concepts_md} {obj.worked_example} {' '.join(obj.code_and_equations)}")
        score = 2.0 * len(q_toks & _tokenize(obj.title)) + float(len(q_toks & body))
        if score > best_score:
            best_num, best_score = obj.number, score
    return best_num


def _default_whiteboard_item(obj: ObjectiveChunk) -> QuizItem:
    return QuizItem(
        item_id=f"wb-obj-{obj.number}-1", format="whiteboard_draw", source="default_whiteboard",
        prompt=obj.quiz_prompt, rubric=list(obj.quiz_rubric),
    )


async def _generate_style_quiz_items(
    obj: ObjectiveChunk, style: ExamStyleProfile, llm_provider: LLMProvider,
    reasoning_mode: ReasoningMode | None = None,
) -> list[QuizItem]:
    dominant = style.dominant_format
    option_count = style.option_count if (dominant == "mcq" and style.option_count >= 2) else (4 if dominant == "mcq" else 0)
    item_count = 1 if llm_provider.provider_id == "local_llama" else 2
    sys_prompt = render_prompt("prep_quiz_style", item_count=item_count, dominant_format=dominant, option_count=option_count)
    user_prompt = (
        f"STYLE PROFILE:\n- dominant_format: {dominant}\n- option_count: {option_count}\n"
        f"- difficulty: {style.difficulty}\n- phrasing_style: {style.phrasing_style}\n"
        f"- distractor_style: {style.distractor_style}\n- style_summary: {style.style_summary}\n\n"
        f"OBJECTIVE {obj.number}: {obj.title}\nCONCEPTS:\n{obj.concepts_md}\n"
        f"WORKED EXAMPLE:\n{obj.worked_example}\nCODE/EQUATIONS:\n{'; '.join(obj.code_and_equations) or 'none'}\n"
        f"MISCONCEPTIONS:\n{'; '.join(obj.misconceptions) or 'none'}"
    )
    raw = await complete_structured(
        llm_provider,
        [ChatMessage(role="system", content=sys_prompt), ChatMessage(role="user", content=user_prompt)],
        max_tokens=_STYLE_QUIZ_MAX_TOKENS, schema_name="quiz_style_items", model_cls=_RawGeneratedQuizBatch,
        context_label=obj.title, pass_name=f"quiz_style_obj_{obj.number}",
        enable_thinking=False, reasoning_mode=reasoning_mode,
    )
    items: list[QuizItem] = []
    for idx, entry in enumerate(raw.items[:2], start=1):
        prompt = entry.prompt.strip()
        if not prompt:
            continue
        options = [ExamOption(label=o.label.strip().upper(), text=o.text.strip()) for o in entry.options if o.label.strip() and o.text.strip()]
        fmt: QuizFormat = "short_answer" if (entry.format == "mcq" and len(options) < 2) else entry.format
        items.append(QuizItem(
            item_id=f"gen-obj-{obj.number}-{idx}", format=fmt, source="exam_style_generated",
            prompt=prompt, options=options if fmt == "mcq" else [], correct_answer=entry.correct_answer.strip(),
            rubric=[r.strip() for r in entry.rubric if r.strip()], explanation_hint=entry.explanation_hint.strip(),
        ))
    return items


async def build_lecture_exam_alignment(
    exam: ExamDocument, plan: ExamAlignmentPlan, objectives: list[ObjectiveChunk], *,
    llm_provider: LLMProvider, reasoning_mode: ReasoningMode | None = None,
) -> LectureExamAlignment:
    obj_by_num = {obj.number: obj for obj in objectives}
    q_by_id = {q.question_id: q for q in exam.questions}
    assigned: dict[int, list[QuizItem]] = {obj.number: [] for obj in objectives}
    matched_ids: list[str] = []
    seen_qids: set[str] = set()

    for cue in (plan.matched_cues if objectives else ()):
        q = q_by_id.get(cue.question_id)
        if q is None or q.question_id in seen_qids:
            continue
        target = cue.target_objective_number
        if target is None or not (1 <= target <= len(objectives)) or target not in obj_by_num:
            target = _best_objective_for_question(q, cue, objectives)
        if len(assigned[target]) >= MAX_EXAM_ITEMS_PER_OBJECTIVE:
            continue
        seen_qids.add(q.question_id)
        matched_ids.append(q.question_id)
        fig_urls, fig_caps = resolve_question_figures(q, exam.index.slug, exam.diagrams)
        assigned[target].append(QuizItem(
            item_id=f"exam-{q.question_id}", format=q.question_type, source="exam_matched",
            exam_question_id=q.question_id, source_exam_slug=q.source_exam_slug or exam.index.slug,
            prompt=q.stem, options=list(q.options), correct_answer=q.correct_answer,
            rubric=[p for p in (cue.teaching_emphasis.strip(), cue.distractor_trap.strip()) if p],
            explanation_hint=q.explanation_hint or cue.teaching_emphasis.strip(),
            figure_urls=fig_urls, figure_captions=fig_caps,
        ))

    uncovered = [obj for obj in objectives if not assigned[obj.number]]
    eff_fmt = resolve_effective_style_format(exam)
    if uncovered and eff_fmt in ("mcq", "short_answer"):
        eff_style = exam.style_profile if exam.style_profile.dominant_format == eff_fmt else exam.style_profile.model_copy(update={"dominant_format": eff_fmt})
        sem = asyncio.Semaphore(1 if llm_provider.provider_id == "local_llama" else 3)

        async def _gen_one(obj: ObjectiveChunk) -> tuple[int, list[QuizItem], str | None]:
            async with sem:
                try:
                    items = await _generate_style_quiz_items(obj, eff_style, llm_provider, reasoning_mode)
                except ProviderUnavailableError as exc:
                    return obj.number, [], f"Style quiz failed for objective {obj.number}; fell back to whiteboard quiz: {exc}"
                if not items:
                    return obj.number, [], f"Style quiz returned no items for objective {obj.number}; fell back to whiteboard quiz."
                return obj.number, items, None

        for num, items, warning in await asyncio.gather(*(_gen_one(obj) for obj in uncovered)):
            if warning:
                plan.warnings.append(warning)
            assigned[num] = items or [_default_whiteboard_item(obj_by_num[num])]
    else:
        for obj in uncovered:
            assigned[obj.number] = [_default_whiteboard_item(obj)]

    return LectureExamAlignment(
        exam_slug=exam.index.slug, exam_title=exam.index.title,
        exam_slugs=list(plan.exam_slugs) if plan.exam_slugs else [exam.index.slug],
        exam_titles=list(plan.exam_titles) if plan.exam_titles else [exam.index.title],
        alignment_mode="matched_questions" if matched_ids else "style_only",
        style_summary=exam.style_profile.style_summary, matched_question_ids=matched_ids,
        objective_quizzes=assigned, updated_at=_utc_now_iso(),
    )


def _format_cue_focus(cue: MatchedExamCue) -> str:
    emphasis, trap = _sanitize_focus_text(cue.teaching_emphasis), _sanitize_focus_text(cue.distractor_trap)
    if emphasis and trap:
        return f"{emphasis} Watch out for: {trap}"
    return emphasis or (f"Common trap: {trap}" if trap else _sanitize_focus_text(cue.target_topic))


def patch_objectives_exam_focus(
    objectives: list[ObjectiveChunk], plan: ExamAlignmentPlan, alignment: LectureExamAlignment,
    *, max_objective_tokens: int = MAX_OBJECTIVE_TOKENS,
) -> list[ObjectiveChunk]:
    cue_by_qid = {cue.question_id: cue for cue in plan.matched_cues}
    has_matches = any(
        item.source == "exam_matched" and item.exam_question_id
        for items in alignment.objective_quizzes.values() for item in items
    )
    patched: list[ObjectiveChunk] = []
    for obj in objectives:
        cues = (
            [cue_by_qid[it.exam_question_id] for it in alignment.objective_quizzes.get(obj.number, [])
             if it.source == "exam_matched" and it.exam_question_id in cue_by_qid]
            if has_matches else [c for c in plan.matched_cues if c.target_objective_number == obj.number]
        )
        focus_lines = list(dict.fromkeys(line for cue in cues if (line := _format_cue_focus(cue))))
        if focus_lines:
            patched.append(enforce_objective_token_cap(obj.model_copy(update={"exam_focus": focus_lines}), max_objective_tokens))
        elif obj.exam_focus:
            patched.append(enforce_objective_token_cap(obj.model_copy(update={"exam_focus": []}), max_objective_tokens))
        else:
            patched.append(obj.model_copy())
    return patched
