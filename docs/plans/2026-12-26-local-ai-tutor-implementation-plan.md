# Local Personal AI CS Tutor — Implementation Plan

- **Date:** 2026-12-26
- **Design Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md`
- **Workspace Root:** `D:\projects\local-ai-tutor`
- **Target Builder:** AI coding agents (Antigravity / Google AI Pro)
- **Hardware Guardrails:** Windows (PowerShell), i5-6440HQ (4C/4T), Quadro M3000M (4 GB VRAM), 16 GB DDR4 RAM
- **Initial STT Scope:** English (`faster-whisper` `small.en`, CPU `int8`) active first; Egyptian Arabic (`ar-EG`) wired via the same language-aware STT registry so adding the model later requires zero refactoring.

---

## 0. Workspace Layout & Agent Rules

Open **`D:\projects\local-ai-tutor`** (the monorepo root) in Antigravity—not `backend\`. Keeping backend, frontend, docs, and spikes in one workspace lets agents synchronize REST/WebSocket schemas, Whiteboard DSL types, and Git commits cleanly.

```text
D:\projects\local-ai-tutor\
├── AGENTS.md                        # Concise guardrails for AI agents (VRAM, DSL, Python 3.12)
├── start-tutor.ps1                  # One-click dev launcher (backend + frontend + optional llama-server)
├── docs\
│   ├── specs\2026-12-25-local-ai-tutor-design.md
│   └── plans\2026-12-26-local-ai-tutor-implementation-plan.md
├── spikes\                          # Phase 0 throwaway hardware & DSL benchmarks
│   ├── bench_pipeline.py
│   └── test_dsl.py
├── backend\                         # Python 3.12 (.venv already created with CPU-only torch)
│   ├── .venv\
│   ├── config.local.json            # User settings (gitignored)
│   ├── app\
│   │   ├── main.py
│   │   ├── config.py
│   │   ├── models\                  # Pydantic schemas (dsl.py, session.py, settings.py)
│   │   ├── providers\               # Swappable adapters (llm.py, vision.py, stt.py, tts.py)
│   │   ├── vault\                   # Obsidian vault manager (<Vault>/AI-Tutor/)
│   │   ├── prep\                    # Isolated Docling subprocess + diagram grounder + lesson builder
│   │   ├── session\                 # Orchestrator, context budgeter, handoff, quiz grader
│   │   ├── reflection\              # Telemetry logger + post-session profile updater
│   │   └── api\                     # REST routes + WebSocket live tutor endpoint
│   └── tests\
└── frontend\                        # Vite + React + TypeScript + Excalidraw
    ├── package.json
    └── src\
        ├── types\                   # Mirrors backend DSL & WS message contracts
        ├── whiteboard\              # Excalidraw wrapper, deterministic layout engine, pointer tracker
        ├── audio\                   # Silero VAD, WebRTC echo-cancelled mic, barge-in audio player
        ├── state\                   # Session, branch stack, quiz, and settings stores
        └── components\              # PrepView, TutorView, QuizPanel, ReflectionModal, SettingsDrawer
```

### Non-Negotiable Rules for `AGENTS.md`
Create `D:\projects\local-ai-tutor\AGENTS.md` before Phase 1 with these exact constraints:
1. **Python environment:** Always use `backend\.venv\Scripts\python.exe` (Python 3.12). Never install CUDA PyTorch—keep CPU-only `torch` so VRAM stays 100% free for `llama-server`.
2. **4 GB VRAM ceiling:** Never load Whisper, Piper, Docling, or `mmproj` onto CUDA. Only `llama-server` uses the GPU (`-c 6144`, live thinking disabled).
3. **No raw Excalidraw coordinates from the LLM:** The LLM only emits the high-level Whiteboard Command DSL; all coordinates and Excalidraw elements are computed deterministically on the frontend.
4. **Excalidraw Vite CSS:** Always import `@excalidraw/excalidraw/index.css` and call `convertToExcalidrawElements(..., { regenerateIds: false })` to preserve `semanticId` links.
5. **Single-user localhost:** Skip auth/RBAC/multi-tenancy boilerplate. Keep code modular, small, and directly testable.

---

## Phase 0 — Early Validation Spikes (Do Before Scaffolding Full App)

> **Goal:** Prove latency, VRAM safety, and 4B JSON/DSL reliability on your exact laptop before writing UI glue. Keep scripts minimal and throwaway inside `spikes/`.

### Task 0.1 — Hardware Latency & VRAM Benchmark (`spikes/bench_pipeline.py`)
- **What to build:** A single Python script that runs a realistic live voice turn sequentially:
  1. Transcribe a 4-second English `.wav` sample using `faster-whisper` (`small.en`, `device="cpu"`, `compute_type="int8"`).
  2. Send a ~2,000-token mock OS Paging prompt to `http://127.0.0.1:8080/v1/chat/completions` with thinking disabled (`extra_body={"chat_template_kwargs": {"enable_thinking": False}}`) and measure time-to-first-token (TTFT) and tokens/sec for a ~120-token reply.
  3. Synthesize the first sentence with `piper-tts` (`D:\ai-cache\piper-voices\en_US-lessac-medium.onnx`) and measure audio synthesis time.
- **Pass criteria:**
  - `STT + TTFT + first-sentence TTS` < **5.0 seconds** (hard ceiling: 7.0s).
  - `nvidia-smi` VRAM stays below **3,800 MiB** with zero OOM or system-RAM layer thrashing.
- **Verification command:**
  ```powershell
  .\backend\.venv\Scripts\python.exe spikes\bench_pipeline.py
  ```

### Task 0.2 — Qwen 3.5 4B Whiteboard DSL Compliance Test (`spikes/test_dsl.py`)
- **What to build:** Test Qwen 3.5 4B generating a structured `TutorTurn` JSON containing `beats[]` (speech + DSL actions: `add_node`, `connect`, `add_table`, `highlight`, `annotate`, `replace_simplified`, `open_branch`, `close_branch`) across 3 CS prompts:
  1. Operating Systems: Virtual-to-Physical Page Table lookup.
  2. Data Structures: AVL Tree Right-Left Rotation.
  3. Computer Architecture: 5-Stage RISC Pipeline Hazard.
- **Critical check:** Verify whether your `llama-server` build strictly enforces `response_format={"type": "json_schema", ...}` vs. `{"type": "json_object", "schema": ...}` when thinking is disabled, and build a small JSON-extraction + Pydantic validation/retry helper for fallback safety.
- **Pass criteria:** 3/3 valid DSL payloads parsed by Pydantic with zero stray `<think>` tags and no invalid node references.
- **Verification command:**
  ```powershell
  .\backend\.venv\Scripts\python.exe spikes\test_dsl.py
  ```

---

## Phase 1 — Monorepo Scaffold, Config & Swappable Provider Registry

### Task 1.1 — Backend Core & `llama-server` Health/Launcher
- **Files:** `backend/app/main.py`, `backend/app/config.py`, `backend/app/models/settings.py`, `backend/app/api/system.py`.
- **Details:**
  - Persist settings in `backend/config.local.json` (Obsidian vault path, `llama-server` URL/exe/model/`mmproj` paths, provider selections, default language `en`).
  - Expose `GET /api/health` checking backend status, `llama-server` reachability (`/v1/models`), Obsidian vault path validity, and cached STT/TTS voice availability (`small.en` ready; `ar-EG` flagged as `not_downloaded` until user installs it).
  - Expose optional `POST /api/llama/start` and `POST /api/llama/stop` using saved paths and `-ngl 99 -c 6144 --no-mmproj-offload`.
- **Verification:** `uvicorn app.main:app --port 8000` responds cleanly at `GET http://127.0.0.1:8000/api/health`.

### Task 1.2 — Frontend Scaffold (Vite + React + TS + Excalidraw)
- **Files:** `frontend/package.json`, `frontend/vite.config.ts`, `frontend/src/App.tsx`, `frontend/src/whiteboard/ExcalidrawBoard.tsx`.
- **Details:**
  - Scaffold Vite React-TS app in `frontend/`.
  - Install `@excalidraw/excalidraw`, `lucide-react`, `zustand`, and `@ricky0123/vad-web`.
  - Mount `<Excalidraw />` full-height with `@excalidraw/excalidraw/index.css`, capturing `excalidrawAPI` ref and verifying programmatic `updateScene()`.
  - Configure Vite dev proxy (`/api` and `/ws` -> `http://127.0.0.1:8000`).
- **Verification:** `npm run dev` opens on `http://localhost:5173`, renders Excalidraw cleanly, and displays a green backend health pill.

### Task 1.3 — Swappable Provider Interfaces ($0 Offline-First + Online Toggles)
- **Files:** `backend/app/providers/{base.py, llm.py, vision.py, stt.py, tts.py, registry.py}`, `backend/tests/test_providers.py`.
- **Details:**
  - **`LLMProvider`:**
    - `LocalLlamaProvider` (default): OpenAI-compatible async `httpx` client pointing at `llama-server`, supporting streaming, `AbortEvent`/request cancellation, and `enable_thinking: False` for live mode.
    - `OpenAICompatibleProvider`: configurable base URL, model name, API key.
  - **`VisionProvider`:**
    - `LocalLlamaVisionProvider` (default): sends base64 PNG + prompt to `llama-server` (CPU-offloaded `mmproj`), returning clear `VisionUnavailableError` if no `mmproj` is loaded so quiz grading can trigger its verbal fallback.
    - `OpenAICompatibleVisionProvider` / `GeminiFreeVisionProvider`: $0 optional API toggle.
  - **`STTProvider`:**
    - `FasterWhisperCPUProvider` (default): lazy-loads `small.en` on CPU (`int8`, `vad_filter=True`). Maps `lang="ar-EG"` to `moeshawky/faster-whisper-small-egyptian-arabic` (raises clean `ModelNotInstalledError` with UI prompt if not yet downloaded).
    - `OpenAICompatibleSTTProvider`: optional API swap.
  - **`TTSProvider`:**
    - `PiperLocalTTSProvider` (default): runs Piper ONNX voices from `D:\ai-cache\piper-voices` (`en_US-lessac-medium.onnx`, `ar_JO-kareem-medium.onnx`) returning WAV bytes.
    - `EdgeTTSProvider` ($0 toggle): uses `edge-tts` (`en-US-AndrewNeural`, `ar-EG-ShakirNeural` / `ar-EG-SalmaNeural`) returning MP3 bytes.
- **Verification:** `pytest backend/tests/test_providers.py` passes (unit tests with mocks + optional live local smoke test).

---

## Phase 2 — Obsidian Vault Contract & Upfront PDF Lecture Prep

### Task 2.1 — Obsidian Vault Manager
- **Files:** `backend/app/vault/manager.py`, `backend/tests/test_vault.py`.
- **Details:**
  - Auto-initialize `<Vault>/AI-Tutor/{profile,lectures,sessions,boards,telemetry}` safely without touching other vault folders.
  - Read/write helpers for `learning-profile.md`, `reflection-history.md`, lecture `index.md` + `obj-XX-*.md`, session handoffs, `.excalidraw` JSON boards, and `.jsonl` telemetry logs.
- **Verification:** Unit tests against a `tmp_path` mock vault verify folder creation, slug uniqueness, and round-trip read/write.

### Task 2.2 — Isolated Docling PDF Extraction Subprocess
- **Files:** `backend/app/prep/docling_worker.py`, `backend/app/prep/runner.py`.
- **Details:**
  - Run Docling in a **dedicated subprocess** (`subprocess.run([sys.executable, "-m", "app.prep.docling_worker", ...])`) so all ~4–6 GB of layout-model RAM is guaranteed freed to Windows the moment extraction finishes.
  - Configure `PdfPipelineOptions`: `do_table_structure=True`, `generate_picture_images=True`, `images_scale=2.0`, `picture_area_threshold=0`, `bitmap_area_threshold=0`, plus optional OCR toggle (RapidOCR default; Tesseract `eng+ara` when Arabic/scanned mode is enabled) and `NFKC` Unicode normalization.
  - Export clean reading-order Markdown + save each cropped figure PNG into `<Vault>/AI-Tutor/lectures/<slug>/assets/` with page number and caption metadata.
- **Verification:** Run worker on a real 1–5 MB CS lecture PDF; verify Markdown output, preserved tables/code, cropped PNGs in `assets/`, and RAM drop after subprocess exit.

### Task 2.3 — Diagram Grounder & Objective Lesson Builder
- **Files:** `backend/app/prep/lesson_builder.py`, `backend/app/api/prep.py`.
- **Details:**
  - For each cropped diagram PNG in `assets/`, call the configured `VisionProvider` to produce a compact structured description (components, labels, arrows, relationships) saved to `assets/diagram-descriptions.json`.
  - Pass the grounded Markdown (diagrams replaced inline with their structured descriptions) to the configured `LLMProvider` (thinking/deep pass allowed here since it's offline prep) to split into **3–8 discrete Objective chunks** (`obj-01-*.md`, each capped at **≤1,200 tokens**):
    - Grounded concept facts & source citations (page numbers).
    - Key code blocks, equations, and diagram summaries.
    - Suggested visual teaching sequence.
    - End-of-objective Whiteboard Quiz prompt + explicit grading rubric.
  - Expose `POST /api/prep/upload`, `GET /api/prep/jobs/{id}` (progress stages: Extracting → Describing Diagrams → Building Objectives → Ready), and `GET/PUT /api/lectures/{slug}/objectives/{n}` for quick student review/edits.
- **Verification:** End-to-end API test converts a sample PDF into `index.md` + `obj-01-*.md` inside the vault with every objective ≤1,200 tokens.

### Task 2.4 — Frontend Lecture Prep & Sanity Preview UI
- **Files:** `frontend/src/components/PrepView.tsx`, `frontend/src/components/ObjectiveEditor.tsx`.
- **Details:**
  - Drag-and-drop upload for PDF / PPTX / DOCX / Markdown / images + toggle for OCR/scanned mode and Vision provider (Offline Local vs. $0 Vision API).
  - Step-by-step progress indicator.
  - Objective preview cards showing extracted equations/code/diagram notes with inline edit/save before clicking **Start Lesson (English / Egyptian Arabic)**.
- **Verification:** Upload a sample CS PDF in the browser, review/tweak Objective 1, and see changes persisted in Obsidian.

---

## Phase 3 — Whiteboard Command DSL & Deterministic Layout Engine

### Task 3.1 — Shared DSL & Beat Contract
- **Files:** `backend/app/models/dsl.py`, `frontend/src/types/dsl.ts`.
- **Details:** Define strict schemas for:
  - `Beat`: `{ beat_id, speech_text, pause_ms, actions: WhiteboardAction[] }`.
  - Actions: `add_node(id, kind: "box"|"ellipse"|"diamond"|"code"|"equation"|"note", label, content?, zone?)`, `connect(from_id, to_id, label?)`, `add_table(id, headers, rows, highlight_cells?)`, `highlight(ids, style: "focus"|"warn"|"success")`, `annotate(target_id, text)`, `replace_simplified(actions[])`, `open_branch(title)`, `close_branch()`.
  - Include a resilient JSON repair + partial-action sanitizer on the backend so one malformed action never crashes a live beat.

### Task 3.2 — Deterministic Excalidraw Layout Engine
- **Files:** `frontend/src/whiteboard/layoutEngine.ts`, `frontend/src/whiteboard/layoutEngine.test.ts`.
- **Details:**
  - Maintain a semantic scene graph (`Map<semanticId, BoundingBox>`).
  - Place new elements cleanly across zones (`header`, `left`, `center`, `right`, `bottom`, or auto-flow grid/column layout) with generous padding so boxes never overlap.
  - Convert DSL commands into Excalidraw skeletons and run `convertToExcalidrawElements(skeletons, { regenerateIds: false })`, attaching `customData: { semanticId, label, kind }` to every shape.
  - Render `table` as aligned grid cells with header shading and optional highlighted rows/cells; render `code` in monospace dark-tinted blocks; render `equation` cleanly formatted (or KaTeX-to-SVG image embed).
  - Implement `replace_simplified`: archive current elements off-canvas/in history, clear active area, and lay out the simpler diagram cleanly.
  - Smoothly pan/zoom viewport (`scrollToContent`) to newly drawn elements.
- **Verification:** Vitest unit tests verify non-overlapping bounding boxes for 3 CS layouts (Paging, Tree, Pipeline) plus interactive browser sandbox button rendering a mock lesson sequence.

### Task 3.3 — Semantic Pointer Tracker & `.excalidraw` Persistence
- **Files:** `frontend/src/whiteboard/pointerTracker.ts`, `frontend/src/whiteboard/sceneSerializer.ts`.
- **Details:**
  - Listen to Excalidraw `onPointerUpdate` and selection changes to hit-test against element bounding boxes in O(N) (typically <50 elements), exposing `pointedElement: { semanticId, label, kind } | null`.
  - Produce a compact text summary of **committed visible elements only** (`getVisibleBoardSummary()`) for the LLM prompt (<300 tokens).
  - Serialize/restore full `.excalidraw` JSON scenes for Obsidian storage and branch freezing.
- **Verification:** Hovering or clicking a drawn node displays `Pointing at: "Page Table Row 2" (tbl_pt_2)` in a debug indicator, and saving produces a file that opens cleanly in Obsidian's Excalidraw plugin.

---

## Phase 4 — Live Tutoring Engine, Streaming Beats & Branching

### Task 4.1 — Session Orchestrator & Context Budget Manager
- **Files:** `backend/app/session/orchestrator.py`, `backend/app/session/context_budget.py`, `backend/app/session/prompts.py`, `backend/tests/test_context_budget.py`.
- **Details:**
  - Assemble prompts strictly inside the **3,500–4,500 active token budget**:
    1. System prompt + DSL instructions (~500 tokens) + language rule (in `ar-EG`, speak Egyptian Arabic while keeping CS terms/code/equations in English on the board).
    2. Distilled `learning-profile.md` (~400 tokens).
    3. Current Objective chunk only (~1,000–1,200 tokens).
    4. Compact visible Board State + Pointer Context (~300 tokens).
    5. Rolling last 6–8 turns + compressed summary (~1,000–1,500 tokens).
  - **Automatic Obsidian Handoff:** When estimated tokens hit **75%** of budget (or on Objective transition / Language Switch), summarize prior turns + board state, save handoff to `<Vault>/AI-Tutor/sessions/`, reset dialogue buffer, and continue seamlessly.
  - Track hidden session telemetry in memory + append to `<Vault>/AI-Tutor/telemetry/<session>.jsonl` (interruption count, trigger type, branch topics, quiz outcomes).
- **Verification:** Unit tests verify prompt never exceeds 4,500 tokens and triggers automatic handoff cleanly at the 75% threshold.

### Task 4.2 — Streaming WebSocket & Instant Turn Cancellation
- **Files:** `backend/app/api/ws_session.py`, `backend/app/session/turn_runner.py`.
- **Details:**
  - WebSocket `/ws/session/{session_id}` protocol:
    - Client → Server: `START_OBJECTIVE`, `NEXT_BEAT`, `USER_VOICE_AUDIO`, `USER_TEXT`, `CANCEL_TURN`, `COMMITTED_BOARD_SYNC`, `RETURN_FROM_BRANCH`, `START_QUIZ`, `SUBMIT_QUIZ`, `END_SESSION`.
    - Server → Client: `BEAT_ACTIONS`, `TTS_AUDIO_CHUNK`, `BEAT_DONE`, `BRANCH_OPENED`, `BRANCH_CLOSED`, `HANDOFF_WRITTEN`, `QUIZ_STARTED`, `QUIZ_RESULT`, `ERROR`.
  - Stream LLM response and dispatch each complete beat/clause to the configured `TTSProvider` immediately so drawing + audio begin before the full turn finishes generating.
  - On `CANCEL_TURN`: immediately set `asyncio.Event` cancelling active `httpx` LLM stream and any queued TTS synthesis (<100 ms backend abort).
- **Verification:** Integration test sends `CANCEL_TURN` mid-stream and confirms active LLM/TTS tasks abort cleanly with zero leaked audio chunks.

### Task 4.3 — Dual-Canvas Branch Stack & Live Tutor UI
- **Files:** `frontend/src/state/sessionStore.ts`, `frontend/src/components/TutorView.tsx`, `frontend/src/components/LessonSidebar.tsx`.
- **Details:**
  - **Agenda & Pacing:** Objective progress bar at top; draw-then-explain beat queue with **Pause/Resume**, **Speed (`0.75x`–`1.75x`)**, **Replay Last Beat**, and **Redraw Simpler** controls.
  - **Branching:** On `open_branch(title)`, snapshot Main Canvas elements into the branch stack, clear Excalidraw to a fresh Branch Canvas, and show breadcrumb `Main: <Objective> > Branch: <Title> [Return to Main]`. On `close_branch()` (triggered by voice `"I get it"` / `"فهمت"` or button), save brief branch note and restore Main Canvas verbatim.
  - **Silent Text Fallback:** Compact input bar in sidebar wired to the exact same interruption handler as voice.
  - **End & Switch Language:** Closes session, writes Obsidian handoff, and offers one-click resume in the other language at the exact paused beat.
- **Verification:** Full text-mode live session walkthrough: agenda intro → 3 drawn beats → open side branch → return to Main Canvas verbatim → mid-session handoff resume.

---

## Phase 5 — Voice Pipeline & Instant Barge-In

### Task 5.1 — Browser Echo-Cancelled Mic & Silero VAD
- **Files:** `frontend/src/audio/vadController.ts`, `frontend/src/audio/audioPlayer.ts`.
- **Details:**
  - Capture mic via `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`.
  - Wire `@ricky0123/vad-web` (`MicVAD.new`) with tuned thresholds (`positiveSpeechThreshold: 0.75`, `minSpeechFrames` ≈ 350–450 ms) so clicks, sighs, and background noise don't falsely interrupt.
  - Add **Push-to-Talk (`Space` key hold)** mode toggle for noisy rooms without headphones.
  - Play streaming TTS audio via Web Audio API / HTMLAudio queue with playback speed (`playbackRate`) and an instant `stopAll()` abort method.

### Task 5.2 — End-to-End Barge-In Wiring
- **Files:** `frontend/src/hooks/useVoiceTutor.ts`.
- **Details:**
  - On `onSpeechStart` (or `Space` down):
    1. Immediately call `audioPlayer.stopAll()` and cancel any un-started queued beats (**<200 ms** local halt).
    2. Send `CANCEL_TURN` + `COMMITTED_BOARD_SYNC` (only elements already visible on screen) over WebSocket.
  - On `onSpeechEnd` (or `Space` up):
    1. Encode captured speech segment (WAV 16kHz mono directly from Float32 PCM—avoids WebM transcode overhead!) and send with current `pointedElement` over WebSocket/REST.
    2. Backend transcribes via `STTProvider` (`small.en` CPU `int8`), injects pointer context, classifies intent (Re-explain / Simplify / Branch / Return from Branch / Quiz Hint / Quiz Finish), and streams the response.
- **Verification:** Live mic test while tutor is speaking: clap/cough near mic (must NOT interrupt), then speak `"Wait, I don't understand that arrow"` while hovering an arrow (must halt audio in <200 ms and start answering within 5–7s referencing the hovered element).

---

## Phase 6 — End-of-Objective Interactive Whiteboard Quiz

### Task 6.1 — Quiz Canvas Mode & Guided Voice Hints
- **Files:** `frontend/src/components/QuizPanel.tsx`, `backend/app/session/quiz_manager.py`.
- **Details:**
  - At the end of each objective, snapshot the lesson board to Obsidian (`boards/`), open a clean Quiz Canvas with the task prompt pinned at top (plus any starter diagram defined in the objective).
  - Switch Excalidraw to student drawing mode (freehand pen, shapes, arrows, text active).
  - While in Quiz mode, voice questions route to a **Hint Prompt** (nudge without revealing the full answer; increment `hints_used` in telemetry).
  - Trigger submission via voice (`"I'm finished"` / `"خلصت"`) **or** clicking **Submit Drawing**.

### Task 6.2 — Visual Grading, Fallback & Dual Telemetry
- **Files:** `backend/app/session/quiz_grader.py`, `backend/tests/test_quiz_grader.py`.
- **Details:**
  - Frontend exports Quiz Canvas via `exportToBlob` (PNG, capped at 1024px max side so vision tokens stay tiny) + structured list of student text/shape labels.
  - Backend sends PNG + shape labels + objective grading rubric to `VisionProvider`.
  - **Graceful No-Vision Fallback:** If offline without `mmproj`, prompt student for a 15-second verbal walkthrough of what they drew and grade using shape labels + spoken explanation (with a clear UI badge noting vision isn't loaded).
  - Tutor speaks verdict and highlights mistakes on the board (with optional Retry button).
  - **Telemetry logging:**
    - `passed == False` → tagged `teaching_style_failure: true` (root cause to fix in post-session reflection).
    - Always logs `answering_style_notes` (whether right or wrong: e.g., concrete examples vs. abstract notation, skipped steps, visual layout habits).
- **Verification:** Draw one correct and one intentionally wrong OS/DS diagram; verify grading feedback, board annotations, and telemetry JSONL entries.

---

## Phase 7 — Post-Session Reflection, Settings & End-to-End Polish

### Task 7.1 — Post-Session Reflection & Quiet Profile Updater
- **Files:** `backend/app/reflection/reflector.py`, `frontend/src/components/ReflectionModal.tsx`, `backend/tests/test_reflection.py`.
- **Details:**
  - Triggered when clicking **End Session** (runs asynchronously with a clean summary screen so live sessions stay light).
  - Reads the session's hidden `.jsonl` telemetry (interruption counter & causes, branches opened, quiz results & answering styles) + existing `<Vault>/AI-Tutor/profile/learning-profile.md`.
  - Runs a structured reflection pass asking: *Where did interruptions happen and why? Which prerequisites caused branches? What did wrong/right quizzes show about teaching gaps and answering style?*
  - Quietly rewrites `learning-profile.md` (strictly **≤600 tokens**, prioritizing observed interruption/quiz telemetry over noisy self-reports) and appends a dated entry to `reflection-history.md`.
  - Emits **0–2 skippable feedback questions** *only* when telemetry flags an ambiguous high-impact preference; folds any answer back into `learning-profile.md`.
  - Writes clean study summary + resume handoff to `<Vault>/AI-Tutor/sessions/`.
- **Verification:** Feed a synthetic telemetry log (4 interruptions + 1 branch + 1 failed quiz) into `reflector.py`; verify `learning-profile.md` updates stay ≤600 tokens and accurately add targeted teaching adjustments.

### Task 7.2 — Settings & Provider Switcher Drawer
- **Files:** `frontend/src/components/SettingsDrawer.tsx`.
- **Details:**
  - Configure Obsidian vault folder path (with live validation).
  - Configure `llama-server` URL + optional one-click Start/Stop paths.
  - Clean offline-first vs. $0 online toggles for:
    - **LLM:** Local `llama-server` | Custom OpenAI-compatible API.
    - **Vision:** Local `mmproj` (CPU) | $0 Free-Tier Vision API.
    - **STT:** Local `faster-whisper` (`small.en` Ready; `ar-EG` status + copyable download command when ready to extend).
    - **TTS:** Local Piper (CPU) | $0 Edge TTS (`ar-EG` / neural English).
- **Verification:** Switch TTS from Piper to Edge TTS in UI without restarting the backend and hear the next beat use the new provider.

### Task 7.3 — One-Click Launcher & End-to-End Acceptance Checklist
- **Files:** `start-tutor.ps1`, `README.md`.
- **Details:** `start-tutor.ps1` activates `backend\.venv`, starts FastAPI (`:8000`) and Vite (`:5173`), checks `llama-server` (`:8080`), and opens `http://localhost:5173`.
- **Final Acceptance Run (real CS PDF, English session):**
  1. Prep a 1–5 MB college lecture PDF → verify clean objectives & diagram descriptions in Obsidian, RAM freed after Docling exits.
  2. Start English session → tutor states objectives, draws step by step while talking.
  3. Hover an element and interrupt by voice → audio halts in <200 ms, tutor replies referencing hovered element in <7s.
  4. Ask a side question → opens clean Branch Canvas, returns to Main Canvas verbatim when you say `"I understand"`.
  5. Complete end-of-objective Whiteboard Quiz → draw answer, ask 1 voice hint, submit, verify grading + telemetry log.
  6. End session → verify `learning-profile.md`, `reflection-history.md`, `.excalidraw` board, and resume handoff written cleanly inside `<Vault>/AI-Tutor/`.
