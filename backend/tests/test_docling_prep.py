import os
from pathlib import Path
import sys

import psutil
import pytest

from docling.datamodel.accelerator_options import AcceleratorDevice
from docling.datamodel.pipeline_options import OcrMode, RapidOcrOptions, TableFormerMode, TesseractCliOcrOptions

from app.prep.docling_worker import (
    build_pdf_pipeline_options,
    insert_page_markers,
    replace_image_placeholders,
)
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.runner import ExtractionError, build_docling_env, extract_document


def test_docling_worker_options_and_subprocess_env_isolation(tmp_path: Path):
    opts_std, eng_std = build_pdf_pipeline_options("standard", has_tesseract=False)
    assert opts_std.accelerator_options.device == AcceleratorDevice.CPU
    assert opts_std.accelerator_options.num_threads == 4
    assert opts_std.do_table_structure is True
    assert opts_std.generate_picture_images is True
    assert opts_std.images_scale == 1.0
    assert opts_std.table_structure_options.mode == TableFormerMode.FAST
    assert isinstance(opts_std.ocr_options, RapidOcrOptions)
    assert opts_std.ocr_options.backend == "onnxruntime"
    assert eng_std == "rapidocr_en"

    # Force OCR uses CPU RapidOCR FULL_PAGE with fast table defaults
    opts_force, eng_force = build_pdf_pipeline_options("force_ocr", has_tesseract=False)
    assert opts_force.images_scale == 1.0
    assert opts_force.table_structure_options.mode == TableFormerMode.FAST
    assert isinstance(opts_force.ocr_options, RapidOcrOptions)
    assert opts_force.ocr_options.mode == OcrMode.FULL_PAGE
    assert eng_force == "rapidocr_en_fullpage"

    # Scanned/Arabic without Tesseract falls back to CPU RapidOCR Arabic FULL_PAGE
    opts_ar, eng_ar = build_pdf_pipeline_options("scanned_arabic", has_tesseract=False)
    assert isinstance(opts_ar.ocr_options, RapidOcrOptions)
    assert opts_ar.ocr_options.mode == OcrMode.FULL_PAGE
    assert eng_ar == "rapidocr_ar_fullpage"

    # Scanned/Arabic with Tesseract uses TesseractCliOcrOptions(eng+ara)
    opts_tess, eng_tess = build_pdf_pipeline_options("scanned_arabic", has_tesseract=True)
    assert isinstance(opts_tess.ocr_options, TesseractCliOcrOptions)
    assert opts_tess.ocr_options.mode == OcrMode.FULL_PAGE
    assert eng_tess == "tesseract_eng_ara"

    env = build_docling_env(tmp_path / "docling-cache", base_env={"PATH": "C:\\Windows"})
    assert env["CUDA_VISIBLE_DEVICES"] == ""
    assert env["DOCLING_CACHE_DIR"] == str(tmp_path / "docling-cache")
    assert env["HF_HOME"] == str(tmp_path / "docling-cache" / "hf")
    assert env["HF_HUB_CACHE"] == str(tmp_path / "docling-cache" / "hf" / "hub")
    assert env["TORCH_HOME"] == str(tmp_path / "docling-cache" / "torch")

    md = replace_image_placeholders("A\n<!-- image -->\nB\n<!-- image -->", ["fig-001", "fig-002"])
    assert "<!-- DIAGRAM:fig-001 -->" in md and "<!-- DIAGRAM:fig-002 -->" in md

    # Extra diagrams beyond placeholders are appended under Extracted Figures
    md_extra = replace_image_placeholders("Intro\n<!-- image -->", ["fig-001", "fig-002"])
    assert "<!-- DIAGRAM:fig-001 -->" in md_extra
    assert "## Extracted Figures" in md_extra
    assert "<!-- DIAGRAM:fig-002 -->" in md_extra


def test_replace_image_placeholders_keeps_filtered_diagrams_on_original_page():
    paged_md = "[page 1]\nLogo:\n<!-- image -->\n[page 2]\nArchitecture:\n<!-- image -->\n[page 3]\nFooter:\n<!-- image -->"
    # fig-001 (page 1 logo) and fig-003 (page 3 footer) were dropped; only fig-002 (page 2) survived.
    out = replace_image_placeholders(
        paged_md,
        ["fig-001", "fig-002", "fig-003"],
        kept_ids={"fig-002"},
    )
    p1, rest = out.split("[page 2]")
    p2, p3 = rest.split("[page 3]")
    assert "<!-- DIAGRAM:" not in p1
    assert "<!-- image -->" not in p1
    assert "<!-- DIAGRAM:fig-002 -->" in p2
    assert "<!-- DIAGRAM:" not in p3
    assert "<!-- image -->" not in p3


def test_insert_page_markers():
    assert insert_page_markers("a<!-- page-break -->b<!-- page-break -->c", "<!-- page-break -->") == (
        "[page 1]\na\n[page 2]\nb\n[page 3]\nc"
    )
    assert insert_page_markers("", "<!-- page-break -->") == ""
    assert insert_page_markers("   \n", "<!-- page-break -->") == "   \n"


async def test_markdown_upload_bypasses_docling_subprocess(tmp_path: Path):
    src = tmp_path / "notes.md"
    # Includes fullwidth compatibility chars to verify NFKC normalization
    src.write_text("# \uff30\uff41\uff47\uff49\uff4e\uff47\n\nFrame size = 4KB\n", encoding="utf-8")
    assets = tmp_path / "assets"

    res = await extract_document(src, assets, python_executable="SHOULD_NOT_BE_CALLED")
    assert res.markdown.startswith("# Paging")
    assert res.diagrams == []
    assert res.worker_pid is None
    assert res.ocr_engine_used == "direct_markdown"

    bad = tmp_path / "archive.zip"
    bad.write_bytes(b"PK")
    with pytest.raises(ExtractionError):
        await extract_document(bad, assets)

    with pytest.raises(ExtractionError):
        await extract_document(tmp_path / "missing.pdf", assets)


async def test_extract_document_runs_isolated_subprocess_and_parses_output(tmp_path: Path, monkeypatch):
    pdf = tmp_path / "lecture.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    assets = tmp_path / "assets"
    captured = {}

    async def fake_exec(*cmd, **kwargs):
        captured["cmd"] = list(cmd)
        captured["env"] = kwargs["env"]
        out_idx = captured["cmd"].index("--output-json") + 1
        out_path = Path(captured["cmd"][out_idx])
        captured["out_path"] = out_path
        payload = ExtractionResult(
            markdown="# OS Paging\n<!-- DIAGRAM:fig-001 -->",
            diagrams=[ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1, caption="Fig 1")],
            page_count=3,
            ocr_engine_used="rapidocr_en",
            worker_pid=99999,
            peak_rss_mb=512.5,
        )
        out_path.write_text(payload.model_dump_json(), encoding="utf-8")

        class FakeProc:
            returncode = 0

            async def communicate(self):
                return (b"", b"")

            def kill(self):
                pass

        return FakeProc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", fake_exec)
    res = await extract_document(pdf, assets, ocr_mode="standard", cache_dir=tmp_path / "cache")
    assert captured["cmd"][:3] == [sys.executable, "-m", "app.prep.docling_worker"]
    assert captured["env"]["CUDA_VISIBLE_DEVICES"] == ""
    assert res.worker_pid == 99999
    assert res.diagrams[0].diagram_id == "fig-001"
    assert not captured["out_path"].exists(), "Temp output JSON must be cleaned up"


async def test_extract_document_propagates_subprocess_error_and_timeout(tmp_path: Path, monkeypatch):
    pdf = tmp_path / "broken.pdf"
    pdf.write_bytes(b"%PDF-1.4 broken")
    assets = tmp_path / "assets"

    async def fake_fail(*cmd, **kwargs):
        class FailProc:
            returncode = 2

            async def communicate(self):
                return (b"", b"Docling boom: corrupt xref")

            def kill(self):
                pass

        return FailProc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", fake_fail)
    with pytest.raises(ExtractionError, match="corrupt xref"):
        await extract_document(pdf, assets, cache_dir=tmp_path / "cache")

    killed = {"flag": False}

    async def fake_hang(*cmd, **kwargs):
        import asyncio

        class HangProc:
            returncode = None

            async def communicate(self):
                await asyncio.sleep(5)
                return (b"", b"")

            def kill(self):
                killed["flag"] = True

            async def wait(self):
                return -9

        return HangProc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", fake_hang)
    with pytest.raises(ExtractionError, match="timed out"):
        await extract_document(pdf, assets, cache_dir=tmp_path / "cache", timeout_s=0.05)
    assert killed["flag"] is True


async def test_extract_document_kills_subprocess_on_cancellation(tmp_path: Path, monkeypatch):
    import asyncio

    pdf = tmp_path / "cancel.pdf"
    pdf.write_bytes(b"%PDF-1.4 cancel")
    assets = tmp_path / "assets"
    state = {"started": asyncio.Event(), "killed": False, "waited": False, "out_path": None}

    async def fake_hang(*cmd, **kwargs):
        out_idx = list(cmd).index("--output-json") + 1
        state["out_path"] = Path(cmd[out_idx])
        state["out_path"].write_text("partial", encoding="utf-8")

        class HangProc:
            returncode = None

            async def communicate(self):
                state["started"].set()
                await asyncio.sleep(10)
                return (b"", b"")

            def kill(self):
                state["killed"] = True

            async def wait(self):
                state["waited"] = True
                return -9

        return HangProc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", fake_hang)
    task = asyncio.create_task(extract_document(pdf, assets, cache_dir=tmp_path / "cache"))
    await state["started"].wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert state["killed"] is True
    assert state["waited"] is True
    assert state["out_path"] is not None and not state["out_path"].exists()


async def test_extract_document_falls_back_to_popen_on_selector_loop_not_implemented(
    tmp_path: Path, monkeypatch
):
    pdf = tmp_path / "windows_reload.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    assets = tmp_path / "assets"

    async def raise_not_impl(*cmd, **kwargs):
        raise NotImplementedError("SelectorEventLoop does not support subprocesses on Windows")

    captured: dict[str, object] = {}

    class FakePopen:
        def __init__(self, cmd, **kwargs):
            captured["cmd"] = list(cmd)
            captured["env"] = kwargs["env"]
            out_idx = captured["cmd"].index("--output-json") + 1
            out_path = Path(captured["cmd"][out_idx])
            captured["out_path"] = out_path
            payload = ExtractionResult(
                markdown="# Fallback PDF\n[page 1]\nWorked under SelectorEventLoop.",
                diagrams=[],
                page_count=1,
                ocr_engine_used="rapidocr_en",
                worker_pid=42424,
                peak_rss_mb=200.0,
            )
            out_path.write_text(payload.model_dump_json(), encoding="utf-8")
            self.returncode = 0

        def communicate(self):
            return (b"", b"")

        def poll(self):
            return self.returncode

        def kill(self):
            self.returncode = -9

        def wait(self, timeout=None):
            return self.returncode

    monkeypatch.setattr("asyncio.create_subprocess_exec", raise_not_impl)
    monkeypatch.setattr("subprocess.Popen", FakePopen)

    res = await extract_document(pdf, assets, ocr_mode="standard", cache_dir=tmp_path / "cache")
    assert res.worker_pid == 42424
    assert "Fallback PDF" in res.markdown
    assert captured["env"]["CUDA_VISIBLE_DEVICES"] == ""
    assert not Path(captured["out_path"]).exists()


@pytest.mark.live
async def test_live_docling_extracts_real_lecture_pdf_and_releases_worker(tmp_path: Path):
    sample_pdf = Path(r"D:\projects\local-ai-tutor\docs\lecs-test\Lab 9 - Greedy Algorithms.pdf")
    if not sample_pdf.is_file():
        pytest.skip(f"Sample lecture PDF not found: {sample_pdf}")

    cache_dir = Path(r"D:\ai-cache\docling")
    assets = tmp_path / "assets"
    res = await extract_document(sample_pdf, assets, ocr_mode="force_ocr", cache_dir=cache_dir)

    assert len(res.markdown.strip()) > 200
    assert res.worker_pid is not None and res.worker_pid != os.getpid()
    assert not psutil.pid_exists(res.worker_pid), "Docling worker process must have exited to free RAM"
    assert cache_dir.is_dir()
    for diag in res.diagrams:
        assert (assets / diag.filename).is_file()
