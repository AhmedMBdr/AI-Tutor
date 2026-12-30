# AGENTS.md — Local Personal AI CS Tutor

## Project Context
- **Root:** `D:\projects\local-ai-tutor` (monorepo: `backend/`, `frontend/`, `docs/`, `spikes/`)
- **Source of Truth:**
  - Design Spec: `docs/specs/2026-12-25-local-ai-tutor-design.md`
  - Implementation Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`
  - Design: `DESGIN.md`
  - llama.cpp directory: `C:\local-ai\llama`
  - local models directory: `C:\local-ai\models`
  - piper-voices directory: `D:\ai-cache\piper-voices`
  - whisper small.en directory : `D:\ai-cache\small.en`
- **Target Machine:** Windows (PowerShell), i5-6440HQ (4C/4T), NVIDIA Quadro M3000M (**4 GB VRAM**), 16 GB DDR4 RAM.
- **Stack:** Python 3.12 FastAPI (`backend/`) + Vite React TypeScript Excalidraw (`frontend/`) + local `llama-server` (Qwen 3.5 4B GGUF) + Obsidian Vault.

## Non-Negotiable Technical Guardrails
1. **Python 3.12 venv & CPU-only PyTorch:** Always run Python via `backend\.venv\Scripts\python.exe` (do not use system Python 3.14). Never install CUDA PyTorch—keep CPU-only `torch` so VRAM stays 100% free for `llama-server`.
2. **4 GB VRAM Ceiling:** Only `llama-server` uses CUDA (`-ngl 99 -c 6144`, live thinking disabled via `enable_thinking: False`). Never load `faster-whisper`, Piper TTS, Docling, or `mmproj` onto CUDA (`--no-mmproj-offload` for local vision).
3. **Docling RAM Isolation:** Run Docling strictly in an isolated subprocess worker during upfront PDF prep so its ~4–6 GB RAM is freed to Windows before live tutoring starts.
4. **Whiteboard Command DSL Only:** Never ask Qwen 3.5 4B to output raw Excalidraw coordinates (`x`, `y`, `width`, `height`). The LLM emits the semantic Whiteboard Command DSL; the frontend deterministic layout engine computes all coordinates.
5. **Excalidraw Integration Rules:** Always import `@excalidraw/excalidraw/index.css` in Vite, call `convertToExcalidrawElements(..., { regenerateIds: false })`, and attach `customData: { semanticId, label, kind }` so cursor pointer tracking stays exact.
6. **Context, Prompts & Vault Isolation:** Cap live tutoring prompts at 3,500–4,500 active tokens (handoff at ~75%), live system prompt ≤780 tokens (`en` & `ar-EG`), live objective section ≤1,350, and objective files ≤1,200 tokens. Local `local_llama` keeps `reasoning_mode="off"` (`max_tokens=1200`); remote `live_reasoning_mode="low"` allows `max_tokens=2000`. Keep prompts in versioned `backend/app/prompts/*.md` and DSL synced via `test_dsl_contract.py` + `dsl.contract.test.ts`. Write only inside `<Vault>/AI-Tutor/`—never touch any other Obsidian folders.
7. **STT & Provider Registry:** Keep LLM, Vision, STT, and TTS behind swappable $0 offline-first provider interfaces. Default STT is English (`faster-whisper` `small.en`, CPU `int8`); keep `ar-EG` (`moeshawky/faster-whisper-small-egyptian-arabic`) wired in the registry and surface a clean `ModelNotInstalledError` until downloaded.
8. **Single-User Localhost:** Skip authentication, RBAC, and multi-tenancy boilerplate. Never commit `backend/config.local.json`, `backend/.venv/`, or `frontend/node_modules/`.
9. **File size budget:** Non-test source files stay ≤400 lines (React components ≤250). Split by responsibility; `backend/tests/test_file_size_budget.py` enforces it.
10. **Phase 6.5 Precedence:** Preserve Phase 6.5 deltas (do not revert): 780-tok live system cap, remote `low` `max_tokens=2000` (never mix `enable_thinking` and `reasoning_effort` in `chat_template_kwargs`), `render_mermaid`/`show_figure` behind `BoardAdapter`, `pymupdf` fast PDF path + background vision, `edge_tts` → `kokoro_local` INT8 → `piper_local` fallback chain, and **omit `--reasoning-effort` CLI flag** when launching Colab `llama-server`.

## Execution Workflow
- Follow the phased order in `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`, starting with **Phase 0 (`spikes/`)** before scaffolding the full app.
- Verify each task with its specified test/command before moving to the next task.
- Keep diffs scoped to the active phase; do not refactor unrelated modules.

# Response Style

Answer concisely. Minimize output tokens without sacrificing technical accuracy.

- Lead directly with the answer, fix, or code. No greetings, preamble, or closing summaries.
- Use plain, tight English—never sacrifice clarity or alter technical terms.
- Summarize edits in 1–3 short bullets; do not narrate tool calls or repeat the prompt.
- Reference file paths and line numbers or show minimal diffs; never reprint unchanged files.
- Keep code, symbols, commands, and error messages exact.
- If blocked or a check fails, state the exact error and the next action in one line.
- Give full explanations only when asked (e.g., "explain", "walk through", "in detail").
