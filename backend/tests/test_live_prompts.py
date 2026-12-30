from __future__ import annotations

import app.models.dsl as dsl_mod
from app.models.dsl import get_tutor_turn_json_schema
from app.models.session import PointedContext
from app.prep.token_budget import estimate_tokens
from app.prompts import load_prompt
from app.session.context_budget import (
    MAX_ACTIVE_PROMPT_TOKENS,
    MAX_OBJECTIVE_TOKENS,
    assemble_live_prompt,
)
from app.session.prompts import (
    build_live_system_prompt,
    build_turn_instruction,
    classify_user_utterance,
)
from app.vault.models import DiagramDescription, ObjectiveChunk, TeachingStep


def _sample_objective(*, with_teaching_steps: bool = True) -> ObjectiveChunk:
    steps = (
        [
            TeachingStep(goal="g1", draw="d1", say="s1"),
            TeachingStep(goal="g2", draw="d2", say="s2"),
        ]
        if with_teaching_steps
        else []
    )
    return ObjectiveChunk(
        number=1,
        slug="binary-search",
        title="Binary Search",
        source_pages=[1, 2],
        why_it_matters="Linear scan takes O(n); halving cuts 1M checks to 20.",
        intuition="Open a phone book in the middle and throw away half.",
        prerequisites=["Sorted arrays", "Array indexing"],
        concepts_md="Binary search compares the target against the midpoint of a sorted array.",
        worked_example="Array [3, 8, 12, 20, 31], target=20: mid=2 (12 < 20) -> low=3 -> mid=3 (20 == 20).",
        code_and_equations=["mid = (low + high) // 2"],
        diagram_refs=["diag-01"],
        visual_sequence=["Draw sorted array [3, 8, 12, 20, 31]", "Move low pointer to index 3"],
        teaching_steps=steps,
        misconceptions=["Using binary search on an unsorted array"],
        quiz_prompt="Trace binary search for target=8 on [3, 8, 12, 20, 31].",
        quiz_rubric=["mid=2 gives 12 > 8, so high=1", "mid=0 gives 3 < 8, so low=1, found at index 1"],
    )


def test_live_system_prompt_budget_and_rules() -> None:
    assert not hasattr(dsl_mod, "DSL_SYSTEM_PROMPT")

    en_prompt = build_live_system_prompt("en")
    ar_prompt = build_live_system_prompt("ar-EG")

    assert estimate_tokens(en_prompt) <= 780
    assert estimate_tokens(ar_prompt) <= 780
    assert "Explain WHY before HOW" in en_prompt
    assert "Explain WHY before HOW" in ar_prompt
    assert "LANGUAGE: Speak clear, simple English in speech_text." in en_prompt
    assert "Egyptian Arabic" in ar_prompt


def test_live_prompt_lists_every_dsl_action() -> None:
    schema = get_tutor_turn_json_schema()
    action_types = {
        defn["properties"]["type"]["const"]
        for defn in schema.get("$defs", {}).values()
        if isinstance(defn, dict)
        and isinstance(defn.get("properties"), dict)
        and isinstance(defn["properties"].get("type"), dict)
        and "const" in defn["properties"]["type"]
    }
    assert len(action_types) == 10

    lines = load_prompt("live_system").splitlines()
    actions_heading_idx = lines.index("ACTIONS")
    actions_line = lines[actions_heading_idx + 1]
    for action_type in sorted(action_types):
        assert action_type in actions_line, f"{action_type!r} missing from live_system ACTIONS line"


def test_turn_instruction_uses_goal_draw_say_and_previous() -> None:
    obj = _sample_objective(with_teaching_steps=True)

    step0 = build_turn_instruction(
        mode="main",
        trigger=None,
        user_text=None,
        objective=obj,
        visual_step_index=0,
        active_canvas_ids=[],
        language="en",
    )
    assert "Step 1/2." in step0
    assert "GOAL: g1" in step0
    assert "DRAW: d1" in step0
    assert "SAY: s1" in step0
    assert (
        "PREVIOUS STEP: none. This is the first step: give why it matters and the intuition in one beat, then draw."
        in step0
    )

    step1 = build_turn_instruction(
        mode="main",
        trigger=None,
        user_text=None,
        objective=obj,
        visual_step_index=1,
        active_canvas_ids=["arr"],
        language="en",
    )
    assert "Step 2/2." in step1
    assert "GOAL: g2" in step1
    assert "DRAW: d2" in step1
    assert "SAY: s2" in step1
    assert "PREVIOUS STEP: g1" in step1

    # Previous step with empty goal falls back to prev.draw
    obj_no_prev_goal = obj.model_copy(
        update={
            "teaching_steps": [
                TeachingStep(goal="", draw="d1", say="s1"),
                TeachingStep(goal="g2", draw="d2", say="s2"),
            ]
        }
    )
    step1_fallback = build_turn_instruction(
        mode="main",
        trigger=None,
        user_text=None,
        objective=obj_no_prev_goal,
        visual_step_index=1,
        active_canvas_ids=["arr"],
        language="en",
    )
    assert "PREVIOUS STEP: d1" in step1_fallback

    # Wrap-up after final step
    wrap_up = build_turn_instruction(
        mode="main",
        trigger=None,
        user_text=None,
        objective=obj,
        visual_step_index=2,
        active_canvas_ids=["arr"],
        language="en",
    )
    assert (
        "All steps are done for 'Binary Search'. In 2-3 beats: recap the idea in one sentence, "
        "warn about one common misconception, then ask the student one short question to check understanding. "
        "Do not start the quiz."
    ) in wrap_up


def test_turn_instruction_falls_back_to_visual_sequence_for_old_objectives() -> None:
    legacy_obj = _sample_objective(with_teaching_steps=False)

    instr = build_turn_instruction(
        mode="main",
        trigger=None,
        user_text=None,
        objective=legacy_obj,
        visual_step_index=0,
        active_canvas_ids=[],
        language="en",
    )
    assert (
        "Step 1/2. DRAW: Draw sorted array [3, 8, 12, 20, 31]. "
        "Explain why this step matters before drawing it."
    ) in instr

    wrap_up = build_turn_instruction(
        mode="main",
        trigger=None,
        user_text=None,
        objective=legacy_obj,
        visual_step_index=2,
        active_canvas_ids=["arr"],
        language="en",
    )
    assert "All steps are done for 'Binary Search'." in wrap_up
    assert "Do not start the quiz." in wrap_up


def test_why_how_questions_are_general_questions() -> None:
    for q in (
        "why does the mux choose ALU output?",
        "how does binary search work",
        "what does VPN stand for?",
        "ليه كده؟",
        "ازاي ده بيشتغل؟",
        "يعني ايه؟",
    ):
        assert classify_user_utterance(q) == "general_question", f"unexpected trigger for {q!r}"

    for c in (
        "I don't understand that arrow",
        "مش فاهم",
        "Wait, I'm lost",
        "ممكن تعيد",
    ):
        assert classify_user_utterance(c) == "confusion", f"unexpected trigger for {c!r}"

    obj = _sample_objective(with_teaching_steps=True)
    pointed = PointedContext(semantic_id="mid_ptr", label="mid pointer", kind="box")
    general = build_turn_instruction(
        mode="main",
        trigger="general_question",
        user_text="why does low move to mid+1?",
        objective=obj,
        visual_step_index=1,
        active_canvas_ids=["arr", "mid_ptr"],
        pointed_element=pointed,
        language="en",
    )
    assert (
        "Answer the student's question directly in 1-3 beats and tie it to the current step. "
        "If a board id is relevant, highlight or annotate it. End by saying you will continue the lesson."
    ) in general
    assert general.rstrip().endswith("Focus your answer on that element.")

    confusion = build_turn_instruction(
        mode="main",
        trigger="confusion",
        user_text="I don't understand that arrow",
        objective=obj,
        visual_step_index=1,
        active_canvas_ids=["arr"],
        language="en",
    )
    assert (
        "The student is confused. Re-explain the most recent idea a different way: "
        "simpler words, one analogy, and one concrete value on the board. "
        "Highlight the related id. End by asking whether that helped."
    ) in confusion
    assert "Focus your answer on that element." not in confusion

    redraw = build_turn_instruction(
        mode="main",
        trigger="redraw_simpler",
        user_text="redraw simpler",
        objective=obj,
        visual_step_index=1,
        active_canvas_ids=["arr"],
    )
    assert (
        "Use replace_simplified to redraw the current idea with at most 4 nodes and plain labels. "
        "Narrate the simpler picture."
    ) in redraw

    branch = build_turn_instruction(
        mode="main",
        trigger="branch_request",
        user_text="open a branch on integer overflow",
        objective=obj,
        visual_step_index=1,
        active_canvas_ids=["arr"],
    )
    assert (
        "Use open_branch with a short title for the requested side topic, "
        "then explain it on the fresh branch canvas in 2-3 beats. "
        "Do not continue the main lesson in this turn."
    ) in branch

    ret = build_turn_instruction(
        mode="main",
        trigger="return_from_branch",
        user_text="got it",
        objective=obj,
        visual_step_index=1,
        active_canvas_ids=["arr"],
    )
    assert (
        "The side branch is closed and the main board is restored. "
        "In one beat, link what the branch explained to the main lesson, then continue."
    ) in ret


def test_objective_context_includes_worked_example_and_steps() -> None:
    obj = _sample_objective(with_teaching_steps=True)
    diagrams = [
        DiagramDescription(
            diagram_id="diag-01",
            filename="bsearch.png",
            caption="Binary Search Halving",
            summary="Shows low, mid, high pointers halving a sorted array.",
            components=["low", "mid", "high"],
        )
    ]

    report = assemble_live_prompt(
        system_prompt=build_live_system_prompt("en"),
        learning_profile_md="",
        objective=obj,
        diagrams=diagrams,
        board_summary="",
        pointed_element=None,
        compressed_summary="",
        rolling_turns=[],
        turn_instruction="Step 1/2.",
    )
    assert report.objective_tokens <= MAX_OBJECTIVE_TOKENS

    context_msg = report.messages[1].content
    ordered_markers = [
        "## Objective 1: Binary Search",
        "Prerequisites: Sorted arrays, Array indexing",
        "### Why it matters",
        "### Intuition",
        "Binary search compares the target",
        "### Worked Example",
        "### Teaching Steps",
        "1. GOAL g1 | DRAW d1 | SAY s1",
        "### Code & Equations",
        "### Referenced Diagrams",
        "### Common Misconceptions",
        "- Using binary search on an unsorted array",
    ]
    positions = [context_msg.index(marker) for marker in ordered_markers]
    assert positions == sorted(positions)
    assert "### Visual Sequence" not in context_msg

    # Legacy objective without teaching_steps falls back to Visual Sequence and omits empty sections
    legacy = ObjectiveChunk(
        number=2,
        slug="legacy",
        title="Legacy Objective",
        concepts_md="Legacy concept text.",
        visual_sequence=["Step A"],
        quiz_prompt="Q?",
        quiz_rubric=["A"],
    )
    legacy_report = assemble_live_prompt(
        system_prompt=build_live_system_prompt("en"),
        learning_profile_md="",
        objective=legacy,
        diagrams=[],
        board_summary="",
        pointed_element=None,
        compressed_summary="",
        rolling_turns=[],
        turn_instruction="Step 1/1.",
    )
    legacy_ctx = legacy_report.messages[1].content
    assert "### Visual Sequence" in legacy_ctx
    assert "### Teaching Steps" not in legacy_ctx
    assert "Prerequisites:" not in legacy_ctx
    assert "### Why it matters" not in legacy_ctx
    assert "### Intuition" not in legacy_ctx
    assert "### Worked Example" not in legacy_ctx
    assert "### Common Misconceptions" not in legacy_ctx

    # Oversized objective stays within MAX_OBJECTIVE_TOKENS = 1350
    bloated = obj.model_copy(
        update={
            "concepts_md": "Detailed binary search invariant analysis. " * 250,
            "misconceptions": ["Mistake " + ("details " * 50)] * 4,
        }
    )
    bloated_report = assemble_live_prompt(
        system_prompt=build_live_system_prompt("en"),
        learning_profile_md="",
        objective=bloated,
        diagrams=diagrams,
        board_summary="",
        pointed_element=None,
        compressed_summary="",
        rolling_turns=[],
        turn_instruction="Step 1/2.",
    )
    assert bloated_report.objective_tokens <= MAX_OBJECTIVE_TOKENS


def test_live_turn_max_tokens_fits_context() -> None:
    from app.session.turn_runner import LIVE_TURN_MAX_TOKENS

    assert LIVE_TURN_MAX_TOKENS == 1200
    assert MAX_ACTIVE_PROMPT_TOKENS + LIVE_TURN_MAX_TOKENS < 6144
