from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from itertools import takewhile
import json
from pathlib import Path
import re
from typing import Literal

from app.prep.models import ExtractedDiagram
from app.vault.exam_models import ExamDocument, ExamIndex, ExamQuestion, ExamStyleProfile, QuizFormat
from app.vault.models import DiagramDescription

_INLINE_ASSET_RE = re.compile(r"!\[([^\]]*)\]\((?:[^)]*?/)?assets/([^)\s]+)\)")
_DIAGRAM_COMMENT_RE = re.compile(r"<!--\s*DIAGRAM:([^\s>]+)\s*-->")
_PAGE_MARKER_RE = re.compile(r"(?i)^\s*(?:\[page\s+(\d+)\]|#{1,4}\s+page\s+(\d+)\b)")
_Q_LINE_RE = re.compile(r"^\s*(?:\*{1,2})?(?:Q\.?\s*)?(\d{1,3})\s*[.)](?:\*{1,2})?\s+(.+)$")
_OPT_LINE_RE = re.compile(r"^\s*(?:[-*]\s+)?(?:\*{1,2})?\(?([A-E])\s*[.)](?:\*{1,2})?\s+")
_VISUAL_CUE_RE = re.compile(
    r"(?i)\b(?:(?:refer|see|shown|depicted|illustrated|given|based)\s+(?:to\s+|on\s+)?(?:the\s+)?"
    r"(?:diagram|figure|fig\.?|graph|chart|image|table|circuit|tree|network|plot|schematic|below|above)"
    r"|(?:diagram|figure|fig\.?|graph|chart|image|circuit|tree|schematic|flowchart)\s+(?:below|above|shown|here|\d+)"
    r"|(?:in|from|of)\s+the\s+(?:diagram|figure|fig\.?|graph|chart|image|circuit|tree|table|schematic)"
    r"|(?:following|above|below)\s+(?:diagram|figure|fig\.?|graph|chart|image|circuit|tree|schematic))"
)
_CHAPTER_LIST_RE = re.compile(
    r"(?i)\b(?:chapters?|ch\.?)\s*(\d{1,2}(?:\s*(?:[-–—]|to)\s*\d{1,2})?"
    r"(?:\s*(?:,\s*(?:and|or|&)?|and|or|&)\s*(?:(?:chapters?|ch\.?)\s*)?\d{1,2}(?:\s*(?:[-–—]|to)\s*\d{1,2})?)*)"
)
_RANGE_RE = re.compile(r"(\d{1,2})\s*(?:[-–—]|to)\s*(\d{1,2})")
_EXCLUSION_CUE_RE = re.compile(
    r"(?i)\b(?:not\s+(?:assessed|covered|included|tested|examined|assigned|part\s+of|on\s+this\s+exam)"
    r"|no\s+(?:slide\s+decks?|slides?|questions?|material|coverage)\s+(?:for|from|on)"
    r"|exclud(?:ed|es|ing)|omitt(?:ed|ing)|skipp(?:ed|ing)"
    r"|without\s+(?:chapters?|ch\.?)|except\s+(?:for\s+)?(?:chapters?|ch\.?)"
    r"|does\s+not\s+(?:cover|include|assess|test)|only\s+as\s+(?:general\s+)?background|background\s+only)"
)
_SENTENCE_SPLIT_RE = re.compile(r"(?i)(?<!\bch)(?<!\bfig)\.\s+|;\s*|\n{2,}|\n(?=\s*#)")
_CONTRAST_SPLIT_RE = re.compile(r"(?i)(?=\b(?:while|whereas|but|however|except|excluding)\b)")
_TITLE_CHAPTER_RE = re.compile(r"(?i)(?:^|[\s_\-/(\[])(?:chapter|ch\.?)\s*[-_]?0*([1-9]\d?)(?=$|[\s_\-./)\]:,])")
_HEADING_CHAPTER_RE = re.compile(r"(?i)^\s*(?:#{1,4}\s+)?(?:\*{1,2})?(?:chapter|ch\.?)\s*[-_:]?\s*0*([1-9]\d?)(?=$|[\s:.\-–—*)])")
_CROSS_REF_RE = re.compile(r"(?i)\b(?:prerequisite|see\s+ch|from\s+ch|in\s+ch|review\s+of\s+ch)")
_ANSWER_LEAK_PATTERNS = (
    re.compile(r"\(\s*(?i:(?:correct\s+)?(?:answer|key)\s*[:=\-]?\s*(?:option\s+|choice\s+)?)[A-E]\s*\)"),
    re.compile(r"\b(?i:(?:the\s+)?(?:correct\s+)?answer\s*(?:(?:[:=\-]\s*(?:option\s+|choice\s+)?)|(?:is\s+(?:option\s+|choice\s+))))[A-E]\b\.?"),
    re.compile(r"\b(?i:(?:the\s+)?(?:correct\s+)?answer\s+is\s+)[A-E](?=$|[.,;:)!?])\.?"),
    re.compile(r"\b(?i:(?:option|choice)\s+)[A-E](?i:\s+is\s+(?:the\s+)?(?:correct|right|answer)\b)[^.;]*[.;]?"),
    re.compile(r"\b(?i:answer\s*key\s*[:=\-]?\s*)[A-E]\b\.?"),
)


def sanitize_focus_text(text: str) -> str:
    cleaned = text.strip()
    for pat in _ANSWER_LEAK_PATTERNS:
        cleaned = pat.sub("", cleaned)
    return re.sub(r"\s{2,}", " ", cleaned).strip(" ;,-")


def _join_unique(values: Iterable[str]) -> str:
    return " | ".join(dict.fromkeys(v for v in values if v))


def _parse_slug_string(raw: str) -> list[str]:
    text = raw.strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            if isinstance(loaded := json.loads(text), list):
                return [str(x).strip() for x in loaded if str(x).strip()]
        except json.JSONDecodeError:
            pass
    return [part.strip() for part in text.split(",") if part.strip()]


def resolve_exam_slugs(exam_slug: str | None = None, exam_slugs: Sequence[str] | str | None = None) -> list[str]:
    items = [exam_slugs] if isinstance(exam_slugs, str) else list(exam_slugs or ())
    if exam_slug:
        items.append(exam_slug)
    return list(dict.fromkeys(s for item in items if isinstance(item, str) for s in _parse_slug_string(item)))


def _clean_stem(stem: str) -> str:
    if not (_INLINE_ASSET_RE.search(stem) or _DIAGRAM_COMMENT_RE.search(stem)):
        return stem
    out: list[str] = []
    for line in stem.splitlines():
        if _INLINE_ASSET_RE.search(line) or _DIAGRAM_COMMENT_RE.search(line):
            indent = line[: len(line) - len(line.lstrip(" \t"))]
            body = _DIAGRAM_COMMENT_RE.sub(" ", _INLINE_ASSET_RE.sub(" ", line[len(indent) :]))
            if body := re.sub(r"[ \t]+([.,;?])", r"\1", re.sub(r"[ \t]{2,}", " ", body)).strip():
                out.append(f"{indent}{body}")
        else:
            out.append(line)
    return "\n".join(out)


def attach_exam_figures(
    markdown: str, questions: list[ExamQuestion], diagrams: list[ExtractedDiagram]
) -> tuple[list[ExamQuestion], list[DiagramDescription]]:
    alt_by_file = {Path(fn).name: alt.strip() for alt, fn in _INLINE_ASSET_RE.findall(markdown)}
    descriptions = [
        DiagramDescription(diagram_id=d.diagram_id, filename=d.filename, page_number=d.page_number, caption=d.caption or alt_by_file.get(d.filename, ""), status="vision_skipped", skip_reason="Exam figure extracted for quiz display.")
        for d in diagrams
    ]
    known_files, id_to_file = {d.filename for d in diagrams}, {d.diagram_id: d.filename for d in diagrams}
    refs_by_q: list[list[str]] = [list(q.figure_refs) for q in questions]
    assigned: set[str] = {fn for refs in refs_by_q for fn in refs}

    def _find_files(text: str) -> list[str]:
        raw = [fn for _, fn in _INLINE_ASSET_RE.findall(text)] + [id_to_file.get(did, "") for did in _DIAGRAM_COMMENT_RE.findall(text)]
        return [c for r in raw if (c := Path(r).name) and (not known_files or c in known_files)]

    def _link(q_idx: int, fn: str) -> None:
        if fn not in refs_by_q[q_idx]:
            refs_by_q[q_idx].append(fn)
        assigned.add(fn)

    cleaned_stems: list[str] = []
    for idx, q in enumerate(questions):
        for fn in _find_files(q.stem):
            _link(idx, fn)
        cleaned_stems.append(_clean_stem(q.stem))

    visual_cues = [bool(_VISUAL_CUE_RE.search(stem)) for stem in cleaned_stems]
    q_page: dict[int, int | None] = {}
    mentions: dict[str, tuple[int | None, int | None, bool]] = {}
    cur_page = active_q = None
    cursor, in_opts, saw_blank = 0, False, False
    for raw_line in markdown.splitlines():
        if not raw_line.strip():
            saw_blank = True
            continue
        if pm := _PAGE_MARKER_RE.match(raw_line):
            cur_page, saw_blank = int(pm.group(1) or pm.group(2)), True
            continue
        if qm := _Q_LINE_RE.match(raw_line):
            num = int(qm.group(1))
            match_idx = next((i for i in range(cursor, len(questions)) if questions[i].number == num), cursor if num == 1 and cursor < len(questions) else None)
            if match_idx is not None:
                active_q, cursor, in_opts, saw_blank = match_idx, match_idx + 1, False, False
                q_page.setdefault(active_q, cur_page)
        elif active_q is not None and _OPT_LINE_RE.match(raw_line):
            in_opts = True
        is_direct = active_q is not None and not in_opts and not saw_blank
        for fn in _find_files(raw_line):
            if fn not in mentions:
                mentions[fn] = (active_q, cur_page, is_direct)
                if fn not in assigned and is_direct and (visual_cues[active_q] or not _DIAGRAM_COMMENT_RE.search(raw_line)):
                    _link(active_q, fn)

    has_page_info = any(pg is not None for pg in q_page.values())
    for d in diagrams:
        if d.filename in assigned:
            continue
        m_q, m_page, is_direct = mentions.get(d.filename, (None, None, False))
        pg = d.page_number if d.page_number is not None else m_page
        chosen: int | None = None
        if pg is not None and has_page_info:
            cued = [i for i, qp in q_page.items() if qp == pg and visual_cues[i]]
            chosen = next((i for i in cued if not refs_by_q[i]), cued[0] if cued else (m_q if is_direct else None))
        elif not has_page_info:
            chosen = next((i for i, cue in enumerate(visual_cues) if cue and not refs_by_q[i]), None)
        if chosen is not None:
            _link(chosen, d.filename)
    return [q.model_copy(update={"stem": cleaned_stems[i], "figure_refs": refs_by_q[i]}) for i, q in enumerate(questions)], descriptions


def _extract_chapters_from_text(text: str) -> list[int]:
    chapters: set[int] = set()
    for match in _CHAPTER_LIST_RE.finditer(text):
        seg = match.group(1)
        for lo_s, hi_s in _RANGE_RE.findall(seg):
            lo, hi = int(lo_s), int(hi_s)
            if 1 <= lo <= hi <= 99 and hi - lo <= 20:
                chapters.update(range(lo, hi + 1))
        chapters.update(v for tok in re.findall(r"\d{1,2}", _RANGE_RE.sub(" ", seg)) if 1 <= (v := int(tok)) <= 99)
    return sorted(chapters)


def extract_exam_scope_metadata(markdown: str, questions: Sequence[ExamQuestion]) -> tuple[list[int], list[int]]:
    covered = {c for q in questions for c in _extract_chapters_from_text(q.section_hint)}
    prose = "\n".join(takewhile(lambda raw: not (_Q_LINE_RE.match(raw) or _OPT_LINE_RE.match(raw)), markdown.splitlines()))
    excluded = {c for s in _SENTENCE_SPLIT_RE.split(prose) for cl in _CONTRAST_SPLIT_RE.split(s) if _EXCLUSION_CUE_RE.search(cl) for c in _extract_chapters_from_text(cl)}
    if not covered:
        covered = {c for ln in markdown.splitlines() if ln.lstrip().startswith("#") for c in _extract_chapters_from_text(ln)} - excluded
    return sorted(covered), sorted(excluded - covered)


def detect_lecture_chapter(lecture_title: str, lecture_text: str = "") -> int | None:
    if m := _TITLE_CHAPTER_RE.search(lecture_title or ""):
        return int(m.group(1))
    for line in (lecture_text or "")[:1500].splitlines()[:25]:
        if (s := line.strip()) and not _CROSS_REF_RE.search(s) and (hm := _HEADING_CHAPTER_RE.match(s)):
            return int(hm.group(1))
    return None


def filter_exam_questions_by_scope(exam: ExamDocument, lecture_chapter: int | None) -> tuple[list[ExamQuestion], str | None]:
    if lecture_chapter is None or not exam.questions:
        return list(exam.questions), None
    q_chaps = [_extract_chapters_from_text(q.section_hint) for q in exam.questions]
    inferred_covered = set(exam.style_profile.covered_chapters) | {c for chs in q_chaps for c in chs}
    if lecture_chapter in set(exam.style_profile.excluded_chapters) and lecture_chapter not in inferred_covered:
        return [], f"Exam '{exam.index.title}' excludes Chapter {lecture_chapter}; skipped its questions."
    if inferred_covered and lecture_chapter not in inferred_covered:
        ch_list = ", ".join(str(c) for c in sorted(inferred_covered))
        return [], f"Exam '{exam.index.title}' covers Chapters {ch_list} (not Chapter {lecture_chapter}); skipped its questions."
    return ([q for q, chs in zip(exam.questions, q_chaps) if not chs or lecture_chapter in chs] if inferred_covered else list(exam.questions)), None


def merge_exams_for_alignment(
    exams: Sequence[ExamDocument], *, lecture_chapter: int | None = None
) -> tuple[ExamDocument, list[str]]:
    if not exams:
        raise ValueError("At least one exam is required for alignment.")
    multi, merged_questions, warnings, active_exams = len(exams) > 1, [], [], []
    for exam in exams:
        kept, warn = filter_exam_questions_by_scope(exam, lecture_chapter)
        if warn:
            warnings.append(warn)
        if kept:
            active_exams.append(exam)
        for q in kept:
            src_slug = q.source_exam_slug or exam.index.slug
            qid = f"{src_slug}::{q.question_id}" if (multi and not q.question_id.startswith(f"{src_slug}::")) else q.question_id
            merged_questions.append(q.model_copy(update={"question_id": qid, "number": len(merged_questions) + 1 if multi else q.number, "source_exam_slug": src_slug}))

    if not multi:
        return exams[0].model_copy(update={"index": exams[0].index.model_copy(update={"question_count": len(merged_questions)}), "questions": merged_questions}), warnings

    src = active_exams or list(exams)
    fmt_set = {e.style_profile.dominant_format for e in src}
    dominant: Literal["mcq", "short_answer", "whiteboard_draw", "mixed"] = "mixed"
    if len(fmt_set) == 1 and "mixed" not in fmt_set:
        top_fmt, top_cnt = Counter(q.question_type for q in merged_questions).most_common(1)[0] if merged_questions else (next(iter(fmt_set)), 1)
        dominant = top_fmt if (not merged_questions or top_cnt / len(merged_questions) >= 0.75) else "mixed"

    mcq_lens = [len(q.options) for q in merged_questions if q.question_type == "mcq" and len(q.options) >= 2]
    opt_count = Counter(mcq_lens).most_common(1)[0][0] if mcq_lens else max((e.style_profile.option_count for e in src), default=0)
    diffs, covered = {e.style_profile.difficulty for e in src}, sorted({c for e in src for c in e.style_profile.covered_chapters})
    excluded = sorted(set.intersection(*(set(e.style_profile.excluded_chapters) for e in exams)) - set(covered))
    merged_style = ExamStyleProfile(
        dominant_format=dominant, option_count=opt_count, difficulty=next(iter(diffs)) if len(diffs) == 1 else "mixed",
        phrasing_style=_join_unique(e.style_profile.phrasing_style for e in src),
        distractor_style=_join_unique(e.style_profile.distractor_style for e in src),
        has_answer_key=any(q.correct_answer.strip() for q in merged_questions) or any(e.style_profile.has_answer_key for e in src),
        section_summary=list(dict.fromkeys(s for e in src for s in e.style_profile.section_summary))[:20],
        style_summary=_join_unique(e.style_profile.style_summary for e in src), covered_chapters=covered, excluded_chapters=excluded,
    )
    merged_diagrams = [
        d.model_copy(update={"diagram_id": f"{e.index.slug}::{d.diagram_id}"})
        for e in exams for d in e.diagrams
    ]
    merged_index = ExamIndex(
        slug=exams[0].index.slug, title=" + ".join(e.index.title for e in exams),
        source_filename=", ".join(e.index.source_filename for e in exams), source_hash=exams[0].index.source_hash,
        question_count=len(merged_questions), diagram_count=len(merged_diagrams),
        has_answer_key=merged_style.has_answer_key, dominant_format=merged_style.dominant_format,
        created_at=exams[0].index.created_at, updated_at=max(e.index.updated_at for e in exams),
        warnings=list(dict.fromkeys([*(w for e in exams for w in e.index.warnings), *warnings])),
    )
    return ExamDocument(index=merged_index, style_profile=merged_style, questions=merged_questions, diagrams=merged_diagrams), warnings


def resolve_question_figures(
    q: ExamQuestion, default_slug: str, diagrams: Sequence[DiagramDescription]
) -> tuple[list[str], list[str]]:
    if not q.figure_refs:
        return [], []
    q_slug = q.source_exam_slug or default_slug
    scoped_caps = {d.filename: d.caption for d in diagrams if d.diagram_id.startswith(f"{q_slug}::")}
    fallback_caps = {d.filename: d.caption for d in diagrams}
    urls = [f"/api/exams/{q_slug}/assets/{ref}" for ref in q.figure_refs]
    caps = [scoped_caps.get(ref, fallback_caps.get(ref, "")) for ref in q.figure_refs]
    return urls, caps


def resolve_effective_style_format(exam: ExamDocument) -> QuizFormat:
    if exam.style_profile.dominant_format != "mixed":
        return exam.style_profile.dominant_format
    if not exam.questions:
        return "mcq" if exam.style_profile.option_count >= 2 else "short_answer"
    counts = Counter(q.question_type for q in exam.questions)
    if counts["whiteboard_draw"] == len(exam.questions):
        return "whiteboard_draw"
    return "short_answer" if counts["short_answer"] > counts["mcq"] else "mcq"
