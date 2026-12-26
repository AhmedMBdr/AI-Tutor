# Phase 1 — Monorepo Scaffold, Config & Swappable Provider Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended & chosen below; do NOT load `executing-plans`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scaffold the FastAPI backend (`backend/`) with persisted settings (`backend/config.local.json`) and `llama-server` health/launcher endpoints, implement all 4 swappable $0 offline-first provider interfaces (LLM, Vision, STT, TTS) behind a live-reloadable registry, and scaffold the Vite + React + TypeScript + Excalidraw frontend (`frontend/`) with dark-mode design tokens, Vite proxy, programmatic `updateScene()`, and a live backend health pill.

**Architecture:** Modular localhost monorepo split across `backend/app/` (FastAPI 0.168+ with lifespan-managed `SettingsStore`, `LlamaProcessManager`, and `ProviderRegistry`, plus async `httpx` / CPU-only Whisper & Piper / Edge TTS adapters) and `frontend/src/` (Vite + React + TS + Excalidraw 0.18 + Zustand, proxying `/api` and `/ws` to `http://127.0.0.1:8000`). All 4 tasks end in independently testable deliverables verified via `pytest` (Tasks 1–3) and `vitest` + Vite dev server smoke check (Task 4), preserving Phase 0's verified Windows/4 GB VRAM guardrails.

**Tech Stack:**
- **Backend:** Python 3.12.16 (`D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`, `uv 0.14.0`), `fastapi==0.168.5`, `uvicorn==0.58.0`, `pydantic==2.14.4`, `httpx==0.29.0`, `faster-whisper==1.2.1`, `piper-tts==1.9.2`, `edge-tts==7.4.2`, `numpy==2.5.5`, `torch==2.16.0+cpu`, plus pure-Python `pytest` + `pytest-asyncio` (installed via `uv` in Bootstrap).
- **Frontend:** Node `v26.15.1` / npm `11.21.3`, Vite, React 19 + TypeScript, `@excalidraw/excalidraw@0.18.1`, `lucide-react`, `zustand`, `@ricky0123/vad-web@0.0.31`, `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`.

**Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md` (Master Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`; UI Spec: `DESIGN.md`; Guardrails: `AGENTS.md`)

---

## Execution Mode & Executor Skills

### Chosen Execution Method: **`subagent-driven-development`**
- **Why SDD over Native (`executing-plans`) for Phase 1:** Phase 1 spans **4 substantial tasks across two distinct stacks** (FastAPI + Windows subprocess management, async LLM/Vision HTTP adapters, CPU Whisper/Piper/Edge TTS + hot-reloadable registry, and Vite/React/TS/Excalidraw frontend) and defines the **permanent interfaces** that Phases 2–7 depend on. Fresh per-task implementers prevent cross-stack context bloat, per-task spec+quality review gates catch contract or guardrail defects immediately before downstream tasks consume them, and native PowerShell 5.1 SDD scripts (`sdd-workspace.ps1`, `task-brief.ps1`, `review-package.ps1`) exist on this host.

### Coordinator vs. Per-Task Subagent Skills (Strict Scoping — Never Preload Subagent-Only Skills in Coordinator)

| Role | Timing | Skills (Exact Paths) | Cap / Rationale |
|---|---|---|---|
| **Coordinator** (Main Executor Session) | **Preload (2)** | `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | Governs SDD loop, ledger, brief/review packaging, and context hygiene (`plugin:rtk` rule is already active). |
| **Coordinator** | **On-Demand (3)** | `C:\Users\Ahmed\.gemini\config\skills\using-git-worktrees\SKILL.md` (Bootstrap)<br>`C:\Users\Ahmed\.gemini\config\skills\verification-before-completion\SKILL.md` (Final gate)<br>`C:\Users\Ahmed\.gemini\config\skills\finishing-a-development-branch\SKILL.md` (Finish) | Load only at each exact lifecycle phase. NEVER preload `fastapi`, `test-driven-development`, `ponytail`, `executing-plans`, `brainstorming`, `writing-plans`, or `prompt-master` in coordinator context. |
| **Task 1 Implementer** (FastAPI Core + Launcher) | **Brief (4)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`D:\projects\local-ai-tutor\.agents\skills\fastapi\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Modern FastAPI `Annotated`/`lifespan`/`APIRouter` patterns + strict TDD + minimal clean code. |
| **Task 2 Implementer** (LLM & Vision Providers) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure Python async `httpx` providers; no FastAPI routes, so omit `fastapi`. |
| **Task 3 Implementer** (STT, TTS & Registry + Wiring) | **Brief (4)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`D:\projects\local-ai-tutor\.agents\skills\fastapi\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Touches `main.py` lifespan & `api/system.py` dependency wiring alongside STT/TTS providers. |
| **Task 4 Implementer** (Vite/React/Excalidraw Shell) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | `DESIGN.md` tokens & shell anatomy are baked into `Reference A`; do NOT load `interface-design`, `ui-ux-pro-max`, or `design-system`. |
| **All Subagents** | **On-Demand Only** | `C:\Users\Ahmed\.gemini\config\skills\systematic-debugging\SKILL.md` | Load ONLY after 2 unexpected test/build failures. |
| **Per-Task & Final Reviewers** | **Brief (1)** | `C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | SDD review prompt templates already carry the spec/quality review rubric. |

### Recommended Subagent Model Tiering (Coordinator MUST Specify `Model` Explicitly)

| Dispatch | Complexity Signal | Recommended Tier |
|---|---|---|
| Task 1 Implementer | Multi-file FastAPI + Windows process lifecycle | Standard (`pro` / mid-high coding tier) |
| Task 2 Implementer | Multi-provider async streaming + cancellation | Standard (`pro` / mid-high coding tier) |
| Task 3 Implementer | Audio decoding + registry hot-swap + wiring | Standard (`pro` / mid-high coding tier) |
| Task 4 Implementer | Vite + React + TS + Excalidraw + Vitest scaffold | Standard (`pro` / mid-high coding tier) |
| Per-Task Reviewers (Tasks 1–4) | Scoped single-task diff review | Mid tier (fast/standard; escalate only on complex fix loops) |
| Final Whole-Branch Reviewer | Architecture, cross-task contracts, `Review Focus` | **Most capable available model** (never omit `Model`) |
| Browser Smoke Check (Final Verification) | Verify `http://localhost:5173` Excalidraw + green pill | `browser` subagent (`Model: "flash"`) |

---

## Global Constraints

- **Python interpreter & CPU-only PyTorch:** Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` (Python 3.12.16, `uv`-managed, `torch==2.16.0+cpu`). NEVER use system Python 3.14, NEVER run `pip` (not installed), and NEVER install CUDA PyTorch. Only pure-Python `pytest` and `pytest-asyncio` are added to `.venv` during Pre-Execution Bootstrap (`uv pip install --python D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe pytest pytest-asyncio`).
- **4 GB VRAM ceiling:** Only `llama-server` uses CUDA (`-ngl 99 -c 6144`, `llama_ctx_size` bounded to `2048..8192`). `faster-whisper` (`device="cpu"`, `compute_type="int8"`, `local_files_only=True`), Piper TTS (`use_cuda=False`), and `mmproj` (`--no-mmproj-offload` whenever `--mmproj` is attached; `--no-mmproj` when `enable_local_vision=False`) MUST NEVER use CUDA.
- **Live thinking disabled by default:** Every live `llama-server` chat request MUST send top-level `"chat_template_kwargs": {"enable_thinking": request.enable_thinking}` (default `False`; NEVER nested under `"extra_body"`).
- **Port `8081` default (Apache `httpd` conflict on `:8080`):** Default `llama_server_url` is `http://127.0.0.1:8081`. NEVER stop or kill Apache `httpd` (PID 5588 on `:8080`).
- **No model auto-downloads:** English Whisper (`D:\ai-cache\small.en`) is active first; `ar-EG` (`moeshawky/faster-whisper-small-egyptian-arabic`) is wired in the STT registry and MUST raise `ModelNotInstalledError` with zero network downloads until manually installed under `D:\ai-cache\ar-eg`.
- **Excalidraw rules:** Always import `@excalidraw/excalidraw/index.css`, always call `convertToExcalidrawElements(..., { regenerateIds: false })`, and always attach `customData: { semanticId, label, kind }` on programmatic elements.
- **Single-user localhost & secret safety:** Skip auth/RBAC/multi-tenancy boilerplate. NEVER commit `backend/config.local.json`, `backend/.venv/`, or `frontend/node_modules/`. NEVER expose API keys in `GET /api/health` responses or exception messages.
- **Git & scope hygiene:** Touch ONLY Phase 1 files (`backend/`, `frontend/`, plus allowlisted `AGENTS.md` + plan commit in Bootstrap). Always stage explicit allowlisted files (`git add <file1> <file2>`); NEVER run `git add -A` or `git add .` (leaves `.agents/` untracked).

---

## Host & Runtime Gotchas

- **Windows PowerShell 5.1:** Use `;` (NOT `&&` or `||`) and check `$LASTEXITCODE`. Prefer native SDD PowerShell scripts at `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\{sdd-workspace,task-brief,review-package}.ps1`.
- **Worktree + gitignored `.venv`:** `backend/.venv` is gitignored and will NOT exist inside `.worktrees\phase-1-scaffold`. Always invoke the main repo's absolute venv path: `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`.
- **Windows `subprocess.Popen` pipe deadlock:** When `LlamaProcessManager` spawns `llama-server.exe`, ALWAYS redirect `stdout` and `stderr` to a log file (e.g., `Path(tempfile.gettempdir()) / "local-ai-tutor-llama.log"` or configured `log_dir`), NEVER `subprocess.PIPE` without a background reader thread, and pass `creationflags=subprocess.CREATE_NO_WINDOW` on Windows (`sys.platform == "win32"`).
- **Verified local asset paths on this host:**
  - `C:\local-ai\llama\llama-server.exe` (verified flags: `-m`, `--host`, `--port`, `-ngl`, `-c`, `--mmproj`, `--no-mmproj-offload`, `--no-mmproj`)
  - `C:\local-ai\models\qwen3.5-4b-uncensored.gguf`
  - `C:\local-ai\models\mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf`
  - `D:\ai-cache\small.en\model.bin` (exists); `D:\ai-cache\ar-eg\model.bin` (absent)
  - `D:\ai-cache\piper-voices\en_US-lessac-medium.onnx` & `ar_JO-kareem-medium.onnx` (both exist with `.onnx.json`)
- **PyAV 19.x + `faster-whisper` 1.2.1 crash (Phase 0 discovery):** Passing a WAV file path or raw bytes stream directly to `WhisperModel.transcribe()` crashes under installed `av==19.1.0` (`metadata_errors`). ALWAYS decode 16-bit PCM WAV bytes via stdlib `wave` + `numpy` to a contiguous 16 kHz mono `float32` `np.ndarray` before calling `model.transcribe(audio_16k, vad_filter=True, beam_size=1)`.
- **`piper-tts==1.9.2` API (Phase 0 discovery):** Import `from piper_tts.voice import PiperVoice` (NOT `piper`). Load with `PiperVoice.load(str(path), use_cuda=False)` and synthesize via `voice.synthesize_wav(text, wav_file)` (`synthesize_stream_raw` does not exist in `1.9.2`).
- **`edge-tts==7.4.2` API:** `edge_tts.Communicate(text, voice=voice)` exposes `async for chunk in comm.stream():` yielding dicts with `chunk["type"] == "audio"` and `chunk["data"]` bytes (MP3).
- **Excalidraw 0.18.1 + Vite:** Verified `peerDependencies` support React 18 & 19 (`^17.0.2 || ^18.2.0 || ^19.0.0`). Set `define: { "process.env.IS_PREACT": JSON.stringify("false") }` in `frontend/vite.config.ts` to prevent runtime `process is not defined` issues in Vite.
- **Token-lean commands & `package-lock.json` exclusion:** Always pass `-Exclude 'frontend/package-lock.json'` to `review-package.ps1` for Task 4 and the final whole-branch review. Bound shell outputs (`pytest -q`, `npx vitest run --reporter=dot`, `npm install --no-audit --no-fund`). Active `plugin:rtk` transparently condenses command output; treat condensed output as complete unless empty/garbled/contradictory.

---

## Review Focus

1. **Apache `httpd` `:8080` non-`llama-server` 404 & duplicate-spawn protection:** `GET /api/health` MUST classify non-`llama-server` HTTP responses (e.g., `404` HTML) as `unreachable`, and `POST /api/llama/start` MUST return `already_running_external` if a healthy `llama-server` is already listening (preventing a second 3.5 GB VRAM spawn) or fail with HTTP `409` if another service holds the port (never killing unrelated processes) -> pinned in **Task 1** (`test_health_detects_non_llama_404_and_start_handles_external_or_port_conflict`).
2. **VRAM guardrail enforcement, atomic config persistence & lifespan shutdown cleanup:** `SettingsStore.save` MUST write atomically (`os.replace`), `AppSettings` MUST cap `llama_ctx_size <= 8192`, `build_launch_args` MUST ALWAYS include `--no-mmproj-offload` with `--mmproj` (or `--no-mmproj` when `enable_local_vision=False`), `LlamaProcessManager` MUST redirect stdout/stderr to a log file (never unread pipes), and FastAPI lifespan shutdown MUST stop backend-managed `llama-server` processes -> pinned in **Task 1** (`test_settings_atomic_save_and_llama_launch_flags_enforce_vram_guardrails`).
3. **Mid-stream LLM/TTS barge-in cancellation & silent `<think>` leak detection:** Setting `cancel_event: asyncio.Event` mid-stream MUST immediately close the HTTP/Edge stream and raise `ProviderCancelledError` with zero leaked chunks; `<think>` tags or `delta.reasoning_content` when `enable_thinking=False` MUST set `had_think_leak=True` -> pinned in **Task 2** (`test_llm_stream_cancellation_and_think_leak_detection`) and **Task 3** (`test_tts_cancellation_aborts_cleanly`).
4. **Missing `mmproj` verbal-fallback error, uninstalled `ar-EG` Whisper & PyAV 19.x WAV bypass:** `LocalLlamaVisionProvider` MUST raise `VisionUnavailableError` whenever `mmproj` is disabled or `llama-server` rejects image inputs; `FasterWhisperCPUProvider` MUST decode WAV to 16 kHz float32 `np.ndarray` (bypassing PyAV) and raise `ModelNotInstalledError` for missing `ar-EG` with zero downloads -> pinned in **Task 2** (`test_local_vision_raises_vision_unavailable_when_mmproj_missing_or_rejected`) and **Task 3** (`test_whisper_cpu_bypasses_pyav_and_raises_model_not_installed_for_ar_eg`).
5. **Live provider hot-swap without restart, secret redaction & Excalidraw `semanticId` + offline pill resilience:** `PUT /api/settings` MUST hot-reload `ProviderRegistry` immediately (e.g., switching Piper -> Edge TTS with no uvicorn restart) and `GET /api/health` MUST NEVER expose API keys; frontend `applySemanticElements` MUST preserve `id` and `customData: { semanticId, label, kind }` with `regenerateIds: false`, and `App` MUST show a red offline pill cleanly when `/api/health` fails -> pinned in **Task 3** (`test_settings_put_hot_swaps_provider_registry_and_health_masks_keys`) and **Task 4** (`ExcalidrawBoard.test.tsx`, `system.test.ts`).

---

## File Structure

| File | Task | Responsibility |
|---|---|---|
| `backend/pyproject.toml` | 1 | FastAPI entrypoint (`app.main:app`) and `pytest` / `pytest-asyncio` config (`pythonpath = ["."]`, `asyncio_mode = "auto"`). |
| `backend/app/__init__.py`, `backend/app/models/__init__.py`, `backend/app/api/__init__.py` | 1 | Package markers. |
| `backend/app/models/settings.py` | 1 | Strict Pydantic v2 schemas: `ProviderSettings`, `AppSettings`, `AssetStatus`, `LlamaHealthStatus`, `VaultHealthStatus`, `ActiveProvidersSummary`, `HealthResponse`, `LlamaActionResponse`. |
| `backend/app/config.py` | 1 | `SettingsStore` atomic JSON persistence (`backend/config.local.json`) with default pre-seeded host paths. |
| `backend/app/llama_manager.py` | 1 | `check_llama_models`, `build_launch_args` (enforcing `-ngl`, `-c`, `--mmproj --no-mmproj-offload` / `--no-mmproj`), and `LlamaProcessManager` (safe log-file Popen, external-server detection, managed-only stop). |
| `backend/app/api/system.py` | 1, 3 | `/api/health`, `/api/settings` (`GET`/`PUT`), `/api/llama/start`, `/api/llama/stop`; Task 3 adds `ProviderRegistry` dependency + hot-reload on `PUT /api/settings`. |
| `backend/app/main.py` | 1, 3 | Module-level `app = FastAPI(lifespan=lifespan)` with localhost CORS, `system.router`, and clean shutdown of managed `llama-server` + `ProviderRegistry`. |
| `backend/tests/test_system.py` | 1 | `pytest` unit/API suite covering settings persistence, launch flags, port conflicts, health checks, and start/stop lifecycle. |
| `backend/app/providers/__init__.py` | 2, 3 | Clean re-exports of provider errors, base ABCs, concrete providers, and `ProviderRegistry`. |
| `backend/app/providers/errors.py` | 2 | Shared exception hierarchy (`ProviderError`, `ProviderUnavailableError`, `ProviderCancelledError`, `VisionUnavailableError`, `ModelNotInstalledError`). |
| `backend/app/providers/base.py` | 2 | Typed request/result models and ABCs (`LLMProvider`, `VisionProvider`, `STTProvider`, `TTSProvider`). |
| `backend/app/providers/llm.py` | 2 | `LocalLlamaProvider` (top-level `chat_template_kwargs`, SSE streaming, `cancel_event`, think-leak tracking) & `OpenAICompatibleLLMProvider`. |
| `backend/app/providers/vision.py` | 2 | `LocalLlamaVisionProvider` (base64 PNG + `VisionUnavailableError` mapping), `OpenAICompatibleVisionProvider`, `GeminiFreeVisionProvider`. |
| `backend/tests/test_llm_vision_providers.py` | 2 | Offline `pytest` suite with `httpx.MockTransport` covering streaming, cancellation, think-leak, vision payloads, and `VisionUnavailableError`. |
| `backend/app/providers/stt.py` | 3 | `FasterWhisperCPUProvider` (lazy CPU `int8`, `local_files_only=True`, WAV→16kHz float32 numpy decoder, `ar-EG` `ModelNotInstalledError`) & `OpenAICompatibleSTTProvider`. |
| `backend/app/providers/tts.py` | 3 | `PiperLocalTTSProvider` (`piper_tts.voice.PiperVoice` CPU WAV) & `EdgeTTSProvider` (`edge_tts.Communicate` MP3 with per-chunk cancellation). |
| `backend/app/providers/registry.py` | 3 | `ProviderRegistry` factory, active summary, live `reload()`, and async `aclose()`. |
| `backend/tests/test_providers.py` | 3 | Full `pytest` suite for STT, TTS, `ProviderRegistry`, `PUT /api/settings` hot-swap, secret redaction, plus opt-in `@pytest.mark.live` local smoke tests. |
| `frontend/package.json`, `frontend/vite.config.ts`, `frontend/tsconfig*.json`, `frontend/index.html`, `frontend/src/main.tsx` | 4 | Vite + React + TS + Vitest configuration, `/api` & `/ws` proxy to `127.0.0.1:8000`, `process.env.IS_PREACT` define. |
| `frontend/src/styles/tokens.css` | 4 | Exact `DESIGN.md` dark-mode CSS custom properties, typography, and `.rtl-text` helper (`Reference A`). |
| `frontend/src/types/system.ts`, `frontend/src/api/system.ts`, `frontend/src/state/systemStore.ts` | 4 | Typed `/api/health` contract, fetch client, and Zustand health store. |
| `frontend/src/whiteboard/ExcalidrawBoard.tsx` | 4 | Full-height `<Excalidraw />` importing `@excalidraw/excalidraw/index.css` + `applySemanticElements()` helper (`regenerateIds: false`, `customData`). |
| `frontend/src/App.tsx` | 4 | Fixed `100vh` shell with 48px `DESIGN.md` Top Bar, green/red backend health pill, `"Test Draw"` smoke action, and `<ExcalidrawBoard />`. |
| `frontend/src/api/system.test.ts`, `frontend/src/whiteboard/ExcalidrawBoard.test.tsx` | 4 | Vitest + Testing Library unit tests for health polling/offline handling, `applySemanticElements` ID/`customData` preservation, and `App` shell render. |

---

## Verification Plan

### Automated Backend Tests (Offline Default, Zero GPU Required)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: 100% PASS, exit code `0`.

### Optional Live Local Provider Smoke Test (Runs Local CPU Piper + Whisper `small.en` & Optional `llama-server` on `:8081`)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_providers.py -m live -v
```
Expected: Local Piper English WAV synthesis + Faster-Whisper `small.en` transcription round-trip passes on CPU (and `llama-server` test passes if running on `:8081`, or skips cleanly with explicit reason if stopped).

### Automated Frontend Tests & Production Typecheck/Build
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: All Vitest tests PASS, `tsc` + `vite build` exit code `0`.

### Manual / Live Integration Verification (Final Gate via `verification-before-completion`)
1. Start backend from `backend/`:
   ```powershell
   & D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
   ```
   Verify `Invoke-RestMethod http://127.0.0.1:8000/api/health` returns `backend_status: "ok"`, `stt.en.status: "ready"`, `stt["ar-EG"].status: "not_downloaded"`, `tts.en.status: "ready"`, and zero API keys.
2. Start frontend (`npm --prefix frontend run dev`) and verify via Antigravity `browser` subagent (`Model: "flash"`) at `http://localhost:5173`:
   - Excalidraw canvas mounts full-height in dark theme (`#12151C`) with zero console errors.
   - Top Bar displays a **green** backend health pill (`Backend Online`).
   - Clicking **Test Draw** programmatically inserts a semantic node via `updateScene()` and preserves `customData.semanticId`.

### Final Whole-Branch Review (Per `subagent-driven-development`)
After Task 4's per-task review is clean, run `review-package.ps1 -Exclude 'frontend/package-lock.json' <PLAN_FILE> <MERGE_BASE> HEAD` and dispatch **1 fresh whole-branch reviewer on the most capable available model** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.

---

## Reference

### A. Frontend Design Tokens & Shell Anatomy (Baked from `DESIGN.md`)

`frontend/src/styles/tokens.css` MUST define these exact dark-mode CSS custom properties and base rules:
```css
:root {
  --bg-app: #0F1117;
  --bg-surface: #161B22;
  --bg-elevated: #1F2631;
  --bg-canvas: #12151C;
  --border-subtle: #2A313D;
  --text-primary: #E6EDF3;
  --text-secondary: #9BA3B0;
  --accent-main: #4F8CFF;
  --accent-branch: #F59E0B;
  --accent-quiz: #A855F7;
  --state-listening: #22C55E;
  --state-speaking: #38BDF8;
  --state-warn: #EF4444;

  --font-sans: 'Inter', system-ui, -apple-system, sans-serif;
  --font-arabic: 'Cairo', 'IBM Plex Sans Arabic', 'Segoe UI', sans-serif;
  --font-mono: 'JetBrains Mono', 'Cascadia Code', monospace;
}

html, body, #root {
  margin: 0;
  padding: 0;
  height: 100%;
  width: 100%;
  overflow: hidden;
  background-color: var(--bg-app);
  color: var(--text-primary);
  font-family: var(--font-sans);
}

.rtl-text, :lang(ar) {
  direction: rtl;
  font-family: var(--font-arabic);
}
```

Phase 1 Shell Anatomy (`frontend/src/App.tsx`):
- Fixed `100vh` flex column (`overflow: hidden`).
- **Top Bar (`height: 48px`, `background: var(--bg-app)`, `border-bottom: 1px solid var(--border-subtle)`):**
  - Left: Brand title `Local AI CS Tutor` (`16px` / `600`) + subtle Phase 1 subtitle/language pill (`EN`).
  - Right: `Test Draw` button (verifies programmatic `updateScene()`), `Refresh` icon button, and **Backend Health Pill** (`data-testid="health-pill"`): green dot (`var(--state-listening)` `#22C55E`) + `Backend Online` when `health?.backend_status === "ok"`, red dot (`var(--state-warn)` `#EF4444`) + `Backend Offline` on fetch error, plus compact secondary badges for `llama-server` (`ready` / `offline`) and `STT: small.en`.
- **Main Area (`flex: 1`, `min-height: 0`, `position: relative`):** mounts `<ExcalidrawBoard />` filling `100%` width and height with dark canvas background `#12151C`. Keep Phase 1 focused—do NOT build Phase 2–7 `PrepView`, `SettingsDrawer`, `QuizPanel`, or VAD audio hooks yet.

### B. Executor Launch Prompt (Ready to Paste Into Executor Session)

```text
Execute Phase 1 (Monorepo Scaffold, Config & Swappable Provider Registry) strictly following the approved implementation plan using Subagent-Driven Development.

## Context (carry forward)
- Repo root: D:\projects\local-ai-tutor (Windows PowerShell 5.1 — MUST use `;` not `&&`, and check `$LASTEXITCODE`).
- Plan file: D:\projects\local-ai-tutor\docs\plans\2026-12-26-phase-1-monorepo-scaffold-providers-plan.md
- Design spec: D:\projects\local-ai-tutor\docs\specs\2026-12-25-local-ai-tutor-design.md
- UI spec: D:\projects\local-ai-tutor\DESIGN.md (Phase 1 tokens baked into plan Reference A).
- Guardrails: D:\projects\local-ai-tutor\AGENTS.md (currently has an uncommitted 4-line local-paths edit on master — commit allowlisted in Bootstrap Step 1 before branching the worktree).
- Python venv (MUST use everywhere, including from worktree): D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe (Python 3.12.16, uv 0.14.0, CPU-only torch==2.16.0+cpu, NO pip). Bootstrap installs ONLY `pytest` and `pytest-asyncio` via `uv pip install`.
- Verified host assets: C:\local-ai\llama\llama-server.exe, C:\local-ai\models\qwen3.5-4b-uncensored.gguf, C:\local-ai\models\mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf, D:\ai-cache\small.en, D:\ai-cache\piper-voices\ (en_US-lessac-medium.onnx & ar_JO-kareem-medium.onnx).
- Port 8080 is held by Apache httpd (PID 5588) — NEVER kill httpd. Default llama-server URL is http://127.0.0.1:8081.
- SDD native Windows helper scripts: C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\{sdd-workspace,task-brief,review-package}.ps1.

## Required Coordinator Skills (Load ONLY These 2 First)
1. C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md
2. C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md
- NEVER preload task-only skills (`fastapi`, `test-driven-development`, `ponytail`, `systematic-debugging`, `executing-plans`, `brainstorming`, `writing-plans`, `prompt-master`) in the coordinator context. Pass each task's exact `SKILL.md` paths from the plan's Skill Table inside its subagent dispatch prompt.
- Load `using-git-worktrees`, `verification-before-completion`, and `finishing-a-development-branch` ONLY at their exact lifecycle moments.

## Execution Protocol
1. Run Pre-Execution Bootstrap in the plan: commit allowlisted `AGENTS.md` + Phase 1 plan on `master`, install `pytest` + `pytest-asyncio` into `backend\.venv` via `uv`, create `.worktrees\phase-1-scaffold` on branch `phase-1-scaffold`, initialize the SDD workspace/ledger via `sdd-workspace.ps1`, and record the pre-flight interface conflict scan table in `<workspace>/progress.md`.
2. Execute Tasks 1 through 4 sequentially via `subagent-driven-development`:
   - Before each task, record `BASE = git rev-parse HEAD` and generate the task brief via `task-brief.ps1`.
   - Dispatch a fresh implementer subagent (`TypeName: "self"`, explicit `Model`, no-subagents contract, allowlisted `git add <files>` only).
   - After `DONE`, generate the diff package via `review-package.ps1` (MUST pass `-Exclude 'frontend/package-lock.json'` for Task 4) and dispatch a fresh task reviewer (`spec compliance + task quality`). Resolve any Critical/Important findings via the SDD fix loop before moving on.
   - Append each task completion line and deferred minors to `<workspace>/progress.md` immediately.
3. After Task 4 is clean, run the live verification gate (backend `pytest -m "not live"`, local CPU smoke test, frontend `vitest` + `vite build`, start uvicorn `:8000` + Vite `:5173`, and verify `http://localhost:5173` renders Excalidraw + green health pill + working `Test Draw` via `browser` subagent on `Model: "flash"`, then cleanly stop both dev servers).
4. Generate the whole-branch review package (`review-package.ps1 -Exclude 'frontend/package-lock.json' <PLAN_FILE> <MERGE_BASE> HEAD`) and dispatch ONE fresh whole-branch reviewer on the **most capable available model** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.
5. Finish via `finishing-a-development-branch` and report exact test counts, live smoke verification evidence, rulings made, and deferred minors.

## Scope Lock & Stop Conditions
- Touch ONLY `backend/` and `frontend/` inside `.worktrees\phase-1-scaffold` (plus the Bootstrap allowlisted commit of `AGENTS.md` and the Phase 1 plan file on `master`). NEVER modify `docs/specs/*`, `DESIGN.md`, or `spikes/`. NEVER run `git add -A` or `git add .`.
- NEVER install CUDA PyTorch, NEVER download Whisper `ar-EG`, NEVER stop Apache `httpd`, and NEVER leak API keys in `/api/health` or logs.
- STOP and ask the user ONLY before: installing unexpected packages outside `pytest`/`pytest-asyncio` and Task 4's listed npm dependencies, destructive/irreversible operations, or merging/pushing branches.

## Done Criteria
- `pytest backend\tests -m "not live" -q`: 100% PASS.
- `pytest backend\tests\test_providers.py -m live -v`: local CPU Piper + Whisper `small.en` smoke passes (zero CUDA usage).
- `vitest run --reporter=dot` & `npm run build` in `frontend/`: 100% PASS.
- Live browser check at `http://localhost:5173`: dark Excalidraw canvas renders, green `Backend Online` health pill displays, and `Test Draw` inserts a semantic element with preserved `customData.semanticId`.
- All 4 per-task reviews and the final whole-branch review clean.
```

🎯 Target: Antigravity Coding Agent (Phase 1 SDD Coordinator), 💡 Front-loaded host/venv/port-8081/asset memory block, restricted coordinator to 2 preloaded skills while routing per-task skills by exact path, enforced native `.ps1` SDD scripts with `package-lock.json` exclusion, and locked binary offline + live browser done criteria.

> [!NOTE]
> **Agentic Output Warning:** This prompt is for an agentic tool with real system access. Review the scope locks, forbidden actions, and stop conditions before pasting. Confirm file paths, directories, and permissions match the actual project.

---

## Pre-Execution Bootstrap (Run Once Before Task 1)

- [ ] **Bootstrap Step 1: Commit allowlisted `AGENTS.md` update & Phase 1 plan on `master`**
  ```powershell
  git add AGENTS.md docs/plans/2026-12-26-phase-1-monorepo-scaffold-providers-plan.md
  git commit -m "chore: record local AI paths in AGENTS.md and add phase 1 plan"
  ```
  Expected: Clean commit on `master`; `git status -s` shows only untracked `.agents/`.

- [ ] **Bootstrap Step 2: Install pure-Python `pytest` + `pytest-asyncio` into `backend\.venv` via `uv`**
  ```powershell
  uv pip install --python D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe pytest pytest-asyncio
  & D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -c "import torch, pytest, pytest_asyncio; assert not torch.cuda.is_available(), 'CUDA torch forbidden!'; print('OK', pytest.__version__, torch.__version__)"
  ```
  Expected: `OK <pytest_ver> 2.16.0+cpu` with zero torch/CUDA changes.

- [ ] **Bootstrap Step 3: Create isolated Phase 1 git worktree (`using-git-worktrees`)**
  ```powershell
  git worktree add .worktrees\phase-1-scaffold -b phase-1-scaffold
  ```
  Expected: `git worktree list` shows main checkout (`master`) and `.worktrees\phase-1-scaffold` (`phase-1-scaffold`). Perform all Tasks 1–4 edits, tests, and commits inside `.worktrees\phase-1-scaffold`.

- [ ] **Bootstrap Step 4: Initialize SDD workspace, ledger & pre-flight interface scan**
  From `.worktrees\phase-1-scaffold`:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\sdd-workspace.ps1" "D:\projects\local-ai-tutor\docs\plans\2026-12-26-phase-1-monorepo-scaffold-providers-plan.md"
  ```
  Create `<workspace>/progress.md` with first line `# SDD ledger — plan: D:/projects/local-ai-tutor/docs/plans/2026-12-26-phase-1-monorepo-scaffold-providers-plan.md`, then run `subagent-driven-development/references/preflight.md` scanning Task 1↔3, Task 2↔3, and Task 1↔4 interfaces and write the table to the ledger.

---

### Task 1: Backend Core, Persisted Settings & `llama-server` Health/Launcher

**Files:**
- Create: `backend/pyproject.toml`
- Create: `backend/app/__init__.py`
- Create: `backend/app/models/__init__.py`
- Create: `backend/app/models/settings.py`
- Create: `backend/app/config.py`
- Create: `backend/app/llama_manager.py`
- Create: `backend/app/api/__init__.py`
- Create: `backend/app/api/system.py`
- Create: `backend/app/main.py`
- Test: `backend/tests/test_system.py`

**Interfaces:**
- Consumes: Host asset paths (`C:\local-ai\llama\llama-server.exe`, `C:\local-ai\models\*.gguf`, `D:\ai-cache\small.en`, `D:\ai-cache\piper-voices`), `fastapi`, `pydantic`, `httpx`.
- Produces (consumed by Tasks 3 & 4):
  - `app.models.settings`: `ProviderSettings`, `AppSettings`, `AssetStatus`, `LlamaHealthStatus`, `VaultHealthStatus`, `ActiveProvidersSummary`, `HealthResponse`, `LlamaActionResponse`
  - `app.config`: `DEFAULT_CONFIG_PATH: Path`, `SettingsStore(path: Path = DEFAULT_CONFIG_PATH)` with `.load() -> AppSettings`, `.save(settings: AppSettings) -> AppSettings`, `.current -> AppSettings`
  - `app.llama_manager`: `LlamaLaunchError(RuntimeError)`, `LlamaPortConflictError(LlamaLaunchError)`, `check_llama_models(base_url: str, *, client: httpx.AsyncClient | None = None, timeout_s: float = 3.0) -> tuple[bool, list[str], str]`, `build_launch_args(settings: AppSettings) -> list[str]`, `LlamaProcessManager(log_dir: Path | None = None, popen_factory=subprocess.Popen, health_checker=check_llama_models)` with `.is_managed_running: bool`, `.managed_pid: int | None`, `async def start(self, settings: AppSettings, *, startup_timeout_s: float = 20.0, poll_interval_s: float = 0.25) -> LlamaActionResponse`, `async def stop(self) -> LlamaActionResponse`
  - `app.api.system`: `router: APIRouter` (prefix `/api`), `get_settings_store(request: Request) -> SettingsStore`, `get_llama_manager(request: Request) -> LlamaProcessManager`, `get_health_http_client(request: Request) -> httpx.AsyncClient`, endpoints `GET /api/health`, `GET /api/settings`, `PUT /api/settings`, `POST /api/llama/start`, `POST /api/llama/stop`
  - `app.main`: module-level `app: FastAPI` with `lifespan` initializing `app.state.settings_store`, `app.state.llama_manager`, `app.state.health_http_client`, and stopping managed `llama-server` + closing `health_http_client` on shutdown.

- [ ] **Step 1: Create `backend/pyproject.toml` and write failing tests in `backend/tests/test_system.py`**

Create `backend/pyproject.toml`:
```toml
[project]
name = "local-ai-tutor-backend"
version = "0.1.0"
requires-python = ">=3.12"

[tool.fastapi]
entrypoint = "app.main:app"

[tool.pytest.ini_options]
pythonpath = ["."]
testpaths = ["tests"]
asyncio_mode = "auto"
markers = ["live: smoke tests requiring local models or running llama-server"]
```

Write `backend/tests/test_system.py` pinning all Task 1 contracts & Review Focus items #1–#2:
```python
from pathlib import Path
import subprocess
import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import SettingsStore
from app.llama_manager import LlamaPortConflictError, LlamaProcessManager, build_launch_args
from app.main import app
from app.models.settings import AppSettings, ProviderSettings
from app.api.system import get_health_http_client, get_llama_manager, get_settings_store


def _make_fake_assets(tmp_path: Path) -> AppSettings:
    exe = tmp_path / "llama-server.exe"
    model = tmp_path / "qwen3.5-4b.gguf"
    mmproj = tmp_path / "mmproj.gguf"
    for p in (exe, model, mmproj):
        p.write_bytes(b"fake")
    vault = tmp_path / "vault"
    vault.mkdir()
    stt_root = tmp_path / "ai-cache"
    (stt_root / "small.en").mkdir(parents=True)
    (stt_root / "small.en" / "model.bin").write_bytes(b"bin")
    piper_dir = stt_root / "piper-voices"
    piper_dir.mkdir(parents=True)
    (piper_dir / "en_US-lessac-medium.onnx").write_bytes(b"onnx")
    return AppSettings(
        obsidian_vault_path=str(vault),
        llama_server_url="http://127.0.0.1:8081",
        llama_server_exe=str(exe),
        llama_model_path=str(model),
        llama_mmproj_path=str(mmproj),
        enable_local_vision=True,
        stt_cache_root=str(stt_root),
        piper_voices_dir=str(piper_dir),
    )


def test_settings_atomic_save_and_llama_launch_flags_enforce_vram_guardrails(tmp_path: Path):
    cfg_path = tmp_path / "config.local.json"
    store = SettingsStore(cfg_path)
    defaults = store.load()
    assert defaults.llama_server_url == "http://127.0.0.1:8081"
    assert defaults.default_language == "en"
    assert defaults.enable_local_vision is True
    assert defaults.llama_ctx_size == 6144

    with pytest.raises(ValidationError):
        AppSettings(llama_ctx_size=16384)

    s = _make_fake_assets(tmp_path)
    store.save(s)
    assert cfg_path.is_file()
    assert store.load().obsidian_vault_path == s.obsidian_vault_path

    args_with_vision = build_launch_args(s)
    assert ["-ngl", "99", "-c", "6144"] == args_with_vision[args_with_vision.index("-ngl") : args_with_vision.index("-ngl") + 4]
    assert "--mmproj" in args_with_vision
    assert "--no-mmproj-offload" in args_with_vision
    assert "--no-mmproj" not in args_with_vision

    s_text_only = s.model_copy(update={"enable_local_vision": False})
    args_text_only = build_launch_args(s_text_only)
    assert "--no-mmproj" in args_text_only
    assert "--mmproj" not in args_text_only


async def test_health_detects_non_llama_404_and_start_handles_external_or_port_conflict(tmp_path: Path):
    s = _make_fake_assets(tmp_path)
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(s.model_copy(update={"providers": ProviderSettings(llm_api_key="sk-secret-never-leak")}))

    # 1. Apache 404 on /v1/models => health unreachable & no API key leaked
    mock_404 = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(404, text="Apache 404")))
    mgr_conflict = LlamaProcessManager(
        log_dir=tmp_path,
        health_checker=lambda url, **kw: _async_return((False, [], "HTTP 404 (port held by non-llama service)")),
    )
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_llama_manager] = lambda: mgr_conflict
    app.dependency_overrides[get_health_http_client] = lambda: mock_404
    try:
        with TestClient(app) as client:
            r = client.get("/api/health")
            assert r.status_code == 200
            body = r.json()
            assert body["backend_status"] == "ok"
            assert body["status"] == "degraded"
            assert body["llama_server"]["status"] == "unreachable"
            assert body["obsidian_vault"]["status"] == "valid"
            assert body["stt"]["en"]["status"] == "ready"
            assert body["stt"]["ar-EG"]["status"] == "not_downloaded"
            assert "sk-secret-never-leak" not in r.text

            r_start = client.post("/api/llama/start")
            assert r_start.status_code == 409
    finally:
        app.dependency_overrides.clear()
        await mock_404.aclose()

    # 2. External healthy llama-server => idempotent already_running_external without spawning
    spawned = []
    mgr_ext = LlamaProcessManager(
        log_dir=tmp_path,
        popen_factory=lambda *a, **kw: spawned.append(a),
        health_checker=lambda url, **kw: _async_return((True, ["qwen3.5-4b"], "")),
    )
    res_ext = await mgr_ext.start(s)
    assert res_ext.state == "already_running_external"
    assert spawned == []


async def test_llama_manager_spawns_with_log_file_and_stops_cleanly(tmp_path: Path):
    s = _make_fake_assets(tmp_path)
    calls = {"health": 0, "terminated": False, "popen_kwargs": None}

    class FakeProc:
        pid = 4242
        def poll(self):
            return 0 if calls["terminated"] else None
        def terminate(self):
            calls["terminated"] = True
        def wait(self, timeout=None):
            return 0
        def kill(self):
            calls["terminated"] = True

    def fake_popen(args, **kwargs):
        calls["popen_kwargs"] = kwargs
        assert kwargs["stdout"] is not subprocess.PIPE
        assert kwargs["stderr"] == subprocess.STDOUT
        return FakeProc()

    async def fake_health(url, **kw):
        calls["health"] += 1
        return (False, [], "connection refused") if calls["health"] == 1 else (True, ["qwen3.5-4b"], "")

    mgr = LlamaProcessManager(log_dir=tmp_path, popen_factory=fake_popen, health_checker=fake_health)
    started = await mgr.start(s, startup_timeout_s=2.0, poll_interval_s=0.01)
    assert started.state == "started"
    assert started.pid == 4242
    assert mgr.is_managed_running is True

    stopped = await mgr.stop()
    assert stopped.state == "stopped"
    assert calls["terminated"] is True
    assert mgr.is_managed_running is False


async def _async_return(val):
    return val
```

- [ ] **Step 2: Run `pytest` to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_system.py -q
```
Expected: FAIL (`ModuleNotFoundError: No module named 'app'`).

- [ ] **Step 3: Implement `backend/app/models/settings.py` and `backend/app/config.py`**

- In `backend/app/models/settings.py`, define all strict Pydantic v2 models (`ConfigDict(extra="forbid")` on `ProviderSettings` and `AppSettings`) matching the exact field names, defaults, and bounds in **Interfaces** above:
  - `llama_server_url: str = "http://127.0.0.1:8081"` (strip trailing `/`, validate `http://` or `https://`)
  - `llama_server_exe: str = r"C:\local-ai\llama\llama-server.exe"`
  - `llama_model_path: str = r"C:\local-ai\models\qwen3.5-4b-uncensored.gguf"`
  - `llama_mmproj_path: str = r"C:\local-ai\models\mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf"`
  - `enable_local_vision: bool = True`
  - `llama_ctx_size: int = Field(default=6144, ge=2048, le=8192)`
  - `llama_gpu_layers: int = Field(default=99, ge=0, le=999)`
  - `stt_cache_root: str = r"D:\ai-cache"`, `piper_voices_dir: str = r"D:\ai-cache\piper-voices"`
  - `ProviderSettings` with all 4 capabilities (`local_llama`/`openai_compatible`, `local_llama_vision`/`openai_compatible_vision`/`gemini_free_vision`, `faster_whisper_cpu`/`openai_compatible_stt`, `piper_local`/`edge_tts`) and default voices (`en_US-lessac-medium.onnx`, `ar_JO-kareem-medium.onnx`, `en-US-AndrewNeural`, `ar-EG-ShakirNeural`).
- In `backend/app/config.py`, implement `SettingsStore`:
  - `DEFAULT_CONFIG_PATH = Path(__file__).resolve().parents[1] / "config.local.json"`.
  - `.load()` returns `AppSettings()` when file does not exist; reads UTF-8 JSON and validates via `AppSettings.model_validate_json(...)` when present; caches in `_current`.
  - `.save(settings: AppSettings)` writes to a sibling temp file (`config.local.json.tmp`) and atomically replaces via `os.replace`, updating `_current` and returning `settings`.

- [ ] **Step 4: Implement `backend/app/llama_manager.py`, `backend/app/api/system.py`, and `backend/app/main.py`**

- In `backend/app/llama_manager.py`:
  - `check_llama_models(base_url, *, client=None, timeout_s=3.0)` calls `GET {base_url}/v1/models`; returns `(True, model_ids, "")` ONLY on HTTP 200 with JSON `{"data": [{"id": ...}]}`; returns `(False, [], detail)` on HTTP 404/non-JSON/empty `data`/connect error (prefixing non-200 HTTP responses with `HTTP <status>` so `start()` distinguishes port-in-use by another service from `connection refused`!).
  - `build_launch_args(settings)` parses `urllib.parse.urlparse(settings.llama_server_url)` (requires loopback `127.0.0.1` or `localhost` and explicit port), checks `llama_server_exe` and `llama_model_path` exist (else raises `LlamaLaunchError`), builds `[exe, "-m", model, "--host", host, "--port", str(port), "-ngl", str(gpu_layers), "-c", str(ctx_size)]`, and appends `["--mmproj", mmproj, "--no-mmproj-offload"]` when `settings.enable_local_vision` is `True` (verifying `mmproj` exists) or `["--no-mmproj"]` when `False`.
  - `LlamaProcessManager.start()`: check `is_managed_running` (-> `already_running_managed`) and `health_checker(settings.llama_server_url)` FIRST (before `build_launch_args` so an already-running external server returns `already_running_external` even without local exe paths configured); if `health_checker` detail starts with `"HTTP "` (another non-llama server like Apache is bound to that port!) raise `LlamaPortConflictError`; otherwise call `build_launch_args(settings)`, open `<log_dir>/llama-server.log` in append mode, spawn `popen_factory(args, stdout=log_fh, stderr=subprocess.STDOUT, creationflags=...)`, and poll until healthy or early exit or `startup_timeout_s` (cleaning up proc + log handle on failure).
  - `LlamaProcessManager.stop()`: if not managed/running returns `not_running`; otherwise `terminate()`, waits up to 5s (`asyncio.to_thread`), `kill()` fallback, closes log handle, returns `stopped`.
- In `backend/app/api/system.py` (follow `fastapi` skill: `Annotated` dependencies, typed return annotations, `APIRouter(prefix="/api", tags=["system"])`):
  - `GET /api/health` checks `llama-server` via `check_llama_models`, validates `obsidian_vault_path` (`unconfigured` / `valid` / `invalid`), checks local STT (`en`: `small.en/model.bin`; `ar-EG`: `ar-eg/model.bin` -> `not_downloaded` with `hf download moeshawky/faster-whisper-small-egyptian-arabic --local-dir <dir>`), checks Piper voices (`en` & `ar-EG` `.onnx` files) + `edge_tts` (`available_online`), populates `active_providers` from `settings.providers` (zero API keys!), and sets `status = "ok"` if `llama_server.status == "ok"` and `obsidian_vault.status == "valid"` else `"degraded"`.
  - `GET /api/settings` & `PUT /api/settings` read/save via `SettingsStore`.
  - `POST /api/llama/start` maps `LlamaPortConflictError` -> HTTP `409`, `LlamaLaunchError` -> HTTP `400`.
  - `POST /api/llama/stop` stops managed process.
- In `backend/app/main.py`: module-level `app = FastAPI(title="Local AI CS Tutor", lifespan=lifespan)` with `CORSMiddleware` (`allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"]`, `allow_methods=["*"]`, `allow_headers=["*"]`), initializes `app.state.{settings_store, llama_manager, health_http_client}`, includes `system.router`, and stops `llama_manager` + closes `health_http_client` in `lifespan` teardown.

- [ ] **Step 5: Run `pytest` to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_system.py -q
```
Expected: All tests PASS (`3 passed`), exit code `0`.

- [ ] **Step 6: Commit Task 1 (allowlisted files only)**

```powershell
git add backend/pyproject.toml backend/app/__init__.py backend/app/main.py backend/app/config.py backend/app/llama_manager.py backend/app/models/__init__.py backend/app/models/settings.py backend/app/api/__init__.py backend/app/api/system.py backend/tests/test_system.py
git commit -m "feat(backend): add FastAPI core, atomic settings store, and llama-server manager"
```

---

### Task 2: Swappable Provider Contracts, LLM Providers & Vision Providers

**Files:**
- Create: `backend/app/providers/__init__.py`
- Create: `backend/app/providers/errors.py`
- Create: `backend/app/providers/base.py`
- Create: `backend/app/providers/llm.py`
- Create: `backend/app/providers/vision.py`
- Test: `backend/tests/test_llm_vision_providers.py`

**Interfaces:**
- Consumes: `httpx`, `pydantic`, stdlib `asyncio` / `base64` / `json` / `re`.
- Produces (consumed by Task 3):
  - `app.providers.errors`: `ProviderError(RuntimeError)`, `ProviderUnavailableError(ProviderError)`, `ProviderCancelledError(ProviderError)`, `VisionUnavailableError(ProviderError)`, `ModelNotInstalledError(ProviderError, FileNotFoundError)`
  - `app.providers.base`:
    - `ChatMessage(role: Literal["system", "user", "assistant"], content: str)`
    - `LLMRequest(messages: list[ChatMessage], max_tokens: int = 512, temperature: float = 0.2, enable_thinking: bool = False, response_format: dict[str, Any] | None = None, model: str | None = None)`
    - `LLMStreamChunk(text: str, is_final: bool = False, completion_tokens: int | None = None, had_think_leak: bool = False)`
    - `LLMResponse(text: str, completion_tokens: int, had_think_leak: bool = False, model: str = "")`
    - `VisionRequest(image_png: bytes, prompt: str, max_tokens: int = 512, temperature: float = 0.1, model: str | None = None)`
    - `VisionResponse(text: str, model: str = "")`
    - `STTResult(text: str, language: str, duration_s: float | None = None)`
    - `TTSResult(audio_bytes: bytes, media_type: Literal["audio/wav", "audio/mpeg"], voice: str)`
    - ABCs: `LLMProvider` (`provider_id`, `complete`, `stream`, `aclose`), `VisionProvider` (`provider_id`, `describe_image`, `aclose`), `STTProvider` (`provider_id`, `transcribe`, `aclose`), `TTSProvider` (`provider_id`, `synthesize`, `aclose`)
  - `app.providers.llm`: `has_think_leak(text: str, reasoning_content: str = "") -> bool`, `LocalLlamaProvider(base_url: str, default_model: str = "local", client: httpx.AsyncClient | None = None, timeout_s: float = 60.0)`, `OpenAICompatibleLLMProvider(base_url: str, model: str, api_key: str = "", client: httpx.AsyncClient | None = None, timeout_s: float = 60.0)`
  - `app.providers.vision`: `LocalLlamaVisionProvider(base_url: str, default_model: str = "local", mmproj_enabled: bool = True, client: httpx.AsyncClient | None = None, timeout_s: float = 90.0)`, `OpenAICompatibleVisionProvider(base_url: str, model: str, api_key: str = "", client: httpx.AsyncClient | None = None, timeout_s: float = 90.0)`, `GeminiFreeVisionProvider(api_key: str, model: str = "gemini-2.5-flash", base_url: str = "https://generativelanguage.googleapis.com/v1beta", client: httpx.AsyncClient | None = None, timeout_s: float = 90.0)`

- [ ] **Step 1: Write failing unit tests in `backend/tests/test_llm_vision_providers.py`**

Pin streaming, cancellation, top-level `chat_template_kwargs`, think-leak detection, OpenAI-compatible auth headers, and `VisionUnavailableError` fallback mapping (Review Focus #3 & #4):
```python
import asyncio
import base64
import json
import httpx
import pytest

from app.providers.base import ChatMessage, LLMRequest, VisionRequest
from app.providers.errors import ProviderCancelledError, ProviderUnavailableError, VisionUnavailableError
from app.providers.llm import LocalLlamaProvider, OpenAICompatibleLLMProvider, has_think_leak
from app.providers.vision import GeminiFreeVisionProvider, LocalLlamaVisionProvider, OpenAICompatibleVisionProvider


async def test_local_llama_sends_top_level_enable_thinking_false_and_streams():
    seen = {}
    sse = (
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"world."}}],"usage":{"completion_tokens":2}}\n\n'
        'data: [DONE]\n\n'
    )

    def handler(req: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, text=sse)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        chunks = [ch async for ch in prov.stream(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))]

    assert seen["body"]["chat_template_kwargs"] == {"enable_thinking": False}
    assert "extra_body" not in seen["body"]
    assert "".join(ch.text for ch in chunks) == "Hello world."
    assert chunks[-1].is_final is True
    assert chunks[-1].completion_tokens == 2
    assert all(not ch.had_think_leak for ch in chunks)


async def test_llm_stream_cancellation_and_think_leak_detection():
    # 1. Pre-set or mid-stream cancel_event must abort cleanly with ProviderCancelledError
    class SlowStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"first "}}]}\n\n'
            await asyncio.sleep(5)
            yield b'data: {"choices":[{"delta":{"content":"never"}}]}\n\n'

    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=SlowStream()))) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        cancel = asyncio.Event()
        got = []
        with pytest.raises(ProviderCancelledError):
            async for ch in prov.stream(LLMRequest(messages=[ChatMessage(role="user", content="hi")]), cancel_event=cancel):
                got.append(ch.text)
                cancel.set()
        assert got == ["first "]

    # 2. <think> tag or reasoning_content sets had_think_leak=True
    sse_leak = (
        'data: {"choices":[{"delta":{"reasoning_content":"secret"}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"<think>x</think>Ok."}}]}\n\n'
        'data: [DONE]\n\n'
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=sse_leak))) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        chunks = [ch async for ch in prov.stream(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))]
    assert any(ch.had_think_leak for ch in chunks)
    assert has_think_leak("<think>abc") is True


async def test_openai_compatible_llm_validates_config_and_sends_bearer_token():
    with pytest.raises(ProviderUnavailableError):
        OpenAICompatibleLLMProvider(base_url="", model="gpt-4o-mini")

    seen_headers = {}
    def handler(req: httpx.Request) -> httpx.Response:
        seen_headers.update(req.headers)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": {"completion_tokens": 1}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        prov = OpenAICompatibleLLMProvider("https://api.example.com/v1", model="my-model", api_key="k123", client=c)
        res = await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))
    assert res.text == "ok"
    assert seen_headers["authorization"] == "Bearer k123"


async def test_local_vision_raises_vision_unavailable_when_mmproj_missing_or_rejected():
    req = VisionRequest(image_png=b"\x89PNG\r\n\x1a\nfake", prompt="Describe diagram")

    # Disabled in settings
    prov_off = LocalLlamaVisionProvider("http://127.0.0.1:8081", mmproj_enabled=False)
    with pytest.raises(VisionUnavailableError):
        await prov_off.describe_image(req)

    # Server rejects multimodal because mmproj not loaded
    def reject(r: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"message": "image input is not supported; load mmproj"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(reject)) as c:
        prov = LocalLlamaVisionProvider("http://127.0.0.1:8081", mmproj_enabled=True, client=c)
        with pytest.raises(VisionUnavailableError):
            await prov.describe_image(req)

    # Valid local vision payload sends base64 data URL & top-level enable_thinking=False
    captured = {}
    def accept(r: httpx.Request) -> httpx.Response:
        captured["body"] = json.loads(r.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "Box A -> Box B"}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(accept)) as c:
        prov = LocalLlamaVisionProvider("http://127.0.0.1:8081", mmproj_enabled=True, client=c)
        res = await prov.describe_image(req)
    assert res.text == "Box A -> Box B"
    assert captured["body"]["chat_template_kwargs"] == {"enable_thinking": False}
    img_url = captured["body"]["messages"][0]["content"][1]["image_url"]["url"]
    assert img_url == f"data:image/png;base64,{base64.b64encode(req.image_png).decode('ascii')}"


async def test_gemini_and_openai_vision_providers():
    req = VisionRequest(image_png=b"pngbytes", prompt="Grade sketch")

    with pytest.raises(VisionUnavailableError):
        await GeminiFreeVisionProvider(api_key="").describe_image(req)

    seen_gemini = {}
    def gem_handler(r: httpx.Request) -> httpx.Response:
        seen_gemini["url"] = str(r.url)
        seen_gemini["key"] = r.headers.get("x-goog-api-key")
        seen_gemini["body"] = json.loads(r.content)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Correct AVL rotation"}]}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(gem_handler)) as c:
        g = GeminiFreeVisionProvider(api_key="gem-key", model="gemini-2.5-flash", client=c)
        res = await g.describe_image(req)
    assert res.text == "Correct AVL rotation"
    assert seen_gemini["key"] == "gem-key"
    assert seen_gemini["body"]["contents"][0]["parts"][1]["inline_data"]["mime_type"] == "image/png"

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"choices": [{"message": {"content": "OpenAI vision ok"}}]}))
    ) as c:
        ov = OpenAICompatibleVisionProvider("https://api.example.com/v1", model="vision-1", api_key="k", client=c)
        res2 = await ov.describe_image(req)
    assert res2.text == "OpenAI vision ok"
```

- [ ] **Step 2: Run `pytest` to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_llm_vision_providers.py -q
```
Expected: FAIL (`ModuleNotFoundError: No module named 'app.providers'`).

- [ ] **Step 3: Implement `errors.py`, `base.py`, `llm.py`, `vision.py`, and `__init__.py`**

- Implement `backend/app/providers/errors.py` and `backend/app/providers/base.py` matching exact signatures in **Interfaces**.
- In `backend/app/providers/llm.py`:
  - Share an internal `_BaseOpenAIChatLLM(LLMProvider)` helper to avoid duplicating SSE parsing and cancellation logic between `LocalLlamaProvider` and `OpenAICompatibleLLMProvider` (DRY).
  - For cancellation: before sending, check `cancel_event.is_set()`; during `complete()` race the HTTP POST task against `cancel_event.wait()`; during `stream()` race `anext(line_iter)` against `cancel_event.wait()` using `asyncio.wait(..., return_when=asyncio.FIRST_COMPLETED)` — if `cancel_event` wins, cancel the pending line task, close the stream context cleanly, and raise `ProviderCancelledError`.
  - `LocalLlamaProvider` always sends top-level `"chat_template_kwargs": {"enable_thinking": request.enable_thinking}`; `OpenAICompatibleLLMProvider` omits `chat_template_kwargs` and attaches `Authorization: Bearer <api_key>` when non-empty.
  - Detect think leaks via `_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)` and non-empty `reasoning_content` in both `complete()` and `stream()`.
- In `backend/app/providers/vision.py`:
  - `LocalLlamaVisionProvider`: immediately raises `VisionUnavailableError` if `not self._mmproj_enabled`; builds `data:image/png;base64,...` OpenAI multimodal request with top-level `"chat_template_kwargs": {"enable_thinking": False}`; maps connect errors, HTTP 400/404/422/500/501, and malformed payloads to `VisionUnavailableError` (never exposing raw credentials).
  - `OpenAICompatibleVisionProvider`: validates non-empty `base_url` and `model` (else `VisionUnavailableError`), sends standard `image_url` multimodal message with optional Bearer token.
  - `GeminiFreeVisionProvider`: validates non-empty `api_key` (else `VisionUnavailableError`), posts `contents[].parts` (`text` + `inline_data` with `mime_type="image/png"`) to `{base_url}/models/{model}:generateContent` with `x-goog-api-key` header.

- [ ] **Step 4: Run `pytest` to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_llm_vision_providers.py -q
```
Expected: All 5 tests PASS, exit code `0`.

- [ ] **Step 5: Commit Task 2 (allowlisted files only)**

```powershell
git add backend/app/providers/__init__.py backend/app/providers/errors.py backend/app/providers/base.py backend/app/providers/llm.py backend/app/providers/vision.py backend/tests/test_llm_vision_providers.py
git commit -m "feat(providers): add LLM and Vision swappable provider adapters"
```

---

### Task 3: Swappable STT & TTS Providers, Provider Registry & Live Health/Settings Wiring

**Files:**
- Create: `backend/app/providers/stt.py`
- Create: `backend/app/providers/tts.py`
- Create: `backend/app/providers/registry.py`
- Modify: `backend/app/providers/__init__.py`
- Modify: `backend/app/main.py`
- Modify: `backend/app/api/system.py`
- Test: `backend/tests/test_providers.py`

**Interfaces:**
- Consumes:
  - From Task 1: `AppSettings`, `ProviderSettings`, `ActiveProvidersSummary`, `SettingsStore`, `app`, `system.router`, `get_settings_store`
  - From Task 2: `errors.py`, `base.py` (`STTProvider`, `TTSProvider`, `STTResult`, `TTSResult`, `LLMProvider`, `VisionProvider`), `llm.py`, `vision.py`
- Produces:
  - `app.providers.stt`: `STT_LANGUAGE_MODELS: dict[str, tuple[str, str]]`, `resolve_stt_model_dir(lang: str, cache_root: Path) -> Path`, `decode_wav_to_16k_float32(audio_bytes: bytes, target_sr: int = 16000) -> tuple[np.ndarray, float]`, `FasterWhisperCPUProvider(cache_root: Path, model_factory=None)`, `OpenAICompatibleSTTProvider(base_url: str, model: str, api_key: str = "", client: httpx.AsyncClient | None = None, timeout_s: float = 60.0)`
  - `app.providers.tts`: `PiperLocalTTSProvider(voices_dir: Path, voice_en: str = "en_US-lessac-medium.onnx", voice_ar_eg: str = "ar_JO-kareem-medium.onnx", voice_loader=None)`, `EdgeTTSProvider(voice_en: str = "en-US-AndrewNeural", voice_ar_eg: str = "ar-EG-ShakirNeural", communicate_factory=None)`
  - `app.providers.registry`: `ProviderRegistry(settings: AppSettings)` with `get_llm() -> LLMProvider`, `get_vision() -> VisionProvider`, `get_stt() -> STTProvider`, `get_tts() -> TTSProvider`, `async def reload(self, settings: AppSettings) -> None`, `describe_active(self) -> ActiveProvidersSummary`, `async def aclose(self) -> None`
  - `app.api.system`: `get_provider_registry(request: Request) -> ProviderRegistry`; `PUT /api/settings` calls `await registry.reload(saved)` so provider switches take effect immediately without backend restart; `GET /api/health` reads `registry.describe_active()`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_providers.py`**

Pin WAV→16kHz numpy decoding, CPU-only Whisper + `ar-EG` `ModelNotInstalledError`, Piper WAV synthesis, Edge TTS MP3 streaming + cancellation, `ProviderRegistry` selection + live `PUT /api/settings` hot-swap + zero API key leakage (Review Focus #3, #4, #5), plus `@pytest.mark.live` CPU smoke test:
```python
import asyncio
import io
from pathlib import Path
import wave
import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.system import get_health_http_client, get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings, ProviderSettings
from app.providers.errors import ModelNotInstalledError, ProviderCancelledError
from app.providers.registry import ProviderRegistry
from app.providers.stt import FasterWhisperCPUProvider, OpenAICompatibleSTTProvider, decode_wav_to_16k_float32
from app.providers.tts import EdgeTTSProvider, PiperLocalTTSProvider


def _make_pcm_wav(sample_rate: int = 22050, duration_s: float = 0.25) -> bytes:
    buf = io.BytesIO()
    n = int(sample_rate * duration_s)
    samples = np.zeros(n, dtype=np.int16)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


async def test_whisper_cpu_bypasses_pyav_and_raises_model_not_installed_for_ar_eg(tmp_path: Path):
    (tmp_path / "small.en").mkdir()
    (tmp_path / "small.en" / "model.bin").write_bytes(b"fake")

    loaded_kwargs = []
    transcribed_types = []

    class FakeSeg:
        text = "  Page table lookup. "

    class FakeWhisper:
        def transcribe(self, audio, **kw):
            transcribed_types.append((type(audio), getattr(audio, "dtype", None), kw.get("vad_filter")))
            return [FakeSeg()], object()

    def fake_factory(model_dir, **kw):
        loaded_kwargs.append((model_dir, kw))
        return FakeWhisper()

    prov = FasterWhisperCPUProvider(cache_root=tmp_path, model_factory=fake_factory)
    # Lazy: not loaded on init
    assert loaded_kwargs == []

    wav = _make_pcm_wav(sample_rate=22050, duration_s=0.5)
    audio_16k, dur = decode_wav_to_16k_float32(wav)
    assert audio_16k.dtype == np.float32
    assert len(audio_16k) == 8000
    assert pytest.approx(dur, rel=0.05) == 0.5

    res = await prov.transcribe(wav, language="en")
    assert res.text == "Page table lookup."
    assert loaded_kwargs[0][1]["device"] == "cpu"
    assert loaded_kwargs[0][1]["compute_type"] == "int8"
    assert loaded_kwargs[0][1]["local_files_only"] is True
    assert transcribed_types[0] == (np.ndarray, np.float32, True)

    with pytest.raises(ModelNotInstalledError) as exc:
        await prov.transcribe(wav, language="ar-EG")
    assert "moeshawky/faster-whisper-small-egyptian-arabic" in str(exc.value)


async def test_openai_compatible_stt_posts_multipart():
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"text": "hello cpu"}))
    ) as c:
        prov = OpenAICompatibleSTTProvider("https://api.example.com/v1", model="whisper-1", api_key="k", client=c)
        res = await prov.transcribe(_make_pcm_wav(), language="en")
    assert res.text == "hello cpu"


async def test_piper_and_edge_tts_and_cancellation(tmp_path: Path):
    onnx_en = tmp_path / "en_US-lessac-medium.onnx"
    onnx_en.write_bytes(b"fake")

    loaded = []
    class FakeVoice:
        def synthesize_wav(self, text: str, wf):
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(22050)
            wf.writeframes(b"\x00\x00" * 100)

    def fake_loader(path: str, *, use_cuda: bool):
        assert use_cuda is False
        loaded.append(path)
        return FakeVoice()

    piper = PiperLocalTTSProvider(voices_dir=tmp_path, voice_loader=fake_loader)
    out = await piper.synthesize("Hello", language="en")
    assert out.media_type == "audio/wav"
    assert out.audio_bytes.startswith(b"RIFF")
    assert len(loaded) == 1

    with pytest.raises(ModelNotInstalledError):
        await piper.synthesize("مرحبا", language="ar-EG")

    # Edge TTS MP3 collection + mid-stream cancellation
    class FakeComm:
        def __init__(self, text, voice):
            self.voice = voice
        async def stream(self):
            yield {"type": "audio", "data": b"ID3part1"}
            yield {"type": "WordBoundary", "text": "hi"}
            yield {"type": "audio", "data": b"part2"}

    edge = EdgeTTSProvider(communicate_factory=FakeComm)
    mp3 = await edge.synthesize("Ahlan", language="ar-EG")
    assert mp3.media_type == "audio/mpeg"
    assert mp3.audio_bytes == b"ID3part1part2"
    assert mp3.voice == "ar-EG-ShakirNeural"


async def test_tts_cancellation_aborts_cleanly(tmp_path: Path):
    cancel = asyncio.Event()

    class SlowComm:
        def __init__(self, text, voice):
            pass
        async def stream(self):
            yield {"type": "audio", "data": b"a"}
            cancel.set()
            await asyncio.sleep(5)
            yield {"type": "audio", "data": b"b"}

    edge = EdgeTTSProvider(communicate_factory=SlowComm)
    with pytest.raises(ProviderCancelledError):
        await asyncio.wait_for(edge.synthesize("stop me", language="en", cancel_event=cancel), timeout=1.0)

    onnx_en = tmp_path / "en_US-lessac-medium.onnx"
    onnx_en.write_bytes(b"fake")
    piper = PiperLocalTTSProvider(voices_dir=tmp_path)
    with pytest.raises(ProviderCancelledError):
        await piper.synthesize("stop me", language="en", cancel_event=cancel)


async def test_settings_put_hot_swaps_provider_registry_and_health_masks_keys(tmp_path: Path):
    store = SettingsStore(tmp_path / "config.local.json")
    initial = AppSettings(
        stt_cache_root=str(tmp_path),
        piper_voices_dir=str(tmp_path),
        providers=ProviderSettings(tts_provider="piper_local", llm_api_key="sk-top-secret"),
    )
    store.save(initial)
    registry = ProviderRegistry(initial)
    mock_http = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"data": [{"id": "qwen"}]})))

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: registry
    app.dependency_overrides[get_health_http_client] = lambda: mock_http
    try:
        assert registry.get_tts().provider_id == "piper_local"
        with TestClient(app) as client:
            updated = initial.model_copy(
                update={"providers": initial.providers.model_copy(update={"tts_provider": "edge_tts"})}
            )
            r_put = client.put("/api/settings", json=updated.model_dump())
            assert r_put.status_code == 200
            assert registry.get_tts().provider_id == "edge_tts"

            r_health = client.get("/api/health")
            assert r_health.status_code == 200
            assert r_health.json()["active_providers"]["tts"] == "edge_tts"
            assert "sk-top-secret" not in r_health.text
    finally:
        app.dependency_overrides.clear()
        await registry.aclose()
        await mock_http.aclose()


@pytest.mark.live
async def test_live_local_piper_and_whisper_roundtrip():
    piper_dir = Path(r"D:\ai-cache\piper-voices")
    stt_root = Path(r"D:\ai-cache")
    if not (piper_dir / "en_US-lessac-medium.onnx").is_file() or not (stt_root / "small.en" / "model.bin").is_file():
        pytest.skip("Local Piper or Whisper small.en assets not present")
    tts = PiperLocalTTSProvider(voices_dir=piper_dir)
    stt = FasterWhisperCPUProvider(cache_root=stt_root)
    audio = await tts.synthesize("Virtual memory uses a page table.", language="en")
    assert audio.audio_bytes.startswith(b"RIFF")
    result = await stt.transcribe(audio.audio_bytes, language="en")
    assert "page" in result.text.lower()
```

- [ ] **Step 2: Run `pytest` to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_providers.py -m "not live" -q
```
Expected: FAIL (`ModuleNotFoundError: No module named 'app.providers.stt'`).

- [ ] **Step 3: Implement `stt.py`, `tts.py`, `registry.py` and wire into `main.py` & `api/system.py`**

- In `backend/app/providers/stt.py`:
  - `STT_LANGUAGE_MODELS = {"en": ("small.en", "Systran/faster-whisper-small.en"), "ar-EG": ("ar-eg", "moeshawky/faster-whisper-small-egyptian-arabic")}`.
  - `resolve_stt_model_dir(lang, cache_root)`: validates language, checks `(cache_root / folder / "model.bin").is_file()`, else raises `ModelNotInstalledError` with `hf download <repo> --local-dir <dir>` (zero network calls).
  - `decode_wav_to_16k_float32(audio_bytes, target_sr=16000)`: reads 16-bit PCM WAV from `io.BytesIO` via stdlib `wave`, downmixes multi-channel to mono, linear-interpolates with `numpy` to 16 kHz contiguous `float32` `np.ndarray`, returns `(audio_16k, duration_s)` — bypassing PyAV 19.x!
  - `FasterWhisperCPUProvider`: lazy-loads per-language model inside a `threading.Lock` via `WhisperModel(str(model_dir), device="cpu", compute_type="int8", local_files_only=True)` (or injected `model_factory`); runs `model.transcribe(audio_16k, vad_filter=True, beam_size=1)` via `asyncio.to_thread(...)`.
  - `OpenAICompatibleSTTProvider`: posts multipart `files={"file": (filename, audio_bytes, "audio/wav")}`, `data={"model": model, "language": ...}` to `{base_url}/v1/audio/transcriptions`.
- In `backend/app/providers/tts.py`:
  - `PiperLocalTTSProvider`: lazy-loads `from piper_tts.voice import PiperVoice; PiperVoice.load(str(onnx_path), use_cuda=False)` per voice file; raises `ModelNotInstalledError` if missing; checks `cancel_event` before and after `asyncio.to_thread` synthesis; returns `TTSResult(..., media_type="audio/wav", voice=onnx_path.stem)`.
  - `EdgeTTSProvider`: uses `edge_tts.Communicate(text, voice=voice)` (or injected `communicate_factory`); iterates `comm.stream()` by racing `anext(stream_iter)` against `cancel_event.wait()` (raising `ProviderCancelledError` immediately without waiting for slow network chunks); joins `chunk["data"]` where `chunk["type"] == "audio"`; returns `TTSResult(..., media_type="audio/mpeg", voice=voice)`.
- In `backend/app/providers/registry.py`:
  - `ProviderRegistry(settings: AppSettings)`: instantiates/caches the 4 active providers based on `settings.providers` (passing `mmproj_enabled=settings.enable_local_vision` to `LocalLlamaVisionProvider`), supports `async def reload(new_settings: AppSettings)` (closes old providers cleanly via `aclose()` and rebuilds from `new_settings`), `describe_active() -> ActiveProvidersSummary`, and `async def aclose()`.
- Update `backend/app/main.py` (`lifespan` constructs `app.state.provider_registry = ProviderRegistry(settings_store.load())` and awaits `provider_registry.aclose()` on shutdown) and `backend/app/api/system.py` (adds `get_provider_registry`, awaits `registry.reload(saved)` inside `PUT /api/settings`, and uses `registry.describe_active()` in `GET /api/health`). Update `backend/app/providers/__init__.py` exports.

- [ ] **Step 4: Run offline & live CPU `pytest` suites to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: All backend tests across `test_system.py`, `test_llm_vision_providers.py`, and `test_providers.py` PASS, exit code `0`.

Then run local CPU live smoke test:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_providers.py -m live -v
```
Expected: `test_live_local_piper_and_whisper_roundtrip` PASSES on CPU (`torch.cuda.is_available() == False`), exit code `0`.

- [ ] **Step 5: Commit Task 3 (allowlisted files only)**

```powershell
git add backend/app/providers/__init__.py backend/app/providers/stt.py backend/app/providers/tts.py backend/app/providers/registry.py backend/app/main.py backend/app/api/system.py backend/tests/test_providers.py
git commit -m "feat(providers): add STT/TTS providers, live-reloadable registry, and health wiring"
```

---

### Task 4: Frontend Scaffold (Vite + React + TS + Excalidraw + Dark Tokens + Health Pill)

**Files:**
- Create: `frontend/package.json`
- Create: `frontend/tsconfig.json`, `frontend/tsconfig.app.json`, `frontend/tsconfig.node.json`
- Create: `frontend/vite.config.ts`
- Create: `frontend/index.html`
- Create: `frontend/src/main.tsx`
- Create: `frontend/src/styles/tokens.css`
- Create: `frontend/src/types/system.ts`
- Create: `frontend/src/api/system.ts`
- Create: `frontend/src/state/systemStore.ts`
- Create: `frontend/src/whiteboard/ExcalidrawBoard.tsx`
- Create: `frontend/src/App.tsx`
- Create: `frontend/src/test/setup.ts`
- Test: `frontend/src/api/system.test.ts`, `frontend/src/whiteboard/ExcalidrawBoard.test.tsx`

**Interfaces:**
- Consumes:
  - From Task 1/3 backend: `GET /api/health` (`HealthResponse` JSON via Vite dev proxy `/api` -> `http://127.0.0.1:8000` and `/ws` -> `ws://127.0.0.1:8000`).
  - Design tokens & shell layout from **Reference A** (`DESIGN.md`).
- Produces (consumed by Phases 2–7):
  - `frontend/src/styles/tokens.css` (all `DESIGN.md` CSS variables)
  - `frontend/src/types/system.ts`: `AssetStatus`, `LlamaHealthStatus`, `VaultHealthStatus`, `ActiveProvidersSummary`, `HealthResponse`
  - `frontend/src/api/system.ts`: `fetchHealth(signal?: AbortSignal): Promise<HealthResponse>`
  - `frontend/src/state/systemStore.ts`: `useSystemStore` Zustand store (`health: HealthResponse | null`, `loading: boolean`, `error: string | null`, `refreshHealth: () => Promise<void>`)
  - `frontend/src/whiteboard/ExcalidrawBoard.tsx`:
    - `SemanticCustomData = { semanticId: string; label: string; kind: string }`
    - `SemanticElementSkeleton` (Excalidraw skeleton with required `id: string` and `customData: SemanticCustomData`)
    - `applySemanticElements(api: Pick<ExcalidrawImperativeAPI, "getSceneElements" | "updateScene">, skeletons: SemanticElementSkeleton[], opts?: { replace?: boolean }): readonly ExcalidrawElement[]`
    - `ExcalidrawBoard` component mounting full-height dark `<Excalidraw />` with `@excalidraw/excalidraw/index.css` and `onApiReady?: (api: ExcalidrawImperativeAPI) => void`

- [ ] **Step 1: Scaffold `frontend/` config & install exact dependencies**

Create `frontend/package.json` with scripts (`dev`, `build` running `tsc -b && vite build`, `test` running `vitest run`) and install dependencies (bounded output):
```powershell
Set-Location frontend; npm install --no-audit --no-fund react react-dom @excalidraw/excalidraw lucide-react zustand @ricky0123/vad-web; if ($LASTEXITCODE -eq 0) { npm install --no-audit --no-fund -D vite @vitejs/plugin-react typescript @types/react @types/react-dom vitest @testing-library/react @testing-library/jest-dom jsdom }
```
Create `frontend/tsconfig.json`, `frontend/tsconfig.app.json`, `frontend/tsconfig.node.json`, `frontend/index.html`, and `frontend/vite.config.ts` (using `defineConfig` from `vitest/config`, `@vitejs/plugin-react`, `define: { "process.env.IS_PREACT": JSON.stringify("false") }`, `server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:8000", changeOrigin: true }, "/ws": { target: "ws://127.0.0.1:8000", ws: true } } }`, and `test: { environment: "jsdom", setupFiles: "./src/test/setup.ts", globals: true }`).

- [ ] **Step 2: Write failing Vitest tests (`system.test.ts` and `ExcalidrawBoard.test.tsx`)**

Create `frontend/src/test/setup.ts` (`import "@testing-library/jest-dom/vitest";`), `frontend/src/api/system.test.ts`, and `frontend/src/whiteboard/ExcalidrawBoard.test.tsx` pinning Review Focus #5:
- `system.test.ts`:
  - `test("fetchHealth parses /api/health and useSystemStore reflects online status")`: mocks `globalThis.fetch` returning HTTP `200` `HealthResponse` (`backend_status: "ok"`, `stt.en.status: "ready"`, `stt["ar-EG"].status: "not_downloaded"`), asserts `useSystemStore.getState().health?.backend_status === "ok"` and `error === null`.
  - `test("useSystemStore degrades cleanly to offline state when /api/health fails")`: mocks `fetch` rejecting with `TypeError("Failed to fetch")`, asserts `health === null` and `error` is a non-empty string.
- `ExcalidrawBoard.test.tsx`:
  - Mocks `@excalidraw/excalidraw` (`Excalidraw` renders `<div data-testid="excalidraw-mock" />` and invokes `excalidrawAPI` with a mock API; `convertToExcalidrawElements` spies on the `{ regenerateIds: false }` option and preserves `id` + `customData`).
  - `test("applySemanticElements enforces regenerateIds: false and preserves customData")`: calls `applySemanticElements(mockApi, [{ type: "rectangle", id: "node_va", x: 40, y: 40, width: 200, height: 80, label: { text: "VA: 0x14" }, customData: { semanticId: "node_va", label: "VA: 0x14", kind: "box" } }])`, asserts `convertToExcalidrawElements` received `{ regenerateIds: false }`, `mockApi.updateScene` was called once, and the committed element preserves `id === "node_va"` and `customData.semanticId === "node_va"`.
  - `test("App renders green Backend Online pill when healthy and red Backend Offline pill when unreachable, and Test Draw calls updateScene")`: renders `<App />` under mocked healthy vs failing `/api/health`, asserts `data-testid="health-pill"` text & `data-status="online"` / `"offline"`, clicks `"Test Draw"`, and verifies `updateScene` was called with a semantic element.

- [ ] **Step 3: Run `vitest` to verify RED**

Run:
```powershell
Set-Location frontend; npx vitest run --reporter=dot
```
Expected: FAIL (missing source modules).

- [ ] **Step 4: Implement `tokens.css`, `types/system.ts`, `api/system.ts`, `state/systemStore.ts`, `ExcalidrawBoard.tsx`, `App.tsx`, and `main.tsx`**

- `frontend/src/styles/tokens.css`: exact tokens and base styles from **Reference A**.
- `frontend/src/types/system.ts` & `frontend/src/api/system.ts`: `fetchHealth(signal?: AbortSignal)` calls `fetch("/api/health", { signal })`, throws on `!res.ok`, and returns typed `HealthResponse`.
- `frontend/src/state/systemStore.ts`: Zustand store calling `fetchHealth()`, updating `{ health, loading, error }`.
- `frontend/src/whiteboard/ExcalidrawBoard.tsx`:
  - Imports `@excalidraw/excalidraw/index.css` at top of file.
  - Implements `applySemanticElements(api, skeletons, { replace = false })`: converts skeletons via `convertToExcalidrawElements(skeletons as ExcalidrawElementSkeleton[], { regenerateIds: false })`, merges `customData` onto each converted element matched by `id` (ensuring `customData: { semanticId, label, kind }` is guaranteed present even on bound text/containers), appends to `api.getSceneElements()` unless `replace` is `true`, and calls `api.updateScene({ elements: nextElements })`.
  - Renders `<Excalidraw theme="dark" excalidrawAPI={(api) => { apiRef.current = api; onApiReady?.(api); }} initialData={{ appState: { viewBackgroundColor: "#12151C" } }} />` inside a `100%` width/height container.
- `frontend/src/App.tsx`: implements the exact 48px Top Bar + full-height `<ExcalidrawBoard />` from **Reference A**, polling `/api/health` on mount and via the Refresh button, wiring `Test Draw` to `applySemanticElements(api, [sampleSemanticBox])`, and setting `data-testid="health-pill"` and `data-status={isOnline ? "online" : "offline"}`.

- [ ] **Step 5: Run `vitest` and production TypeScript/Vite build to verify GREEN**

Run:
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: All Vitest tests PASS and `tsc -b && vite build` exits `0`.

- [ ] **Step 6: Commit Task 4 (allowlisted files only — NEVER commit `node_modules/` or `dist/`)**

```powershell
git add frontend/package.json frontend/package-lock.json frontend/tsconfig.json frontend/tsconfig.app.json frontend/tsconfig.node.json frontend/vite.config.ts frontend/index.html frontend/src/main.tsx frontend/src/styles/tokens.css frontend/src/types/system.ts frontend/src/api/system.ts frontend/src/api/system.test.ts frontend/src/state/systemStore.ts frontend/src/whiteboard/ExcalidrawBoard.tsx frontend/src/whiteboard/ExcalidrawBoard.test.tsx frontend/src/App.tsx frontend/src/test/setup.ts
git commit -m "feat(frontend): scaffold Vite React TS Excalidraw shell with dark tokens and health pill"
```
(Coordinator reminder: when generating Task 4's and final whole-branch review packages, ALWAYS pass `-Exclude 'frontend/package-lock.json'` to `review-package.ps1`.)
