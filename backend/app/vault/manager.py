from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
from typing import Any

import yaml

from app.vault.models import (
    DiagramDescription,
    LectureDetail,
    LectureIndex,
    LectureSummary,
    ObjectiveChunk,
    ObjectiveSummary,
    TeachingStep,
)

_SUBDIRS = ("profile", "lectures", "sessions", "boards", "telemetry", "exams")
_PROFILE_FILE = "learning-profile.md"
_REFLECTIONS_FILE = "reflection-history.md"
_INDEX_FILE = "index.md"
_DIAGRAMS_FILE = "diagrams.md"
_NON_SLUG_RE = re.compile(r"[^a-z0-9]+")
_FRONTMATTER_RE = re.compile(r"\A---\n(.*?)\n---(?:\n(.*))?\Z", re.DOTALL)
# Stop at any known post-concepts objective section while allowing ## subheadings inside concepts_md.
_CONCEPTS_SECTION_RE = re.compile(
    r"(?:^|\n)## Core Concepts\n(.*?)(?=\n## (?:Worked Example|Code & Equations|Diagrams|Teaching Steps|Visual Teaching Sequence|Common Misconceptions|Exam Focus|Whiteboard Quiz|Grading Rubric)(?:\n|\Z)|\Z)",
    re.DOTALL,
)


class VaultError(RuntimeError):
    pass


class VaultNotConfiguredError(VaultError):
    pass


class VaultPathEscapeError(VaultError):
    pass


class VaultNotFoundError(VaultError, FileNotFoundError):
    pass


def resolve_ai_tutor_root(vault_path: str | Path) -> Path:
    raw = str(vault_path).strip()
    if not raw:
        raise VaultNotConfiguredError("Obsidian vault path is not configured.")
    candidate = Path(raw)
    if not candidate.is_dir():
        raise VaultNotConfiguredError(
            f"Obsidian vault path does not exist or is not a directory: {candidate}"
        )
    resolved = candidate.resolve()
    return resolved if resolved.name.lower() == "ai-tutor" else resolved / "AI-Tutor"


def slugify(name: str, max_len: int = 64) -> str:
    slug = _NON_SLUG_RE.sub("-", name.lower()).strip("-")
    if len(slug) > max_len:
        slug = slug[:max_len].rstrip("-")
    return slug or "untitled"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _dump_frontmatter(data: dict[str, Any], body: str) -> str:
    fm = yaml.safe_dump(data, sort_keys=False, allow_unicode=True).strip()
    cleaned_body = body.strip()
    if not cleaned_body:
        return f"---\n{fm}\n---\n"
    return f"---\n{fm}\n---\n\n{cleaned_body}\n"


def _parse_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    normalized = text.replace("\r\n", "\n")
    match = _FRONTMATTER_RE.match(normalized)
    if not match:
        raise VaultError("Invalid vault markdown file: missing YAML frontmatter.")
    parsed = yaml.safe_load(match.group(1))
    if not isinstance(parsed, dict):
        raise VaultError("Invalid vault markdown file: frontmatter must be a mapping.")
    return parsed, (match.group(2) or "").strip()


dump_frontmatter = _dump_frontmatter
parse_frontmatter = _parse_frontmatter


def _format_bullets(items: list[str], empty_text: str = "_None_") -> str:
    if not items:
        return empty_text
    return "\n".join(f"- {item}" for item in items)


def _format_index_md(index: LectureIndex) -> str:
    lines = [
        f"# {index.title}",
        "",
        f"- **Source:** `{index.source_filename}`",
        f"- **SHA-256:** `{index.source_hash}`",
        f"- **OCR:** `{index.ocr_mode}` ({index.ocr_engine_used or 'none'})",
        f"- **Diagrams:** {index.diagram_count}",
        f"- **Updated:** {index.updated_at}",
        "",
        "## Objectives",
        "",
    ]
    if index.objectives:
        for obj in index.objectives:
            lines.append(
                f"- [{obj.number:02d}. {obj.title}]({obj.filename}) ({obj.token_count} tok)"
            )
    else:
        lines.append("_None_")
    if index.warnings:
        lines.extend(["", "## Warnings", "", _format_bullets(index.warnings)])
    return _dump_frontmatter(index.model_dump(), "\n".join(lines))


def _format_teaching_steps(steps: list[TeachingStep]) -> str:
    lines: list[str] = []
    for i, step in enumerate(steps, 1):
        parts: list[str] = []
        if step.goal.strip():
            parts.append(f"**Goal:** {step.goal.strip()}")
        parts.append(f"**Draw:** {step.draw.strip()}")
        if step.say.strip():
            parts.append(f"**Say:** {step.say.strip()}")
        lines.append(f"{i}. {' '.join(parts)}")
    return "\n".join(lines)


def _format_objective_md(objective: ObjectiveChunk) -> str:
    code_section = (
        "\n\n".join(f"```\n{snippet}\n```" for snippet in objective.code_and_equations)
        if objective.code_and_equations
        else "_None_"
    )
    sections = [f"# {objective.number:02d}. {objective.title}"]
    if objective.why_it_matters.strip():
        sections.append(f"## Why It Matters\n\n{objective.why_it_matters.strip()}")
    if objective.intuition.strip():
        sections.append(f"## Intuition\n\n{objective.intuition.strip()}")
    if objective.prerequisites:
        sections.append(f"## Prerequisites\n\n{_format_bullets(objective.prerequisites)}")
    sections.append(f"## Core Concepts\n\n{objective.concepts_md.strip()}")
    if objective.worked_example.strip():
        sections.append(f"## Worked Example\n\n{objective.worked_example.strip()}")
    sections.append(f"## Code & Equations\n\n{code_section}")
    sections.append(f"## Diagrams\n\n{_format_bullets(objective.diagram_refs)}")
    if objective.teaching_steps:
        sections.append(
            f"## Teaching Steps\n\n{_format_teaching_steps(objective.teaching_steps)}"
        )
    else:
        sequence_section = (
            "\n".join(f"{i}. {step}" for i, step in enumerate(objective.visual_sequence, 1))
            if objective.visual_sequence
            else "_None_"
        )
        sections.append(f"## Visual Teaching Sequence\n\n{sequence_section}")
    if objective.misconceptions:
        sections.append(
            f"## Common Misconceptions\n\n{_format_bullets(objective.misconceptions)}"
        )
    if objective.exam_focus:
        sections.append(f"## Exam Focus\n\n{_format_bullets(objective.exam_focus)}")
    sections.append(f"## Whiteboard Quiz\n\n{objective.quiz_prompt.strip()}")
    sections.append(f"## Grading Rubric\n\n{_format_bullets(objective.quiz_rubric)}")
    body = "\n\n".join(sections)
    return _dump_frontmatter(objective.model_dump(exclude={"concepts_md"}), body)


def _parse_objective_md(text: str) -> ObjectiveChunk:
    data, body = _parse_frontmatter(text)
    match = _CONCEPTS_SECTION_RE.search(body)
    data["concepts_md"] = match.group(1).strip() if match else ""
    return ObjectiveChunk.model_validate(data)


def _format_diagrams_md(diagrams: list[DiagramDescription]) -> str:
    sections = ["# Diagrams"]
    for diag in diagrams:
        lines = [
            f"## {diag.diagram_id} — {diag.filename}",
            f"- **Status:** {diag.status}",
        ]
        if diag.page_number is not None:
            lines.append(f"- **Page:** {diag.page_number}")
        if diag.caption:
            lines.append(f"- **Caption:** {diag.caption}")
        if diag.skip_reason:
            lines.append(f"- **Skip Reason:** {diag.skip_reason}")
        if diag.summary:
            lines.extend(["", diag.summary])
        if diag.components:
            lines.extend(["", "**Components:**", _format_bullets(diag.components)])
        if diag.relationships:
            lines.extend(["", "**Relationships:**", _format_bullets(diag.relationships)])
        if diag.labels:
            lines.extend(["", "**Labels:**", _format_bullets(diag.labels)])
        sections.append("\n".join(lines))
    return _dump_frontmatter(
        {"diagrams": [diag.model_dump() for diag in diagrams]},
        "\n\n".join(sections),
    )


class VaultManager:
    def __init__(self, vault_path: str | Path) -> None:
        self.root = resolve_ai_tutor_root(vault_path)

    def _safe_path(self, *parts: str) -> Path:
        if not parts:
            raise VaultPathEscapeError("Empty vault path.")
        for part in parts:
            if (
                not part
                or not part.strip()
                or part in (".", "..")
                or "/" in part
                or "\\" in part
                or ":" in part
                or "\x00" in part
                or Path(part).is_absolute()
            ):
                raise VaultPathEscapeError(f"Invalid vault path segment: {part!r}")
        resolved = self.root.joinpath(*parts).resolve()
        # Verify final resolved path (including symlinks) remains inside AI-Tutor root.
        if not resolved.is_relative_to(self.root):
            raise VaultPathEscapeError(f"Vault path escapes AI-Tutor root: {parts!r}")
        return resolved

    def _atomic_write_text(self, path: Path, content: str) -> Path:
        resolved = path.resolve()
        if not resolved.is_relative_to(self.root):
            raise VaultPathEscapeError(f"Vault write escapes AI-Tutor root: {path}")
        resolved.parent.mkdir(parents=True, exist_ok=True)
        tmp = resolved.with_name(f".{resolved.name}.tmp")
        tmp.write_text(content, encoding="utf-8", newline="\n")
        os.replace(tmp, resolved)
        return resolved

    def ensure_structure(self) -> Path:
        self.root.mkdir(parents=True, exist_ok=True)
        for sub in _SUBDIRS:
            (self.root / sub).mkdir(parents=True, exist_ok=True)
        return self.root

    def allocate_lecture_slug(self, base_name: str) -> str:
        base = slugify(base_name)
        candidate = base
        counter = 2
        while self._safe_path("lectures", candidate).exists():
            candidate = f"{base}-{counter}"
            counter += 1
        return candidate

    def lecture_dir(self, slug: str) -> Path:
        return self._safe_path("lectures", slug)

    def lecture_assets_dir(self, slug: str) -> Path:
        return self._safe_path("lectures", slug, "assets")

    def resolve_lecture_asset(self, slug: str, filename: str) -> Path:
        return self._safe_path("lectures", slug, "assets", filename)

    def _objective_filename(self, lecture_path: Path, objective: ObjectiveChunk) -> str:
        prefix = f"obj-{objective.number:02d}-"
        if lecture_path.is_dir():
            matches = sorted(lecture_path.glob(f"{prefix}*.md"))
            if matches:
                return matches[0].name
        return f"{prefix}{slugify(objective.slug)}.md"

    def write_lecture(
        self,
        index: LectureIndex,
        objectives: list[ObjectiveChunk],
        diagrams: list[DiagramDescription] | None = None,
    ) -> Path:
        lec_dir = self.lecture_dir(index.slug)
        lec_dir.mkdir(parents=True, exist_ok=True)

        summary_by_num = {s.number: s for s in index.objectives}
        for obj in objectives:
            existing_summary = summary_by_num.get(obj.number)
            filename = (
                existing_summary.filename
                if existing_summary
                else f"obj-{obj.number:02d}-{slugify(obj.slug)}.md"
            )
            obj_path = self._safe_path("lectures", index.slug, filename)
            self._atomic_write_text(obj_path, _format_objective_md(obj))

        if diagrams is not None:
            self.write_diagram_descriptions(index.slug, diagrams)

        index_to_write = index
        if not index.objectives and objectives:
            summaries = [
                ObjectiveSummary(
                    number=obj.number,
                    slug=obj.slug,
                    filename=f"obj-{obj.number:02d}-{slugify(obj.slug)}.md",
                    title=obj.title,
                    token_count=obj.token_count,
                    source_pages=obj.source_pages,
                )
                for obj in sorted(objectives, key=lambda o: o.number)
            ]
            index_to_write = index.model_copy(update={"objectives": summaries})

        index_path = self._safe_path("lectures", index.slug, _INDEX_FILE)
        return self._atomic_write_text(index_path, _format_index_md(index_to_write))

    def list_lectures(self) -> list[LectureSummary]:
        lectures_root = self._safe_path("lectures")
        if not lectures_root.is_dir():
            return []
        summaries: list[LectureSummary] = []
        for entry in sorted(lectures_root.iterdir()):
            if not entry.is_dir():
                continue
            try:
                index = self.read_lecture_index(entry.name)
            except (VaultPathEscapeError, VaultNotFoundError):
                continue
            summaries.append(
                LectureSummary(
                    slug=index.slug,
                    title=index.title,
                    source_filename=index.source_filename,
                    objective_count=len(index.objectives),
                    diagram_count=index.diagram_count,
                    vision_status=index.vision_status,
                    updated_at=index.updated_at,
                    warnings=index.warnings,
                    exam_slug=index.exam_slug,
                    exam_title=index.exam_title,
                    exam_alignment_mode=index.exam_alignment_mode,
                    matched_exam_question_count=index.matched_exam_question_count,
                )
            )
        return summaries

    def read_lecture_index(self, slug: str) -> LectureIndex:
        index_path = self._safe_path("lectures", slug, _INDEX_FILE)
        if not index_path.is_file():
            raise VaultNotFoundError(f"Lecture not found: {slug}")
        data, _ = _parse_frontmatter(index_path.read_text(encoding="utf-8"))
        return LectureIndex.model_validate(data)

    def read_lecture_detail(self, slug: str) -> LectureDetail:
        index = self.read_lecture_index(slug)
        objectives = [self.read_objective(slug, obj.number) for obj in index.objectives]
        diagrams = self.read_diagram_descriptions(slug)
        return LectureDetail(index=index, objectives=objectives, diagrams=diagrams)

    def read_objective(self, slug: str, objective_number: int) -> ObjectiveChunk:
        lec_dir = self.lecture_dir(slug)
        if not lec_dir.is_dir():
            raise VaultNotFoundError(f"Lecture not found: {slug}")
        matches = sorted(lec_dir.glob(f"obj-{objective_number:02d}-*.md"))
        if not matches:
            raise VaultNotFoundError(
                f"Objective {objective_number} not found in lecture {slug}"
            )
        obj_path = self._safe_path("lectures", slug, matches[0].name)
        return _parse_objective_md(obj_path.read_text(encoding="utf-8"))

    def write_objective(self, slug: str, objective: ObjectiveChunk) -> Path:
        index = self.read_lecture_index(slug)
        lec_dir = self.lecture_dir(slug)
        filename = self._objective_filename(lec_dir, objective)
        obj_path = self._safe_path("lectures", slug, filename)
        self._atomic_write_text(obj_path, _format_objective_md(objective))

        summary = ObjectiveSummary(
            number=objective.number,
            slug=objective.slug,
            filename=filename,
            title=objective.title,
            token_count=objective.token_count,
            source_pages=objective.source_pages,
        )
        updated_objectives = [o for o in index.objectives if o.number != objective.number]
        updated_objectives.append(summary)
        updated_objectives.sort(key=lambda o: o.number)
        updated_index = index.model_copy(
            update={"objectives": updated_objectives, "updated_at": _utc_now_iso()}
        )
        index_path = self._safe_path("lectures", slug, _INDEX_FILE)
        self._atomic_write_text(index_path, _format_index_md(updated_index))
        return obj_path

    def read_diagram_descriptions(self, slug: str) -> list[DiagramDescription]:
        lec_dir = self.lecture_dir(slug)
        if not lec_dir.is_dir():
            raise VaultNotFoundError(f"Lecture not found: {slug}")
        diagrams_path = self._safe_path("lectures", slug, _DIAGRAMS_FILE)
        if not diagrams_path.is_file():
            return []
        data, _ = _parse_frontmatter(diagrams_path.read_text(encoding="utf-8"))
        raw = data.get("diagrams", [])
        return [DiagramDescription.model_validate(item) for item in raw]

    def write_diagram_descriptions(
        self, slug: str, diagrams: list[DiagramDescription]
    ) -> Path:
        diagrams_path = self._safe_path("lectures", slug, _DIAGRAMS_FILE)
        return self._atomic_write_text(diagrams_path, _format_diagrams_md(diagrams))

    def read_learning_profile(self) -> str:
        path = self._safe_path("profile", _PROFILE_FILE)
        return path.read_text(encoding="utf-8") if path.is_file() else ""

    def write_learning_profile(self, content: str) -> Path:
        return self._atomic_write_text(self._safe_path("profile", _PROFILE_FILE), content)

    def read_reflection_history(self) -> str:
        path = self._safe_path("profile", _REFLECTIONS_FILE)
        return path.read_text(encoding="utf-8") if path.is_file() else ""

    def append_reflection_entry(self, entry_md: str) -> Path:
        existing = self.read_reflection_history().rstrip()
        entry = entry_md.strip()
        combined = f"{existing}\n\n{entry}\n" if existing else f"{entry}\n"
        return self._atomic_write_text(
            self._safe_path("profile", _REFLECTIONS_FILE), combined
        )

    def write_session_handoff(self, filename: str, content: str) -> Path:
        return self._atomic_write_text(self._safe_path("sessions", filename), content)

    def read_session_handoff(self, filename: str) -> str:
        path = self._safe_path("sessions", filename)
        if not path.is_file():
            raise VaultNotFoundError(f"Session handoff not found: {filename}")
        return path.read_text(encoding="utf-8")

    def list_session_handoffs(self) -> list[str]:
        sessions_root = self._safe_path("sessions")
        if not sessions_root.is_dir():
            return []
        return sorted(
            (p.name for p in sessions_root.glob("*.md") if p.is_file()),
            reverse=True,
        )

    def _board_filename(self, filename: str) -> str:
        # Validate raw caller input before appending extension so traversal/empty names fail cleanly.
        self._safe_path("boards", filename)
        return filename if filename.endswith(".excalidraw") else f"{filename}.excalidraw"

    def write_board(self, filename: str, scene: dict[str, Any]) -> Path:
        board_path = self._safe_path("boards", self._board_filename(filename))
        payload = json.dumps(scene, indent=2, ensure_ascii=False) + "\n"
        return self._atomic_write_text(board_path, payload)

    def read_board(self, filename: str) -> dict[str, Any]:
        board_path = self._safe_path("boards", self._board_filename(filename))
        if not board_path.is_file():
            raise VaultNotFoundError(f"Board not found: {filename}")
        return json.loads(board_path.read_text(encoding="utf-8"))

    def append_telemetry_event(self, session_id: str, event: dict[str, Any]) -> Path:
        # Validate raw session_id before appending .jsonl.
        self._safe_path("telemetry", session_id)
        path = self._safe_path("telemetry", f"{session_id}.jsonl")
        path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(event, ensure_ascii=False) + "\n"
        with path.open("a", encoding="utf-8", newline="\n") as fh:
            fh.write(line)
        return path

    def read_telemetry_events(self, session_id: str) -> list[dict[str, Any]]:
        self._safe_path("telemetry", session_id)
        path = self._safe_path("telemetry", f"{session_id}.jsonl")
        if not path.is_file():
            return []
        return [
            json.loads(line)
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
