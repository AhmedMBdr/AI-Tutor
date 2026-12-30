from __future__ import annotations

from collections import Counter
import io
from pathlib import Path
import re
import time
import unicodedata

from PIL import Image
import pymupdf

from app.prep.image_filter import filter_extracted_diagrams
from app.prep.models import ExtractedDiagram, ExtractionResult

MIN_DIGITAL_CHARS_PER_PAGE = 40
_MAX_IMAGE_EDGE = 1600
_VECTOR_PAD, _VECTOR_MIN_PRIMS = 24.0, 10
_VECTOR_MIN_W, _VECTOR_MIN_H, _VECTOR_MAX_RATIO = 200.0, 150.0, 0.85
_NO_HEADING_RE = re.compile(r"^(?:Q\.?\s*\d+\s*[.)]|\d+\s*[.)]|\(?[A-E]\s*[.)])")


def inspect_pdf_pages(pdf_path: Path) -> tuple[list[int], list[int]]:
    """Classify 1-indexed PDF pages into (digital_pages, scanned_pages)."""
    digital: list[int] = []
    scanned: list[int] = []
    with pymupdf.open(pdf_path) as doc:
        for idx, page in enumerate(doc, start=1):
            (digital if len(page.get_text("text").strip()) >= MIN_DIGITAL_CHARS_PER_PAGE else scanned).append(idx)
    return digital, scanned


def _save_pil_png(img: Image.Image, dest: Path) -> None:
    if img.mode not in ("RGB", "RGBA", "L"):
        img = img.convert("RGB")
    if max(img.size) > _MAX_IMAGE_EDGE:
        img = img.copy()
        img.thumbnail((_MAX_IMAGE_EDGE, _MAX_IMAGE_EDGE), Image.Resampling.LANCZOS)
    img.save(dest, format="PNG")


def _non_empty_rect(raw: pymupdf.Rect) -> pymupdf.Rect:
    # Horizontal/vertical line drawings have 0 height or 0 width, making PyMuPDF Rect.is_empty True.
    return pymupdf.Rect(raw.x0, raw.y0, max(raw.x1, raw.x0 + 1.0), max(raw.y1, raw.y0 + 1.0))


def _is_page_chrome(rect: pymupdf.Rect, page_rect: pymupdf.Rect) -> bool:
    page_area = max(page_rect.width * page_rect.height, 1.0)
    if rect.width * rect.height >= _VECTOR_MAX_RATIO * page_area:
        return True
    return rect.width <= 25.0 and (rect.x0 <= 2.0 or rect.x1 >= page_rect.width - 2.0)


def _has_table_grid(drawings: list[dict], page_rect: pymupdf.Rect) -> bool:
    h_ys: set[int] = set()
    v_xs: set[int] = set()
    rects: list[pymupdf.Rect] = []
    for d in drawings:
        if _is_page_chrome(pymupdf.Rect(d["rect"]), page_rect):
            continue
        for item in d.get("items", ()):
            op = item[0]
            if op == "l":
                p1, p2 = item[1], item[2]
                if abs(p1.y - p2.y) <= 2.0 and abs(p1.x - p2.x) >= 20.0:
                    h_ys.add(round(p1.y / 3.0))
                elif abs(p1.x - p2.x) <= 2.0 and abs(p1.y - p2.y) >= 12.0:
                    v_xs.add(round(p1.x / 3.0))
            elif op == "re" and not _is_page_chrome(item[1], page_rect):
                r = item[1]
                if r.width >= 20.0 and r.height <= 3.0:
                    h_ys.add(round(r.y0 / 3.0))
                elif r.height >= 12.0 and r.width <= 3.0:
                    v_xs.add(round(r.x0 / 3.0))
                elif r.width >= 20.0 and r.height >= 10.0:
                    rects.append(r)
    if len(h_ys) >= 3 and len(v_xs) >= 2:
        return True
    # Detect bordered cell grids (touching rectangles) without triggering on spaced flowchart boxes.
    return sum(
        1 for i, a in enumerate(rects)
        if any((a + (-3, -3, 3, 3)).intersects(b) for b in rects[i + 1 :])
    ) >= 3


def _estimate_body_font_size(doc: pymupdf.Document, page_indices: list[int]) -> float:
    sizes: Counter[float] = Counter()
    for p_idx in page_indices[: min(len(page_indices), 12)]:
        for block in doc[p_idx].get_text("dict").get("blocks", ()):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", ()):
                for span in line.get("spans", ()):
                    if txt := span.get("text", "").strip():
                        sizes[round(float(span.get("size", 11.0)), 1)] += len(txt)
    return sizes.most_common(1)[0][0] if sizes else 11.0


def _extract_page_markdown(
    page: pymupdf.Page, drawings: list[dict], body_size: float
) -> tuple[str, list[pymupdf.Rect]]:
    tables: list[tuple[pymupdf.Rect, str]] = []
    if _has_table_grid(drawings, page.rect):
        for tbl in page.find_tables().tables:
            if tbl.row_count >= 2 and tbl.col_count >= 2 and (md := (tbl.to_markdown() or "").strip()):
                tables.append((pymupdf.Rect(tbl.bbox), md))

    table_rects = [rect for rect, _ in tables]
    items: list[tuple[float, float, str]] = [(r.y0, r.x0, md) for r, md in tables]

    for block in page.get_text("dict", sort=True).get("blocks", ()):
        if block.get("type") != 0:
            continue
        bbox = pymupdf.Rect(block["bbox"])
        center = pymupdf.Point((bbox.x0 + bbox.x1) / 2, (bbox.y0 + bbox.y1) / 2)
        if any(tr.contains(center) for tr in table_rects):
            continue
        line_texts: list[str] = []
        max_size = 0.0
        for line in block.get("lines", ()):
            spans = [s for s in line.get("spans", ()) if s.get("text")]
            if joined := "".join(s["text"] for s in spans).strip():
                line_texts.append(joined)
                max_size = max(max_size, *(float(s.get("size", 0.0)) for s in spans if s["text"].strip()))
        if not line_texts:
            continue
        block_text = "\n".join(line_texts)
        single = " ".join(line_texts)
        if (
            len(line_texts) <= 2 and len(single) <= 120
            and not single.endswith("?") and not _NO_HEADING_RE.match(single)
        ):
            if max_size >= body_size * 1.35:
                block_text = f"# {single}"
            elif max_size >= body_size * 1.18:
                block_text = f"## {single}"
        items.append((bbox.y0, bbox.x0, block_text))

    items.sort(key=lambda it: (round(it[0], 1), round(it[1], 1)))
    return "\n\n".join(text for _, _, text in items), table_rects


def _cluster_vector_diagrams(
    drawings: list[dict], page_rect: pymupdf.Rect, table_rects: list[pymupdf.Rect]
) -> list[pymupdf.Rect]:
    page_area = max(page_rect.width * page_rect.height, 1.0)
    padded_tables = [tr + (-4, -4, 4, 4) for tr in table_rects]
    clusters: list[tuple[pymupdf.Rect, int]] = []
    for d in drawings:
        raw = pymupdf.Rect(d["rect"])
        if (raw.width <= 0 and raw.height <= 0) or _is_page_chrome(raw, page_rect):
            continue
        rect = _non_empty_rect(raw)
        if not any(tr.intersects(rect) for tr in padded_tables):
            clusters.append((rect, max(1, len(d.get("items", ())))))

    merged = True
    while merged and len(clusters) > 1:
        merged = False
        out: list[tuple[pymupdf.Rect, int]] = []
        used = [False] * len(clusters)
        for i in range(len(clusters)):
            if used[i]:
                continue
            cur_rect, cur_prims = clusters[i]
            used[i] = True
            for j in range(i + 1, len(clusters)):
                if not used[j] and (cur_rect + (-_VECTOR_PAD, -_VECTOR_PAD, _VECTOR_PAD, _VECTOR_PAD)).intersects(clusters[j][0]):
                    cur_rect, cur_prims, used[j], merged = cur_rect | clusters[j][0], cur_prims + clusters[j][1], True, True
            out.append((cur_rect, cur_prims))
        clusters = out

    kept = [
        rect for rect, prims in clusters
        if prims >= _VECTOR_MIN_PRIMS and rect.width >= _VECTOR_MIN_W
        and rect.height >= _VECTOR_MIN_H and rect.width * rect.height < _VECTOR_MAX_RATIO * page_area
    ]
    kept.sort(key=lambda r: (r.y0, r.x0))
    return kept


def extract_digital_pdf_fast(
    pdf_path: Path, assets_dir: Path, *, pages: list[int] | None = None
) -> ExtractionResult:
    """Fast CPU-only born-digital PDF extractor with table, raster, and vector-diagram support."""
    t_start = time.perf_counter()
    assets_dir.mkdir(parents=True, exist_ok=True)
    page_markdowns: dict[int, str] = {}
    raw_diagrams: list[ExtractedDiagram] = []

    def _add_diagram(pil_img: Image.Image, page_no: int) -> None:
        diag_id = f"fig-{len(raw_diagrams) + 1:03d}"
        filename = f"{diag_id}.png"
        _save_pil_png(pil_img, assets_dir / filename)
        raw_diagrams.append(ExtractedDiagram(diagram_id=diag_id, filename=filename, page_number=page_no))

    with pymupdf.open(pdf_path) as doc:
        total_pages = len(doc)
        selected = list(range(1, total_pages + 1)) if pages is None else [p for p in pages if 1 <= p <= total_pages]
        body_size = _estimate_body_font_size(doc, [p - 1 for p in selected])

        for page_no in selected:
            page = doc[page_no - 1]
            drawings = page.get_drawings()
            page_markdowns[page_no], table_rects = _extract_page_markdown(page, drawings, body_size)

            seen_xrefs: set[int] = set()
            for img_tuple in page.get_images(full=True):
                xref = int(img_tuple[0])
                if xref in seen_xrefs:
                    continue
                seen_xrefs.add(xref)
                info = doc.extract_image(xref)
                if not info or not info.get("image"):
                    continue
                try:
                    with Image.open(io.BytesIO(info["image"])) as pil_img:
                        _add_diagram(pil_img, page_no)
                except OSError:
                    continue

            for v_rect in _cluster_vector_diagrams(drawings, page.rect, table_rects):
                clip = (v_rect + (-6, -6, 6, 6)) & page.rect
                if not clip.is_empty:
                    pix = page.get_pixmap(clip=clip, dpi=150)
                    _add_diagram(Image.frombytes("RGB", (pix.width, pix.height), pix.samples), page_no)

    t_filter = time.perf_counter()
    kept_diagrams, dropped_count = filter_extracted_diagrams(raw_diagrams, assets_dir)
    figure_filter_ms = round((time.perf_counter() - t_filter) * 1000.0, 1)

    diagrams_by_page: dict[int, list[tuple[int, ExtractedDiagram]]] = {}
    for display_idx, diag in enumerate(kept_diagrams, start=1):
        pno = diag.page_number or (selected[0] if selected else 1)
        diagrams_by_page.setdefault(pno, []).append((display_idx, diag))

    sections: list[str] = []
    for page_no in selected:
        body = page_markdowns.get(page_no, "").strip()
        markers = [
            f"<!-- DIAGRAM:{d.diagram_id} -->\n![Diagram {idx}](assets/{d.filename})"
            for idx, d in diagrams_by_page.get(page_no, ())
        ]
        parts = [p for p in (body, "\n\n".join(markers)) if p]
        sections.append(f"[page {page_no}]\n" + "\n\n".join(parts))

    return ExtractionResult(
        markdown=unicodedata.normalize("NFKC", "\n\n".join(sections)),
        diagrams=kept_diagrams,
        page_count=len(selected),
        ocr_engine_used="pymupdf_fast",
        dropped_diagram_count=dropped_count,
        extract_ms=round((time.perf_counter() - t_start) * 1000.0, 1),
        figure_filter_ms=figure_filter_ms,
    )
