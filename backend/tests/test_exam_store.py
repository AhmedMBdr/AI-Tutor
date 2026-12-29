from __future__ import annotations

from pathlib import Path

import pytest

from app.prep.token_budget import enforce_objective_token_cap, estimate_tokens
from app.vault.exam_models import (
    ExamDocument,
    ExamIndex,
    ExamOption,
    ExamQuestion,
    ExamStyleProfile,
    LectureExamAlignment,
    QuizItem,
)
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager, VaultNotFoundError, VaultPathEscapeError
from app.vault.models import LectureIndex, ObjectiveChunk


def _sample_exam(slug: str, title: str = "OS Mock") -> ExamDocument:
    return ExamDocument(
        index=ExamIndex(
            slug=slug,
            title=title,
            source_filename="os-mock.pdf",
            source_hash="deadbeef",
            question_count=2,
            has_answer_key=True,
            dominant_format="mcq",
            created_at="2026-12-29T10:00:00Z",
            updated_at="2026-12-29T10:00:00Z",
            warnings=["Page 2 table header faint"],
        ),
        style_profile=ExamStyleProfile(
            dominant_format="mcq",
            option_count=4,
            difficulty="applied",
            phrasing_style="Short scenario stems asking for concrete calculations",
            distractor_style="Off-by-one page sizes and swapped VPN/offset bits",
            has_answer_key=True,
            section_summary=["Part A: Virtual Memory MCQs"],
            style_summary="Applied 4-choice MCQs on address translation.",
        ),
        questions=[
            ExamQuestion(
                question_id="q1",
                number=1,
                section_hint="Part A",
                question_type="mcq",
                stem="With 4 KB pages, how many bits are used for the offset?",
                options=[
                    ExamOption(label="A", text="10"),
                    ExamOption(label="B", text="12"),
                    ExamOption(label="C", text="14"),
                    ExamOption(label="D", text="16"),
                ],
                correct_answer="B",
                explanation_hint="4 KB = 2^12 bytes.",
                topic_tags=["paging", "offset"],
            ),
            ExamQuestion(
                question_id="q2",
                number=2,
                section_hint="Part B",
                question_type="whiteboard_draw",
                stem="Sketch the TLB lookup path on a TLB miss.",
                correct_answer="CPU checks TLB -> miss -> page table walk -> update TLB.",
                topic_tags=["tlb"],
            ),
        ],
    )


def test_exam_crud_round_trip_and_slug_uniqueness(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    store = ExamVaultStore(vault)

    slug1 = store.allocate_exam_slug("OS Mock")
    assert slug1 == "os-mock"
    doc1 = _sample_exam(slug1, title="OS Mock")
    store.write_exam(doc1)

    slug2 = store.allocate_exam_slug("OS Mock")
    assert slug2 == "os-mock-2"
    doc2 = _sample_exam(slug2, title="OS Mock")
    store.write_exam(doc2)

    listed = store.list_exams()
    assert [item.slug for item in listed] == ["os-mock", "os-mock-2"]
    assert store.read_exam(slug1) == doc1
    assert store.read_exam(slug2) == doc2

    store.delete_exam(slug1)
    assert [item.slug for item in store.list_exams()] == ["os-mock-2"]
    with pytest.raises(VaultNotFoundError):
        store.read_exam(slug1)


def test_exam_store_rejects_path_traversal(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    store = ExamVaultStore(vault)

    with pytest.raises(VaultPathEscapeError):
        store.read_exam("../secrets")
    with pytest.raises(VaultPathEscapeError):
        store.delete_exam("../../x")
    with pytest.raises(VaultPathEscapeError):
        store.exam_dir(r"C:\Windows")
    with pytest.raises(VaultPathEscapeError):
        store.read_grounded_markdown("../escape")
    with pytest.raises(VaultPathEscapeError):
        store.read_lecture_exam_alignment("a/b")


def test_grounded_markdown_and_alignment_sidecar_round_trip(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()
    store = ExamVaultStore(vault)

    assert store.read_grounded_markdown("os-09") is None
    assert store.read_lecture_exam_alignment("os-09") is None
    assert store.delete_lecture_exam_alignment("os-09") is False

    grounded = "# Lecture 09\n\n## Page 1\nPaging maps virtual pages to frames."
    store.write_grounded_markdown("os-09", grounded)
    assert store.read_grounded_markdown("os-09") == grounded

    alignment = LectureExamAlignment(
        exam_slug="os-mock",
        exam_title="OS Mock",
        alignment_mode="matched_questions",
        style_summary="Applied 4-choice MCQs on address translation.",
        matched_question_ids=["q1"],
        objective_quizzes={
            2: [
                QuizItem(
                    item_id="quiz-2-1",
                    format="mcq",
                    source="exam_matched",
                    exam_question_id="q1",
                    prompt="With 4 KB pages, how many bits are used for the offset?",
                    options=[
                        ExamOption(label="A", text="10"),
                        ExamOption(label="B", text="12"),
                    ],
                    correct_answer="B",
                    rubric=["States 2^12 = 4096"],
                    explanation_hint="4 KB = 2^12 bytes.",
                )
            ]
        },
        updated_at="2026-12-29T10:05:00Z",
    )
    sidecar_path = store.write_lecture_exam_alignment("os-09", alignment)
    assert sidecar_path.name == "exam-alignment.json"

    reloaded = store.read_lecture_exam_alignment("os-09")
    assert reloaded == alignment
    assert 2 in reloaded.objective_quizzes
    assert reloaded.objective_quizzes[2][0].correct_answer == "B"

    assert store.delete_lecture_exam_alignment("os-09") is True
    assert store.read_lecture_exam_alignment("os-09") is None


def test_objective_exam_focus_round_trip_and_trimmed_first(tmp_path: Path) -> None:
    vault = VaultManager(tmp_path)
    vault.ensure_structure()

    obj = ObjectiveChunk(
        number=1,
        slug="paging",
        title="Paging Basics",
        concepts_md="Virtual pages map to physical frames via a page table.",
        misconceptions=["Confusing page table index with byte offset"],
        exam_focus=[
            "Expect 4-choice MCQ calculating offset bits from page size.",
            "Watch for distractors swapping VPN and offset bit widths.",
        ],
        quiz_prompt="Compute offset bits for 8 KB pages.",
        quiz_rubric=["13 bits"],
        token_count=90,
    )
    index = LectureIndex(
        slug="os-09",
        title="OS 09",
        source_filename="os09.pdf",
        source_hash="abc",
        created_at="2026-12-29T10:00:00Z",
        updated_at="2026-12-29T10:00:00Z",
        exam_slug="os-mock",
        exam_title="OS Mock",
        exam_alignment_mode="matched_questions",
        matched_exam_question_count=1,
    )
    vault.write_lecture(index, [obj])

    reloaded = vault.read_objective("os-09", 1)
    assert reloaded.exam_focus == obj.exam_focus
    raw_md = (vault.lecture_dir("os-09") / "obj-01-paging.md").read_text(encoding="utf-8")
    assert "## Exam Focus" in raw_md
    assert "## Exam Focus" not in reloaded.concepts_md

    summaries = vault.list_lectures()
    assert summaries[0].exam_slug == "os-mock"
    assert summaries[0].exam_title == "OS Mock"
    assert summaries[0].exam_alignment_mode == "matched_questions"
    assert summaries[0].matched_exam_question_count == 1

    # Verify enforce_objective_token_cap trims exam_focus BEFORE misconceptions / concepts_md
    oversized = ObjectiveChunk(
        number=1,
        slug="paging",
        title="Paging Basics",
        concepts_md="Virtual pages map to physical frames.",
        misconceptions=["Keep this misconception intact."],
        exam_focus=[
            "Long exam focus bullet explaining edge cases in multi-level page tables. " * 12,
            "Second long exam focus bullet about TLB reach and huge pages. " * 12,
        ],
        quiz_prompt="Compute offset bits.",
        quiz_rubric=["13 bits"],
    )
    baseline_without_focus = estimate_tokens(
        "Paging Basics\n\nVirtual pages map to physical frames.\n\nKeep this misconception intact.\n\nCompute offset bits.\n\n13 bits"
    )
    capped = enforce_objective_token_cap(oversized, max_tokens=baseline_without_focus + 5)
    assert capped.token_count <= baseline_without_focus + 5
    assert capped.misconceptions == ["Keep this misconception intact."]
    assert capped.concepts_md == "Virtual pages map to physical frames."
    assert len(capped.exam_focus) < len(oversized.exam_focus) or capped.exam_focus == []
