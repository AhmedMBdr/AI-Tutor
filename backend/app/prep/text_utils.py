from __future__ import annotations

import json
import re
from typing import Any

from app.models.dsl_validation import _strip_trailing_commas, extract_json_object as _extract_balanced_json
from app.prep.token_budget import estimate_tokens

_THINK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
_CODE_FENCE_RE = re.compile(r"\A```(?:json)?\s*\n?(.*?)\n?```\Z", re.IGNORECASE | re.DOTALL)
_HEADING_SPLIT_RE = re.compile(r"(?m)(?=^#{1,6}\s+)")
_INVALID_ESCAPE_RE = re.compile(r'\\(?!["\\/bfnrtu])')


def strip_think_blocks(text: str) -> str:
    cleaned = _THINK_RE.sub("", text).strip()
    fence = _CODE_FENCE_RE.match(cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    return cleaned


def _repair_missing_commas(text: str) -> str:
    """Insert missing commas between newline-separated JSON members/elements outside strings."""
    out: list[str] = []
    in_string = False
    escaped = False
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        out.append(ch)
        just_closed_string = False
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
                just_closed_string = True
            if not just_closed_string:
                i += 1
                continue
        elif ch == '"':
            in_string = True
            i += 1
            continue
        if just_closed_string or ch in "}]0123456789eElL":
            if ch in "eElL":
                tail = "".join(out[-5:])
                if not (tail.endswith("true") or tail.endswith("false") or tail.endswith("null")):
                    i += 1
                    continue
            j = i + 1
            saw_newline = False
            while j < n and text[j] in " \t\r\n":
                if text[j] in "\r\n":
                    saw_newline = True
                j += 1
            if saw_newline and j < n and text[j] in '"{[':
                out.append(",")
        i += 1
    return "".join(out)


def _repair_unescaped_quotes(text: str) -> str:
    """Escape interior double quotes inside JSON string values when not followed by a JSON delimiter."""
    out: list[str] = []
    in_string = False
    escaped = False
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if in_string:
            if escaped:
                out.append(ch)
                escaped = False
                i += 1
                continue
            if ch == "\\":
                out.append(ch)
                escaped = True
                i += 1
                continue
            if ch == '"':
                j = i + 1
                while j < n and text[j] in " \t\r\n":
                    j += 1
                if j >= n or text[j] in ",}]:":
                    in_string = False
                    out.append(ch)
                else:
                    out.append('\\"')
                i += 1
                continue
            out.append(ch)
            i += 1
            continue
        if ch == '"':
            in_string = True
        out.append(ch)
        i += 1
    return "".join(out)


def _extract_json_object(text: str) -> dict[str, Any]:
    cleaned = strip_think_blocks(text)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except ValueError:
        pass

    candidate: str | None = None
    try:
        candidate = _extract_balanced_json(cleaned)
    except ValueError:
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start != -1 and end > start:
            candidate = cleaned[start : end + 1]

    if candidate is None:
        raise ValueError("Response did not contain a valid JSON object")

    base_repaired = _INVALID_ESCAPE_RE.sub(r"\\\\", _strip_trailing_commas(candidate))
    missing_comma_repaired = _repair_missing_commas(base_repaired)
    quote_repaired = _repair_unescaped_quotes(base_repaired)
    full_repaired = _repair_missing_commas(quote_repaired)

    for attempt_text in (
        candidate,
        base_repaired,
        missing_comma_repaired,
        quote_repaired,
        full_repaired,
    ):
        try:
            parsed = json.loads(attempt_text, strict=False)
            if isinstance(parsed, dict):
                return parsed
        except ValueError as exc:
            last_exc = exc

    raise last_exc


def _split_oversized_block(text: str, max_tokens: int) -> list[str]:
    if estimate_tokens(text) <= max_tokens:
        return [text]

    words = text.split()
    chunks: list[str] = []
    current: list[str] = []
    for word in words:
        trial = " ".join([*current, word])
        if current and estimate_tokens(trial) > max_tokens:
            chunks.append(" ".join(current))
            current = [word]
        else:
            current.append(word)
    if current:
        chunks.append(" ".join(current))
    return chunks


def _chunk_markdown(markdown: str, max_chunk_tokens: int) -> list[str]:
    stripped = markdown.strip()
    if not stripped:
        return [""]
    if estimate_tokens(stripped) <= max_chunk_tokens:
        return [stripped]

    # Split along headings first, then paragraph breaks, then words if needed.
    units: list[str] = []
    for section in _HEADING_SPLIT_RE.split(stripped):
        section = section.strip()
        if not section:
            continue
        if estimate_tokens(section) <= max_chunk_tokens:
            units.append(section)
            continue
        for para in re.split(r"\n{2,}", section):
            para = para.strip()
            if not para:
                continue
            units.extend(_split_oversized_block(para, max_chunk_tokens))

    chunks: list[str] = []
    current = ""
    for unit in units:
        if not current:
            current = unit
            continue
        candidate = f"{current}\n\n{unit}"
        if estimate_tokens(candidate) <= max_chunk_tokens:
            current = candidate
        else:
            chunks.append(current)
            current = unit
    if current:
        chunks.append(current)
    return chunks or [stripped]
