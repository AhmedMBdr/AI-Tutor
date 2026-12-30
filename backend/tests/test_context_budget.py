from __future__ import annotations

from pathlib import Path

import pytest

from app.config import SettingsStore
from app.models.dsl import (
    AddNodeAction,
    AddTableAction,
    Beat,
    OpenBranchAction,
)
from app.models.session import (
    DialogueTurn,
    PointedContext,
)
from app.models.settings import AppSettings
from app.prep.token_budget import estimate_tokens
from app.session.context_budget import (
    HANDOFF_THRESHOLD_RATIO,
    MAX_ACTIVE_PROMPT_TOKENS,
    _format_objective_with_diagrams,
    assemble_live_prompt,
    compact_dialogue_deterministically,
)
from app.session.orchestrator import SessionOrchestrator, SessionRegistry
from app.session.prompts import build_live_system_prompt, classify_user_utterance
from app.vault.manager import VaultManager, parse_frontmatter
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)


def _seed_vault(tmp_path: Path) -> tuple[VaultManager, SettingsStore]:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()

    obj1_concepts = (
        "Virtual memory divides logical addresses into fixed-size pages and physical "
        "memory into frames. The MMU translates a virtual page number using the page "
        "table to locate the physical frame number and combines it with the offset. "
    ) * 32
    obj1 = ObjectiveChunk(
        number=1,
        slug="paging-basics",
        title="Paging & Address Translation",
        source_pages=[1, 2],
        concepts_md=obj1_concepts,
        code_and_equations=[
            "physical_addr = (frame_number << offset_bits) | offset",
        ],
        diagram_refs=["diag-01"],
        visual_sequence=[
            "Draw virtual address split into VPN and offset, connected to page table.",
            "Trace page table lookup to physical frame 5 and form physical address.",
        ],
        quiz_prompt="Given a 4KB page size, how many bits form the offset?",
        quiz_rubric=["12 bits because 2^12 = 4096"],
        token_count=estimate_tokens(obj1_concepts),
    )
    obj2 = ObjectiveChunk(
        number=2,
        slug="tlb-caching",
        title="Translation Lookaside Buffer (TLB)",
        source_pages=[3],
        concepts_md="The TLB caches recent VPN-to-PFN translations to avoid extra memory accesses.",
        code_and_equations=["EMAT = hit_rate * (t_tlb + t_mem) + (1 - hit_rate) * (t_tlb + 2 * t_mem)"],
        diagram_refs=[],
        visual_sequence=[
            "Show CPU querying TLB before falling back to the page table on a miss.",
        ],
        quiz_prompt="What happens on a TLB miss?",
        quiz_rubric=["Page table walk in memory, then insert mapping into TLB"],
        token_count=65,
    )

    diagram_summary = (
        "Address translation diagram illustrating CPU issuing a virtual address split "
        "into VPN and offset, indexing into the page table to retrieve frame 5, and "
        "combining with the offset to access physical RAM. "
    ) * 10
    diagrams = [
        DiagramDescription(
            diagram_id="diag-01",
            filename="page-table-flow.png",
            page_number=2,
            caption="Virtual to Physical Address Translation",
            status="grounded",
            summary=diagram_summary,
            components=["CPU", "Virtual Address", "Page Table", "Physical Memory"],
            relationships=["CPU -> Virtual Address", "VPN -> Page Table -> Frame 5"],
            labels=["VPN", "Offset", "PFN", "Valid Bit"],
        ),
        DiagramDescription(
            diagram_id="diag-99",
            filename="unrelated-disk.png",
            page_number=9,
            caption="Unrelated Disk Scheduling",
            status="grounded",
            summary="Should not be included in Objective 1 prompt context.",
        ),
    ]

    index = LectureIndex(
        slug="os-paging",
        title="Operating Systems: Paging",
        source_filename="os-paging.pdf",
        source_hash="abc123",
        created_at="2026-12-26T10:00:00Z",
        updated_at="2026-12-26T10:00:00Z",
        diagram_count=2,
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                filename="obj-01-paging-basics.md",
                title=obj1.title,
                token_count=obj1.token_count,
                source_pages=obj1.source_pages,
            ),
            ObjectiveSummary(
                number=2,
                slug=obj2.slug,
                filename="obj-02-tlb-caching.md",
                title=obj2.title,
                token_count=obj2.token_count,
                source_pages=obj2.source_pages,
            ),
        ],
    )
    vault.write_lecture(index, [obj1, obj2], diagrams)

    # Seed oversized ~900-token learning profile
    oversized_profile = (
        "# Student Learning Profile\n"
        "- Prefers visual step-by-step memory diagrams and concrete hexadecimal examples.\n"
        "- Struggles initially with bit-shifting masks and page table valid/dirty bits.\n"
    ) * 38
    assert estimate_tokens(oversized_profile) >= 850
    vault.write_learning_profile(oversized_profile)

    config_path = tmp_path / "config.local.json"
    store = SettingsStore(config_path)
    store.save(AppSettings(obsidian_vault_path=str(vault_dir), default_language="en"))
    return vault, store


def test_prompt_never_exceeds_4500_tokens_and_triggers_75pct_handoff(tmp_path: Path) -> None:
    vault, store = _seed_vault(tmp_path)
    detail = vault.read_lecture_detail("os-paging")
    profile_md = vault.read_learning_profile()
    obj1 = detail.objectives[0]

    board_summary = (
        "Nodes on canvas: va (Virtual Address 0x1A2B), pt (Page Table with VPN 0..3), "
        "ram (Physical Memory frames 0..7), mmu (Memory Management Unit). "
    ) * 10
    pointed = PointedContext(
        semanticId="pt_r1_c0",
        label="Page Table Row 2",
        kind="table_cell",
    )
    assert pointed.semantic_id == "pt_r1_c0"

    verbose_turns = [
        DialogueTurn(
            role="user" if i % 2 == 0 else "assistant",
            text=(
                f"Turn {i}: Explaining virtual address translation, page table entry valid bits, "
                "physical frame lookup, offset preservation, and memory protection flags in detail. "
            ) * 8,
        )
        for i in range(14)
    ]
    assert sum(estimate_tokens(t.text) for t in verbose_turns) > 2800

    report = assemble_live_prompt(
        system_prompt=build_live_system_prompt("en"),
        learning_profile_md=profile_md,
        objective=obj1,
        diagrams=detail.diagrams,
        board_summary=board_summary,
        pointed_element=pointed,
        compressed_summary="",
        rolling_turns=verbose_turns,
        turn_instruction="Answer the student's question about frame 5 validity.",
    )

    assert report.profile_tokens <= 400
    assert report.objective_tokens <= 1350
    assert report.board_tokens <= 300
    assert report.total_tokens <= MAX_ACTIVE_PROMPT_TOKENS
    assert report.pre_trim_total_tokens >= int(MAX_ACTIVE_PROMPT_TOKENS * HANDOFF_THRESHOLD_RATIO)
    assert report.should_handoff is True
    assert "diag-99" not in "\n".join(m.content for m in report.messages)

    # Orchestrator auto-handoff on prepare_user_turn when over 75% threshold
    registry = SessionRegistry(store)
    orch = registry.create_session("os-paging", language="en")
    orch.sync_board_summary(board_summary)
    orch.rolling_turns.extend(verbose_turns)

    prepared = orch.prepare_user_turn("Why is frame 5 valid?", pointed_element=pointed)
    assert prepared.handoff_written is not None
    assert prepared.budget_report.total_tokens <= MAX_ACTIVE_PROMPT_TOKENS
    assert len(orch.rolling_turns) <= 2
    assert 0 < estimate_tokens(orch.compressed_summary) <= 350

    handoff_files = vault.list_session_handoffs()
    assert len(handoff_files) == 1
    fm, body = parse_frontmatter(vault.read_session_handoff(handoff_files[0]))
    assert fm["session_id"] == orch.session_id
    assert fm["reason"] == "context_budget_75pct"
    assert body.strip() != ""

    events = vault.read_telemetry_events(orch.session_id)
    assert any(ev["event"] == "handoff_written" for ev in events)

    # Compact helper sanity check
    digest = compact_dialogue_deterministically("", verbose_turns, ["External Fragmentation"])
    assert 0 < estimate_tokens(digest) <= 350


def test_bilingual_system_prompt_and_utterance_intent_classifier() -> None:
    en_prompt = build_live_system_prompt("en")
    ar_prompt = build_live_system_prompt("ar-EG")

    assert estimate_tokens(en_prompt) <= 780
    assert estimate_tokens(ar_prompt) <= 780
    assert "Egyptian Arabic" in ar_prompt
    assert "English" in ar_prompt

    assert classify_user_utterance("فهمت تمام", in_branch=True) == "return_from_branch"
    assert classify_user_utterance("Okay I get it now", in_branch=True) == "return_from_branch"
    assert classify_user_utterance("I get it", in_branch=False) == "general_question"
    assert classify_user_utterance("مافهمتش", in_branch=True) == "confusion"
    assert classify_user_utterance("مفهمتش", in_branch=True) == "confusion"
    assert classify_user_utterance("مش واضح", in_branch=True) == "confusion"
    assert classify_user_utterance("تمام بس مش فاهم", in_branch=True) == "confusion"

    assert classify_user_utterance("Can you redraw that simpler?", in_branch=False) == "redraw_simpler"
    assert classify_user_utterance("ممكن تبسط الرسمة؟", in_branch=False) == "redraw_simpler"

    pointed = PointedContext(semantic_id="arr_1", label="VPN arrow", kind="arrow")
    assert (
        classify_user_utterance(
            "Wait, what does this arrow mean?",
            in_branch=False,
            pointed_element=pointed,
        )
        == "confusion"
    )


def test_orchestrator_branch_stack_and_bilingual_return_phrases(tmp_path: Path) -> None:
    vault, store = _seed_vault(tmp_path)
    registry = SessionRegistry(store)
    orch = registry.create_session("os-paging", language="ar-EG")

    beat1 = Beat(
        beat_id="b1",
        speech_text="Let's draw the virtual address and page table.",
        pause_ms=400,
        actions=[
            AddNodeAction(type="add_node", id="va", kind="box", label="Virtual Addr", zone="left"),
            AddTableAction(
                type="add_table",
                id="pt",
                headers=["VPN", "Frame"],
                rows=[["0", "5"]],
            ),
        ],
    )
    assert orch.record_committed_beat(beat1) is None
    orch.sync_board_summary("Nodes: VA (va)")
    assert orch.snapshot().active_canvas_ids == ["pt", "va"]

    branch_beat = Beat(
        beat_id="b2",
        speech_text="Let's open a side board to explain external fragmentation.",
        pause_ms=400,
        actions=[
            OpenBranchAction(type="open_branch", title="External Fragmentation"),
            AddNodeAction(type="add_node", id="frag_1", kind="box", label="Free Hole 4KB", zone="center"),
        ],
    )
    branch_event = orch.record_committed_beat(branch_beat)
    assert branch_event is not None
    assert branch_event["event"] == "branch_opened"

    snap_branch = orch.snapshot()
    assert snap_branch.mode == "branch"
    assert snap_branch.active_branch is not None
    assert snap_branch.active_branch.title == "External Fragmentation"
    assert snap_branch.active_canvas_ids == ["frag_1"]

    events = vault.read_telemetry_events(orch.session_id)
    assert any(ev["event"] == "branch_opened" for ev in events)

    prepared = orch.prepare_user_turn("فهمت", pointed_element=None)
    assert prepared.immediate_branch_closed is not None
    assert prepared.immediate_branch_closed.title == "External Fragmentation"

    snap_restored = orch.snapshot()
    assert snap_restored.mode == "main"
    assert snap_restored.active_branch is None
    assert snap_restored.active_canvas_ids == ["pt", "va"]
    assert snap_restored.board_summary == "Nodes: VA (va)"

    events_after = vault.read_telemetry_events(orch.session_id)
    closed_events = [ev for ev in events_after if ev["event"] == "branch_closed"]
    assert len(closed_events) == 1
    assert closed_events[0]["duration_s"] >= 0


@pytest.mark.asyncio
async def test_objective_progression_board_snapshot_and_handoff_resume(tmp_path: Path) -> None:
    vault, store = _seed_vault(tmp_path)
    registry = SessionRegistry(store)
    orch = registry.create_session("os-paging", language="en")

    prep_start = orch.prepare_start_objective()
    # Cancelled turn (empty committed_beats) must NOT advance visual_step_index
    done_cancelled = orch.finalize_committed_turn(prep_start, [])
    assert done_cancelled is False
    assert orch.snapshot().visual_step_index == 0

    beat_step1 = Beat(
        beat_id="b1",
        speech_text="Step 1: virtual address splits into VPN and offset.",
        pause_ms=400,
        actions=[AddNodeAction(type="add_node", id="va", kind="box", label="VA", zone="left")],
    )
    orch.record_committed_beat(beat_step1)
    done_step1 = orch.finalize_committed_turn(prep_start, [beat_step1])
    assert done_step1 is False
    assert orch.snapshot().visual_step_index == 1
    assert orch.snapshot().mode == "main"

    prep_next = orch.prepare_next_beat()
    beat_step2 = Beat(
        beat_id="b2",
        speech_text="Step 2: page table maps VPN to physical frame 5.",
        pause_ms=400,
        actions=[AddNodeAction(type="add_node", id="ram", kind="box", label="Frame 5", zone="right")],
    )
    orch.record_committed_beat(beat_step2)
    done_step2 = orch.finalize_committed_turn(prep_next, [beat_step2])
    assert done_step2 is True
    assert orch.snapshot().visual_step_index == 2
    assert orch.snapshot().mode == "objective_complete"

    events = vault.read_telemetry_events(orch.session_id)
    assert any(ev["event"] == "objective_completed" for ev in events)

    board_scene = {
        "type": "excalidraw",
        "version": 2,
        "elements": [{"id": "va", "type": "rectangle"}],
    }
    prep_obj2 = orch.prepare_start_objective(objective_index=1, board_scene=board_scene)
    assert prep_obj2.handoff_written is not None
    assert prep_obj2.handoff_written.reason == "objective_transition"

    snap_obj2 = orch.snapshot()
    assert snap_obj2.current_objective_index == 1
    assert 1 in snap_obj2.completed_objective_numbers
    assert snap_obj2.active_canvas_ids == []
    assert snap_obj2.rolling_turn_count == 0
    assert snap_obj2.compressed_summary != ""
    assert snap_obj2.last_board_filename is not None

    # Verify _compact_for_handoff does not duplicate kept turns when len(rolling_turns) <= keep_recent
    prior_summary = orch.compressed_summary
    orch.rolling_turns.append(DialogueTurn(role="user", text="Unique keep-recent check turn"))
    orch._compact_for_handoff(keep_recent=2)
    assert len(orch.rolling_turns) == 1
    assert "Unique keep-recent check turn" not in orch.compressed_summary
    assert orch.compressed_summary == prior_summary
    orch.rolling_turns.clear()

    saved_board = vault.read_board(snap_obj2.last_board_filename)
    assert saved_board == board_scene

    resumed = registry.resume_from_handoff(
        prep_obj2.handoff_written.handoff_filename,
        override_language="ar-EG",
    )
    resumed_snap = resumed.snapshot()
    assert resumed_snap.current_objective_index == 1
    assert 1 in resumed_snap.completed_objective_numbers
    assert resumed_snap.visual_step_index == 0
    assert resumed_snap.compressed_summary == snap_obj2.compressed_summary
    assert resumed_snap.restored_board_scene == board_scene
    assert resumed_snap.language == "ar-EG"

    await registry.aclose()


def test_context_budget_renders_exam_focus_without_answer_keys() -> None:
    obj = ObjectiveChunk(
        number=1,
        slug="paging-exam",
        title="Paging & Offset Bits",
        concepts_md="Virtual addresses split into VPN and offset.",
        exam_focus=[
            "Expect 4-choice MCQ computing offset bits from page size.",
            "Watch for distractors that confuse frame count with page size.",
        ],
        quiz_prompt="How many offset bits for 4KB pages?",
        quiz_rubric=["12 bits"],
    )
    rendered = _format_objective_with_diagrams(obj, [])
    assert "### Exam Focus" in rendered
    assert "- Expect 4-choice MCQ computing offset bits from page size." in rendered
    assert "12 bits" not in rendered

    report = assemble_live_prompt(
        system_prompt=build_live_system_prompt("en"),
        learning_profile_md="",
        objective=obj,
        diagrams=[],
        board_summary="",
        pointed_element=None,
        compressed_summary="",
        rolling_turns=[],
        turn_instruction="Start teaching objective 1.",
    )
    prompt_text = "\n".join(m.content for m in report.messages)
    assert "### Exam Focus" in prompt_text
    assert report.total_tokens <= MAX_ACTIVE_PROMPT_TOKENS


def test_static_prefix_unchanged_when_board_or_pointer_mutates() -> None:
    obj = ObjectiveChunk(
        number=1,
        slug="paging-kv",
        title="Paging KV Prefix",
        concepts_md="Virtual addresses split into VPN and offset.",
        visual_sequence=["Draw VA split into VPN and offset."],
        quiz_prompt="What is VPN?",
        quiz_rubric=["Virtual Page Number"],
    )
    sys_prompt = build_live_system_prompt("en")
    profile = "- Prefers concise worked examples."
    summary = "- Covered page table basics."
    turns = [
        DialogueTurn(role="user", text="Why split the address?"),
        DialogueTurn(role="assistant", text="So hardware can map fixed-size pages."),
    ]

    report1 = assemble_live_prompt(
        system_prompt=sys_prompt,
        learning_profile_md=profile,
        objective=obj,
        diagrams=[],
        board_summary="Nodes: va (Virtual Address 0x1000)",
        pointed_element=PointedContext(semanticId="va", label="VA", kind="box"),
        compressed_summary=summary,
        rolling_turns=turns,
        turn_instruction="Step 1/1.",
    )
    report2 = assemble_live_prompt(
        system_prompt=sys_prompt,
        learning_profile_md=profile,
        objective=obj,
        diagrams=[],
        board_summary="Nodes: va (Virtual Address 0x1000), pt (Page Table), ram (Frame 5)",
        pointed_element=PointedContext(semanticId="pt", label="Page Table", kind="table"),
        compressed_summary=summary,
        rolling_turns=turns,
        turn_instruction="Answer the question about the table.",
    )

    assert report1.messages[0] == report2.messages[0]
    assert report1.messages[1] == report2.messages[1]
    assert "## Current Board" not in report2.messages[1].content
    assert "## Current Board" in report2.messages[-1].content
    assert '[Student is pointing at: "Page Table" (id=pt, kind=table)]' in report2.messages[-1].content
    assert report2.board_tokens <= 300


def test_context_budget_lists_page_matched_figures_before_vision_finishes() -> None:
    obj = ObjectiveChunk(
        number=1,
        slug="cpu-datapath",
        title="CPU Datapath",
        source_pages=[3],
        concepts_md="The ALU executes arithmetic operations controlled by the control unit.",
        diagram_refs=[],
        visual_sequence=["Show the lecture datapath figure."],
        quiz_prompt="Which unit computes sums?",
        quiz_rubric=["ALU"],
    )
    diagrams = [
        DiagramDescription(
            diagram_id="fig-001",
            filename="fig-001.png",
            page_number=3,
            caption="Single-Cycle Datapath",
            status="vision_skipped",
            summary="",
        ),
        DiagramDescription(
            diagram_id="fig-099",
            filename="fig-099.png",
            page_number=9,
            caption="Unrelated Cache",
            status="vision_skipped",
            summary="",
        ),
    ]

    rendered = _format_objective_with_diagrams(obj, diagrams)
    assert "### Referenced Diagrams" in rendered
    assert "fig-001" in rendered
    assert "fig-099" not in rendered


def test_orchestrator_snapshot_includes_lecture_figures(tmp_path: Path) -> None:
    _, store = _seed_vault(tmp_path)
    registry = SessionRegistry(store)
    orch = registry.create_session("os-paging", language="en")

    snap = orch.snapshot()
    assert len(snap.lecture_figures) == 2
    fig0 = snap.lecture_figures[0]
    assert fig0.diagram_id == "diag-01"
    assert fig0.filename == "page-table-flow.png"
    assert fig0.asset_url == "/api/lectures/os-paging/assets/page-table-flow.png"
    assert fig0.caption == "Virtual to Physical Address Translation"
    assert fig0.page_number == 2


