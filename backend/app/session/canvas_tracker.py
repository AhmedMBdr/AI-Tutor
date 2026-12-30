from __future__ import annotations

from collections.abc import Callable, Sequence
import time
from typing import Any
import uuid

from app.models.dsl import (
    AddNodeAction,
    AddTableAction,
    Beat,
    CloseBranchAction,
    OpenBranchAction,
    RenderMermaidAction,
    ReplaceSimplifiedAction,
    ShowFigureAction,
    WhiteboardAction,
)
from app.models.session import BranchRecord, SessionMode

_ID_CREATING_ACTIONS = (
    AddNodeAction,
    AddTableAction,
    RenderMermaidAction,
    ShowFigureAction,
)


def apply_actions_to_canvas_ids(
    active_ids: list[str] | set[str],
    actions: Sequence[WhiteboardAction],
) -> None:
    """Update active canvas semantic IDs in-place for non-branch whiteboard actions."""
    for action in actions:
        if isinstance(action, _ID_CREATING_ACTIONS):
            if isinstance(active_ids, list):
                if action.id not in active_ids:
                    active_ids.append(action.id)
            else:
                active_ids.add(action.id)
        elif isinstance(action, ReplaceSimplifiedAction):
            new_ids = list(
                dict.fromkeys(
                    leaf.id
                    for leaf in action.actions
                    if isinstance(leaf, _ID_CREATING_ACTIONS)
                )
            )
            if isinstance(active_ids, list):
                active_ids[:] = new_ids
            else:
                active_ids.clear()
                active_ids.update(new_ids)


def pop_branch_state(
    *,
    branch_stack: list[BranchRecord],
    active_canvas_ids: set[str],
    closed_branch_notes: list[str],
    log_event: Callable[..., None],
) -> tuple[BranchRecord, float, str, SessionMode]:
    """Pop the top branch and restore its saved canvas IDs and board summary."""
    closed = branch_stack.pop()
    active_canvas_ids.clear()
    active_canvas_ids.update(closed.saved_canvas_ids)
    mode: SessionMode = "branch" if branch_stack else "main"
    duration_s = max(0.0, time.monotonic() - closed.opened_monotonic)
    closed_branch_notes.append(closed.title)
    log_event(
        "branch_closed",
        branch_id=closed.branch_id,
        title=closed.title,
        duration_s=round(duration_s, 3),
    )
    return closed, duration_s, closed.saved_board_summary, mode


def record_beat_canvas_state(
    *,
    beat: Beat,
    active_canvas_ids: set[str],
    branch_stack: list[BranchRecord],
    closed_branch_notes: list[str],
    board_summary: str,
    mode: SessionMode,
    log_event: Callable[..., None],
) -> tuple[dict[str, Any] | None, str, SessionMode]:
    """Apply a committed beat's actions sequentially to canvas IDs and branch stack."""
    branch_event: dict[str, Any] | None = None
    for action in beat.actions:
        if isinstance(action, OpenBranchAction):
            record = BranchRecord(
                branch_id=f"br-{uuid.uuid4().hex[:6]}",
                title=action.title,
                opened_monotonic=time.monotonic(),
                saved_canvas_ids=sorted(active_canvas_ids),
                saved_board_summary=board_summary,
            )
            branch_stack.append(record)
            active_canvas_ids.clear()
            board_summary = ""
            mode = "branch"
            log_event(
                "branch_opened",
                branch_id=record.branch_id,
                title=record.title,
                depth=len(branch_stack),
            )
            branch_event = {"event": "branch_opened", "branch": record}
        elif isinstance(action, CloseBranchAction):
            if branch_stack:
                closed, duration_s, board_summary, mode = pop_branch_state(
                    branch_stack=branch_stack,
                    active_canvas_ids=active_canvas_ids,
                    closed_branch_notes=closed_branch_notes,
                    log_event=log_event,
                )
                branch_event = {
                    "event": "branch_closed",
                    "branch": closed,
                    "duration_s": round(duration_s, 3),
                }
        else:
            apply_actions_to_canvas_ids(active_canvas_ids, (action,))
    return branch_event, board_summary, mode
