from __future__ import annotations

from pathlib import Path
import re
from typing import Any

from app.prep.models import ExtractedDiagram
from app.prep.text_utils import _extract_json_object, strip_think_blocks
from app.prompts import render_prompt
from app.providers.base import VisionProvider, VisionRequest
from app.providers.errors import VisionUnavailableError
from app.vault.models import DiagramDescription

_DIAGRAM_MARKER_RE = re.compile(r"<!--\s*DIAGRAM:([^\s>]+)\s*-->")


def _as_str_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


async def ground_diagrams(
    diagrams: list[ExtractedDiagram],
    assets_dir: Path,
    vision_provider: VisionProvider | None,
    *,
    skip_vision: bool = False,
) -> tuple[list[DiagramDescription], list[str]]:
    if not diagrams:
        return [], []

    if skip_vision or vision_provider is None:
        reason = (
            "Vision skipped by request."
            if skip_vision
            else "No vision provider available."
        )
        warnings = [] if skip_vision else [f"Diagram vision skipped: {reason}"]
        return (
            [
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=reason,
                )
                for diag in diagrams
            ],
            warnings,
        )

    results: list[DiagramDescription] = []
    warnings: list[str] = []
    unavailable_reason: str | None = None

    for diag in diagrams:
        if unavailable_reason is not None:
            results.append(
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=unavailable_reason,
                )
            )
            continue

        img_path = assets_dir / diag.filename
        if not img_path.is_file():
            reason = f"Diagram image missing: {diag.filename}"
            warnings.append(reason)
            results.append(
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=reason,
                )
            )
            continue

        caption_hint = f" Caption: {diag.caption}." if diag.caption else ""
        page_hint = f" Page: {diag.page_number}." if diag.page_number is not None else ""
        prompt = render_prompt(
            "vision_diagram",
            page_hint=page_hint,
            caption_hint=caption_hint,
        )

        try:
            resp = await vision_provider.describe_image(
                VisionRequest(
                    image_png=img_path.read_bytes(),
                    prompt=prompt,
                    max_tokens=350,
                    temperature=0.1,
                )
            )
        except VisionUnavailableError as exc:
            unavailable_reason = str(exc).strip() or "Vision provider unavailable"
            warnings.append(f"Diagram vision skipped: {unavailable_reason}")
            results.append(
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=unavailable_reason,
                )
            )
            continue

        cleaned = strip_think_blocks(resp.text)
        summary = ""
        components: list[str] = []
        relationships: list[str] = []
        labels: list[str] = []
        try:
            data = _extract_json_object(cleaned)
            summary = str(data.get("summary") or "").strip()
            components = _as_str_list(data.get("components"))
            relationships = _as_str_list(data.get("relationships"))
            labels = _as_str_list(data.get("labels"))
            if not summary and not (components or relationships or labels):
                summary = cleaned
        except ValueError:
            summary = cleaned

        results.append(
            DiagramDescription(
                diagram_id=diag.diagram_id,
                filename=diag.filename,
                page_number=diag.page_number,
                caption=diag.caption,
                status="grounded",
                summary=summary,
                components=components,
                relationships=relationships,
                labels=labels,
            )
        )

    return results, warnings


def inject_diagram_descriptions(
    markdown: str,
    diagrams: list[DiagramDescription],
) -> str:
    by_id = {diag.diagram_id: diag for diag in diagrams}

    def _replace(match: re.Match[str]) -> str:
        diag_id = match.group(1)
        diag = by_id.get(diag_id)
        if diag is None:
            return match.group(0)
        page_part = f" (p. {diag.page_number})" if diag.page_number is not None else ""
        if diag.status == "grounded":
            summary = diag.summary or diag.caption or "Diagram"
            parts = [f"> [Diagram {diag.diagram_id}{page_part}]: {summary}"]
            if diag.components:
                parts.append(f"Components: {', '.join(diag.components)}")
            if diag.relationships:
                parts.append(f"Relations: {', '.join(diag.relationships)}")
            return " | ".join(parts)

        caption_part = f" {diag.caption}" if diag.caption else ""
        reason_part = f" ({diag.skip_reason})" if diag.skip_reason else ""
        return f"> [Diagram {diag.diagram_id}{page_part}]:{caption_part} [vision skipped{reason_part}]"

    return _DIAGRAM_MARKER_RE.sub(_replace, markdown)
