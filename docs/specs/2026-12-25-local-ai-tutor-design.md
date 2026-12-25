# Local Personal AI CS Tutor — Design Specification

- **Date:** 2026-12-25
- **Status:** Draft (Pending Approval)
- **Scope Size:** Full Project
- **Selected Approach:** Approach B — Offline-First Modular Local Web App (`Excalidraw` + `FastAPI` + `llama-server` + Obsidian Vault, with $0 Swappable Providers)

---

## 1. Intent and the Why

Hard computer science college courses—Operating Systems, Data Structures, Computer Architecture, and similar subjects—are routinely taught through dense 1–5 MB lecture PDFs packed with diagrams, code, and equations that skip steps or explain concepts poorly. Reading those slides alone leaves conceptual gaps that static text chat does not solve well.

This project builds a private, single-user AI tutor tailored to one student and running on a personal Windows laptop. Instead of chatting in text, the tutor teaches like a real instructor at a whiteboard: breaking a lecture into clear objectives, drawing and writing step by step while talking through each detail, seeing where the student points, handling voice interruptions and side-topic tangents cleanly, quizzing the student on the whiteboard after each objective, and quietly refining its teaching style between sessions using an Obsidian vault for long-term memory and context handoffs.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Fast, responsive tutoring:** Stay within a **5–10 second** total turnaround from finishing an interruption to the tutor speaking/drawing again (faster whenever possible).
- **Grounded, low-hallucination teaching on a 4B model:** Pre-process complex PDFs (diagrams, equations, code, tables) into structured, verified lesson chunks before live study so Qwen 3.5 4B teaches from clean ground truth within a tight context window.
- **Knowunity-style interactive whiteboard:** Sequential draw-then-explain lesson pacing, cursor-pointing awareness, simplify/redraw on request, side-question **branching** with clean return to the main objective, and freehand student drawing for mid-session quizzes.
- **Natural bilingual support (per-session):** Full support for English or Egyptian Arabic per session, with clean end-and-resume language switching via Obsidian handoffs.
- **Zero-friction post-session adaptation:** Silently track interruptions, branches, and quiz answers during live study; analyze them *after* the session closes to quietly update the student's learning profile in Obsidian and ask direct feedback only on heavy/ambiguous judgment calls.
- **$0 daily cost & offline-first:** Work 100% offline out of the box with local tools, while keeping clean $0 provider switches (e.g., Edge TTS, free-tier APIs, or any OpenAI-compatible endpoint).

### Non-Goals
- Multi-user accounts, authentication, cloud hosting, or security hardening (strictly single-user `localhost`).
- Mid-sentence Arabic/English code-switching voice recognition within the same live session (single language per session is the target; technical CS terms/code on the board remain in English as noted below).
- Building a custom drawing engine from scratch (pan, zoom, undo, freehand smoothing are delegated to Excalidraw).
- Real-time adaptive prompt rewriting *during* a live session (adaptation happens post-session to keep live turns fast).

### Anti-Goals (Failure Conditions Even If Features Technically Work)
- **Sluggishness:** Noticeable UI lag, long pauses (>10s) after voice interruptions, or GPU/RAM thrashing that breaks study focus.
- **Shallow or fabricated explanations:** Hallucinated CS definitions, misread PDF diagrams/equations, or confident wrong grading on quiz sketches.
- **Cluttered or heavy sessions:** Pop-up feedback surveys mid-lecture, messy overlapping whiteboard scribbles, or losing track of the main objective after answering a side question.

---

## 3. Constraints and Hardware Budget

### Target Hardware & Environment
- **OS:** Windows laptop (PowerShell).
- **CPU:** Intel Core i5-6440HQ (4 cores / 4 threads).
- **GPU:** NVIDIA Quadro M3000M — **4 GB VRAM** (Maxwell architecture).
- **RAM:** 16 GB DDR4.
- **Existing Local Assets:** Unrestricted Qwen 3.5 4B GGUF model, `llama.cpp` (`llama-server`, CUDA and CPU builds), and an existing Obsidian vault.
- **Budget:** **$0** recurring operational cost.
- **Builders:** Primarily AI coding agents (Antigravity with Google AI Pro plan). Architecture must favor clean contracts, minimal custom canvas boilerplate, and straightforward local setup.

### Strict Resource Budgets `[Our Call]`
Because Qwen 3.5 4B (4-bit quantized) + KV cache occupies almost the entire 4 GB VRAM, the system enforces strict separation of workloads:
- **VRAM (4 GB hard ceiling):** Reserved exclusively for `llama-server` running Qwen 3.5 4B text inference during live sessions. Context window capped at **4,096–8,192 tokens** (default `6144`, with KV cache quantization such as `-ctk q8_0 -ctv q8_0` if supported by the local build) so inference stays fast and avoids VRAM spillover to system RAM.
- **No concurrent GPU contention:** `faster-whisper` (STT), Piper TTS, and Docling (PDF prep) run strictly on **CPU / system RAM**—never competing for the M3000M's VRAM.
- **Vision offloading:** When local vision (`mmproj`) is used (during upfront PDF prep or quiz grading), it must run with `--no-mmproj-offload` (or an on-demand CPU-side vision call) and low batch sizes (e.g., `-b 512 -ub 512` with an F16 `mmproj` where needed) so the main GPU model is not evicted, OR be routed to the optional $0 Vision API toggle.
- **PDF prep memory lifecycle:** Docling peaks at ~4–6 GB RAM during PDF conversion. It runs as an isolated prep job before tutoring starts and releases its process/memory before the live session begins.
- **Live inference speed rule:** Disable slow reasoning/thinking token chains during live voice tutoring turns; reserve deeper multi-step reasoning for upfront lesson prep and post-session reflection.
- **`llama-server` lifecycle `[Our Call]`:** Connects to an already-running `llama-server` (`http://127.0.0.1:8080/v1`) by default, with a live health indicator and an optional one-click launcher in Settings (configured with local paths to `llama-server.exe` and the `.gguf` model) so it can also start/stop the server automatically.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs |
|---|---|---|
| **A. Strictly 100% Offline Local Stack** | Local web app (`Excalidraw` + `FastAPI` + `llama-server` + Docling + `faster-whisper` + Piper TTS) with no online providers at all. | Zero internet needed and $0 forever; `.excalidraw` files open natively in Obsidian. However, Piper lacks an Egyptian Arabic voice (only stiffer Jordanian/MSA), and 4B local vision + CPU PDF parsing can struggle on dense architecture diagrams or messy mouse-drawn quiz sketches. |
| **B. Offline-First Modular Stack with $0 Smart Offloads (Selected)** | Same local web app (`Excalidraw` + `FastAPI` + `llama-server` + Obsidian) running 100% offline by default, with clean adapter interfaces allowing $0 toggles for Edge TTS (natural `ar-EG`), free-tier Vision APIs for heavy diagrams/quiz grading, and any OpenAI-compatible LLM API. | Adds a thin provider-abstraction layer, and the strongest Egyptian Arabic voice / hardest diagram vision depend on flipping an online toggle. Directly protects against the exact two failure modes on a 4 GB VRAM laptop (Egyptian Arabic voice quality and dense diagram accuracy) while preserving $0 cost, full offline capability, and local-vs-API flexibility. |
| **C. Rich Custom-CS Canvas Stack (`tldraw`)** | Same backend as B, but swaps Excalidraw for `tldraw` with custom React shapes for live LaTeX equations, syntax-highlighted code blocks, and memory tables. | Polishes math/code visual presentation closest to a dedicated slides app, but raises frontend complexity for AI agents, breaks native `.excalidraw` viewing inside Obsidian (export-only PNG/SVG), and carries a non-MIT license restricted to dev mode on `localhost`. |

**Decision:** **Approach B** was chosen to balance $0 cost, offline-first operation, native Obsidian compatibility, API swappability, and fast agent-driven implementation.

---

## 5. User Experience & Core Workflows

### 5.1 Stage 1 — Upfront Lecture Preparation (Anti-Hallucination Pipeline)
Before studying a new 1–5 MB PDF (or other lecture material like PPTX/DOCX/Markdown/images), the student uploads it to the **Prep Lecture** screen:
1. **Structural extraction (Offline default via Docling):** Converts the file on CPU into clean reading-order Markdown, preserving tables, code blocks, and LaTeX equations, while cropping embedded diagrams/figures to standalone PNGs in Obsidian (`assets/`). For Arabic or mixed PDFs, applies `NFKC` Unicode normalization and configurable OCR (`Tesseract` / `RapidOCR`, supporting both selective and full-page scan modes).
2. **Diagram grounding:** Each extracted figure is described into structured text (components, labels, arrows, relationships) using the configured Vision provider (local Qwen 3.5 4B `mmproj` on CPU by default, or the $0 free-tier Vision API toggle for complex CS diagrams).
3. **Lesson structuring:** An LLM pass (local or API) organizes the raw lecture into **3–8 discrete Lesson Objectives**, each saved as a compact, self-contained Markdown chunk (≤1,200 tokens per objective) containing:
   - Core concept explanation grounded strictly in the source material.
   - Referenced code blocks, equations, and diagram descriptions.
   - Suggested whiteboard visual blueprint.
   - One end-of-objective quiz task + grading rubric (what must be present in the student's drawing to pass).
4. **Quick sanity preview `[Our Call]`:** Before starting, the student sees the generated objective list (and can flag/edit any misparsed equation or diagram note right in the app or in Obsidian) so errors are caught before the tutor teaches them.

### 5.2 Stage 2 — Live Tutoring Session (Knowunity-Style Whiteboard + Voice)
The student selects a prepared lecture (or resumes an in-progress Obsidian handoff) and picks the session language: **English** or **Egyptian Arabic**.

```text
+-------------------------------------------------------+------------------------+
| Objectives: [1. Paging ✓] [2. Page Table ●] [3. TLB]  | Lesson Track           |
| Mode: Main  |  Branch: > Fragmentation [Return]       | ● Obj 2: Page Table    |
|                                                       |   └─► Branch: Frag.    |
|   +------------+        +----------------------+      |                        |
|   | VA: 0x0042 | -----> | Page 4  | Frame 0x10 |      | [Mic: Auto-VAD ●]      |
|   +------------+        +----------------------+      | [Push-to-Talk: Space]  |
|                                  ▲ (student cursor)   | [Pause] [Speed: 1.0x]  |
|                                                       | [Redraw Simpler]       |
|   Excalidraw Canvas (Pan/Zoom/Draw/Select)            | [Switch Lang & Resume] |
|   [Optional compact text-question bar...]             |                        |
+-------------------------------------------------------+------------------------+
```

**Core Teaching Loop:**
1. **Agenda opening:** The tutor introduces the lecture's objectives out loud while placing an objective roadmap on the board, then dives into Objective 1.
2. **Paced draw-then-explain steps:** Instead of dumping a huge diagram and reading a wall of text, the tutor delivers each objective as a sequence of short **beats** (typically 1–2 visual actions + 2–4 spoken sentences). While speaking a beat, the app draws/writes the matching elements onto the Excalidraw canvas, then pauses briefly or moves to the next beat to explain what was just drawn in detail.
3. **Playback controls `[Our Call]`:** Pause/Resume, playback speed (`0.75x`–`1.75x`), and "Replay last beat" controls—matching Knowunity's whiteboard ergonomics.
4. **Cursor awareness:** The frontend continuously tracks which Excalidraw element (or canvas region) the student's cursor is hovering over or has selected/clicked. When the student speaks, the backend injects the pointed element's semantic ID and label (e.g., `[Student is pointing at: "Page Table Row 2" (id=tbl_pt_2)]`) into the prompt as compact text—zero vision overhead.
5. **Voice interruptions (plus text fallback):**
   - The mic runs continuous echo-cancelled Voice Activity Detection (VAD) so random room noises, keyboard taps, and the tutor's own speaker output do not trigger false stops.
   - As soon as confirmed human speech starts, TTS playback and un-started drawing beats **halt immediately (<200 ms)**. `[Our Call]` Only elements already visible on screen remain in the committed board state sent to the LLM, so the tutor knows exactly where it was cut off.
   - `[Our Call]` A compact text input box sits at the bottom of the sidebar as a silent fallback (for typing code/equations or studying somewhere quiet) wired to the exact same interruption handler.
   - When the student finishes speaking, audio is transcribed via STT and sent with current objective chunk + visible board state + pointer context to the LLM.
   - The tutor decides seamlessly between three intents:
     - **Re-explain in place:** Highlights/annotates the existing elements on the board and explains differently.
     - **Simplify / Redraw:** If the student says the drawing is too complicated (or the tutor judges a cleaner diagram will help), clears/archives the complex diagram and draws a simpler version.
     - **Branch (Side Topic):** If the student asks an off-objective prerequisite or tangent question, the app pushes a **Branch** onto the session stack.
6. **Branching behavior `[Our Call]`:**
   - Opening a branch switches the Excalidraw viewport to a clean **Branch Canvas** while freezing the Main Canvas intact (visually indicated by a breadcrumb bar: `Main: Page Table > Branch: External Fragmentation`).
   - The tutor explains and draws the side topic on the Branch Canvas.
   - When the student says they understand (e.g., `"I get it"`, `"فهمت"`, or clicks **Return to Main**), the branch closes, its brief summary is recorded, the Main Canvas restores verbatim, and the tutor picks up exactly where it paused on the main objective.
7. **Mid-session language switch:**
   - If the student decides halfway through that Egyptian Arabic (or English) would make the topic click faster, clicking **End & Switch Language** closes the current session, writes an exact Obsidian handoff (completed objectives, current beat, saved board state), and starts a fresh session in the other language from that exact point.
   - `[Our Call]` In **Egyptian Arabic** sessions, spoken explanations use natural Egyptian Arabic while CS identifiers, code snippets, equations, and core English technical terms (e.g., `Page Table`, `TLB`, `Deadlock`) stay in English on the whiteboard, optionally paired with short Arabic cues.

### 5.3 Stage 3 — End-of-Objective Interactive Whiteboard Quiz
At the end of every objective, before moving to the next one:
1. **Task prompt:** The tutor opens a clean Quiz area/canvas on Excalidraw, states a concrete visual CS task aloud and as a sticky prompt (e.g., *"Draw how virtual address `0x14` maps through this 2-level page table"* or *"Trace this AVL tree rotation step by step"*).
2. **Interactive drawing + voice hints:** The student uses Excalidraw's freehand pen, shapes, arrows, and text tools to draw their answer. At any time, the student can speak to ask for a hint; the tutor gives guided nudges without giving away the full answer (and logs hint requests).
3. **Submission `[Our Call]`:** The student finishes by saying `"I'm finished"` / `"خلصت"` **or** clicking the **Submit Drawing** button (included to avoid premature grading if voice triggers accidentally while thinking).
4. **Visual grading & dual telemetry logging:**
   - The app exports the quiz canvas to PNG (`exportToBlob`) alongside the structured JSON of any text/shape elements the student placed, and sends both + the objective's grading rubric to the configured Vision provider (local Qwen 3.5 4B `mmproj` on CPU or the $0 free-tier Vision API toggle).
   - `[Our Call]` **Graceful no-vision fallback:** If the student is offline and has not configured a local `mmproj` file, the app warns cleanly and falls back to grading any typed/labeled Excalidraw shapes plus a short verbal walk-through (*"walk me through what you drew"*) instead of failing silently.
   - The tutor gives immediate spoken/visual feedback (highlighting mistakes directly on the board if wrong, and optionally offering a quick retry or explanation).
   - **Telemetry rule:**
     - If the answer is **wrong**, it is explicitly logged as a **teaching-style failure** (*"student didn't understand -> improve how I explained this objective"*).
     - Whether **right or wrong**, the student's drawing summary, approach, and hint usage are logged to learn **how the student thinks and answers** (e.g., skips intermediate steps, prefers concrete numbers over abstract notation, draws top-down vs. step-by-step).

### 5.4 Stage 4 — Post-Session Reflection & Adaptive Learning Profile
During live sessions, adaptation does zero heavy work—only incrementing hidden telemetry counters and appending lightweight events to a session log:
- Total interruptions (with timestamp, objective, beat, student utterance, and trigger type: confusion vs. redraw request vs. tangent).
- Branches opened (topic, duration, whether it revealed a missing prerequisite).
- Quiz results (right/wrong, hints needed, observed answering style).

When the student closes the session, a **Post-Session Reflection** job runs:
1. **Context handoff (if unfinished):** Writes a compact resume file to Obsidian so the next session restarts with zero lost state and fresh token budget.
2. **Silent self-critique:** The LLM reviews the hidden interruption counter, branch history, and quiz outcomes against the current `learning-profile.md`, explicitly asking:
   - *Where did the student interrupt me, and why?*
   - *What branches were needed—did I skip prerequisites?*
   - *What did the quiz answers reveal about both my teaching gaps and the student's answering style?*
   - *What concrete adjustments will reduce interruptions in future sessions?*
3. **Quiet profile update:** Updates `<Vault>/AI-Tutor/profile/learning-profile.md` (capped at ~400–600 tokens so it stays cheap to inject into future system prompts) with concrete, actionable teaching rules—never blindly overwriting rules on a single noisy signal, and weighing observed interruption/quiz data more heavily when the student's own self-reported feedback conflicts with results.
4. **Targeted feedback only for heavy decisions:** Only when the reflection detects an ambiguous or high-impact preference it cannot decide reliably from telemetry alone (at most 1–2 quick questions on the session-end screen, completely skippable), it asks the student and folds the answer into the profile.

---

## 6. System Architecture & Technical Decisions

### 6.1 High-Level Architecture `[Our Call]`
```text
+---------------------------------------------------------------+
| Browser Frontend (React + TypeScript + Vite on localhost:5173)|
| - Excalidraw Canvas + Deterministic Layout Engine             |
| - Silero VAD (WASM) + WebRTC Echo Cancellation + Audio Player |
| - Pointer/Hover Semantic Tracker + Branch/Quiz State UI       |
+-------------------------------+-------------------------------+
                                | REST + WebSocket (streaming beats/audio/interrupts)
+-------------------------------v-------------------------------+
| Local Backend (Python 3.11+ FastAPI on 127.0.0.1:8000)        |
| - Session Orchestrator (Beats, Branch Stack, Quiz, Telemetry) |
| - Context Budget Manager + Obsidian Handoff Trigger           |
| - PDF Prep Pipeline (Docling subprocess + Diagram Grounder)   |
| - Post-Session Reflection Engine                              |
| - Swappable Provider Registry (LLM | Vision | STT | TTS)      |
+-------+------------------+------------------+-----------------+
        |                  |                  |
        v                  v                  v
[Local llama-server] [CPU Voice/PDF Tools] [Obsidian Vault]
 Qwen 3.5 4B (CUDA)   faster-whisper        <Vault>/AI-Tutor/
 + optional APIs      Piper / Edge TTS       Markdown + .excalidraw
                      Docling (prep only)
```

### 6.2 Whiteboard Command DSL & Deterministic Layout Engine `[Our Call]`
A 4B model will reliably fail if asked to output raw Excalidraw JSON coordinates (`x`, `y`, `width`, `height`, arrow bindings). Instead:
- The LLM emits a **small, strict JSON beat schema** with semantic whiteboard primitives:
  - `add_node(id, kind: "box"|"ellipse"|"diamond"|"code"|"equation"|"note", label, content?, zone?)`
  - `connect(from_id, to_id, label?)`
  - `add_table(id, headers[], rows[][], highlight_cells?)`
  - `highlight(ids[], style: "focus"|"warn"|"success")`
  - `annotate(target_id, text)`
  - `replace_simplified(elements[])`
  - `open_branch(title)` / `close_branch()`
- The frontend **Layout Engine** computes clean non-overlapping coordinates (auto-flow columns/rows/zones), renders equations/code cleanly as formatted text/SVG-image nodes inside Excalidraw, and applies them via `convertToExcalidrawElements(..., { regenerateIds: false })` + `excalidrawAPI.updateScene()`.
- Every rendered element retains its semantic `id` and `customData` (`{ semanticId, label, role }`), enabling instant O(1) cursor-hover and click lookup to feed exact pointer context back to the 4B model.
- Boards are saved as native `.excalidraw` JSON files inside Obsidian so they can be viewed or edited directly in Obsidian with the Excalidraw plugin.

### 6.3 Provider Abstraction Layer ($0 Offline-First + Swappable Toggles)
Every AI/media capability sits behind a clean Python interface configurable from the Settings drawer (stored in a local JSON config file):

| Capability | Offline Default ($0) | Optional $0 Online / Flexible Toggle |
|---|---|---|
| **Tutor LLM** | Local `llama-server` (`http://127.0.0.1:8080/v1`, Qwen 3.5 4B GGUF, CUDA) | Any OpenAI-compatible endpoint (base URL + model + API key) |
| **Vision (Diagrams & Quiz Grading)** | Local `llama-server` vision (`--mmproj` with `--no-mmproj-offload` on CPU, or separate on-demand vision server port) | Free-tier Vision API (e.g., Gemini API free tier) or any OpenAI-compatible multimodal endpoint |
| **STT (Voice Input)** | Local `faster-whisper` on CPU (`compute_type="int8"`): `small.en` / `small` for English; `moeshawky/faster-whisper-small-egyptian-arabic` (CTranslate2) for Egyptian Arabic | Any OpenAI-compatible Whisper/STT endpoint |
| **TTS (Tutor Voice)** | Local **Piper TTS** on CPU (fast English voices + available offline Arabic voice) | **$0 Edge TTS** (`edge-tts` Python library, no API key): `ar-EG-ShakirNeural` / `ar-EG-SalmaNeural` for natural Egyptian Arabic + neural English voices |

### 6.4 Voice Interruption & Latency Pipeline `[Our Call]`
Target end-to-end interruption turnaround: **3–7 seconds** (safely inside the 5–10s ceiling):
1. **Audio capture & echo defense:** Browser `getUserMedia` with `echoCancellation: true`, `noiseSuppression: true`, `autoGainControl: true`.
2. **Noise-resistant interruption detection:** In-browser Silero VAD (`@ricky0123/vad-web`) running in WASM/AudioWorklet with tuned speech probability and minimum duration (~350–450 ms) so coughs, clicks, and short noises are ignored.
3. **Instant barge-in:** On confirmed speech start, frontend immediately aborts the active WebAudio/HTMLAudio stream, cancels un-started beat animations, and sends a `CANCEL_TURN` signal over WebSocket to abort in-flight LLM/TTS generation on `llama-server`.
4. **Push-to-Talk fallback:** Holding `Space` (or toggling a mic lock) overrides VAD if studying in a noisy room without headphones.
5. **Streaming response:** As soon as STT completes (~1–2.5s on CPU for a short question), the LLM streams structured beats; each sentence is dispatched to TTS as soon as its clause completes (~0.3–1s), so audio and drawing begin well before the full turn finishes generating.

### 6.5 Context Window Management & Automatic Obsidian Handoff
To prevent 4B hallucination and KV-cache bloat on 4 GB VRAM:
- **Strict live prompt budget (~3,500–4,500 active tokens max out of 6,144–8,192):**
  1. Compact Tutor System Prompt + DSL rules (~500 tokens).
  2. Distilled `learning-profile.md` (~400 tokens).
  3. **Only the current Objective chunk** + relevant diagram descriptions (~1,000–1,200 tokens).
  4. Compact semantic Board State + Cursor Pointer (~300 tokens).
  5. Rolling recent dialogue (last 6–8 turns) + compressed summary of earlier turns/branches (~1,000–1,500 tokens).
- **Automatic Obsidian Handoff:** When the active context crosses ~75% of the configured budget (or when transitioning between objectives / switching languages), the backend automatically writes a structured handoff snapshot to Obsidian, compacts the conversation buffer, and reloads only the fresh objective + handoff summary—keeping the 4B model sharp across long multi-hour study sessions.

### 6.6 Obsidian Vault Folder Contract `[Our Call]`
All app data lives inside a single user-configured subfolder `<Vault>/AI-Tutor/` so existing personal notes are untouched:
```text
<ObsidianVault>/AI-Tutor/
├── profile/
│   ├── learning-profile.md          # Compact adaptive teaching & answering-style rules (human-editable)
│   └── reflection-history.md        # Log of past post-session critiques & interruption trends
├── lectures/
│   └── <lecture-slug>/
│       ├── index.md                 # Objective list, metadata, source PDF hash
│       ├── obj-01-<slug>.md         # Self-contained objective chunk + quiz rubric
│       ├── obj-02-<slug>.md
│       └── assets/                  # Cropped diagram PNGs + diagram-descriptions.json
├── sessions/
│   └── YYYY-MM-DD-<lecture>-<lang>.md  # Session summary, handoff state, branch notes, quiz review
├── boards/
│   └── YYYY-MM-DD-<lecture>-obj01.excalidraw  # Saved whiteboards (native Obsidian Excalidraw)
└── telemetry/
    └── YYYY-MM-DD-<session-id>.jsonl   # Raw hidden counters (interruptions, branches, quiz attempts)
```

---

## 7. Decisions Left to the Builder

The builder (Antigravity / implementation phase) is free to settle the following internal details as long as the contracts and budgets above are honored:
- Exact frontend visual theme, color palette, typography, and sidebar layout (clean, distraction-free dark/light study UI).
- Internal Python package structure, TypeScript module boundaries, and WebSocket message envelope formatting.
- Exact prompt wording and JSON-repair/retry logic for enforcing the Whiteboard DSL with Qwen 3.5 4B (including grammar-constrained JSON via `llama-server`'s `response_format` / GBNF grammar if helpful).
- Whether Docling runs via an isolated subprocess worker or CLI invocation to guarantee RAM release after PDF prep.
- Exact layout algorithm inside the Excalidraw DSL mapper (e.g., Dagre/ELKjs or lightweight grid/flow positioning) and math/code rendering helper (e.g., KaTeX-to-SVG image embed vs. clean monospace text blocks).
- Automated test structure (unit tests for DSL layout, handoff compaction, telemetry reflection, and provider mocks).

---

## 8. Recommended Early Validation Spikes (Before Full Build) `[Our Call]`

Because this runs on tight laptop hardware (4 GB VRAM M3000M + 6th-gen i5), the implementation plan should start with two brief verification checkpoints before wiring the full UI:
1. **Hardware Latency Benchmark:** Verify `llama-server` with Qwen 3.5 4B at `6144` context + `faster-whisper` (`small` + Egyptian Arabic `int8` on CPU) + Piper / Edge TTS together on your laptop to confirm real-world turnaround stays under 5–7 seconds with zero VRAM spillover.
2. **DSL Compliance Check:** Test Qwen 3.5 4B emitting the Whiteboard Command DSL (with JSON schema/grammar constraint) across 3 sample CS topics (OS paging, binary tree rotation, CPU pipeline) to ensure reliable drawing without hallucinations.
