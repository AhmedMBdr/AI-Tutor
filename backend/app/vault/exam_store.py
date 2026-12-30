from __future__ import annotations

import logging
from pathlib import Path
import shutil

from pydantic import ValidationError

from app.vault.exam_models import (
    ExamDocument,
    ExamIndex,
    LectureExamAlignment,
)
from app.vault.manager import (
    VaultError,
    VaultManager,
    VaultNotFoundError,
    VaultPathEscapeError,
    dump_frontmatter,
    slugify,
)
from app.vault.parser_utils import load_json_safe, parse_frontmatter_tolerant

logger = logging.getLogger(__name__)

_EXAM_FILE = "exam.json"
_INDEX_FILE = "index.md"
_GROUNDED_FILE = "grounded.md"
_ALIGNMENT_FILE = "exam-alignment.json"


def _format_exam_index_md(doc: ExamDocument) -> str:
    idx = doc.index
    lines = [
        f"# {idx.title}",
        "",
        f"- **Source:** `{idx.source_filename}`",
        f"- **SHA-256:** `{idx.source_hash}`",
        f"- **Questions:** {idx.question_count}",
        f"- **Format:** `{idx.dominant_format}`",
        f"- **Answer Key:** {'yes' if idx.has_answer_key else 'no'}",
        f"- **Updated:** {idx.updated_at}",
    ]
    if doc.style_profile.style_summary.strip():
        lines.extend(["", "## Style Summary", "", doc.style_profile.style_summary.strip()])
    if idx.warnings:
        lines.extend(["", "## Warnings", "", *(f"- {w}" for w in idx.warnings)])
    return dump_frontmatter(idx.model_dump(), "\n".join(lines))


class ExamVaultStore:
    """Manages reusable exams and lecture grounded/alignment sidecars inside AI-Tutor/."""

    def __init__(self, vault_manager: VaultManager) -> None:
        self._vault = vault_manager

    def allocate_exam_slug(self, title: str) -> str:
        base = slugify(title)
        candidate = base
        counter = 2
        while self._vault._safe_path("exams", candidate).exists():
            candidate = f"{base}-{counter}"
            counter += 1
        return candidate

    def exam_dir(self, slug: str) -> Path:
        return self._vault._safe_path("exams", slug)

    def exam_assets_dir(self, slug: str) -> Path:
        return self._vault._safe_path("exams", slug, "assets")

    def resolve_exam_asset(self, slug: str, filename: str) -> Path:
        return self._vault._safe_path("exams", slug, "assets", filename)

    def write_exam(self, doc: ExamDocument) -> Path:
        slug = doc.index.slug
        dir_path = self.exam_dir(slug)
        dir_path.mkdir(parents=True, exist_ok=True)
        index_path = self._vault._safe_path("exams", slug, _INDEX_FILE)
        self._vault._atomic_write_text(index_path, _format_exam_index_md(doc))
        exam_path = self._vault._safe_path("exams", slug, _EXAM_FILE)
        return self._vault._atomic_write_text(exam_path, doc.model_dump_json(indent=2) + "\n")

    def read_exam(self, slug: str) -> ExamDocument:
        exam_path = self._vault._safe_path("exams", slug, _EXAM_FILE)
        if not exam_path.is_file():
            raise VaultNotFoundError(f"Exam not found: {slug}")
        return ExamDocument.model_validate_json(exam_path.read_text(encoding="utf-8"))

    def list_exams(self) -> list[ExamIndex]:
        exams_root = self._vault._safe_path("exams")
        if not exams_root.is_dir():
            return []
        indices: list[ExamIndex] = []
        for entry in sorted(exams_root.iterdir()):
            if not entry.is_dir():
                continue
            try:
                index_path = self._vault._safe_path("exams", entry.name, _INDEX_FILE)
                if index_path.is_file():
                    data, _ = parse_frontmatter_tolerant(index_path.read_text(encoding="utf-8"))
                    indices.append(ExamIndex.model_validate(data))
                else:
                    indices.append(self.read_exam(entry.name).index)
            except (VaultPathEscapeError, VaultNotFoundError):
                continue
            except (VaultError, ValidationError, ValueError, OSError) as exc:
                logger.warning("Skipping corrupt exam %s: %s", entry.name, exc)
                continue
        return indices

    def delete_exam(self, slug: str) -> None:
        dir_path = self.exam_dir(slug)
        if not dir_path.is_dir():
            raise VaultNotFoundError(f"Exam not found: {slug}")
        shutil.rmtree(dir_path)

    def write_grounded_markdown(self, lecture_slug: str, markdown: str) -> Path:
        path = self._vault._safe_path("lectures", lecture_slug, _GROUNDED_FILE)
        return self._vault._atomic_write_text(path, markdown)

    def read_grounded_markdown(self, lecture_slug: str) -> str | None:
        path = self._vault._safe_path("lectures", lecture_slug, _GROUNDED_FILE)
        return path.read_text(encoding="utf-8") if path.is_file() else None

    def write_lecture_exam_alignment(
        self, lecture_slug: str, alignment: LectureExamAlignment
    ) -> Path:
        path = self._vault._safe_path("lectures", lecture_slug, _ALIGNMENT_FILE)
        return self._vault._atomic_write_text(path, alignment.model_dump_json(indent=2) + "\n")

    def read_lecture_exam_alignment(self, lecture_slug: str) -> LectureExamAlignment | None:
        path = self._vault._safe_path("lectures", lecture_slug, _ALIGNMENT_FILE)
        data = load_json_safe(path)
        if data is None:
            return None
        try:
            return LectureExamAlignment.model_validate(data)
        except ValidationError as exc:
            logger.warning("Ignoring corrupt exam alignment %s: %s", path, exc)
            return None

    def delete_lecture_exam_alignment(self, lecture_slug: str) -> bool:
        path = self._vault._safe_path("lectures", lecture_slug, _ALIGNMENT_FILE)
        if not path.is_file():
            return False
        path.unlink()
        return True
