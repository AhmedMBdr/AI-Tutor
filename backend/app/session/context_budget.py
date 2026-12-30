from __future__ import annotations

from pydantic import BaseModel

from app.models.session import DialogueTurn, PointedContext
from app.prep.token_budget import estimate_tokens
from app.providers.base import ChatMessage
from app.vault.models import DiagramDescription, ObjectiveChunk

MIN_TARGET_BUDGET_TOKENS: int = 3500
MAX_ACTIVE_PROMPT_TOKENS: int = 4500
HANDOFF_THRESHOLD_RATIO: float = 0.75
MAX_ROLLING_TURNS: int = 8

MAX_PROFILE_TOKENS: int = 400
MAX_OBJECTIVE_TOKENS: int = 1350
MAX_BOARD_TOKENS: int = 300
MAX_SUMMARY_TOKENS: int = 350


class PromptBudgetReport(BaseModel):
    messages: list[ChatMessage]
    system_tokens: int
    profile_tokens: int
    objective_tokens: int
    board_tokens: int
    summary_tokens: int
    dialogue_tokens: int
    instruction_tokens: int
    pre_trim_total_tokens: int
    total_tokens: int
    should_handoff: bool
    evicted_turns: int = 0
    budget_max: int = MAX_ACTIVE_PROMPT_TOKENS
    handoff_threshold: int


def _trim_to_tokens(text: str, max_tokens: int) -> str:
    cleaned = text.strip()
    if not cleaned or max_tokens <= 0:
        return ""
    if estimate_tokens(cleaned) <= max_tokens:
        return cleaned

    lo, hi = 0, len(cleaned)
    best = ""
    while lo <= hi:
        mid = (lo + hi) // 2
        candidate = cleaned[:mid].rstrip()
        if mid < len(cleaned):
            last_space = candidate.rfind(" ")
            if last_space > mid // 2:
                candidate = candidate[:last_space].rstrip()
            candidate = f"{candidate}..." if candidate else ""
        if estimate_tokens(candidate) <= max_tokens:
            best = candidate
            lo = mid + 1
        else:
            hi = mid - 1
    return best


def _format_objective_with_diagrams(
    objective: ObjectiveChunk,
    diagrams: list[DiagramDescription],
) -> str:
    parts: list[str] = [f"## Objective {objective.number}: {objective.title}"]

    prereqs = [p.strip() for p in objective.prerequisites if p.strip()]
    if prereqs:
        parts.append(f"Prerequisites: {', '.join(prereqs)}")
    if objective.why_it_matters.strip():
        parts.append(f"### Why it matters\n{objective.why_it_matters.strip()}")
    if objective.intuition.strip():
        parts.append(f"### Intuition\n{objective.intuition.strip()}")
    if objective.concepts_md.strip():
        parts.append(objective.concepts_md.strip())
    if objective.worked_example.strip():
        parts.append(f"### Worked Example\n{objective.worked_example.strip()}")

    if objective.teaching_steps:
        step_lines: list[str] = []
        for i, step in enumerate(objective.teaching_steps, 1):
            segments: list[str] = []
            if step.goal.strip():
                segments.append(f"GOAL {step.goal.strip()}")
            if step.draw.strip():
                segments.append(f"DRAW {step.draw.strip()}")
            if step.say.strip():
                segments.append(f"SAY {step.say.strip()}")
            if segments:
                step_lines.append(f"{i}. {' | '.join(segments)}")
        if step_lines:
            parts.append("### Teaching Steps\n" + "\n".join(step_lines))
    elif objective.visual_sequence:
        steps = "\n".join(
            f"{i}. {step.strip()}"
            for i, step in enumerate(objective.visual_sequence, 1)
            if step.strip()
        )
        if steps:
            parts.append(f"### Visual Sequence\n{steps}")

    if objective.code_and_equations:
        code_block = "\n".join(c.strip() for c in objective.code_and_equations if c.strip())
        if code_block:
            parts.append(f"### Code & Equations\n{code_block}")

    ref_set = {ref.strip() for ref in objective.diagram_refs if ref.strip()}
    page_set = set(objective.source_pages)
    if ref_set or page_set:
        matched = [
            d
            for d in diagrams
            if (d.diagram_id in ref_set or d.filename in ref_set)
            or (d.page_number is not None and d.page_number in page_set)
        ]
        if matched:
            diag_lines: list[str] = ["### Referenced Diagrams"]
            for diag in matched:
                label = diag.caption or diag.filename
                summary = diag.summary.strip()
                if summary:
                    line = f"- {diag.diagram_id} ({label}): {summary}"
                else:
                    page_note = f", p.{diag.page_number}" if diag.page_number is not None else ""
                    line = f"- {diag.diagram_id} ({label}{page_note}): Lecture figure available via show_figure."
                if diag.components:
                    line += f" Components: {', '.join(diag.components)}."
                if diag.relationships:
                    line += f" Links: {'; '.join(diag.relationships)}."
                diag_lines.append(line.strip())
            parts.append("\n".join(diag_lines))

    misconceptions = [m.strip() for m in objective.misconceptions if m.strip()]
    if misconceptions:
        parts.append(
            "### Common Misconceptions\n"
            + "\n".join(f"- {m}" for m in misconceptions)
        )

    exam_focus = [item.strip() for item in objective.exam_focus if item.strip()]
    if exam_focus:
        parts.append(
            "### Exam Focus\n"
            + "\n".join(f"- {item}" for item in exam_focus)
        )

    return "\n\n".join(parts)


def _format_board_context(
    board_summary: str,
    pointed_element: PointedContext | None,
    max_tokens: int = MAX_BOARD_TOKENS,
) -> str:
    pointer_line = ""
    if pointed_element is not None:
        label = pointed_element.label or pointed_element.semantic_id
        kind = pointed_element.kind or "element"
        pointer_line = (
            f'[Student is pointing at: "{label}" '
            f"(id={pointed_element.semantic_id}, kind={kind})]"
        )

    cleaned_board = board_summary.strip()
    if not cleaned_board and not pointer_line:
        return ""

    if not pointer_line:
        return _trim_to_tokens(f"## Current Board\n{cleaned_board}", max_tokens)

    pointer_tokens = estimate_tokens(pointer_line)
    if pointer_tokens >= max_tokens:
        return _trim_to_tokens(pointer_line, max_tokens)

    if not cleaned_board:
        return _trim_to_tokens(f"## Current Board\n{pointer_line}", max_tokens)

    header = "## Current Board\n"
    reserved = estimate_tokens(header) + pointer_tokens + 2
    remaining = max(0, max_tokens - reserved)
    trimmed_board = _trim_to_tokens(cleaned_board, remaining) if remaining > 0 else ""
    combined = f"{header}{trimmed_board}\n{pointer_line}" if trimmed_board else f"{header}{pointer_line}"
    if estimate_tokens(combined) > max_tokens:
        return _trim_to_tokens(f"{trimmed_board}\n{pointer_line}".strip(), max_tokens)
    return combined


def _build_messages(
    system_prompt: str,
    context_sections: list[str],
    kept_turns: list[DialogueTurn],
    turn_instruction: str,
) -> list[ChatMessage]:
    messages: list[ChatMessage] = [ChatMessage(role="system", content=system_prompt)]
    context_body = "\n\n".join(section for section in context_sections if section.strip())
    if context_body:
        messages.append(ChatMessage(role="user", content=context_body))
    for turn in kept_turns:
        messages.append(ChatMessage(role=turn.role, content=turn.text))
    messages.append(ChatMessage(role="user", content=turn_instruction))
    return messages


def assemble_live_prompt(
    *,
    system_prompt: str,
    learning_profile_md: str,
    objective: ObjectiveChunk,
    diagrams: list[DiagramDescription],
    board_summary: str,
    pointed_element: PointedContext | None,
    compressed_summary: str,
    rolling_turns: list[DialogueTurn],
    turn_instruction: str,
    budget_max: int = MAX_ACTIVE_PROMPT_TOKENS,
    handoff_ratio: float = HANDOFF_THRESHOLD_RATIO,
) -> PromptBudgetReport:
    system_text = system_prompt.strip()
    system_tokens = estimate_tokens(system_text)

    profile_text = (
        _trim_to_tokens(f"## Learning Profile\n{learning_profile_md.strip()}", MAX_PROFILE_TOKENS)
        if learning_profile_md.strip()
        else ""
    )
    profile_tokens = estimate_tokens(profile_text)

    objective_raw = _format_objective_with_diagrams(objective, diagrams)
    objective_text = _trim_to_tokens(objective_raw, MAX_OBJECTIVE_TOKENS)
    objective_tokens = estimate_tokens(objective_text)

    board_text = _format_board_context(board_summary, pointed_element, MAX_BOARD_TOKENS)
    board_tokens = estimate_tokens(board_text)

    summary_text = (
        f"## Prior Session Summary\n{compressed_summary.strip()}"
        if compressed_summary.strip()
        else ""
    )
    summary_tokens = estimate_tokens(summary_text)

    windowed_turns = list(rolling_turns[-MAX_ROLLING_TURNS:])
    instruction_text = turn_instruction.strip()
    instruction_tokens = estimate_tokens(instruction_text)

    # Keep the volatile board summary and pointer in the trailing user message
    # so messages[0] and messages[1] stay byte-identical across turns for KV-cache reuse.
    final_user_text = "\n\n".join(part for part in (board_text, instruction_text) if part.strip())
    pre_messages = _build_messages(
        system_text,
        [profile_text, objective_text, summary_text],
        windowed_turns,
        final_user_text,
    )
    pre_trim_total = sum(estimate_tokens(m.content) for m in pre_messages)
    handoff_threshold = int(budget_max * handoff_ratio)
    should_handoff = pre_trim_total >= handoff_threshold

    kept_turns = list(windowed_turns)
    evicted = 0
    messages = pre_messages
    total_tokens = pre_trim_total

    while kept_turns and total_tokens > budget_max:
        kept_turns.pop(0)
        evicted += 1
        messages = _build_messages(
            system_text,
            [profile_text, objective_text, summary_text],
            kept_turns,
            final_user_text,
        )
        total_tokens = sum(estimate_tokens(m.content) for m in messages)

    if total_tokens > budget_max and summary_text:
        overflow = total_tokens - budget_max
        target_summary = max(0, summary_tokens - overflow - 4)
        summary_text = _trim_to_tokens(summary_text, target_summary)
        summary_tokens = estimate_tokens(summary_text)
        messages = _build_messages(
            system_text,
            [profile_text, objective_text, summary_text],
            kept_turns,
            final_user_text,
        )
        total_tokens = sum(estimate_tokens(m.content) for m in messages)

    if total_tokens > budget_max:
        overflow = total_tokens - budget_max
        target_instr = max(16, instruction_tokens - overflow - 4)
        instruction_text = _trim_to_tokens(instruction_text, target_instr)
        instruction_tokens = estimate_tokens(instruction_text)
        final_user_text = "\n\n".join(part for part in (board_text, instruction_text) if part.strip())
        messages = _build_messages(
            system_text,
            [profile_text, objective_text, summary_text],
            kept_turns,
            final_user_text,
        )
        total_tokens = sum(estimate_tokens(m.content) for m in messages)

    dialogue_tokens = sum(estimate_tokens(t.text) for t in kept_turns)

    return PromptBudgetReport(
        messages=messages,
        system_tokens=system_tokens,
        profile_tokens=profile_tokens,
        objective_tokens=objective_tokens,
        board_tokens=board_tokens,
        summary_tokens=summary_tokens,
        dialogue_tokens=dialogue_tokens,
        instruction_tokens=instruction_tokens,
        pre_trim_total_tokens=pre_trim_total,
        total_tokens=total_tokens,
        should_handoff=should_handoff,
        evicted_turns=evicted,
        budget_max=budget_max,
        handoff_threshold=handoff_threshold,
    )


def compact_dialogue_deterministically(
    prior_summary: str,
    evicted_turns: list[DialogueTurn],
    closed_branches: list[str] | None = None,
    max_tokens: int = MAX_SUMMARY_TOKENS,
) -> str:
    bullets: list[str] = []

    if prior_summary.strip():
        for line in prior_summary.strip().splitlines():
            cleaned = line.strip()
            if cleaned:
                bullets.append(cleaned if cleaned.startswith("-") else f"- {cleaned}")

    for turn in evicted_turns:
        snippet = " ".join(turn.text.split())
        if len(snippet) > 160:
            snippet = snippet[:157].rstrip() + "..."
        prefix = "Student" if turn.role == "user" else "Tutor"
        bullets.append(f"- {prefix}: {snippet}")

    for branch_note in closed_branches or []:
        cleaned_note = " ".join(branch_note.split())
        if cleaned_note:
            bullets.append(f"- Side branch covered: {cleaned_note}")

    if not bullets:
        return ""

    # Keep the newest bullets when compacting to fit within max_tokens.
    selected: list[str] = []
    for item in reversed(bullets):
        candidate = "\n".join(reversed(selected + [item]))
        if estimate_tokens(candidate) <= max_tokens:
            selected.append(item)
        else:
            break

    if not selected:
        return _trim_to_tokens(bullets[-1], max_tokens)

    return "\n".join(reversed(selected))
