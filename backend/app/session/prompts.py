from __future__ import annotations

import re

from app.prompts import load_prompt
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
    r"not\s+clear|doesn'?t\s+make\s+sense|lost|huh)\b"
    r"|ما\s*فهمت(?:ش)?|مفهمتش|مش\s+فاهم|مش\s+واضح|استنى|ممكن\s+تعيد"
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
        rule = "LANGUAGE: Speak clear, simple English in speech_text."
    return f"{load_prompt('live_system')}\n\n{rule}"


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
    quiz_prompt: str | None = None,
) -> str:
    is_quiz_turn = trigger == "quiz_hint" or mode == "quiz"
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

    lines: list[str] = [f"Mode: {mode}. {lang_note}"]
    if not is_quiz_turn:
        lines.append(ids_line)
    if active_branch is not None:
        lines.append(f'Active side branch: "{active_branch.title}".')
    if pointed_element is not None:
        lines.append(
            f'Student pointed at "{pointed_element.label or pointed_element.semantic_id}" '
            f"(id={pointed_element.semantic_id}, kind={pointed_element.kind or 'element'})."
        )

    if user_text is None:
        wrap_up = (
            f"All steps are done for '{objective.title}'. In 2-3 beats: recap the idea in one sentence, "
            "warn about one common misconception, then ask the student one short question to check understanding. "
            "Do not start the quiz."
        )
        if objective.teaching_steps:
            steps = objective.teaching_steps
            if 0 <= visual_step_index < len(steps):
                step = steps[visual_step_index]
                if visual_step_index == 0:
                    prev_line = (
                        "PREVIOUS STEP: none. This is the first step: "
                        "give why it matters and the intuition in one beat, then draw."
                    )
                else:
                    prev = steps[visual_step_index - 1]
                    prev_line = f"PREVIOUS STEP: {prev.goal or prev.draw}"
                lines.append(
                    f"Step {visual_step_index + 1}/{len(steps)}.\n"
                    f"GOAL: {step.goal}\n"
                    f"DRAW: {step.draw}\n"
                    f"SAY: {step.say}\n"
                    f"{prev_line}"
                )
            else:
                lines.append(wrap_up)
        else:
            visual_steps = objective.visual_sequence
            if 0 <= visual_step_index < len(visual_steps):
                lines.append(
                    f"Step {visual_step_index + 1}/{len(visual_steps)}. "
                    f"DRAW: {visual_steps[visual_step_index]}. "
                    "Explain why this step matters before drawing it."
                )
            else:
                lines.append(wrap_up)
        return "\n".join(lines)

    lines.append(f'Student said: "{user_text.strip()}"')
    if trigger == "quiz_hint":
        active_prompt = (quiz_prompt or objective.quiz_prompt).strip()
        if active_prompt:
            lines.append(f'Active quiz question: "{active_prompt}"')
        lines.append(
            "Emit speech-only hint beat(s) with actions: [] (do not modify the whiteboard). "
            "Give one short Socratic hint nudging the student toward the next step "
            "without revealing the full answer. NEVER reveal the correct answer, option letter, or final solution."
        )
    elif trigger == "quiz_finish":
        lines.append(
            "Acknowledge that the student is ready to submit their quiz drawing."
        )
    elif trigger == "redraw_simpler":
        lines.append(
            "Use replace_simplified to redraw the current idea with at most 4 nodes and plain labels. "
            "Narrate the simpler picture."
        )
    elif trigger == "branch_request":
        lines.append(
            "Use open_branch with a short title for the requested side topic, "
            "then explain it on the fresh branch canvas in 2-3 beats. "
            "Do not continue the main lesson in this turn."
        )
    elif trigger == "return_from_branch":
        lines.append(
            "The side branch is closed and the main board is restored. "
            "In one beat, link what the branch explained to the main lesson, then continue."
        )
    elif trigger == "confusion":
        lines.append(
            "The student is confused. Re-explain the most recent idea a different way: "
            "simpler words, one analogy, and one concrete value on the board. "
            "Highlight the related id. End by asking whether that helped."
        )
    else:
        lines.append(
            "Answer the student's question directly in 1-3 beats and tie it to the current step. "
            "If a board id is relevant, highlight or annotate it. End by saying you will continue the lesson."
        )
    if pointed_element is not None:
        lines.append("Focus your answer on that element.")
    return "\n".join(lines)
