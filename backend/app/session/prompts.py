from __future__ import annotations

import re

from app.models.dsl import DSL_SYSTEM_PROMPT
from app.models.session import (
    BranchRecord,
    InterruptionTrigger,
    PointedContext,
    SessionLanguage,
    SessionMode,
)
from app.vault.models import ObjectiveChunk

_RETURN_PHRASES_RE = re.compile(
    r"(?:"
    r"\b(?:i\s+get\s+it|got\s+it|makes\s+sense|understood|i\s+understand|clear\s+now|"
    r"go\s+back|back\s+to\s+main|return\s+to\s+main|resume\s+main)\b"
    r"|(?:^|[\s،,!.?؟])(?:فهمت|تمام|واضح|ارجع|نرجع|خلاص|وصلت)(?=$|[\s،,!.?؟])"
    r")",
    re.IGNORECASE,
)

_REDRAW_SIMPLER_RE = re.compile(
    r"(?:"
    r"\b(?:redraw|simpler|simplify|too\s+cluttered|too\s+complex|cleaner\s+diagram|start\s+over)\b"
    r"|تبسط|بسط|أبسط|ابسط|ارسمها\s+تاني|رسمة\s+أبسط|رسمة\s+ابسط"
    r")",
    re.IGNORECASE,
)

_BRANCH_REQUEST_RE = re.compile(
    r"(?:"
    r"\b(?:side\s*track|side\s+topic|tangent|open\s+a?\s*branch|dig\s+into|deep\s+dive|prerequisite)\b"
    r"|اشرحلي\s+بالتفصيل|على\s+جنب|فرع\s+جانبي"
    r")",
    re.IGNORECASE,
)

_CONFUSION_RE = re.compile(
    r"(?:"
    r"\b(?:wait|confused|don'?t\s+understand|don'?t\s+get\s+it|didn'?t\s+get\s+it|"
    r"not\s+clear|doesn'?t\s+make\s+sense|what\s+does|why\s+does|how\s+does|lost|huh|mean\??)\b"
    r"|ما\s*فهمت(?:ش)?|مفهمتش|مش\s+فاهم|مش\s+واضح|استنى|يعني\s+ايه|ليه|ازاي|ممكن\s+تعيد"
    r")",
    re.IGNORECASE,
)

_QUIZ_FINISH_NEGATION_RE = re.compile(
    r"(?:"
    r"\b(?:not|never|haven['’]?t|hasn['’]?t|ain['’]?t|don['’]?t|do\s+not)\b.*?\b(?:finished|done|ready|submit)\b"
    r"|(?:مش|ما|لم|لا|لسه)(?:\s+(?:مش|ما))?\s*(?:خلصت(?:ش)?|انتهيت(?:ش)?|جاهز|سلم|تسلم)"
    r"|(?:خلصتش|انتهيتش|مسلمتش)"
    r")",
    re.IGNORECASE,
)

_QUIZ_FINISH_RE = re.compile(
    r"(?:"
    r"\b(?:i['’]?m\s+finished|i\s+am\s+finished|i['’]?m\s+done|i\s+am\s+done|"
    r"finished\s+drawing|done\s+drawing|submit(?:\s+(?:my\s+)?(?:quiz|drawing))?)\b"
    r"|(?:^|[\s،,!.?؟])(?:خلصت|انتهيت|جاهز|سلم)(?=$|[\s،,!.?؟])"
    r")",
    re.IGNORECASE,
)


def build_live_system_prompt(language: SessionLanguage) -> str:
    if language == "ar-EG":
        rule = (
            "LANGUAGE: Speak natural Egyptian Arabic in speech_text; "
            "keep CS terms, code, equations, and board labels in English."
        )
    else:
        rule = "LANGUAGE: Speak concise, clear English in speech_text."
    return f"{DSL_SYSTEM_PROMPT}\n\n{rule}"


def classify_user_utterance(
    text: str,
    *,
    in_branch: bool = False,
    in_quiz: bool = False,
    pointed_element: PointedContext | None = None,
) -> InterruptionTrigger:
    cleaned = text.strip()
    if in_quiz:
        if _QUIZ_FINISH_RE.search(cleaned) and not _QUIZ_FINISH_NEGATION_RE.search(cleaned):
            return "quiz_finish"
        return "quiz_hint"
    if _REDRAW_SIMPLER_RE.search(cleaned):
        return "redraw_simpler"
    if _BRANCH_REQUEST_RE.search(cleaned):
        return "branch_request"
    if _CONFUSION_RE.search(cleaned):
        return "confusion"
    if in_branch and _RETURN_PHRASES_RE.search(cleaned):
        return "return_from_branch"
    if pointed_element is not None and "?" in cleaned:
        return "confusion"
    return "general_question"


def build_turn_instruction(
    *,
    mode: SessionMode,
    trigger: InterruptionTrigger | None,
    user_text: str | None,
    objective: ObjectiveChunk,
    visual_step_index: int,
    active_canvas_ids: list[str],
    active_branch: BranchRecord | None = None,
    pointed_element: PointedContext | None = None,
    language: SessionLanguage = "en",
) -> str:
    ids_line = (
        f"Existing canvas IDs: {', '.join(active_canvas_ids)}. "
        "Reuse them with connect/highlight/annotate; do NOT re-add duplicate IDs."
        if active_canvas_ids
        else "Canvas is currently empty; create initial nodes or tables."
    )
    lang_note = (
        "Respond in Egyptian Arabic speech_text with English whiteboard labels."
        if language == "ar-EG"
        else "Respond in concise English."
    )

    lines: list[str] = [f"Mode: {mode}. {lang_note}", ids_line]
    if active_branch is not None:
        lines.append(f'Active side branch: "{active_branch.title}".')
    if pointed_element is not None:
        lines.append(
            f'Student pointed at "{pointed_element.label or pointed_element.semantic_id}" '
            f"(id={pointed_element.semantic_id}, kind={pointed_element.kind or 'element'})."
        )

    if user_text is None:
        steps = objective.visual_sequence
        if 0 <= visual_step_index < len(steps):
            lines.append(
                f"Teach visual step {visual_step_index + 1}/{len(steps)}: {steps[visual_step_index]}"
            )
        else:
            lines.append(
                f"Wrap up objective '{objective.title}' and check understanding with a brief question."
            )
        return "\n".join(lines)

    lines.append(f'Student said: "{user_text.strip()}"')
    if trigger == "quiz_hint":
        lines.append(
            "Give one short Socratic hint nudging the student toward the next step without revealing the full answer."
        )
    elif trigger == "quiz_finish":
        lines.append(
            "Acknowledge that the student is ready to submit their quiz drawing."
        )
    elif trigger == "redraw_simpler":
        lines.append(
            "Use replace_simplified to redraw the current diagram more simply with fewer nodes."
        )
    elif trigger == "branch_request":
        lines.append(
            "Use open_branch for the requested side topic, then draw a focused explanation on the branch canvas."
        )
    elif trigger == "return_from_branch":
        lines.append(
            "The side branch was just closed and the main canvas is restored. Acknowledge briefly and continue the main lesson."
        )
    elif trigger == "confusion":
        lines.append(
            "Clarify the student's confusion directly using highlight or annotate on the relevant canvas element."
        )
    else:
        lines.append(
            "Answer the student's question concisely and update or highlight the whiteboard as helpful."
        )
    return "\n".join(lines)
