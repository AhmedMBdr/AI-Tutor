from __future__ import annotations

import os
from pathlib import Path
import sys

import pytest

from app.config import SettingsStore
from app.prep.exam_aligner import ExamAlignmentPlan, MatchedExamCue, align_exam_to_lecture, build_lecture_exam_alignment, shortlist_exam_candidates
from app.prep.exam_parser import _build_deterministic_style_profile, parse_exam_deterministically, profile_exam_style
from app.prep.exam_scope import extract_exam_scope_metadata, filter_exam_questions_by_scope
from app.prep.runner import extract_document
from app.prep.text_utils import _chunk_markdown
from app.providers.base import LLMProvider, LLMRequest, LLMResponse
from app.providers.registry import ProviderRegistry
from app.session.quiz_grader import grade_quiz_submission
from app.session.quiz_manager import QuizManager
from app.vault.exam_models import ExamDocument, ExamIndex
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import ObjectiveChunk, TeachingStep

DOCS_LECS_DIR = Path(r"D:\projects\local-ai-tutor\docs\lecs-test")
MOCK_EXAM_PDF = DOCS_LECS_DIR / "Operating_Systems_AI_Mock_Exam.pdf"
CH01_PDF = DOCS_LECS_DIR / "W-ch01.pdf"
CH02_PDF = DOCS_LECS_DIR / "W-ch02.pdf"
DOCLING_CACHE_DIR = Path(r"D:\ai-cache\docling")


class _UnusedLLM(LLMProvider):
    @property
    def provider_id(self) -> str:
        return "unused"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        raise AssertionError("Unexpected LLM call during deterministic test")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


def _make_ch2_objectives() -> list[ObjectiveChunk]:
    return [
        ObjectiveChunk(
            number=1, slug="os-services-and-system-calls",
            title="Operating-System Services, Command Interpreter, and System Calls",
            concepts_md="The command interpreter (shell) executes user commands; system calls expose OS services via APIs like POSIX.",
            worked_example="Tracing a shell command invoking fork/exec system calls.",
            teaching_steps=[TeachingStep(goal="Explain system calls", draw="App -> API -> Syscall", say="APIs wrap syscalls.")],
            quiz_prompt="Draw the path from a user API call to a kernel system call.",
            quiz_rubric=["Shows user/kernel boundary", "Identifies system-call interface"],
        ),
        ObjectiveChunk(
            number=2, slug="os-design-layered-policy-mechanism",
            title="OS Design, Layered Structure, and Policy vs Mechanism",
            concepts_md="Separating policy (what) from mechanism (how) improves flexibility; layered OS places hardware at layer 0.",
            worked_example="CPU timer mechanism vs scheduling quantum policy.",
            quiz_prompt="Sketch a layered OS and label layer 0 and the top layer.",
            quiz_rubric=["Layer 0 is hardware", "Highest layer is user interface"],
        ),
    ]


def _make_non_os_objectives() -> tuple[list[str], list[ObjectiveChunk]]:
    chunks = [
        "# Greedy Algorithms and Interval Scheduling\n\n"
        "## Activity Selection and Exchange Argument\n"
        "A **greedy algorithm** picks earliest **finish time** in **interval scheduling** via an **exchange argument**.\n\n"
        "## Huffman Coding and Minimum Spanning Trees\n"
        "**Huffman coding** builds prefix-free binary codes; **Kruskal's** and **Prim's** algorithms find MSTs."
    ]
    objs = [
        ObjectiveChunk(
            number=1, slug="greedy-choice-and-interval-scheduling",
            title="Greedy Choice Property and Interval Scheduling",
            concepts_md="Earliest finish time maximizes compatible intervals via the exchange argument.",
            worked_example="Sorting intervals by finish time in O(n log n).",
            quiz_prompt="Explain why earliest finish time beats shortest interval.",
            quiz_rubric=["Uses exchange argument or counterexample"],
        ),
        ObjectiveChunk(
            number=2, slug="huffman-coding-and-mst",
            title="Huffman Prefix Codes and Minimum Spanning Trees",
            concepts_md="Huffman merges lowest-frequency nodes; Kruskal adds cheapest safe edges without cycles.",
            worked_example="Building a Huffman tree for frequencies {5, 9, 12, 13, 16, 45}.",
            quiz_prompt="Construct a Huffman tree for a given frequency table.",
            quiz_rubric=["Merges two smallest frequencies repeatedly"],
        ),
    ]
    return chunks, objs


async def test_real_mock_exam_pdf_parses_60_questions_and_keys(tmp_path: Path) -> None:
    if not MOCK_EXAM_PDF.is_file():
        pytest.skip(f"Real mock exam PDF not found: {MOCK_EXAM_PDF}")

    res = await extract_document(
        MOCK_EXAM_PDF, tmp_path / "exam-assets",
        ocr_mode="standard", cache_dir=DOCLING_CACHE_DIR, python_executable=sys.executable,
    )
    questions, warnings = parse_exam_deterministically(res.markdown)

    assert len(questions) == 60
    assert sum(1 for q in questions if q.correct_answer) == 60
    assert warnings == []

    by_id = {q.question_id: q for q in questions}
    expected_ch2_keys = {"q-057": "A", "q-058": "C", "q-059": "B", "q-060": "A"}
    for qid, expected_key in expected_ch2_keys.items():
        assert qid in by_id
        assert by_id[qid].correct_answer == expected_key
        assert by_id[qid].question_type == "mcq"
        assert len(by_id[qid].options) == 4

    covered, excluded = extract_exam_scope_metadata(res.markdown, questions)
    assert covered == [2, 3, 5, 6, 8, 9]
    assert {1, 4, 7} <= set(excluded)

    ch2_keywords = (
        "# Chapter 2 - Operating-System Structures\n"
        "command interpreter shell CLI GUI system calls API POSIX "
        "policy mechanism layered operating-system design microkernel"
    )
    shortlisted = shortlist_exam_candidates("Chapter 2 Operating-System Structures", ch2_keywords, questions, cap=15)
    assert set(expected_ch2_keys) <= {q.question_id for q in shortlisted}

    # Exercise ExamVaultStore + QuizManager + deterministic MCQ grading on real parsed Ch 2 items.
    (tmp_path / "vault").mkdir()
    vm = VaultManager(tmp_path / "vault")
    vm.ensure_structure()
    store = ExamVaultStore(vm)
    style_profile = _build_deterministic_style_profile(questions, "Operating Systems AI Mock Exam").model_copy(
        update={"covered_chapters": covered, "excluded_chapters": excluded}
    )
    doc = ExamDocument(
        index=ExamIndex(
            slug="os-ai-mock-exam", title="Operating Systems AI Mock Exam", source_filename=MOCK_EXAM_PDF.name,
            source_hash="real-pdf-test", question_count=len(questions), has_answer_key=True,
            dominant_format="mcq", created_at="2026-12-29T00:00:00Z", updated_at="2026-12-29T00:00:00Z",
        ),
        style_profile=style_profile,
        questions=questions,
    )

    # Case 2 (W-ch01.pdf): strict chapter-scope guard enters style_only with 0 LLM calls.
    ch1_plan = await align_exam_to_lecture(
        doc,
        lecture_title="W-ch01",
        chunks=["# Chapter 1: Introduction\nMultiprogramming and processes overview."],
        llm_provider=_UnusedLLM(),
    )
    assert ch1_plan.alignment_mode == "style_only"
    assert ch1_plan.matched_cues == []

    # Case 1 (W-ch02.pdf): strict chapter-scope filter returns ONLY Q57-Q60 (zero Ch 3/5/6/8/9 leakage).
    ch2_scoped, ch2_warn = filter_exam_questions_by_scope(doc, 2)
    assert ch2_warn is None
    assert {q.question_id for q in ch2_scoped} == {"q-057", "q-058", "q-059", "q-060"}

    store.write_exam(doc)
    reloaded = store.read_exam("os-ai-mock-exam")
    ch2_objs = _make_ch2_objectives()
    plan = ExamAlignmentPlan(
        exam_slug=reloaded.index.slug, exam_title=reloaded.index.title,
        alignment_mode="matched_questions", style_profile=reloaded.style_profile,
        matched_cues=[
            MatchedExamCue(question_id="q-057", target_objective_number=1, target_topic="Command interpreter"),
            MatchedExamCue(question_id="q-060", target_objective_number=1, target_topic="System calls"),
            MatchedExamCue(question_id="q-058", target_objective_number=2, target_topic="Layered OS design"),
            MatchedExamCue(question_id="q-059", target_objective_number=2, target_topic="Policy vs mechanism"),
        ],
    )
    alignment = await build_lecture_exam_alignment(reloaded, plan, ch2_objs, llm_provider=_UnusedLLM())
    store.write_lecture_exam_alignment("w-ch02", alignment)

    qm = QuizManager(vm, "w-ch02")
    qm.start_quiz(ch2_objs[0], lesson_board_filename=None)
    client_items = qm.client_items()
    assert len(client_items) == 2
    assert all("correct_answer" not in item for item in client_items)

    current = qm.current_item()
    assert current is not None and current.exam_question_id == "q-057"
    grade = await grade_quiz_submission(
        item=current, objective=ch2_objs[0], language="en",
        llm_provider=_UnusedLLM(), vision_provider=None, selected_option="A",
    )
    assert grade.passed is True and grade.graded_via == "answer_key" and grade.correct_answer == "A"


@pytest.mark.skipif(
    os.environ.get("RUN_LIVE_EXAM_TEST") != "1",
    reason="Opt-in live exam alignment test (set RUN_LIVE_EXAM_TEST=1)",
)
async def test_live_exam_alignment_case1_case1b_case2(tmp_path: Path) -> None:
    for pdf in (MOCK_EXAM_PDF, CH01_PDF, CH02_PDF):
        if not pdf.is_file():
            pytest.skip(f"Missing real sample PDF: {pdf}")

    settings = SettingsStore().load()
    registry = ProviderRegistry(settings)
    llm = registry.get_llm()
    try:
        exam_res = await extract_document(MOCK_EXAM_PDF, tmp_path / "exam", cache_dir=DOCLING_CACHE_DIR, python_executable=sys.executable)
        questions, _ = parse_exam_deterministically(exam_res.markdown)
        style = await profile_exam_style(questions, exam_title="OS Mock Exam", llm_provider=llm)
        exam_doc = ExamDocument(
            index=ExamIndex(
                slug="os-mock-exam", title="OS Mock Exam", source_filename=MOCK_EXAM_PDF.name,
                source_hash="live", question_count=len(questions), has_answer_key=True,
                dominant_format=style.dominant_format, created_at="2026-12-29T00:00:00Z", updated_at="2026-12-29T00:00:00Z",
            ),
            style_profile=style, questions=questions,
        )
        deep_ch_ids = {q.question_id for q in questions if any(ch in q.section_hint for ch in ("Chapter 5", "Chapter 6", "Chapter 8", "Chapter 9"))}
        ch2_ids = {f"q-{n:03d}" for n in range(57, 61)}

        ch2_res = await extract_document(CH02_PDF, tmp_path / "ch02", cache_dir=DOCLING_CACHE_DIR, python_executable=sys.executable)
        ch2_objs = _make_ch2_objectives()
        plan1 = await align_exam_to_lecture(exam_doc, lecture_title="W-ch02", chunks=_chunk_markdown(ch2_res.markdown, 1800), llm_provider=llm, existing_objectives=ch2_objs)
        align1 = await build_lecture_exam_alignment(exam_doc, plan1, ch2_objs, llm_provider=llm)
        assert align1.alignment_mode == "matched_questions"
        assert set(align1.matched_question_ids) & ch2_ids
        assert not (set(align1.matched_question_ids) & deep_ch_ids)

        ch1_res = await extract_document(CH01_PDF, tmp_path / "ch01", cache_dir=DOCLING_CACHE_DIR, python_executable=sys.executable)
        plan1b = await align_exam_to_lecture(exam_doc, lecture_title="W-ch01", chunks=_chunk_markdown(ch1_res.markdown, 1800), llm_provider=llm)
        assert not ({c.question_id for c in plan1b.matched_cues} & deep_ch_ids)

        greedy_chunks, greedy_objs = _make_non_os_objectives()
        plan2 = await align_exam_to_lecture(exam_doc, lecture_title="Lab 9 - Greedy Algorithms", chunks=greedy_chunks, llm_provider=llm, existing_objectives=greedy_objs)
        align2 = await build_lecture_exam_alignment(exam_doc, plan2, greedy_objs, llm_provider=llm)
        assert align2.alignment_mode == "style_only" and align2.matched_question_ids == []
        gen_items = [it for items in align2.objective_quizzes.values() for it in items]
        assert gen_items and all(it.source == "exam_style_generated" and it.format == "mcq" for it in gen_items)
    finally:
        await registry.aclose()
