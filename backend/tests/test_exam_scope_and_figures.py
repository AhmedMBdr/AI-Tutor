from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.api.system import get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings
from app.prep.exam_scope import (
    attach_exam_figures,
    detect_lecture_chapter,
    extract_exam_scope_metadata,
    filter_exam_questions_by_scope,
    merge_exams_for_alignment,
    resolve_effective_style_format,
    resolve_exam_slugs,
)
from app.prep.models import AlignExamRequest, ExtractedDiagram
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
from app.vault.manager import VaultManager, VaultPathEscapeError
from app.vault.models import LectureIndex, LectureSummary

_PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _make_exam(
    slug: str,
    title: str,
    questions: list[ExamQuestion],
    *,
    dominant_format: str = "mcq",
    covered_chapters: list[int] | None = None,
    excluded_chapters: list[int] | None = None,
    option_count: int = 4,
) -> ExamDocument:
    return ExamDocument(
        index=ExamIndex(
            slug=slug,
            title=title,
            source_filename=f"{slug}.pdf",
            source_hash=f"hash-{slug}",
            question_count=len(questions),
            has_answer_key=any(bool(q.correct_answer) for q in questions),
            dominant_format=dominant_format,
            created_at="2026-12-30T10:00:00Z",
            updated_at="2026-12-30T10:00:00Z",
        ),
        style_profile=ExamStyleProfile(
            dominant_format=dominant_format,  # type: ignore[arg-type]
            option_count=option_count,
            difficulty="conceptual",
            has_answer_key=any(bool(q.correct_answer) for q in questions),
            covered_chapters=covered_chapters or [],
            excluded_chapters=excluded_chapters or [],
            style_summary=f"{title} summary.",
        ),
        questions=questions,
    )


def test_resolve_exam_slugs_handles_single_list_json_csv_and_dedupes() -> None:
    assert resolve_exam_slugs() == []
    assert resolve_exam_slugs(exam_slug="  os-mock  ") == ["os-mock"]
    assert resolve_exam_slugs(exam_slugs=["a", "b", "a", " "]) == ["a", "b"]
    assert resolve_exam_slugs(exam_slugs='["ch1-quiz", "os-mock", "ch1-quiz"]') == [
        "ch1-quiz",
        "os-mock",
    ]
    assert resolve_exam_slugs(exam_slugs="os-mock, ch1-quiz , os-mock") == [
        "os-mock",
        "ch1-quiz",
    ]
    assert resolve_exam_slugs(exam_slug="os-mock", exam_slugs=["ch1-quiz", "os-mock"]) == [
        "ch1-quiz",
        "os-mock",
    ]


def test_attach_exam_figures_maps_inline_and_visual_cue_images_and_cleans_stem() -> None:
    markdown = (
        "[page 1]\n"
        "1. Refer to the diagram below ($2^{12}$ bytes): ![Diagram 1](assets/fig-001.png)\n"
        "A. 10 bits\n"
        "B. 12 bits\n\n"
        "2. What is thrashing?\n"
        "A. Excessive paging\n"
        "B. CPU idling\n\n"
        "[page 2]\n"
        "3. Based on the figure below, which transition moves a process to Ready?\n"
        "A. Dispatch\n"
        "B. I/O complete\n\n"
        "4. Define mutual exclusion.\n\n"
        "<!-- DIAGRAM:fig-002 -->\n"
        "![Process States](assets/fig-002.png)\n"
    )
    questions = [
        ExamQuestion(
            question_id="q-001",
            number=1,
            question_type="mcq",
            stem="Refer to the diagram below ($2^{12}$ bytes): ![Diagram 1](assets/fig-001.png)",
            options=[
                ExamOption(label="A", text="10 bits"),
                ExamOption(label="B", text="12 bits"),
            ],
            correct_answer="B",
        ),
        ExamQuestion(
            question_id="q-002",
            number=2,
            question_type="mcq",
            stem="What is thrashing?",
            options=[
                ExamOption(label="A", text="Excessive paging"),
                ExamOption(label="B", text="CPU idling"),
            ],
            correct_answer="A",
        ),
        ExamQuestion(
            question_id="q-003",
            number=3,
            question_type="mcq",
            stem="Based on the figure below, which transition moves a process to Ready?",
            options=[
                ExamOption(label="A", text="Dispatch"),
                ExamOption(label="B", text="I/O complete"),
            ],
            correct_answer="B",
        ),
        ExamQuestion(
            question_id="q-004",
            number=4,
            question_type="short_answer",
            stem="Define mutual exclusion.",
        ),
    ]
    extracted = [
        ExtractedDiagram(
            diagram_id="fig-001",
            filename="fig-001.png",
            page_number=1,
            caption="Page table diagram",
        ),
        ExtractedDiagram(
            diagram_id="fig-002",
            filename="fig-002.png",
            page_number=2,
            caption="Process state transitions",
        ),
    ]

    updated, diagrams = attach_exam_figures(markdown, questions, extracted)

    assert updated[0].figure_refs == ["fig-001.png"]
    assert "![Diagram 1]" not in updated[0].stem
    assert "assets/fig-001.png" not in updated[0].stem
    assert "$2^{12}$" in updated[0].stem
    assert updated[0].options == questions[0].options

    assert updated[1].figure_refs == []
    assert updated[2].figure_refs == ["fig-002.png"]
    assert updated[3].figure_refs == []

    assert [d.filename for d in diagrams] == ["fig-001.png", "fig-002.png"]
    assert diagrams[0].caption == "Page table diagram"
    assert diagrams[1].page_number == 2


def test_exam_asset_endpoint_serves_png_and_blocks_path_traversal(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))

    vm = VaultManager(vault)
    vm.ensure_structure()
    exam_store = ExamVaultStore(vm)
    assets_dir = exam_store.exam_assets_dir("os-midterm")
    assets_dir.mkdir(parents=True, exist_ok=True)
    (assets_dir / "fig-001.png").write_bytes(_PNG_1X1)
    (exam_store.exam_dir("os-midterm") / "exam.json").write_text("{}", encoding="utf-8")

    with pytest.raises(VaultPathEscapeError):
        exam_store.resolve_exam_asset("os-midterm", "../exam.json")
    with pytest.raises(VaultPathEscapeError):
        exam_store.resolve_exam_asset("os-midterm", "/etc/passwd")

    app.dependency_overrides[get_settings_store] = lambda: store
    try:
        with TestClient(app) as client:
            ok = client.get("/api/exams/os-midterm/assets/fig-001.png")
            assert ok.status_code == 200
            assert ok.content == _PNG_1X1

            missing = client.get("/api/exams/os-midterm/assets/missing.png")
            assert missing.status_code == 404

            escape_rel = client.get("/api/exams/os-midterm/assets/..%2Fexam.json")
            assert escape_rel.status_code == 400

            escape_abs = client.get("/api/exams/os-midterm/assets/%2Fetc%2Fpasswd")
            assert escape_abs.status_code == 400
    finally:
        app.dependency_overrides.clear()


def test_extract_scope_and_detect_lecture_chapter_handles_mock_exam_and_non_numbered_decks() -> None:
    markdown = (
        "# Operating Systems Mock Exam\n\n"
        "Note: no slide decks for Chapters 4 or 7 were present, so those chapters are not "
        "assessed here. Chapter 1 appears in the supplied reference only as general "
        "background and is not assigned a separate question block.\n\n"
        "## Chapter 2 - OS Structures\n"
        "1. What is a system call?\n"
    )
    questions = [
        ExamQuestion(
            question_id=f"q-{idx:03d}",
            number=idx,
            section_hint=f"Chapter {ch}",
            stem=f"Question on chapter {ch}",
        )
        for idx, ch in enumerate([2, 3, 5, 6, 8, 9], start=1)
    ]

    covered, excluded = extract_exam_scope_metadata(markdown, questions)
    assert covered == [2, 3, 5, 6, 8, 9]
    assert {1, 4, 7} <= set(excluded)

    assert detect_lecture_chapter("W-ch01.pdf", "Chapter 1: Introduction") == 1
    assert detect_lecture_chapter("W-ch02.pdf", "") == 2
    assert detect_lecture_chapter("Lab 9 - Greedy Algorithms.pdf", "# Lab 9") is None
    assert detect_lecture_chapter("Week 4 - Paging", "") is None
    assert detect_lecture_chapter("Cache Architecture 2.pdf", "") is None


def test_per_exam_scope_before_merge_preserves_ch1_quiz_bank_alongside_mock_exam() -> None:
    exam_a = _make_exam(
        "os-mock",
        "OS Mock Exam",
        [
            ExamQuestion(
                question_id=f"q-{idx:03d}",
                number=idx,
                section_hint=f"Chapter {ch}",
                question_type="mcq",
                stem=f"Mock question for chapter {ch}",
                options=[ExamOption(label="A", text="1"), ExamOption(label="B", text="2")],
            )
            for idx, ch in enumerate([2, 3, 5, 6, 8, 9], start=1)
        ],
        covered_chapters=[2, 3, 5, 6, 8, 9],
        excluded_chapters=[1, 4, 7],
    )
    exam_b = _make_exam(
        "ch1-quiz",
        "Chapter 1 Quiz Bank",
        [
            ExamQuestion(
                question_id=f"q-{idx:03d}",
                number=idx,
                section_hint="Chapter 1",
                question_type="mcq",
                stem=f"Ch1 MCQ {idx}",
                options=[ExamOption(label="A", text="x"), ExamOption(label="B", text="y")],
                correct_answer="A",
            )
            for idx in range(1, 4)
        ],
        covered_chapters=[1],
        excluded_chapters=[],
    )

    kept_a, warn_a = filter_exam_questions_by_scope(exam_a, lecture_chapter=1)
    assert kept_a == []
    assert warn_a is not None

    merged, warnings = merge_exams_for_alignment([exam_a, exam_b], lecture_chapter=1)
    assert len(warnings) == 1
    assert "Chapter 1" in warnings[0]
    assert len(merged.questions) == 3
    assert all(q.source_exam_slug == "ch1-quiz" for q in merged.questions)
    assert [q.question_id for q in merged.questions] == [
        "ch1-quiz::q-001",
        "ch1-quiz::q-002",
        "ch1-quiz::q-003",
    ]


def test_mixed_multi_exam_resolves_majority_concrete_format() -> None:
    mcq_exam = _make_exam(
        "mcq-bank",
        "MCQ Bank",
        [
            ExamQuestion(
                question_id=f"q-{i:03d}",
                number=i,
                question_type="mcq",
                stem=f"MCQ {i}",
                options=[ExamOption(label="A", text="a"), ExamOption(label="B", text="b")],
            )
            for i in range(1, 5)
        ],
        dominant_format="mcq",
        option_count=4,
    )
    sa_exam = _make_exam(
        "written-exam",
        "Written Exam",
        [
            ExamQuestion(
                question_id=f"q-{i:03d}",
                number=i,
                question_type="short_answer",
                stem=f"Explain concept {i}",
            )
            for i in range(1, 3)
        ],
        dominant_format="short_answer",
        option_count=0,
    )

    merged, warnings = merge_exams_for_alignment([mcq_exam, sa_exam])
    assert warnings == []
    assert merged.style_profile.dominant_format == "mixed"
    assert resolve_effective_style_format(merged) == "mcq"

    # Tie between mcq and short_answer breaks to mcq
    tie_exam = _make_exam(
        "tie",
        "Tie Exam",
        [
            ExamQuestion(question_id="q-001", number=1, question_type="mcq", stem="M1"),
            ExamQuestion(question_id="q-002", number=2, question_type="short_answer", stem="S1"),
        ],
        dominant_format="mixed",
    )
    assert resolve_effective_style_format(tie_exam) == "mcq"

    # Majority short_answer wins over mcq + whiteboard_draw
    sa_majority = _make_exam(
        "sa-maj",
        "SA Majority",
        [
            ExamQuestion(question_id="q-001", number=1, question_type="mcq", stem="M1"),
            ExamQuestion(question_id="q-002", number=2, question_type="short_answer", stem="S1"),
            ExamQuestion(question_id="q-003", number=3, question_type="short_answer", stem="S2"),
            ExamQuestion(question_id="q-004", number=4, question_type="whiteboard_draw", stem="W1"),
            ExamQuestion(question_id="q-005", number=5, question_type="whiteboard_draw", stem="W2"),
        ],
        dominant_format="mixed",
    )
    assert resolve_effective_style_format(sa_majority) == "short_answer"

    # Whiteboard only if all questions are whiteboard_draw
    wb_only = _make_exam(
        "wb-only",
        "Whiteboard Exam",
        [
            ExamQuestion(question_id="q-001", number=1, question_type="whiteboard_draw", stem="Sketch A"),
            ExamQuestion(question_id="q-002", number=2, question_type="whiteboard_draw", stem="Draw B"),
        ],
        dominant_format="mixed",
    )
    assert resolve_effective_style_format(wb_only) == "whiteboard_draw"


def test_backward_compatible_pre_phase_7_schemas() -> None:
    doc = ExamDocument.model_validate(
        {
            "index": {
                "slug": "legacy-exam",
                "title": "Legacy Exam",
                "source_filename": "legacy.pdf",
                "source_hash": "abc",
                "created_at": "2026-12-28T00:00:00Z",
                "updated_at": "2026-12-28T00:00:00Z",
            },
            "style_profile": {"dominant_format": "mcq"},
            "questions": [
                {"question_id": "q-001", "number": 1, "stem": "Legacy question"}
            ],
        }
    )
    assert doc.index.diagram_count == 0
    assert doc.diagrams == []
    assert doc.style_profile.covered_chapters == []
    assert doc.style_profile.excluded_chapters == []
    assert doc.questions[0].figure_refs == []
    assert doc.questions[0].source_exam_slug is None

    alignment = LectureExamAlignment.model_validate(
        {
            "exam_slug": "legacy-exam",
            "exam_title": "Legacy Exam",
            "alignment_mode": "matched_questions",
            "objective_quizzes": {
                1: [
                    QuizItem(
                        item_id="quiz-1-1",
                        format="mcq",
                        source="exam_matched",
                        prompt="Legacy prompt",
                    ).model_dump(exclude={"source_exam_slug", "figure_urls", "figure_captions"})
                ]
            },
        }
    )
    assert alignment.exam_slugs == []
    assert alignment.exam_titles == []
    assert alignment.objective_quizzes[1][0].figure_urls == []
    assert alignment.objective_quizzes[1][0].figure_captions == []
    assert alignment.objective_quizzes[1][0].source_exam_slug is None

    lec_idx = LectureIndex.model_validate(
        {
            "slug": "lec-1",
            "title": "Lec 1",
            "source_filename": "lec1.pdf",
            "source_hash": "123",
            "created_at": "2026-12-28T00:00:00Z",
            "updated_at": "2026-12-28T00:00:00Z",
        }
    )
    assert lec_idx.exam_slugs == []
    assert lec_idx.exam_titles == []

    lec_sum = LectureSummary.model_validate(
        {
            "slug": "lec-1",
            "title": "Lec 1",
            "source_filename": "lec1.pdf",
            "objective_count": 1,
            "diagram_count": 0,
            "updated_at": "2026-12-28T00:00:00Z",
        }
    )
    assert lec_sum.exam_slugs == []
    assert lec_sum.exam_titles == []

    req = AlignExamRequest.model_validate({"exam_slug": "legacy-exam"})
    assert req.exam_slugs == []


def test_extract_scope_handles_oxford_comma_and_wrapped_pdf_lines() -> None:
    markdown = (
        "# CS 301 Mock Exam\n\n"
        "Chapters 1, 4, and 7 are not covered on this exam.\n"
        "Chapter 10 appears in the supplied reference\n"
        "only as general background and is not\n"
        "assigned a separate question block.\n"
        "## Chapter 2 - Processes\n"
        "1. What is a PCB?\n"
    )
    questions = [
        ExamQuestion(
            question_id="q-001",
            number=1,
            section_hint="Chapters 2, 3, and 5",
            stem="What is a PCB?",
        )
    ]

    covered, excluded = extract_exam_scope_metadata(markdown, questions)
    assert covered == [2, 3, 5]
    assert {1, 4, 7, 10} <= set(excluded)


def test_attach_exam_figures_preserves_code_indentation_in_stems() -> None:
    indented_code_stem = (
        "What does this Python function return?\n"
        "```python\n"
        "def fib(n):\n"
        "    if n <= 1:\n"
        "        return n\n"
        "    return fib(n - 1) + fib(n - 2)\n"
        "```"
    )
    mixed_stem = (
        "Trace the circuit in ![Diagram 1](assets/fig-001.png) for this code:\n"
        "    if ready:\n"
        "        dispatch()"
    )
    questions = [
        ExamQuestion(
            question_id="q-001",
            number=1,
            question_type="short_answer",
            stem=indented_code_stem,
        ),
        ExamQuestion(
            question_id="q-002",
            number=2,
            question_type="short_answer",
            stem=mixed_stem,
        ),
    ]
    extracted = [
        ExtractedDiagram(
            diagram_id="fig-001",
            filename="fig-001.png",
            page_number=1,
            caption="Circuit",
        )
    ]

    updated, _ = attach_exam_figures("", questions, extracted)
    assert updated[0].stem == indented_code_stem
    assert updated[1].figure_refs == ["fig-001.png"]
    assert "![Diagram 1]" not in updated[1].stem
    assert "    if ready:\n        dispatch()" in updated[1].stem
