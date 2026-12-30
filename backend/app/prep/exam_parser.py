from __future__ import annotations

from collections import Counter
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.prep.structured_llm import complete_structured
from app.prep.text_utils import _chunk_markdown
from app.prep.token_budget import trim_to_tokens
from app.prompts import load_prompt
from app.providers.base import ChatMessage, LLMProvider, ReasoningMode
from app.providers.errors import ProviderUnavailableError
from app.vault.exam_models import ExamOption, ExamQuestion, ExamStyleProfile, QuizFormat

LLM_PARSE_CHUNK_TOKENS = 2400
LLM_PARSE_MAX_TOKENS = 1600
LLM_STYLE_MAX_TOKENS = 600
STYLE_SAMPLE_LIMIT = 12
STYLE_PROMPT_MAX_TOKENS = 2400

_PAGE_HEADER_RE = re.compile(r"(?i)^.*page\s+\d+(?:\s+of\s+\d+)?\s*$")
_STANDALONE_PAGE_NUM_RE = re.compile(r"^\s*[-–—]?\s*\d{1,3}\s*[-–—]?\s*$")
_END_OF_EXAM_RE = re.compile(r"(?i)^\s*(?:#+\s*)?end\s+of\s+(?:mock\s+)?exam\.?\s*$")
_HRULE_RE = re.compile(r"^\s*[-*_]{3,}\s*$")
_ANSWER_KEY_HEADER_RE = re.compile(r"(?i)^(?:#+\s*)?(?:\*{1,2})?(?:answer\s*key|answers|solutions)\b")
_ANSWER_KEY_STANDALONE_RE = re.compile(
    r"(?i)^(?:#+\s*)?(?:\*{1,2})?(?:answer\s*key|answers|solutions)(?:\s*[:\-–—]|\*{1,2})?(?:\s*\([^)]*\))?\s*$"
)
_MCQ_KEY_RE = re.compile(
    r"(?<!\w)(?:Q\.?\s*)?(\d{1,3})\s*(?:[.):\-]|\|)\s*([A-E])"
    r"(?=\s*(?:$|\||[,;])|\s+(?:Q\.?\s*)?\d{1,3}\s*(?:[.):\-]|\|)\s*[A-E](?![a-zA-Z0-9]))"
)
_LINE_KEY_RE = re.compile(r"^\s*(?:Q\.?\s*)?(\d{1,3})\s*[.):\-]\s*(.+)$")
_MD_HEADING_RE = re.compile(r"^#{1,4}\s+(.+?)\s*#*$")
_SECTION_HEADER_RE = re.compile(r"(?i)^(?:\*{1,2})?((?:Chapter|Unit|Module|Section|Part)\s+\d+.*?)(?:\*{1,2})?$")
_QUESTION_START_RE = re.compile(r"^\s*(?:\*{1,2})?(?:Q\.?\s*)?(\d{1,3})\s*[.)](?:\*{1,2})?\s+(.+)$")
_OPTION_START_RE = re.compile(r"^\s*(?:[-*]\s+)?(?:\*{1,2})?\(?([A-E])\s*[.)](?:\*{1,2})?\s+(.+)$")
_INLINE_ANSWER_RE = re.compile(r"(?i)^\s*(?:\*{1,2})?(?:correct\s+)?answer(?:\*{1,2})?\s*[:\-]\s*(.+)$")
_WHITEBOARD_RE = re.compile(r"(?i)\b(draw|sketch|diagram|trace\s+visually|illustrate)\b")
_APPLIED_RE = re.compile(r"(?i)\b(calculate|compute|trace|given|suppose|consider|design|implement|draw|sketch)\b")
_RECALL_RE = re.compile(r"(?i)\b(define|what\s+is|which\s+of\s+the\s+following\s+is|name\s+the|stands\s+for)\b")
_TERM_RE = re.compile(r"[A-Za-z][A-Za-z0-9\-]{1,}")

_SHORT_CS_TERMS = frozenset({"ai", "db", "io", "ip", "ml", "os", "vm"})
_STOPWORDS = frozenset(
    (
        "about after all also and answer any are best between both but can chapter concept "
        "consider could define describe describes diagram does draw each explain false following "
        "for from given has have how illustrate into its may module more most must not one only "
        "other part question section should sketch some statement statements such than that the "
        "their them then there these they this those through true two under unit use used using "
        "what when where which while who why will with would"
    ).split()
)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _RawExamOption(_StrictModel):
    label: str
    text: str


class _RawExamQuestion(_StrictModel):
    number: int
    section_hint: str
    question_type: QuizFormat
    stem: str
    options: list[_RawExamOption]
    correct_answer: str
    explanation_hint: str
    topic_tags: list[str]


class _RawExamParseResult(_StrictModel):
    questions: list[_RawExamQuestion]


class _RawExamStyle(_StrictModel):
    difficulty: Literal["recall", "conceptual", "applied", "mixed"]
    phrasing_style: str
    distractor_style: str
    style_summary: str


def _strip_running_noise(lines: list[str]) -> list[str]:
    out: list[str] = []
    for raw in lines:
        s = raw.strip()
        if _END_OF_EXAM_RE.match(s) or _STANDALONE_PAGE_NUM_RE.match(s):
            continue
        if _PAGE_HEADER_RE.match(s) and not _QUESTION_START_RE.match(s) and not _OPTION_START_RE.match(s):
            continue
        out.append(raw)
    return out


def _parse_answer_key(lines: list[str]) -> dict[int, str]:
    answers: dict[int, str] = {}
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        mcq_matches = list(_MCQ_KEY_RE.finditer(line))
        if mcq_matches:
            for m in mcq_matches:
                answers[int(m.group(1))] = m.group(2).upper()
        elif line_match := _LINE_KEY_RE.match(line):
            if val := line_match.group(2).strip().strip("|").strip():
                answers.setdefault(int(line_match.group(1)), val)
    return answers


def _split_answer_key_section(lines: list[str]) -> tuple[list[str], dict[int, str]]:
    for idx in range(len(lines) - 1, 0, -1):
        stripped = lines[idx].strip()
        if not stripped or len(stripped) > 80 or stripped.endswith("?") or not _ANSWER_KEY_HEADER_RE.match(stripped):
            continue
        parsed = _parse_answer_key(lines[idx + 1 :])
        if parsed or _ANSWER_KEY_STANDALONE_RE.match(stripped):
            return lines[:idx], parsed
    return lines, {}


def _extract_topic_tags(section_hint: str, stem: str, max_tags: int = 6) -> list[str]:
    tags: list[str] = []
    seen: set[str] = set()
    for raw_token in _TERM_RE.findall(f"{section_hint} {stem}"):
        token = raw_token.strip("-").lower()
        if not token or token in seen or token in _STOPWORDS or (len(token) < 3 and token not in _SHORT_CS_TERMS):
            continue
        seen.add(token)
        tags.append(token)
        if len(tags) >= max_tags:
            break
    return tags


def _match_section_header(stripped: str) -> str | None:
    if md_match := _MD_HEADING_RE.match(stripped):
        return md_match.group(1).strip().strip("*").strip()
    if (sec_match := _SECTION_HEADER_RE.match(stripped)) and len(stripped) <= 120 and not stripped.endswith("?"):
        return sec_match.group(1).strip()
    return None


def parse_exam_deterministically(markdown: str) -> tuple[list[ExamQuestion], list[str]]:
    body_lines, answer_key = _split_answer_key_section(_strip_running_noise(markdown.splitlines()))
    questions: list[ExamQuestion] = []
    warnings: list[str] = []
    current_section = active_section = active_stem = active_inline_ans = ""
    last_num: int | None = None
    active_num: int | None = None
    active_options: list[ExamOption] = []
    section_changed = section_restarted = False
    used_nums: set[int] = set()

    def _flush() -> None:
        nonlocal active_num, active_section, active_stem, active_options, active_inline_ans
        if active_num is None:
            return
        stem, section = active_stem.strip(), active_section.strip()
        q_num = (max(used_nums, default=0) + 1) if (section_restarted or active_num in used_nums) else active_num
        used_nums.add(q_num)
        q_type: QuizFormat = (
            "mcq" if len(active_options) >= 2 else ("whiteboard_draw" if _WHITEBOARD_RE.search(stem) else "short_answer")
        )
        questions.append(ExamQuestion(
            question_id=f"q-{q_num:03d}", number=q_num, section_hint=section, question_type=q_type,
            stem=stem, options=active_options, correct_answer=answer_key.get(q_num, active_inline_ans),
            topic_tags=_extract_topic_tags(section, stem),
        ))
        active_num, active_section, active_stem, active_options, active_inline_ans = None, "", "", [], ""

    for raw in body_lines:
        stripped = raw.strip()
        if not stripped or _HRULE_RE.match(stripped):
            continue
        if (section_header := _match_section_header(stripped)) is not None:
            _flush()
            current_section, section_changed = section_header, True
            continue
        if q_match := _QUESTION_START_RE.match(stripped):
            num = int(q_match.group(1))
            is_restart = section_changed and num == 1 and last_num is not None
            if is_restart or ((1 <= num <= 200) if last_num is None else (last_num < num <= last_num + 5)):
                _flush()
                if is_restart:
                    section_restarted = True
                section_changed = False
                last_num = active_num = num
                active_section, active_stem = current_section, q_match.group(2).strip()
                continue
        if active_num is None:
            continue
        if ans_match := _INLINE_ANSWER_RE.match(stripped):
            val = ans_match.group(1).strip()
            active_inline_ans = val[0].upper() if len(val) <= 2 and val[:1].upper() in "ABCDE" and (len(val) == 1 or val[1] in ".)") else val
        elif opt_match := _OPTION_START_RE.match(stripped):
            active_options.append(ExamOption(label=opt_match.group(1).upper(), text=opt_match.group(2).strip()))
        elif active_options:
            last_opt = active_options[-1]
            active_options[-1] = ExamOption(label=last_opt.label, text=f"{last_opt.text} {stripped}".strip())
        else:
            active_stem = f"{active_stem} {stripped}".strip()

    _flush()
    if questions and answer_key and (missing := sum(1 for q in questions if not q.correct_answer)):
        warnings.append(f"Answer key missing for {missing} of {len(questions)} questions.")
    return questions, warnings


async def parse_exam_with_llm(
    markdown: str, *, exam_title: str, llm_provider: LLMProvider, reasoning_mode: ReasoningMode | None = None
) -> list[ExamQuestion]:
    system_prompt = load_prompt("prep_exam_parse")
    chunks = [c for c in _chunk_markdown(markdown, LLM_PARSE_CHUNK_TOKENS) if c.strip()]
    results: list[ExamQuestion] = []
    seen_stems: set[str] = set()
    used_numbers: set[int] = set()
    next_number = 1

    for idx, chunk in enumerate(chunks, start=1):
        parsed = await complete_structured(
            llm_provider,
            [
                ChatMessage(role="system", content=system_prompt),
                ChatMessage(role="user", content=f"Exam title: {exam_title}\nChunk {idx}/{len(chunks)}:\n\n{chunk}"),
            ],
            max_tokens=LLM_PARSE_MAX_TOKENS, schema_name="exam_parse", model_cls=_RawExamParseResult,
            context_label=f"{exam_title} (chunk {idx})", pass_name="exam_parse",
            enable_thinking=False, reasoning_mode=reasoning_mode,
        )
        for raw_q in parsed.questions:
            stem = raw_q.stem.strip()
            stem_key = re.sub(r"\s+", " ", stem.lower())
            if not stem or stem_key in seen_stems:
                continue
            seen_stems.add(stem_key)

            num = raw_q.number if raw_q.number > 0 and raw_q.number not in used_numbers else next_number
            while num in used_numbers:
                num += 1
            used_numbers.add(num)
            next_number = max(next_number, num + 1)

            options = [
                ExamOption(label=o.label.strip().upper(), text=o.text.strip())
                for o in raw_q.options if o.label.strip() and o.text.strip()
            ]
            q_type: QuizFormat = (
                "mcq" if len(options) >= 2
                else ("whiteboard_draw" if raw_q.question_type == "whiteboard_draw" or _WHITEBOARD_RE.search(stem) else "short_answer")
            )
            section = raw_q.section_hint.strip()
            tags = [t.strip().lower() for t in raw_q.topic_tags if t.strip()] or _extract_topic_tags(section, stem)
            results.append(
                ExamQuestion(
                    question_id=f"q-{num:03d}", number=num, section_hint=section, question_type=q_type,
                    stem=stem, options=options, correct_answer=raw_q.correct_answer.strip(),
                    explanation_hint=raw_q.explanation_hint.strip(), topic_tags=tags,
                )
            )
    return results


def _build_deterministic_style_profile(questions: list[ExamQuestion], exam_title: str) -> ExamStyleProfile:
    total = len(questions)
    if not total:
        return ExamStyleProfile(
            dominant_format="mixed", option_count=0, difficulty="conceptual",
            phrasing_style="No parsed questions available.", distractor_style="",
            has_answer_key=False, section_summary=[], style_summary=f"{exam_title}: no exam questions parsed.",
        )

    top_fmt, top_cnt = Counter(q.question_type for q in questions).most_common(1)[0]
    dominant_format: Literal["mcq", "short_answer", "whiteboard_draw", "mixed"] = (
        top_fmt if top_cnt / total >= 0.6 else "mixed"
    )
    mcq_lengths = [len(q.options) for q in questions if q.question_type == "mcq" and len(q.options) >= 2]
    option_count = Counter(mcq_lengths).most_common(1)[0][0] if mcq_lengths else 0
    has_answer_key = any(bool(q.correct_answer.strip()) for q in questions)
    sections = list(dict.fromkeys(q.section_hint for q in questions if q.section_hint))[:20]

    applied_hits = sum(1 for q in questions if _APPLIED_RE.search(q.stem))
    recall_hits = sum(1 for q in questions if _RECALL_RE.search(q.stem))
    difficulty: Literal["recall", "conceptual", "applied", "mixed"] = (
        "applied" if applied_hits >= total * 0.5
        else "recall" if recall_hits >= total * 0.5
        else "mixed" if applied_hits and recall_hits
        else "conceptual"
    )

    key_note = "includes an answer key" if has_answer_key else "has no answer key"
    sec_note = f" covering {len(sections)} sections" if sections else ""
    return ExamStyleProfile(
        dominant_format=dominant_format, option_count=option_count, difficulty=difficulty,
        phrasing_style=f"Mostly {dominant_format.replace('_', ' ')} questions with concise technical stems.",
        distractor_style=f"{option_count}-option choices using plausible domain alternatives." if option_count >= 2 else "",
        has_answer_key=has_answer_key, section_summary=sections,
        style_summary=f"{exam_title} contains {total} questions ({dominant_format}, {difficulty} difficulty){sec_note} and {key_note}.",
    )


async def _profile_exam_style_with_warnings(
    questions: list[ExamQuestion], *, exam_title: str, llm_provider: LLMProvider | None,
    reasoning_mode: ReasoningMode | None = None,
) -> tuple[ExamStyleProfile, list[str]]:
    base = _build_deterministic_style_profile(questions, exam_title)
    if not questions:
        return base, []
    if llm_provider is None:
        return base, ["No LLM provider configured; used deterministic exam style profile."]

    total = len(questions)
    samples = (
        list(questions) if total <= STYLE_SAMPLE_LIMIT
        else [questions[round(i * (total - 1) / (STYLE_SAMPLE_LIMIT - 1))] for i in range(STYLE_SAMPLE_LIMIT)]
    )
    sample_lines = [
        f"- [{q.question_type}] ({q.section_hint or 'General'}) {q.stem}"
        + (f"\n  Options: {' | '.join(f'{o.label}) {o.text}' for o in q.options)}" if q.options else "")
        for q in samples
    ]
    user_content = trim_to_tokens(
        f"Exam title: {exam_title}\nStats: total={total}, dominant_format={base.dominant_format}, "
        f"option_count={base.option_count}, has_answer_key={base.has_answer_key}, "
        f"sections={base.section_summary[:10]}\n\nSample questions:\n" + "\n".join(sample_lines),
        STYLE_PROMPT_MAX_TOKENS,
    )
    try:
        raw = await complete_structured(
            llm_provider,
            [ChatMessage(role="system", content=load_prompt("prep_exam_style")), ChatMessage(role="user", content=user_content)],
            max_tokens=LLM_STYLE_MAX_TOKENS, schema_name="exam_style", model_cls=_RawExamStyle,
            context_label=exam_title, pass_name="exam_style", enable_thinking=False, reasoning_mode=reasoning_mode,
        )
    except ProviderUnavailableError as exc:
        return base, [f"Exam style profiling fell back to deterministic profile: {exc}"]

    updated = base.model_copy(
        update={
            "difficulty": raw.difficulty,
            "phrasing_style": raw.phrasing_style.strip() or base.phrasing_style,
            "distractor_style": raw.distractor_style.strip() if base.option_count >= 2 else "",
            "style_summary": raw.style_summary.strip() or base.style_summary,
        }
    )
    return updated, []


async def profile_exam_style(
    questions: list[ExamQuestion], *, exam_title: str, llm_provider: LLMProvider | None,
    reasoning_mode: ReasoningMode | None = None, warnings_out: list[str] | None = None,
) -> ExamStyleProfile:
    profile, style_warnings = await _profile_exam_style_with_warnings(
        questions, exam_title=exam_title, llm_provider=llm_provider, reasoning_mode=reasoning_mode
    )
    if warnings_out is not None:
        warnings_out.extend(style_warnings)
    return profile


async def parse_exam_questions(
    markdown: str, *, exam_title: str, llm_provider: LLMProvider | None, reasoning_mode: ReasoningMode | None = None
) -> tuple[list[ExamQuestion], list[str]]:
    questions, warnings = parse_exam_deterministically(markdown)
    if len(questions) < 2:
        if llm_provider is not None:
            try:
                llm_questions = await parse_exam_with_llm(
                    markdown, exam_title=exam_title, llm_provider=llm_provider, reasoning_mode=reasoning_mode
                )
                if llm_questions:
                    return llm_questions, []
            except ProviderUnavailableError as exc:
                warnings.append(f"LLM exam parser unavailable; kept deterministic results: {exc}")
        else:
            warnings.append("Fewer than 2 questions parsed deterministically and no LLM provider configured.")
    return questions, warnings


async def parse_and_profile_exam(
    markdown: str, *, exam_title: str, llm_provider: LLMProvider | None, reasoning_mode: ReasoningMode | None = None
) -> tuple[list[ExamQuestion], ExamStyleProfile, list[str]]:
    questions, warnings = await parse_exam_questions(
        markdown, exam_title=exam_title, llm_provider=llm_provider, reasoning_mode=reasoning_mode
    )
    style_profile, style_warnings = await _profile_exam_style_with_warnings(
        questions, exam_title=exam_title, llm_provider=llm_provider, reasoning_mode=reasoning_mode
    )
    warnings.extend(style_warnings)
    return questions, style_profile, warnings
