from __future__ import annotations

import json
from pathlib import Path
import time

from fastapi.testclient import TestClient

from app.api.prep import get_prep_job_manager
from app.api.system import get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings
from app.prep.exam_aligner import ExamAlignmentPlan, MatchedExamCue
from app.prep.lesson_builder import PrepJobManager
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.objective_builder import build_objectives
from app.prep.token_budget import MAX_OBJECTIVE_TOKENS
from app.providers.base import LLMProvider, LLMRequest, LLMResponse
from app.providers.registry import ProviderRegistry
from app.vault.exam_models import (
    ExamDocument,
    ExamIndex,
    ExamOption,
    ExamQuestion,
    ExamStyleProfile,
)
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager


class _ExamPrepLLM(LLMProvider):
    """Deterministic LLM stub covering exam alignment, style quizzes, outline, and objectives."""

    def __init__(self) -> None:
        self.calls: list[LLMRequest] = []
        self._obj_idx = 0

    @property
    def provider_id(self) -> str:
        return "fake_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        self.calls.append(request)
        schema_name = (
            (request.response_format or {}).get("json_schema", {}).get("name", "")
        )
        if schema_name == "exam_alignment":
            text = json.dumps(
                {
                    "matched_questions": [
                        {
                            "question_id": "q1",
                            "target_objective_number": 1,
                            "target_topic": "Virtual Address Splitting",
                            "teaching_emphasis": "Emphasize separating VPN bits from page offset bits.",
                            "distractor_trap": "Students confuse offset width with frame count.",
                        }
                    ],
                    "lecture_focus_notes": [
                        "Drill VPN vs offset bit extraction on 4KB pages.",
                    ],
                }
            )
        elif schema_name == "quiz_style_items":
            text = json.dumps(
                {
                    "items": [
                        {
                            "format": "mcq",
                            "prompt": "What does a TLB hit avoid during address translation?",
                            "options": [
                                {"label": "A", "text": "Accessing the page table in RAM"},
                                {"label": "B", "text": "Computing the page offset"},
                                {"label": "C", "text": "Reading the physical data word"},
                                {"label": "D", "text": "Using virtual addresses"},
                            ],
                            "correct_answer": "A",
                            "rubric": ["Identifies avoiding the RAM page-table lookup"],
                            "explanation_hint": "TLB caches recent VPN-to-frame mappings.",
                        }
                    ]
                }
            )
        elif schema_name == "lesson_outline":
            text = json.dumps(
                {
                    "objectives": [
                        {
                            "title": "Virtual Address Splitting",
                            "goal": "Split a virtual address into VPN and offset.",
                            "parts": [1],
                            "prerequisites": ["Binary addresses"],
                        },
                        {
                            "title": "TLB Lookup Latency",
                            "goal": "Compute effective access time with a TLB.",
                            "parts": [1],
                            "prerequisites": ["Virtual Address Splitting"],
                        },
                    ]
                }
            )
        else:
            payloads = [
                {
                    "title": "Virtual Address Splitting",
                    "why_it_matters": "Isolates process address spaces cleanly.",
                    "intuition": "Like chapter number plus page number in a book.",
                    "prerequisites": ["Binary addresses"],
                    "concepts_md": "Virtual memory splits every virtual address into VPN and page offset.",
                    "worked_example": "VA 0x1024 with 4096-byte pages yields VPN 1 and offset 0x024.",
                    "code_and_equations": ["PA = frame * 4096 + offset"],
                    "teaching_steps": [
                        {
                            "goal": "Split address bits",
                            "draw": "Draw VA 0x1024 split into VPN=1 | offset=0x024",
                            "say": "Lower 12 bits stay unchanged as the page offset.",
                        }
                    ],
                    "misconceptions": ["Translating the page offset bits"],
                    "quiz_prompt": "Split VA 0x2048 for 4KB pages.",
                    "quiz_rubric": ["Finds VPN=2", "Keeps offset=0x048"],
                    "source_pages": [1],
                    "diagram_refs": ["fig-001"],
                },
                {
                    "title": "TLB Lookup Latency",
                    "why_it_matters": "Avoids an extra RAM read on every memory reference.",
                    "intuition": "A sticky note of recent translations on the CPU.",
                    "prerequisites": ["Virtual Address Splitting"],
                    "concepts_md": "The TLB caches recent VPN-to-frame translations.",
                    "worked_example": "Hit=0.9, t_tlb=10ns, t_mem=100ns -> EAT = 120ns.",
                    "code_and_equations": [
                        "EAT = hit*(t_tlb + t_mem) + (1 - hit)*(t_tlb + 2*t_mem)"
                    ],
                    "teaching_steps": [
                        {
                            "goal": "Trace TLB hit vs miss",
                            "draw": "Draw TLB cache before Page Table with hit=0.9",
                            "say": "Check the TLB before walking the page table.",
                        }
                    ],
                    "misconceptions": ["Omitting t_tlb on a TLB miss"],
                    "quiz_prompt": "Compute EAT for 90% TLB hit rate.",
                    "quiz_rubric": ["Includes t_tlb in both hit and miss paths"],
                    "source_pages": [2],
                    "diagram_refs": [],
                },
            ]
            item = payloads[self._obj_idx % len(payloads)]
            self._obj_idx += 1
            text = json.dumps(item)
        return LLMResponse(text=text, completion_tokens=200, model="fake")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


def _seed_exam(vault: Path, slug: str = "os-midterm") -> ExamDocument:
    vm = VaultManager(vault)
    vm.ensure_structure()
    store = ExamVaultStore(vm)
    doc = ExamDocument(
        index=ExamIndex(
            slug=slug,
            title="OS Midterm 2026",
            source_filename="os-midterm.pdf",
            source_hash="examhash123",
            question_count=2,
            has_answer_key=True,
            dominant_format="mcq",
            created_at="2026-12-28T00:00:00Z",
            updated_at="2026-12-28T00:00:00Z",
        ),
        style_profile=ExamStyleProfile(
            dominant_format="mcq",
            option_count=4,
            difficulty="applied",
            phrasing_style="Short numerical scenarios",
            distractor_style="Off-by-one bit widths",
            has_answer_key=True,
            style_summary="4-choice applied paging MCQs",
        ),
        questions=[
            ExamQuestion(
                question_id="q1",
                number=1,
                section_hint="Paging",
                question_type="mcq",
                stem="For 4KB pages, how many bits form the virtual address page offset?",
                options=[
                    ExamOption(label="A", text="10 bits"),
                    ExamOption(label="B", text="12 bits (SECRET_ANSWER_TOKEN_Q1)"),
                    ExamOption(label="C", text="16 bits"),
                    ExamOption(label="D", text="20 bits"),
                ],
                correct_answer="B",
                explanation_hint="2^12 = 4096 bytes per page.",
                topic_tags=["paging", "virtual-address", "offset"],
            ),
            ExamQuestion(
                question_id="q2",
                number=2,
                section_hint="Scheduling",
                question_type="mcq",
                stem="Which scheduler guarantees no starvation for CPU-bound tasks?",
                options=[
                    ExamOption(label="A", text="Round Robin"),
                    ExamOption(label="B", text="SJF"),
                ],
                correct_answer="A",
                topic_tags=["scheduling"],
            ),
        ],
    )
    store.write_exam(doc)
    return doc


def _poll_job(client: TestClient, job_id: str) -> dict:
    status = None
    for _ in range(100):
        status = client.get(f"/api/prep/jobs/{job_id}").json()
        if status["stage"] in ("ready", "failed"):
            return status
        time.sleep(0.01)
    raise AssertionError(f"Job {job_id} did not finish; last status={status}")


def _make_test_env(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)
    llm = _ExamPrepLLM()
    reg._llm = llm  # type: ignore[assignment]
    extractor_calls: list[Path] = []

    async def fake_extractor(input_path: Path, assets_dir: Path, **kw):
        extractor_calls.append(input_path)
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
        return ExtractionResult(
            markdown=(
                "# OS Paging\n[page 1]\n<!-- DIAGRAM:fig-001 -->\n"
                "Virtual memory splits virtual addresses into VPN and page offset for 4KB pages.\n"
                "[page 2]\nTLB lookup latency determines effective access time."
            ),
            diagrams=[
                ExtractedDiagram(
                    diagram_id="fig-001",
                    filename="fig-001.png",
                    page_number=1,
                    caption="Paging",
                )
            ],
            page_count=2,
            ocr_engine_used="rapidocr_en",
        )

    mgr = PrepJobManager(store, reg, extractor=fake_extractor)
    return vault, store, reg, llm, mgr, extractor_calls


def test_fresh_upload_with_exam_writes_grounded_md_and_alignment(tmp_path: Path):
    vault, store, reg, llm, mgr, extractor_calls = _make_test_env(tmp_path)
    _seed_exam(vault, "os-midterm")

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            resp = client.post(
                "/api/prep/upload",
                files={"file": ("OS-Paging.pdf", b"%PDF-1.4 paging", "application/pdf")},
                data={"vision_mode": "skip", "exam_slug": "os-midterm", "exam_mode": "auto"},
            )
            assert resp.status_code == 202, resp.text
            job = _poll_job(client, resp.json()["job_id"])
            assert job["stage"] == "ready", job
            slug = job["lecture_slug"]
            assert slug is not None
            assert len(extractor_calls) == 1

            vm = VaultManager(vault)
            lec_dir = vm.lecture_dir(slug)
            assert (lec_dir / "grounded.md").is_file()
            assert (lec_dir / "exam-alignment.json").is_file()

            detail = vm.read_lecture_detail(slug)
            assert detail.index.exam_slug == "os-midterm"
            assert detail.index.exam_title == "OS Midterm 2026"
            assert detail.index.exam_alignment_mode == "matched_questions"
            assert detail.index.matched_exam_question_count == 1

            assert any(obj.exam_focus for obj in detail.objectives)
            assert all(1 <= obj.token_count <= MAX_OBJECTIVE_TOKENS for obj in detail.objectives)

            # Never leak correct_answer option text into objective prompts or obj-XX-*.md
            for call in llm.calls:
                schema = (call.response_format or {}).get("json_schema", {}).get("name", "")
                if schema in ("lesson_outline", "lesson_objective"):
                    joined = "\n".join(m.content for m in call.messages)
                    assert "SECRET_ANSWER_TOKEN_Q1" not in joined
            for md_file in lec_dir.glob("obj-*.md"):
                assert "SECRET_ANSWER_TOKEN_Q1" not in md_file.read_text(encoding="utf-8")

            r_align = client.get(f"/api/lectures/{slug}/exam-alignment")
            assert r_align.status_code == 200, r_align.text
            align_body = r_align.json()
            assert align_body["exam_slug"] == "os-midterm"
            assert align_body["alignment_mode"] == "matched_questions"
            assert align_body["matched_question_ids"] == ["q1"]
            assert "1" in align_body["objective_quizzes"]
            assert align_body["objective_quizzes"]["1"][0]["exam_question_id"] == "q1"

            assert client.get("/api/lectures/no-such-lecture/exam-alignment").status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_realign_existing_lecture_skips_docling_and_preserves_edits(tmp_path: Path):
    vault, store, reg, llm, mgr, extractor_calls = _make_test_env(tmp_path)
    _seed_exam(vault, "os-midterm")

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_up = client.post(
                "/api/prep/upload",
                files={"file": ("OS-Paging.pdf", b"%PDF-1.4 paging", "application/pdf")},
                data={"vision_mode": "skip"},
            )
            assert r_up.status_code == 202
            upload_job = _poll_job(client, r_up.json()["job_id"])
            assert upload_job["stage"] == "ready", upload_job
            slug = upload_job["lecture_slug"]
            assert len(extractor_calls) == 1

            # Unaligned lecture returns default alignment_mode="none"
            r_none = client.get(f"/api/lectures/{slug}/exam-alignment")
            assert r_none.status_code == 200
            assert r_none.json()["alignment_mode"] == "none"

            # User edits Objective 1 concepts_md and misconceptions via PUT
            obj1_before = client.get(f"/api/lectures/{slug}/objectives/1").json()
            edited_concepts = "USER-EDITED CONCEPTS: Keep this exact markdown **untouched**."
            edited_misconceptions = ["USER-EDITED MISCONCEPTION: Do not alter this line."]
            put_payload = {
                "title": obj1_before["title"],
                "source_pages": obj1_before["source_pages"],
                "why_it_matters": obj1_before["why_it_matters"],
                "intuition": obj1_before["intuition"],
                "prerequisites": obj1_before["prerequisites"],
                "concepts_md": edited_concepts,
                "worked_example": obj1_before["worked_example"],
                "code_and_equations": obj1_before["code_and_equations"],
                "diagram_refs": obj1_before["diagram_refs"],
                "visual_sequence": obj1_before["visual_sequence"],
                "misconceptions": edited_misconceptions,
                "quiz_prompt": obj1_before["quiz_prompt"],
                "quiz_rubric": obj1_before["quiz_rubric"],
            }
            assert client.put(f"/api/lectures/{slug}/objectives/1", json=put_payload).status_code == 200

            vm = VaultManager(vault)
            detail_before = vm.read_lecture_detail(slug)
            count_before = len(detail_before.objectives)
            slugs_before = [(o.number, o.slug) for o in detail_before.objectives]
            steps_before = detail_before.objectives[0].teaching_steps
            worked_before = detail_before.objectives[0].worked_example

            # Re-align existing lecture with exam (must skip Docling!)
            extractor_calls.clear()
            r_align = client.post(
                f"/api/lectures/{slug}/align-exam",
                json={"exam_slug": "os-midterm", "mode": "auto"},
            )
            assert r_align.status_code == 202, r_align.text
            align_job = _poll_job(client, r_align.json()["job_id"])
            assert align_job["stage"] == "ready", align_job

            assert len(extractor_calls) == 0
            assert (vm.lecture_dir(slug) / "exam-alignment.json").is_file()

            detail_after = vm.read_lecture_detail(slug)
            assert len(detail_after.objectives) == count_before
            assert [(o.number, o.slug) for o in detail_after.objectives] == slugs_before
            assert detail_after.objectives[0].concepts_md == edited_concepts
            assert detail_after.objectives[0].misconceptions == edited_misconceptions
            assert detail_after.objectives[0].worked_example == worked_before
            assert detail_after.objectives[0].teaching_steps == steps_before
            assert detail_after.objectives[0].exam_focus
            assert all(
                1 <= o.token_count <= MAX_OBJECTIVE_TOKENS for o in detail_after.objectives
            )
            assert detail_after.index.exam_slug == "os-midterm"
            assert detail_after.index.exam_alignment_mode == "matched_questions"
            assert detail_after.index.matched_exam_question_count == 1
    finally:
        app.dependency_overrides.clear()


def test_realign_pre_phase6_lecture_without_grounded_md_succeeds(tmp_path: Path):
    vault, store, reg, llm, mgr, extractor_calls = _make_test_env(tmp_path)
    _seed_exam(vault, "os-midterm")

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_up = client.post(
                "/api/prep/upload",
                files={"file": ("Legacy-Paging.pdf", b"%PDF-1.4 legacy", "application/pdf")},
                data={"vision_mode": "skip"},
            )
            assert r_up.status_code == 202
            slug = _poll_job(client, r_up.json()["job_id"])["lecture_slug"]

            vm = VaultManager(vault)
            grounded_path = vm.lecture_dir(slug) / "grounded.md"
            grounded_path.unlink(missing_ok=True)
            assert not grounded_path.exists()

            extractor_calls.clear()
            r_align = client.post(
                f"/api/lectures/{slug}/align-exam",
                json={"exam_slug": "os-midterm", "mode": "auto"},
            )
            assert r_align.status_code == 202, r_align.text
            job = _poll_job(client, r_align.json()["job_id"])
            assert job["stage"] == "ready", job
            assert len(extractor_calls) == 0

            detail = vm.read_lecture_detail(slug)
            assert detail.index.exam_slug == "os-midterm"
            assert detail.index.exam_alignment_mode == "matched_questions"
            assert detail.objectives[0].exam_focus
            assert (vm.lecture_dir(slug) / "exam-alignment.json").is_file()
    finally:
        app.dependency_overrides.clear()


def test_detach_exam_is_lossless(tmp_path: Path):
    vault, store, reg, llm, mgr, extractor_calls = _make_test_env(tmp_path)
    _seed_exam(vault, "os-midterm")

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_up = client.post(
                "/api/prep/upload",
                files={"file": ("Detach-Paging.pdf", b"%PDF-1.4 detach", "application/pdf")},
                data={"vision_mode": "skip", "exam_slug": "os-midterm", "exam_mode": "auto"},
            )
            assert r_up.status_code == 202
            slug = _poll_job(client, r_up.json()["job_id"])["lecture_slug"]

            # Edit Objective 1 prose before detaching
            obj1 = client.get(f"/api/lectures/{slug}/objectives/1").json()
            edited_concepts = "CUSTOM PROSE MUST SURVIVE DETACH."
            put_payload = {
                "title": obj1["title"],
                "source_pages": obj1["source_pages"],
                "why_it_matters": obj1["why_it_matters"],
                "intuition": obj1["intuition"],
                "prerequisites": obj1["prerequisites"],
                "concepts_md": edited_concepts,
                "worked_example": obj1["worked_example"],
                "code_and_equations": obj1["code_and_equations"],
                "diagram_refs": obj1["diagram_refs"],
                "visual_sequence": obj1["visual_sequence"],
                "misconceptions": obj1["misconceptions"],
                "quiz_prompt": obj1["quiz_prompt"],
                "quiz_rubric": obj1["quiz_rubric"],
            }
            assert client.put(f"/api/lectures/{slug}/objectives/1", json=put_payload).status_code == 200

            vm = VaultManager(vault)
            assert (vm.lecture_dir(slug) / "exam-alignment.json").is_file()
            assert vm.read_objective(slug, 1).exam_focus

            extractor_calls.clear()
            r_detach = client.post(
                f"/api/lectures/{slug}/align-exam",
                json={"exam_slug": None, "mode": "ignore"},
            )
            assert r_detach.status_code == 202, r_detach.text
            job = _poll_job(client, r_detach.json()["job_id"])
            assert job["stage"] == "ready", job
            assert len(extractor_calls) == 0

            assert not (vm.lecture_dir(slug) / "exam-alignment.json").exists()
            detail = vm.read_lecture_detail(slug)
            assert detail.index.exam_slug is None
            assert detail.index.exam_title == ""
            assert detail.index.exam_alignment_mode == "none"
            assert detail.index.matched_exam_question_count == 0
            assert all(obj.exam_focus == [] for obj in detail.objectives)
            assert detail.objectives[0].concepts_md == edited_concepts

            r_get = client.get(f"/api/lectures/{slug}/exam-alignment")
            assert r_get.status_code == 200
            assert r_get.json()["alignment_mode"] == "none"
            assert r_get.json()["exam_slug"] is None
    finally:
        app.dependency_overrides.clear()


async def test_objective_builder_injects_exam_focus_only_in_matched_mode():
    matched_plan = ExamAlignmentPlan(
        exam_slug="os-midterm",
        exam_title="OS Midterm",
        alignment_mode="matched_questions",
        style_profile=ExamStyleProfile(),
        matched_cues=[
            MatchedExamCue(
                question_id="q1",
                target_objective_number=1,
                target_topic="Virtual Address Splitting",
                teaching_emphasis="Drill VPN vs offset bits (correct answer: B).",
                distractor_trap="Confusing offset width with frame count.",
            )
        ],
        lecture_focus_notes=["Practice 4KB address splitting."],
    )
    style_only_plan = ExamAlignmentPlan(
        exam_slug="os-midterm",
        exam_title="OS Midterm",
        alignment_mode="style_only",
        style_profile=ExamStyleProfile(),
        matched_cues=[],
        lecture_focus_notes=["Should not appear in style_only mode."],
    )

    llm_matched = _ExamPrepLLM()
    await build_objectives(
        "# OS Paging\nVirtual addresses split into VPN and offset.",
        lecture_title="OS Paging",
        llm_provider=llm_matched,
        exam_plan=matched_plan,
    )
    outline_prompt = llm_matched.calls[0].messages[1].content
    obj1_prompt = llm_matched.calls[1].messages[1].content
    assert "EXAM FOCUS" in outline_prompt
    assert "Drill VPN vs offset bits" in outline_prompt
    assert "correct answer: B" not in outline_prompt
    assert "EXAM FOCUS" in obj1_prompt
    assert "Confusing offset width with frame count" in obj1_prompt
    assert "correct answer: B" not in obj1_prompt

    llm_style = _ExamPrepLLM()
    await build_objectives(
        "# OS Paging\nVirtual addresses split into VPN and offset.",
        lecture_title="OS Paging",
        llm_provider=llm_style,
        exam_plan=style_only_plan,
    )
    for call in llm_style.calls:
        assert "EXAM FOCUS" not in call.messages[1].content


def test_exam_alignment_validation_and_style_only_upload(tmp_path: Path):
    vault, store, reg, llm, mgr, _ = _make_test_env(tmp_path)
    _seed_exam(vault, "os-midterm")

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            # Missing exam on upload returns 404 immediately
            r_bad_exam = client.post(
                "/api/prep/upload",
                files={"file": ("OS.pdf", b"%PDF-1.4 x", "application/pdf")},
                data={"vision_mode": "skip", "exam_slug": "missing-exam"},
            )
            assert r_bad_exam.status_code == 404

            # Style-only upload succeeds with style_only alignment and no EXAM FOCUS in prompts
            r_style = client.post(
                "/api/prep/upload",
                files={"file": ("OS-Style.pdf", b"%PDF-1.4 style", "application/pdf")},
                data={"vision_mode": "skip", "exam_slug": "os-midterm", "exam_mode": "style_only"},
            )
            assert r_style.status_code == 202
            job = _poll_job(client, r_style.json()["job_id"])
            assert job["stage"] == "ready", job
            slug = job["lecture_slug"]

            detail = VaultManager(vault).read_lecture_detail(slug)
            assert detail.index.exam_slug == "os-midterm"
            assert detail.index.exam_alignment_mode == "style_only"
            assert detail.index.matched_exam_question_count == 0
            assert all(obj.exam_focus == [] for obj in detail.objectives)

            # Missing lecture or missing exam on align-exam returns 404
            assert (
                client.post(
                    "/api/lectures/no-such-lecture/align-exam",
                    json={"exam_slug": "os-midterm", "mode": "auto"},
                ).status_code
                == 404
            )
            assert (
                client.post(
                    f"/api/lectures/{slug}/align-exam",
                    json={"exam_slug": "no-such-exam", "mode": "auto"},
                ).status_code
                == 404
            )
    finally:
        app.dependency_overrides.clear()


def test_multi_exam_upload_realign_and_detach_preserve_backward_compat(tmp_path: Path):
    from app.api.exams import get_exam_job_manager
    from app.prep.exam_jobs import ExamJobManager
    from app.session.quiz_manager import QuizManager

    vault, store, reg, _llm, mgr, _ = _make_test_env(tmp_path)

    class _MultiExamLLM(_ExamPrepLLM):
        async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
            schema_name = (
                (request.response_format or {}).get("json_schema", {}).get("name", "")
            )
            if schema_name == "exam_alignment":
                self.calls.append(request)
                user_msg = request.messages[1].content
                matched = []
                if "::q-001]" in user_msg:
                    import re

                    for qid in re.findall(r"\[([a-z0-9-]+::q-001)\]", user_msg):
                        matched.append(
                            {
                                "question_id": qid,
                                "target_objective_number": 1,
                                "target_topic": "Virtual Address Splitting",
                                "teaching_emphasis": "Split VPN and page offset.",
                                "distractor_trap": "Confusing offset bits with frame count.",
                            }
                        )
                return LLMResponse(
                    text=json.dumps(
                        {
                            "matched_questions": matched,
                            "lecture_focus_notes": ["Practice address translation."],
                        }
                    ),
                    completion_tokens=150,
                    model="fake",
                )
            if schema_name == "exam_style_profile":
                self.calls.append(request)
                return LLMResponse(
                    text=json.dumps(
                        {
                            "dominant_format": "mcq",
                            "option_count": 4,
                            "difficulty": "applied",
                            "phrasing_style": "Concise paging scenarios",
                            "distractor_style": "Adjacent bit widths",
                            "style_summary": "4-option paging MCQs",
                        }
                    ),
                    completion_tokens=80,
                    model="fake",
                )
            return await super().complete(request, cancel_event)

    reg._llm = _MultiExamLLM()  # type: ignore[assignment]

    async def fake_exam_extractor(input_path: Path, assets_dir: Path, **kw):
        assets_dir.mkdir(parents=True, exist_ok=True)
        raw = input_path.read_text(encoding="utf-8")
        diagrams: list[ExtractedDiagram] = []
        if "fig-001.png" in raw:
            (assets_dir / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nexamfig")
            diagrams.append(
                ExtractedDiagram(
                    diagram_id="fig-001",
                    filename="fig-001.png",
                    page_number=1,
                    caption="Page table layout",
                )
            )
        return ExtractionResult(markdown=raw, diagrams=diagrams, page_count=1)

    exam_mgr = ExamJobManager(store, reg, extractor=fake_exam_extractor)
    exam1_md = (
        "# OS Midterm 1\n\n"
        "Note: Chapter 1 is not assessed on this exam.\n\n"
        "## Chapter 2 - Paging\n"
        "[page 1]\n"
        "1. Refer to the diagram below: ![Page table layout](assets/fig-001.png) "
        "For 4KB pages, how many bits form the virtual address page offset?\n"
        "A. 10 bits\nB. 12 bits\nC. 16 bits\nD. 20 bits\n\n"
        "## Answer Key\n1. B\n"
    )
    exam2_md = (
        "# OS Quiz Bank\n\n"
        "## Chapter 2 - TLB and Paging\n"
        "1. What does the TLB cache during virtual address translation?\n"
        "A. Recent VPN-to-frame mappings\nB. Disk blocks\nC. File descriptors\nD. Page offsets\n\n"
        "## Answer Key\n1. A\n"
    )

    def _poll_exam_job(client: TestClient, job_id: str) -> dict:
        status = None
        for _ in range(100):
            status = client.get(f"/api/exams/jobs/{job_id}").json()
            if status["stage"] in ("ready", "failed"):
                return status
            time.sleep(0.01)
        raise AssertionError(f"Exam job {job_id} did not finish; last={status}")

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    app.dependency_overrides[get_exam_job_manager] = lambda: exam_mgr
    try:
        with TestClient(app) as client:
            r_ex1 = client.post(
                "/api/exams/upload",
                files={"file": ("OS-Midterm-1.md", exam1_md.encode("utf-8"), "text/markdown")},
            )
            assert r_ex1.status_code == 202, r_ex1.text
            ex1_job = _poll_exam_job(client, r_ex1.json()["job_id"])
            assert ex1_job["stage"] == "ready", ex1_job
            slug1 = ex1_job["exam_slug"]
            assert slug1 is not None

            r_ex2 = client.post(
                "/api/exams/upload",
                files={"file": ("OS-Quiz-Bank.md", exam2_md.encode("utf-8"), "text/markdown")},
            )
            assert r_ex2.status_code == 202, r_ex2.text
            ex2_job = _poll_exam_job(client, r_ex2.json()["job_id"])
            assert ex2_job["stage"] == "ready", ex2_job
            slug2 = ex2_job["exam_slug"]
            assert slug2 is not None

            # Exam 1 should persist figure metadata and chapter scope
            ex1_doc = client.get(f"/api/exams/{slug1}").json()
            assert ex1_doc["index"]["diagram_count"] == 1
            assert len(ex1_doc["diagrams"]) == 1
            assert ex1_doc["questions"][0]["figure_refs"] == ["fig-001.png"]
            assert "![Page table layout]" not in ex1_doc["questions"][0]["stem"]
            assert ex1_doc["style_profile"]["covered_chapters"] == [2]
            assert 1 in ex1_doc["style_profile"]["excluded_chapters"]

            # Upload lecture with multi-exam form field (JSON array)
            r_up = client.post(
                "/api/prep/upload",
                files={"file": ("Ch02-Paging.pdf", b"%PDF-1.4 paging", "application/pdf")},
                data={"vision_mode": "skip", "exam_slugs": json.dumps([slug1, slug2])},
            )
            assert r_up.status_code == 202, r_up.text
            up_job = _poll_job(client, r_up.json()["job_id"])
            assert up_job["stage"] == "ready", up_job
            lec_slug = up_job["lecture_slug"]
            assert lec_slug is not None

            # Re-align explicitly with exam_slugs=[slug1, slug2]
            r_align = client.post(
                f"/api/lectures/{lec_slug}/align-exam",
                json={"exam_slugs": [slug1, slug2], "mode": "auto"},
            )
            assert r_align.status_code == 202, r_align.text
            align_job = _poll_job(client, r_align.json()["job_id"])
            assert align_job["stage"] == "ready", align_job

            vm = VaultManager(vault)
            detail = vm.read_lecture_detail(lec_slug)
            assert detail.index.exam_slugs == [slug1, slug2]
            assert detail.index.exam_slug == slug1
            assert len(detail.index.exam_titles) == 2

            # GET /api/lectures returns exam_slugs & exam_titles on LectureSummary
            lectures = client.get("/api/lectures").json()
            lec_summary = next(x for x in lectures if x["slug"] == lec_slug)
            assert lec_summary["exam_slugs"] == [slug1, slug2]
            assert lec_summary["exam_slug"] == slug1
            assert len(lec_summary["exam_titles"]) == 2

            # Alignment and QuizManager.client_items() expose figure_urls without correct_answer
            alignment = ExamVaultStore(vm).read_lecture_exam_alignment(lec_slug)
            assert alignment is not None
            assert alignment.exam_slugs == [slug1, slug2]
            assert alignment.exam_slug == slug1
            obj1_items = alignment.objective_quizzes[1]
            fig_item = next(it for it in obj1_items if it.source_exam_slug == slug1)
            assert fig_item.figure_urls == [f"/api/exams/{slug1}/assets/fig-001.png"]
            assert fig_item.figure_captions == ["Page table layout"]

            qm = QuizManager(vm, lec_slug)
            qm.start_quiz(detail.objectives[0], lesson_board_filename=None)
            client_items = qm.client_items()
            assert any(
                it["figure_urls"] == [f"/api/exams/{slug1}/assets/fig-001.png"]
                and it["source_exam_slug"] == slug1
                for it in client_items
            )
            assert all("correct_answer" not in it for it in client_items)

            # Detach clears both exam_slugs and exam_slug
            r_detach = client.post(
                f"/api/lectures/{lec_slug}/align-exam",
                json={"exam_slug": None, "exam_slugs": [], "mode": "ignore"},
            )
            assert r_detach.status_code == 202, r_detach.text
            detach_job = _poll_job(client, r_detach.json()["job_id"])
            assert detach_job["stage"] == "ready", detach_job

            detached = vm.read_lecture_detail(lec_slug)
            assert detached.index.exam_slugs == []
            assert detached.index.exam_titles == []
            assert detached.index.exam_slug is None
            assert detached.index.exam_alignment_mode == "none"
    finally:
        app.dependency_overrides.clear()
