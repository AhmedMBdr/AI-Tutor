from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import re

_PROMPTS_DIR = Path(__file__).resolve().parent
_PLACEHOLDER_RE = re.compile(r"\{\{(\w+)\}\}")


@lru_cache(maxsize=16)
def load_prompt(name: str) -> str:
    """Load a packaged Markdown prompt template by name."""
    path = _PROMPTS_DIR / f"{name}.md"
    return path.read_text(encoding="utf-8").rstrip()


def render_prompt(name: str, **values: str | int) -> str:
    """Render ``{{key}}`` placeholders strictly, preserving literal braces."""
    template = load_prompt(name)
    placeholders = set(_PLACEHOLDER_RE.findall(template))
    missing = sorted(placeholders - values.keys())
    if missing:
        raise KeyError(f"Missing prompt variable: {missing[0]}")
    unused = sorted(values.keys() - placeholders)
    if unused:
        raise KeyError(f"Unused prompt variable: {unused[0]}")
    return _PLACEHOLDER_RE.sub(lambda m: str(values[m.group(1)]), template)


__all__ = ["load_prompt", "render_prompt"]
