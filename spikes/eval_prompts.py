from __future__ import annotations

import argparse
import asyncio
from collections import Counter
from datetime import datetime
import json
from pathlib import Path
import sys
import tempfile
import time

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import SettingsStore  # noqa: E402
from app.prep.objective_builder import build_objectives  # noqa: E402
from app.prep.quality import check_figure_grounding, check_objective_quality  # noqa: E402
from app.prep.runner import extract_document  # noqa: E402
from app.providers.registry import ProviderRegistry  # noqa: E402

DEFAULT_INPUT = "docs/lecs-test/lec3.pdf"
_TEXT_EXTS = frozenset({".md", ".markdown", ".txt"})


def _resolve_input(raw: str) -> Path:
    path = Path(raw)
    if path.is_file():
        return path
    repo_rel = REPO_ROOT / raw
    return repo_rel if repo_rel.is_file() else path


def _warning_type(message: str) -> str:
    if message.startswith("obj-") and ": " in message:
        return message.split(": ", 1)[1]
    if message.startswith("Lecture mentions "):
        return "ungrounded figure mentions"
    return message


async def _load_markdown(path: Path, cache_dir: Path) -> tuple[str, int]:
    ext = path.suffix.lower()
    if ext in _TEXT_EXTS:
        return path.read_text(encoding="utf-8", errors="replace"), 0
    if ext != ".pdf":
        raise ValueError(f"Unsupported input type '{ext}' for {path} (expected .pdf, .md, or .txt)")
    with tempfile.TemporaryDirectory() as tmpdir:
        result = await extract_document(path, Path(tmpdir) / "assets", cache_dir=cache_dir)
    return result.markdown, len(result.diagrams)


async def _eval_file(path: Path, registry: ProviderRegistry, cache_dir: Path) -> dict[str, object]:
    if not path.is_file():
        raise FileNotFoundError(f"Input file not found: {path}")
    t0 = time.perf_counter()
    markdown, diagram_count = await _load_markdown(path, cache_dir)
    objectives = await build_objectives(
        markdown,
        lecture_title=path.stem.strip() or "Untitled Lecture",
        llm_provider=registry.get_llm(),
    )
    elapsed_s = round(time.perf_counter() - t0, 2)

    warnings = check_figure_grounding(markdown, diagram_count)
    for obj in objectives:
        warnings.extend(check_objective_quality(obj))

    tokens = [obj.token_count for obj in objectives]
    warning_counts = dict(Counter(_warning_type(w) for w in warnings))
    return {
        "input": str(path),
        "filename": path.name,
        "elapsed_s": elapsed_s,
        "diagram_count": diagram_count,
        "objective_count": len(objectives),
        "tokens_per_objective": tokens,
        "warnings": warnings,
        "warning_counts": warning_counts,
        "objectives": [obj.model_dump() for obj in objectives],
    }


async def _run(inputs: list[str]) -> Path:
    settings = SettingsStore().current
    registry = ProviderRegistry(settings)
    cache_dir = Path(settings.docling_cache_dir)
    results: list[dict[str, object]] = []
    try:
        for raw in inputs:
            results.append(await _eval_file(_resolve_input(raw), registry, cache_dir))
    finally:
        await registry.aclose()

    out_dir = REPO_ROOT / "spikes" / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out_path = out_dir / f"eval-{stamp}.json"
    out_path.write_text(
        json.dumps({"timestamp": stamp, "results": results}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    for item in results:
        tokens = item["tokens_per_objective"]
        tok_min = min(tokens) if tokens else 0
        tok_max = max(tokens) if tokens else 0
        counts = item["warning_counts"] or "none"
        print(f"Input: {item['filename']} ({item['elapsed_s']}s)")
        print(f"Objectives: {item['objective_count']} | tokens min={tok_min} max={tok_max} list={tokens}")
        print(f"Warnings: {counts}")
    print(f"Saved: {out_path}")
    return out_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate lecture objective prep prompts on PDF/Markdown inputs.")
    parser.add_argument(
        "--input",
        nargs="+",
        default=[DEFAULT_INPUT],
        metavar="PATH",
        help=f"Input .pdf or .md/.txt file(s) to evaluate (default: {DEFAULT_INPUT}).",
    )
    args = parser.parse_args(argv)
    asyncio.run(_run(args.input))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
