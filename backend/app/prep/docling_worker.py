from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import time
import unicodedata

from docling.datamodel.accelerator_options import AcceleratorDevice, AcceleratorOptions
from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import (
    OcrMode,
    PdfPipelineOptions,
    RapidOcrOptions,
    TableFormerMode,
    TableStructureOptions,
    TesseractCliOcrOptions,
)
from docling.datamodel.settings import settings as docling_settings
from docling.document_converter import DocumentConverter, ImageFormatOption, PdfFormatOption
from docling_core.types.doc import ImageRefMode, PictureItem
from PIL import Image
import psutil

from app.prep.image_filter import filter_extracted_diagrams
from app.prep.models import ExtractedDiagram, ExtractionResult, OcrModeChoice

_IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp"})
_MAX_IMAGE_EDGE = 1600


def build_pdf_pipeline_options(
    ocr_mode: OcrModeChoice,
    *,
    has_tesseract: bool | None = None,
) -> tuple[PdfPipelineOptions, str]:
    if has_tesseract is None:
        has_tesseract = shutil.which("tesseract") is not None

    if ocr_mode == "scanned_arabic":
        if has_tesseract:
            ocr_options = TesseractCliOcrOptions(lang=["eng", "ara"], mode=OcrMode.FULL_PAGE)
            engine_name = "tesseract_eng_ara"
        else:
            ocr_options = RapidOcrOptions(
                backend="onnxruntime",
                lang=["iso:ar"],
                mode=OcrMode.FULL_PAGE,
            )
            engine_name = "rapidocr_ar_fullpage"
    elif ocr_mode == "force_ocr":
        ocr_options = RapidOcrOptions(
            backend="onnxruntime",
            lang=["iso:en"],
            mode=OcrMode.FULL_PAGE,
        )
        engine_name = "rapidocr_en_fullpage"
    else:
        ocr_options = RapidOcrOptions(
            backend="onnxruntime",
            lang=["iso:en"],
            mode=OcrMode.DEFAULT,
        )
        engine_name = "rapidocr_en"

    opts = PdfPipelineOptions(
        accelerator_options=AcceleratorOptions(device=AcceleratorDevice.CPU, num_threads=4),
        do_table_structure=True,
        table_structure_options=TableStructureOptions(mode=TableFormerMode.FAST),
        generate_picture_images=True,
        images_scale=1.0,
        do_ocr=True,
        ocr_options=ocr_options,
    )
    return opts, engine_name


def insert_page_markers(
    markdown: str,
    placeholder: str = "<!-- page-break -->",
) -> str:
    if not markdown.strip():
        return markdown
    parts = markdown.split(placeholder)
    out = [f"[page 1]\n{parts[0]}"]
    for idx, part in enumerate(parts[1:], start=2):
        out.append(f"\n[page {idx}]\n{part}")
    return "".join(out)


def replace_image_placeholders(
    markdown: str,
    diagram_ids: list[str],
    placeholder: str = "<!-- image -->",
    *,
    kept_ids: set[str] | None = None,
) -> str:
    out = markdown
    remaining: list[str] = []
    for diagram_id in diagram_ids:
        is_kept = kept_ids is None or diagram_id in kept_ids
        if not is_kept:
            if placeholder in out:
                out = out.replace(placeholder, "", 1)
            continue
        marker = f"<!-- DIAGRAM:{diagram_id} -->"
        if placeholder in out:
            out = out.replace(placeholder, marker, 1)
        else:
            remaining.append(marker)

    if remaining:
        out = f"{out.rstrip()}\n\n## Extracted Figures\n" + "\n".join(remaining) + "\n"
    return out


def _save_diagram_image(img: Image.Image, dest: Path) -> None:
    if max(img.size) > _MAX_IMAGE_EDGE:
        img = img.copy()
        img.thumbnail((_MAX_IMAGE_EDGE, _MAX_IMAGE_EDGE), Image.Resampling.LANCZOS)
    img.save(dest, format="PNG")


def run_worker(
    input_path: Path,
    assets_dir: Path,
    output_json: Path,
    ocr_mode: OcrModeChoice,
    cache_dir: Path,
) -> ExtractionResult:
    t_start = time.perf_counter()
    cache_dir.mkdir(parents=True, exist_ok=True)
    assets_dir.mkdir(parents=True, exist_ok=True)
    output_json.parent.mkdir(parents=True, exist_ok=True)

    docling_settings.cache_dir = cache_dir
    docling_settings.perf.page_batch_size = 2

    pdf_opts, ocr_engine = build_pdf_pipeline_options(ocr_mode)
    converter = DocumentConverter(
        format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=pdf_opts),
            InputFormat.IMAGE: ImageFormatOption(pipeline_options=pdf_opts),
        }
    )

    conv_result = converter.convert(input_path)
    doc = conv_result.document

    diagrams: list[ExtractedDiagram] = []
    raw_picture_ids: list[str] = []
    idx = 0
    for item, _level in doc.iterate_items():
        if not isinstance(item, PictureItem):
            continue
        idx += 1
        diagram_id = f"fig-{idx:03d}"
        raw_picture_ids.append(diagram_id)
        img = item.get_image(doc)
        if img is None:
            continue
        filename = f"{diagram_id}.png"
        _save_diagram_image(img, assets_dir / filename)
        page_number = item.prov[0].page_no if getattr(item, "prov", None) else None
        raw_caption = item.caption_text(doc) or ""
        caption = unicodedata.normalize("NFKC", raw_caption).strip()
        diagrams.append(
            ExtractedDiagram(
                diagram_id=diagram_id,
                filename=filename,
                page_number=page_number,
                caption=caption,
            )
        )

    t_filter = time.perf_counter()
    diagrams, dropped_count = filter_extracted_diagrams(diagrams, assets_dir)
    figure_filter_ms = round((time.perf_counter() - t_filter) * 1000.0, 1)

    if input_path.suffix.lower() in _IMAGE_EXTENSIONS and not diagrams:
        with Image.open(input_path) as uploaded_img:
            _save_diagram_image(uploaded_img, assets_dir / "fig-001.png")
        diagrams.append(
            ExtractedDiagram(
                diagram_id="fig-001",
                filename="fig-001.png",
                page_number=1,
                caption="",
            )
        )
        if "fig-001" not in raw_picture_ids:
            raw_picture_ids.append("fig-001")

    raw_md = doc.export_to_markdown(
        image_mode=ImageRefMode.PLACEHOLDER,
        image_placeholder="<!-- image -->",
        page_break_placeholder="<!-- page-break -->",
    )
    norm_md = unicodedata.normalize("NFKC", raw_md)
    paged_md = insert_page_markers(norm_md)
    kept_id_set = {d.diagram_id for d in diagrams}
    final_md = replace_image_placeholders(paged_md, raw_picture_ids, kept_ids=kept_id_set)
    final_md = final_md.replace("<!-- image -->", "")

    pages = getattr(doc, "pages", None)
    page_count = len(pages) if pages else (1 if final_md.strip() else 0)
    peak_rss_mb = round(psutil.Process().memory_info().rss / (1024 * 1024), 1)
    extract_ms = round((time.perf_counter() - t_start) * 1000.0, 1)

    result = ExtractionResult(
        markdown=final_md,
        diagrams=diagrams,
        page_count=page_count,
        ocr_engine_used=ocr_engine,
        worker_pid=os.getpid(),
        peak_rss_mb=peak_rss_mb,
        dropped_diagram_count=dropped_count,
        extract_ms=extract_ms,
        figure_filter_ms=figure_filter_ms,
    )

    tmp_path = output_json.with_suffix(output_json.suffix + ".tmp")
    tmp_path.write_text(result.model_dump_json(), encoding="utf-8")
    os.replace(tmp_path, output_json)
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Isolated CPU Docling extraction worker.")
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--assets-dir", required=True, type=Path)
    parser.add_argument("--output-json", required=True, type=Path)
    parser.add_argument(
        "--ocr-mode",
        choices=["standard", "scanned_arabic", "force_ocr"],
        default="standard",
    )
    parser.add_argument("--cache-dir", type=Path, default=Path(r"D:\ai-cache\docling"))
    args = parser.parse_args(argv)

    run_worker(
        input_path=args.input,
        assets_dir=args.assets_dir,
        output_json=args.output_json,
        ocr_mode=args.ocr_mode,
        cache_dir=args.cache_dir,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
