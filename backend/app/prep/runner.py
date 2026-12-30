from __future__ import annotations

import asyncio
from collections.abc import Mapping
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unicodedata
import uuid

import pymupdf

from app.prep.fast_pdf_extractor import (
    MIN_DIGITAL_CHARS_PER_PAGE,
    extract_digital_pdf_fast,
    inspect_pdf_pages,
)
from app.prep.models import ExtractedDiagram, ExtractionResult, OcrModeChoice

logger = logging.getLogger(__name__)
_PAGE_MARKER_SPLIT_RE = re.compile(r"(?m)^\[page\s+(\d+)\]\s*$")
_DIAG_NUM_RE = re.compile(r"(\d+)$")
_DIAGRAM_MARKER_RE = re.compile(r"<!--\s*DIAGRAM:(fig-\d+)\s*-->")
_ASSET_REF_RE = re.compile(r"assets/(fig-\d+)\.png")
_SYNTHETIC_MARKER_RE = re.compile(
    r"(?m)^(?:\[page\s+\d+\]|<!--\s*DIAGRAM:[^\s>]+\s*-->|!\[[^\]]*\]\([^)]*\))\s*$"
)


def _body_text_length(markdown: str) -> int:
    return len(_SYNTHETIC_MARKER_RE.sub("", markdown).strip())


def _move_staged_assets(src_dir: Path, dst_dir: Path) -> None:
    if not src_dir.is_dir():
        return
    dst_dir.mkdir(parents=True, exist_ok=True)
    for item in src_dir.iterdir():
        if item.is_file():
            shutil.move(str(item), str(dst_dir / item.name))

SUPPORTED_EXTENSIONS: frozenset[str] = frozenset(
    {".pdf", ".pptx", ".docx", ".md", ".markdown", ".png", ".jpg", ".jpeg", ".webp"}
)
MAX_UPLOAD_BYTES: int = 25 * 1024 * 1024

_MARKDOWN_EXTENSIONS = frozenset({".md", ".markdown"})


class ExtractionError(RuntimeError):
    """Raised when document extraction fails or input is unsupported."""


def build_docling_env(
    cache_dir: Path,
    base_env: Mapping[str, str] | None = None,
) -> dict[str, str]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ if base_env is None else base_env)
    env["CUDA_VISIBLE_DEVICES"] = ""
    env["DOCLING_CACHE_DIR"] = str(cache_dir)
    env["HF_HOME"] = str(cache_dir / "hf")
    env["HF_HUB_CACHE"] = str(cache_dir / "hf" / "hub")
    env["TORCH_HOME"] = str(cache_dir / "torch")
    return env


async def _run_popen_fallback(
    cmd: list[str],
    *,
    cwd: str,
    env: dict[str, str],
    creationflags: int,
    timeout_s: float,
) -> tuple[int, bytes]:
    popen = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
        env=env,
        creationflags=creationflags,
    )
    try:
        _stdout, stderr = await asyncio.wait_for(asyncio.to_thread(popen.communicate), timeout=timeout_s)
    except TimeoutError as exc:
        if popen.poll() is None:
            popen.kill()
            await asyncio.to_thread(popen.wait)
        raise ExtractionError(f"Docling worker timed out after {timeout_s}s") from exc
    except BaseException:
        if popen.poll() is None:
            popen.kill()
            popen.wait(timeout=5)
        raise
    return popen.returncode, stderr or b""


async def _run_worker_subprocess(
    cmd: list[str],
    *,
    cwd: str,
    env: dict[str, str],
    creationflags: int,
    timeout_s: float,
) -> tuple[int, bytes]:
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd,
            env=env,
            creationflags=creationflags,
        )
    except NotImplementedError:
        # Windows SelectorEventLoop (e.g. uvicorn --reload) does not support asyncio subprocess pipes.
        return await _run_popen_fallback(
            cmd,
            cwd=cwd,
            env=env,
            creationflags=creationflags,
            timeout_s=timeout_s,
        )

    try:
        _stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout_s)
    except TimeoutError as exc:
        if proc.returncode is None:
            proc.kill()
            wait_fn = getattr(proc, "wait", None)
            if callable(wait_fn):
                await wait_fn()
        raise ExtractionError(f"Docling worker timed out after {timeout_s}s") from exc
    except BaseException:
        if proc.returncode is None:
            proc.kill()
            wait_fn = getattr(proc, "wait", None)
            if callable(wait_fn):
                await wait_fn()
        raise
    return int(proc.returncode or 0), stderr or b""


def _split_pages_markdown(markdown: str) -> dict[int, str]:
    matches = list(_PAGE_MARKER_SPLIT_RE.finditer(markdown))
    if not matches:
        return {1: markdown.strip()} if markdown.strip() else {}
    out: dict[int, str] = {}
    for idx, match in enumerate(matches):
        page_no = int(match.group(1))
        start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(markdown)
        out[page_no] = markdown[start:end].strip()
    return out


def _write_subset_pdf(src_pdf: Path, dest_pdf: Path, pages_1idx: list[int]) -> None:
    with pymupdf.open(src_pdf) as src, pymupdf.open() as dst:
        for pno in pages_1idx:
            dst.insert_pdf(src, from_page=pno - 1, to_page=pno - 1)
        dst.save(dest_pdf)


async def _run_docling_worker(
    input_path: Path,
    assets_dir: Path,
    *,
    ocr_mode: OcrModeChoice,
    cache_dir: Path,
    python_executable: str,
    timeout_s: float,
) -> ExtractionResult:
    assets_dir.mkdir(parents=True, exist_ok=True)
    output_json = assets_dir.parent / f".docling-result-{uuid.uuid4().hex}.json"
    backend_root = Path(__file__).resolve().parents[2]
    env = build_docling_env(cache_dir)
    creationflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0

    cmd = [
        python_executable,
        "-m",
        "app.prep.docling_worker",
        "--input",
        str(input_path),
        "--assets-dir",
        str(assets_dir),
        "--output-json",
        str(output_json),
        "--ocr-mode",
        ocr_mode,
        "--cache-dir",
        str(cache_dir),
    ]

    try:
        returncode, stderr = await _run_worker_subprocess(
            cmd,
            cwd=str(backend_root),
            env=env,
            creationflags=creationflags,
            timeout_s=timeout_s,
        )
        if returncode != 0:
            err_tail = stderr.decode("utf-8", errors="replace").strip()[-600:]
            raise ExtractionError(
                f"Docling worker failed (exit {returncode}): {err_tail}"
            )

        if not output_json.is_file():
            raise ExtractionError("Docling worker exited cleanly without writing output JSON")

        return ExtractionResult.model_validate_json(output_json.read_text(encoding="utf-8"))
    finally:
        output_json.unlink(missing_ok=True)


async def _extract_mixed_pdf(
    input_path: Path,
    assets_dir: Path,
    *,
    digital_pages: list[int],
    scanned_pages: list[int],
    cache_dir: Path,
    python_executable: str,
    timeout_s: float,
) -> ExtractionResult:
    token = uuid.uuid4().hex
    fast_assets = assets_dir.parent / f".fast-assets-{token}"
    subset_pdf = assets_dir.parent / f".scanned-pages-{token}.pdf"
    scanned_assets = assets_dir.parent / f".scanned-assets-{token}"
    try:
        fast_res = await asyncio.to_thread(
            extract_digital_pdf_fast, input_path, fast_assets, pages=digital_pages
        )
        await asyncio.to_thread(_write_subset_pdf, input_path, subset_pdf, scanned_pages)
        docling_res = await _run_docling_worker(
            subset_pdf,
            scanned_assets,
            ocr_mode="standard",
            cache_dir=cache_dir,
            python_executable=python_executable,
            timeout_s=timeout_s,
        )

        merged_pages = _split_pages_markdown(fast_res.markdown)
        scanned_md_by_rel = _split_pages_markdown(docling_res.markdown)
        merged_diagrams = list(fast_res.diagrams)
        next_num = (
            max(
                (int(m.group(1)) for d in merged_diagrams if (m := _DIAG_NUM_RE.search(d.diagram_id))),
                default=0,
            )
            + 1
        )

        assets_dir.mkdir(parents=True, exist_ok=True)
        _move_staged_assets(fast_assets, assets_dir)

        id_remap: dict[str, str] = {}
        for diag in docling_res.diagrams:
            new_id = f"fig-{next_num:03d}"
            next_num += 1
            new_name = f"{new_id}.png"
            src_img = scanned_assets / diag.filename
            if src_img.is_file():
                shutil.move(str(src_img), str(assets_dir / new_name))
            orig_page = (
                scanned_pages[diag.page_number - 1]
                if diag.page_number and 1 <= diag.page_number <= len(scanned_pages)
                else scanned_pages[0]
            )
            id_remap[diag.diagram_id] = new_id
            merged_diagrams.append(
                ExtractedDiagram(
                    diagram_id=new_id,
                    filename=new_name,
                    page_number=orig_page,
                    caption=diag.caption,
                )
            )

        for rel_idx, orig_page in enumerate(scanned_pages, start=1):
            body = scanned_md_by_rel.get(rel_idx, "")
            if id_remap:
                body = _DIAGRAM_MARKER_RE.sub(
                    lambda m: f"<!-- DIAGRAM:{id_remap.get(m.group(1), m.group(1))} -->",
                    body,
                )
                body = _ASSET_REF_RE.sub(
                    lambda m: f"assets/{id_remap.get(m.group(1), m.group(1))}.png",
                    body,
                )
            merged_pages[orig_page] = body

        ordered = [f"[page {p}]\n{merged_pages[p]}" for p in sorted(merged_pages)]
        extract_ms = (fast_res.extract_ms or 0.0) + (docling_res.extract_ms or 0.0)
        filter_ms = (fast_res.figure_filter_ms or 0.0) + (docling_res.figure_filter_ms or 0.0)
        return ExtractionResult(
            markdown=unicodedata.normalize("NFKC", "\n\n".join(ordered)),
            diagrams=merged_diagrams,
            page_count=len(digital_pages) + len(scanned_pages),
            ocr_engine_used=f"pymupdf_fast+{docling_res.ocr_engine_used}",
            worker_pid=docling_res.worker_pid,
            peak_rss_mb=docling_res.peak_rss_mb,
            dropped_diagram_count=fast_res.dropped_diagram_count + docling_res.dropped_diagram_count,
            extract_ms=round(extract_ms, 1),
            figure_filter_ms=round(filter_ms, 1),
        )
    finally:
        subset_pdf.unlink(missing_ok=True)
        shutil.rmtree(fast_assets, ignore_errors=True)
        shutil.rmtree(scanned_assets, ignore_errors=True)


async def extract_document(
    input_path: Path,
    assets_dir: Path,
    *,
    ocr_mode: OcrModeChoice = "standard",
    cache_dir: Path = Path(r"D:\ai-cache\docling"),
    python_executable: str = sys.executable,
    timeout_s: float = 600.0,
) -> ExtractionResult:
    if not input_path.is_file():
        raise ExtractionError(f"Input file not found: {input_path}")

    ext = input_path.suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise ExtractionError(f"Unsupported file extension '{ext}': {input_path.name}")

    if ext in _MARKDOWN_EXTENSIONS:
        raw_md = input_path.read_text(encoding="utf-8", errors="replace")
        return ExtractionResult(
            markdown=unicodedata.normalize("NFKC", raw_md),
            diagrams=[],
            page_count=1,
            ocr_engine_used="direct_markdown",
            worker_pid=None,
            peak_rss_mb=None,
        )

    if ext == ".pdf" and ocr_mode == "standard":
        try:
            digital_pages, scanned_pages = await asyncio.to_thread(inspect_pdf_pages, input_path)
            if digital_pages and not scanned_pages:
                staging_assets = assets_dir.parent / f".fast-assets-{uuid.uuid4().hex}"
                try:
                    fast_res = await asyncio.to_thread(
                        extract_digital_pdf_fast, input_path, staging_assets
                    )
                    if _body_text_length(fast_res.markdown) >= MIN_DIGITAL_CHARS_PER_PAGE:
                        _move_staged_assets(staging_assets, assets_dir)
                        return fast_res
                finally:
                    shutil.rmtree(staging_assets, ignore_errors=True)
            elif digital_pages and scanned_pages:
                return await _extract_mixed_pdf(
                    input_path,
                    assets_dir,
                    digital_pages=digital_pages,
                    scanned_pages=scanned_pages,
                    cache_dir=cache_dir,
                    python_executable=python_executable,
                    timeout_s=timeout_s,
                )
        except ExtractionError:
            raise
        except Exception as exc:
            logger.warning("PyMuPDF fast path fell back to Docling for %s: %s", input_path.name, exc)

    return await _run_docling_worker(
        input_path,
        assets_dir,
        ocr_mode=ocr_mode,
        cache_dir=cache_dir,
        python_executable=python_executable,
        timeout_s=timeout_s,
    )
