from __future__ import annotations

import io
from pathlib import Path

from PIL import Image, ImageDraw
import pymupdf

from app.prep.fast_pdf_extractor import (
    MIN_DIGITAL_CHARS_PER_PAGE,
    extract_digital_pdf_fast,
    inspect_pdf_pages,
)
from app.prep.image_filter import compute_dhash, filter_extracted_diagrams
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.runner import extract_document


def _make_logo_png(path: Path, size: tuple[int, int] = (300, 250)) -> None:
    img = Image.new("RGB", size, color=(245, 245, 245))
    draw = ImageDraw.Draw(img)
    # Distinct horizontal stripes + corner box for stable non-zero dHash
    for y in range(20, size[1] - 20, 30):
        draw.rectangle([20, y, size[0] - 20, y + 12], fill=(20, 60, 140))
    draw.ellipse([20, 20, 100, 100], fill=(200, 50, 50))
    img.save(path, format="PNG")


def _make_diagram_png(path: Path | None = None, size: tuple[int, int] = (500, 400)) -> bytes:
    img = Image.new("RGB", size, color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    # Asymmetric CPU block diagram with gradients/diagonals so dHash differs strongly from logo
    draw.rectangle([30, 30, 190, 160], fill=(40, 120, 180), outline=(0, 0, 0), width=4)
    draw.rectangle([280, 40, 460, 190], fill=(220, 160, 40), outline=(0, 0, 0), width=4)
    draw.rectangle([140, 240, 390, 360], fill=(70, 170, 90), outline=(0, 0, 0), width=4)
    draw.line([190, 95, 280, 115], fill=(0, 0, 0), width=5)
    draw.line([370, 190, 270, 240], fill=(0, 0, 0), width=5)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    data = buf.getvalue()
    if path is not None:
        path.write_bytes(data)
    return data


def _build_rich_synthetic_pdf(pdf_path: Path) -> None:
    doc = pymupdf.open()

    # Page 1: Heading + body text + bordered 3x3 table + 400x300 raster diagram
    p1 = doc.new_page(width=612, height=792)
    p1.insert_text((50, 60), "CPU Scheduling Algorithms", fontsize=22)
    p1.insert_text(
        (50, 95),
        "Preemptive and non-preemptive schedulers optimize turnaround and waiting time across ready queues.",
        fontsize=11,
    )

    # Draw a 3x3 bordered table (rows y=125..215, cols x=50..470)
    col_xs = [50, 190, 330, 470]
    row_ys = [125, 155, 185, 215]
    for y in row_ys:
        p1.draw_line((col_xs[0], y), (col_xs[-1], y), color=(0, 0, 0), width=1)
    for x in col_xs:
        p1.draw_line((x, row_ys[0]), (x, row_ys[-1]), color=(0, 0, 0), width=1)
    rows = [
        ["Algorithm", "Preemptive", "Starvation"],
        ["FCFS", "No", "No"],
        ["SJF", "Optional", "Possible"],
    ]
    for r_idx, row in enumerate(rows):
        for c_idx, cell in enumerate(row):
            p1.insert_text((col_xs[c_idx] + 8, row_ys[r_idx] + 20), cell, fontsize=10)

    raster_bytes = _make_diagram_png(size=(400, 300))
    p1.insert_image(pymupdf.Rect(80, 260, 480, 560), stream=raster_bytes)

    # Page 2: Heading + body text + clustered vector flowchart (>=12 primitives in >=200x150pt bbox)
    p2 = doc.new_page(width=612, height=792)
    p2.insert_text((50, 60), "Instruction Pipeline Stages", fontsize=22)
    p2.insert_text(
        (50, 95),
        "A classic five-stage RISC pipeline overlaps fetch, decode, execute, memory access, and writeback.",
        fontsize=11,
    )

    # 4 flowchart boxes + 8 connector/arrow/inner segments = 12+ vector primitives in ~360x220pt area
    boxes = [
        pymupdf.Rect(70, 150, 190, 210),
        pymupdf.Rect(270, 150, 390, 210),
        pymupdf.Rect(70, 290, 190, 350),
        pymupdf.Rect(270, 290, 390, 350),
    ]
    for rect in boxes:
        p2.draw_rect(rect, color=(0.1, 0.2, 0.5), fill=(0.9, 0.94, 1.0), width=1.5)
        # Inner divider line inside each box (+4 primitives)
        p2.draw_line((rect.x0 + 8, rect.y0 + 24), (rect.x1 - 8, rect.y0 + 24), color=(0.2, 0.3, 0.6), width=1)
    # 6 connecting arrows between boxes (+6 primitives => 14 primitives total, bbox 320x200pt)
    connectors = [
        ((190, 180), (270, 180)),
        ((260, 174), (270, 180)),
        ((260, 186), (270, 180)),
        ((330, 210), (330, 290)),
        ((270, 320), (190, 320)),
        ((130, 290), (130, 210)),
    ]
    for p_start, p_end in connectors:
        p2.draw_line(p_start, p_end, color=(0, 0, 0), width=1.5)
    p2.insert_text((95, 170), "Fetch", fontsize=10)
    p2.insert_text((295, 170), "Decode", fontsize=10)
    p2.insert_text((295, 310), "Execute", fontsize=10)
    p2.insert_text((95, 310), "Writeback", fontsize=10)

    doc.save(pdf_path)
    doc.close()


def _build_digital_single_page_pdf(pdf_path: Path) -> None:
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text(
        (50, 72),
        "Virtual memory uses page tables and TLBs to map virtual addresses to physical frames quickly.",
        fontsize=12,
    )
    doc.save(pdf_path)
    doc.close()


def test_image_filter_drops_small_banners_and_repeated_logos(tmp_path: Path) -> None:
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()

    # 1. Small 120x80 icon (dropped)
    Image.new("RGB", (120, 80), color=(30, 80, 160)).save(assets_dir / "fig-001.png", format="PNG")
    # 2. Wide 800x100 banner (aspect 8.0, dropped)
    Image.new("RGB", (800, 100), color=(180, 40, 40)).save(assets_dir / "fig-002.png", format="PNG")
    # 3 & 4. Identical 300x250 logo on pages 1 and 2 (both dropped as duplicate across >=2 pages)
    _make_logo_png(assets_dir / "fig-003.png", (300, 250))
    _make_logo_png(assets_dir / "fig-004.png", (300, 250))
    # 5. Unique 500x400 CPU diagram on page 2 (kept)
    _make_diagram_png(assets_dir / "fig-005.png", (500, 400))

    h_logo1 = compute_dhash(assets_dir / "fig-003.png")
    h_logo2 = compute_dhash(assets_dir / "fig-004.png")
    h_cpu = compute_dhash(assets_dir / "fig-005.png")
    assert isinstance(h_logo1, int)
    assert (h_logo1 ^ h_logo2).bit_count() == 0
    assert (h_logo1 ^ h_cpu).bit_count() > 4

    diagrams = [
        ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1),
        ExtractedDiagram(diagram_id="fig-002", filename="fig-002.png", page_number=1),
        ExtractedDiagram(diagram_id="fig-003", filename="fig-003.png", page_number=1),
        ExtractedDiagram(diagram_id="fig-004", filename="fig-004.png", page_number=2),
        ExtractedDiagram(diagram_id="fig-005", filename="fig-005.png", page_number=2),
    ]

    kept, dropped = filter_extracted_diagrams(diagrams, assets_dir)
    assert len(kept) == 1
    assert kept[0].diagram_id == "fig-005"
    assert dropped == 4
    assert (assets_dir / "fig-005.png").is_file()
    for removed in ("fig-001.png", "fig-002.png", "fig-003.png", "fig-004.png"):
        assert not (assets_dir / removed).exists()


def test_fast_pdf_extractor_extracts_text_tables_raster_and_vector_diagrams(tmp_path: Path) -> None:
    pdf_path = tmp_path / "synthetic_lecture.pdf"
    assets_dir = tmp_path / "assets"
    _build_rich_synthetic_pdf(pdf_path)

    assert MIN_DIGITAL_CHARS_PER_PAGE == 40
    digital_pages, scanned_pages = inspect_pdf_pages(pdf_path)
    assert digital_pages == [1, 2]
    assert scanned_pages == []

    res = extract_digital_pdf_fast(pdf_path, assets_dir)
    assert res.ocr_engine_used == "pymupdf_fast"
    assert res.page_count == 2
    assert "CPU Scheduling Algorithms" in res.markdown
    assert "Instruction Pipeline Stages" in res.markdown
    # Table content preserved as Markdown table
    assert "FCFS" in res.markdown and "SJF" in res.markdown
    assert "|" in res.markdown

    # Both raster (page 1) and vector flowchart (page 2) extracted into assets_dir
    assert len(res.diagrams) == 2
    pages_with_diagrams = {d.page_number for d in res.diagrams}
    assert pages_with_diagrams == {1, 2}
    for diag in res.diagrams:
        img_path = assets_dir / diag.filename
        assert img_path.is_file()
        assert f"assets/{diag.filename}" in res.markdown
        assert f"<!-- DIAGRAM:{diag.diagram_id} -->" in res.markdown


async def test_runner_bypasses_pymupdf_for_scanned_arabic_and_force_ocr(
    tmp_path: Path, monkeypatch
) -> None:
    pdf_path = tmp_path / "digital.pdf"
    _build_digital_single_page_pdf(pdf_path)

    docling_calls: list[list[str]] = []

    async def fake_exec(*cmd, **kwargs):
        cmd_list = list(cmd)
        docling_calls.append(cmd_list)
        out_idx = cmd_list.index("--output-json") + 1
        out_path = Path(cmd_list[out_idx])
        mode_idx = cmd_list.index("--ocr-mode") + 1
        mode_val = cmd_list[mode_idx]
        payload = ExtractionResult(
            markdown=f"[page 1]\nDocling extracted via {mode_val}",
            diagrams=[],
            page_count=1,
            ocr_engine_used=f"docling_{mode_val}",
            worker_pid=12345,
            peak_rss_mb=300.0,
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

    # 1. standard on born-digital PDF -> PyMuPDF fast path, 0 Docling calls
    res_std = await extract_document(
        pdf_path, tmp_path / "assets_std", ocr_mode="standard", cache_dir=tmp_path / "cache"
    )
    assert res_std.ocr_engine_used == "pymupdf_fast"
    assert "Virtual memory" in res_std.markdown
    assert len(docling_calls) == 0

    # 2. scanned_arabic -> invokes Docling worker
    res_ar = await extract_document(
        pdf_path, tmp_path / "assets_ar", ocr_mode="scanned_arabic", cache_dir=tmp_path / "cache"
    )
    assert res_ar.ocr_engine_used == "docling_scanned_arabic"
    assert len(docling_calls) == 1
    assert docling_calls[0][docling_calls[0].index("--ocr-mode") + 1] == "scanned_arabic"

    # 3. force_ocr -> invokes Docling worker
    res_force = await extract_document(
        pdf_path, tmp_path / "assets_force", ocr_mode="force_ocr", cache_dir=tmp_path / "cache"
    )
    assert res_force.ocr_engine_used == "docling_force_ocr"
    assert len(docling_calls) == 2
    assert docling_calls[1][docling_calls[1].index("--ocr-mode") + 1] == "force_ocr"


async def test_runner_hybrid_mixed_pdf_routes_only_scanned_pages_to_docling(
    tmp_path: Path, monkeypatch
) -> None:
    pdf_path = tmp_path / "mixed.pdf"
    doc = pymupdf.open()
    # Page 1 (digital): tiny 100x80 icon (raw fig-001, dropped) + real 400x300 diagram (raw fig-002, kept)
    p1 = doc.new_page()
    p1.insert_text(
        (50, 72),
        "Page one is born digital with plenty of selectable text about operating systems kernels.",
        fontsize=12,
    )
    tiny_buf = io.BytesIO()
    Image.new("RGB", (100, 80), color=(20, 20, 20)).save(tiny_buf, format="PNG")
    p1.insert_image(pymupdf.Rect(50, 100, 150, 180), stream=tiny_buf.getvalue())
    p1.insert_image(pymupdf.Rect(60, 220, 460, 520), stream=_make_diagram_png(size=(400, 300)))
    # Page 2 (scanned): no selectable text
    p2 = doc.new_page()
    p2.insert_image(pymupdf.Rect(60, 60, 500, 420), stream=_make_diagram_png(size=(440, 360)))
    doc.save(pdf_path)
    doc.close()

    assert inspect_pdf_pages(pdf_path) == ([1], [2])

    captured_page_counts: list[int] = []

    async def fake_exec(*cmd, **kwargs):
        cmd_list = list(cmd)
        in_path = Path(cmd_list[cmd_list.index("--input") + 1])
        assets_out = Path(cmd_list[cmd_list.index("--assets-dir") + 1])
        assets_out.mkdir(parents=True, exist_ok=True)
        with pymupdf.open(in_path) as sub:
            captured_page_counts.append(len(sub))
        # Create 2 Docling diagrams (fig-001, fig-002) with distinct colors to verify no overwrite
        Image.new("RGB", (300, 240), color=(255, 0, 0)).save(assets_out / "fig-001.png", format="PNG")
        Image.new("RGB", (300, 240), color=(0, 255, 0)).save(assets_out / "fig-002.png", format="PNG")
        out_path = Path(cmd_list[cmd_list.index("--output-json") + 1])
        payload = ExtractionResult(
            markdown="[page 1]\nOCR slide two.\n<!-- DIAGRAM:fig-001 -->\n<!-- DIAGRAM:fig-002 -->",
            diagrams=[
                ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1),
                ExtractedDiagram(diagram_id="fig-002", filename="fig-002.png", page_number=1),
            ],
            page_count=1,
            ocr_engine_used="rapidocr_en",
            worker_pid=55555,
            peak_rss_mb=250.0,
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

    assets_dir = tmp_path / "assets_mixed"
    res = await extract_document(
        pdf_path, assets_dir, ocr_mode="standard", cache_dir=tmp_path / "cache"
    )
    assert captured_page_counts == [1]
    assert res.page_count == 2
    assert res.ocr_engine_used == "pymupdf_fast+rapidocr_en"
    assert "[page 1]" in res.markdown and "born digital" in res.markdown
    assert "[page 2]" in res.markdown and "OCR slide two." in res.markdown

    # Fast path dropped fig-001 and kept fig-002 -> Docling diagrams MUST become fig-003 & fig-004 (no collision/overwrite)
    ids = [d.diagram_id for d in res.diagrams]
    assert ids == ["fig-002", "fig-003", "fig-004"]
    assert len(set(ids)) == 3
    assert "<!-- DIAGRAM:fig-002 -->" in res.markdown
    assert "<!-- DIAGRAM:fig-003 -->" in res.markdown
    assert "<!-- DIAGRAM:fig-004 -->" in res.markdown
    # Verify fig-002.png on disk is still the 400x300 PyMuPDF diagram, NOT overwritten by Docling's 300x240 red image
    with Image.open(assets_dir / "fig-002.png") as kept_fast_img:
        assert kept_fast_img.size == (400, 300)
    assert (assets_dir / "fig-003.png").is_file()
    assert (assets_dir / "fig-004.png").is_file()


async def test_runner_mixed_pdf_overlapping_id_remap_does_not_corrupt_markers(
    tmp_path: Path, monkeypatch
) -> None:
    pdf_path = tmp_path / "mixed_overlap.pdf"
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text(
        (50, 72),
        "Page one has one clean diagram (fig-001) and enough text to be classified digital.",
        fontsize=12,
    )
    p1.insert_image(pymupdf.Rect(60, 120, 460, 420), stream=_make_diagram_png(size=(400, 300)))
    p2 = doc.new_page()
    p2.insert_image(pymupdf.Rect(60, 60, 500, 420), stream=_make_diagram_png(size=(440, 360)))
    doc.save(pdf_path)
    doc.close()

    async def fake_exec(*cmd, **kwargs):
        cmd_list = list(cmd)
        assets_out = Path(cmd_list[cmd_list.index("--assets-dir") + 1])
        assets_out.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (300, 240), color=(255, 0, 0)).save(assets_out / "fig-001.png", format="PNG")
        Image.new("RGB", (300, 240), color=(0, 255, 0)).save(assets_out / "fig-002.png", format="PNG")
        out_path = Path(cmd_list[cmd_list.index("--output-json") + 1])
        payload = ExtractionResult(
            markdown="[page 1]\nTwo scanned figures:\n<!-- DIAGRAM:fig-001 -->\n<!-- DIAGRAM:fig-002 -->",
            diagrams=[
                ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1),
                ExtractedDiagram(diagram_id="fig-002", filename="fig-002.png", page_number=1),
            ],
            page_count=1,
            ocr_engine_used="rapidocr_en",
            worker_pid=55556,
            peak_rss_mb=250.0,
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
    res = await extract_document(
        pdf_path, tmp_path / "assets_overlap", ocr_mode="standard", cache_dir=tmp_path / "cache"
    )
    # Remap is {fig-001 -> fig-002, fig-002 -> fig-003}; single-pass must keep BOTH fig-002 and fig-003!
    assert [d.diagram_id for d in res.diagrams] == ["fig-001", "fig-002", "fig-003"]
    p2_md = res.markdown.split("[page 2]")[1]
    assert "<!-- DIAGRAM:fig-002 -->" in p2_md
    assert "<!-- DIAGRAM:fig-003 -->" in p2_md
    assert p2_md.count("<!-- DIAGRAM:fig-003 -->") == 1


async def test_runner_fallback_ignores_page_headers_and_cleans_stale_pngs(
    tmp_path: Path, monkeypatch
) -> None:
    pdf_path = tmp_path / "multi_empty.pdf"
    _build_digital_single_page_pdf(pdf_path)

    # Simulate 6 pages with only [page N] headers + diagram markers (> 40 raw chars, 0 real body text)
    # and a PNG written by extract_digital_pdf_fast before fallback triggers.
    def fake_inspect(_p: Path):
        return ([1, 2, 3, 4, 5, 6], [])

    def fake_fast(_p: Path, out_assets: Path, *, pages=None):
        out_assets.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (300, 250), color=(10, 20, 30)).save(out_assets / "fig-001.png", format="PNG")
        empty_pages_md = "\n\n".join(f"[page {n}]" for n in range(1, 7))
        empty_pages_md += "\n\n<!-- DIAGRAM:fig-001 -->\n![Diagram 1](assets/fig-001.png)"
        return ExtractionResult(
            markdown=empty_pages_md,
            diagrams=[ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=6)],
            page_count=6,
            ocr_engine_used="pymupdf_fast",
        )

    docling_called = {"count": 0}

    async def fake_exec(*cmd, **kwargs):
        docling_called["count"] += 1
        cmd_list = list(cmd)
        out_path = Path(cmd_list[cmd_list.index("--output-json") + 1])
        payload = ExtractionResult(
            markdown="[page 1]\nRecovered by Docling fallback.",
            diagrams=[],
            page_count=6,
            ocr_engine_used="rapidocr_en",
            worker_pid=66666,
            peak_rss_mb=200.0,
        )
        out_path.write_text(payload.model_dump_json(), encoding="utf-8")

        class FakeProc:
            returncode = 0

            async def communicate(self):
                return (b"", b"")

            def kill(self):
                pass

        return FakeProc()

    monkeypatch.setattr("app.prep.runner.inspect_pdf_pages", fake_inspect)
    monkeypatch.setattr("app.prep.runner.extract_digital_pdf_fast", fake_fast)
    monkeypatch.setattr("asyncio.create_subprocess_exec", fake_exec)

    assets_dir = tmp_path / "assets_fallback"
    res = await extract_document(
        pdf_path, assets_dir, ocr_mode="standard", cache_dir=tmp_path / "cache"
    )
    assert docling_called["count"] == 1
    assert res.ocr_engine_used == "rapidocr_en"
    assert not (assets_dir / "fig-001.png").exists(), "Stale fast-path PNG must not linger after fallback"
