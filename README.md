# Local Personal AI CS Tutor

Offline-first, single-user CS tutoring app pairing a voice-driven LLM tutor with a deterministic Excalidraw whiteboard and an Obsidian study vault.

## Architecture

```text
+-----------------------+   REST + WebSocket   +------------------------+
| Frontend (Vite React) | <------------------> | Backend (FastAPI 3.12) |
| Excalidraw + VAD/TTS  |                      | Prep, Exams, Reflection|
+-----------------------+                      +-----------+------------+
                                                           |
                 +---------------------+-------------------+-------------------+
                 v                     v                                       v
       +------------------+  +--------------------+                 +------------------+
       |   llama-server   |  |  $0 Voice Stack    |                 |  Obsidian Vault  |
       | Qwen 3.5 4B GGUF |  | Whisper CPU + TTS  |                 |   AI-Tutor/      |
       +------------------+  +--------------------+                 +------------------+
```

The LLM emits semantic Whiteboard Command DSL (never raw `x`/`y`/`width`/`height`). The frontend layout engine converts DSL to Excalidraw elements behind `BoardAdapter`.

## Hardware & 4 GB VRAM Guardrails

Target machine: Windows (PowerShell 5.1), i5-6440HQ, NVIDIA Quadro M3000M (**4 GB VRAM**), 16 GB RAM.

- **Python 3.12 venv + CPU-only PyTorch:** Always use `backend\.venv\Scripts\python.exe`. Do not install CUDA PyTorch; VRAM stays reserved for `llama-server`.
- **4 GB VRAM ceiling:** Only `llama-server` uses CUDA (`-ngl 99 -c 6144`). Local vision keeps `--no-mmproj-offload`. Whisper, Kokoro, Piper, and Docling run strictly on CPU.
- **Docling RAM isolation:** Optional Docling runs in an isolated subprocess during PDF prep so RAM is freed before live tutoring.
- **Context & token caps:** Live system prompt ≤ 780 tokens (`en` & `ar-EG`), objective files ≤ 1,200 tokens, live prompt ≤ 4,500 tokens (handoff at ~75%), `learning-profile.md` ≤ 400 tokens.

## First-Time Setup

1. **Backend (Python 3.12):** Create `backend\.venv` with Python 3.12 and install backend dependencies with CPU-only `torch` (plus optional dev/test extras).
2. **Frontend:**
   ```powershell
   Set-Location frontend
   npm ci
   ```
3. **Obsidian Vault:** Create or pick a vault directory, launch the app, open **Settings** (drawer icon), set **Obsidian Vault Path**, and click Save. The app writes strictly inside `<Vault>/AI-Tutor/`.
4. **Local Models (optional offline paths, defaults in `backend/app/models/settings.py`):**
   - `llama-server`: `C:\local-ai\llama\llama-server.exe`
   - Model & mmproj: `C:\local-ai\models\`
   - Whisper `small.en`: `D:\ai-cache\small.en\model.bin`
   - Piper voices: `D:\ai-cache\piper-voices\`
   - Kokoro-82M INT8: `D:\ai-cache\kokoro\kokoro-v1.0.int8.onnx` + `voices-v1.0.bin`

Never commit `backend/config.local.json`, `backend/logs/`, `backend/.venv/`, or `frontend/node_modules/`.

## Quick Start

```powershell
# Launch backend (8000) + frontend (5173) and open browser
.\start-tutor.ps1

# Auto-start local llama-server if offline, skip opening browser
.\start-tutor.ps1 -StartLlama -NoBrowser

# Custom ports
.\start-tutor.ps1 -BackendPort 8000 -FrontendPort 5173
```

`start-tutor.ps1` redirects stdout/stderr to `backend/logs/{backend,frontend}.{out,err}.log` and stops both process trees on `Ctrl+C`.

### Local vs. Colab `llama-server`

- **Local (Quadro M3000M):** Uses `-ngl 99 -c 6144` (and `--no-mmproj-offload` when vision is enabled) with `local_llama` `reasoning_mode="off"` (`max_tokens=1200`).
- **Colab / Remote OpenAI-compatible server:** **Omit the `--reasoning-effort` CLI flag** when launching `llama-server` on Colab (some builds reject or lock it server-side). Control reasoning only via per-request `chat_template_kwargs` (never send `enable_thinking` and `reasoning_effort` together). Remote `live_reasoning_mode="low"` uses `max_tokens=2000`.

## Core Workflows

- **Lecture Prep:** Upload PDFs in the Prep view. The `pymupdf` fast path extracts text and figures quickly while vision descriptions enrich in the background. Pass 2 builds schema-constrained objectives with HTTP 400 fallback.
- **Reusable Exam Library & Multi-Exam Alignment:** Upload past exams into `<Vault>/AI-Tutor/exams/`, align one or more exams against a lecture with per-exam chapter-scope guards, and inspect embedded exam figures.
- **Interactive Whiteboard & Voice Barge-in:** Deterministic DSL shapes, `render_mermaid` diagrams, and `show_figure` lecture PNGs all render behind `BoardAdapter` (`.excalidraw` v2 round-trip safe). Speak via **Space** push-to-talk or Auto-VAD and interrupt the tutor mid-sentence cleanly.
- **Branching:** Spawn side-discussion branches without losing the main objective thread, then resume where you left off.
- **End-of-Objective Quizzes:** Graded checks with `QuizFigureStrip` lightbox support and non-blocking **Exit Quiz** cancellation.
- **Post-Session Reflection:** Ending a session triggers a structured reflection modal that updates `profile/learning-profile.md` (capped at `≤ 400` tokens so live prompt injection never silently truncates rules) and appends to session logs while preserving YAML frontmatter.
- **Settings Drawer (4 sections) & $0 Providers:**
  1. **Obsidian Vault** — vault path, default language (`en` / `ar-EG`), equation mode (`unicode` / `svg`).
  2. **Local LLM** — `llama-server` URL save & start/stop controls.
  3. **Providers** — LLM, Vision, STT, and TTS switching with hot-swap. TTS fallback chain: `edge_tts` → `kokoro_local` (INT8) → `piper_local`.
  4. **Audio and VAD** — browser-local microphone, VAD sensitivity, and minimum speech duration.

### Installing Egyptian Arabic (`ar-EG`) Whisper STT

`en` (`small.en`, CPU `int8`) is the default. To enable `ar-EG` locally:

```powershell
hf download moeshawky/faster-whisper-small-egyptian-arabic --local-dir D:\ai-cache\ar-eg
```

Until downloaded, selecting `ar-EG` surfaces a clean `ModelNotInstalledError` with this command.

## Vault Layout (`<Vault>/AI-Tutor/`)

```text
AI-Tutor/
├── profile/     # learning-profile.md (<= 400 tok), reflection-history.md
├── lectures/    # <slug>/index.md, objectives, diagrams, assets, exam-alignment.json
├── exams/       # <slug>/index.md, exam.json, assets/
├── sessions/    # <session>.md (YAML frontmatter for resume/handoff + summaries)
├── boards/      # saved .excalidraw v2 snapshots
└── telemetry/   # turn/session JSONL logs
```

## Verification & Tests

```powershell
# Backend (unit + contracts, skips @pytest.mark.live)
Push-Location backend
.\.venv\Scripts\python.exe -m pytest -q -m "not live"
Pop-Location

# Backend live smoke (requires running llama-server)
$env:RUN_LIVE_SMOKE = "1"
Push-Location backend
.\.venv\Scripts\python.exe -m pytest -v -s tests/test_phase6_5_smoke.py -m live
Pop-Location
Remove-Item Env:RUN_LIVE_SMOKE

# Frontend (unit + DSL contract + typecheck/build)
Push-Location frontend
npm test
npm run build
Pop-Location
```

See `AGENTS.md` and `docs/checklists/phase-6.5-live-smoke-checklist.md` for full guardrails and live smoke checks.
