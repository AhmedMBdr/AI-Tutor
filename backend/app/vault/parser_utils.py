from __future__ import annotations

import json
import logging
from pathlib import Path
import re
from typing import Any

import yaml

from app.vault.models import ObjectiveChunk

logger = logging.getLogger(__name__)

_LEADING_BLANK_RE = re.compile(r"\A(?:[ \t]*\n)+")
_FRONTMATTER_RE = re.compile(r"\A---[ \t]*\n(.*?)\n---[ \t]*(?:\n(.*))?\Z", re.DOTALL)
# Stop at known post-concepts headings while keeping nested ## subheadings inside concepts_md.
_CONCEPTS_SECTION_RE = re.compile(
    r"(?:^|\n)##[ \t]+Core Concepts[ \t]*\n(.*?)(?=\n##[ \t]+(?:Worked Example|Code & Equations|Diagrams|Teaching Steps|Visual Teaching Sequence|Common Misconceptions|Exam Focus|Whiteboard Quiz|Grading Rubric)[ \t]*(?:\n|\Z)|\Z)",
    re.DOTALL | re.IGNORECASE,
)
_H2_HEADING_RE = re.compile(r"^##[ \t]+(.+?)[ \t]*$")
_FENCE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})")


class VaultError(RuntimeError):
    pass


def dump_frontmatter(data: dict[str, Any], body: str) -> str:
    """Serialize mapping as YAML frontmatter followed by optional Markdown body."""
    fm = yaml.safe_dump(data, sort_keys=False, allow_unicode=True).strip()
    cleaned_body = body.strip()
    return f"---\n{fm}\n---\n" if not cleaned_body else f"---\n{fm}\n---\n\n{cleaned_body}\n"


def parse_frontmatter_tolerant(text: str) -> tuple[dict[str, Any], str]:
    """Parse YAML frontmatter tolerating UTF-8 BOM, leading blank lines, and trailing spaces."""
    normalized = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    normalized = _LEADING_BLANK_RE.sub("", normalized)
    match = _FRONTMATTER_RE.match(normalized)
    if not match:
        raise VaultError("Invalid vault markdown file: missing YAML frontmatter.")
    try:
        parsed = yaml.safe_load(match.group(1))
    except yaml.YAMLError as exc:
        raise VaultError(f"Invalid vault markdown file: malformed YAML frontmatter: {exc}") from exc
    if not isinstance(parsed, dict):
        raise VaultError("Invalid vault markdown file: frontmatter must be a mapping.")
    return parsed, (match.group(2) or "").strip()


def extract_markdown_sections(body: str) -> dict[str, str]:
    """Map lowercased ## headings to their trimmed body, ignoring headings inside code fences."""
    normalized = body.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    sections: dict[str, str] = {}
    current_key: str | None = None
    buffer: list[str] = []
    fence_char: str | None = None
    fence_len = 0

    for line in normalized.split("\n"):
        fence_match = _FENCE_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            if fence_char is None:
                fence_char = marker[0]
                fence_len = len(marker)
            elif marker[0] == fence_char and len(marker) >= fence_len:
                fence_char = None
                fence_len = 0
        elif fence_char is None:
            heading_match = _H2_HEADING_RE.match(line)
            if heading_match:
                if current_key is not None:
                    sections[current_key] = "\n".join(buffer).strip()
                current_key = heading_match.group(1).strip().lower()
                buffer = []
                continue
        if current_key is not None:
            buffer.append(line)

    if current_key is not None:
        sections[current_key] = "\n".join(buffer).strip()
    return sections


def parse_objective_md(text: str) -> ObjectiveChunk:
    """Parse an objective Markdown file and sync edited body sections when non-empty."""
    data, body = parse_frontmatter_tolerant(text)
    normalized_body = body.replace("\r\n", "\n").replace("\r", "\n")
    sections = extract_markdown_sections(normalized_body)
    match = _CONCEPTS_SECTION_RE.search(normalized_body)
    core_md = match.group(1).strip() if match else sections.get("core concepts", "")
    if core_md or "concepts_md" not in data:
        data["concepts_md"] = core_md
    for heading, field in (("why it matters", "why_it_matters"), ("worked example", "worked_example")):
        edited = sections.get(heading, "").strip()
        if edited:
            data[field] = edited
    return ObjectiveChunk.model_validate(data)


def load_json_safe(path: Path) -> Any | None:
    """Load JSON from disk, returning None with a warning if unreadable or malformed."""
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError, OSError) as exc:
        logger.warning("Skipping corrupt JSON file %s: %s", path, exc)
        return None


def load_jsonl_safe(path: Path) -> list[dict[str, Any]]:
    """Load JSON objects line by line, skipping malformed or non-object lines with warnings."""
    if not path.is_file():
        return []
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (UnicodeDecodeError, ValueError, OSError) as exc:
        logger.warning("Failed reading JSONL file %s: %s", path, exc)
        return []

    records: list[dict[str, Any]] = []
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as exc:
            logger.warning("Skipping malformed JSONL line %d in %s: %s", lineno, path, exc)
            continue
        if not isinstance(item, dict):
            logger.warning("Skipping non-object JSONL line %d in %s", lineno, path)
            continue
        records.append(item)
    return records
