import asyncio
import json
from pathlib import Path
import shutil
import time

from fastapi.testclient import TestClient
import httpx
import pytest

from app.api import prep as prep_api
from app.api.prep import get_prep_job_manager
from app.api.system import get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings, ProviderSettings
from app.prep.lesson_builder import (
    PrepJobManager,
    build_objectives,
    ground_diagrams,
    inject_diagram_descriptions,
    strip_think_blocks,
)
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.token_budget import (
    MAX_OBJECTIVE_TOKENS,
    enforce_objective_token_cap,
    estimate_tokens,
)
from app.providers.base import (
    LLMProvider,
    LLMRequest,
    LLMResponse,
    VisionProvider,
    VisionRequest,
    VisionResponse,
)
from app.providers.errors import ProviderUnavailableError, VisionUnavailableError
from app.providers.registry import ProviderRegistry
from app.vault.manager import VaultManager
from app.vault.models import DiagramDescription, ObjectiveChunk


class FakeLLM(LLMProvider):
    def __init__(self, payloads: list[str] | None = None):
        self.calls: list[LLMRequest] = []
        self._payloads = payloads or []
        self._objective_idx = 0

    @property
    def provider_id(self) -> str:
        return "fake_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        self.calls.append(request)
        call_idx = len(self.calls) - 1
        if call_idx < len(self._payloads):
            text = self._payloads[call_idx]
        elif "lesson outline" in request.messages[0].content:
            text = "<think>planning outline</think>" + json.dumps(
                {
                    "objectives": [
                        {
                            "title": "Virtual Address Splitting",
                            "goal": "Split a virtual address into VPN and page offset.",
                            "parts": [1],
                            "prerequisites": ["Binary addresses"],
                        },
                        {
                            "title": "TLB Lookup Latency",
                            "goal": "Compute effective access time with a TLB hit rate.",
                            "parts": [2],
                            "prerequisites": ["Virtual Address Splitting"],
                        },
                        {
                            "title": "Two-Level Page Tables",
                            "goal": "Trace outer directory and inner table indexing.",
                            "parts": [3],
                            "prerequisites": ["Virtual Address Splitting"],
                        },
                    ]
                }
            )
        else:
            defaults = [
                {
                    "title": "Virtual Address Splitting",
                    "why_it_matters": "Isolates process address spaces without contiguous RAM.",
                    "intuition": "Like looking up a book chapter and page number.",
                    "prerequisites": ["Binary addresses"],
                    "concepts_md": "Virtual memory splits addresses into VPN and offset. " * 220,
                    "worked_example": "VA 0x1024 with 4096-byte pages -> VPN 1, offset 0x024.",
                    "code_and_equations": ["PA = frame * 4096 + offset"],
                    "teaching_steps": [
                        {"goal": "Split VA", "draw": "Draw VA 0x1024 split into VPN=1 | offset=0x024", "say": "Top bits pick the page."},
                        {"goal": "Lookup PT", "draw": "Arrow from VPN=1 to Page Table entry frame=5", "say": "Replace VPN with frame."},
                    ],
                    "misconceptions": ["Translating the offset bits instead of copying them"],
                    "quiz_prompt": "Map VA 0x1024 through the page table.",
                    "quiz_rubric": ["Correct VPN", "Correct offset"],
                    "source_pages": [1, 2],
                    "diagram_refs": ["fig-001"],
                },
                {
                    "title": "TLB Lookup Latency",
                    "why_it_matters": "Avoids two RAM accesses on every instruction.",
                    "intuition": "A sticky note of recent page translations on the CPU.",
                    "prerequisites": ["Virtual Address Splitting"],
                    "concepts_md": "TLB caches recent VPN-to-frame translations.",
                    "worked_example": "With hit=0.9, t_tlb=10ns, t_mem=100ns -> EAT = 120ns.",
                    "code_and_equations": [
                        "EAT = hit * (t_tlb + t_mem) + (1 - hit) * (t_tlb + 2*t_mem)"
                    ],
                    "teaching_steps": [
                        {"goal": "Check TLB", "draw": "Draw TLB lookup before PT with hit=0.9", "say": "Check cache first."},
                    ],
                    "misconceptions": ["Forgetting to add t_tlb on a TLB miss"],
                    "quiz_prompt": "Compute EAT for 90% TLB hit rate.",
                    "quiz_rubric": ["Substitutes hit=0.9 cleanly"],
                    "source_pages": [3],
                    "diagram_refs": [],
                },
                {
                    "title": "Two-Level Page Tables",
                    "why_it_matters": "Saves memory when a process uses sparse address ranges.",
                    "intuition": "Only print chapters of a directory that actually have entries.",
                    "prerequisites": ["Virtual Address Splitting"],
                    "concepts_md": "Multi-level page tables avoid allocating unused PTEs.",
                    "worked_example": "Split 20-bit VPN into 10-bit outer index and 10-bit inner index.",
                    "code_and_equations": [],
                    "teaching_steps": [
                        {"goal": "Two-level walk", "draw": "Draw 2-level directory index 3 -> table index 7", "say": "Walk outer then inner."},
                    ],
                    "misconceptions": ["Allocating all inner tables upfront"],
                    "quiz_prompt": "Sketch a 2-level page table lookup.",
                    "quiz_rubric": ["Shows outer + inner index"],
                    "source_pages": [4],
                    "diagram_refs": [],
                },
            ]
            item = defaults[self._objective_idx % len(defaults)]
            self._objective_idx += 1
            text = "<think>expanding objective</think>" + json.dumps(item)
        return LLMResponse(text=text, completion_tokens=300, model="fake")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


class FailingVision(VisionProvider):
    def __init__(self, message: str = "mmproj not loaded"):
        self.calls: list[VisionRequest] = []
        self._message = message

    @property
    def provider_id(self) -> str:
        return "failing_vision"

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        self.calls.append(request)
        raise VisionUnavailableError(self._message)


class FakeVision(VisionProvider):
    def __init__(self, responses: list[str]):
        self.calls: list[VisionRequest] = []
        self._responses = responses
        self.closed = False

    @property
    def provider_id(self) -> str:
        return "fake_vision"

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        self.calls.append(request)
        idx = min(len(self.calls) - 1, len(self._responses) - 1)
        return VisionResponse(text=self._responses[idx], model="fake-v")

    async def aclose(self) -> None:
        self.closed = True


async def test_prep_pipeline_graceful_vision_skip_long_doc_chunking_and_token_cap(tmp_path: Path):
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
    (assets / "fig-002.png").write_bytes(b"\x89PNG\r\n\x1a\nfake2")

    failing_vision = FailingVision()
    diags, warnings = await ground_diagrams(
        [
            ExtractedDiagram(
                diagram_id="fig-001", filename="fig-001.png", page_number=2, caption="Paging HW"
            ),
            ExtractedDiagram(
                diagram_id="fig-002", filename="fig-002.png", page_number=3, caption="TLB"
            ),
        ],
        assets,
        failing_vision,
    )
    assert len(diags) == 2
    assert all(d.status == "vision_skipped" for d in diags)
    assert "mmproj" in diags[0].skip_reason
    # Unavailable provider should short-circuit remaining diagrams with one warning.
    assert len(failing_vision.calls) == 1
    assert len(warnings) == 1

    # Long markdown (>2600 tokens) must split across multiple LLM calls to protect -c 6144
    long_md = "\n\n".join(
        f"## Section {i}\n"
        + ("Paging maps virtual pages to physical frames efficiently. " * 60)
        for i in range(1, 10)
    )
    assert estimate_tokens(long_md) > 3000

    llm = FakeLLM()
    objs = await build_objectives(
        long_md, lecture_title="OS-09", llm_provider=llm, max_chunk_tokens=1500
    )
    assert len(llm.calls) >= 2
    assert all(call.enable_thinking is False for call in llm.calls)
    assert 3 <= len(objs) <= 8
    assert all(1 <= obj.token_count <= MAX_OBJECTIVE_TOKENS for obj in objs)


async def test_ground_diagrams_json_and_prose_and_injection(tmp_path: Path):
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake1")
    (assets / "fig-002.png").write_bytes(b"\x89PNG\r\n\x1a\nfake2")

    vision = FakeVision(
        [
            '```json\n{"summary": "Two-level page table", "components": ["CR3", "PD", "PT"], "relationships": ["CR3 -> PD -> PT"], "labels": ["VPN1", "VPN2"]}\n```',
            "Simple prose summary of a TLB cache.",
        ]
    )
    diags, warnings = await ground_diagrams(
        [
            ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1, caption="Page walk"),
            ExtractedDiagram(diagram_id="fig-002", filename="fig-002.png", page_number=2),
        ],
        assets,
        vision,
    )
    assert warnings == []
    assert "Copy every visible label exactly as written." in vision.calls[0].prompt
    assert "[unreadable]" in vision.calls[0].prompt
    assert "Page: 1." in vision.calls[0].prompt
    assert "Caption: Page walk." in vision.calls[0].prompt
    assert diags[0].status == "grounded"
    assert diags[0].summary == "Two-level page table"
    assert diags[0].components == ["CR3", "PD", "PT"]
    assert diags[0].relationships == ["CR3 -> PD -> PT"]
    assert diags[0].labels == ["VPN1", "VPN2"]
    assert diags[1].status == "grounded"
    assert diags[1].summary == "Simple prose summary of a TLB cache."

    injected = inject_diagram_descriptions(
        "Intro\n<!-- DIAGRAM:fig-001 -->\nMid\n<!-- DIAGRAM:fig-002 -->",
        diags,
    )
    assert "<!-- DIAGRAM:fig-001 -->" not in injected
    assert "[Diagram fig-001 (p. 1)]: Two-level page table" in injected
    assert "Components: CR3, PD, PT" in injected
    assert "[Diagram fig-002 (p. 2)]: Simple prose summary of a TLB cache." in injected


def test_strip_think_blocks_and_token_cap_trimming():
    raw = "<THINK>\nchain of thought\n</think>\n```json\n{\"objectives\": []}\n```"
    assert strip_think_blocks(raw) == '{"objectives": []}'

    oversized = ObjectiveChunk(
        number=1,
        slug="oversized",
        title="Oversized Objective",
        source_pages=[1],
        concepts_md="Short concept.",
        code_and_equations=["x = y + z " * 400, "a = b + c " * 400],
        diagram_refs=[],
        visual_sequence=["Step detail " * 300],
        quiz_prompt="Explain x.",
        quiz_rubric=["Mentions y and z"],
    )
    capped = enforce_objective_token_cap(oversized, max_tokens=200)
    assert capped.token_count <= 200
    assert capped.concepts_md == "Short concept."
    assert capped.title == "Oversized Objective"
    assert capped.quiz_prompt == "Explain x."
    assert capped.quiz_rubric == ["Mentions y and z"]

    oversized_quiz = ObjectiveChunk(
        number=2,
        slug="oversized-quiz",
        title="Very Long Title " * 200,
        source_pages=[1],
        concepts_md="Concepts.",
        code_and_equations=[],
        diagram_refs=[],
        visual_sequence=[],
        quiz_prompt="Explain every single step of the algorithm in full detail. " * 250,
        quiz_rubric=[
            "Rubric criterion A with lengthy justification. " * 150,
            "Rubric criterion B with lengthy justification. " * 150,
        ],
    )
    capped_quiz = enforce_objective_token_cap(oversized_quiz, max_tokens=MAX_OBJECTIVE_TOKENS)
    assert capped_quiz.token_count <= MAX_OBJECTIVE_TOKENS
    assert capped_quiz.title != ""


def test_enforce_cap_trims_new_fields_before_concepts():
    from app.prep.token_budget import trim_to_tokens

    assert estimate_tokens(trim_to_tokens("word " * 200, 30)) <= 30

    concepts = "Binary search halves the interval [low, high] on each iteration."
    oversized = ObjectiveChunk(
        number=1,
        slug="verbose-new-fields",
        title="Binary Search",
        source_pages=[1],
        why_it_matters="Fast search in sorted arrays.",
        intuition="Halving a phonebook repeatedly.",
        prerequisites=["Sorted array basics"],
        concepts_md=concepts,
        worked_example="Step by step trace with concrete numbers. " * 180,
        code_and_equations=["mid = (low + high) // 2"],
        diagram_refs=[],
        visual_sequence=["Draw [2, 5, 8, 12]"],
        misconceptions=[
            "Common mistake about off-by-one bounds in binary search. " * 120,
            "Another verbose misconception about midpoint overflow. " * 120,
        ],
        quiz_prompt="Trace target=8 on [2, 5, 8, 12].",
        quiz_rubric=["Computes mid correctly"],
    )
    capped = enforce_objective_token_cap(oversized, max_tokens=MAX_OBJECTIVE_TOKENS)
    assert capped.token_count <= MAX_OBJECTIVE_TOKENS
    assert capped.concepts_md == concepts


def test_enforce_cap_preserves_teaching_steps_and_syncs_empty_visual_sequence():
    from app.vault.models import TeachingStep

    oversized = ObjectiveChunk(
        number=1,
        slug="steps-without-visual",
        title="Binary Search Steps",
        source_pages=[1],
        concepts_md="Binary search narrows [low, high] by comparing mid.",
        visual_sequence=[],
        teaching_steps=[
            TeachingStep(
                goal="Show array bounds",
                draw="Draw array [2, 5, 8, 12] with low=0, high=3",
                say="Start at the outer bounds.",
            ),
            TeachingStep(
                goal="Verbose goal " * 120,
                draw="Highlight mid=1 (value 5) and compare to target 8",
                say="Verbose spoken narration explaining every detail. " * 120,
            ),
        ],
        quiz_prompt="Trace target=8.",
        quiz_rubric=["Checks mid"],
    )
    capped = enforce_objective_token_cap(oversized, max_tokens=200)
    assert capped.token_count <= 200
    assert len(capped.teaching_steps) == 2
    assert capped.visual_sequence == [
        "Draw array [2, 5, 8, 12] with low=0, high=3",
        "Highlight mid=1 (value 5) and compare to target 8",
    ]
    assert [s.draw for s in capped.teaching_steps] == capped.visual_sequence
    assert capped.teaching_steps[0].goal == "Show array bounds"
    assert capped.teaching_steps[1].goal == ""
    assert capped.teaching_steps[1].say == ""


def test_objective_put_keeps_steps_in_sync(tmp_path: Path):
    from app.vault.models import LectureIndex, TeachingStep

    vault = tmp_path / "vault"
    vault.mkdir()
    vm = VaultManager(vault)
    vm.ensure_structure()

    obj = ObjectiveChunk(
        number=1,
        slug="paging-sync",
        title="Paging Sync",
        source_pages=[1],
        concepts_md="Virtual pages map to physical frames.",
        visual_sequence=["Draw VA box", "Draw Page Table"],
        teaching_steps=[
            TeachingStep(goal="Show VA", draw="Draw VA box", say="Split VA."),
            TeachingStep(goal="Show PT", draw="Draw Page Table", say="Lookup frame."),
        ],
        quiz_prompt="Translate VA.",
        quiz_rubric=["Shows VPN"],
        token_count=90,
    )
    index = LectureIndex(
        slug="sync-lec",
        title="Sync Lecture",
        source_filename="sync.pdf",
        source_hash="h1",
        created_at="2026-12-27T00:00:00Z",
        updated_at="2026-12-27T00:00:00Z",
    )
    vm.write_lecture(index, [obj])

    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    app.dependency_overrides[get_settings_store] = lambda: store
    try:
        with TestClient(app) as client:
            edited_visual = ["Draw VA box", "Draw TLB cache hit"]
            payload = {
                "title": "Paging Sync Updated",
                "source_pages": [1],
                "why_it_matters": "Isolates process memory cleanly.",
                "intuition": "Like a hotel room lookup desk.",
                "prerequisites": ["Binary addresses"],
                "concepts_md": "Virtual pages map to physical frames.",
                "worked_example": "VA 0x14 -> VPN 1, offset 4 -> frame 3 -> PA 0x34.",
                "code_and_equations": ["PA = frame * 16 + offset"],
                "diagram_refs": [],
                "visual_sequence": edited_visual,
                "misconceptions": ["Assuming frames are contiguous"],
                "quiz_prompt": "Translate VA.",
                "quiz_rubric": ["Shows VPN"],
            }
            resp = client.put("/api/lectures/sync-lec/objectives/1", json=payload)
            assert resp.status_code == 200, resp.text
            stored = vm.read_objective("sync-lec", 1)
            assert [s.draw for s in stored.teaching_steps] == edited_visual
            assert stored.teaching_steps[0].goal == "Show VA"
            assert stored.teaching_steps[0].say == "Split VA."
            assert stored.teaching_steps[1].goal == ""
            assert stored.teaching_steps[1].say == ""
            assert stored.why_it_matters == "Isolates process memory cleanly."
            assert stored.worked_example == "VA 0x14 -> VPN 1, offset 4 -> frame 3 -> PA 0x34."
            assert stored.misconceptions == ["Assuming frames are contiguous"]
    finally:
        app.dependency_overrides.clear()


async def test_build_objectives_retries_bad_json_and_fails_on_second_invalid():
    valid_outline = json.dumps(
        {
            "objectives": [
                {
                    "title": f"Obj {i}",
                    "goal": f"Explain goal {i}.",
                    "parts": [1],
                    "prerequisites": [],
                }
                for i in range(1, 4)
            ]
        }
    )
    retrying_llm = FakeLLM(["not valid json at all", valid_outline])
    objs = await build_objectives("# Short", lecture_title="Lec", llm_provider=retrying_llm)
    assert len(retrying_llm.calls) == 5
    assert len(objs) == 3

    always_bad_llm = FakeLLM(["still not json", "{broken"])
    with pytest.raises(ProviderUnavailableError):
        await build_objectives("# Short", lecture_title="Lec", llm_provider=always_bad_llm)
    assert len(always_bad_llm.calls) == 2


async def test_prep_job_manager_vision_modes_and_aclose(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(
        AppSettings(
            obsidian_vault_path=str(vault),
            enable_local_vision=False,
            providers=ProviderSettings(vision_provider="local_llama_vision"),
        )
    )
    reg = ProviderRegistry(store.current)
    reg._llm = FakeLLM()  # type: ignore[assignment]

    async def fake_extractor(input_path: Path, assets_dir: Path, **kw):
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
        return ExtractionResult(
            markdown="# Demo\n<!-- DIAGRAM:fig-001 -->\nBody",
            diagrams=[ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1)],
            page_count=1,
            ocr_engine_used="rapidocr_en",
        )

    mgr = PrepJobManager(store, reg, extractor=fake_extractor)

    # Explicit "skip" mode skips vision without calling any vision provider
    src1 = tmp_path / "a.pdf"
    src1.write_bytes(b"%PDF-1.4")
    st1 = mgr.start_job(src1, "a.pdf", vision_mode="skip")
    done1 = await mgr.wait_for_job(st1.job_id)
    assert done1.stage == "ready"
    assert not src1.exists()
    detail1 = VaultManager(vault).read_lecture_detail(done1.lecture_slug)  # type: ignore[arg-type]
    assert detail1.diagrams[0].status == "vision_skipped"

    # Explicit "openai_compatible_vision" without config degrades cleanly via VisionUnavailableError
    src2 = tmp_path / "b.pdf"
    src2.write_bytes(b"%PDF-1.4")
    st2 = mgr.start_job(src2, "b.pdf", vision_mode="openai_compatible_vision")
    done2 = await mgr.wait_for_job(st2.job_id)
    assert done2.stage == "ready"
    assert done2.warnings
    detail2 = VaultManager(vault).read_lecture_detail(done2.lecture_slug)  # type: ignore[arg-type]
    assert detail2.diagrams[0].status == "vision_skipped"

    # Explicit "gemini_free_vision" without api_key degrades cleanly
    src3 = tmp_path / "c.pdf"
    src3.write_bytes(b"%PDF-1.4")
    st3 = mgr.start_job(src3, "c.pdf", vision_mode="gemini_free_vision")
    done3 = await mgr.wait_for_job(st3.job_id)
    assert done3.stage == "ready"
    assert done3.warnings

    # Explicit "local_llama_vision" when registry uses another vision provider constructs & closes temp provider
    store.save(
        AppSettings(
            obsidian_vault_path=str(vault),
            enable_local_vision=False,
            providers=ProviderSettings(vision_provider="gemini_free_vision"),
        )
    )
    await reg.reload(store.current)
    reg._llm = FakeLLM()  # type: ignore[assignment]
    src3b = tmp_path / "c2.pdf"
    src3b.write_bytes(b"%PDF-1.4")
    st3b = mgr.start_job(src3b, "c2.pdf", vision_mode="local_llama_vision")
    done3b = await mgr.wait_for_job(st3b.job_id)
    assert done3b.stage == "ready"
    assert done3b.warnings
    assert "mmproj" in done3b.warnings[0]

    # aclose() cancels in-flight task cleanly
    started = asyncio.Event()

    async def hanging_extractor(input_path: Path, assets_dir: Path, **kw):
        started.set()
        await asyncio.sleep(30)
        return ExtractionResult(markdown="# Never", diagrams=[])

    slow_mgr = PrepJobManager(store, reg, extractor=hanging_extractor)
    src4 = tmp_path / "slow.pdf"
    src4.write_bytes(b"%PDF-1.4")
    slow_mgr.start_job(src4, "slow.pdf")
    await started.wait()
    await slow_mgr.aclose()
    assert not src4.exists()
    await reg.aclose()


def test_upload_validation_and_temp_file_cleanup_on_failure(tmp_path: Path, monkeypatch):
    store = SettingsStore(tmp_path / "config.local.json")
    # Unconfigured vault => 400
    store.save(AppSettings(obsidian_vault_path=""))
    reg = ProviderRegistry(store.current)
    seen_temp_paths: list[Path] = []
    seen_kwargs: list[dict] = []

    async def failing_extractor(input_path: Path, assets_dir: Path, **kw):
        seen_temp_paths.append(input_path)
        seen_kwargs.append(kw)
        raise RuntimeError("boom")

    mgr = PrepJobManager(store, reg, extractor=failing_extractor)
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_unconf = client.post(
                "/api/prep/upload", files={"file": ("lec.pdf", b"%PDF-1.4 hi", "application/pdf")}
            )
            assert r_unconf.status_code == 400
            assert client.get("/api/lectures").status_code == 400

            vault = tmp_path / "vault"
            vault.mkdir()
            store.save(AppSettings(obsidian_vault_path=str(vault)))

            r_ext = client.post(
                "/api/prep/upload",
                files={"file": ("bad.exe", b"MZ", "application/octet-stream")},
            )
            assert r_ext.status_code == 400

            r_empty = client.post(
                "/api/prep/upload", files={"file": ("empty.pdf", b"", "application/pdf")}
            )
            assert r_empty.status_code == 400

            monkeypatch.setattr(prep_api, "MAX_UPLOAD_BYTES", 16)
            r_big = client.post(
                "/api/prep/upload", files={"file": ("big.pdf", b"x" * 32, "application/pdf")}
            )
            assert r_big.status_code == 413
            monkeypatch.setattr(prep_api, "MAX_UPLOAD_BYTES", 25 * 1024 * 1024)

            r_ok = client.post(
                "/api/prep/upload",
                files={"file": ("fail.pdf", b"%PDF-1.4 hi", "application/pdf")},
                data={"ocr_mode": "scanned_arabic", "vision_mode": "skip"},
            )
            assert r_ok.status_code == 202
            job_id = r_ok.json()["job_id"]
            status = None
            for _ in range(50):
                status = client.get(f"/api/prep/jobs/{job_id}").json()
                if status["stage"] == "failed":
                    break
                time.sleep(0.01)
            assert status is not None and status["stage"] == "failed"
            assert client.get("/api/prep/jobs/does-not-exist").status_code == 404
    finally:
        app.dependency_overrides.clear()

    assert len(seen_temp_paths) == 1
    assert not seen_temp_paths[0].exists()
    assert seen_kwargs[0]["ocr_mode"] == "scanned_arabic"


def test_objective_put_persists_to_vault_and_rejects_over_budget_edit(tmp_path: Path, monkeypatch):
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)
    monkeypatch.setattr(reg, "get_llm", lambda: FakeLLM())
    monkeypatch.setattr(reg, "get_vision", lambda: FailingVision())

    async def fake_extractor(input_path: Path, assets_dir: Path, **kw):
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
        return ExtractionResult(
            markdown="# OS Paging\n<!-- DIAGRAM:fig-001 -->\nVirtual memory basics.",
            diagrams=[
                ExtractedDiagram(
                    diagram_id="fig-001", filename="fig-001.png", page_number=1, caption="Fig 1"
                )
            ],
            page_count=2,
            ocr_engine_used="rapidocr_en",
            worker_pid=1234,
            peak_rss_mb=220.0,
        )

    mgr = PrepJobManager(store, reg, extractor=fake_extractor)
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_up = client.post(
                "/api/prep/upload",
                files={"file": ("OS-09.pdf", b"%PDF-1.4 sample", "application/pdf")},
            )
            assert r_up.status_code == 202
            job_id = r_up.json()["job_id"]

            job = None
            for _ in range(50):
                job = client.get(f"/api/prep/jobs/{job_id}").json()
                if job["stage"] in ("ready", "failed"):
                    break
                time.sleep(0.01)
            assert job is not None and job["stage"] == "ready", job
            slug = job["lecture_slug"]

            lectures = client.get("/api/lectures").json()
            assert len(lectures) == 1
            assert lectures[0]["slug"] == slug

            detail = client.get(f"/api/lectures/{slug}").json()
            assert len(detail["objectives"]) == 3
            assert all(o["token_count"] <= MAX_OBJECTIVE_TOKENS for o in detail["objectives"])
            assert detail["diagrams"][0]["status"] == "vision_skipped"

            # Asset route serves valid PNG and rejects traversal/missing
            assert client.get(f"/api/lectures/{slug}/assets/fig-001.png").status_code == 200
            assert client.get(f"/api/lectures/{slug}/assets/missing.png").status_code == 404
            assert (
                client.get(f"/api/lectures/{slug}/assets/..%2F..%2Fsecret.txt").status_code
                in (400, 404)
            )

            # Missing lecture / objective => 404
            assert client.get("/api/lectures/no-such-lecture").status_code == 404
            assert client.get(f"/api/lectures/{slug}/objectives/99").status_code == 404

            # Valid objective edit persists to Obsidian (exact ObjectiveUpdateRequest fields)
            obj1 = client.get(f"/api/lectures/{slug}/objectives/1").json()
            edit_payload = {
                "title": "Edited Paging Objective",
                "source_pages": obj1["source_pages"],
                "concepts_md": "Clean concise concept summary.",
                "code_and_equations": obj1["code_and_equations"],
                "diagram_refs": obj1["diagram_refs"],
                "visual_sequence": obj1["visual_sequence"],
                "quiz_prompt": obj1["quiz_prompt"],
                "quiz_rubric": obj1["quiz_rubric"],
            }
            r_put = client.put(f"/api/lectures/{slug}/objectives/1", json=edit_payload)
            assert r_put.status_code == 200
            assert VaultManager(vault).read_objective(slug, 1).title == "Edited Paging Objective"

            assert client.put(f"/api/lectures/{slug}/objectives/99", json=edit_payload).status_code == 404

            # Over-budget edit (>1200 tokens) returns HTTP 422
            too_big = dict(edit_payload, concepts_md="overflow token budget text " * 600)
            r_422 = client.put(f"/api/lectures/{slug}/objectives/1", json=too_big)
            assert r_422.status_code == 422
    finally:
        app.dependency_overrides.clear()


def test_asset_route_rejects_path_traversal(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    (vault / "secret.txt").write_text("top-secret", encoding="utf-8")
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    app.dependency_overrides[get_settings_store] = lambda: store
    try:
        with TestClient(app) as client:
            r = client.get("/api/lectures/..%2F/assets/secret.txt")
            assert r.status_code in (400, 404)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.live
async def test_live_pdf_prep_into_obsidian_vault(tmp_path: Path):
    vault_root = Path(r"C:\local-ai\Memory\Memory")
    sample_pdf = Path(r"D:\projects\local-ai-tutor\docs\lecs-test\Lab 9 - Greedy Algorithms.pdf")
    if not vault_root.is_dir() or not sample_pdf.is_file():
        pytest.skip("Live Obsidian vault or sample PDF not present on this machine")

    obsidian_dir = vault_root / ".obsidian"
    agent_dir = vault_root / "_agent"
    obsidian_before = sorted(p.name for p in obsidian_dir.iterdir()) if obsidian_dir.is_dir() else None
    agent_before = sorted(p.name for p in agent_dir.iterdir()) if agent_dir.is_dir() else None

    store = SettingsStore(tmp_path / "config.local.json")
    store.save(
        AppSettings(
            obsidian_vault_path=str(vault_root),
            docling_cache_dir=r"D:\ai-cache\docling",
        )
    )
    reg = ProviderRegistry(store.current)

    llama_reachable = False
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(f"{store.current.llama_server_url}/v1/models")
            llama_reachable = resp.status_code == 200
    except httpx.HTTPError:
        llama_reachable = False

    if not llama_reachable:
        # Fallback to deterministic offline LLM stub if llama-server is stopped.
        reg._llm = FakeLLM()  # type: ignore[assignment]

    staged_pdf = tmp_path / "live-test-lab-9-greedy.pdf"
    shutil.copy2(sample_pdf, staged_pdf)

    mgr = PrepJobManager(store, reg)
    lecture_slug: str | None = None
    try:
        started = mgr.start_job(
            staged_pdf,
            "live-test-lab-9-greedy.pdf",
            ocr_mode="standard",
            vision_mode="auto" if llama_reachable else "skip",
        )
        done = await mgr.wait_for_job(started.job_id)
        assert done.stage == "ready", done.error
        assert done.lecture_slug is not None
        lecture_slug = done.lecture_slug

        vm = VaultManager(vault_root)
        detail = vm.read_lecture_detail(lecture_slug)
        lec_dir = vm.lecture_dir(lecture_slug)
        assert (lec_dir / "index.md").is_file()
        assert 3 <= len(detail.objectives) <= 8
        assert all(1 <= obj.token_count <= MAX_OBJECTIVE_TOKENS for obj in detail.objectives)
        assert len(list(lec_dir.glob("obj-*.md"))) == len(detail.objectives)
    finally:
        await mgr.aclose()
        await reg.aclose()
        if lecture_slug:
            created_dir = VaultManager(vault_root).lecture_dir(lecture_slug)
            if created_dir.is_dir():
                shutil.rmtree(created_dir, ignore_errors=True)
        if obsidian_before is not None:
            assert sorted(p.name for p in obsidian_dir.iterdir()) == obsidian_before
        if agent_before is not None:
            assert sorted(p.name for p in agent_dir.iterdir()) == agent_before
