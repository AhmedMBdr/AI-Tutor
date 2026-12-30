from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import logging
import math
import re
from typing import Any, TypeVar

from pydantic import BaseModel, ConfigDict

from app.models.dsl import AddNodeAction, AnnotateAction
from app.models.session import SessionLanguage
from app.prep.structured_llm import complete_structured
from app.prep.text_utils import _extract_json_object, strip_think_blocks
from app.prompts import render_prompt
from app.providers.base import ChatMessage, LLMProvider, VisionProvider, VisionRequest
from app.providers.errors import ProviderCancelledError, VisionUnavailableError
from app.session.quiz_manager import GradedVia, NeedsVerbalFallback, QuizGradeResult
from app.vault.exam_models import QuizItem
from app.vault.models import ObjectiveChunk

logger = logging.getLogger(__name__)

_OPTION_LETTER_RE = re.compile(
    r"^\s*(?:option\s+([A-E])(?:\b.*)?|[\(\[]?([A-E])(?:[\)\]\.:\-](?:\s+.*)?|\s*))$", re.IGNORECASE
)
_MAX_BOARD_ANNOTATIONS = 4
_MAX_CONCEPT_CHARS = 1200
_T = TypeVar("_T", bound=BaseModel)


class _StrictResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

class _McqMistakeResponse(_StrictResponse):
    explanation: str
    answering_style_notes: str

class _TextGradeResponse(_StrictResponse):
    passed: bool
    feedback: str
    mistake_notes: list[str]
    answering_style_notes: str

class _BoardAnnotation(_StrictResponse):
    target_label: str
    note: str

class _CanvasGradeResponse(_StrictResponse):
    passed: bool
    feedback: str
    mistake_notes: list[str]
    board_annotations: list[_BoardAnnotation]
    answering_style_notes: str


@dataclass(frozen=True)
class _GradeCtx:
    item: QuizItem
    objective: ObjectiveChunk
    language: SessionLanguage
    llm: LLMProvider
    vision: VisionProvider | None
    attempt_number: int
    hints_used: int
    has_next_item: bool
    next_index: int | None
    cancel_event: asyncio.Event | None = None

    def result(
        self, *, passed: bool, feedback: str, graded_via: GradedVia,
        correct_answer: str | None = None, mistake_notes: list[str] | None = None,
        board_actions: list[dict[str, Any]] | None = None, answering_style_notes: str = "",
    ) -> QuizGradeResult:
        return QuizGradeResult(
            item_id=self.item.item_id, passed=passed, feedback=feedback, correct_answer=correct_answer,
            mistake_notes=mistake_notes or [], board_actions=board_actions or [], graded_via=graded_via,
            answering_style_notes=answering_style_notes, hints_used=self.hints_used,
            attempt_number=self.attempt_number, can_retry=not passed,
            has_next_item=self.has_next_item, next_index=self.next_index,
        )

    async def ask(
        self, prompt_name: str, user_content: str, *, model_cls: type[_T], max_tokens: int, temperature: float = 0.1
    ) -> _T:
        system_prompt = render_prompt(prompt_name, language_rule=_language_rule(self.language))
        return await complete_structured(
            self.llm,
            [ChatMessage(role="system", content=system_prompt), ChatMessage(role="user", content=user_content)],
            max_tokens=max_tokens, schema_name=prompt_name, model_cls=model_cls,
            context_label=self.item.item_id, pass_name=prompt_name, enable_thinking=False,
            reasoning_mode="off", temperature=temperature, cancel_event=self.cancel_event,
        )


def _language_rule(language: SessionLanguage) -> str:
    if language == "ar-EG":
        return "LANGUAGE: Write feedback and explanations in natural Egyptian Arabic; keep CS terms, code, equations, option labels, and board annotations in English."
    return "LANGUAGE: Write clear, concise English."

def _verbal_fallback_prompt(item: QuizItem, language: SessionLanguage, *, missing_canvas: bool = False) -> str:
    if missing_canvas:
        if language == "ar-EG":
            return f"لم يتم استلام صورة للسبورة (اللوحة فارغة). ارسم إجابتك أو اشرحلي شفهياً في 15 ثانية: {item.prompt}"
        return f"No drawing snapshot was received (the whiteboard appears empty). Draw your answer or walk me through it in about 15 seconds: {item.prompt}"
    if language == "ar-EG":
        return f"التصحيح بالصورة غير متاح حالياً. في حوالي 15 ثانية، اشرحلي اللي رسمته على السبورة بخصوص: {item.prompt}"
    return f"Vision grading is currently unavailable. In about 15 seconds, walk me through what you drew for: {item.prompt}"

def _normalize_mcq_choice(raw: str | None, item: QuizItem) -> str:
    cleaned = (raw or "").strip()
    if not cleaned:
        return ""
    lowered = cleaned.lower()
    for opt in item.options:
        label = opt.label.strip().upper()
        if lowered in (label.lower(), opt.text.strip().lower()):
            return label
    if match := _OPTION_LETTER_RE.match(cleaned):
        letter = (match.group(1) or match.group(2)).upper()
        if not item.options or any(o.label.strip().upper() == letter for o in item.options) or len(cleaned) <= 3:
            return letter
    return cleaned.upper() if len(cleaned) == 1 else cleaned

def _describe_option(label: str, item: QuizItem) -> str:
    if not label:
        return "(no selection)"
    for opt in item.options:
        if opt.label.strip().upper() == label.upper():
            return f"{opt.label.strip().upper()} ({opt.text.strip()})"
    return label

def _format_options_block(item: QuizItem) -> str:
    return "\n".join(f"- {o.label.strip()}: {o.text.strip()}" for o in item.options) or "(none)"

def _objective_context(objective: ObjectiveChunk) -> str:
    return f"Objective {objective.number}: {objective.title}\nConcepts:\n{objective.concepts_md.strip()[:_MAX_CONCEPT_CHARS]}"


def _summarize_student_elements(student_elements: list[dict[str, Any]] | None) -> str:
    compact: list[dict[str, Any]] = []
    for elem in (student_elements or [])[:25]:
        if not isinstance(elem, dict):
            continue
        custom = elem.get("customData") if isinstance(elem.get("customData"), dict) else {}
        entry: dict[str, Any] = {
            k: v.strip()[:120]
            for k in ("id", "type", "text", "label", "semanticId", "semantic_id", "kind")
            if isinstance(v := elem.get(k) or custom.get(k), str) and v.strip()
        }
        for coord in ("x", "y", "width", "height"):
            val = elem.get(coord)
            if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
                entry[coord] = round(val, 1)
        if entry:
            compact.append(entry)
    return json.dumps(compact, ensure_ascii=False)


def _collect_known_target_ids(item: QuizItem, student_elements: list[dict[str, Any]] | None) -> dict[str, str]:
    targets: dict[str, str] = {}
    for act in item.starter_actions:
        if isinstance(act, dict) and act.get("type") in ("add_node", "add_table") and (sid := str(act.get("id") or "").strip()):
            targets[sid.lower()] = sid
            if lbl := str(act.get("label") or "").strip():
                targets[lbl.lower()] = sid
    for elem in student_elements or []:
        if not isinstance(elem, dict):
            continue
        custom = elem.get("customData") if isinstance(elem.get("customData"), dict) else {}
        sid = str(elem.get("semantic_id") or elem.get("semanticId") or custom.get("semanticId") or "").strip()
        if sid:
            targets[sid.lower()] = sid
            for key in ("label", "text"):
                if lbl := str(elem.get(key) or custom.get(key) or "").strip():
                    targets[lbl.lower()] = sid
    return targets


def _build_board_actions(
    annotations: list[dict[str, str]], *, item: QuizItem,
    student_elements: list[dict[str, Any]] | None, attempt_number: int,
) -> list[dict[str, Any]]:
    known = _collect_known_target_ids(item, student_elements)
    used_ids = set(known.values())
    actions: list[dict[str, Any]] = []
    for idx, ann in enumerate(annotations[:_MAX_BOARD_ANNOTATIONS], start=1):
        target, note = str(ann.get("target_label") or "").strip(), str(ann.get("note") or "").strip()
        if not note:
            continue
        if matched_id := (known.get(target.lower()) if target else None):
            actions.append(AnnotateAction(type="annotate", target_id=matched_id, text=note[:180]).model_dump(exclude_none=True))
        else:
            note_id = f"quiz_note_{attempt_number}_{idx}"
            while note_id in used_ids:
                note_id += "_x"
            used_ids.add(note_id)
            label_text = f"{target}: {note}" if target else note
            node = AddNodeAction(type="add_node", id=note_id, kind="note", label=label_text[:180], zone="bottom")
            actions.append(node.model_dump(exclude_none=True))
    return actions


def _parse_vision_grade(
    raw_text: str, *, language: SessionLanguage = "en"
) -> tuple[bool, str, list[str], list[dict[str, str]], str]:
    cleaned = strip_think_blocks(raw_text)
    is_ar = language == "ar-EG"
    try:
        data = _extract_json_object(cleaned)
    except ValueError:
        default_fb = "راجع رسمتك مقارنة بمعايير التقييم." if is_ar else "Please review your drawing against the rubric."
        return False, (cleaned[:400] or default_fb), [], [], ""
    raw_passed = data.get("passed", False)
    passed = raw_passed if isinstance(raw_passed, bool) else str(raw_passed).strip().lower() == "true"
    pass_fb = "ممتاز، رسمتك واضحة وصحيحة." if is_ar else "Good work on your diagram."
    retry_fb = "راجع نقاط التقييم وعدّل رسمتك." if is_ar else "Review the rubric points and refine your drawing."
    feedback = str(data.get("feedback") or "").strip() or (pass_fb if passed else retry_fb)
    raw_mistakes = data.get("mistake_notes")
    mistake_list = raw_mistakes if isinstance(raw_mistakes, list) else ([raw_mistakes] if isinstance(raw_mistakes, str) else [])
    mistakes = [str(m).strip() for m in mistake_list if str(m).strip()]
    raw_anns = data.get("board_annotations")
    ann_list = raw_anns if isinstance(raw_anns, list) else ([raw_anns] if isinstance(raw_anns, (dict, str)) else [])
    annotations = [
        {"target_label": str(e.get("target_label") or e.get("target") or "").strip(), "note": note}
        if isinstance(e, dict) and (note := str(e.get("note") or e.get("text") or "").strip())
        else {"target_label": "", "note": e.strip()}
        for e in ann_list
        if (isinstance(e, dict) and str(e.get("note") or e.get("text") or "").strip()) or (isinstance(e, str) and e.strip())
    ]
    return passed, feedback, mistakes, annotations, str(data.get("answering_style_notes") or "").strip()

async def _grade_text_rubric(ctx: _GradeCtx, answer_text: str) -> QuizGradeResult:
    item, cleaned, ref_answer = ctx.item, answer_text.strip(), ctx.item.correct_answer.strip() or None
    if not cleaned:
        blank_fb = "من فضلك اكتب إجابتك قبل التسليم." if ctx.language == "ar-EG" else "Please provide an answer before submitting."
        blank_note = "لم يتم تقديم إجابة." if ctx.language == "ar-EG" else "No answer submitted."
        return ctx.result(
            passed=False, feedback=blank_fb, graded_via="text_rubric",
            correct_answer=ref_answer, mistake_notes=[blank_note], answering_style_notes="Submitted blank answer",
        )
    rubric = "\n".join(f"- {r}" for r in item.rubric) or "(Evaluate against objective concepts)"
    parts = [
        _objective_context(ctx.objective), f"\nQuiz Format: {item.format}", f"Question: {item.prompt}",
        *([f"Options:\n{_format_options_block(item)}"] if item.options else []),
        f"Rubric:\n{rubric}",
        *([f"Reference Answer: {ref_answer}"] if ref_answer else []),
        *([f"Explanation Hint: {item.explanation_hint.strip()}"] if item.explanation_hint.strip() else []),
        f"Student Answer: {cleaned}",
    ]
    parsed = await ctx.ask("quiz_grade_text", "\n".join(parts), model_cls=_TextGradeResponse, max_tokens=450)
    return ctx.result(
        passed=parsed.passed, feedback=parsed.feedback.strip(), graded_via="text_rubric", correct_answer=ref_answer,
        mistake_notes=[m.strip() for m in parsed.mistake_notes if m.strip()],
        answering_style_notes=parsed.answering_style_notes.strip(),
    )


async def _grade_mcq(ctx: _GradeCtx, selected_option: str | None, text_answer: str | None) -> QuizGradeResult:
    item = ctx.item
    norm_selected = _normalize_mcq_choice(selected_option if (selected_option or "").strip() else text_answer, item)
    if not item.correct_answer.strip():
        return await _grade_text_rubric(ctx, _describe_option(norm_selected, item) if norm_selected else "")
    norm_correct = _normalize_mcq_choice(item.correct_answer, item)
    sel_desc, cor_desc, hint_text = _describe_option(norm_selected, item), _describe_option(norm_correct, item), item.explanation_hint.strip()
    if bool(norm_selected) and norm_selected == norm_correct:
        hint_suffix, hint_note = (f" {hint_text}" if hint_text else ""), (f" after {ctx.hints_used} hint(s)" if ctx.hints_used else "")
        pass_fb = (
            f"إجابة صحيحة! {cor_desc} هي الإجابة الصح.{hint_suffix}"
            if ctx.language == "ar-EG"
            else f"Correct! {cor_desc} is right.{hint_suffix}"
        )
        return ctx.result(
            passed=True, feedback=pass_fb, graded_via="answer_key",
            correct_answer=norm_correct,
            answering_style_notes=f"Accurate MCQ choice ({norm_correct}) on attempt {ctx.attempt_number}{hint_note}",
        )
    fallback_style = f"Selected option {sel_desc} instead of {cor_desc}"
    if ctx.language == "ar-EG":
        feedback = (
            f"مش بالظبط — الإجابة الصحيحة هي {cor_desc}. {hint_text}".strip()
            if hint_text else f"مش بالظبط — إنت اخترت {sel_desc}، لكن الإجابة الصحيحة هي {cor_desc}."
        )
    else:
        feedback = (
            f"Not quite — the correct answer is {cor_desc}. {hint_text}".strip()
            if hint_text else f"Not quite — you selected {sel_desc}, while the correct answer is {cor_desc}."
        )
    style_notes = fallback_style
    try:
        user_msg = "\n".join([
            _objective_context(ctx.objective), f"\nQuestion: {item.prompt}",
            f"Options:\n{_format_options_block(item)}", f"Student Selected: {sel_desc}",
            f"Correct Answer: {cor_desc}", f"Explanation Hint: {hint_text or '(none)'}",
        ])
        explained = await ctx.ask("quiz_explain_mistake", user_msg, model_cls=_McqMistakeResponse, max_tokens=300, temperature=0.2)
        feedback = explained.explanation.strip() or feedback
        style_notes = explained.answering_style_notes.strip() or style_notes
    except (asyncio.CancelledError, ProviderCancelledError):
        raise
    except Exception as exc:
        logger.warning("MCQ mistake explanation failed for %s: %s", item.item_id, exc)
    return ctx.result(
        passed=False, feedback=feedback, graded_via="answer_key", correct_answer=norm_correct,
        mistake_notes=[fallback_style], answering_style_notes=style_notes,
    )


async def _grade_whiteboard(
    ctx: _GradeCtx, canvas_png_bytes: bytes | None,
    student_elements: list[dict[str, Any]] | None, verbal_walkthrough: str | None,
) -> QuizGradeResult | NeedsVerbalFallback:
    item, ref_answer = ctx.item, ctx.item.correct_answer.strip() or None
    rubric = "\n".join(f"- {r}" for r in item.rubric) or "(Evaluate against prompt)"
    elements_json = _summarize_student_elements(student_elements)

    if verbal_walkthrough and verbal_walkthrough.strip():
        user_msg = "\n".join([
            _objective_context(ctx.objective), f"\nQuiz Prompt: {item.prompt}", f"Rubric:\n{rubric}",
            f"Extracted student_elements: {elements_json}", f"Student Verbal Walkthrough: {verbal_walkthrough.strip()}",
        ])
        parsed = await ctx.ask("quiz_grade_verbal", user_msg, model_cls=_CanvasGradeResponse, max_tokens=500)
        actions = _build_board_actions(
            [ann.model_dump() for ann in parsed.board_annotations],
            item=item, student_elements=student_elements, attempt_number=ctx.attempt_number,
        )
        return ctx.result(
            passed=parsed.passed, feedback=parsed.feedback.strip(), graded_via="verbal_fallback",
            correct_answer=ref_answer, mistake_notes=[m.strip() for m in parsed.mistake_notes if m.strip()],
            board_actions=actions, answering_style_notes=parsed.answering_style_notes.strip(),
        )
    if ctx.vision is None or not canvas_png_bytes:
        missing_canvas = ctx.vision is not None and not canvas_png_bytes
        reason = "Vision provider is not configured." if ctx.vision is None else "Canvas PNG snapshot was not provided."
        return NeedsVerbalFallback(
            item_id=item.item_id, reason=reason,
            prompt=_verbal_fallback_prompt(item, ctx.language, missing_canvas=missing_canvas),
        )
    vision_prompt = "\n".join([
        render_prompt("quiz_grade_vision", language_rule=_language_rule(ctx.language)), "",
        _objective_context(ctx.objective), f"Quiz Prompt: {item.prompt}",
        f"Rubric:\n{rubric}", f"Extracted student_elements: {elements_json}",
    ])
    if ctx.cancel_event is not None and ctx.cancel_event.is_set():
        raise ProviderCancelledError("Quiz grading cancelled.")
    try:
        vision_resp = await ctx.vision.describe_image(
            VisionRequest(
                image_png=canvas_png_bytes,
                prompt=vision_prompt,
                max_tokens=600,
                temperature=0.1,
                reasoning_mode="off",
            )
        )
    except VisionUnavailableError as exc:
        return NeedsVerbalFallback(item_id=item.item_id, reason=str(exc) or "Vision provider is unavailable.", prompt=_verbal_fallback_prompt(item, ctx.language))
    if ctx.cancel_event is not None and ctx.cancel_event.is_set():
        raise ProviderCancelledError("Quiz grading cancelled.")
    if not strip_think_blocks(vision_resp.text).strip():
        return NeedsVerbalFallback(
            item_id=item.item_id,
            reason="Vision model returned an empty response.",
            prompt=_verbal_fallback_prompt(item, ctx.language),
        )
    passed, feedback, mistakes, annotations, style_notes = _parse_vision_grade(vision_resp.text, language=ctx.language)
    if not annotations and not passed and mistakes:
        annotations = [{"target_label": "", "note": m} for m in mistakes[:2]]
    actions = _build_board_actions(annotations, item=item, student_elements=student_elements, attempt_number=ctx.attempt_number)
    return ctx.result(
        passed=passed, feedback=feedback, graded_via="vision", correct_answer=ref_answer,
        mistake_notes=mistakes, board_actions=actions, answering_style_notes=style_notes,
    )


async def grade_quiz_submission(
    *, item: QuizItem, objective: ObjectiveChunk, language: SessionLanguage,
    llm_provider: LLMProvider, vision_provider: VisionProvider | None,
    selected_option: str | None = None, text_answer: str | None = None,
    canvas_png_bytes: bytes | None = None, student_elements: list[dict[str, Any]] | None = None,
    verbal_walkthrough: str | None = None, attempt_number: int = 1,
    hints_used: int = 0, has_next_item: bool = False, next_index: int | None = None,
    cancel_event: asyncio.Event | None = None,
) -> QuizGradeResult | NeedsVerbalFallback:
    ctx = _GradeCtx(
        item=item, objective=objective, language=language, llm=llm_provider, vision=vision_provider,
        attempt_number=attempt_number, hints_used=hints_used, has_next_item=has_next_item,
        next_index=next_index, cancel_event=cancel_event,
    )
    if item.format == "mcq":
        return await _grade_mcq(ctx, selected_option, text_answer)
    if item.format == "short_answer":
        return await _grade_text_rubric(ctx, text_answer if text_answer is not None else (selected_option or ""))
    return await _grade_whiteboard(ctx, canvas_png_bytes, student_elements, verbal_walkthrough)
