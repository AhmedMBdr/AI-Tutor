from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

from app.config import SettingsStore
from app.models.settings import AppSettings
from app.prep.background_vision import BackgroundVisionManager, get_lecture_lock
from app.prep.exam_align_jobs import run_lecture_exam_align_job
from app.prep.jobs import PrepJobManager
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.providers.base import (
    LLMProvider,
    LLMRequest,
    LLMResponse,
    VisionProvider,
    VisionRequest,
    VisionResponse,
)
from app.providers.registry import ProviderRegistry
from app.vault.exam_models import (
    ExamDocument,
    ExamIndex,
    ExamQuestion,
    ExamStyleProfile,
)
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import (
    DiagramDescription,
    LectureDetail,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)


class _SimplePrepLLM(LLMProvider):
    def __init__(self) -> None:
        self._obj_idx = 0

    @property
    def provider_id(self) -> str:
        return "fake_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        if "lesson outline" in request.messages[0].content:
            text = json.dumps(
                {
                    "objectives": [
                        {
                            "title": "Virtual Address Splitting",
                            "goal": "Split VA into VPN and offset.",
                            "parts": [1],
                            "prerequisites": [],
                        },
                        {
                            "title": "Page Table Walk",
                            "goal": "Translate VPN to physical frame.",
                            "parts": [1],
                            "prerequisites": ["Virtual Address Splitting"],
                        },
                        {
                            "title": "TLB Caching",
                            "goal": "Speed up translation with TLB.",
                            "parts": [1],
                            "prerequisites": ["Page Table Walk"],
                        },
                    ]
                }
            )
        else:
            idx = self._obj_idx
            self._obj_idx += 1
            titles = ["Virtual Address Splitting", "Page Table Walk", "TLB Caching"]
            text = json.dumps(
                {
                    "title": titles[idx % len(titles)],
                    "why_it_matters": "Core virtual memory mechanism.",
                    "intuition": "Address lookup table.",
                    "prerequisites": [],
                    "concepts_md": "Virtual pages map to physical frames.",
                    "worked_example": "VA 0x1024 -> VPN 1, offset 0x024.",
                    "code_and_equations": ["PA = frame * 4096 + offset"],
                    "teaching_steps": [
                        {
                            "goal": "Show VA split",
                            "draw": "Draw VA split VPN | offset",
                            "say": "Split virtual address bits.",
                        }
                    ],
                    "misconceptions": ["Translating offset bits"],
                    "quiz_prompt": "Translate VA 0x1024.",
                    "quiz_rubric": ["Splits VPN and offset"],
                    "source_pages": [1],
                    "diagram_refs": ["fig-001"],
                }
            )
        return LLMResponse(text=text, completion_tokens=150, model="fake")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


class _GatedVision(VisionProvider):
    def __init__(self, release_event: asyncio.Event) -> None:
        self.release_event = release_event
        self.started_event = asyncio.Event()
        self.calls: list[VisionRequest] = []

    @property
    def provider_id(self) -> str:
        return "fake_vision"

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        self.calls.append(request)
        self.started_event.set()
        await self.release_event.wait()
        payload = {
            "summary": "Two-level page table walk from CR3 to physical frame",
            "components": ["CR3", "Page Directory", "Page Table"],
            "relationships": ["CR3 -> Page Directory -> Page Table"],
            "labels": ["VPN1", "VPN2", "Offset"],
        }
        return VisionResponse(text=json.dumps(payload), model="fake-vision")


async def test_prep_job_reaches_ready_before_slow_vision_finishes(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)

    release_vision = asyncio.Event()
    gated_vision = _GatedVision(release_vision)
    reg._llm = _SimplePrepLLM()  # type: ignore[assignment]
    reg._vision = gated_vision  # type: ignore[assignment]

    async def fake_extractor(input_path: Path, assets_dir: Path, **kw) -> ExtractionResult:
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
        return ExtractionResult(
            markdown="# Paging\n<!-- DIAGRAM:fig-001 -->\nVirtual memory basics.",
            diagrams=[
                ExtractedDiagram(
                    diagram_id="fig-001",
                    filename="fig-001.png",
                    page_number=1,
                    caption="Page Walk",
                )
            ],
            page_count=1,
            ocr_engine_used="pymupdf_fast",
            figure_filter_ms=12.5,
        )

    completed_events: list[tuple[str, list[DiagramDescription]]] = []
    fake_session = SimpleNamespace(
        lecture=SimpleNamespace(
            index=SimpleNamespace(slug="lecture01"),
            diagrams=[],
        )
    )
    fake_registry = SimpleNamespace(_sessions={"s1": fake_session})

    mgr = PrepJobManager(
        store,
        reg,
        extractor=fake_extractor,
        session_registry=fake_registry,
        on_vision_complete=lambda slug, diags: completed_events.append((slug, diags)),
    )
    try:
        src = tmp_path / "lecture01.pdf"
        src.write_bytes(b"%PDF-1.4")
        started = mgr.start_job(src, "lecture01.pdf", vision_mode="auto")

        # Prep job must reach ready BEFORE slow vision is released!
        done = await asyncio.wait_for(mgr.wait_for_job(started.job_id), timeout=2.0)
        assert done.stage == "ready"
        assert done.lecture_slug == "lecture01"
        assert done.vision_status in ("pending", "running")
        assert done.stage_timings_ms.get("figure_filter_ms") == 12.5

        # Lecture is already readable in vault while vision is still pending/running.
        vm = VaultManager(vault)
        early_detail = vm.read_lecture_detail("lecture01")
        assert len(early_detail.objectives) == 3
        assert early_detail.index.vision_status in ("pending", "running")
        assert early_detail.diagrams[0].status == "vision_skipped"
        assert early_detail.diagrams[0].skip_reason == "pending_background_vision"

        # Wait until background vision has actually started, then release it.
        await asyncio.wait_for(gated_vision.started_event.wait(), timeout=2.0)
        release_vision.set()

        # Wait for background vision task to finish.
        bg_task = mgr._bg_vision.get_task("lecture01")
        if bg_task is not None:
            await asyncio.wait_for(bg_task, timeout=2.0)

        # Vault diagrams.md, grounded.md, and index.md are all updated.
        final_detail = vm.read_lecture_detail("lecture01")
        assert final_detail.index.vision_status == "done"
        assert final_detail.diagrams[0].status == "grounded"
        assert "Two-level page table walk" in final_detail.diagrams[0].summary
        grounded_md = ExamVaultStore(vm).read_grounded_markdown("lecture01") or ""
        assert "Two-level page table walk" in grounded_md

        # Job status and callbacks updated.
        final_job = mgr.get_job(started.job_id)
        assert final_job is not None
        assert final_job.vision_status == "done"
        assert len(completed_events) == 1
        assert completed_events[0][0] == "lecture01"
        assert completed_events[0][1][0].status == "grounded"
        assert len(fake_session.lecture.diagrams) == 1
        assert fake_session.lecture.diagrams[0].status == "grounded"
    finally:
        await mgr.aclose()
        await reg.aclose()


class _GatedAlignLLM(LLMProvider):
    def __init__(self, entered_event: asyncio.Event, release_event: asyncio.Event) -> None:
        self.entered_event = entered_event
        self.release_event = release_event

    @property
    def provider_id(self) -> str:
        return "fake_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        schema_name = (request.response_format or {}).get("json_schema", {}).get("name", "")
        if schema_name == "exam_alignment":
            self.entered_event.set()
            await self.release_event.wait()
            text = json.dumps(
                {
                    "matched_questions": [
                        {
                            "question_id": "q1",
                            "target_objective_number": 1,
                            "target_topic": "Virtual Address Splitting",
                            "teaching_emphasis": "Drill VPN and offset bit splits.",
                            "distractor_trap": "Confusing frame bits with offset bits.",
                        }
                    ],
                    "lecture_focus_notes": ["Focus on address bit-width calculations."],
                }
            )
        else:
            text = json.dumps({"items": []})
        return LLMResponse(text=text, completion_tokens=100, model="fake")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


async def test_exam_align_re_reads_latest_objective_under_lecture_lock(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    vm = VaultManager(vault)
    vm.ensure_structure()

    obj1 = ObjectiveChunk(
        number=1,
        slug="va-split",
        title="Virtual Address Splitting",
        source_pages=[1],
        concepts_md="Virtual address splitting separates VPN bits from page offset bits for 4KB pages.",
        code_and_equations=[],
        diagram_refs=[],
        visual_sequence=["Draw VA box"],
        quiz_prompt="Split VA.",
        quiz_rubric=["Correct VPN"],
        token_count=40,
    )
    index = LectureIndex(
        slug="paging-lock-test",
        title="Paging Lock Test",
        source_filename="paging.pdf",
        source_hash="h1",
        created_at="2026-12-30T00:00:00Z",
        updated_at="2026-12-30T00:00:00Z",
        objectives=[
            ObjectiveSummary(
                number=1,
                slug="va-split",
                filename="obj-01-va-split.md",
                title="Virtual Address Splitting",
                token_count=40,
                source_pages=[1],
            )
        ],
    )
    vm.write_lecture(index, [obj1], diagrams=[])

    exam_store = ExamVaultStore(vm)
    exam_doc = ExamDocument(
        index=ExamIndex(
            slug="midterm-1",
            title="OS Midterm",
            source_filename="midterm.pdf",
            source_hash="eh1",
            question_count=1,
            has_answer_key=True,
            dominant_format="mcq",
            created_at="2026-12-30T00:00:00Z",
            updated_at="2026-12-30T00:00:00Z",
        ),
        questions=[
            ExamQuestion(
                question_id="q1",
                number="1",
                format="mcq",
                stem="How does virtual address splitting separate VPN bits and page offset bits for 4KB pages?",
                answer_key="12 offset bits",
            )
        ],
        style_profile=ExamStyleProfile(dominant_format="mcq"),
    )
    exam_store.write_exam(exam_doc)

    entered = asyncio.Event()
    release = asyncio.Event()
    llm = _GatedAlignLLM(entered, release)
    settings = AppSettings(obsidian_vault_path=str(vault))

    align_task = asyncio.create_task(
        run_lecture_exam_align_job(
            settings=settings,
            llm_provider=llm,
            lecture_slug="paging-lock-test",
            exam_slug="midterm-1",
            mode="auto",
        )
    )

    await asyncio.wait_for(entered.wait(), timeout=2.0)

    # Simulate a concurrent ObjectiveEditor save under the same lecture lock while LLM is running.
    async with get_lecture_lock("paging-lock-test"):
        latest = vm.read_objective("paging-lock-test", 1)
        edited = latest.model_copy(
            update={"concepts_md": "USER CONCURRENT EDIT MUST SURVIVE."}
        )
        vm.write_objective("paging-lock-test", edited)

    release.set()
    await asyncio.wait_for(align_task, timeout=2.0)

    saved_obj = vm.read_objective("paging-lock-test", 1)
    assert "USER CONCURRENT EDIT MUST SURVIVE." in saved_obj.concepts_md
    assert saved_obj.exam_focus, "exam_focus must still be applied to the re-read objective"
