from __future__ import annotations

import asyncio
from collections.abc import Mapping
import os
from pathlib import Path
import subprocess
import sys
import unicodedata
import uuid

from app.prep.models import ExtractionResult, OcrModeChoice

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
