from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import logging
import time
from typing import Any, Literal
from urllib.parse import quote
import uuid

from app.config import SettingsStore
from app.models.dsl import Beat
from app.models.session import (
    BranchRecord,
    DialogueTurn,
    FigureRef,
    HandoffReason,
    InterruptionTrigger,
    PointedContext,
    SessionHandoffMeta,
    SessionLanguage,
    SessionMode,
    SessionStateSnapshot,
)
from app.session.canvas_tracker import pop_branch_state, record_beat_canvas_state
from app.session.context_budget import (
    HANDOFF_THRESHOLD_RATIO,
    MAX_ACTIVE_PROMPT_TOKENS,
    PromptBudgetReport,
    assemble_live_prompt,
    compact_dialogue_deterministically,
)
from app.session.prompts import (
    build_live_system_prompt,
    build_turn_instruction,
    classify_user_utterance,
)
from app.session.quiz_manager import QuizManager
from app.vault.manager import (
    VaultError,
    VaultManager,
    VaultNotFoundError,
    dump_frontmatter,
    parse_frontmatter,
    slugify,
)
from app.vault.models import DiagramDescription, LectureDetail, ObjectiveChunk

logger = logging.getLogger(__name__)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _new_session_id(lecture_slug: str) -> str:
    date_part = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    slug_short = slugify(lecture_slug, max_len=24)
    return f"{date_part}-{slug_short}-{uuid.uuid4().hex[:6]}"


@dataclass(frozen=True)
class PreparedTurnContext:
    turn_kind: Literal["start_objective", "next_beat", "user_turn"]
    trigger: InterruptionTrigger | None
    user_text: str | None
    pointed_element: PointedContext | None
    budget_report: PromptBudgetReport
    handoff_written: SessionHandoffMeta | None
    immediate_branch_closed: BranchRecord | None
    advances_visual_step: bool
    existing_canvas_ids: list[str]
    branch_depth: int


class SessionOrchestrator:
    def __init__(
        self,
        *,
        vault: VaultManager,
        lecture: LectureDetail,
        session_id: str,
        language: SessionLanguage = "en",
        objective_index: int = 0,
        completed_objective_numbers: list[int] | None = None,
        visual_step_index: int = 0,
        compressed_summary: str = "",
        active_canvas_ids: list[str] | None = None,
        board_summary: str = "",
        last_handoff_filename: str | None = None,
        last_board_filename: str | None = None,
        prior_session_ids: list[str] | None = None,
        restored_board_scene: dict[str, Any] | None = None,
        log_start_event: bool = True,
    ) -> None:
        if not lecture.objectives:
            raise ValueError(f"Lecture {lecture.index.slug!r} has no objectives.")
        if not (0 <= objective_index < len(lecture.objectives)):
            raise IndexError(
                f"objective_index {objective_index} out of range for lecture {lecture.index.slug!r}"
            )

        self.vault = vault
        self.lecture = lecture
        self.session_id = session_id
        self.language: SessionLanguage = language
        self.current_objective_index = objective_index
        self.completed_objective_numbers: list[int] = sorted(
            set(completed_objective_numbers or [])
        )
        self.visual_step_index = max(0, visual_step_index)
        self.mode: SessionMode = "main"
        self.active_canvas_ids: set[str] = set(active_canvas_ids or [])
        self.board_summary: str = board_summary
        self.branch_stack: list[BranchRecord] = []
        self.rolling_turns: list[DialogueTurn] = []
        self.compressed_summary: str = compressed_summary
        self.closed_branch_notes: list[str] = []
        self.last_prompt_tokens: int = 0
        self.last_handoff_filename: str | None = last_handoff_filename
        self.last_board_filename: str | None = last_board_filename
        self.prior_session_ids: list[str] = list(dict.fromkeys(prior_session_ids or []))
        self.restored_board_scene: dict[str, Any] | None = restored_board_scene
        self.quiz_manager = QuizManager(vault, lecture.index.slug)
        self._handoff_seq: int = 0
        self._board_seq: int = 0
        self._turn_seq: int = 0

        if log_start_event:
            self._log_event(
                "session_started",
                lecture_slug=self.lecture.index.slug,
                language=self.language,
                objective_number=self.current_objective.number,
            )

    @property
    def current_objective(self) -> ObjectiveChunk:
        return self.lecture.objectives[self.current_objective_index]

    @property
    def active_branch(self) -> BranchRecord | None:
        return self.branch_stack[-1] if self.branch_stack else None

    @property
    def current_turn_seq(self) -> int:
        return self._turn_seq

    def next_turn_seq(self) -> int:
        self._turn_seq += 1
        return self._turn_seq

    def reload_diagrams(self, diagrams: list[DiagramDescription]) -> None:
        self.lecture = self.lecture.model_copy(update={"diagrams": list(diagrams)})

    def _log_event(self, event_name: str, **fields: Any) -> None:
        payload = {
            "event": event_name,
            "timestamp": _utc_now_iso(),
            "session_id": self.session_id,
            **fields,
        }
        self.vault.append_telemetry_event(self.session_id, payload)

    def snapshot(self) -> SessionStateSnapshot:
        obj = self.current_objective
        slug_q = quote(self.lecture.index.slug, safe="")
        lecture_figures = [
            FigureRef(
                diagram_id=d.diagram_id,
                filename=d.filename,
                asset_url=f"/api/lectures/{slug_q}/assets/{quote(d.filename, safe='')}",
                caption=d.caption,
                page_number=d.page_number,
            )
            for d in self.lecture.diagrams
        ]
        return SessionStateSnapshot(
            session_id=self.session_id,
            lecture_slug=self.lecture.index.slug,
            lecture_title=self.lecture.index.title,
            language=self.language,
            mode=self.mode,
            current_objective_index=self.current_objective_index,
            current_objective_number=obj.number,
            current_objective_title=obj.title,
            total_objectives=len(self.lecture.objectives),
            completed_objective_numbers=list(self.completed_objective_numbers),
            visual_step_index=self.visual_step_index,
            total_visual_steps=len(obj.visual_sequence),
            active_branch=self.active_branch,
            branch_depth=len(self.branch_stack),
            active_canvas_ids=sorted(self.active_canvas_ids),
            board_summary=self.board_summary,
            compressed_summary=self.compressed_summary,
            rolling_turn_count=len(self.rolling_turns),
            last_prompt_tokens=self.last_prompt_tokens,
            last_handoff_filename=self.last_handoff_filename,
            last_board_filename=self.last_board_filename,
            prior_session_ids=list(self.prior_session_ids),
            active_quiz_item_id=(q.item_id if self.mode == "quiz" and (q := self.quiz_manager.current_item()) else None),
            restored_board_scene=self.restored_board_scene,
            objectives=list(self.lecture.index.objectives),
            lecture_figures=lecture_figures,
        )

    def sync_board_summary(self, board_summary: str) -> None:
        self.board_summary = board_summary.strip()

    def save_board_for_quiz(self, board_scene: dict[str, Any] | None) -> str | None:
        return None if not isinstance(board_scene, dict) else self._save_board_scene(board_scene, objective_number=self.current_objective.number)

    def log_quiz_event(self, event_name: str, **fields: Any) -> None:
        self._log_event(event_name, **fields)

    def _save_board_scene(
        self,
        board_scene: dict[str, Any],
        *,
        objective_number: int,
    ) -> str:
        self._board_seq += 1
        filename = f"{self.session_id}-obj{objective_number:02d}-b{self._board_seq:02d}.excalidraw"
        self.vault.write_board(filename, board_scene)
        self.last_board_filename = filename
        return filename

    def _write_handoff(
        self,
        reason: HandoffReason,
        *,
        token_count: int = 0,
    ) -> SessionHandoffMeta:
        self._handoff_seq += 1
        filename = f"{self.session_id}-h{self._handoff_seq:02d}-{reason}.md"
        obj = self.current_objective
        meta = SessionHandoffMeta(
            session_id=self.session_id,
            lecture_slug=self.lecture.index.slug,
            lecture_title=self.lecture.index.title,
            language=self.language,
            current_objective_index=self.current_objective_index,
            current_objective_number=obj.number,
            completed_objective_numbers=list(self.completed_objective_numbers),
            visual_step_index=self.visual_step_index,
            mode=self.mode,
            reason=reason,
            handoff_filename=filename,
            board_filename=self.last_board_filename,
            active_canvas_ids=sorted(self.active_canvas_ids),
            board_summary=self.board_summary,
            compressed_summary=self.compressed_summary,
            token_count=token_count,
            prior_session_ids=list(self.prior_session_ids),
        )
        body_lines = [
            f"# Session Handoff — {self.lecture.index.title}",
            "",
            f"- **Session:** `{self.session_id}`",
            f"- **Reason:** `{reason}`",
            f"- **Objective:** {obj.number}. {obj.title} (step {self.visual_step_index}/{len(obj.visual_sequence)})",
            f"- **Language:** `{self.language}`",
            "",
            "## Compressed Dialogue Summary",
            "",
            self.compressed_summary.strip() or "_No prior dialogue compacted yet._",
        ]
        if self.board_summary:
            body_lines.extend(["", "## Board Summary", "", self.board_summary])
        content = dump_frontmatter(meta.model_dump(mode="json"), "\n".join(body_lines))
        self.vault.write_session_handoff(filename, content)
        self.last_handoff_filename = filename
        self._log_event(
            "handoff_written",
            reason=reason,
            handoff_filename=filename,
            token_count=token_count,
            objective_number=obj.number,
        )
        return meta

    def _compact_for_handoff(self, keep_recent: int = 2) -> None:
        if keep_recent <= 0:
            evicted = list(self.rolling_turns)
            kept: list[DialogueTurn] = []
        elif len(self.rolling_turns) > keep_recent:
            evicted = self.rolling_turns[:-keep_recent]
            kept = self.rolling_turns[-keep_recent:]
        else:
            evicted = []
            kept = list(self.rolling_turns)
        self.compressed_summary = compact_dialogue_deterministically(
            self.compressed_summary,
            evicted,
            self.closed_branch_notes,
        )
        self.closed_branch_notes.clear()
        self.rolling_turns = kept

    def _assemble_with_auto_handoff(
        self,
        *,
        turn_instruction: str,
        pointed_element: PointedContext | None,
    ) -> tuple[PromptBudgetReport, SessionHandoffMeta | None]:
        profile_md = self.vault.read_learning_profile()
        system_prompt = build_live_system_prompt(self.language)

        def _build_report() -> PromptBudgetReport:
            return assemble_live_prompt(
                system_prompt=system_prompt,
                learning_profile_md=profile_md,
                objective=self.current_objective,
                diagrams=self.lecture.diagrams,
                board_summary=self.board_summary,
                pointed_element=pointed_element,
                compressed_summary=self.compressed_summary,
                rolling_turns=self.rolling_turns,
                turn_instruction=turn_instruction,
                budget_max=MAX_ACTIVE_PROMPT_TOKENS,
                handoff_ratio=HANDOFF_THRESHOLD_RATIO,
            )

        report = _build_report()
        handoff_meta: SessionHandoffMeta | None = None
        if report.should_handoff:
            self._compact_for_handoff(keep_recent=2)
            handoff_meta = self._write_handoff(
                "context_budget_75pct",
                token_count=report.pre_trim_total_tokens,
            )
            report = _build_report()
        self.last_prompt_tokens = report.total_tokens
        return report, handoff_meta

    def set_language(self, language: SessionLanguage) -> SessionHandoffMeta:
        self.language = language
        return self._write_handoff("language_switch", token_count=self.last_prompt_tokens)

    def _prepare_turn(
        self,
        *,
        turn_kind: Literal["start_objective", "next_beat", "user_turn"],
        trigger: InterruptionTrigger | None = None,
        user_text: str | None = None,
        pointed_element: PointedContext | None = None,
        quiz_prompt: str | None = None,
        fallback_handoff: SessionHandoffMeta | None = None,
        immediate_branch_closed: BranchRecord | None = None,
        advances_visual_step: bool = True,
    ) -> PreparedTurnContext:
        instruction = build_turn_instruction(
            mode=self.mode,
            trigger=trigger,
            user_text=user_text,
            objective=self.current_objective,
            visual_step_index=self.visual_step_index,
            active_canvas_ids=sorted(self.active_canvas_ids),
            active_branch=self.active_branch,
            pointed_element=pointed_element,
            language=self.language,
            quiz_prompt=quiz_prompt,
        )
        report, budget_handoff = self._assemble_with_auto_handoff(
            turn_instruction=instruction,
            pointed_element=pointed_element,
        )
        return PreparedTurnContext(
            turn_kind=turn_kind,
            trigger=trigger,
            user_text=user_text,
            pointed_element=pointed_element,
            budget_report=report,
            handoff_written=budget_handoff or fallback_handoff,
            immediate_branch_closed=immediate_branch_closed,
            advances_visual_step=advances_visual_step,
            existing_canvas_ids=sorted(self.active_canvas_ids),
            branch_depth=len(self.branch_stack),
        )

    def prepare_start_objective(
        self,
        objective_index: int | None = None,
        board_scene: dict[str, Any] | None = None,
    ) -> PreparedTurnContext:
        if self.mode == "quiz" or self.quiz_manager.active is not None:
            self.quiz_manager.close_quiz()
            self.mode = "main"
        transition_handoff: SessionHandoffMeta | None = None
        if objective_index is not None and objective_index != self.current_objective_index:
            if not (0 <= objective_index < len(self.lecture.objectives)):
                raise IndexError(
                    f"objective_index {objective_index} out of range for lecture {self.lecture.index.slug!r}"
                )
            prev_obj = self.current_objective
            if prev_obj.number not in self.completed_objective_numbers:
                self.completed_objective_numbers.append(prev_obj.number)
                self.completed_objective_numbers.sort()
            if board_scene is not None:
                self._save_board_scene(board_scene, objective_number=prev_obj.number)
            if self.rolling_turns or self.closed_branch_notes:
                self._compact_for_handoff(keep_recent=0)
            self.current_objective_index = objective_index
            self.visual_step_index = 0
            self.active_canvas_ids.clear()
            self.board_summary = ""
            self.branch_stack.clear()
            self.mode = "main"
            self.restored_board_scene = None
            transition_handoff = self._write_handoff(
                "objective_transition",
                token_count=self.last_prompt_tokens,
            )
        return self._prepare_turn(
            turn_kind="start_objective",
            fallback_handoff=transition_handoff,
            advances_visual_step=True,
        )

    def prepare_next_beat(self) -> PreparedTurnContext:
        return self._prepare_turn(turn_kind="next_beat", advances_visual_step=True)

    def _pop_branch(self) -> tuple[BranchRecord, float]:
        closed, duration_s, self.board_summary, self.mode = pop_branch_state(
            branch_stack=self.branch_stack,
            active_canvas_ids=self.active_canvas_ids,
            closed_branch_notes=self.closed_branch_notes,
            log_event=self._log_event,
        )
        return closed, duration_s

    def prepare_user_turn(
        self,
        user_text: str,
        pointed_element: PointedContext | None = None,
        *,
        source: Literal["text", "voice"] = "text",
    ) -> PreparedTurnContext:
        trigger = classify_user_utterance(
            user_text,
            in_branch=bool(self.branch_stack),
            in_quiz=self.mode == "quiz",
            pointed_element=pointed_element,
        )
        self._log_event(
            "interruption",
            source=source,
            trigger=trigger,
            in_branch=bool(self.branch_stack),
            pointed_id=pointed_element.semantic_id if pointed_element else None,
        )
        immediate_closed: BranchRecord | None = None
        if trigger == "return_from_branch" and self.branch_stack:
            immediate_closed, _ = self._pop_branch()
        return self._prepare_turn(
            turn_kind="user_turn",
            trigger=trigger,
            user_text=user_text,
            pointed_element=pointed_element,
            quiz_prompt=(q.prompt if (q := self.quiz_manager.current_item()) else None),
            immediate_branch_closed=immediate_closed,
            advances_visual_step=False,
        )

    def record_committed_beat(self, beat: Beat) -> dict[str, Any] | None:
        branch_event, self.board_summary, self.mode = record_beat_canvas_state(
            beat=beat,
            active_canvas_ids=self.active_canvas_ids,
            branch_stack=self.branch_stack,
            closed_branch_notes=self.closed_branch_notes,
            board_summary=self.board_summary,
            mode=self.mode,
            log_event=self._log_event,
        )
        return branch_event

    def finalize_committed_turn(
        self,
        prepared: PreparedTurnContext,
        committed_beats: list[Beat],
    ) -> bool:
        if not committed_beats:
            return False

        if prepared.user_text:
            self.rolling_turns.append(
                DialogueTurn(
                    role="user",
                    text=prepared.user_text,
                    trigger=prepared.trigger,
                    pointed_element=prepared.pointed_element,
                )
            )
        assistant_text = " ".join(b.speech_text.strip() for b in committed_beats if b.speech_text.strip())
        if assistant_text:
            self.rolling_turns.append(DialogueTurn(role="assistant", text=assistant_text))
        if self.mode == "quiz":
            return False

        total_steps = len(self.current_objective.visual_sequence)
        if prepared.advances_visual_step and not self.branch_stack:
            if total_steps > 0:
                self.visual_step_index = min(total_steps, self.visual_step_index + 1)
            else:
                self.visual_step_index += 1

        objective_complete = (
            not self.branch_stack
            and total_steps > 0
            and self.visual_step_index >= total_steps
        )
        if objective_complete and self.mode != "objective_complete":
            self.mode = "objective_complete"
            if self.current_objective.number not in self.completed_objective_numbers:
                self.completed_objective_numbers.append(self.current_objective.number)
                self.completed_objective_numbers.sort()
            self._log_event(
                "objective_completed",
                objective_number=self.current_objective.number,
                objective_title=self.current_objective.title,
            )
        return objective_complete

    def end_session(
        self,
        board_scene: dict[str, Any] | None = None,
        *,
        reason: HandoffReason = "session_end",
    ) -> SessionHandoffMeta:
        if board_scene is not None:
            self._save_board_scene(
                board_scene,
                objective_number=self.current_objective.number,
            )
        if self.rolling_turns or self.closed_branch_notes:
            self._compact_for_handoff(keep_recent=0)
        self.mode = "ended"
        handoff = self._write_handoff(reason, token_count=self.last_prompt_tokens)
        self._log_event(
            "session_ended",
            handoff_filename=handoff.handoff_filename,
            completed_objectives=list(self.completed_objective_numbers),
        )
        return handoff


class SessionRegistry:
    def __init__(self, settings_store: SettingsStore) -> None:
        self.settings_store = settings_store
        self._sessions: dict[str, SessionOrchestrator] = {}

    def _vault(self) -> VaultManager:
        return VaultManager(self.settings_store.current.obsidian_vault_path)

    def create_session(
        self,
        lecture_slug: str,
        *,
        language: SessionLanguage | None = None,
        objective_index: int = 0,
    ) -> SessionOrchestrator:
        vault = self._vault()
        lecture = vault.read_lecture_detail(lecture_slug)
        resolved_lang: SessionLanguage = language or self.settings_store.current.default_language
        session_id = _new_session_id(lecture_slug)
        orchestrator = SessionOrchestrator(
            vault=vault,
            lecture=lecture,
            session_id=session_id,
            language=resolved_lang,
            objective_index=objective_index,
        )
        self._sessions[session_id] = orchestrator
        return orchestrator

    def get_session(self, session_id: str) -> SessionOrchestrator:
        if session_id not in self._sessions:
            raise KeyError(f"Session not found: {session_id}")
        return self._sessions[session_id]

    def list_handoffs(self) -> list[SessionHandoffMeta]:
        vault = self._vault()
        items: list[SessionHandoffMeta] = []
        for filename in vault.list_session_handoffs():
            try:
                raw = vault.read_session_handoff(filename)
                fm, _ = parse_frontmatter(raw)
                fm.setdefault("handoff_filename", filename)
                items.append(SessionHandoffMeta.model_validate(fm))
            except Exception:
                continue
        return items

    def resume_from_handoff(
        self,
        handoff_filename: str,
        *,
        override_language: SessionLanguage | None = None,
    ) -> SessionOrchestrator:
        vault = self._vault()
        raw = vault.read_session_handoff(handoff_filename)
        fm, _ = parse_frontmatter(raw)
        fm.setdefault("handoff_filename", handoff_filename)
        meta = SessionHandoffMeta.model_validate(fm)
        lecture = vault.read_lecture_detail(meta.lecture_slug)

        restored_scene: dict[str, Any] | None = None
        if meta.board_filename:
            try:
                restored_scene = vault.read_board(meta.board_filename)
            except VaultNotFoundError:
                restored_scene = None
            except (VaultError, ValueError, OSError) as exc:
                logger.warning("Could not restore board %s: %s", meta.board_filename, exc)
                restored_scene = None

        orchestrator = SessionOrchestrator(
            vault=vault,
            lecture=lecture,
            session_id=_new_session_id(meta.lecture_slug),
            language=override_language or meta.language,
            objective_index=meta.current_objective_index,
            completed_objective_numbers=meta.completed_objective_numbers,
            visual_step_index=meta.visual_step_index,
            compressed_summary=meta.compressed_summary,
            active_canvas_ids=meta.active_canvas_ids,
            board_summary=meta.board_summary,
            last_handoff_filename=handoff_filename,
            last_board_filename=meta.board_filename,
            prior_session_ids=(
                [*meta.prior_session_ids, meta.session_id]
                if meta.reason == "language_switch"
                else []
            ),
            restored_board_scene=restored_scene,
        )
        self._sessions[orchestrator.session_id] = orchestrator
        return orchestrator

    def end_session(
        self,
        session_id: str,
        *,
        board_scene: dict[str, Any] | None = None,
        reason: HandoffReason = "session_end",
    ) -> SessionHandoffMeta:
        orchestrator = self.get_session(session_id)
        handoff = orchestrator.end_session(board_scene=board_scene, reason=reason)
        self._sessions.pop(session_id, None)
        return handoff

    async def aclose(self) -> None:
        self._sessions.clear()
