from __future__ import annotations

import json
from pathlib import Path

from app.config import SettingsStore
from app.models.settings import AppSettings
from app.prep.lesson_builder import PrepJobManager
from app.prep.models import ExtractionResult
from app.prep.quality import check_figure_grounding, check_objective_quality
from app.providers.base import LLMProvider, LLMRequest, LLMResponse
from app.providers.registry import ProviderRegistry
from app.vault.manager import VaultManager
from app.vault.models import ObjectiveChunk, TeachingStep


def _clean_objective(**overrides) -> ObjectiveChunk:
    base = dict(
        number=1,
        slug="binary-search",
        title="Binary Search",
        source_pages=[1],
        concepts_md="Binary search halves [low, high] each step.",
        worked_example="Search 8 in [2, 5, 8, 12]: mid=1 (5 < 8), then mid=2 (8 == 8).",
        code_and_equations=[
            "def bs(a, x):\n    lo, hi = 0, len(a) - 1\n    return lo"
        ],
        diagram_refs=[],
        visual_sequence=["Draw [2, 5, 8, 12]", "Check mid=1 (value 5)"],
        teaching_steps=[
            TeachingStep(goal="Init", draw="Draw [2, 5, 8, 12]", say="Start."),
            TeachingStep(goal="Compare", draw="Check mid=1 (value 5)", say="Compare."),
        ],
        quiz_prompt="Trace target=8 on [2, 5, 8, 12].",
        quiz_rubric=["Computes mid=1 accurately", "Updates low to mid + 1"],
    )
    base.update(overrides)
    return ObjectiveChunk(**base)


def test_rubric_failure_items_flagged():
    clean = _clean_objective()
    assert check_objective_quality(clean) == []

    for bad_item in (
        "Student confuses low and high",
        "Fails to update mid",
        "Incorrect base case",
        "Wrong operator used",
        "Forgot edge case when empty",
        "Forgets loop termination",
        "Misses target at index 0",
        "Common mistake with off-by-one",
    ):
        flagged = _clean_objective(number=3, quiz_rubric=[bad_item])
        warnings = check_objective_quality(flagged)
        assert warnings == ["obj-03: rubric lists mistakes instead of success criteria"]


def test_split_code_flagged_but_multiline_block_clean():
    split = _clean_objective(
        number=2,
        code_and_equations=[
            "if lo <= hi:",
            "mid = (lo + hi) // 2",
            "return mid",
            "else:",
        ],
    )
    assert check_objective_quality(split) == ["obj-02: code looks split into single lines"]

    multiline = _clean_objective(
        number=2,
        code_and_equations=[
            "if lo <= hi:\n    mid = (lo + hi) // 2\n    return mid",
            "while lo <= hi:\n    lo += 1",
            "for x in arr:\n    pass",
            "return -1",
        ],
    )
    assert check_objective_quality(multiline) == []


def test_vague_steps_flagged_and_concrete_steps_clean():
    vague_steps = _clean_objective(
        number=4,
        teaching_steps=[
            TeachingStep(goal="Setup", draw="Draw the array boxes", say="Setup."),
            TeachingStep(goal="Arrow", draw="Point arrow to middle element", say="Step."),
            TeachingStep(goal="First", draw="Highlight index 0", say="Concrete."),
        ],
        visual_sequence=[],
    )
    assert check_objective_quality(vague_steps) == [
        "obj-04: teaching steps lack concrete values"
    ]

    vague_fallback = _clean_objective(
        number=4,
        teaching_steps=[],
        visual_sequence=["Draw array", "Highlight midpoint"],
    )
    assert check_objective_quality(vague_fallback) == [
        "obj-04: teaching steps lack concrete values"
    ]

    half_concrete = _clean_objective(
        number=4,
        teaching_steps=[
            TeachingStep(goal="A", draw="Draw 'hello' node", say="S1."),
            TeachingStep(goal="B", draw="Arrow to next node", say="S2."),
        ],
    )
    assert check_objective_quality(half_concrete) == []


def test_missing_worked_example_flagged():
    missing = _clean_objective(number=5, worked_example="   \n ")
    assert check_objective_quality(missing) == ["obj-05: missing worked example"]


def test_figure_warning_deduplicates_and_only_fires_with_zero_diagrams():
    md = "See Figure 4.1 for the layout. Again FIGURE 4.1 and Fig. 4.2 show paging."
    assert check_figure_grounding(md, diagram_count=0) == [
        "Lecture mentions 2 figure(s) but no images were extracted; upload the PDF to ground diagrams."
    ]
    assert check_figure_grounding(md, diagram_count=1) == []
    assert check_figure_grounding("No figures mentioned here.", diagram_count=0) == []


class _StubLLM(LLMProvider):
    @property
    def provider_id(self) -> str:
        return "stub_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        if "lesson outline" in request.messages[0].content:
            payload = {
                "objectives": [
                    {
                        "title": "Greedy Choice",
                        "goal": "Pick compatible intervals by earliest finish time.",
                        "parts": [1],
                        "prerequisites": [],
                    }
                ]
            }
        else:
            payload = {
                "title": "Greedy Choice",
                "why_it_matters": "Maximizes non-overlapping intervals.",
                "intuition": "Finish early to leave room for more.",
                "prerequisites": [],
                "concepts_md": "Pick earliest finish time.",
                "worked_example": "",
                "code_and_equations": [],
                "teaching_steps": [
                    {"goal": "Show bar", "draw": "Draw interval bar", "say": "Pick first."},
                    {"goal": "Advance", "draw": "Arrow to next", "say": "Skip overlaps."},
                ],
                "misconceptions": [],
                "quiz_prompt": "Select intervals.",
                "quiz_rubric": ["Student confuses start and finish times"],
                "source_pages": [1],
                "diagram_refs": [],
            }
        return LLMResponse(text=json.dumps(payload), completion_tokens=100, model="stub")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


async def test_prep_job_manager_records_quality_and_figure_warnings(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)
    reg._llm = _StubLLM()  # type: ignore[assignment]

    async def md_only_extractor(input_path: Path, assets_dir: Path, **kw):
        return ExtractionResult(
            markdown="# Greedy\nAs shown in Figure 1.1 and Fig. 1.1, sort by finish time.",
            diagrams=[],
            page_count=1,
            ocr_engine_used="none",
        )

    mgr = PrepJobManager(store, reg, extractor=md_only_extractor)
    src = tmp_path / "greedy.md"
    src.write_text("# Greedy\nFigure 1.1", encoding="utf-8")
    try:
        st = mgr.start_job(src, "greedy.md", vision_mode="skip")
        done = await mgr.wait_for_job(st.job_id)
        assert done.stage == "ready", done.error
        expected = [
            "Lecture mentions 1 figure(s) but no images were extracted; upload the PDF to ground diagrams.",
            "obj-01: rubric lists mistakes instead of success criteria",
            "obj-01: teaching steps lack concrete values",
            "obj-01: missing worked example",
        ]
        assert done.warnings == expected
        detail = VaultManager(vault).read_lecture_detail(done.lecture_slug)  # type: ignore[arg-type]
        assert detail.index.warnings == expected
    finally:
        await mgr.aclose()
        await reg.aclose()
