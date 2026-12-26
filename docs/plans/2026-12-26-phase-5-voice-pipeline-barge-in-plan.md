# Phase 5 — Voice Pipeline & Instant Barge-In Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended & chosen below; do NOT load `executing-plans`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 100% offline-capable hands-free Silero VAD (`@ricky0123/vad-web` v5 ONNX served locally by Vite) and `Space`-hold Push-to-Talk voice capture with direct Float32 → 16 kHz mono 16-bit PCM WAV encoding, `<200 ms` confirmed-speech barge-in (`TutorAudioPlayer.stopAll()` + `CANCEL_TURN` + `COMMITTED_BOARD_SYNC`), latched cursor-pointer context, cancellable backend STT with `VOICE_TRANSCRIPT` echo to `LessonSidebar`, and `in_quiz`-gated `quiz_hint` / `quiz_finish` utterance classification while keeping all 51 backend and 56 frontend Phase 1–4 tests 100% green.

**Architecture:** Three layered TDD tasks building directly on Phase 4's `TutorAudioPlayer`, `sessionStore`, `LessonSidebar`, `TutorView`, `ws_session.py`, and `FasterWhisperCPUProvider`: (1) backend cancellable `USER_VOICE_AUDIO` STT task (`<50 ms` abort on mid-STT `CANCEL_TURN`), `VOICE_TRANSCRIPT` WebSocket event echoing student speech before LLM streaming begins, `source="voice"|"text"` interruption telemetry, and `in_quiz`-gated bilingual `quiz_hint` / `quiz_finish` intent classification; (2) zero-CDN Vite `/vad/*` static asset plugin serving Silero ONNX + AudioWorklet + single-threaded ORT WASM directly from `node_modules` (zero new npm packages, zero committed binaries), pure Float32 → 16 kHz Int16 PCM WAV encoder (`format=1`, matching `stt.py`'s stdlib `wave` decoder with zero WebM transcode overhead), and `VadController` arbitrating echo-cancelled Silero `onSpeechRealStart` (`360 ms`, cough/clap immune) alongside raw-PCM `Space` Push-to-Talk; and (3) `sessionStore` voice barge-in actions with speech-start pointer latching, `useVoiceTutor` keyboard-focus-safe lifecycle hook, and `LessonSidebar` / `TutorView` `Mic: Off | Auto-VAD` + `Hold Space` Push-to-Talk controls.

**Tech Stack:**
- **Backend:** Python 3.12.16 (`D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`), `fastapi==0.168.5` (Starlette WebSockets), `faster-whisper` (`small.en` CPU `int8`), `pydantic==2.14.4`, `pytest==9.2.0` (zero new Python dependencies).
- **Frontend:** Vite 8 + React 18.3 + TypeScript (`strict`) + `@ricky0123/vad-web@^0.0.31` (already installed) + `onnxruntime-web` WASM (`numThreads = 1`) + Web Audio API + Zustand 5 + Vitest 5 (zero new npm dependencies).

**Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md` (Master Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md` §Phase 5; UI Spec: `DESIGN.md` §2, §4.1, §6; Guardrails: `AGENTS.md`)

---

## Execution Mode & Executor Skills

### Chosen Execution Method: **`subagent-driven-development`**
- **Why SDD over Native (`executing-plans`) for Phase 5:**
  1. **Three distinct concurrency & binary-contract boundaries:** Cancellable async STT over FastAPI WebSockets (Task 1), Vite WASM/ONNX static serving + RIFF PCM16 binary encoding + WebAudio/Silero VAD vs. PTT state arbitration (Task 2), and Zustand pointer-latching + focus-guarded `Space` PTT + React UI integration against 56 existing frontend tests (Task 3) each benefit from an isolated implementer context and an independent spec + code-quality review gate before the next layer builds on top.
  2. **Windows PowerShell 5.1 native SDD tooling:** `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\` provides native `.ps1` scripts (`sdd-workspace.ps1`, `task-brief.ps1`, `review-package.ps1`), whereas `executing-plans/scripts/` ships POSIX bash scripts only.

### Coordinator vs. Per-Task Subagent Skills (Strict Scoping — Never Preload Subagent-Only Skills in Coordinator)

| Role | Timing | Skills (Exact Paths) | Cap / Rationale |
|---|---|---|---|
| **Coordinator** (Main Executor Session) | **Preload (2)** | `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | Governs SDD loop, ledger, brief/review packaging, and context hygiene (`plugin:rtk` hook is active automatically). |
| **Coordinator** | **On-Demand (3)** | `C:\Users\Ahmed\.gemini\config\skills\using-git-worktrees\SKILL.md` (Bootstrap)<br>`C:\Users\Ahmed\.gemini\config\skills\verification-before-completion\SKILL.md` (Final gate)<br>`C:\Users\Ahmed\.gemini\config\skills\finishing-a-development-branch\SKILL.md` (Finish) | Load ONLY at each lifecycle gate. NEVER preload `fastapi`, `test-driven-development`, `ponytail`, `executing-plans`, `brainstorming`, `writing-plans`, `prompt-master`, `interface-design`, `ui-ux-pro-max`, or `design-system` in coordinator context. |
| **Task 1 Implementer** (Backend Cancellable STT, `VOICE_TRANSCRIPT` & Quiz Intents) | **Brief (4)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`D:\projects\local-ai-tutor\.agents\skills\fastapi\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Covers Starlette WebSocket concurrency, Pydantic session contracts, and bilingual intent regexes. |
| **Task 2 Implementer** (Offline Vite `/vad/*` Assets, PCM16 WAV Encoder & `VadController`) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure TypeScript audio DSP/WAV encoding, Vite middleware/bundle plugin, and `MicVAD` + PTT controller. |
| **Task 3 Implementer** (`sessionStore` Voice Barge-In, `useVoiceTutor` & Sidebar/Tutor UI) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | `DESIGN.md` voice pill & status styling are baked into `Reference A`; do NOT load `interface-design`, `ui-ux-pro-max`, or `design-system`. |
| **All Subagents** | **On-Demand Only** | `C:\Users\Ahmed\.gemini\config\skills\systematic-debugging\SKILL.md` | Load ONLY after 2 unexpected test/build failures. |
| **Per-Task & Final Reviewers** | **Brief (1)** | `C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | SDD reviewer templates already carry the spec + quality rubric. |

### Recommended Antigravity Model & Effort Tiering (Coordinator MUST Specify `Model` Explicitly)

| Seat | Antigravity Model & Effort | Rationale |
|---|---|---|
| **Orchestrator / Coordinator (Outer SDD Session)** | **`Gemini Carbon (Medium)`** — **Effort: Medium** *(alt: `Gemini Neon (Medium)`)* | Plan locks every schema, byte layout, VAD threshold, WS event, and test; coordinator runs SDD dispatch, ledger updates, and review gating without wasting High/XHigh tokens on mechanical turns. Do NOT select `Orchestrator (Carbon/Neon)` (avoids nested meta-orchestration). |
| **Task 1 Implementer** (Backend Cancellable STT, `VOICE_TRANSCRIPT` & Quiz Intents) | **`Gemini Carbon (Medium)`** *(alt: `Gemini Neon (Medium)`)* | Focused 4-file Python async WS task + deterministic bilingual regexes. |
| **Task 2 Implementer** (Vite `/vad/*` Plugin, PCM16 WAV Encoder & `VadController`) | **`Gemini Carbon (High)`** *(alt: `Gemini Neon (High)`)* | Highest WebAudio/WASM/VAD-vs-PTT concurrency and binary WAV encoding precision. |
| **Task 3 Implementer** (`sessionStore`, `useVoiceTutor` & `LessonSidebar`/`TutorView`) | **`Gemini Carbon (High)`** *(alt: `Gemini Neon (High)`)* | Multi-file store/hook/UI integration preserving all 56 existing frontend tests without regression. |
| **Per-Task Reviewers** | **`Gemini Helium (High)`** *(Task 1)* / **`Gemini Carbon (Medium)`** *(Tasks 2, 3)* | Scales review depth to Tasks 2 & 3's audio/state-machine surface. |
| **Fix-Loop Escalation (Rounds 4–5 only)** | **`Gemini Carbon (High)`** | Only if an implementer stalls past round 3. |
| **Final Whole-Branch Reviewer** | **`Gemini Carbon (High)`** *(alt: `Gemini Neon (High)`)* | One fresh flagship High-effort review checking all 5 `Review Focus` invariants and cross-task contracts. |
| **Live Browser Verification** | `browser` subagent on **`flash`** | Verifies `http://localhost:5173` `/vad/*` offline asset serving, voice controls, `Space` PTT, and zero Sandbox regression. |

---

## Global Constraints

- **Python interpreter, CPU-only audio & zero new packages:** Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` (Python 3.12.16, CPU-only `torch`). NEVER use system Python 3.14, NEVER install CUDA PyTorch, NEVER load `faster-whisper` or Silero VAD onto CUDA, and install ZERO new Python or npm packages (`@ricky0123/vad-web@^0.0.31` is already installed in `frontend/package.json`).
- **4 GB VRAM ceiling & live non-thinking rule:** Only `llama-server` uses CUDA (`-ngl 99 -c 6144`). Every live voice-triggered `LLMRequest` MUST keep `enable_thinking=False` and stay inside the `3,500–4,500` active token budget.
- **100% offline Silero VAD / ONNX WASM asset serving (zero CDN, zero committed binaries):** Browser VAD MUST load `vad.worklet.bundle.min.js`, `silero_vad_v5.onnx`, and `ort-wasm*.{wasm,mjs}` locally from `/vad/` served by Vite out of `node_modules` (`ort.env.wasm.numThreads = 1`) — NEVER from `cdn.jsdelivr.net` and NEVER by committing `.wasm` or `.onnx` binaries into git.
- **Strict 16-bit PCM 16 kHz mono WAV wire contract:** Frontend voice encoding MUST write RIFF WAVE `AudioFormat = 1` (16-bit signed integer PCM, `BitsPerSample = 16`, `NumChannels = 1`, `SampleRate = 16000`) directly from `Float32Array` PCM (zero WebM / `MediaRecorder` transcode overhead) so `backend/app/providers/stt.py:decode_wav_to_16k_float32` decodes every clip via stdlib `wave`.
- **Cough/clap immunity + `<200 ms` barge-in & default mic UX:** Sessions default to `micMode: "off"` on first run (persisting `"off" | "auto-vad"` in `localStorage["tutor.micMode"]`) with `Hold Space` Push-to-Talk always ready. In `Auto-VAD`, barge-in MUST trigger on `onSpeechRealStart` (`positiveSpeechThreshold: 0.75`, `negativeSpeechThreshold: 0.60`, `minSpeechMs: 360`, `preSpeechPadMs: 320`, `redemptionMs: 900`) — NEVER on frame-1 `onSpeechStart` — so claps/coughs (`<360 ms`) cause zero audio stutter, while confirmed speech or `Space` down halts `TutorAudioPlayer.stopAll()`, discards un-started beats, and sends `CANCEL_TURN` + `COMMITTED_BOARD_SYNC` synchronously in `<200 ms`.
- **Zero regressions & secret/git safety:** All 51 offline backend tests and 56 frontend tests from Phases 1–4 MUST stay 100% green. Reuse `frontend/src/audio/audioPlayer.ts` (`TutorAudioPlayer`) without breaking its Phase 4 API. NEVER commit `backend/config.local.json`, `backend/.venv/`, `frontend/node_modules/`, `frontend/dist/`, `docs/lecs-test/`, `.agents/`, or `.serena/`. Always use allowlisted `git add <files>`.

---

## Host & Runtime Gotchas

- **Windows PowerShell 5.1:** Use `;` (NOT `&&` or `||`) and check `$LASTEXITCODE`. Use the native PowerShell SDD scripts under `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\` (`sdd-workspace.ps1`, `task-brief.ps1`, `review-package.ps1`).
- **CRITICAL Windows Vitest Drive-Letter Casing Bug:** Running `npm --prefix d:\projects\... test` from a lowercase `d:\` working directory causes Node ESM to load duplicate `@vitest/runner` instances and fail all suites with `TypeError: Cannot read properties of undefined (reading 'config')`. **Always** run Vitest after `Set-Location` with uppercase `D:\` (e.g., `Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npx vitest run --reporter=dot`).
- **Worktree gitignored directories:** `.worktrees\phase-5-voice-barge-in` will NOT contain `backend\.venv` or `frontend\node_modules`. Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` for Python commands, and run `Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npm ci --silent` during Bootstrap.
- **`@ricky0123/vad-web@0.0.31` API quirks (Verified in `node_modules/@ricky0123/vad-web/dist/`):**
  - v0.0.31 uses **`minSpeechMs`** (in milliseconds, default `400`), NOT `minSpeechFrames` (passing `minSpeechFrames` is silently ignored by `FrameProcessor`!).
  - `@ricky0123/vad-web`'s built-in `utils.encodeWAV(samples)` defaults to `format = 3, bitDepth = 32` (IEEE Float32 WAV), which crashes Python's `wave.open()` (`wave.Error: unknown format: 3`) and `stt.py` (`Expected 16-bit PCM WAV`). Task 2 builds `encodeWav16kMonoPcm16` (`format = 1`, `bitDepth = 16`) explicitly.
  - Lazy-import `@ricky0123/vad-web` inside `VadController`'s default `createMicVad` factory (`const { MicVAD } = await import("@ricky0123/vad-web")`) so jsdom unit tests (which lack WebAssembly AudioWorklet / `navigator.mediaDevices`) never import `onnxruntime-web/wasm` at module load time!
- **ONNX Runtime Web single-thread requirement:** Set `ortConfig: (ort) => { ort.env.wasm.numThreads = 1; ort.env.logLevel = "error"; }` inside `MicVAD.new(...)` so `onnxruntime-web` runs single-threaded WASM without requiring `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers (which would otherwise break Excalidraw assets/fonts).

---

## Review Focus

1. **Non-blocking WebSocket loop & `<50 ms` mid-STT `CANCEL_TURN` abort:** Sending `CANCEL_TURN` (or a new `USER_VOICE_AUDIO` / `USER_TEXT` / `RETURN_FROM_BRANCH`) while `STTProvider.transcribe` is still running on CPU (`1–2.5s`) MUST immediately cancel the pending voice task so it never emits a stale `VOICE_TRANSCRIPT` or starts a stale `TurnRunner` LLM turn after cancellation → pinned in **Task 1** (`test_ws_cancel_turn_during_slow_stt_aborts_before_llm_starts`).
2. **16-bit PCM 16 kHz mono WAV binary compatibility with `stt.py` & stack-safe base64 encoding:** Arbitrary browser `AudioContext` PCM (`48000` Hz or `16000` Hz, multi-second `Float32Array` > 160,000 samples) MUST downsample and encode to a valid 44-byte RIFF `format=1` Int16 WAV (`sample_width=2`, `framerate=16000`, `nchannels=1`) without `Maximum call stack size exceeded` in base64 conversion → pinned in **Task 2** (`wavEncoder.test.ts`).
3. **Clap/cough misfire immunity (`onSpeechStart` vs. `onSpeechRealStart`) & Auto-VAD ↔ `Space` PTT arbitration:** Short transients (`<360 ms`) firing `onSpeechStart` followed by `onVADMisfire` MUST NEVER invoke `onBargeInStart` or pause/stop `TutorAudioPlayer`; pressing `Space` while Auto-VAD is active MUST pause `MicVAD` without emitting a duplicate partial VAD clip, resume `MicVAD` cleanly after `Space` release, and auto-finalize on `window` `blur` so the mic never sticks open → pinned in **Task 2** (`vadController.test.ts`).
4. **Keyboard focus guard on `Space` Push-to-Talk:** Pressing or holding `Space` inside `<input aria-label="Ask the tutor">`, `<textarea>`, `<select>`, `<button>`, `[contenteditable]`, or `.excalidraw-textEditorContainer` (or repeated `event.repeat === true` keydowns) MUST NEVER trigger Push-to-Talk or block typing spaces → pinned in **Task 3** (`useVoiceTutor.test.tsx`).
5. **Pointer latching across speech duration, un-started beat discard & `VOICE_TRANSCRIPT` sidebar rendering:** Hovering `"Page Table Row 2"` when confirmed speech starts (`beginVoiceBargeIn`) and drifting off-element before `onSpeechEnd` (`completeVoiceBargeIn`) MUST still attach `"Page Table Row 2"` to `USER_VOICE_AUDIO`, discard un-started queued beats from the interrupted turn, and render `You: <transcript>` in `LessonSidebar` upon `VOICE_TRANSCRIPT` while keeping all 56 Phase 4 frontend tests green → pinned in **Task 3** (`sessionStore.test.ts`, `TutorView.test.tsx`).

---

## File Structure

| File | Task | Responsibility |
|---|---|---|
| `backend/app/models/session.py` | 1 | Add `"quiz"` to `SessionMode` and `"quiz_hint" \| "quiz_finish"` to `InterruptionTrigger`. |
| `backend/app/session/prompts.py` | 1 | Add negation-safe bilingual (`en` + `ar-EG`) `in_quiz`-gated `quiz_finish` / `quiz_hint` classification in `classify_user_utterance` and prompt instructions in `build_turn_instruction`. |
| `backend/app/session/orchestrator.py` | 1 | Pass `in_quiz=(self.mode == "quiz")` in `prepare_user_turn` and record `source: Literal["text", "voice"] = "text"` in `"interruption"` `.jsonl` telemetry. |
| `backend/app/api/ws_session.py` | 1 | Run `USER_VOICE_AUDIO` STT inside a cancellable background `asyncio.Task` (aborted by `CANCEL_TURN` / new turn commands), emit `VOICE_TRANSCRIPT` before `turn_runner.start_turn`, and pass `source="voice"`. |
| `backend/tests/test_voice_pipeline.py` | 1 | Unit & WebSocket integration tests for gated quiz intents (with EN/AR negation guards), `VOICE_TRANSCRIPT` ordering, voice telemetry `source="voice"`, and mid-STT `CANCEL_TURN` zero-stale-turn abort. |
| `frontend/vite.config.ts` | 2 | Add `localVadAssetsPlugin()` serving allowlisted `/vad/*` files (`vad.worklet.bundle.min.js`, `silero_vad_v5.onnx`, `silero_vad_legacy.onnx`, `ort-wasm*.{wasm,mjs}`) from `node_modules` in dev/preview and copying to `dist/vad/` on build. |
| `frontend/src/audio/wavEncoder.ts` | 2 | `downsampleFloat32`, `encodeWav16kMonoPcm16` (RIFF `format=1`, 16-bit PCM, 16 kHz mono), chunked `arrayBufferToBase64`, and `encodePcmToWavBase64`. |
| `frontend/src/audio/vadController.ts` | 2 | Echo-cancelled `VadController` managing lazy-loaded `MicVAD` (`v5`, `0.75`/`0.60`, `minSpeechMs: 360`, `onSpeechRealStart` barge-in) + raw-PCM `Space` Push-to-Talk capture, misfire isolation, `<180 ms` tap rejection, and deterministic track cleanup. |
| `frontend/src/audio/wavEncoder.test.ts` | 2 | Vitest tests for 48 kHz → 16 kHz downsampling, RIFF `format=1` Int16 header/sample accuracy, clamping, and large-buffer (>10s) base64 encoding. |
| `frontend/src/audio/vadController.test.ts` | 2 | Vitest tests for `onSpeechStart`+`onVADMisfire` zero-interrupt cough immunity, `onSpeechRealStart` barge-in, Auto-VAD ↔ PTT pause/resume arbitration, `<180 ms` short-tap discard, mic permission denial handling, and `destroy()` track release. |
| `frontend/src/types/session.ts` | 3 | Sync `SessionMode` (`"quiz"`), `InterruptionTrigger` (`"quiz_hint" \| "quiz_finish"`), `MicMode` (`"off" \| "auto-vad"`), `VoiceCaptureSource`, and `VOICE_TRANSCRIPT` in `ServerWsMessage`. |
| `frontend/src/state/sessionStore.ts` | 3 | Add `micMode` (`localStorage` `"tutor.micMode"`, default `"off"`), `activeVoiceCapture`, `latchedPointedElement`, `setMicMode`, `beginVoiceBargeIn`, `completeVoiceBargeIn`, `cancelVoiceCapture`, `VOICE_TRANSCRIPT` track item handling, and soft `empty_transcript` recovery. |
| `frontend/src/hooks/useVoiceTutor.ts` | 3 | React lifecycle hook wiring `VadController` to `sessionStore`, global `Space` keydown/keyup/blur Push-to-Talk with editable-element & Excalidraw text-editor focus guards, and pointer-press PTT handlers. |
| `frontend/src/hooks/useVoiceTutor.test.tsx` | 3 | Vitest hook tests for `Space` PTT synchronous `<20 ms` barge-in, `event.repeat` ignoring, `<input>`/`<textarea>`/`.excalidraw-textEditorContainer` focus guards, `window` `blur` auto-stop, and unmount cleanup. |
| `frontend/src/components/LessonSidebar.tsx` | 3 | Replace `Mic: Phase 5` placeholder with `Mic: Off \| Auto-VAD ●` toggle pill + `Hold Space` Push-to-Talk button (expanded Card 1 + collapsed 48px icon rail) per `Reference A`. |
| `frontend/src/components/TutorView.tsx` | 3 | Mount `useVoiceTutor()` for active sessions and pass voice control props into `LessonSidebar`. |
| `frontend/src/state/sessionStore.test.ts` | 3 | Add voice barge-in tests: un-started beat discard, pointer latching across cursor drift, `VOICE_TRANSCRIPT` track entry, and `empty_transcript` idle recovery. |
| `frontend/src/components/TutorView.test.tsx` | 3 | Add end-to-end voice walkthrough test (Auto-VAD toggle, `Space` PTT while hovering an element → `CANCEL_TURN` + `COMMITTED_BOARD_SYNC` + `USER_VOICE_AUDIO` → `VOICE_TRANSCRIPT` + streamed reply) while keeping all Phase 4 tests passing. |

---

## Pre-Execution Bootstrap (Coordinator Runs Before Task 1)

1. **Commit ONLY the Phase 5 plan file on `master`:**
   ```powershell
   git add docs/plans/2026-12-26-phase-5-voice-pipeline-barge-in-plan.md; if ($LASTEXITCODE -eq 0) { git commit -m "docs: add phase 5 voice pipeline and barge-in plan" }
   ```
   *(NEVER `git add -A` or `git add .` — `.agents/`, `.serena/`, `docs/lecs-test/`, and `index.html` stay untracked.)*
2. **Create isolated worktree** via `using-git-worktrees`:
   ```powershell
   git worktree add .worktrees\phase-5-voice-barge-in -b phase-5-voice-barge-in
   ```
3. **Install worktree frontend packages** inside `.worktrees\phase-5-voice-barge-in\frontend` (uppercase `D:\`, zero new dependencies):
   ```powershell
   Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npm ci --silent
   ```
4. **Initialize SDD workspace & ledger:**
   ```powershell
   Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in; powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\sdd-workspace.ps1" "docs/plans/2026-12-26-phase-5-voice-pipeline-barge-in-plan.md"
   ```
   Create `<workspace>/progress.md` with `# SDD ledger — plan: docs/plans/2026-12-26-phase-5-voice-pipeline-barge-in-plan.md`, run the pre-flight interface scan (`Task 1↔3`, `Task 2↔3`), and record the table in `<workspace>/progress.md`.

---

## Tasks

### Task 1: Backend Cancellable Voice STT, `VOICE_TRANSCRIPT` Event & Gated Quiz Intent Classification

**Files:**
- Modify: `backend/app/models/session.py:11-25`
- Modify: `backend/app/session/prompts.py:16-147`
- Modify: `backend/app/session/orchestrator.py:422-472`
- Modify: `backend/app/api/ws_session.py:130-335`
- Test: `backend/tests/test_voice_pipeline.py`

**Interfaces:**
- Consumes: `STTProvider.transcribe(audio_bytes: bytes, language: str = "en", filename: str = "audio.wav") -> STTResult` from `backend/app/providers/stt.py`; `TurnRunner` (`cancel_active_turn`, `start_turn`) from `backend/app/session/turn_runner.py`; `SessionOrchestrator` from `backend/app/session/orchestrator.py`.
- Produces:
  - `backend/app/models/session.py`:
    - `SessionMode = Literal["idle", "main", "branch", "quiz", "objective_complete", "ended"]`
    - `InterruptionTrigger = Literal["return_from_branch", "redraw_simpler", "branch_request", "confusion", "general_question", "quiz_hint", "quiz_finish"]`
  - `backend/app/session/prompts.py`:
    - `classify_user_utterance(text: str, *, in_branch: bool = False, in_quiz: bool = False, pointed_element: PointedContext | None = None) -> InterruptionTrigger`
    - `build_turn_instruction(...)` supporting `trigger == "quiz_hint"` and `trigger == "quiz_finish"`.
  - `backend/app/session/orchestrator.py`:
    - `SessionOrchestrator.prepare_user_turn(self, user_text: str, pointed_element: PointedContext | None = None, *, source: Literal["text", "voice"] = "text") -> PreparedTurnContext` (passes `in_quiz=(self.mode == "quiz")` and logs `source=source` in the `"interruption"` telemetry `.jsonl` entry).
  - `backend/app/api/ws_session.py`:
    - Non-blocking, cancellable `USER_VOICE_AUDIO` task emitting `{"type": "VOICE_TRANSCRIPT", "text": transcript, "language": orchestrator.language, "duration_s": round(stt_result.duration_s, 3)}` immediately before `await turn_runner.start_turn(prepared)`, aborted cleanly in `<50 ms` by `CANCEL_TURN` or any superseding turn/session command.

- [ ] **Step 1: Write failing tests in `backend/tests/test_voice_pipeline.py`**

Cover all 4 backend voice & intent scenarios using a `tmp_path` mock Obsidian vault and `TestClient(app)` with fake async `STTProvider` / `LLMProvider` / `TTSProvider`:
1. `test_classify_user_utterance_quiz_intents_and_negation_guards`:
   - When `in_quiz=True`: `"I'm finished"`, `"submit my drawing"`, `"خلصت"`, and `"انتهيت تمام"` return `"quiz_finish"`.
   - Negated phrases when `in_quiz=True` (`"I'm not finished yet"`, `"haven't finished"`, `"لسه ما خلصتش"`, `"مش جاهز"`) do NOT return `"quiz_finish"` — they return `"quiz_hint"`.
   - Hint/question phrases when `in_quiz=True` (`"Can I get a hint on the offset?"`, `"ممكن تلميح؟"`) return `"quiz_hint"`, and `build_turn_instruction(..., mode="quiz", trigger="quiz_hint", ...)` instructs the LLM to give a brief guided hint without revealing the full solution.
   - When `in_quiz=False`: `"I'm finished"` / `"خلصت"` never returns `"quiz_finish"` or `"quiz_hint"` (preserving Phase 4 behavior).
2. `test_ws_voice_audio_emits_voice_transcript_before_turn_started_and_logs_voice_telemetry`:
   - Sends `COMMITTED_BOARD_SYNC` + `USER_VOICE_AUDIO` (`audio_b64` of a valid 16-bit PCM 16 kHz mono WAV + `pointed_element={"semanticId": "arrow_va_pt", "label": "VA to PT Arrow", "kind": "arrow"}`).
   - Fake `STTProvider` returns `STTResult(text="Wait, I don't understand that arrow", language="en", duration_s=1.84)`.
   - Asserts client receives `VOICE_TRANSCRIPT` (`text == "Wait, I don't understand that arrow"`, `language == "en"`, `duration_s == 1.84`) **before** `TURN_STARTED` (`trigger == "confusion"`), `LLMRequest` has `enable_thinking is False` and includes `VA to PT Arrow` (`id=arrow_va_pt`), and `<Vault>/AI-Tutor/telemetry/<session_id>.jsonl` records `"event": "interruption"` with `"source": "voice"`, `"trigger": "confusion"`, and `"pointed_id": "arrow_va_pt"`.
3. `test_ws_cancel_turn_during_slow_stt_aborts_before_llm_starts`:
   - Fake `STTProvider.transcribe` signals an `stt_started` `asyncio.Event` and awaits `release_stt` before returning `"Stale transcript"`.
   - Client sends `USER_VOICE_AUDIO`, waits for `stt_started`, and immediately sends `{"type": "CANCEL_TURN"}` while `release_stt` is still unset!
   - Then sets `release_stt` and sends a `USER_TEXT` (`"Fresh question"`): asserts **zero** `VOICE_TRANSCRIPT` or `TURN_STARTED` for `"Stale transcript"` ever fire, and only `"Fresh question"` runs.
4. `test_ws_voice_branch_return_phrase_closes_branch_immediately`:
   - Opens a side branch (`orchestrator.record_committed_beat` with `open_branch("TLB Miss")`), then sends `USER_VOICE_AUDIO` whose `STTProvider` transcribes `"فهمت"`.
   - Asserts `VOICE_TRANSCRIPT` (`"فهمت"`) -> `BRANCH_CLOSED` (`title == "TLB Miss"`) -> `TURN_STARTED` (`trigger == "return_from_branch"`) -> `TURN_DONE` restores `snapshot.mode == "main"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_voice_pipeline.py -q`
Expected: FAIL (`TypeError: classify_user_utterance() got an unexpected keyword argument 'in_quiz'`).

- [ ] **Step 3: Update `models/session.py`, `prompts.py`, `orchestrator.py`, and `ws_session.py`**

- In `backend/app/models/session.py`:
  - Add `"quiz"` to `SessionMode` and `"quiz_hint", "quiz_finish"` to `InterruptionTrigger`.
- In `backend/app/session/prompts.py`:
  - Add `_QUIZ_FINISH_NEGATION_RE` (`\b(?:not|never|haven'?t|ain'?t)\b.*?\b(?:finished|done|ready)\b` and `(?:مش|ما|لسه)\s*(?:خلصت(?:ش)?|انتهيت(?:ش)?|جاهز)`) and `_QUIZ_FINISH_RE` (`\b(?:i'?m\s+finished|i\s+am\s+finished|i'?m\s+done|i\s+am\s+done|finished\s+drawing|done\s+drawing|submit(?:\s+(?:my\s+)?(?:quiz|drawing))?)\b` and `(?:^|[\s،,!.?؟])(?:خلصت|انتهيت|جاهز|سلم)(?=$|[\s،,!.?؟])`).
  - Also keep Arabic negation guard on `_RETURN_PHRASES_RE` intact so Phase 4 tests in `test_context_budget.py` stay 100% green.
  - In `classify_user_utterance(text, *, in_branch=False, in_quiz=False, pointed_element=None)`: when `in_quiz` is `True`, return `"quiz_finish"` if `_QUIZ_FINISH_RE.search(cleaned)` and not `_QUIZ_FINISH_NEGATION_RE.search(cleaned)`, else return `"quiz_hint"`.
  - In `build_turn_instruction`: handle `trigger == "quiz_hint"` (`"Give one short Socratic hint nudging the student toward the next step without revealing the full answer."`) and `trigger == "quiz_finish"` (`"Acknowledge that the student is ready to submit their quiz drawing."`).
- In `backend/app/session/orchestrator.py`:
  - Update `prepare_user_turn(self, user_text: str, pointed_element: PointedContext | None = None, *, source: Literal["text", "voice"] = "text") -> PreparedTurnContext` to pass `in_quiz=(self.mode == "quiz")` to `classify_user_utterance` and `source=source` to `self._log_event("interruption", ...)`.
- In `backend/app/api/ws_session.py`:
  - Track `active_voice_task: asyncio.Task[None] | None = None` and helper `async def cancel_pending_voice() -> None` that cancels and awaits `active_voice_task` cleanly (`with contextlib.suppress(asyncio.CancelledError)`).
  - Call `await cancel_pending_voice()` on `CANCEL_TURN`, `START_OBJECTIVE`, `NEXT_BEAT`, `USER_TEXT`, `USER_VOICE_AUDIO`, `RETURN_FROM_BRANCH`, `START_QUIZ`, `END_SESSION`, and inside `finally:` before `await turn_runner.aclose()`.
  - For `USER_VOICE_AUDIO`: validate & base64-decode `audio_b64` up front (emitting synchronous recoverable `invalid_audio` on malformed base64), cancel active `turn_runner` + any prior `active_voice_task`, then spawn `active_voice_task = asyncio.create_task(_handle_voice_turn(...))` so the WebSocket `receive_json()` loop stays immediately responsive to `CANCEL_TURN` while CPU Whisper runs.
  - Inside `_handle_voice_turn`: call `await stt.transcribe(...)`, check `not asyncio.current_task().cancelled()`, validate non-empty `transcript` (else emit recoverable `empty_transcript`), emit `VOICE_TRANSCRIPT`, call `orchestrator.prepare_user_turn(transcript, pointed_element=pointed, source="voice")`, and call `await turn_runner.start_turn(prepared)`.

- [ ] **Step 4: Run full offline backend test suite**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q`
Expected: PASS (55+ offline tests, 0 failures).

- [ ] **Step 5: Commit**

```powershell
git add backend/app/models/session.py backend/app/session/prompts.py backend/app/session/orchestrator.py backend/app/api/ws_session.py backend/tests/test_voice_pipeline.py; if ($LASTEXITCODE -eq 0) { git commit -m "feat(voice): add cancellable WS STT task, VOICE_TRANSCRIPT event, and quiz intents" }
```

---

### Task 2: Offline Vite `/vad/*` Static Asset Plugin, Direct 16 kHz Int16 PCM WAV Encoder & Browser `VadController`

**Files:**
- Modify: `frontend/vite.config.ts`
- Create: `frontend/src/audio/wavEncoder.ts`
- Create: `frontend/src/audio/vadController.ts`
- Test: `frontend/src/audio/wavEncoder.test.ts`
- Test: `frontend/src/audio/vadController.test.ts`

**Interfaces:**
- Consumes: `@ricky0123/vad-web` (`MicVAD`, `RealTimeVADOptions`) and `onnxruntime-web` static files from `frontend/node_modules/`; `backend/app/providers/stt.py:decode_wav_to_16k_float32` 16-bit PCM WAV contract (`format=1`, `sample_width=2`, `16000` Hz mono).
- Produces:
  - `frontend/vite.config.ts`: `localVadAssetsPlugin()` serving `/vad/<filename>` in `vite` dev & `vite preview` and copying allowlisted VAD/ORT files into `dist/vad/` on `vite build`.
  - `frontend/src/audio/wavEncoder.ts`:
    - `TARGET_SAMPLE_RATE = 16000`
    - `downsampleFloat32(samples: Float32Array, sourceSampleRate: number, targetSampleRate?: number): Float32Array`
    - `encodeWav16kMonoPcm16(samples: Float32Array, sourceSampleRate?: number): ArrayBuffer`
    - `arrayBufferToBase64(buffer: ArrayBuffer): string`
    - `encodePcmToWavBase64(samples: Float32Array, sourceSampleRate?: number): { audioB64: string; durationMs: number; sampleCount16k: number }`
  - `frontend/src/audio/vadController.ts`:
    - `ECHO_CANCELLED_AUDIO_CONSTRAINTS` (`{ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }`)
    - `DEFAULT_VAD_TUNING` (`model: "v5"`, `baseAssetPath: "/vad/"`, `onnxWASMBasePath: "/vad/"`, `positiveSpeechThreshold: 0.75`, `negativeSpeechThreshold: 0.60`, `minSpeechMs: 360`, `preSpeechPadMs: 320`, `redemptionMs: 900`, `MIN_PTT_DURATION_MS: 180`)
    - `VadBargeInSource = "vad" | "ptt"`
    - `VadControllerErrorCode = "mic_permission_denied" | "mic_unavailable" | "vad_init_failed"`
    - `VadControllerError { code: VadControllerErrorCode; message: string }`
    - `SpeechSegmentPayload { audioB64: string; durationMs: number; source: VadBargeInSource }`
    - `VadControllerCallbacks { onBargeInStart: (source: VadBargeInSource) => void; onSpeechSegment: (payload: SpeechSegmentPayload) => void; onCaptureCancelled?: (reason: "too_short" | "aborted" | "error") => void; onVadMisfire?: () => void; onError?: (err: VadControllerError) => void }`
    - `VadControllerLike { startAutoVad(): Promise<boolean>; stopAutoVad(): Promise<void>; startPushToTalk(): Promise<boolean>; stopPushToTalk(): Promise<void>; abortPushToTalk(): Promise<void>; isAutoVadActive(): boolean; isPttActive(): boolean; destroy(): Promise<void> }`
    - `class VadController implements VadControllerLike` (accepting injectable `VadControllerDeps` for unit testing `createMicVad`, `getUserMedia`, `createPcmCapture`).

- [ ] **Step 1: Write failing tests in `wavEncoder.test.ts` and `vadController.test.ts`**

1. In `frontend/src/audio/wavEncoder.test.ts`:
   - `encodes_16khz_float32_to_valid_riff_pcm16_wav_header_and_clamped_int16_samples`:
     - Encodes `[0, 0.5, -0.5, 1.5, -1.5]` at `16000` Hz; parses the `DataView` and asserts:
       - Bytes `0..3` = `"RIFF"`, `8..11` = `"WAVE"`, `12..15` = `"fmt "`, `16` (`uint32`) = `16`, **`20` (`uint16` AudioFormat) = `1` (PCM, NOT `3` float!)**, `22` (`uint16` NumChannels) = `1`, `24` (`uint32` SampleRate) = `16000`, `28` (`uint32` ByteRate) = `32000`, `32` (`uint16` BlockAlign) = `2`, **`34` (`uint16` BitsPerSample) = `16`**, `36..39` = `"data"`, `40` (`uint32`) = `10` bytes (`5 * 2`).
       - Int16 samples equal `[0, 16383, -16384, 32767, -32768]` (clamping out-of-range `±1.5`).
   - `downsamples_48khz_pcm_to_16khz_mono_with_preserved_duration_and_sine_energy`:
     - Generates 1.0 second (`48000` samples) of a 440 Hz sine wave at `48000` Hz; calls `encodePcmToWavBase64(samples, 48000)` and asserts `sampleCount16k === 16000`, `Math.round(durationMs) === 1000`, and decoded WAV byte length === `44 + 32000`.
   - `encodes_large_12_second_utterance_to_base64_without_call_stack_overflow`:
     - Encodes `192000` samples (12s @ 16 kHz = 384 KB WAV) via `encodePcmToWavBase64` without throwing `RangeError`, and verifies `atob(audioB64).slice(0, 4) === "RIFF"`.
2. In `frontend/src/audio/vadController.test.ts`:
   - `cough_or_clap_firing_onSpeechStart_then_onVADMisfire_never_triggers_barge_in`:
     - Starts `Auto-VAD` with fake `MicVAD` capturing passed `RealTimeVADOptions`.
     - Asserts `positiveSpeechThreshold === 0.75`, `negativeSpeechThreshold === 0.60`, `minSpeechMs === 360`, `baseAssetPath === "/vad/"`, `onnxWASMBasePath === "/vad/"`, and `submitUserSpeechOnPause === false`.
     - Fires `options.onSpeechStart()` followed by `options.onVADMisfire()`: asserts `onBargeInStart` was called **0 times** and `onSpeechSegment` **0 times** (only `onVadMisfire` fired).
   - `confirmed_speech_onSpeechRealStart_fires_barge_in_and_onSpeechEnd_emits_pcm16_wav`:
     - Fires `options.onSpeechStart()` (0 barge-ins) -> `options.onSpeechRealStart()` (asserts `onBargeInStart("vad")` called immediately once) -> `options.onSpeechEnd(new Float32Array(8000).fill(0.25))` (asserts `onSpeechSegment` receives `source: "vad"`, `durationMs === 500`, and valid `"RIFF"` PCM16 base64 WAV).
   - `push_to_talk_pauses_auto_vad_without_double_submit_records_raw_pcm_and_resumes_auto_vad`:
     - While `Auto-VAD` is active, calls `startPushToTalk()` -> asserts `micVad.pause()` was called, pushes 400 ms of `48000` Hz PCM frames into fake `PcmCapture`, calls `stopPushToTalk()` -> asserts `onSpeechSegment` emits `source: "ptt"` (`16000` Hz WAV) and `micVad.start()` resumes Auto-VAD cleanly.
   - `short_accidental_ptt_tap_under_180ms_discards_clip_and_notifies_cancelled`:
     - Pushes only 80 ms of frames during PTT and calls `stopPushToTalk()` -> asserts `onSpeechSegment` is NOT called and `onCaptureCancelled("too_short")` fires.
   - `mic_permission_denied_surfaces_clean_error_and_destroy_stops_all_media_tracks`:
     - When `getUserMedia` rejects with `DOMException("Permission denied", "NotAllowedError")`, emits `onError({ code: "mic_permission_denied", ... })` and returns `false`; on `destroy()`, stops all `MediaStreamTrack`s (`track.stop()`) and destroys `MicVAD`.

- [ ] **Step 2: Run new tests to verify they fail**

Run: `Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npx vitest run src/audio/wavEncoder.test.ts src/audio/vadController.test.ts --reporter=dot`
Expected: FAIL (modules do not exist yet).

- [ ] **Step 3: Implement `localVadAssetsPlugin` in `vite.config.ts`, `wavEncoder.ts`, and `vadController.ts`**

- In `frontend/vite.config.ts`:
  - Add `localVadAssetsPlugin(): Plugin` using Node stdlib `node:fs` and `node:path` (resolved relative to `import.meta.dirname` / `fileURLToPath(new URL(".", import.meta.url))`):
    - Build an allowlisted lookup `Map<string, string>` mapping exact filenames (`vad.worklet.bundle.min.js`, `silero_vad_v5.onnx`, `silero_vad_legacy.onnx` from `node_modules/@ricky0123/vad-web/dist`, plus every `ort-wasm*.wasm` and `ort-wasm*.mjs` file discovered in `node_modules/onnxruntime-web/dist`) to their absolute file paths.
    - Register middleware on both `configureServer` and `configurePreviewServer` handling `/vad/<name>` (`GET`/`HEAD`): look up `path.posix.basename(urlPath)` in the allowlist map (404 if absent), set `Content-Type` (`application/wasm` for `.wasm`, `text/javascript; charset=utf-8` for `.js`/`.mjs`, `application/octet-stream` for `.onnx`), and stream the file.
    - In `closeBundle()`: copy every allowlisted file into `<outDir>/vad/<filename>` (`fs.mkdirSync(..., { recursive: true })`, `fs.copyFileSync`) when building for production.
- In `frontend/src/audio/wavEncoder.ts`:
  - Implement box-average/linear downsampling in `downsampleFloat32` when `sourceSampleRate !== targetSampleRate`.
  - Implement `encodeWav16kMonoPcm16` writing the 44-byte RIFF `format = 1` Int16 little-endian header and clamped Int16 samples (`s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)`).
  - Implement chunked `arrayBufferToBase64` (`8192`-byte chunks) and `encodePcmToWavBase64`.
- In `frontend/src/audio/vadController.ts`:
  - Implement `VadController`:
    - Lazy-import `@ricky0123/vad-web` inside the default `createMicVad` dependency so jsdom never touches `onnxruntime-web` unless unmocked Auto-VAD runs in a real browser.
    - Pass `ECHO_CANCELLED_AUDIO_CONSTRAINTS` (`echoCancellation: true`, `noiseSuppression: true`, `autoGainControl: true`, `channelCount: 1`), `DEFAULT_VAD_TUNING`, `submitUserSpeechOnPause: false`, and `ortConfig` (`ort.env.wasm.numThreads = 1; ort.env.logLevel = "error"`).
    - Wire `onSpeechRealStart` -> `callbacks.onBargeInStart("vad")`, `onVADMisfire` -> `callbacks.onVadMisfire?.()`, and `onSpeechEnd(audio)` -> `encodePcmToWavBase64(audio, 16000)` -> `callbacks.onSpeechSegment({ audioB64, durationMs, source: "vad" })` (ignoring `onSpeechEnd` if PTT took over mid-utterance).
    - Implement raw-PCM Push-to-Talk capture (`createPcmCapture` default using `getUserMedia(ECHO_CANCELLED_AUDIO_CONSTRAINTS)` + `AudioContext` + `ScriptProcessorNode(2048, 1, 1)` muted zero-gain sink collecting `Float32Array` chunks so noisy-room PTT never depends on Silero thresholds; keep the PTT stream/context warm across holds during the session and stop all tracks on `destroy()`!).
    - Ensure `startPushToTalk()` pauses active `MicVAD` first, `stopPushToTalk()` concatenates collected PCM chunks, rejects `< 180 ms` taps via `onCaptureCancelled?.("too_short")`, encodes `encodePcmToWavBase64(concat, sampleRate)`, emits `onSpeechSegment`, and resumes `MicVAD` if Auto-VAD mode is still enabled.

- [ ] **Step 4: Run tests and production build check (verifying `dist/vad/` offline assets)**

Run:
```powershell
Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npx vitest run src/audio/wavEncoder.test.ts src/audio/vadController.test.ts --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build; Test-Path dist\vad\silero_vad_v5.onnx, dist\vad\vad.worklet.bundle.min.js, dist\vad\ort-wasm-simd-threaded.wasm }
```
Expected: PASS, `vite build` exits `0`, and `Test-Path` prints `True`, `True`, `True`.

- [ ] **Step 5: Commit**

```powershell
git add frontend/vite.config.ts frontend/src/audio/wavEncoder.ts frontend/src/audio/vadController.ts frontend/src/audio/wavEncoder.test.ts frontend/src/audio/vadController.test.ts; if ($LASTEXITCODE -eq 0) { git commit -m "feat(audio): add offline Vite VAD asset plugin, PCM16 WAV encoder, and VadController" }
```

---

### Task 3: `sessionStore` Voice Barge-In, `useVoiceTutor` Hook & `LessonSidebar` / `TutorView` Voice Controls

**Files:**
- Modify: `frontend/src/types/session.ts:6-215`
- Modify: `frontend/src/state/sessionStore.ts:68-1082`
- Create: `frontend/src/hooks/useVoiceTutor.ts`
- Modify: `frontend/src/components/LessonSidebar.tsx:180-430`
- Modify: `frontend/src/components/TutorView.tsx:15-997`
- Test: `frontend/src/hooks/useVoiceTutor.test.tsx`
- Modify: `frontend/src/state/sessionStore.test.ts`
- Modify: `frontend/src/components/TutorView.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`VOICE_TRANSCRIPT` WS event, `"quiz"` mode, `"quiz_hint" | "quiz_finish"` triggers); Task 2 (`VadController`, `VadControllerCallbacks`, `VadControllerLike`, `VadBargeInSource`); Phase 4 `TutorAudioPlayer` (`stopAll`, `resume`), `WhiteboardLayoutEngine`, `getVisibleBoardSummary`, `PointedElement`; visual tokens & voice control layout in `Reference A`.
- Produces:
  - `frontend/src/types/session.ts`: `MicMode = "off" | "auto-vad"`, `VoiceCaptureSource = "vad" | "ptt" | null`, updated `SessionMode` & `InterruptionTrigger`, and `VOICE_TRANSCRIPT` in `ServerWsMessage`.
  - `frontend/src/state/sessionStore.ts`:
    - State: `micMode: MicMode` (hydrated from `localStorage["tutor.micMode"]`, default `"off"`), `activeVoiceCapture: VoiceCaptureSource`, `latchedPointedElement: PointedElement | null`.
    - Actions: `setMicMode(mode: MicMode): void`, `beginVoiceBargeIn(source: "vad" | "ptt"): void`, `completeVoiceBargeIn(audioB64: string, filename?: string): void`, `cancelVoiceCapture(errorMessage?: string | null): void`.
  - `frontend/src/hooks/useVoiceTutor.ts`:
    - `isEditableKeyboardTarget(target: EventTarget | null): boolean`
    - `useVoiceTutor(options?: UseVoiceTutorOptions): VoiceTutorControls` (`{ micMode, isVoiceInitializing, activeVoiceCapture, toggleAutoVad, startPttPress, endPttPress }`).
  - `frontend/src/components/LessonSidebar.tsx` & `frontend/src/components/TutorView.tsx`: Live `Mic: Off | Auto-VAD` toggle pill + `Hold Space` Push-to-Talk button (expanded Card 1 + collapsed 48px rail) styled per `Reference A`.

- [ ] **Step 1: Write failing tests in `sessionStore.test.ts`, `useVoiceTutor.test.tsx`, and `TutorView.test.tsx`**

1. In `frontend/src/state/sessionStore.test.ts`, add:
   - `voice_barge_in_halts_audio_discards_queued_beats_latches_pointer_and_renders_voice_transcript`:
     - Streams `TURN_STARTED("t1")` + `BEAT_ACTIONS` for `b1` and `b2`. While `b1` is speaking (drawn on board, `b2` still queued in `workQueue`) and `pointedElement` is `{ semanticId: "arrow_1", label: "VPN Arrow", kind: "arrow" }`, calls `store.getState().beginVoiceBargeIn("vad")`:
       - Asserts `audioPlayer.stopAll()` ran synchronously, `status === "listening"`, `b2` is discarded and never drawn, and WS immediately received `CANCEL_TURN` + `COMMITTED_BOARD_SYNC` (`active_canvas_ids` containing ONLY `b1`).
     - Simulates cursor drifting off the arrow (`setPointedElement(null)`), then calls `completeVoiceBargeIn("UklGRg==")`:
       - Asserts WS receives `USER_VOICE_AUDIO` with `pointed_element: { semantic_id: "arrow_1", label: "VPN Arrow", kind: "arrow" }` (latched pointer preserved!) and `status === "thinking"`.
     - Server emits `VOICE_TRANSCRIPT` (`{ type: "VOICE_TRANSCRIPT", text: "Wait, what does that arrow mean?", language: "en", duration_s: 1.9 }`):
       - Asserts `lessonTrack` immediately appends `{ kind: "user", text: "Wait, what does that arrow mean?", language: "en" }`.
     - Server emits recoverable `ERROR` (`code: "empty_transcript"`): asserts `status` returns cleanly to `"idle"` (not stuck on `"thinking"` or `"error"`).
2. Create `frontend/src/hooks/useVoiceTutor.test.tsx`:
   - `space_keydown_triggers_synchronous_barge_in_ignores_key_repeat_and_sends_wav_on_keyup`:
     - Mounts hook with active session + fake `VadControllerLike`; dispatches `window` `keydown` `{ code: "Space", repeat: false }`, followed by `{ code: "Space", repeat: true }`:
       - Asserts `beginVoiceBargeIn("ptt")` and `controller.startPushToTalk()` each ran **once** synchronously on initial keydown.
     - Dispatches `window` `keyup` `{ code: "Space" }` -> fake controller emits `{ audioB64: "UklGRg==", durationMs: 620, source: "ptt" }` -> asserts `USER_VOICE_AUDIO` sent over WS.
   - `space_inside_text_input_textarea_or_excalidraw_text_editor_never_triggers_ptt`:
     - Focuses `<input aria-label="Ask the tutor">`, `<textarea>`, and `<div class="excalidraw-textEditorContainer"><textarea /></div>`, firing `keydown` `{ code: "Space" }` on each -> asserts `defaultPrevented === false` and `startPushToTalk` called **0 times**.
   - `window_blur_during_space_hold_aborts_or_stops_ptt_and_unmount_destroys_controller`:
     - Holds `Space`, fires `window` `blur` -> asserts `stopPushToTalk()` runs immediately so mic cannot stick open; unmounting calls `controller.destroy()`.
3. In `frontend/src/components/TutorView.test.tsx`, add:
   - `voice_controls_toggle_auto_vad_and_space_ptt_interrupts_active_beat_with_pointer_context`:
     - Renders `<TutorView />` on an active session (verifying default `Mic: Off` pill + `Hold Space` button without touching `navigator.mediaDevices` on mount so all existing Phase 4 tests stay untouched!).
     - Hovers a drawn shape, holds and releases `Space` (or presses `Hold Space` button) while a beat is speaking -> verifies status switches to `Listening`, `CANCEL_TURN` + `COMMITTED_BOARD_SYNC` + `USER_VOICE_AUDIO` fire, and incoming `VOICE_TRANSCRIPT` renders `You: Wait, explain this arrow` in `LessonSidebar`.

- [ ] **Step 2: Run new tests to verify they fail**

Run: `Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npx vitest run src/state/sessionStore.test.ts src/hooks/useVoiceTutor.test.tsx src/components/TutorView.test.tsx --reporter=dot`
Expected: FAIL (`beginVoiceBargeIn` and `useVoiceTutor` do not exist yet).

- [ ] **Step 3: Implement `types/session.ts`, `sessionStore.ts`, `useVoiceTutor.ts`, `LessonSidebar.tsx`, and `TutorView.tsx`**

Follow `Reference A` tokens and voice UI specifications:
- In `frontend/src/types/session.ts`:
  - Add `"quiz"` to `SessionMode`, `"quiz_hint" | "quiz_finish"` to `InterruptionTrigger`, `MicMode`, `VoiceCaptureSource`, and `VOICE_TRANSCRIPT` to `ServerWsMessage`.
- In `frontend/src/state/sessionStore.ts`:
  - Hydrate `micMode` safely from `localStorage.getItem("tutor.micMode") === "auto-vad" ? "auto-vad" : "off"`.
  - Implement `setMicMode`, `beginVoiceBargeIn`, `completeVoiceBargeIn`, and `cancelVoiceCapture`:
    - `beginVoiceBargeIn(source)` latches `latchedPointedElement = get().pointedElement`, calls `cancelLocalTurn(true)`, updates `{ activeVoiceCapture: source, latchedPointedElement, status: "listening", isPaused: false, lastError: null }`, and sends `CANCEL_TURN` + `COMMITTED_BOARD_SYNC`.
    - `completeVoiceBargeIn(audioB64, filename = "speech.wav")` resolves `pointed = get().pointedElement ?? get().latchedPointedElement`, clears `{ activeVoiceCapture: null, latchedPointedElement: null }`, re-sends `COMMITTED_BOARD_SYNC` if `pointed` differs from speech-start, sets `{ status: "thinking", isPaused: false }`, calls `audioPlayer.resume()`, and sends `USER_VOICE_AUDIO`.
    - `cancelVoiceCapture(errorMessage)` clears `{ activeVoiceCapture: null, latchedPointedElement: null }`, sets `status: "idle"` (unless a fatal error applies), and sets `lastError` when `errorMessage` is provided.
  - Handle `VOICE_TRANSCRIPT` in `handleServerMessage` (pushing `kind: "user"` item to `lessonTrack`) and handle `ERROR` codes `empty_transcript` (reset `status: "idle"`, surface non-blocking `lastError`) and `stt_not_installed` (revert `micMode` to `"off"`, surface `lastError` with install hint).
- In `frontend/src/hooks/useVoiceTutor.ts`:
  - Instantiate one `VadController` ref when a session is active (`Boolean(sessionId) && snapshot?.mode !== "ended"`), wiring:
    - `onBargeInStart: (src) => beginVoiceBargeIn(src)`
    - `onSpeechSegment: ({ audioB64 }) => completeVoiceBargeIn(audioB64)`
    - `onCaptureCancelled: () => cancelVoiceCapture(null)`
    - `onError: (err) => { setMicMode("off"); cancelVoiceCapture(err.message); }`
  - Keep `Auto-VAD` synchronized with `micMode` (`"auto-vad"` -> `startAutoVad()`, `"off"` -> `stopAutoVad()`).
  - Bind `window` `keydown`, `keyup`, and `blur` listeners for `Space` Push-to-Talk:
    - Guard with `isEditableKeyboardTarget(ev.target)` checking `INPUT`, `TEXTAREA`, `SELECT`, `BUTTON`, `A`, `isContentEditable`, and `.closest?.(".excalidraw-textEditorContainer, [contenteditable='true']")`.
    - On `Space` `keydown` (`!ev.repeat`, no `ctrlKey`/`altKey`/`metaKey`, `wsConnected`): `ev.preventDefault()`, call `beginVoiceBargeIn("ptt")` **synchronously** (`<20 ms`), and start `controller.startPushToTalk()`.
    - On `Space` `keyup` or `window` `blur`: stop active PTT via `controller.stopPushToTalk()`.
  - Cleanly `destroy()` controller on session leave/end or unmount.
- In `frontend/src/components/LessonSidebar.tsx` & `frontend/src/components/TutorView.tsx`:
  - Call `const voice = useVoiceTutor();` inside `TutorView` and pass `voice` props into `<LessonSidebar voice={voice} />` (with safe optional default so `<LessonSidebar />` can also render standalone in tests if needed).
  - Replace `Mic: Phase 5` in `LessonSidebar` (`Reference A`) with the `Mic: Off | Auto-VAD` toggle button (`data-testid="mic-auto-vad-toggle"`) and `Hold Space` Push-to-Talk button (`data-testid="ptt-space-button"`, supporting pointer hold + keyboard `Space` active state), plus a compact mic toggle icon button in the collapsed `48px` sidebar rail.

- [ ] **Step 4: Run full frontend test suite + TypeScript production build + full backend offline test suite**

Run:
```powershell
Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
And:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\backend\tests -m "not live" -q
```
Expected: 100% PASS across all 13 frontend test suites (65+ tests) and all backend offline suites (55+ tests), `tsc -b && vite build` exits `0`.

- [ ] **Step 5: Commit**

```powershell
git add frontend/src/types/session.ts frontend/src/state/sessionStore.ts frontend/src/hooks/useVoiceTutor.ts frontend/src/components/LessonSidebar.tsx frontend/src/components/TutorView.tsx frontend/src/hooks/useVoiceTutor.test.tsx frontend/src/state/sessionStore.test.ts frontend/src/components/TutorView.test.tsx; if ($LASTEXITCODE -eq 0) { git commit -m "feat(voice): wire instant voice barge-in, Space PTT, and LessonSidebar mic controls" }
```

---

## Verification Plan

### 1. Offline Automated Backend Tests (Zero GPU/Network)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: 100% PASS across all Phase 1–5 offline suites (`test_system.py`, `test_llm_vision_providers.py`, `test_providers.py`, `test_vault.py`, `test_docling_prep.py`, `test_prep_pipeline.py`, `test_dsl_and_boards.py`, `test_context_budget.py`, `test_ws_session.py`, `test_voice_pipeline.py`), exit code `0`.

### 2. Automated Frontend Tests & Offline Asset Bundle Check
```powershell
Set-Location D:\projects\local-ai-tutor\.worktrees\phase-5-voice-barge-in\frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build; Test-Path dist\vad\silero_vad_v5.onnx, dist\vad\vad.worklet.bundle.min.js, dist\vad\ort-wasm-simd-threaded.wasm }
```
Expected: 100% PASS across all 13 frontend test files (`wavEncoder.test.ts`, `vadController.test.ts`, `useVoiceTutor.test.tsx`, plus all 10 Phase 1–4 suites); `vite build` exits `0` and copies offline VAD/ORT assets into `dist/vad/`.

### 3. End-to-End Local STT + Live Browser Verification (Final Gate via `verification-before-completion`)
1. Start FastAPI (`:8000`), Vite (`:5173`), and `llama-server` (`:8080` / configured URL), and verify `nvidia-smi` VRAM stays `< 3,800 MiB` (`faster-whisper` `small.en` strictly on CPU `int8`).
2. Verify `/vad/silero_vad_v5.onnx`, `/vad/vad.worklet.bundle.min.js`, and `/vad/ort-wasm-simd-threaded.wasm` return HTTP `200` from Vite (`http://localhost:5173/vad/...`) with zero external CDN requests.
3. Run a live WebSocket voice round-trip smoke check sending a synthesized/recorded 16-bit PCM 16 kHz English `.wav` utterance with `pointed_element` to `/ws/session/{id}`: confirm `faster-whisper` (`small.en` CPU `int8`) emits `VOICE_TRANSCRIPT`, `TurnRunner` streams Beat 1 + TTS audio within `< 7.0s`, and `CANCEL_TURN` halts generation in `< 100 ms`.
4. Dispatch Antigravity `browser` subagent (`Model: "flash"`) to `http://localhost:5173`:
   - Confirm default `Whiteboard` Sandbox view renders cleanly with zero regressions.
   - Start a prepared English CS lecture in `Live Tutor`, verify `Mic: Off` + `Hold Space` controls render in `LessonSidebar` (expanded and collapsed `48px` rail), verify typing spaces inside `Ask a question...` input types normal spaces without triggering Push-to-Talk, and verify holding `Space` (or pressing `Hold Space`) switches status to `Listening` (`<200 ms`) while halting active beat playback.
   - Clean up any temporary smoke session/board/telemetry files created during verification and stop background dev servers cleanly.

### 4. Final Whole-Branch Review (Per `subagent-driven-development`)
Run `review-package.ps1 -Exclude 'frontend/package-lock.json' docs/plans/2026-12-26-phase-5-voice-pipeline-barge-in-plan.md <MERGE_BASE> HEAD` and dispatch **1 fresh whole-branch reviewer on `Gemini Carbon (High)`** (or `Gemini Neon (High)`) with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.

---

## Reference

### A. Baked Voice & Playback UI Spec (From `DESIGN.md` §2, §4.1, §6)

#### 1. Semantic CSS Tokens (`frontend/src/styles/tokens.css` — Use Existing Variables Directly)
- Surfaces & Borders: `--bg-app` (`#0F1117`), `--bg-surface` (`#161B22`), `--bg-elevated` (`#1F2631`), `--border-subtle` (`#2A313D`).
- Text & Fonts: `--text-primary` (`#E6EDF3`), `--text-secondary` (`#9BA3B0`), `--font-sans` (`11.5px`–`12px` `500`/`600` pills), `--font-mono`.
- Voice & Playback State Colors:
  - Active Mic / `Listening` (`Auto-VAD` armed or `Space` PTT held): `--state-listening` (`#22C55E`, subtle active fill `rgba(34, 197, 94, 0.14)`).
  - Tutor `Speaking`: `--state-speaking` (`#38BDF8`).
  - Tutor `Thinking`: `--accent-main` (`#4F8CFF`).
  - `Paused`: `--accent-branch` (`#F59E0B`).
  - Error / denied mic warning banner: `--state-warn` (`#EF4444`, non-blocking inline strip — zero modal popups).

#### 2. `LessonSidebar` Voice & Playback Card Anatomy
- **Top Status & Voice Row (Expanded `320px` Card 1):**
  - Left: `8px` status dot (`meta.color`) + `data-testid="tutor-status-label"` (`Idle` | `Speaking` | `Listening` | `Thinking` | `Paused` | `Error`).
  - Right:
    1. **Auto-VAD Toggle Button (`data-testid="mic-auto-vad-toggle"`):**
       - `micMode === "off"`: `MicOff` Lucide icon (`12px`) + label `Mic: Off` (`background: var(--bg-elevated)`, `border: 1px solid var(--border-subtle)`, `color: var(--text-secondary)`).
       - `micMode === "auto-vad"`: `Mic` Lucide icon (`12px`) + label `Mic: Auto-VAD` (`background: rgba(34, 197, 94, 0.14)`, `border: 1px solid var(--state-listening)`, `color: var(--text-primary)`). While `isVoiceInitializing` is true, show `Mic: Loading...` and disable double-clicks.
    2. Collapse chevron button (`24x24px`).
- **Push-to-Talk & Playback Controls Row (Expanded `320px` Card 1):**
  - **`Hold Space` Push-to-Talk Button (`data-testid="ptt-space-button"`):**
    - Height `26px`, `borderRadius: 5px`, `fontSize: 11.5px`, `fontWeight: 600`, wired to `onPointerDown` -> `startPttPress` and `onPointerUp`/`onPointerCancel`/`onPointerLeave` -> `endPttPress`, disabled when `!wsConnected`.
    - Idle state: `background: var(--bg-elevated)`, `border: 1px solid var(--border-subtle)`, `color: var(--text-primary)`, label `Hold Space`.
    - Active PTT (`activeVoiceCapture === "ptt"`): `background: rgba(34, 197, 94, 0.18)`, `border: 1px solid var(--state-listening)`, `color: var(--state-listening)`, label `Listening (Space)...`.
  - Existing Phase 4 playback controls remain right alongside without layout jump: `Pause`/`Resume`, `Playback speed` (`0.75x`–`1.75x`), `Mute`/`Unmute`, `Replay`, and `Redraw Simpler`.
- **Collapsed `48px` Icon Rail:**
  - Include a `30x30px` icon button (`aria-label={micMode === "auto-vad" ? "Disable Auto-VAD" : "Enable Auto-VAD"}`) displaying `Mic` (`--state-listening` border when armed) / `MicOff` right above the `Pause` and `Mute` rail buttons.
