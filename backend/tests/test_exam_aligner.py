from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from typing import Any

import pytest

from app.prep.exam_aligner import (
    API_ALIGNMENT_CANDIDATE_CAP,
    LOCAL_ALIGNMENT_CANDIDATE_CAP,
    MAX_EXAM_ITEMS_PER_OBJECTIVE,
    ExamAlignmentPlan,
    MatchedExamCue,
    align_exam_to_lecture,
    build_lecture_exam_alignment,
    patch_objectives_exam_focus,
    shortlist_exam_candidates,
)
from app.prep.token_budget import MAX_OBJECTIVE_TOKENS, enforce_objective_token_cap
from app.providers.base import LLMProvider, LLMRequest, LLMResponse, LLMStreamChunk
from app.providers.errors import ProviderUnavailableError
from app.vault.exam_models import (
    ExamDocument,
    ExamIndex,
    ExamOption,
    ExamQuestion,
    ExamStyleProfile,
)
from app.vault.models import ObjectiveChunk, TeachingStep


class FakeLLM(LLMProvider):
    def __init__(
        self,
        responses: list[str | Exception] | None = None,
        *,
        provider_id: str = "local_llama",
    ) -> None:
        self._provider_id = provider_id
        self._responses = list(responses or [])
        self.requests: list[LLMRequest] = []
        self.schema_names: list[str | None] = []

    @property
    def provider_id(self) -> str:
        return self._provider_id

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        self.requests.append(request)
        fmt = request.response_format or {}
        schema_name = (
            fmt.get("json_schema", {}).get("name")
            if isinstance(fmt, dict)
            else None
        )
        self.schema_names.append(schema_name)
        if not self._responses:
            raise AssertionError("FakeLLM received an unexpected request")
        nxt = self._responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return LLMResponse(text=nxt, completion_tokens=96, model="fake-qwen")

    def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        raise NotImplementedError


def _make_option_set(a: str, b: str, c: str, d: str) -> list[ExamOption]:
    return [
        ExamOption(label="A", text=a),
        ExamOption(label="B", text=b),
        ExamOption(label="C", text=c),
        ExamOption(label="D", text=d),
    ]


def _make_os_mock_exam() -> ExamDocument:
    questions: list[ExamQuestion] = []
    topics = [
        (1, 10, "Chapter 1 - Introduction", "interrupt vector DMA bootstrap dual mode", ["interrupt", "dma", "bootstrap", "dual-mode"]),
        (11, 20, "Chapter 3 - Processes", "process control block context switch fork exec", ["pcb", "context-switch", "fork", "process"]),
        (21, 32, "Chapter 4 - Threads & Concurrency", "multithreading thread pool pthread concurrency", ["thread", "concurrency", "pthread", "multicore"]),
        (33, 44, "Chapter 5 - CPU Scheduling", "round robin turnaround quantum shortest job first", ["scheduling", "quantum", "turnaround", "sjf"]),
        (45, 56, "Chapter 6 - Synchronization Tools", "mutex semaphore critical section race condition", ["mutex", "semaphore", "critical-section", "race"]),
    ]
    for start, end, section, terms, tags in topics:
        for num in range(start, end + 1):
            stem = f"In {section.split(' - ')[1]}, how does {terms} affect execution variant {num}?"
            if num == 44:
                section_hint = "Chapter 3 - Processes"
                stem = "Which field inside a Process Control Block (PCB) stores the next instruction address during an interrupt?"
                q_tags = ["pcb", "interrupt", "program-counter", "dual-mode"]
            elif num == 53:
                section_hint = "Chapter 3 - Processes"
                stem = "Why does hardware dual-mode operation restrict privileged instructions to kernel mode on trap?"
                q_tags = ["dual-mode", "privileged", "kernel-mode", "trap"]
            else:
                section_hint = section
                q_tags = list(tags)
            questions.append(
                ExamQuestion(
                    question_id=f"q-{num:03d}",
                    number=num,
                    section_hint=section_hint,
                    question_type="mcq",
                    stem=stem,
                    options=_make_option_set("Choice A", "Choice B", "Choice C", "Choice D"),
                    correct_answer=["A", "B", "C", "D"][num % 4],
                    explanation_hint=f"Explanation for question {num}.",
                    topic_tags=q_tags,
                )
            )

    ch2_specs = [
        (
            57,
            "Which operating-system interface translates programmer API calls such as POSIX read() into kernel system calls?",
            ["system-calls", "api", "posix", "operating-system-services"],
            "B",
        ),
        (
            58,
            "What is the primary architectural trade-off of a microkernel compared to a monolithic kernel?",
            ["microkernel", "monolithic", "message-passing", "kernel-structure"],
            "C",
        ),
        (
            59,
            "How do loadable kernel modules (LKMs) combine benefits of layered and microkernel OS structures?",
            ["loadable-kernel-modules", "lkm", "layered", "os-structures"],
            "D",
        ),
        (
            60,
            "Which program combines compiled object files and shared libraries before the loader places an executable in memory?",
            ["linker", "loader", "shared-libraries", "os-structures"],
            "A",
        ),
    ]
    for num, stem, tags, ans in ch2_specs:
        questions.append(
            ExamQuestion(
                question_id=f"q-{num:03d}",
                number=num,
                section_hint="Chapter 2 - Operating-System Structures",
                question_type="mcq",
                stem=stem,
                options=_make_option_set(
                    f"Option A for {num}",
                    f"Option B for {num}",
                    f"Option C for {num}",
                    f"Option D for {num}",
                ),
                correct_answer=ans,
                explanation_hint=f"Ch2 concept explanation {num}.",
                topic_tags=tags,
            )
        )

    assert len(questions) == 60
    return ExamDocument(
        index=ExamIndex(
            slug="os-mock-exam",
            title="OS Mock Exam",
            source_filename="os-mock.pdf",
            source_hash="abc123",
            question_count=60,
            has_answer_key=True,
            dominant_format="mcq",
            created_at="2026-12-29T00:00:00Z",
            updated_at="2026-12-29T00:00:00Z",
        ),
        style_profile=ExamStyleProfile(
            dominant_format="mcq",
            option_count=4,
            difficulty="conceptual",
            phrasing_style="Concise conceptual MCQ stems comparing OS mechanisms.",
            distractor_style="Plausible adjacent OS mechanisms as distractors.",
            has_answer_key=True,
            section_summary=[
                "Chapter 1 - Introduction",
                "Chapter 2 - Operating-System Structures",
                "Chapter 3 - Processes",
            ],
            style_summary="60 conceptual 4-option MCQs across OS chapters.",
        ),
        questions=questions,
    )


def _ch2_lecture_chunks() -> list[str]:
    return [
        (
            "# Chapter 2: Operating-System Structures\n\n"
            "## Operating-System Services and User Interfaces\n"
            "An OS provides **CLI**, **GUI**, and **system calls** exposed through standard APIs "
            "such as **POSIX** and Win32 so applications invoke kernel services safely.\n\n"
            "## Linker, Loader, and System Boot\n"
            "The **linker** combines object files and **shared libraries** into an executable, "
            "and the **loader** places it into memory."
        ),
        (
            "## Operating-System Structure: Monolithic, Layered, Microkernel, and LKMs\n"
            "A **monolithic kernel** runs all services in kernel space for speed, while a "
            "**microkernel** moves services to user space using **message passing** (higher overhead, "
            "better isolation). **Loadable kernel modules (LKMs)** offer modular flexibility without "
            "microkernel IPC overhead."
        ),
    ]


def _make_ch2_objectives() -> list[ObjectiveChunk]:
    o1 = ObjectiveChunk(
        number=1,
        slug="os-services-and-system-calls",
        title="OS Services, APIs, and System Calls",
        concepts_md=(
            "Standard APIs like POSIX and Win32 wrap low-level system calls so programs stay "
            "portable across OS kernels. The linker resolves object files and shared libraries "
            "before the loader maps the binary into memory."
        ),
        worked_example="Tracing printf() -> C library -> write() system call trap into kernel.",
        misconceptions=["Confusing a user-space library API with a direct kernel system call."],
        teaching_steps=[TeachingStep(goal="Trace syscall path", draw="App -> API -> Syscall -> Kernel", say="Trace the boundary.")],
        quiz_prompt="Draw the path from a user API call to the kernel handler.",
        quiz_rubric=["Shows user/kernel boundary", "Identifies API wrapper"],
    )
    o2 = ObjectiveChunk(
        number=2,
        slug="kernel-architectures-microkernel-lkm",
        title="Monolithic, Microkernel, and Loadable Kernel Modules",
        concepts_md=(
            "Monolithic kernels maximize performance with tight coupling. Microkernels isolate "
            "services in user space via message passing at the cost of IPC overhead. Loadable "
            "kernel modules (LKMs) dynamically extend the kernel without IPC penalties."
        ),
        worked_example="Comparing Linux LKMs with Mach microkernel message passing.",
        misconceptions=["Assuming microkernels are always faster than monolithic kernels."],
        quiz_prompt="Compare monolithic, microkernel, and LKM designs.",
        quiz_rubric=["Names IPC trade-off", "Explains LKM modularity"],
    )
    o3 = ObjectiveChunk(
        number=3,
        slug="os-debugging-and-performance-tuning",
        title="OS Debugging, Tracing, and Performance Tuning",
        concepts_md=(
            "Core dumps, crash dumps, dtrace, and BCC/eBPF let engineers inspect kernel and "
            "user-space bottlenecks safely in production."
        ),
        worked_example="Using BCC to measure disk I/O latency histograms.",
        misconceptions=["Thinking core dumps capture kernel memory instead of process memory."],
        quiz_prompt="Explain how crash dumps differ from core dumps.",
        quiz_rubric=["Distinguishes process vs kernel failure"],
    )
    return [enforce_objective_token_cap(o) for o in (o1, o2, o3)]


def test_shortlist_ranks_ch02_questions_within_local_cap_15() -> None:
    exam = _make_os_mock_exam()
    lecture_text = "\n\n".join(_ch2_lecture_chunks())

    local_candidates = shortlist_exam_candidates(
        "Chapter 2: Operating-System Structures",
        lecture_text,
        exam.questions,
        cap=LOCAL_ALIGNMENT_CANDIDATE_CAP,
    )
    assert len(local_candidates) <= LOCAL_ALIGNMENT_CANDIDATE_CAP
    local_ids = {q.question_id for q in local_candidates}
    assert {"q-057", "q-058", "q-059", "q-060"}.issubset(local_ids)

    api_candidates = shortlist_exam_candidates(
        "Chapter 2: Operating-System Structures",
        lecture_text,
        exam.questions,
        cap=API_ALIGNMENT_CANDIDATE_CAP,
    )
    assert 4 <= len(api_candidates) <= API_ALIGNMENT_CANDIDATE_CAP
    assert len(api_candidates) < len(exam.questions)
    assert {"q-057", "q-058", "q-059", "q-060"}.issubset(
        {q.question_id for q in api_candidates[:10]}
    )


@pytest.mark.asyncio
async def test_align_case1_ch02_matches_questions_and_builds_sidecar() -> None:
    exam = _make_os_mock_exam()
    objectives = _make_ch2_objectives()

    stage2_payload = json.dumps(
        {
            "matched_questions": [
                {
                    "question_id": "q-057",
                    "target_objective_number": 1,
                    "target_topic": "POSIX API and system calls",
                    "teaching_emphasis": "Distinguish high-level APIs from kernel system calls.",
                    "distractor_trap": "Students confuse C library wrappers with direct hardware traps.",
                },
                {
                    "question_id": "q-060",
                    "target_objective_number": 1,
                    "target_topic": "Linker and loader",
                    "teaching_emphasis": "Contrast link-time resolution with load-time placement.",
                    "distractor_trap": "Swapping the roles of linker and loader.",
                },
                {
                    "question_id": "q-058",
                    "target_objective_number": 2,
                    "target_topic": "Microkernel trade-offs",
                    "teaching_emphasis": "Stress message-passing IPC overhead vs fault isolation.",
                    "distractor_trap": "Assuming microkernels outperform monolithic kernels.",
                },
                {
                    "question_id": "q-059",
                    "target_objective_number": 2,
                    "target_topic": "Loadable kernel modules",
                    "teaching_emphasis": "Explain how LKMs keep direct function calls with modularity.",
                    "distractor_trap": "Treating LKMs as user-space servers.",
                },
            ],
            "lecture_focus_notes": [
                "Exam heavily tests API vs system call boundaries and kernel structure trade-offs."
            ],
        }
    )
    style_quiz_obj3 = json.dumps(
        {
            "items": [
                {
                    "format": "mcq",
                    "prompt": "Which diagnostic file captures kernel memory state after an OS crash?",
                    "options": [
                        {"label": "A", "text": "Core dump"},
                        {"label": "B", "text": "Crash dump"},
                        {"label": "C", "text": "Object file"},
                        {"label": "D", "text": "Symbol table"},
                    ],
                    "correct_answer": "B",
                    "rubric": [
                        "Identifies crash dump as kernel failure snapshot",
                        "Distinguishes from user-process core dump",
                    ],
                    "explanation_hint": "Core dumps capture a failed process; crash dumps capture kernel failure.",
                }
            ]
        }
    )

    llm = FakeLLM([stage2_payload, style_quiz_obj3], provider_id="local_llama")
    plan = await align_exam_to_lecture(
        exam,
        lecture_title="Chapter 2: Operating-System Structures",
        chunks=_ch2_lecture_chunks(),
        llm_provider=llm,
        mode="auto",
        existing_objectives=objectives,
    )

    assert plan.alignment_mode == "matched_questions"
    assert [c.question_id for c in plan.matched_cues] == ["q-057", "q-060", "q-058", "q-059"]

    alignment = await build_lecture_exam_alignment(
        exam,
        plan,
        objectives,
        llm_provider=llm,
    )

    assert alignment.alignment_mode == "matched_questions"
    assert alignment.exam_slug == "os-mock-exam"
    assert set(alignment.matched_question_ids) == {"q-057", "q-058", "q-059", "q-060"}

    # Objective 1 and 2 receive verbatim exam_matched QuizItems
    q_by_id = {q.question_id: q for q in exam.questions}
    obj1_items = alignment.objective_quizzes[1]
    assert len(obj1_items) == 2
    assert all(item.source == "exam_matched" for item in obj1_items)
    for item in obj1_items:
        orig = q_by_id[item.exam_question_id or ""]
        assert item.prompt == orig.stem
        assert item.options == orig.options
        assert item.correct_answer == orig.correct_answer

    obj2_items = alignment.objective_quizzes[2]
    assert len(obj2_items) == 2
    assert {item.exam_question_id for item in obj2_items} == {"q-058", "q-059"}

    # Uncovered Objective 3 receives exam_style_generated MCQ item
    obj3_items = alignment.objective_quizzes[3]
    assert len(obj3_items) == 1
    assert obj3_items[0].source == "exam_style_generated"
    assert obj3_items[0].format == "mcq"
    assert obj3_items[0].correct_answer == "B"
    assert len(obj3_items[0].options) == 4


@pytest.mark.asyncio
async def test_align_case1b_ch01_pure_content_allows_cross_chapter_and_rejects_hallucinated_ids() -> None:
    exam = _make_os_mock_exam()
    # Non-chaptered deck uses pure content-depth matching (cross-chapter matches allowed).
    ch1_chunks = [
        (
            "# Week 1: Operating System Introduction\n\n"
            "## Interrupts, Traps, and Dual-Mode Operation\n"
            "Hardware **dual-mode** operation separates user mode and **kernel mode** using a mode bit, "
            "blocking **privileged** instructions until a **trap** or **interrupt** occurs. "
            "The OS saves the **program counter** inside the **Process Control Block (PCB)**."
        )
    ]
    stage2_payload = json.dumps(
        {
            "matched_questions": [
                {
                    "question_id": "q-044",
                    "target_objective_number": 1,
                    "target_topic": "PCB and interrupt state",
                    "teaching_emphasis": "Explain how interrupts save the program counter in the PCB.",
                    "distractor_trap": "Confusing stack pointer with next instruction address.",
                },
                {
                    "question_id": "q-053",
                    "target_objective_number": 1,
                    "target_topic": "Dual-mode privileged instructions",
                    "teaching_emphasis": "Emphasize hardware mode-bit enforcement on traps.",
                    "distractor_trap": "Thinking user programs can toggle the mode bit directly.",
                },
                {
                    "question_id": "q-999",
                    "target_objective_number": 1,
                    "target_topic": "Hallucinated question",
                    "teaching_emphasis": "Should be discarded.",
                    "distractor_trap": "Bogus.",
                },
            ],
            "lecture_focus_notes": ["Dual-mode protection and interrupt state saving are tested."],
        }
    )

    llm = FakeLLM([stage2_payload], provider_id="local_llama")
    plan = await align_exam_to_lecture(
        exam,
        lecture_title="Week 1: Operating System Introduction",
        chunks=ch1_chunks,
        llm_provider=llm,
        mode="auto",
    )

    assert plan.alignment_mode == "matched_questions"
    matched_ids = [c.question_id for c in plan.matched_cues]
    assert matched_ids == ["q-044", "q-053"]
    assert "q-999" not in matched_ids


@pytest.mark.asyncio
async def test_align_case2_zero_overlap_switches_to_style_only() -> None:
    exam = _make_os_mock_exam()
    greedy_chunks = [
        (
            "# Greedy Algorithms\n\n"
            "## Activity Selection and Huffman Coding\n"
            "A **greedy choice property** and **optimal substructure** allow selecting the locally "
            "earliest finishing interval or merging minimum-frequency **Huffman** tree leaves."
        )
    ]
    greedy_obj = enforce_objective_token_cap(
        ObjectiveChunk(
            number=1,
            slug="huffman-coding-greedy",
            title="Huffman Coding and Greedy Choice Property",
            concepts_md=(
                "Huffman coding builds an optimal prefix-free binary tree by repeatedly merging "
                "the two symbols with lowest frequency using a min-heap."
            ),
            worked_example="Merging frequencies 5, 9, 12, 13, 16, 45 into a prefix tree.",
            misconceptions=["Thinking greedy algorithms work without optimal substructure."],
            quiz_prompt="Build the Huffman tree for frequencies 5, 9, 12.",
            quiz_rubric=["Merges smallest two frequencies first"],
        )
    )

    style_quiz_payload = json.dumps(
        {
            "items": [
                {
                    "format": "mcq",
                    "prompt": "Which two properties justify using a greedy strategy such as Huffman coding?",
                    "options": [
                        {"label": "A", "text": "Greedy choice property and optimal substructure"},
                        {"label": "B", "text": "Overlapping subproblems and memoization"},
                        {"label": "C", "text": "Amortized potential and backtracking"},
                        {"label": "D", "text": "Divide-and-conquer and randomization"},
                    ],
                    "correct_answer": "A",
                    "rubric": ["Names greedy choice property", "Names optimal substructure"],
                    "explanation_hint": "Greedy algorithms require greedy choice plus optimal substructure.",
                }
            ]
        }
    )

    # Zero-overlap lecture on local_llama (cap 15 < 60) drops all zero-score candidates,
    # so Stage 2 LLM is NOT called at all; only style-quiz generation calls LLM.
    llm = FakeLLM([style_quiz_payload], provider_id="local_llama")
    plan = await align_exam_to_lecture(
        exam,
        lecture_title="Greedy Algorithms",
        chunks=greedy_chunks,
        llm_provider=llm,
        mode="auto",
        existing_objectives=[greedy_obj],
    )

    assert plan.alignment_mode == "style_only"
    assert plan.matched_cues == []
    assert len(llm.requests) == 0

    alignment = await build_lecture_exam_alignment(
        exam,
        plan,
        [greedy_obj],
        llm_provider=llm,
    )

    assert alignment.alignment_mode == "style_only"
    assert alignment.matched_question_ids == []
    assert len(llm.requests) == 1

    # Verify zero unrelated OS exam question stems leaked into the style-quiz prompt
    prompt_blob = "\n".join(m.content for m in llm.requests[0].messages)
    assert "microkernel" not in prompt_blob.lower()
    assert "semaphore" not in prompt_blob.lower()
    assert "q-057" not in prompt_blob

    items = alignment.objective_quizzes[1]
    assert len(items) == 1
    assert items[0].source == "exam_style_generated"
    assert items[0].format == "mcq"
    assert items[0].correct_answer == "A"


def test_patch_objectives_exam_focus_preserves_prose_and_token_cap() -> None:
    exam = _make_os_mock_exam()
    # Build an edited objective near the 1200-token ceiling so exam_focus must be capped
    # without touching concepts_md or misconceptions.
    long_prose = " ".join(
        f"System call concept sentence {i} explains user-kernel transitions clearly."
        for i in range(48)
    )
    edited_misconceptions = [
        "Thinking printf() executes directly in ring 0.",
        "Confusing POSIX API wrappers with kernel trap handlers.",
    ]
    base_obj = enforce_objective_token_cap(
        ObjectiveChunk(
            number=1,
            slug="os-services-and-system-calls",
            title="OS Services, APIs, and System Calls",
            concepts_md=long_prose,
            worked_example="Tracing read() across the user/kernel boundary.",
            misconceptions=list(edited_misconceptions),
            teaching_steps=[
                TeachingStep(
                    goal="Show syscall boundary",
                    draw="User App -> POSIX API -> Kernel",
                    say="Explain trap transition.",
                )
            ],
            quiz_prompt="Trace read() from user space to kernel space.",
            quiz_rubric=["Shows trap instruction", "Names mode switch"],
        ),
        MAX_OBJECTIVE_TOKENS,
    )
    assert 950 <= base_obj.token_count <= MAX_OBJECTIVE_TOKENS
    assert base_obj.concepts_md == long_prose
    assert base_obj.misconceptions == edited_misconceptions

    plan = ExamAlignmentPlan(
        exam_slug=exam.index.slug,
        exam_title=exam.index.title,
        alignment_mode="matched_questions",
        style_profile=exam.style_profile,
        matched_cues=[
            MatchedExamCue(
                question_id="q-057",
                target_objective_number=1,
                target_topic="POSIX API vs system calls",
                teaching_emphasis=(
                    "The answer is a system call, not a library function. "
                    "Answer: B. Option B is correct; stress that POSIX APIs wrap kernel system calls. "
                    "Correct answer is B. "
                    + " ".join(f"Extra exam emphasis detail {i} on syscall traps." for i in range(45))
                ),
                distractor_trap=(
                    "Option B is correct; students often pick user library calls as direct syscalls (Answer: B)."
                ),
            )
        ],
    )

    from app.vault.exam_models import LectureExamAlignment, QuizItem

    q57 = next(q for q in exam.questions if q.question_id == "q-057")
    alignment = LectureExamAlignment(
        exam_slug=exam.index.slug,
        exam_title=exam.index.title,
        alignment_mode="matched_questions",
        style_summary=exam.style_profile.style_summary,
        matched_question_ids=["q-057"],
        objective_quizzes={
            1: [
                QuizItem(
                    item_id="exam-q-057",
                    format="mcq",
                    source="exam_matched",
                    exam_question_id="q-057",
                    prompt=q57.stem,
                    options=list(q57.options),
                    correct_answer="B",
                    rubric=["Distinguishes API from syscall"],
                )
            ]
        },
    )

    patched_list = patch_objectives_exam_focus(
        [base_obj],
        plan,
        alignment,
        max_objective_tokens=MAX_OBJECTIVE_TOKENS,
    )
    assert len(patched_list) == 1
    patched = patched_list[0]

    assert patched.concepts_md == base_obj.concepts_md
    assert patched.misconceptions == edited_misconceptions
    assert patched.worked_example == base_obj.worked_example
    assert patched.teaching_steps == base_obj.teaching_steps
    assert patched.token_count <= MAX_OBJECTIVE_TOKENS
    assert patched.exam_focus, "Expected non-empty exam_focus cue on matched objective"

    joined_focus = " ".join(patched.exam_focus)
    assert "correct answer is b" not in joined_focus.lower()
    assert "answer: b" not in joined_focus.lower()
    assert "option b is correct" not in joined_focus.lower()
    assert "The answer is a system call, not a library function." in joined_focus


@pytest.mark.asyncio
async def test_style_only_mode_skips_stage2_and_fallback_cap_rules() -> None:
    exam = _make_os_mock_exam()
    objectives = _make_ch2_objectives()[:2]

    # Explicit style_only skips Stage 2 LLM
    llm_no_call = FakeLLM([], provider_id="remote_openai")
    plan_style = await align_exam_to_lecture(
        exam,
        lecture_title="OS Structures",
        chunks=_ch2_lecture_chunks(),
        llm_provider=llm_no_call,
        mode="style_only",
    )
    assert plan_style.alignment_mode == "style_only"
    assert plan_style.matched_cues == []
    assert llm_no_call.requests == []

    # 4 matched cues on Objective 1 -> capped at MAX_EXAM_ITEMS_PER_OBJECTIVE (3);
    # Objective 2 style quiz fails -> falls back to default_whiteboard + appends warning
    overpacked_plan = ExamAlignmentPlan(
        exam_slug=exam.index.slug,
        exam_title=exam.index.title,
        alignment_mode="matched_questions",
        style_profile=exam.style_profile,
        matched_cues=[
            MatchedExamCue(question_id=qid, target_objective_number=1, teaching_emphasis=f"Emphasize {qid}")
            for qid in ("q-057", "q-058", "q-059", "q-060")
        ],
    )
    failing_llm = FakeLLM(
        [ProviderUnavailableError("upstream 503"), ProviderUnavailableError("upstream 503")],
        provider_id="local_llama",
    )
    alignment = await build_lecture_exam_alignment(
        exam,
        overpacked_plan,
        objectives,
        llm_provider=failing_llm,
    )
    assert len(alignment.objective_quizzes[1]) == MAX_EXAM_ITEMS_PER_OBJECTIVE
    assert alignment.objective_quizzes[2][0].format == "whiteboard_draw"
    assert alignment.objective_quizzes[2][0].source == "default_whiteboard"
    assert alignment.objective_quizzes[2][0].prompt == objectives[1].quiz_prompt
    assert any("whiteboard" in w.lower() or "style" in w.lower() for w in overpacked_plan.warnings)

    # Keyword-overlap fallback when target_objective_number is None + whiteboard_draw skips LLM
    wb_exam = exam.model_copy(
        update={
            "style_profile": exam.style_profile.model_copy(
                update={"dominant_format": "whiteboard_draw", "option_count": 0}
            )
        }
    )
    unmapped_plan = ExamAlignmentPlan(
        exam_slug=wb_exam.index.slug,
        exam_title=wb_exam.index.title,
        alignment_mode="matched_questions",
        style_profile=wb_exam.style_profile,
        matched_cues=[
            MatchedExamCue(
                question_id="q-058",
                target_objective_number=None,
                target_topic="microkernel message passing",
                teaching_emphasis="Compare microkernel and monolithic IPC overhead.",
            )
        ],
    )
    wb_alignment = await build_lecture_exam_alignment(
        wb_exam, unmapped_plan, objectives, llm_provider=FakeLLM([])
    )
    assert wb_alignment.objective_quizzes[2][0].exam_question_id == "q-058"
    assert wb_alignment.objective_quizzes[1][0].source == "default_whiteboard"


@pytest.mark.asyncio
async def test_structured_schemas_enforce_strict_required_fields() -> None:
    exam = _make_os_mock_exam()
    objectives = _make_ch2_objectives()[:1]
    stage2_resp = json.dumps({"matched_questions": [], "lecture_focus_notes": []})
    style_resp = json.dumps(
        {
            "items": [
                {
                    "format": "mcq",
                    "prompt": "What wraps system calls?",
                    "options": [
                        {"label": "A", "text": "POSIX API"},
                        {"label": "B", "text": "Bootloader"},
                    ],
                    "correct_answer": "A",
                    "rubric": ["Names POSIX API"],
                    "explanation_hint": "APIs wrap system calls.",
                }
            ]
        }
    )
    llm = FakeLLM([stage2_resp, style_resp], provider_id="remote_openai")
    plan = await align_exam_to_lecture(
        exam,
        lecture_title="Chapter 2: Operating-System Structures",
        chunks=_ch2_lecture_chunks(),
        llm_provider=llm,
        existing_objectives=objectives,
    )
    await build_lecture_exam_alignment(exam, plan, objectives, llm_provider=llm)

    assert len(llm.requests) == 2
    for req in llm.requests:
        fmt = req.response_format
        assert isinstance(fmt, dict) and fmt["type"] == "json_schema"
        assert fmt["json_schema"]["strict"] is True
        schema = fmt["json_schema"]["schema"]
        _assert_strict_object_schema(schema)


def _assert_strict_object_schema(schema: dict[str, Any]) -> None:
    defs = schema.get("$defs", {})
    nodes = [schema, *defs.values()]
    for node in nodes:
        if node.get("type") == "object":
            assert node.get("additionalProperties") is False
            props = set(node.get("properties", {}).keys())
            req = set(node.get("required", []))
            assert props == req, f"Missing required keys: {props - req}"
            for prop_schema in node.get("properties", {}).values():
                assert "default" not in prop_schema


@pytest.mark.asyncio
async def test_api_provider_includes_all_60_candidates_without_truncating_block() -> None:
    exam = _make_os_mock_exam()
    # Give every question a realistic ~55-token stem so 60 candidates exceed 2,400 tokens.
    verbose_questions = [
        q.model_copy(
            update={
                "stem": (
                    f"{q.stem} Consider how user programs, kernel subsystems, hardware interrupts, "
                    "virtual memory tables, scheduler queues, and protection rings interact under "
                    f"realistic multiprogramming workloads in scenario {q.number}."
                )
            }
        )
        for q in exam.questions
    ]
    verbose_exam = exam.model_copy(update={"questions": verbose_questions})

    llm = FakeLLM(
        [json.dumps({"matched_questions": [], "lecture_focus_notes": []})],
        provider_id="remote_openai",
    )
    review_chunks = [c.replace("# Chapter 2:", "# Review:") for c in _ch2_lecture_chunks()]
    await align_exam_to_lecture(
        verbose_exam,
        lecture_title="Operating-System Structures Review",
        chunks=review_chunks,
        llm_provider=llm,
    )
    assert len(llm.requests) == 1
    user_msg = llm.requests[0].messages[1].content
    missing = [q.question_id for q in verbose_questions if f"[{q.question_id}]" not in user_msg]
    assert missing == [], f"API candidate block truncated {len(missing)} questions: {missing[:5]}"


@pytest.mark.asyncio
async def test_fresh_upload_alignment_clears_unverified_target_objective_number() -> None:
    exam = _make_os_mock_exam()
    # During fresh upload (existing_objectives=None), LLM guesses target_objective_number=2
    # before objectives even exist; align_exam_to_lecture MUST discard that guess to None.
    llm = FakeLLM(
        [
            json.dumps(
                {
                    "matched_questions": [
                        {
                            "question_id": "q-057",
                            "target_objective_number": 2,
                            "target_topic": "POSIX API and system calls",
                            "teaching_emphasis": "Distinguish API wrappers from kernel system calls.",
                            "distractor_trap": "Confusing C library calls with direct traps.",
                        }
                    ],
                    "lecture_focus_notes": ["Emphasize API vs system call boundary."],
                }
            )
        ]
    )
    plan = await align_exam_to_lecture(
        exam,
        lecture_title="Chapter 2: Operating-System Structures",
        chunks=_ch2_lecture_chunks(),
        llm_provider=llm,
        existing_objectives=None,
    )
    assert plan.alignment_mode == "matched_questions"
    assert len(plan.matched_cues) == 1
    assert plan.matched_cues[0].question_id == "q-057"
    assert plan.matched_cues[0].target_objective_number is None


@pytest.mark.asyncio
async def test_exam_aligner_scales_caps_by_ctx_size_and_skips_zero_overlap_stage2() -> None:
    exam = _make_os_mock_exam()
    # Give every question overlap with Ch2 so all 60 score > 0
    overlapping_questions = [
        q.model_copy(update={"stem": f"{q.stem} kernel system calls memory variant {q.number}."})
        for q in exam.questions
    ]
    overlapping_exam = exam.model_copy(update={"questions": overlapping_questions})

    review_chunks = [c.replace("# Chapter 2:", "# Review:") for c in _ch2_lecture_chunks()]

    # 1. Remote openai_compatible with ctx_size=6144 uses small cap (<= 15 candidates)
    small_ctx_llm = FakeLLM(
        [json.dumps({"matched_questions": [], "lecture_focus_notes": []})],
        provider_id="openai_compatible",
    )
    await align_exam_to_lecture(
        overlapping_exam,
        lecture_title="Operating-System Structures Review",
        chunks=review_chunks,
        llm_provider=small_ctx_llm,
        ctx_size=6144,
    )
    assert len(small_ctx_llm.requests) == 1
    small_prompt = small_ctx_llm.requests[0].messages[1].content
    included_small = [q.question_id for q in overlapping_questions if f"[{q.question_id}]" in small_prompt]
    assert 1 <= len(included_small) <= LOCAL_ALIGNMENT_CANDIDATE_CAP

    # 2. Remote openai_compatible with ctx_size=16384 uses large cap (all 60 candidates)
    large_ctx_llm = FakeLLM(
        [json.dumps({"matched_questions": [], "lecture_focus_notes": []})],
        provider_id="openai_compatible",
    )
    await align_exam_to_lecture(
        overlapping_exam,
        lecture_title="Operating-System Structures Review",
        chunks=review_chunks,
        llm_provider=large_ctx_llm,
        ctx_size=16384,
    )
    assert len(large_ctx_llm.requests) == 1
    large_prompt = large_ctx_llm.requests[0].messages[1].content
    included_large = [q.question_id for q in overlapping_questions if f"[{q.question_id}]" in large_prompt]
    assert len(included_large) == 60

    # 3. Zero-overlap lecture (Greedy Algorithms vs 60-Q OS exam) skips Stage 2 even on remote ctx_size=16384
    greedy_chunks = [
        "# Greedy Algorithms\n\nActivity selection and **Huffman coding** use the **greedy choice property** and **optimal substructure**."
    ]
    zero_overlap_llm = FakeLLM([], provider_id="openai_compatible")
    plan = await align_exam_to_lecture(
        exam,
        lecture_title="Greedy Algorithms",
        chunks=greedy_chunks,
        llm_provider=zero_overlap_llm,
        ctx_size=16384,
    )
    assert len(zero_overlap_llm.requests) == 0
    assert plan.alignment_mode == "style_only"
    assert plan.matched_cues == []


@pytest.mark.asyncio
async def test_finalize_upload_alignment_parallelizes_style_quiz_generation_for_remote() -> None:
    from app.prep.exam_align_jobs import finalize_upload_alignment

    exam = _make_os_mock_exam()
    objectives = [
        enforce_objective_token_cap(
            ObjectiveChunk(
                number=i,
                slug=f"obj-topic-{i}",
                title=f"OS Topic {i}",
                concepts_md=f"Core concepts for topic {i}.",
                worked_example=f"Worked example {i}.",
                quiz_prompt=f"Draw concept {i}.",
                quiz_rubric=[f"Explains topic {i}"],
            )
        )
        for i in range(1, 5)
    ]

    class _ConcurrentQuizLLM(LLMProvider):
        def __init__(self, provider_id: str) -> None:
            self._provider_id = provider_id
            self.in_flight = 0
            self.peak_concurrency = 0

        @property
        def provider_id(self) -> str:
            return self._provider_id

        async def complete(
            self, request: LLMRequest, cancel_event: asyncio.Event | None = None
        ) -> LLMResponse:
            self.in_flight += 1
            self.peak_concurrency = max(self.peak_concurrency, self.in_flight)
            try:
                await asyncio.sleep(0.03)
                payload = {
                    "items": [
                        {
                            "format": "mcq",
                            "prompt": "Which statement is accurate?",
                            "options": [
                                {"label": "A", "text": "Option A"},
                                {"label": "B", "text": "Option B"},
                                {"label": "C", "text": "Option C"},
                                {"label": "D", "text": "Option D"},
                            ],
                            "correct_answer": "A",
                            "rubric": ["Identifies Option A"],
                            "explanation_hint": "Option A is correct.",
                        }
                    ]
                }
                return LLMResponse(text=json.dumps(payload), completion_tokens=80, model="stub")
            finally:
                self.in_flight -= 1

        def stream(
            self, request: LLMRequest, cancel_event: asyncio.Event | None = None
        ) -> AsyncIterator[LLMStreamChunk]:
            raise NotImplementedError

    remote_plan = ExamAlignmentPlan(
        exam_slug=exam.index.slug,
        exam_title=exam.index.title,
        alignment_mode="style_only",
        style_profile=exam.style_profile,
    )
    remote_llm = _ConcurrentQuizLLM("openai_compatible")
    alignment, _patched, _warnings = await finalize_upload_alignment(
        exam=exam,
        plan=remote_plan,
        objectives=objectives,
        llm_provider=remote_llm,
    )
    assert 2 <= remote_llm.peak_concurrency <= 3
    assert set(alignment.objective_quizzes.keys()) == {1, 2, 3, 4}
    for num in (1, 2, 3, 4):
        assert alignment.objective_quizzes[num][0].source == "exam_style_generated"

    local_plan = ExamAlignmentPlan(
        exam_slug=exam.index.slug,
        exam_title=exam.index.title,
        alignment_mode="style_only",
        style_profile=exam.style_profile,
    )
    local_llm = _ConcurrentQuizLLM("local_llama")
    local_alignment, _, _ = await finalize_upload_alignment(
        exam=exam,
        plan=local_plan,
        objectives=objectives,
        llm_provider=local_llm,
    )
    assert local_llm.peak_concurrency == 1
    assert set(local_alignment.objective_quizzes.keys()) == {1, 2, 3, 4}


@pytest.mark.asyncio
async def test_align_exam_applies_strict_chapter_scope_guard_on_single_exam() -> None:
    exam = _make_os_mock_exam()
    # Remove Chapter 1 questions and mark Chapter 1 excluded so Ch 1 must short-circuit with 0 LLM calls.
    no_ch1_questions = [q for q in exam.questions if "Chapter 1" not in q.section_hint]
    scoped_exam = exam.model_copy(
        update={
            "questions": no_ch1_questions,
            "style_profile": exam.style_profile.model_copy(
                update={"covered_chapters": [2, 3, 4, 5, 6], "excluded_chapters": [1]}
            ),
        }
    )

    # Case 2: Chapter 1 excluded -> 0 LLM calls, style_only, scope warning recorded
    zero_llm = FakeLLM([], provider_id="remote_openai")
    ch1_plan = await align_exam_to_lecture(
        scoped_exam,
        lecture_title="W-ch01",
        chunks=["# Chapter 1: Introduction\nInterrupts, traps, and process overview."],
        llm_provider=zero_llm,
    )
    assert ch1_plan.alignment_mode == "style_only"
    assert ch1_plan.matched_cues == []
    assert zero_llm.requests == []
    assert any("Chapter 1" in w for w in ch1_plan.warnings)

    # Case 1: Chapter 2 covered -> ONLY Chapter 2 candidates (q-057..q-060) sent to LLM
    ch2_llm = FakeLLM(
        [json.dumps({"matched_questions": [], "lecture_focus_notes": []})],
        provider_id="remote_openai",
    )
    await align_exam_to_lecture(
        scoped_exam,
        lecture_title="W-ch02",
        chunks=_ch2_lecture_chunks(),
        llm_provider=ch2_llm,
    )
    assert len(ch2_llm.requests) == 1
    user_msg = ch2_llm.requests[0].messages[1].content
    for qid in ("q-057", "q-058", "q-059", "q-060"):
        assert f"[{qid}]" in user_msg
    assert "[q-011]" not in user_msg
    assert "[q-033]" not in user_msg


@pytest.mark.asyncio
async def test_build_alignment_resolves_figure_urls_and_mixed_multi_exam_style() -> None:
    from app.vault.models import DiagramDescription

    exam = ExamDocument(
        index=ExamIndex(
            slug="exam-a",
            title="Exam A + Exam B",
            source_filename="a.pdf, b.pdf",
            source_hash="hash-a",
            question_count=3,
            diagram_count=1,
            has_answer_key=True,
            dominant_format="mixed",
            created_at="2026-12-30T00:00:00Z",
            updated_at="2026-12-30T00:00:00Z",
        ),
        style_profile=ExamStyleProfile(
            dominant_format="mixed",
            option_count=4,
            difficulty="applied",
            has_answer_key=True,
            style_summary="Mixed MCQ and short-answer exams",
        ),
        questions=[
            ExamQuestion(
                question_id="exam-a::q-001",
                number=1,
                question_type="mcq",
                stem="What is shown in the paging diagram?",
                options=_make_option_set("VPN", "Frame", "TLB", "Cache"),
                correct_answer="A",
                figure_refs=["fig-001.png"],
                source_exam_slug="exam-a",
            ),
            ExamQuestion(
                question_id="exam-a::q-002",
                number=2,
                question_type="mcq",
                stem="Which table maps VPN to PFN?",
                options=_make_option_set("Page table", "Inode", "PCB", "FAT"),
                correct_answer="A",
                source_exam_slug="exam-a",
            ),
            ExamQuestion(
                question_id="exam-b::q-001",
                number=3,
                question_type="short_answer",
                stem="Explain internal fragmentation.",
                source_exam_slug="exam-b",
            ),
        ],
        diagrams=[
            DiagramDescription(
                diagram_id="fig-001",
                filename="fig-001.png",
                page_number=1,
                caption="Two-level page table",
                status="vision_skipped",
            )
        ],
    )
    objectives = _make_ch2_objectives()[:2]
    plan = ExamAlignmentPlan(
        exam_slug="exam-a",
        exam_title="Exam A + Exam B",
        alignment_mode="matched_questions",
        style_profile=exam.style_profile,
        matched_cues=[
            MatchedExamCue(
                question_id="exam-a::q-001",
                target_objective_number=1,
                target_topic="Paging",
                teaching_emphasis="Read VPN from the figure.",
            )
        ],
    )
    style_resp = json.dumps(
        {
            "items": [
                {
                    "format": "mcq",
                    "prompt": "Which kernel design isolates drivers in user space?",
                    "options": [
                        {"label": "A", "text": "Microkernel"},
                        {"label": "B", "text": "Monolithic"},
                    ],
                    "correct_answer": "A",
                    "rubric": ["Names microkernel"],
                    "explanation_hint": "Microkernels run drivers as user servers.",
                }
            ]
        }
    )
    llm = FakeLLM([style_resp], provider_id="remote_openai")
    alignment = await build_lecture_exam_alignment(exam, plan, objectives, llm_provider=llm)

    obj1_item = alignment.objective_quizzes[1][0]
    assert obj1_item.source_exam_slug == "exam-a"
    assert obj1_item.figure_urls == ["/api/exams/exam-a/assets/fig-001.png"]
    assert obj1_item.figure_captions == ["Two-level page table"]

    # Uncovered Objective 2 uses resolve_effective_style_format ("mcq") rather than whiteboard fallback
    obj2_item = alignment.objective_quizzes[2][0]
    assert obj2_item.source == "exam_style_generated"
    assert obj2_item.format == "mcq"
    assert len(llm.requests) == 1
