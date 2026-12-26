# Phase 4 — Live Tutoring Engine, Streaming Beats & Branching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended & chosen below; do NOT load `executing-plans`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the context-budgeted Live Tutoring Engine (`3,500–4,500` active tokens with automatic `75%` Obsidian handoffs and `.jsonl` telemetry), incremental SSE beat streaming + `<100 ms` turn cancellation over `/ws/session/{session_id}`, a streaming browser TTS `AudioPlayer` queue (`Pause/Resume`, `0.75x–1.75x`, `Replay`, `Mute` fallback), and the dual-canvas `TutorView` + `LessonSidebar` workspace with side-topic branching, cursor-pointing text interruptions, 1-click saved handoff resume, and mid-session `en` ↔ `ar-EG` language switching while preserving 100% of Phase 1–3 tests.

**Architecture:** Four layered, independently testable tasks building directly on Phase 1's `ProviderRegistry`, Phase 2's `VaultManager` + `ObjectiveChunk`, and Phase 3's `sanitize_tutor_turn`, `WhiteboardLayoutEngine`, `pointerTracker`, and `sceneSerializer`: (1) backend `SessionOrchestrator` + `context_budget` (`<= 4,500` hard token cap, `<5 ms` deterministic `75%` handoff compaction to `<Vault>/AI-Tutor/sessions/*.md`, bilingual CS prompts, zero-LLM-call utterance intent classifier, and `.jsonl` telemetry); (2) `IncrementalBeatExtractor` + `TurnRunner` streaming individual `Beat` JSON objects from `LLMProvider.stream` directly into `TTSProvider.synthesize` with `<100 ms` `asyncio.Event` cancellation, exposed via `/api/sessions` REST + `/ws/session/{session_id}` WebSocket; (3) frontend `AudioPlayer` queue (`HTMLAudioElement` Blob playback + mute/offline reading-duration timer) and Zustand `sessionStore` (turn-ID fencing, draw-then-explain beat queue, idempotent dual-canvas branch sync, and `COMMITTED_BOARD_SYNC` reporting only drawn elements on interruption); and (4) `TutorView` + collapsible `LessonSidebar` + saved Obsidian handoff resume launcher integrated into `App.tsx` without disturbing the Phase 3 Whiteboard Sandbox.

**Tech Stack:**
- **Backend:** Python 3.12.16 (`D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`, `uv`), `fastapi==0.168.5` (Starlette WebSockets), `pydantic==2.14.4`, `PyYAML==6.0.5`, `pytest==9.2.0`, `pytest-asyncio` (zero new Python dependencies required).
- **Frontend:** Vite 8 + React 18.3 + TypeScript (`strict`) + `@excalidraw/excalidraw@^0.18.1` + Zustand 5 + Lucide React + Vitest 5 + Testing Library (zero new npm dependencies required).

**Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md` (Master Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`; UI Spec: `DESIGN.md`; Guardrails: `AGENTS.md`)

---

## Execution Mode & Executor Skills

### Chosen Execution Method: **`subagent-driven-development`**
- **Why SDD over Native (`executing-plans`) for Phase 4:**
  1. **Four high-state-density tasks across Python async streaming and React/Zustand/Excalidraw:** Incremental SSE JSON beat extraction, `<100 ms` concurrent WebSocket cancellation, browser `AudioPlayer` queue + turn-fenced beat playback, and dual-canvas branch stack restoration each carry subtle concurrency/state invariants that benefit from a fresh per-task context window and an independent spec + code-quality review gate before the next layer builds on them.
  2. **Permanent downstream contract for Phases 5, 6, and 7:** Phase 5 (`useVoiceTutor` barge-in) plugs directly into `AudioPlayer.stopAll()`, `sessionStore`'s interruption/committed-board sync, and `ws_session.py`'s `USER_VOICE_AUDIO` handler; Phase 6 (`QuizPanel`) extends `TutorView` mode banners and `START_QUIZ`/`SUBMIT_QUIZ`; Phase 7 (`reflector.py`) consumes Phase 4's `.jsonl` telemetry schema and session handoff files.
  3. **Native Windows PowerShell 5.1 tooling:** `subagent-driven-development/scripts/` provides native `.ps1` scripts (`sdd-workspace.ps1`, `task-brief.ps1`, `review-package.ps1`), whereas `executing-plans/scripts/` is POSIX bash-only.

### Coordinator vs. Per-Task Subagent Skills (Strict Scoping — Never Preload Subagent-Only Skills in Coordinator)

| Role | Timing | Skills (Exact Paths) | Cap / Rationale |
|---|---|---|---|
| **Coordinator** (Main Executor Session) | **Preload (2)** | `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | Governs SDD loop, ledger, brief/review packaging, and context hygiene (`plugin:rtk` hook is already active). |
| **Coordinator** | **On-Demand (3)** | `C:\Users\Ahmed\.gemini\config\skills\using-git-worktrees\SKILL.md` (Bootstrap)<br>`C:\Users\Ahmed\.gemini\config\skills\verification-before-completion\SKILL.md` (Final gate)<br>`C:\Users\Ahmed\.gemini\config\skills\finishing-a-development-branch\SKILL.md` (Finish) | Load ONLY at each lifecycle phase. NEVER preload `fastapi`, `test-driven-development`, `ponytail`, `executing-plans`, `brainstorming`, `writing-plans`, `prompt-master`, `interface-design`, `ui-ux-pro-max`, or `design-system` in coordinator context. |
| **Task 1 Implementer** (Session Models, Context Budgeter, Prompts & Orchestrator) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure Python domain/vault/budget logic; no FastAPI routes in Task 1. |
| **Task 2 Implementer** (Incremental Streaming `TurnRunner` & REST/WS Session API) | **Brief (4)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`D:\projects\local-ai-tutor\.agents\skills\fastapi\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Adds FastAPI `/api/sessions` routes, `/ws/session/{session_id}` WebSocket endpoint, and `main.py` lifespan wiring. |
| **Task 3 Implementer** (`AudioPlayer` Queue + WS & Dual-Canvas `sessionStore`) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure TypeScript audio playback queue, WebSocket client, and Zustand beat/branch state machine. |
| **Task 4 Implementer** (`TutorView`, `LessonSidebar`, Handoff Resume & `App.tsx`) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | `DESIGN.md` §1–§6 tokens and `TutorView` layout anatomy are baked into `Reference A`; do NOT load `interface-design`, `ui-ux-pro-max`, or `design-system`. |
| **All Subagents** | **On-Demand Only** | `C:\Users\Ahmed\.gemini\config\skills\systematic-debugging\SKILL.md` | Load ONLY after 2 unexpected test/build failures. |
| **Per-Task & Final Reviewers** | **Brief (1)** | `C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | SDD reviewer templates already carry the spec + quality rubric. |

### Recommended Antigravity Model & Effort Tiering (Coordinator MUST Specify `Model` Explicitly)

| Seat | Antigravity Model & Effort | Rationale |
|---|---|---|
| **Orchestrator / Coordinator (Outer SDD Session)** | **`Gemini Neon (Medium)`** — **Effort: Medium** *(alt: `Gemini Carbon (Medium)` or `Gemini Helium (High)`)* | Plan locks every schema, signature, wire message, and test; coordinator runs mechanical SDD dispatch, ledger updates, and review gating. Do NOT use `Orchestrator (Neon)` as outer SDD session (redundant nested orchestration). |
| **Task 1 Implementer** (Models, Budgeter, Prompts & Orchestrator) | **`Gemini Neon (Medium)`** | Deterministic token budgeting (`<= 4,500`), YAML handoff serialization, branch stack, and telemetry. |
| **Task 2 Implementer** (Incremental Beat Streamer, `<100 ms` Abort & WS API) | **`Gemini Neon (High)`** | Highest backend concurrency complexity: streaming brace-balanced beat extraction + concurrent WS read/cancel loop + TTS synthesis + graceful offline degradation. |
| **Task 3 Implementer** (`AudioPlayer` + Dual-Canvas `sessionStore`) | **`Gemini Neon (High)`** | Highest frontend state-machine complexity: turn-ID fencing, draw-then-explain beat queue, idempotent branch stack sync, and `COMMITTED_BOARD_SYNC` on interruption. |
| **Task 4 Implementer** (`TutorView`, `LessonSidebar` & `App.tsx` Wiring) | **`Gemini Neon (Medium)`** | React workspace UI, RTL/LTR caption formatting, saved handoff launcher, and zero-regression Sandbox preservation. |
| **Per-Task Reviewers** | **`Gemini Helium (High)`** *(Tasks 1, 4)* / **`Gemini Neon (Medium)`** *(Tasks 2, 3)* | Scales review rigor to Tasks 2 & 3's async streaming and state-machine risk. |
| **Fix-Loop Escalation (Rounds 4–5 only)** | **`Gemini Neon (High)`** | Only if an implementer stalls past round 3. |
| **Final Whole-Branch Reviewer** | **`Gemini Neon (High)`** *(or `Gemini Carbon (High)` / `Gemini Neon (XHigh)`)* | One fresh flagship review checking all 5 `Review Focus` invariants and cross-task contracts. |
| **Live Browser Verification** | `browser` subagent on **`flash`** | Verifies `http://localhost:5173` live session flow, beats, branching, language switch/resume, and Sandbox coexistence. |

---

## Global Constraints

- **Python interpreter & zero new packages:** Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` (Python 3.12.16, CPU-only `torch`). NEVER use system Python 3.14, NEVER install CUDA PyTorch, and install ZERO new Python or npm packages in Phase 4.
- **4 GB VRAM ceiling & live non-thinking rule:** Only `llama-server` (`http://127.0.0.1:8081`, `-ngl 99 -c 6144`) uses CUDA. Every live tutoring `LLMRequest` MUST pass `enable_thinking=False` (`chat_template_kwargs: {"enable_thinking": False}`) so live turns never stall on `<think>` chains.
- **Strict 3,500–4,500 active token budget & 75% automatic Obsidian handoff:** Assembled live prompts MUST NEVER exceed `4,500` estimated tokens (`app.prep.token_budget.estimate_tokens`). Crossing `75%` of budget (`>= 3,375` tokens), transitioning objectives, switching languages, or ending a session MUST atomically write a machine-resumable YAML-frontmatter Markdown handoff inside `<Vault>/AI-Tutor/sessions/` and compact dialogue deterministically (`<5 ms`, zero extra blocking LLM calls).
- **Obsidian Vault strict isolation:** Write session handoffs, saved `.excalidraw` boards, and `.jsonl` telemetry ONLY via `VaultManager` inside `<Vault>/AI-Tutor/{sessions,boards,telemetry}`. NEVER touch `.obsidian/`, `_agent/`, or any folder outside `<Vault>/AI-Tutor/`.
- **Whiteboard DSL & Excalidraw rules:** The LLM emits ONLY `TutorTurn` semantic DSL actions (`backend/app/models/dsl.py`), sanitized per-beat against live `canvas_stack`. Frontend drawing MUST go through `WhiteboardLayoutEngine` (`regenerateIds: false`, `customData: { semanticId, label, kind }`).
- **Zero regressions & secret safety:** All 40 offline backend tests and 35 frontend tests from Phases 1–3 MUST stay 100% green without churn (`App.tsx` defaults to `"whiteboard"` with `activeLesson === null` and 1 initial `/api/health` fetch; `PrepView.tsx` fetches only `/api/lectures` on mount). NEVER commit `backend/config.local.json`, `backend/.venv/`, `frontend/node_modules/`, `docs/lecs-test/`, `.agents/`, or `.serena/`. Always use allowlisted `git add <files>`.

---

## Host & Runtime Gotchas

- **Windows PowerShell 5.1:** Use `;` (NOT `&&` or `||`) and check `$LASTEXITCODE`. Use native SDD `.ps1` helpers under `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\`.
- **Worktree gitignored directories:** `.worktrees\phase-4-live-tutor` will NOT have `backend\.venv` or `frontend\node_modules`. Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` for backend commands, and run `npm --prefix frontend ci --silent` inside the worktree during Bootstrap.
- **Preserving Phase 1–3 Frontend Test Invariants (Verified in `ExcalidrawBoard.test.tsx`, `PrepView.test.tsx`, `sceneSerializer.test.ts`):**
  - `ExcalidrawBoard.test.tsx` & `sceneSerializer.test.ts` mount `<App />` with `activeView === "whiteboard"` and `activeLesson === null`, asserting **exactly 1** initial `fetch` (`/api/health`), `Test Draw` in the header, and the Phase 3 Sandbox bar (`Next Beat`, `Reset`, `Eq: Unicode | SVG`, `Save Board`).
  - `PrepView.test.tsx` line 475 clicks `Start Lesson (Egyptian Arabic)` and asserts `usePrepStore.getState().activeView === "whiteboard"` and `activeLesson !== null`, while its strict `fetch` mock rejects any mount fetch other than `GET /api/lectures`.
  - Therefore: keep `prepStore.startLesson` setting `activeLesson` + `activeView: "whiteboard"`, add a `"tutor"` option to `AppView` (`"whiteboard" | "prep" | "tutor"`), and render `<TutorView />` in `App.tsx` whenever `activeView === "tutor" || (activeView === "whiteboard" && activeLesson !== null)` (while clicking the `Whiteboard` tab clears `activeLesson: null` and sets `activeView: "whiteboard"` to return to Sandbox, and saved handoffs `GET /api/sessions` are fetched inside `TutorView.tsx` ONLY!).
- **`WhiteboardLayoutEngine` exact method contracts (Verified in `frontend/src/whiteboard/layoutEngine.ts`):**
  - `engine.getNodes()` returns `PlacedNode[]` (an array, NOT a `Map` — derive active canvas IDs via `engine.getNodes().map((n) => n.semanticId)`).
  - `engine.getBranchTitles()` returns `string[]` (active branch stack titles).
  - `engine.loadSnapshot({ elements, files })` already reconstructs `PlacedNode`s, table cell groups, `files`, and `zoneCursors` from a restored `.excalidraw` scene!
- **Starlette `TestClient` WebSocket concurrency in tests:** FastAPI/Starlette's synchronous `TestClient.websocket_connect` runs the ASGI app on a portal thread. To deterministically test mid-stream `CANCEL_TURN`, inject an async mock `LLMProvider` that yields Beat 1 chunks and then awaits an `asyncio.Event` (`release_beat_2`) before yielding Beat 2—allowing the test client to assert Beat 1 arrived, send `{"type": "CANCEL_TURN"}`, receive `TURN_CANCELLED`, and verify zero Beat 2 / TTS frames arrive!
- **jsdom `HTMLAudioElement` & `URL.createObjectURL`:** jsdom does not decode real WAV/MP3 audio or auto-fire `ended` on `HTMLAudioElement.play()`. Make `AudioPlayer` accept an injectable `audioFactory?: (src: string) => AudioLike` + `urlApi?: { createObjectURL; revokeObjectURL }` (defaulting to browser globals) and catch `play()` rejections gracefully by falling back to reading-duration timer pacing so both unit tests and autoplay-restricted browsers never hang!

---

## Review Focus

1. **Hard `4,500`-token prompt ceiling & `<5 ms` deterministic `75%` Obsidian handoff:** Oversized `learning-profile.md` (`> 400` tok), dense objective diagram notes, or 15+ back-and-forth dialogue turns MUST NEVER produce an assembled `LLMRequest` above `4,500` tokens, and crossing `>= 3,375` tokens (`75%`) MUST write a valid YAML-frontmatter Markdown handoff to `<Vault>/AI-Tutor/sessions/` and compact rolling history without making a blocking LLM call → pinned in **Task 1** (`test_prompt_never_exceeds_4500_tokens_and_triggers_75pct_handoff`).
2. **Incremental beat streaming before full turn finishes, graceful offline TTS fallback & `<100 ms` zero-leak `CANCEL_TURN`:** `TurnRunner` MUST emit Beat 1's `BEAT_ACTIONS` + `TTS_AUDIO_CHUNK` + `BEAT_DONE` while Beat 2 is still streaming from `LLMProvider.stream`; MUST degrade gracefully (still emitting `BEAT_ACTIONS` + `BEAT_DONE` + recoverable `ERROR`) if `TTSProvider.synthesize` raises `ModelNotInstalledError`/`ProviderUnavailableError`; and MUST abort active LLM + TTS work in `<100 ms` on `CANCEL_TURN` with zero leaked `BEAT_ACTIONS` or `TTS_AUDIO_CHUNK` frames afterward → pinned in **Task 2** (`test_ws_incremental_beat_streaming_and_instant_cancel_zero_leak`, `test_ws_tts_unavailable_degrades_to_visual_beats_without_crashing`).
3. **Un-started beat discard, turn-ID fencing & `COMMITTED_BOARD_SYNC` accuracy on interruption:** Interrupting while Beat 1 is drawn on screen and Beats 2–3 are queued in `sessionStore` MUST synchronously halt `AudioPlayer` (`stopAll`), discard Beats 2–3 so they never render on Excalidraw, ignore stale WebSocket frames carrying the cancelled `turn_id`, and send `COMMITTED_BOARD_SYNC` containing ONLY Beat 1's committed semantic IDs and visible board summary → pinned in **Task 3** (`test_interruption_halts_audio_discards_unstarted_beats_and_syncs_committed_board`).
4. **Idempotent Dual-Canvas Branch Stack restoration across DSL `close_branch` AND UI/phrase `RETURN_FROM_BRANCH`:** Entering a side branch (`open_branch`) and returning via `"I get it"` / `"فهمت"`, clicking `[Return to Main]`, or receiving a beat containing `close_branch` MUST never double-push or double-pop `WhiteboardLayoutEngine`'s branch stack and MUST restore the Main Canvas elements, semantic IDs, and files verbatim → pinned in **Task 1** (`test_orchestrator_branch_stack_and_bilingual_return_phrases`) and **Task 3** (`test_branch_open_and_close_idempotent_across_ws_event_and_beat_action`).
5. **1-click `en` ↔ `ar-EG` Language Switch & saved handoff board/step resume + zero Phase 1–3 regression:** `End & Switch Language` MUST save the `.excalidraw` board + YAML-frontmatter handoff inside `<Vault>/AI-Tutor/{boards,sessions}` and resume at the exact `current_objective_index` and `visual_step_index` in the target language with the board restored via `restoreBoardFromExcalidraw` + `engine.loadSnapshot`, while keeping all 40 offline backend + 35 frontend Phase 1–3 tests 100% green → pinned in **Task 2** (`test_end_and_switch_language_handoff_resume_roundtrip`) and **Task 4** (`TutorView.test.tsx`).

---

## File Structure

| File | Task | Responsibility |
|---|---|---|
| `backend/app/vault/manager.py` | 1 | Add `list_session_handoffs() -> list[str]` listing `*.md` files inside `<Vault>/AI-Tutor/sessions/` and export `dump_frontmatter` / `parse_frontmatter` helpers. |
| `backend/app/models/session.py` | 1 | Strict Pydantic v2 schemas for session state, `PointedContext` (`semantic_id` / `semanticId`), `DialogueTurn`, `BranchRecord`, `SessionHandoffMeta`, `SessionStateSnapshot`, REST payloads, and WS message envelopes. |
| `backend/app/session/__init__.py` | 1, 2 | Package exports for context budgeter, prompts, orchestrator, registry, and turn runner. |
| `backend/app/session/context_budget.py` | 1 | `3,500–4,500` live prompt budget assembler (`assemble_live_prompt`), slot token caps (`<= 400` profile, `<= 1,350` objective+diagrams, `<= 300` board, `<= 1,500` dialogue), `75%` handoff detector, and deterministic `<5 ms` dialogue compactor. |
| `backend/app/session/prompts.py` | 1 | Compact live tutor system prompt (`en` & `ar-EG` bilingual board rule), zero-LLM-call `classify_user_utterance`, and turn instruction builder (`agenda_and_first_step`, `next_visual_step`, `user_interruption`). |
| `backend/app/session/orchestrator.py` | 1 | Stateful `SessionOrchestrator` + `SessionRegistry` managing objective/visual-step progression, branch stack, committed board sync, YAML-frontmatter Obsidian handoffs, `.excalidraw` board snapshots, and `.jsonl` telemetry logging. |
| `backend/tests/test_context_budget.py` | 1 | Unit tests for `<= 4,500`-token hard cap, `75%` automatic Obsidian handoff, bilingual prompt rules, branch return-phrase detection, telemetry `.jsonl` events, and handoff round-trip resume. |
| `backend/app/models/dsl.py` | 2 | Export `sanitize_single_beat(raw_beat, *, beat_index, canvas_stack)` extracted from `sanitize_tutor_turn`'s per-beat loop (zero duplicate logic) so streaming beats and full turns sanitize identically. |
| `backend/app/session/turn_runner.py` | 2 | Brace-balanced `IncrementalBeatExtractor` (with `<think>` hold/strip + full-turn fallback) and `TurnRunner` streaming `BEAT_ACTIONS` → `TTSProvider.synthesize` (`TTS_AUDIO_CHUNK`) → `BEAT_DONE` with `<100 ms` `asyncio.Event` abort. |
| `backend/app/api/ws_session.py` | 2 | REST `/api/sessions` (`GET`, `POST`, `POST /resume`, `GET /{id}`) and WebSocket `/ws/session/{session_id}` handling all 10 client commands and emitting all server events concurrently with active turns. |
| `backend/app/main.py` | 2 | Initialize `app.state.session_registry` in `lifespan`, register `ws_session.router`, and close active session runners cleanly on shutdown. |
| `backend/tests/test_ws_session.py` | 2 | Integration tests for incremental beat + TTS streaming, mid-stream `CANCEL_TURN` zero-leak abort, graceful TTS offline degradation, `USER_VOICE_AUDIO` STT routing, `RETURN_FROM_BRANCH`, and `END_SESSION` language-switch resume. |
| `frontend/src/types/session.ts` | 3 | TypeScript mirrors of `backend/app/models/session.py`, `TutorPlaybackStatus`, `LessonTrackItem`, `ClientWsMessage`, and `ServerWsMessage`. |
| `frontend/src/api/session.ts` | 3 | Typed `fetch` wrappers (`listSessionHandoffs`, `createSession`, `resumeSession`, `fetchSession`) and `buildSessionWsUrl(sessionId)`. |
| `frontend/src/audio/audioPlayer.ts` | 3 | Streaming browser TTS playback queue (`HTMLAudioElement` Blob URLs + `0.75x–1.75x` `playbackRate`, `pause`/`resume`, `<10 ms` `stopAll`, `replayLastBeat`, and `muted`/offline reading-duration timer fallback). |
| `frontend/src/audio/audioPlayer.test.ts` | 3 | Vitest suite verifying sequential chunk playback, URL revocation, `playbackRate`, pause/resume, instant `stopAll`, `replayLastBeat`, and muted/autoplay-blocked timer fallback. |
| `frontend/src/state/sessionStore.ts` | 3 | Zustand live session store managing WebSocket lifecycle, turn-ID fencing, draw-then-explain beat queue, Excalidraw `WhiteboardLayoutEngine` sync, idempotent dual-canvas branch stack, interruptions + `COMMITTED_BOARD_SYNC`, objective transitions, and `switchLanguageAndResume`. |
| `frontend/src/state/sessionStore.test.ts` | 3 | Vitest suite with mock WebSocket + `WhiteboardLayoutEngine` verifying beat pacing, mid-queue interruption (`COMMITTED_BOARD_SYNC` excluding un-started beats), idempotent branch open/close restoration, and language-switch board restoration. |
| `frontend/src/state/prepStore.ts` | 4 | Extend `AppView = "whiteboard" | "prep" | "tutor"` and add `clearActiveLesson()` while keeping `startLesson` backward-compatible with `PrepView.test.tsx`. |
| `frontend/src/components/LessonSidebar.tsx` | 4 | Collapsible (`320px` ↔ `48px`) right sidebar: Status & Playback controls (`Pause/Resume`, `0.75x–1.75x`, `Mute`, `Replay`, `Redraw Simpler`), Lesson Track tree + bilingual RTL/LTR live caption + token meter, and bottom Text Fallback input. |
| `frontend/src/components/TutorView.tsx` | 4 | Full-viewport live tutoring workspace: Start/Resume Saved Handoff launcher (when no active session), Objective stepper + Language Switch/End bar, conditional Amber Branch / Objective-Complete Mode Banner, `<ExcalidrawBoard />` pointer wiring, and `<LessonSidebar />`. |
| `frontend/src/App.tsx` | 4 | Add `Live Tutor` Top Bar tab and render `<TutorView />` when `activeView === "tutor" || (activeView === "whiteboard" && activeLesson !== null)` while preserving Phase 3 Sandbox untouched when `activeView === "whiteboard" && activeLesson === null`. |
| `frontend/src/components/TutorView.test.tsx` | 4 | End-to-end Vitest walkthrough: resume/start session → agenda + 3 drawn beats → text interruption with pointer context → side branch banner + `[Return to Main]` Main Canvas restore → Objective Complete advance → `Switch Lang & Resume` (`en` → `ar-EG` RTL caption). |

---

## Pre-Execution Bootstrap (Coordinator Runs Before Task 1)

1. **Commit ONLY the Phase 4 plan file on `master` (baseline `e56c904`):**
   ```powershell
   git add docs/plans/2026-12-26-phase-4-live-tutoring-engine-plan.md; if ($LASTEXITCODE -eq 0) { git commit -m "docs: add phase 4 live tutoring engine plan" }
   ```
   *(NEVER `git add -A` or `git add .` — `.agents/`, `.serena/`, and `docs/lecs-test/` stay untracked.)*
2. **Create isolated worktree** via `using-git-worktrees`:
   ```powershell
   git worktree add .worktrees\phase-4-live-tutor -b phase-4-live-tutor
   ```
3. **Install worktree frontend packages** inside `.worktrees\phase-4-live-tutor` (zero new dependencies):
   ```powershell
   Set-Location .worktrees\phase-4-live-tutor\frontend; npm ci --silent
   ```
4. **Initialize SDD workspace & ledger:**
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\sdd-workspace.ps1" "docs/plans/2026-12-26-phase-4-live-tutoring-engine-plan.md"
   ```
   Create `<workspace>/progress.md` with `# SDD ledger — plan: docs/plans/2026-12-26-phase-4-live-tutoring-engine-plan.md`, run the pre-flight interface scan (`Task 1↔2`, `Task 2↔3`, `Task 3↔4`, `Task 1↔3`), and record the table in `<workspace>/progress.md`.

---

## Tasks

### Task 1: Session Schemas, `3,500–4,500` Context Budgeter, Bilingual Prompts & Session Orchestrator

**Files:**
- Modify: `backend/app/vault/manager.py:390-445`
- Create: `backend/app/models/session.py`
- Create: `backend/app/session/__init__.py`
- Create: `backend/app/session/context_budget.py`
- Create: `backend/app/session/prompts.py`
- Create: `backend/app/session/orchestrator.py`
- Test: `backend/tests/test_context_budget.py`

**Interfaces:**
- Consumes: `VaultManager` (`read_lecture_detail`, `read_learning_profile`, `write_session_handoff`, `read_session_handoff`, `write_board`, `read_board`, `append_telemetry_event`, `read_telemetry_events`) from `backend/app/vault/manager.py`; `ObjectiveChunk`, `ObjectiveSummary`, `DiagramDescription` from `backend/app/vault/models.py`; `Beat`, `OpenBranchAction`, `CloseBranchAction`, `ReplaceSimplifiedAction`, `AddNodeAction`, `AddTableAction`, `DSL_SYSTEM_PROMPT` from `backend/app/models/dsl.py`; `estimate_tokens` from `backend/app/prep/token_budget.py`; `ChatMessage` from `backend/app/providers/base.py`.
- Produces:
  - `backend/app/vault/manager.py`: `dump_frontmatter(data: dict[str, Any], body: str) -> str`, `parse_frontmatter(text: str) -> tuple[dict[str, Any], str]`, `VaultManager.list_session_handoffs(self) -> list[str]`.
  - `backend/app/models/session.py`: `SessionLanguage`, `SessionMode`, `InterruptionTrigger`, `HandoffReason`, `PointedContext` (accepting both `semantic_id` and `semanticId` via `AliasChoices` + `populate_by_name=True`), `DialogueTurn`, `BranchRecord`, `SessionHandoffMeta`, `SessionStateSnapshot`, `CreateSessionRequest`, `ResumeSessionRequest`.
  - `backend/app/session/context_budget.py`: `MIN_TARGET_BUDGET_TOKENS = 3500`, `MAX_ACTIVE_PROMPT_TOKENS = 4500`, `HANDOFF_THRESHOLD_RATIO = 0.75`, `MAX_ROLLING_TURNS = 8`, `PromptBudgetReport`, `assemble_live_prompt(...) -> PromptBudgetReport`, `compact_dialogue_deterministically(...) -> str`.
  - `backend/app/session/prompts.py`: `classify_user_utterance(...) -> InterruptionTrigger`, `build_live_system_prompt(language: SessionLanguage) -> str`, `build_turn_instruction(...) -> str`.
  - `backend/app/session/orchestrator.py`: `PreparedTurnContext`, `SessionOrchestrator`, `SessionRegistry`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_context_budget.py`**

Cover all 4 test groups against a `tmp_path` mock Obsidian vault seeded with a 2-objective CS lecture (`os-paging`: Objective 1 has 2 `visual_sequence` steps + 1 grounded diagram; Objective 2 has 1 `visual_sequence` step):
1. `test_prompt_never_exceeds_4500_tokens_and_triggers_75pct_handoff`:
   - Seeds `learning-profile.md` with an oversized `900`-token markdown file, an `1,180`-token `ObjectiveChunk` + `400`-token diagram description, a `290`-token `board_summary` + `PointedContext(semantic_id="pt_r1_c0", label="Page Table Row 2", kind="table_cell")`, and 14 verbose `DialogueTurn`s totaling `> 2,800` tokens.
   - Asserts `assemble_live_prompt(...)` caps `profile_tokens <= 400`, `objective_tokens <= 1350`, `board_tokens <= 300`, `total_tokens <= 4500`, and flags `should_handoff is True` once pre-trim active tokens reach `>= 3375` (`75%` of `4500`).
   - Calling `orchestrator.prepare_user_turn("Why is frame 5 valid?", pointed_element=...)` when over the `75%` threshold automatically writes a YAML-frontmatter Markdown file inside `<Vault>/AI-Tutor/sessions/*.md`, compacts rolling dialogue to `<= 2` recent turns + `compressed_summary` (`<= 350` tokens), logs a `"handoff_written"` event to `<Vault>/AI-Tutor/telemetry/<session_id>.jsonl`, and keeps `prepared.budget_report.total_tokens <= 4500`.
2. `test_bilingual_system_prompt_and_utterance_intent_classifier`:
   - `build_live_system_prompt("ar-EG")` requires natural Egyptian Arabic in `speech_text` while keeping CS terms, identifiers, code, and equations in English on the whiteboard; `build_live_system_prompt("en")` requires concise English speech and `<= 650` tokens.
   - `classify_user_utterance("فهمت تمام", in_branch=True)` and `classify_user_utterance("Okay I get it now", in_branch=True)` return `"return_from_branch"`; when `in_branch=False`, `"I get it"` returns `"general_question"`.
   - `"Can you redraw that simpler?"` / `"ممكن تبسط الرسمة؟"` returns `"redraw_simpler"`; `"Wait, what does this arrow mean?"` with `pointed_element` returns `"confusion"`.
3. `test_orchestrator_branch_stack_and_bilingual_return_phrases`:
   - Commits Beat 1 on Main Canvas (`add_node` `"va"`, `add_table` `"pt"`), syncs `board_summary="Nodes: VA (va)"`.
   - Commits a beat containing `open_branch(title="External Fragmentation")` + `add_node` `"frag_1"`: asserts `snapshot.mode == "branch"`, `snapshot.active_branch.title == "External Fragmentation"`, `snapshot.active_canvas_ids == ["frag_1"]`, and `"branch_opened"` logged in telemetry `.jsonl`.
   - Sends `prepare_user_turn("فهمت", pointed_element=None)`: asserts `prepared.immediate_branch_closed` is returned, `snapshot.mode == "main"`, `snapshot.active_branch is None`, `snapshot.active_canvas_ids == ["pt", "va"]` (Main Canvas IDs & `board_summary` restored verbatim!), and `"branch_closed"` with `duration_s >= 0` logged in telemetry `.jsonl`.
4. `test_objective_progression_board_snapshot_and_handoff_resume`:
   - Steps Objective 1 through `prepare_start_objective()` -> `finalize_committed_turn` -> `prepare_next_beat()` -> `finalize_committed_turn` until `visual_step_index == total_visual_steps` (`mode == "objective_complete"`), while confirming empty `committed_beats=[]` (cancelled turn) does NOT advance `visual_step_index`.
   - Advancing to Objective 2 (`prepare_start_objective(objective_index=1, board_scene={"type": "excalidraw", ...})`) marks Objective 1 in `completed_objective_numbers`, saves the `.excalidraw` board in `<Vault>/AI-Tutor/boards/`, writes an `objective_transition` handoff, and resets `active_canvas_ids` for Objective 2.
   - Calling `registry.resume_from_handoff(handoff.handoff_filename, override_language="ar-EG")` restores `current_objective_index`, `completed_objective_numbers`, `visual_step_index`, `compressed_summary`, `restored_board_scene`, and `language == "ar-EG"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_context_budget.py -q`
Expected: FAIL (`ModuleNotFoundError: No module named 'app.models.session'`).

- [ ] **Step 3: Extend `VaultManager` and implement `models/session.py`, `context_budget.py`, `prompts.py`, and `orchestrator.py`**

- In `backend/app/vault/manager.py`:
  - Expose module-level `dump_frontmatter` and `parse_frontmatter` aliases to `_dump_frontmatter` / `_parse_frontmatter`.
  - Add `list_session_handoffs(self) -> list[str]` returning `sorted((p.name for p in self._safe_path("sessions").glob("*.md") if p.is_file()), reverse=True)` (returning `[]` if `sessions/` does not exist yet).
- In `backend/app/models/session.py`:
  - Define strict Pydantic v2 models listed in Interfaces above. On `PointedContext`, use `model_config = ConfigDict(populate_by_name=True, extra="ignore")` and `semantic_id: str = Field(validation_alias=AliasChoices("semantic_id", "semanticId"))` so both snake_case and camelCase pointer payloads validate seamlessly.
- In `backend/app/session/context_budget.py`:
  - Use `estimate_tokens` from `app.prep.token_budget`.
  - Trim `learning_profile_md` to `<= 400` tokens, current `ObjectiveChunk` + only diagrams referenced in `objective.diagram_refs` to `<= 1350` tokens, and `board_summary` + formatted `[Student is pointing at: "<label>" (id=<semantic_id>, kind=<kind>)]` line to `<= 300` tokens.
  - Compute `pre_trim_total` including `compressed_summary` + `rolling_turns[-MAX_ROLLING_TURNS:]` + `turn_instruction`; set `should_handoff = pre_trim_total >= int(budget_max * handoff_ratio)`.
  - Evict oldest rolling turns one-by-one (and trim `compressed_summary` if needed) until `total_tokens <= budget_max` (`4500`) is strictly satisfied.
  - Implement `compact_dialogue_deterministically` producing a `<= 350`-token bulleted Markdown digest of prior summary, evicted Q&A pairs, and closed branch notes in `<5 ms` with zero LLM calls.
- In `backend/app/session/prompts.py`:
  - Build `build_live_system_prompt(language)` embedding `DSL_SYSTEM_PROMPT` + concise live-instructor persona + language rule (`en` vs `ar-EG` keeping CS code/equations/terms in English on the board) inside `<= 650` tokens.
  - Implement deterministic `classify_user_utterance` (`return_from_branch` ONLY when `in_branch=True` and text matches return phrases in English/Arabic; `redraw_simpler`; `branch_request`; `confusion`; `general_question`) and `build_turn_instruction` telling Qwen 3.5 4B which existing canvas IDs are already on the board (so it connects/highlights/annotates them instead of re-adding duplicate IDs).
- In `backend/app/session/orchestrator.py`:
  - Implement `SessionOrchestrator` and `SessionRegistry(settings_store)` tracking session ID (`YYYY-MM-DD-<slug_short>-<uuid6>`), active objective, `visual_step_index` (advancing only on `finalize_committed_turn` when `len(committed_beats) > 0`), single-level or nested `branch_stack: list[BranchRecord]`, automatic `75%` and transition handoffs (`dump_frontmatter(meta.model_dump(mode="json"), markdown_notes)` via `VaultManager.write_session_handoff`), `.excalidraw` board persistence via `VaultManager.write_board`, and `.jsonl` telemetry events (`session_started`, `interruption`, `branch_opened`, `branch_closed`, `handoff_written`, `objective_completed`, `session_ended`).

- [ ] **Step 4: Run backend tests to verify pass and zero regressions**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q`
Expected: PASS (44+ offline tests, 0 failures).

- [ ] **Step 5: Commit**

```powershell
git add backend/app/vault/manager.py backend/app/models/session.py backend/app/session/__init__.py backend/app/session/context_budget.py backend/app/session/prompts.py backend/app/session/orchestrator.py backend/tests/test_context_budget.py; if ($LASTEXITCODE -eq 0) { git commit -m "feat(session): add context budget manager, bilingual prompts, handoffs, and orchestrator" }
```

---

### Task 2: Incremental Streaming Beat Extractor, `<100 ms` Turn Cancellation & Session REST/WebSocket API

**Files:**
- Modify: `backend/app/models/dsl.py:550-730`
- Modify: `backend/app/session/__init__.py`
- Create: `backend/app/session/turn_runner.py`
- Create: `backend/app/api/ws_session.py`
- Modify: `backend/app/main.py:1-49`
- Test: `backend/tests/test_ws_session.py`

**Interfaces:**
- Consumes: Task 1 (`SessionOrchestrator`, `SessionRegistry`, `PreparedTurnContext`, `PointedContext`, `CreateSessionRequest`, `ResumeSessionRequest`, `SessionHandoffMeta`, `SessionStateSnapshot`); `ProviderRegistry` (`get_llm`, `get_tts`, `get_stt`), `LLMRequest`, `ProviderCancelledError`, `ProviderUnavailableError`, `ModelNotInstalledError` from `backend/app/providers/`; `Beat`, `TutorTurn`, `get_tutor_turn_json_schema`, `sanitize_tutor_turn` from `backend/app/models/dsl.py`.
- Produces:
  - `backend/app/models/dsl.py`: `sanitize_single_beat(raw_beat: Any, *, beat_index: int, canvas_stack: list[set[str]]) -> tuple[Beat | None, list[str], int, bool]` (shared by `sanitize_tutor_turn` and streaming `IncrementalBeatExtractor`).
  - `backend/app/session/turn_runner.py`: `IncrementalBeatExtractor`, `TurnEventEmitter` (`Callable[[dict[str, Any]], Awaitable[None]]`), `TurnRunner` (`start_turn(...)`, `cancel_active_turn() -> bool`, `wait_current_turn()`, `aclose()`).
  - `backend/app/api/ws_session.py`: `router` exposing `GET /api/sessions`, `POST /api/sessions`, `POST /api/sessions/resume`, `GET /api/sessions/{session_id}`, and WebSocket `/ws/session/{session_id}`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_ws_session.py`**

Cover all 5 integration scenarios using `TestClient(app)` with isolated `SettingsStore`, `tmp_path` Obsidian vault, and fake async `LLMProvider` / `TTSProvider` / `STTProvider`:
1. `test_ws_incremental_beat_streaming_and_instant_cancel_zero_leak`:
   - Fake `LLMProvider.stream` yields SSE JSON token fragments for Beat 1 (`{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Virtual address splits into VPN and offset.","pause_ms":400,"actions":[{"type":"add_node","id":"va","kind":"box","label":"VA"}]}]`) and then awaits an `asyncio.Event` (`hold_beat_2`) before yielding `,{"beat_id":"b2",...}]}`!
   - Client connects to `/ws/session/{session_id}`, receives `SESSION_STATE`, sends `{"type": "START_OBJECTIVE"}`, and immediately receives `TURN_STARTED` -> `BEAT_ACTIONS` (`b1`) -> `TTS_AUDIO_CHUNK` (`b1`, base64 WAV) -> `BEAT_DONE` (`b1`) **while `hold_beat_2` is STILL unset** (proving Beat 1 draws and speaks before the full `TutorTurn` finishes streaming!).
   - Client sends `{"type": "CANCEL_TURN"}`; asserts `TURN_CANCELLED` arrives in `< 0.2s`, `cancel_event.is_set() is True`, and **zero** Beat 2 `BEAT_ACTIONS` or `TTS_AUDIO_CHUNK` messages ever arrive after cancellation.
2. `test_ws_tts_unavailable_degrades_to_visual_beats_without_crashing`:
   - Fake `TTSProvider.synthesize` raises `ModelNotInstalledError("Piper voice missing")`.
   - Sending `START_OBJECTIVE` still delivers `BEAT_ACTIONS`, a single recoverable `ERROR` (`code == "tts_unavailable"`, `recoverable is True`), `BEAT_DONE`, and `TURN_DONE` without closing the WebSocket.
3. `test_ws_fenced_or_repaired_json_falls_back_to_whole_turn_sanitizer_and_strips_think`:
   - Fake `LLMProvider.stream` emits `<think>hidden draft</think>\n\`\`\`json\n{"topic":"Paging","beats":[{"beat_id":"b1","speech_text":"Clean beat.","actions":[{"type":"add_node","id":"n1","kind":"box","label":"N1",},],}]}\n\`\`\`` (trailing commas + `<think>`).
   - Asserts no `<think>` text leaks, Beat 1 is emitted cleanly via repair/fallback, and `TURN_DONE` completes.
4. `test_ws_user_text_pointer_voice_stt_and_branch_return`:
   - Sends `COMMITTED_BOARD_SYNC` (`active_canvas_ids=["va"]`, `board_summary="Nodes: VA (va)"`), then `USER_TEXT` with `pointed_element={"semanticId": "va", "label": "VA", "kind": "box"}`; asserts captured `LLMRequest` has `enable_thinking is False` and includes `[Student is pointing at: "VA" (id=va, kind=box)]`.
   - Sends `USER_VOICE_AUDIO` with base64 WAV; asserts `STTProvider.transcribe` is called with `language=session.language` and triggers the tutor reply (and when `STTProvider` raises `ModelNotInstalledError` for `ar-EG`, emits recoverable `ERROR` with `code="stt_not_installed"`).
   - When inside an open branch, sending `{"type": "RETURN_FROM_BRANCH"}` immediately emits `BRANCH_CLOSED` + `SESSION_STATE` restoring `active_canvas_ids == ["va"]`.
5. `test_end_and_switch_language_handoff_resume_roundtrip`:
   - Sends `{"type": "END_SESSION", "switch_to_language": "ar-EG", "board_scene": {"type": "excalidraw", "version": 2, "source": "local-ai-tutor", "elements": [{"id": "va", "type": "rectangle"}], "appState": {}, "files": {}}}`.
   - Receives `HANDOFF_WRITTEN` (`switch_to_language == "ar-EG"`), confirms `GET /api/sessions` lists the handoff, and calls `POST /api/sessions/resume` (`{"handoff_filename": ..., "override_language": "ar-EG"}`), verifying the new session snapshot has `language == "ar-EG"` and `restored_board_scene["elements"][0]["id"] == "va"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_ws_session.py -q`
Expected: FAIL (`ModuleNotFoundError: No module named 'app.session.turn_runner'`).

- [ ] **Step 3: Extract `sanitize_single_beat` in `dsl.py` and implement `turn_runner.py`, `ws_session.py`, and `main.py` wiring**

- In `backend/app/models/dsl.py`:
  - Refactor the inner per-beat sanitization body of `sanitize_tutor_turn` into `sanitize_single_beat(raw_beat: Any, *, beat_index: int, canvas_stack: list[set[str]]) -> tuple[Beat | None, list[str], int, bool]` (`(beat, warnings, dropped_actions, had_think_leak)`), called by both `sanitize_tutor_turn` and `IncrementalBeatExtractor`.
- In `backend/app/session/turn_runner.py`:
  - Implement `IncrementalBeatExtractor(existing_ids, branch_depth)`:
    - `feed(chunk_text: str) -> list[Beat]`: strips complete `<think>...</think>` blocks and holds text while an unclosed `<think>` tag is open; scans past `"beats"` `[` opener; tracks JSON string literal state (`"`, `\"`) and `{...}` brace depth to slice each complete beat JSON object as soon as its closing `}` arrives; parses via `json.loads` (falling back to `repair_json_text`) and validates via `sanitize_single_beat` against its live `canvas_stack`.
    - `finalize() -> list[Beat]`: if `emitted_count == 0` and buffered raw text is non-empty, runs full `sanitize_tutor_turn` so fenced/repaired JSON still succeeds.
  - Implement `TurnRunner`:
    - Holds `active_task: asyncio.Task | None`, `cancel_event: asyncio.Event | None`, and `active_turn_id: str | None`.
    - `cancel_active_turn()` sets `cancel_event.set()`, cancels `active_task`, awaits completion cleanly, and emits `{"type": "TURN_CANCELLED", "turn_id": turn_id}` once.
    - Inside `_run_turn`: sends `LLMRequest(messages=prepared.messages, max_tokens=900, temperature=0.2, enable_thinking=False, response_format=...)` (`json_schema` for `local_llama`; automatic one-time retry with `response_format=None` if an `openai_compatible` provider returns HTTP 400 before emitting chunks).
    - For each extracted `Beat` (checking `not cancel_event.is_set()` before every emit):
      1. Calls `orchestrator.record_committed_beat(beat)`; emits `BRANCH_OPENED` / `BRANCH_CLOSED` if triggered.
      2. Emits `BEAT_ACTIONS`.
      3. Calls `tts.synthesize(beat.speech_text, language=orchestrator.language, cancel_event=cancel_event)`; base64-encodes `audio_bytes` and emits `TTS_AUDIO_CHUNK` (catching `ModelNotInstalledError` / `ProviderUnavailableError` once per turn into a recoverable `ERROR` with `code="tts_unavailable"`).
      4. Emits `BEAT_DONE`.
    - On stream completion (if not cancelled): calls `objective_complete = orchestrator.finalize_committed_turn(prepared, committed_beats)` and emits `TURN_DONE` + updated `SESSION_STATE`.
- In `backend/app/api/ws_session.py` & `backend/app/main.py`:
  - Wire `app.state.session_registry = SessionRegistry(store)` in `main.py` lifespan (calling `await app.state.session_registry.aclose()` on shutdown) and include `ws_session_router`.
  - Expose REST `/api/sessions` (`GET`, `POST`, `POST /resume`, `GET /{session_id}`) mapping `VaultNotConfiguredError` / `VaultPathEscapeError` -> `400` and `VaultNotFoundError` -> `404`.
  - Expose `@router.websocket("/ws/session/{session_id}")`: serialize socket writes with an `asyncio.Lock`, run the incoming `websocket.receive_json()` loop concurrently while `TurnRunner` streams in a background task so `CANCEL_TURN`, `COMMITTED_BOARD_SYNC`, `RETURN_FROM_BRANCH`, `USER_TEXT`, `USER_VOICE_AUDIO`, `START_QUIZ`, `SUBMIT_QUIZ`, and `END_SESSION` execute immediately without blocking on in-flight LLM generation, and always `await turn_runner.aclose()` in `finally:`.

- [ ] **Step 4: Run full offline backend test suite**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q`
Expected: PASS (49+ offline tests, 0 failures).

- [ ] **Step 5: Commit**

```powershell
git add backend/app/models/dsl.py backend/app/session/__init__.py backend/app/session/turn_runner.py backend/app/api/ws_session.py backend/app/main.py backend/tests/test_ws_session.py; if ($LASTEXITCODE -eq 0) { git commit -m "feat(session): add incremental beat streaming, <100ms turn abort, and session WS API" }
```

---

### Task 3: Frontend Session Types, Streaming `AudioPlayer` Queue & Dual-Canvas `sessionStore`

**Files:**
- Create: `frontend/src/types/session.ts`
- Create: `frontend/src/api/session.ts`
- Create: `frontend/src/audio/audioPlayer.ts`
- Create: `frontend/src/state/sessionStore.ts`
- Test: `frontend/src/audio/audioPlayer.test.ts`
- Test: `frontend/src/state/sessionStore.test.ts`

**Interfaces:**
- Consumes: Task 2 REST & WebSocket wire contracts (`/api/sessions`, `/ws/session/{session_id}`); `Beat`, `WhiteboardAction` from `frontend/src/types/dsl.ts`; `ObjectiveSummary` from `frontend/src/types/prep.ts`; `WhiteboardLayoutEngine`, `scrollIfOutsideViewport` from `frontend/src/whiteboard/layoutEngine.ts`; `PointedElement`, `getVisibleBoardSummary` from `frontend/src/whiteboard/pointerTracker.ts`; `serializeBoardToExcalidraw`, `restoreBoardFromExcalidraw` from `frontend/src/whiteboard/sceneSerializer.ts`; `saveBoard` from `frontend/src/api/boards.ts`.
- Produces:
  - `frontend/src/types/session.ts`: `SessionLanguage`, `SessionMode`, `TutorPlaybackStatus` (`"idle" | "thinking" | "speaking" | "paused" | "listening" | "error"`), `PlaybackSpeed` (`0.75 | 1 | 1.25 | 1.5 | 1.75`), `BranchRecord`, `SessionHandoffMeta`, `SessionStateSnapshot`, `LessonTrackItem`, `ClientWsMessage`, `ServerWsMessage`.
  - `frontend/src/api/session.ts`: `listSessionHandoffs`, `createSession`, `resumeSession`, `fetchSession`, `buildSessionWsUrl`.
  - `frontend/src/audio/audioPlayer.ts`: `AudioChunkInput`, `AudioLike`, `AudioPlayerOptions`, `estimateReadingDurationMs(text: string, rate: number): number`, `class TutorAudioPlayer` (`enqueueChunk`, `playBeatSpeech`, `replayLastBeat`, `pause`, `resume`, `stopAll`, `setPlaybackRate`, `getPlaybackRate`, `setMuted`, `isMuted`, `hasReplayableBeat`).
  - `frontend/src/state/sessionStore.ts`: `useSessionStore` (and `createSessionStore` factory for isolated unit tests with injected `WebSocket` / `TutorAudioPlayer`).

- [ ] **Step 1: Write failing tests in `audioPlayer.test.ts` and `sessionStore.test.ts`**

1. In `frontend/src/audio/audioPlayer.test.ts`:
   - Plays two enqueued base64 audio chunks for a beat sequentially at `playbackRate = 1.25`, revoking every created `blob:` URL on `ended` and caching the beat so `replayLastBeat()` replays cleanly without new network requests.
   - `pause()` pauses the active `AudioLike` element (or freezes remaining reading-timer ms) and `resume()` continues to completion.
   - `stopAll()` immediately pauses and resets the active audio element, revokes active + queued `blob:` URLs, clears timers, and resolves pending `playBeatSpeech` with `{ aborted: true }` in `< 10 ms`.
   - When `muted === true` OR when `beatDone` arrives with 0 audio chunks (TTS offline) OR when `audio.play()` rejects (autoplay blocked), `playBeatSpeech` falls back cleanly to `estimateReadingDurationMs` scaled by `playbackRate` without throwing or hanging.
2. In `frontend/src/state/sessionStore.test.ts`:
   - Connects to mock WebSocket, receives `SESSION_STATE`, runs `startObjective()`, applies Beat 1 to `WhiteboardLayoutEngine` + mock `ExcalidrawImperativeAPI`, plays Beat 1 speech, and when `TURN_DONE` (`objective_complete: false`) finishes while unpaused, auto-sends `{"type": "NEXT_BEAT"}` (and does NOT auto-send `NEXT_BEAT` while `isPaused === true`).
   - **Mid-turn interruption & `COMMITTED_BOARD_SYNC`:** Server streams `TURN_STARTED("t1")` + `BEAT_ACTIONS` for `b1`, `b2`, and `b3`. While `b1` is speaking (already drawn on Excalidraw, `b2` and `b3` still queued), calling `interruptAndSendText("Wait, explain this row")` with `pointedElement = { semanticId: "pt_r1_c0", label: "Page Table Row 2", kind: "table_cell" }`:
     - Calls `audioPlayer.stopAll()` immediately.
     - Never draws `b2` or `b3` onto Excalidraw.
     - Ignores any late `TTS_AUDIO_CHUNK` or `BEAT_ACTIONS` arriving afterward with stale `turn_id: "t1"`.
     - Sends `CANCEL_TURN`, followed by `COMMITTED_BOARD_SYNC` whose `active_canvas_ids` contains ONLY `b1`'s IDs (not `b2`/`b3`) and whose `board_summary` contains `[Pointing at: "Page Table Row 2" (pt_r1_c0)]`, followed by `USER_TEXT`.
   - **Idempotent Dual-Canvas Branch Stack:** Applying a beat containing `open_branch("Fragmentation")` + 1 branch node snapshots Main Canvas; when server later emits BOTH a beat with `close_branch` AND a `BRANCH_CLOSED` WS message (or when `returnFromBranch()` is clicked directly), `engine.getBranchTitles()` returns `[]` (no double-pop) and Main Canvas elements restore verbatim!
   - **Language switch & resume:** `switchLanguageAndResume("ar-EG")` sends `END_SESSION` with serialized `.excalidraw` `board_scene`, receives `HANDOFF_WRITTEN`, calls `POST /api/sessions/resume` with `override_language: "ar-EG"`, opens the new WebSocket, and restores the saved board onto Excalidraw + `engine.loadSnapshot`.

- [ ] **Step 2: Run new tests to verify they fail**

Run: `Set-Location frontend; npx vitest run src/audio/audioPlayer.test.ts src/state/sessionStore.test.ts --reporter=dot`
Expected: FAIL (modules do not exist yet).

- [ ] **Step 3: Implement `types/session.ts`, `api/session.ts`, `audio/audioPlayer.ts`, and `state/sessionStore.ts`**

- `frontend/src/types/session.ts` & `frontend/src/api/session.ts`: implement exact types and fetch/WS helpers (`Reference A` status/mode conventions).
- `frontend/src/audio/audioPlayer.ts`:
  - Decode base64 audio to `Uint8Array` -> `Blob` -> `urlApi.createObjectURL(blob)` (always revoking every created URL in `finally` / `stopAll`).
  - Support streaming arrival: `playBeatSpeech(beatId, speechText, pauseMs)` plays chunks already enqueued for `beatId` and awaits additional chunks until `markBeatAudioComplete(beatId)` is signaled on `BEAT_DONE`; if 0 chunks arrived (or `muted` is true), runs a pause-aware timer for `estimateReadingDurationMs(speechText, playbackRate)`, followed by `pauseMs / playbackRate`.
  - Cache the most recent completed beat's `{ speechText, pauseMs, chunks: Array<{ bytes: Uint8Array; mediaType: string }> }` so `replayLastBeat()` reconstructs fresh Blob URLs and plays immediately.
- `frontend/src/state/sessionStore.ts`:
  - Bind `attachBoardApi(api: ExcalidrawImperativeAPI | null)` and `engine: WhiteboardLayoutEngine` (keeping `engine.setEquationMode` synced).
  - Fence all incoming turn messages by `activeTurnId` + monotonic `cancelFence` counter.
  - Keep `lessonTrack: LessonTrackItem[]` bounded and scannable (recording objective headers, committed beat captions, student questions, branch open/close markers, and handoff notices).
  - Implement idempotent branch sync helper: before applying `BRANCH_OPENED`, check `engine.getBranchTitles().at(-1) !== branch.title`; before applying `BRANCH_CLOSED`, check `engine.getBranchTitles().length > 0` — preventing double push/pop whether triggered by DSL beat action or `RETURN_FROM_BRANCH`.
  - Implement `startNewSession(slug, language)`, `resumeFromHandoff(handoffFilename, overrideLanguage?)`, `startObjective(objectiveIndex?)`, `advanceToNextObjective()`, `interruptAndSendText(text)`, `requestRedrawSimpler()`, `returnFromBranch()`, `togglePause()`, `setPlaybackSpeed(speed)`, `toggleMute()`, `replayLastBeat()`, `switchLanguageAndResume(targetLang?)`, and `endSession()`.

- [ ] **Step 4: Run tests and TypeScript check**

Run: `Set-Location frontend; npx vitest run src/audio/audioPlayer.test.ts src/state/sessionStore.test.ts --reporter=dot; if ($LASTEXITCODE -eq 0) { npx tsc -b }`
Expected: PASS and `tsc -b` exits `0`.

- [ ] **Step 5: Commit**

```powershell
git add frontend/src/types/session.ts frontend/src/api/session.ts frontend/src/audio/audioPlayer.ts frontend/src/state/sessionStore.ts frontend/src/audio/audioPlayer.test.ts frontend/src/state/sessionStore.test.ts; if ($LASTEXITCODE -eq 0) { git commit -m "feat(frontend): add streaming TutorAudioPlayer and dual-canvas sessionStore" }
```

---

### Task 4: `TutorView`, `LessonSidebar`, Saved Handoff Resume Launcher & `App.tsx` Integration

**Files:**
- Modify: `frontend/src/state/prepStore.ts:15-65`
- Create: `frontend/src/components/LessonSidebar.tsx`
- Create: `frontend/src/components/TutorView.tsx`
- Modify: `frontend/src/App.tsx:1-673`
- Test: `frontend/src/components/TutorView.test.tsx`

**Interfaces:**
- Consumes: Task 3 (`useSessionStore`, `listSessionHandoffs`, `TutorPlaybackStatus`, `PlaybackSpeed`, `LessonTrackItem`, `SessionHandoffMeta`); `usePrepStore` (`activeView`, `activeLesson`, `lectures`, `loadLectures`), `useSystemStore` (`health`); `ExcalidrawBoard` from `frontend/src/whiteboard/ExcalidrawBoard.tsx`; `DESIGN.md` tokens & layout rules baked into `Reference A`.
- Produces:
  - `frontend/src/state/prepStore.ts`: `AppView = "whiteboard" | "prep" | "tutor"`, `clearActiveLesson: () => void` (while keeping `startLesson` setting `activeLesson` + `activeView: "whiteboard"` so `PrepView.test.tsx` passes unmodified).
  - `frontend/src/components/LessonSidebar.tsx`: Collapsible (`320px` ↔ `48px` rail) right sidebar implementing `Reference A` sections 1–3.
  - `frontend/src/components/TutorView.tsx`: Full-height live tutoring workspace + saved Obsidian handoff resume launcher (`Reference A`).
  - `frontend/src/App.tsx`: Top Bar 3-tab switcher (`Whiteboard` | `Prep Lecture` | `Live Tutor`), rendering `<TutorView />` when `activeView === "tutor" || (activeView === "whiteboard" && activeLesson !== null)` and preserving Phase 3 Sandbox when `activeView === "whiteboard" && activeLesson === null`.

- [ ] **Step 1: Write failing tests in `frontend/src/components/TutorView.test.tsx`**

Cover the complete Phase 4 walkthrough with mocked `fetch`, mocked `WebSocket`, and lightweight `@excalidraw/excalidraw` mock:
1. `renders_launcher_with_saved_obsidian_handoffs_and_resumes_in_one_click`:
   - Opening the `Live Tutor` tab when no session is running fetches `GET /api/sessions` + `GET /api/lectures`, lists saved Obsidian handoffs (`virtual-memory-basics · Obj 2 · EN`), and clicking `Resume` calls `POST /api/sessions/resume`, restores the saved board via `updateScene`, and connects `/ws/session/{id}`.
2. `full_text_mode_live_walkthrough_beats_pointer_interruption_branch_and_language_switch`:
   - Starts session from `activeLesson` (`virtual-memory-basics`, `"en"`): verifies Objective stepper pills (`Obj 1 ●`, `Obj 2`), streams Agenda + 3 beats onto Excalidraw while displaying live captions in `LessonSidebar`.
   - Simulates pointer hover (`Pointing at: "Page Table" (pt)`), submits text question in the sidebar fallback bar (`"What if the valid bit is 0?"`) mid-turn: verifies `CANCEL_TURN` + `COMMITTED_BOARD_SYNC` + `USER_TEXT` (carrying `pointed_element`) are sent.
   - Streams a branch beat (`open_branch("Page Fault Trap")`): verifies Amber Mode Banner (`Main: Page Tables & Address Translation › Branch: Page Fault Trap` + `[Return to Main]`) appears; clicking `[Return to Main]` sends `RETURN_FROM_BRANCH` and restores Main Canvas verbatim, hiding the branch banner.
   - Completes Objective 1 (`TURN_DONE` with `objective_complete: true`): verifies Objective Complete banner appears and clicking `Continue to Objective 2` advances the stepper (`Obj 1 ✓`, `Obj 2 ●`).
   - Clicks `Switch Lang & Resume` (`EN → ar-EG`): verifies `END_SESSION` (`switch_to_language: "ar-EG"`) -> `HANDOFF_WRITTEN` -> `POST /api/sessions/resume` (`override_language: "ar-EG"`), updates language badge to `ar-EG`, and renders incoming Arabic beat caption with `dir="rtl"` while inline `<code>` terms remain `dir="ltr"`.
3. `switching_back_to_whiteboard_tab_preserves_phase_3_sandbox`:
   - Clicking the `Whiteboard` tab in `<App />` disconnects/parks the tutor view, clears `activeLesson`, and renders Phase 3's `data-testid="sandbox-toolbar"` + `Test Draw`.

- [ ] **Step 2: Run new test to verify it fails**

Run: `Set-Location frontend; npx vitest run src/components/TutorView.test.tsx --reporter=dot`
Expected: FAIL (cannot resolve `./TutorView`).

- [ ] **Step 3: Implement `prepStore.ts` update, `LessonSidebar.tsx`, `TutorView.tsx`, and `App.tsx` integration**

Follow `Reference A` tokens and layout anatomy strictly:
- `frontend/src/state/prepStore.ts`:
  - Update `export type AppView = "whiteboard" | "prep" | "tutor";` and add `clearActiveLesson: () => set({ activeLesson: null })`. Do NOT alter `startLesson`'s `activeView: "whiteboard"` assignment so `PrepView.test.tsx` line 475 stays 100% green!
- `frontend/src/components/LessonSidebar.tsx`:
  - Width `320px` (collapsing to `48px` icon rail via toggle button), `background: var(--bg-surface)`, `borderLeft: 1px solid var(--border-subtle)`.
  - **Card 1 (Status & Controls):** Live status dot + text (`Speaking`, `Thinking`, `Paused`, `Idle`, `Error`), compact `Mic: Phase 5` badge, `Pause`/`Resume` button, `Speed` `<select>` (`0.75x`, `1.0x`, `1.25x`, `1.5x`, `1.75x`), `Mute`/`Unmute` toggle, `Replay` (`replayLastBeat`), and `Redraw Simpler` (`requestRedrawSimpler`).
  - **Card 2 (Lesson Track & Live Caption):** Active beat caption card (applying `dir="rtl"` + `className="rtl-text"` when `language === "ar-EG"` or `[\u0600-\u06FF]` detected, while wrapping backticked/code spans in `<code dir="ltr">`), compact scrollable tree of Main beats & indented `└─► Branch:` entries, and compact token meter (`active_prompt_tokens / 4500 tok` + subtle handoff badge when `latest_handoff_filename` updates).
  - **Card 3 (Text Fallback Input):** Pinned bottom `<form>` with single-line input + Send button calling `interruptAndSendText` (disabled only when no session is connected).
- `frontend/src/components/TutorView.tsx`:
  - When `activeLesson` is set and doesn't match the running session, auto-starts `startNewSession(activeLesson.slug, activeLesson.language)`.
  - When no session is active and `activeLesson === null`, renders a centered **Start or Resume Live Session** card (`max-width: 760px`) fetching `listSessionHandoffs()` + `loadLectures()` on mount: shows **Saved Obsidian Handoffs** (`Resume in EN` / `Resume in ar-EG` 1-click buttons) and **Prepared Lectures** (`Start EN` / `Start ar-EG`).
  - When a session is active (or ended):
    - **Session Sub-Header (`40px`):** `← Lectures` button, horizontal Objective pill stepper (`✓` completed, `●` active `--accent-main`, upcoming pills), `Eq: Unicode | SVG` sync, language badge (`EN` / `ar-EG`), `Switch Lang & Resume` button, and `End Session` button.
    - **Conditional Mode Banner (`32px`):**
      - In `mode === "branch"`: Amber (`--accent-branch`) breadcrumb `Main: <Objective Title> › Branch: <Branch Title>` + `[Return to Main]` button (`data-testid="branch-mode-banner"`).
      - In `mode === "objective_complete"`: Completion strip (`Objective <N> Complete — Board saved`) + `[Continue to Objective <N+1>]` (or `[Finish Session]` on final objective).
      - In `mode === "ended"`: Inline non-modal summary banner (`Session saved to AI-Tutor/sessions/<filename>`) + 1-click `[Resume Session]` / `[Back to Lectures]`.
      - Non-blocking inline warning strip when `lastError` is present (e.g., `tts_unavailable` or `llama-server` unreachable — zero modal popups!).
    - **Main Split Row (`flex: 1`, `minHeight: 0`):** `<ExcalidrawBoard>` wrapper (`flex: 1`, subtle `2px solid var(--accent-branch)` top border when in branch mode, forwarding `onApiReady` and `onPointerElementChange` to `sessionStore`) + `<LessonSidebar />`.
- `frontend/src/App.tsx`:
  - Add `Live Tutor` tab button alongside `Whiteboard` and `Prep Lecture` in the Top Bar (`isTutorVisible = activeView === "tutor" || (activeView === "whiteboard" && activeLesson !== null)`).
  - Clicking `Whiteboard` calls `clearActiveLesson()` and `setActiveView("whiteboard")` so the user can always return cleanly to the Phase 3 Sandbox.
  - Keep initial mount behavior (`activeView === "whiteboard"`, `activeLesson === null`) 100% identical to Phase 3 (1 `/api/health` fetch, `Test Draw` button, Sandbox toolbar).

- [ ] **Step 4: Run full frontend test suite + TypeScript production build + full backend offline suite**

Run:
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
And:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: 100% PASS across ALL Phase 1, 2, 3, and 4 frontend and backend test suites (0 failures), and `tsc -b && vite build` exits `0`.

- [ ] **Step 5: Commit**

```powershell
git add frontend/src/state/prepStore.ts frontend/src/components/LessonSidebar.tsx frontend/src/components/TutorView.tsx frontend/src/App.tsx frontend/src/components/TutorView.test.tsx; if ($LASTEXITCODE -eq 0) { git commit -m "feat(tutor): add TutorView, LessonSidebar, handoff resume launcher, and App integration" }
```

---

## Verification Plan

### 1. Offline Automated Backend Tests (Zero GPU/Network)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: 100% PASS across all Phase 1–4 offline suites (`test_system.py`, `test_llm_vision_providers.py`, `test_providers.py`, `test_vault.py`, `test_docling_prep.py`, `test_prep_pipeline.py`, `test_dsl_and_boards.py`, `test_context_budget.py`, `test_ws_session.py`), exit code `0`.

### 2. Automated Frontend Tests & Production Bundle Check
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: 100% PASS across all 10 frontend test files (`system.test.ts`, `ExcalidrawBoard.test.tsx`, `PrepView.test.tsx`, `equationRenderer.test.ts`, `layoutEngine.test.ts`, `pointerTracker.test.ts`, `sceneSerializer.test.ts`, `audioPlayer.test.ts`, `sessionStore.test.ts`, `TutorView.test.tsx`); `vite build` exits `0` and preserves the separate async `equationSvg` / `mathjax-full` chunk.

### 3. Live Browser & Local `llama-server` Walkthrough (Final Gate via `verification-before-completion`)
1. Ensure `llama-server` (`:8081`), FastAPI (`:8000`), and Vite (`:5173`) are running.
2. Dispatch Antigravity `browser` subagent (`Model: "flash"`) to `http://localhost:5173`:
   - Confirm default `"whiteboard"` view still renders Phase 3 Sandbox + green `Backend Online` pill.
   - Open `Prep Lecture` (or `Live Tutor` launcher), start a prepared CS lecture in **English**, and verify:
     1. Agenda intro + paced drawn beats render on Excalidraw without overlap while live captions + status (`Speaking` / `Idle`) update in `LessonSidebar`.
     2. Hover a drawn shape (`Pointing at:` pill visible) and submit a side-topic/clarification question in the bottom text input -> verify active turn cancels cleanly, branch or in-place explanation renders, and `[Return to Main]` restores Main Canvas verbatim when a branch is opened.
     3. Click `Switch Lang & Resume` (`EN → ar-EG`) -> verify handoff file + `.excalidraw` board are written inside `<Vault>/AI-Tutor/{sessions,boards}` and session resumes at the exact paused objective/step in `ar-EG` with RTL caption alignment.
   - Clean up any temporary smoke handoff/board/telemetry files created during verification so the user's Obsidian vault stays tidy, and stop dev servers cleanly.

### 4. Final Whole-Branch Review (Per `subagent-driven-development`)
Run `review-package.ps1 -Exclude 'frontend/package-lock.json' docs/plans/2026-12-26-phase-4-live-tutoring-engine-plan.md <MERGE_BASE> HEAD` and dispatch **1 fresh whole-branch reviewer on `Gemini Neon (High)`** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.

---

## Reference

### A. Baked `TutorView` & `LessonSidebar` Visual Spec (From `DESIGN.md` §1–§6)

#### 1. Semantic CSS Tokens (`frontend/src/styles/tokens.css` — Already Installed, Use Directly)
- Surfaces & Borders: `--bg-app` (`#0F1117`), `--bg-surface` (`#161B22`), `--bg-elevated` (`#1F2631`), `--bg-canvas` (`#12151C`), `--border-subtle` (`#2A313D`).
- Text & Typography: `--text-primary` (`#E6EDF3`), `--text-secondary` (`#9BA3B0`), `--font-sans` (`13.5px` body, `14px`/`600` section header, `11.5px`/`500` badges), `--font-arabic` (via `.rtl-text` / `dir="rtl"`), `--font-mono` (`12px`–`13px` code/tokens).
- Accents & Live Status Dots:
  - Main track / active objective / `Thinking`: `--accent-main` (`#4F8CFF`)
  - Branch mode banner / `Paused`: `--accent-branch` (`#F59E0B`, subtle tint `rgba(245, 158, 11, 0.14)`)
  - Tutor `Speaking` active beat: `--state-speaking` (`#38BDF8`)
  - Objective complete / healthy / `Listening` (Phase 5): `--state-listening` (`#22C55E`)
  - Error / interrupt warning: `--state-warn` (`#EF4444`, subtle tint `rgba(239, 68, 68, 0.14)`)

#### 2. `TutorView` Layout Anatomy (`100%` remaining viewport below `48px` App Header, `overflow: hidden`)
- **Session Control Strip (`40px`, `--bg-surface`, `border-bottom: 1px solid var(--border-subtle)`):**
  - Left: `← Lectures` button + horizontal Objective pill stepper (`[1. Title ✓]`, `[2. Title ●]`, `[3. Title]`).
  - Right: Active language badge (`EN` | `ar-EG`), `Switch Lang & Resume` button (`EN → ar-EG` or `ar-EG → EN`), `End Session` button.
- **Conditional Mode Banner (`32px`, rendered ONLY when needed — zero modal spam):**
  - **Branch Mode (`mode === "branch"`):** Amber strip (`background: rgba(245, 158, 11, 0.14)`, `border-bottom: 1px solid var(--accent-branch)`) displaying `Main: <Objective Title>  ›  Branch: <Branch Title>` on the left and a high-contrast `[Return to Main]` button on the right.
  - **Objective Complete (`mode === "objective_complete"`):** Green-accented strip displaying `Objective <N> Complete` + `[Continue to Objective <N+1>]` primary CTA (or `[Finish Lecture]` on final objective) + muted `Quiz: Phase 6` pill.
  - **Inline Recoverable Alert (when `lastError` exists):** Single compact dismissible line (`--state-warn` border) — never a blocking modal.
- **Workspace Split (`display: flex; flex: 1; min-height: 0`):**
  - **Center Whiteboard (`flex: 1`, `~78%` width, `position: relative`):** `<ExcalidrawBoard />` with bottom-left `Pointing at:` HUD pill + optional `2px solid var(--accent-branch)` top accent while in a branch.
  - **Right `LessonSidebar` (`320px` expanded / `48px` collapsed icon rail, `--bg-surface`, `border-left: 1px solid var(--border-subtle)`, `display: flex; flex-direction: column`):**
    1. **Playback & Status Card (`padding: 12px`, `border-bottom: 1px solid var(--border-subtle)`):** Status dot + label (`Speaking` / `Thinking` / `Paused` / `Idle`), `Voice Mic: Phase 5` pill, compact control row (`Pause`/`Resume`, `Speed` `0.75x–1.75x`, `Mute`, `Replay`, `Redraw Simpler`).
    2. **Lesson Track & Live Caption (`flex: 1`, `overflow-y: auto`, `padding: 12px`):** Highlighted current beat caption box at top (`dir="rtl"` + `.rtl-text` when Arabic, keeping inline `<code>` `dir="ltr"`), compact tree list of Main beats & `└─► Branch: <Title>` markers, and subtle footer token meter (`<active_prompt_tokens> / 4500 tok`).
    3. **Silent Text Fallback Bar (`padding: 10px 12px`, `border-top: 1px solid var(--border-subtle)`):** Single-line input (`Ask a question or say "I get it"...`) + Send button wired to `interruptAndSendText`.
