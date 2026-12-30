# Phase 7 End-to-End Acceptance Checklist

Manual live-laptop verification checklist covering Master Plan Task 7.3 (6 core scenarios), Phase 7 exam-gap fixes, `SettingsDrawer` Audio/VAD controls, and `start-tutor.ps1`.

Run **after** the automated verification suite passes (`test_phase7_e2e_acceptance.py`, full `pytest`, `tsc`, `vitest`, `npm run build`, `@excalidraw/*` grep, and PowerShell AST parse).

## Pre-Flight

- [ ] **One-click launcher (`start-tutor.ps1`):** Run `.\start-tutor.ps1` (or `.\start-tutor.ps1 -StartLlama -NoBrowser` when launching local `llama-server`). Confirm:
  - `backend\.venv\Scripts\python.exe` launches FastAPI on `:8000` and `/api/health` responds `200`.
  - Vite dev server launches on `:5173`.
  - Browser opens `http://localhost:5173` (unless `-NoBrowser`).
  - If using Colab/remote `llama-server`, launch it **without** `--reasoning-effort`.
- [ ] **Offline/VRAM guardrails:** Confirm PyTorch is CPU-only, local `llama-server` uses `-ngl 99 -c 6144` (with `enable_thinking: False` for live turns), and Whisper/Kokoro/Piper/Docling stay on CPU.

## Master Plan Task 7.3 — 6 Live-Laptop Acceptance Scenarios

- [ ] **1. Lecture PDF prep & vault isolation:** Prep a 1–5 MB real CS lecture PDF (e.g. `W-ch02.pdf`). Verify clean objectives (`≤ 1,200` tokens each) and diagram descriptions under `<Vault>/AI-Tutor/lectures/<slug>/`, zero edits outside `<Vault>/AI-Tutor/`, and RAM freed after optional Docling subprocess exits.
- [ ] **2. English live tutoring session & synchronized drawing:** Start an English session. Verify the tutor states the objective and draws step by step on the Excalidraw whiteboard in sync with speech, with zero `<think>` leaks and live system prompt `≤ 780` tokens.
- [ ] **3. Hover-element voice interruption (`< 200 ms` halt, `< 7s` reply):** Hover a drawn element and interrupt by voice. Verify audio playback halts in `< 200 ms` and the tutor replies referencing the hovered element in `< 7s`.
- [ ] **4. Side question → Branch Canvas → verbatim return:** Ask a side question. Verify a clean Branch Canvas opens with `BRANCH_OPENED`, then say `"I understand"` and confirm the tutor returns to the Main Canvas verbatim (`BRANCH_CLOSED`).
- [ ] **5. End-of-objective Whiteboard Quiz:** Complete a whiteboard quiz — draw an answer on the canvas, ask 1 voice hint, submit, and confirm grading feedback plus dual telemetry logged in `<Vault>/AI-Tutor/telemetry/<session_id>.jsonl`.
- [ ] **6. End Session reflection & persistence:** Click **End Session**. Verify the `ReflectionModal` opens, `learning-profile.md` (`≤ 400` tokens) and `reflection-history.md` under `<Vault>/AI-Tutor/profile/`, `.excalidraw` board under `<Vault>/AI-Tutor/boards/`, and resume handoff `.md` (with valid YAML frontmatter) under `<Vault>/AI-Tutor/sessions/` are written strictly inside `<Vault>/AI-Tutor/`. Confirm submitting or skipping feedback questions keeps `learning-profile.md` `≤ 400` tokens and is picked up in the next session.

## Phase 7 Exam-Gap & Multi-Exam Checks

- [ ] **Exam figure display (`QuizFigureStrip` lightbox):** Upload an exam PDF containing a diagram/figure. Confirm `GET /api/exams/{slug}/assets/fig-001.png` serves `200`, the figure renders inside `QuizFigureStrip` during quiz mode, and clicking it opens the lightbox at readable scale.
- [ ] **Multi-exam alignment:** In Prep view, select **2+ exams** via the multi-exam selector (`ExamMultiSelect`) and align a lecture (e.g. `W-ch02.pdf`). Verify `exam-alignment.json` lists all selected `exam_slugs`, merges matched questions across exams, and resolves `mixed` style to a concrete majority format.
- [ ] **Chapter-scope guard (`W-ch01` → `style_only`):** Align `W-ch01.pdf` against a mock exam that explicitly excludes Chapter 1. Verify alignment finishes in `style_only` mode with a Chapter 1 scope warning and **0 `exam_alignment` LLM calls** (only optional `quiz_style_items` generation for uncovered objectives).

## `SettingsDrawer` Audio/VAD & Live Provider Hot-Swap

- [ ] **Vault & `llama-server` controls:** Open `SettingsDrawer`, verify **Obsidian Vault Path** live validation badge (`valid`), update `llama-server` URL via **Save URL**, and verify Start/Stop actions only submit when clicked (no autosave on keystroke).
- [ ] **TTS live hot-swap without restart:** Switch **TTS** from `piper_local` to `edge_tts` in `SettingsDrawer`, verify `GET /api/health` immediately reports `active_providers.tts == "edge_tts"`, and confirm the next tutoring beat uses the new provider without restarting FastAPI.
- [ ] **STT readiness & `ar-EG` guidance:** Confirm `small.en` shows **Ready** and `ar-EG` shows status plus copyable download command when not installed.
- [ ] **Audio / VAD section (browser-local):** Open Audio/VAD controls, confirm microphone enumeration works, adjust VAD threshold/silence controls, reload the browser tab, and confirm browser-local preferences persist without mutating backend `config.local.json`.
