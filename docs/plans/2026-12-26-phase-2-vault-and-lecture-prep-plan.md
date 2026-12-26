# Phase 2 — Obsidian Vault Contract & Upfront PDF Lecture Prep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended & chosen below; do NOT load `executing-plans`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the isolated `<Vault>/AI-Tutor/` Obsidian Vault contract (`VaultManager`), the CPU-only isolated Docling 2.159.2 extraction subprocess (caching models under `D:\ai-cache\docling` and freeing RAM on exit), the Vision diagram grounder + context-budgeted LLM objective builder (`≤ 1,200` tokens/objective) + Prep REST API, and the `PrepView` / `ObjectiveEditor` frontend UI with Top Bar view switching into the Phase 1 Whiteboard shell.

**Architecture:** Four layered, independently testable slices building directly on Phase 1's FastAPI `lifespan`, `SettingsStore`, `ProviderRegistry`, and Vite/React/Zustand shell: (1) atomic `VaultManager` with path-traversal and `AI-Tutor` double-nesting guards; (2) subprocess-isolated Docling 2.159.2 worker (`CUDA_VISIBLE_DEVICES=""`, `AcceleratorDevice.CPU`, `DOCLING_CACHE_DIR=D:\ai-cache\docling`) with zero-RAM `.md` fast path; (3) async `PrepJobManager` orchestrating `extracting → describing_diagrams → building_objectives → ready` with graceful Vision skip and chunked `-c 6144`-safe LLM synthesis; and (4) dark-mode `PrepView` + `ObjectiveEditor` wired to `/api/prep/*`, `/api/lectures/*`, and an inline Vault setup bar before Phase 7's `SettingsDrawer`.

**Tech Stack:**
- **Backend:** Python 3.12.16 (`D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`, `uv`), `fastapi==0.168.5`, `pydantic==2.14.4`, `docling==2.159.2`, `docling-core==2.110.0`, `rapidocr==3.10.1`, `onnxruntime==1.32.0`, `pillow==13.0.0`, `PyYAML==6.0.5`, `psutil==7.2.2`, `python-docx==1.2.0`, `python-pptx==1.0.2`, `pytest==9.2.0`, `pytest-asyncio`, plus pure-Python `python-multipart` (installed via `uv` in Bootstrap).
- **Frontend:** Vite 8 + React 18.3 + TypeScript + Zustand 5 + Lucide React + Vitest 5 + Testing Library (already installed in `frontend/`; zero new npm dependencies required).

**Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md` (Master Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`; UI Spec: `DESIGN.md`; Guardrails: `AGENTS.md`)

---

## Execution Mode & Executor Skills

### Chosen Execution Method: **`subagent-driven-development`**
- **Why SDD over Native (`executing-plans`) for Phase 2:**
  1. **Four substantial cross-stack tasks** (Obsidian Vault filesystem contract, isolated Docling 2.159.2 subprocess worker, async Vision/LLM prep pipeline + FastAPI multipart API, and React/TS `PrepView` + `ObjectiveEditor`) benefit from fresh per-task contexts.
  2. **Permanent downstream interfaces:** `VaultManager` and `ObjectiveChunk` are consumed directly by Phases 3, 4, 6, and 7; per-task spec+quality review gates catch path-traversal, `AI-Tutor/AI-Tutor` double-nesting, RAM/VRAM leaks, or token-cap bugs before downstream tasks depend on them.
  3. **Native Windows PowerShell 5.1 tooling:** `subagent-driven-development/scripts/` provides native `.ps1` helpers (`sdd-workspace.ps1`, `task-brief.ps1`, `review-package.ps1`), whereas `executing-plans/scripts/` only ships POSIX bash scripts.

### Coordinator vs. Per-Task Subagent Skills (Strict Scoping — Never Preload Subagent-Only Skills in Coordinator)

| Role | Timing | Skills (Exact Paths) | Cap / Rationale |
|---|---|---|---|
| **Coordinator** (Main Executor Session) | **Preload (2)** | `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | Governs SDD loop, ledger, brief/review packaging, and context hygiene (`plugin:rtk` rule is already active). |
| **Coordinator** | **On-Demand (3)** | `C:\Users\Ahmed\.gemini\config\skills\using-git-worktrees\SKILL.md` (Bootstrap)<br>`C:\Users\Ahmed\.gemini\config\skills\verification-before-completion\SKILL.md` (Final gate)<br>`C:\Users\Ahmed\.gemini\config\skills\finishing-a-development-branch\SKILL.md` (Finish) | Load only at each exact lifecycle phase. NEVER preload `fastapi`, `test-driven-development`, `ponytail`, `executing-plans`, `brainstorming`, `writing-plans`, or `prompt-master` in coordinator context. |
| **Task 1 Implementer** (Obsidian Vault Manager) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure Python filesystem/YAML/Pydantic contract; no FastAPI routes. |
| **Task 2 Implementer** (Isolated Docling Subprocess) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure Python subprocess + Docling 2.159.2 worker; no FastAPI routes. |
| **Task 3 Implementer** (Diagram Grounder, Lesson Builder & Prep API) | **Brief (4)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`D:\projects\local-ai-tutor\.agents\skills\fastapi\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Adds FastAPI `UploadFile`/multipart/background-job routes and `main.py` lifespan wiring. |
| **Task 4 Implementer** (`PrepView`, `ObjectiveEditor` & Top Bar Toggle) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | `DESIGN.md` §4.2 tokens and component anatomy are baked into `Reference A`; do NOT load `interface-design`, `ui-ux-pro-max`, or `design-system`. |
| **All Subagents** | **On-Demand Only** | `C:\Users\Ahmed\.gemini\config\skills\systematic-debugging\SKILL.md` | Load ONLY after 2 unexpected test/build failures. |
| **Per-Task & Final Reviewers** | **Brief (1)** | `C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | SDD review prompt templates already carry the spec/quality rubric. |

### Recommended Antigravity Model & Effort Tiering (Coordinator MUST Specify `Model` Explicitly)

| Seat | Antigravity Model & Effort | Rationale |
|---|---|---|
| **Coordinator (Outer SDD Session)** | **`Gemini Neon (Medium)`** *(budget alt: `Gemini Helium (High)`)* | Plan locks all interfaces/tests; coordinator manages briefs, ledger, reviews, and rulings. Do NOT use `Orchestrator (Neon)` as the outer SDD session (redundant nesting). |
| **Task 1 Implementer** (Vault Manager) | `Gemini Helium (High)` | Focused Python module with exact signatures and security tests. |
| **Task 2 Implementer** (Docling Subprocess) | `Gemini Neon (Medium)` | Docling 2.159.2 options, PIL crop extraction, and Windows subprocess/env isolation. |
| **Task 3 Implementer** (Grounder + Builder + Prep API) | `Gemini Neon (High)` | Highest integration density: chunking inside `-c 6144`, `<think>` stripping, async job lifecycle, Vault + Registry + FastAPI wiring. |
| **Task 4 Implementer** (Frontend PrepView + Editor) | `Gemini Neon (Medium)` | Multi-component React/TS UI, job polling cleanup, and Phase 1 `ExcalidrawBoard.test.tsx` regression safety. |
| **Per-Task Reviewers (Tasks 1–4)** | `Gemini Helium (High)` *(use `Gemini Neon (Medium)` for Task 3)* | Fast, thorough single-task spec + quality gate. |
| **Fix-Loop Escalation (Rounds 4–5 only)** | `Gemini Neon (High)` | Only if an implementer stalls past round 3. |
| **Final Whole-Branch Reviewer** | **`Gemini Neon (High)`** *(or `Gemini Neon (XHigh)`)* | One fresh flagship review checking all 5 `Review Focus` invariants and cross-task contracts. |
| **Live Browser Verification** | `browser` subagent on **`flash`** | Verifies `http://localhost:5173` PrepView upload, objective edit, and Whiteboard transition. |

---

## Global Constraints

- **Python interpreter & CPU-only PyTorch:** Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` (Python 3.12.16, `uv`-managed, `torch==2.16.0+cpu`). NEVER use system Python 3.14, NEVER run `pip`, and NEVER install CUDA PyTorch. Bootstrap installs ONLY pure-Python `python-multipart` (`uv pip install --python D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe python-multipart`).
- **4 GB VRAM & 16 GB RAM ceilings:** Only `llama-server` (`http://127.0.0.1:8081`, `-ngl 99 -c 6144`) uses CUDA. Docling MUST run strictly in an isolated CPU subprocess (`CUDA_VISIBLE_DEVICES=""`, `AcceleratorOptions(device=AcceleratorDevice.CPU, num_threads=4)`) so all ~4–6 GB RAM is freed to Windows immediately upon subprocess exit.
- **Docling cache containment (`D:\ai-cache\docling`):** Every Docling subprocess MUST set `DOCLING_CACHE_DIR`, `HF_HOME`, `HF_HUB_CACHE`, and `TORCH_HOME` inside `settings.docling_cache_dir` (default `D:\ai-cache\docling`) so zero model weights leak onto `C:\Users\Ahmed\.cache\`.
- **Obsidian Vault strict isolation:** Write ONLY inside `<Vault>/AI-Tutor/{profile,lectures,sessions,boards,telemetry}`. NEVER read, modify, or delete `.obsidian/`, `_agent/`, or any other folder in `C:\local-ai\Memory\Memory`.
- **Objective token cap:** Every saved `obj-XX-*.md` objective chunk MUST have `token_count <= 1200`. Offline prep LLM calls MAY set `enable_thinking=True` (per Design Spec §3), MUST stay safely inside `llama-server`'s `-c 6144` window via heading/page chunking when grounded Markdown exceeds `2,600` tokens, and MUST strip `<think>...</think>` wrappers before JSON parsing.
- **Zero regressions & secret safety:** All 20 Phase 1 backend tests and 4 Phase 1 frontend tests MUST stay green. NEVER commit `backend/config.local.json`, `backend/.venv/`, `frontend/node_modules/`, `docs/lecs-test/`, `.agents/`, or `.serena/`. Always use explicit allowlisted `git add <files>`.

---

## Host & Runtime Gotchas

- **Windows PowerShell 5.1:** Use `;` (NOT `&&` or `||`) and check `$LASTEXITCODE`. Use native SDD scripts at `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\{sdd-workspace,task-brief,review-package}.ps1`.
- **Worktree + gitignored `.venv`:** `backend\.venv` will NOT exist inside `.worktrees\phase-2-prep`; always run `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`.
- **`docling==2.159.2` API drift (verified on this host):**
  - `picture_area_threshold` and `bitmap_area_threshold` are NOT valid fields on `PdfPipelineOptions` (passing them raises `ValidationError`). Use `PdfPipelineOptions(accelerator_options=AcceleratorOptions(device=AcceleratorDevice.CPU, num_threads=4), do_table_structure=True, generate_picture_images=True, images_scale=2.0, do_ocr=True, ocr_options=...)`.
  - `docling.datamodel.settings.settings` uses `env_prefix="DOCLING_"` (`DOCLING_CACHE_DIR`), `cache_dir: Path`, and `perf.page_batch_size` (set to `2` inside worker to keep RAM modest).
  - `DocumentConverter`, `PdfFormatOption`, and `ImageFormatOption` import from `docling.document_converter`; `InputFormat` from `docling.datamodel.base_models`; `PictureItem` and `ImageRefMode` from `docling_core.types.doc`.
  - `tesseract.exe` is NOT installed on this laptop. `RapidOcrOptions(backend="onnxruntime", lang=["iso:en"], mode=OcrMode.DEFAULT)` works for `standard`, and `RapidOcrOptions(backend="onnxruntime", lang=["iso:ar"], mode=OcrMode.FULL_PAGE)` works natively on CPU for `scanned_arabic` when `shutil.which("tesseract")` is `None` (upgrading to `TesseractCliOcrOptions(lang=["eng", "ara"], mode=OcrMode.FULL_PAGE)` only if `tesseract` is present on `PATH`).
- **Verified host paths for Phase 2 live verification:**
  - Obsidian Vault root: `C:\local-ai\Memory\Memory` (contains `.obsidian/`, `_agent/`, and `AI-Tutor/`). `VaultManager` MUST normalize both `C:\local-ai\Memory\Memory` and `C:\local-ai\Memory\Memory\AI-Tutor` to `C:\local-ai\Memory\Memory\AI-Tutor` (never `AI-Tutor/AI-Tutor`).
  - Sample CS lecture PDFs (UNTRACKED — NEVER commit): `D:\projects\local-ai-tutor\docs\lecs-test\Lab 9 - Greedy Algorithms.pdf` (327 KB), `lec3.pdf` (781 KB), and `OS-09.pdf` (3.06 MB).
  - Docling model cache: `D:\ai-cache\docling` (first live Docling run downloads layout/TableFormer/RapidOCR weights here once; offline tests mock the extractor so `pytest -m "not live"` stays instant and offline).
- **Phase 1 frontend test contract (`frontend/src/whiteboard/ExcalidrawBoard.test.tsx`):** Expects `<App />` to mount `"whiteboard"` by default with a `Test Draw` button and issue **only 1** `fetch` call (`/api/health`) on initial mount. Therefore `activeView` MUST default to `"whiteboard"` and `/api/lectures` MUST ONLY be fetched when `PrepView` mounts (`activeView === "prep"`).
- **Windows subprocess pipe safety:** When spawning `app.prep.docling_worker`, write worker logs to a temp log file or communicate via `--output-json <path>` and bounded `communicate()` with timeout; pass `creationflags=subprocess.CREATE_NO_WINDOW` on Windows (`sys.platform == "win32"`).

---

## Review Focus

1. **Obsidian Vault strict isolation, double-nesting guard & path traversal rejection:** Passing either `C:\local-ai\Memory\Memory` or `C:\local-ai\Memory\Memory\AI-Tutor` MUST resolve to the same `AI-Tutor` root (never `AI-Tutor/AI-Tutor`), NEVER touch sibling directories (`.obsidian/`, `_agent/`), and MUST reject `..`, drive-letter/absolute segments, or symlink escapes with `VaultPathEscapeError` (and HTTP `400`/`404` on `/api/lectures/{slug}/assets/{filename}`) → pinned in **Task 1** (`test_vault_isolation_prevents_double_nesting_and_path_traversal`) and **Task 3** (`test_asset_route_rejects_path_traversal`).
2. **Docling RAM & VRAM isolation + `D:\ai-cache\docling` containment:** Docling MUST execute in a separate CPU subprocess with `CUDA_VISIBLE_DEVICES=""`, `AcceleratorDevice.CPU`, `DOCLING_CACHE_DIR` / `HF_HOME` / `HF_HUB_CACHE` / `TORCH_HOME` rooted under `docling_cache_dir`, valid `docling==2.159.2` `PdfPipelineOptions` (no removed threshold kwargs), and `.md` uploads MUST bypass the subprocess entirely → pinned in **Task 2** (`test_docling_worker_options_and_subprocess_env_isolation`, `test_markdown_upload_bypasses_docling_subprocess`).
3. **Graceful Vision skip, `-c 6144` long-lecture chunking & strict `≤ 1,200`-token cap:** When `VisionProvider` raises `VisionUnavailableError` (or `vision_mode="skip"`), diagram grounding MUST keep cropped PNGs + captions as `status="vision_skipped"` with a non-fatal warning; long grounded Markdown (`> 2,600` tokens) MUST chunk before calling `LLMProvider`, strip `<think>...</think>` wrappers, and cap every generated objective at `<= 1200` tokens (while manual `PUT` edits exceeding `1200` tokens return HTTP `422`) → pinned in **Task 3** (`test_prep_pipeline_graceful_vision_skip_long_doc_chunking_and_token_cap`, `test_objective_put_persists_to_vault_and_rejects_over_budget_edit`).
4. **Upload input validation, temp-file cleanup & unconfigured vault gating:** `POST /api/prep/upload` MUST return `400` when the vault is unconfigured/invalid, the extension is unsupported, or the upload is empty, `413` when >25 MB, and MUST delete temporary spool files in a `finally` block even on extraction failure → pinned in **Task 3** (`test_upload_validation_and_temp_file_cleanup_on_failure`).
5. **Frontend job polling cleanup, inline Vault setup & zero Phase 1 regression:** Unmounting `PrepView` during an active job MUST stop polling cleanly; `PrepView` MUST render an inline Vault setup bar when `obsidian_vault.status !== "valid"`; and `App.tsx` MUST default to `"whiteboard"` without extra mount fetches so Phase 1's `ExcalidrawBoard.test.tsx` stays 100% green → pinned in **Task 4** (`PrepView.test.tsx` + `ExcalidrawBoard.test.tsx`).

---

## File Structure

| File | Task | Responsibility |
|---|---|---|
| `backend/app/models/settings.py` | 1 | Add `docling_cache_dir: str = r"D:\ai-cache\docling"` to `AppSettings` (backward-compatible default). |
| `backend/app/vault/__init__.py` | 1 | Public exports for Vault errors, models, and `VaultManager`. |
| `backend/app/vault/models.py` | 1 | Pydantic v2 schemas: `DiagramDescription`, `ObjectiveChunk`, `ObjectiveSummary`, `LectureIndex`, `LectureSummary`, `LectureDetail`. |
| `backend/app/vault/manager.py` | 1 | `VaultManager` managing `<Vault>/AI-Tutor/{profile,lectures,sessions,boards,telemetry}` with double-nesting guard, path-escape guard, unique slugs, atomic YAML-frontmatter Markdown & JSON/JSONL read/write. |
| `backend/tests/test_vault.py` | 1 | Offline unit tests covering structure init, double-nesting, path traversal, slug uniqueness, and full round-trip read/write. |
| `backend/app/prep/__init__.py` | 2, 3 | Public exports for prep models, runner, and `PrepJobManager`. |
| `backend/app/prep/models.py` | 2 | Pydantic v2 schemas: `OcrModeChoice`, `VisionModeChoice`, `PrepStage`, `ExtractedDiagram`, `ExtractionResult`, `PrepJobStatus`, `ObjectiveUpdateRequest`. |
| `backend/app/prep/docling_worker.py` | 2 | Isolated CLI subprocess (`python -m app.prep.docling_worker`) configuring `docling==2.159.2` CPU pipeline, OCR mode, `NFKC` normalization, `PictureItem` PNG crops, indexed `<!-- DIAGRAM:fig-XXX -->` anchors, and `peak_rss_mb` reporting. |
| `backend/app/prep/runner.py` | 2 | `extract_document(...)` with `.md` zero-RAM fast path, extension validation, `build_docling_env()` (`CUDA_VISIBLE_DEVICES=""`, `D:\ai-cache\docling`), Windows `CREATE_NO_WINDOW` subprocess execution, and timeout/error handling. |
| `backend/tests/test_docling_prep.py` | 2 | Offline unit tests (mocked subprocess + real `.md` fast path + `PdfPipelineOptions` validation) + `@pytest.mark.live` real PDF smoke test against `docs/lecs-test/Lab 9 - Greedy Algorithms.pdf` & `OS-09.pdf`. |
| `backend/app/prep/token_budget.py` | 3 | Deterministic offline `estimate_tokens()`, `render_objective_text_for_budget()`, and `enforce_objective_token_cap(..., max_tokens=1200)`. |
| `backend/app/prep/lesson_builder.py` | 3 | `ground_diagrams()` (with graceful `VisionUnavailableError` skip), `inject_diagram_descriptions()`, chunked `-c 6144`-safe `build_objectives()` (with `<think>` stripping + JSON repair), and `PrepJobManager`. |
| `backend/app/api/prep.py` | 3 | FastAPI routes: `POST /api/prep/upload`, `GET /api/prep/jobs/{job_id}`, `GET /api/lectures`, `GET /api/lectures/{slug}`, `GET /api/lectures/{slug}/assets/{filename}`, `GET/PUT /api/lectures/{slug}/objectives/{objective_number}`. |
| `backend/app/main.py` | 3 | Wire `app.state.prep_job_manager`, register `prep_router`, cancel background prep tasks cleanly on lifespan shutdown. |
| `backend/tests/test_prep_pipeline.py` | 3 | Offline end-to-end API + pipeline tests (mocked extractor/Vision/LLM) + `@pytest.mark.live` E2E test against `C:\local-ai\Memory\Memory` and a real PDF in `docs/lecs-test/`. |
| `frontend/src/types/system.ts`, `frontend/src/api/system.ts` | 4 | Add `AppSettings` / `ProviderSettings` types and `fetchSettings` / `saveSettings` helpers for the inline Vault setup bar. |
| `frontend/src/types/prep.ts`, `frontend/src/api/prep.ts` | 4 | Typed contracts and fetch clients for `/api/prep/*` and `/api/lectures/*`. |
| `frontend/src/state/prepStore.ts` | 4 | Zustand store for `activeView`, lecture list, selected lecture, active job, polling controller, and `activeLesson` (`{ slug, title, language }`). |
| `frontend/src/components/ObjectiveEditor.tsx` | 4 | Expandable objective sanity-preview card with token badge, diagram thumbnails/descriptions, code/equation blocks, quiz rubric, and inline `Edit`/`Save`/`Cancel`. |
| `frontend/src/components/PrepView.tsx` | 4 | Centered (`max-width: 880px`) upload dropzone, inline Vault setup banner, OCR/Vision toggles, 4-step progress bar, warning banner, lecture picker, and `ObjectiveEditor` list + `Start Lesson (English / Egyptian Arabic)` CTAs. |
| `frontend/src/App.tsx` | 4 | Add compact `Whiteboard` | `Prep Lecture` Top Bar switcher and active lesson pill while keeping `"whiteboard"` as default view. |
| `frontend/src/components/PrepView.test.tsx` | 4 | Vitest + Testing Library tests for inline Vault bar, upload + 4-stage progress + warning banner, objective edit persistence + 422 error, polling cleanup on unmount, and Start Lesson handoff to Whiteboard. |

---

## Verification Plan

### 1. Offline Automated Backend Tests (Default Gate, Zero GPU/Network)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: 100% PASS across Phase 1 (`test_system.py`, `test_llm_vision_providers.py`, `test_providers.py`) and Phase 2 (`test_vault.py`, `test_docling_prep.py`, `test_prep_pipeline.py`), exit code `0`.

### 2. Live Real-PDF & Obsidian Vault Smoke Test (Runs Isolated Docling Subprocess Caching to `D:\ai-cache\docling`)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_docling_prep.py backend\tests\test_prep_pipeline.py -m live -v
```
Expected:
- Extracts `D:\projects\local-ai-tutor\docs\lecs-test\Lab 9 - Greedy Algorithms.pdf` (and verifies `OS-09.pdf` if present) via isolated CPU subprocess with `worker_pid != os.getpid()`, caches weights under `D:\ai-cache\docling` (NOT `C:\Users\Ahmed\.cache\docling`), preserves tables/code + cropped PNGs, releases worker process cleanly (`psutil.pid_exists(worker_pid) is False`), and writes verified `index.md` + `obj-01-*.md` (`<= 1200` tokens each) cleanly inside `C:\local-ai\Memory\Memory\AI-Tutor\lectures\` without touching `.obsidian/` or `_agent/`.
- Live test cleans up its test lecture folder from `C:\local-ai\Memory\Memory\AI-Tutor\lectures\` after asserting (or preserves one clearly tagged lecture only during interactive browser check—never leaving junk behind).

### 3. Automated Frontend Tests & Production Typecheck/Build
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: All Phase 1 (`system.test.ts`, `ExcalidrawBoard.test.tsx`) and Phase 2 (`PrepView.test.tsx`) tests PASS, `tsc -b && vite build` exits `0`.

### 4. Live Browser Integration Check (Final Gate via `verification-before-completion`)
1. Ensure `backend/config.local.json` has `obsidian_vault_path` = `C:\local-ai\Memory\Memory` (or set it live through the inline Vault bar in `PrepView`!).
2. Start backend (`uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000`) and frontend (`npm --prefix frontend run dev`).
3. Dispatch Antigravity `browser` subagent (`Model: "flash"`) to `http://localhost:5173`:
   - Confirm default `"whiteboard"` view shows green `Backend Online` pill and Excalidraw canvas.
   - Click `Prep Lecture` in Top Bar, upload `Lab 9 - Greedy Algorithms.pdf` (or a prepared lecture if `llama-server` is stopped—if `llama-server` is running on `:8081`, run full live upload through Ready!), review Objective 1, edit its title/concept text and save, reload to confirm Obsidian persistence, and click `Start Lesson (English)` to verify clean transition back to Whiteboard with the active lecture pill.
   - Stop both dev servers cleanly after verification.

### 5. Final Whole-Branch Review (Per `subagent-driven-development`)
Run `review-package.ps1 -Exclude 'frontend/package-lock.json' <PLAN_FILE> <MERGE_BASE> HEAD` and dispatch **1 fresh whole-branch reviewer on `Gemini Neon (High)`** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.

---

## Reference

### A. Baked Frontend UI Specification (From `DESIGN.md` §2, §3, §4.2)

- **Tokens:** Reuse existing CSS custom properties from `frontend/src/styles/tokens.css` (`--bg-app: #0F1117`, `--bg-surface: #161B22`, `--bg-elevated: #1F2631`, `--border-subtle: #2A313D`, `--text-primary: #E6EDF3`, `--text-secondary: #9BA3B0`, `--accent-main: #4F8CFF`, `--accent-branch: #F59E0B`, `--accent-quiz: #A855F7`, `--state-listening: #22C55E`, `--state-warn: #EF4444`, `--font-sans`, `--font-mono`). Do NOT introduce a CSS framework or third-party component library.
- **Top Bar Update (`frontend/src/App.tsx`, 48px height):**
  - Left: Brand title `Local AI CS Tutor` + segmented view switcher (`Whiteboard` | `Prep Lecture`, defaulting to `Whiteboard`) + active language pill (`EN` or `ar-EG`, plus active lecture title pill when `activeLesson !== null`).
  - Right: Keep existing `Test Draw` button (visible on `Whiteboard` view), `Refresh` icon button, `llama-server` pill, `STT: small.en` pill, and `data-testid="health-pill"`.
- **PrepView (`frontend/src/components/PrepView.tsx`):**
  - Scrollable wrapper (`height: 100%`, `overflow-y: auto`, `padding: 24px 16px`, `background: var(--bg-app)`) housing a centered single column (`max-width: 880px`, `margin: 0 auto`, vertical stack with `16px` gaps).
  - **Conditional Inline Vault Banner:** Shown whenever `health?.obsidian_vault.status !== "valid"`. Uses `--bg-surface` + `--accent-branch` left border, text input prefilled with `health?.obsidian_vault.path || ""`, placeholder `C:\local-ai\Memory\Memory`, and `Save Vault Path` button (`GET /api/settings` -> `PUT /api/settings` -> `refreshHealth()`).
  - **Upload & Configure Card (`--bg-surface`, `1px solid var(--border-subtle)`, `border-radius: 10px`):**
    - Drag-and-drop zone + hidden `<input type="file" accept=".pdf,.pptx,.docx,.md,.markdown,.png,.jpg,.jpeg,.webp" />` with clear label & selected filename preview.
    - Segmented toggles:
      - OCR: `Standard` (`standard`) | `Scanned / Arabic` (`scanned_arabic`)
      - Vision: `Offline Local (mmproj)` (`local_llama_vision`) | `$0 Vision API` (`auto`) | `Skip Vision` (`skip`)
    - Primary `Prepare Lecture` button (`--accent-main`), disabled when uploading/running or when vault is invalid.
    - 4-step progress strip when job is active: `Extracting` (`extracting`) → `Describing Diagrams` (`describing_diagrams`) → `Building Objectives` (`building_objectives`) → `Ready` (`ready`), plus inline red error banner on `failed` and amber non-blocking warning banner when `warnings.length > 0`.
  - **Prepared Lectures Strip:** Compact horizontal/wrap list of existing lectures from `GET /api/lectures` so the student can click any saved lecture to inspect/edit it immediately.
  - **Sanity Preview Section (`ObjectiveEditor`):**
    - Top bar: Lecture title (`18px`/`600`), source filename + objective count metadata, and two right-aligned CTAs: `Start Lesson (English)` (`--accent-main`) and `Start Lesson (Egyptian Arabic)` (`--bg-elevated` with `--accent-main` border).
    - Expandable cards (`ObjectiveEditor.tsx`): header row (`Obj N`, title, page badges, `<tokens> / 1200 tok` pill, `Edit` button); expanded body shows Concept Facts (`13.5px`, `line-height: 1.5`), Code & Equations (`--bg-app`, `--font-mono`, `dir="ltr"`), Diagram Notes (with thumbnail `<img src="/api/lectures/{slug}/assets/{filename}" />` when present and `vision_skipped` amber badge when skipped), Visual Sequence list, and Quiz Prompt + Rubric card (`--accent-quiz` subtle border).
    - Inline Edit Mode: controlled inputs/textareas for `title`, `concepts_md`, `code_and_equations` (newline-separated or block-separated), `visual_sequence`, `quiz_prompt`, and `quiz_rubric`, with `Save Changes` + `Cancel` buttons and inline validation error message on HTTP `422`.

### B. Executor Launch Prompt (Ready to Paste Into Antigravity Executor Session)

```text
Execute Phase 2 (Obsidian Vault Contract & Upfront PDF Lecture Prep) strictly following the approved implementation plan using Subagent-Driven Development.

## Context (carry forward)
- Repo root: D:\projects\local-ai-tutor (Windows PowerShell 5.1 — MUST use `;` not `&&`, and check `$LASTEXITCODE`).
- Baseline: `master` at commit `9e3f1aa` (Phase 0 + Phase 1 complete; 20/20 backend + 4/4 frontend tests green).
- Plan file: D:\projects\local-ai-tutor\docs\plans\2026-12-26-phase-2-vault-and-lecture-prep-plan.md
- Design spec: D:\projects\local-ai-tutor\docs\specs\2026-12-25-local-ai-tutor-design.md
- UI spec: D:\projects\local-ai-tutor\DESIGN.md (Phase 2 PrepView/ObjectiveEditor tokens and anatomy baked into plan Reference A).
- Guardrails: D:\projects\local-ai-tutor\AGENTS.md
- Python venv (MUST use everywhere, including from worktree): D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe (Python 3.12.16, uv, CPU-only torch==2.16.0+cpu, docling==2.159.2, rapidocr==3.10.1, onnxruntime==1.32.0, PyYAML, pillow, psutil already installed; NO pip). Bootstrap installs ONLY pure-Python `python-multipart` via `uv pip install`.
- Verified host paths:
  - Obsidian Vault root: C:\local-ai\Memory\Memory (contains `.obsidian/`, `_agent/`, `AI-Tutor/` — NEVER touch anything outside `AI-Tutor/`).
  - Sample test PDFs (UNTRACKED — NEVER commit): D:\projects\local-ai-tutor\docs\lecs-test\ (Lab 9 - Greedy Algorithms.pdf, lec3.pdf, OS-09.pdf).
  - Docling cache directory (MUST route DOCLING_CACHE_DIR, HF_HOME, HF_HUB_CACHE, TORCH_HOME here): D:\ai-cache\docling.
  - Port 8080 is held by Apache httpd — NEVER kill it. Default llama-server URL is http://127.0.0.1:8081.
- SDD native Windows helper scripts: C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\{sdd-workspace,task-brief,review-package}.ps1.

## Required Coordinator Skills (Load ONLY These 2 First)
1. C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md
2. C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md
- NEVER preload task-only skills (`fastapi`, `test-driven-development`, `ponytail`, `systematic-debugging`, `executing-plans`, `brainstorming`, `writing-plans`, `prompt-master`) into coordinator context. Pass each task's exact `SKILL.md` paths from the plan's Skill Table inside its subagent dispatch prompt.
- Load `using-git-worktrees`, `verification-before-completion`, and `finishing-a-development-branch` ONLY at their exact lifecycle phases.

## Execution Protocol
1. Run Pre-Execution Bootstrap in the plan:
   - Commit ONLY allowlisted `docs/plans/2026-12-26-phase-2-vault-and-lecture-prep-plan.md` on `master` (NEVER stage `.agents/`, `.serena/`, or `docs/lecs-test/`).
   - Install pure-Python `python-multipart` into `backend\.venv` via `uv` and assert `torch` stays CPU-only.
   - Create isolated worktree `.worktrees\phase-2-prep` on branch `phase-2-prep`.
   - Initialize the SDD workspace/ledger via `sdd-workspace.ps1` and write the pre-flight interface scan table (Task 1↔2, 1↔3, 2↔3, 3↔4) to `<workspace>/progress.md`.
2. Execute Tasks 1 through 4 sequentially via `subagent-driven-development`:
   - Record `BASE = git rev-parse HEAD` and generate each brief via `task-brief.ps1`.
   - Dispatch a fresh implementer subagent (`TypeName: "self"`, explicit `Model` matching the plan's Model Tiering table, no-subagents contract, allowlisted `git add <files>` only).
   - After `DONE`, package diffs via `review-package.ps1` (pass `-Exclude 'frontend/package-lock.json'` if lockfile touched) and dispatch a fresh task reviewer (`spec compliance + task quality`). Resolve all Critical/Important findings via the SDD fix loop before advancing.
   - Append each task completion line and deferred minors to `<workspace>/progress.md` immediately.
3. After Task 4 is clean, run the full verification gate:
   - Offline backend tests: `pytest backend\tests -m "not live" -q` (100% PASS, zero Phase 1 regressions).
   - Live Docling + Obsidian smoke test: `pytest backend\tests\test_docling_prep.py backend\tests\test_prep_pipeline.py -m live -v` against `D:\projects\local-ai-tutor\docs\lecs-test\` and `C:\local-ai\Memory\Memory` (verify weights cached under `D:\ai-cache\docling`, worker process exited cleanly, `.obsidian/` and `_agent/` untouched, every objective `<= 1200` tokens).
   - Frontend tests & build: `npx vitest run --reporter=dot` and `npm run build` in `frontend/` (100% PASS, including Phase 1's `ExcalidrawBoard.test.tsx`).
   - Live browser smoke check: start FastAPI (`:8000`) and Vite (`:5173`), verify via `browser` subagent (`Model: "flash"`) at `http://localhost:5173` (default Whiteboard green pill -> switch to `Prep Lecture` -> verify inline Vault/prepared lecture preview -> edit & persist an objective -> click `Start Lesson (English)` -> back to Whiteboard with active lesson pill), then cleanly stop both dev servers.
4. Generate the whole-branch review package (`review-package.ps1 -Exclude 'frontend/package-lock.json' <PLAN_FILE> <MERGE_BASE> HEAD`) and dispatch ONE fresh whole-branch reviewer on **`Gemini Neon (High)`** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.
5. Finish via `finishing-a-development-branch` and report exact test counts, live PDF + Vault smoke evidence, rulings made, and deferred minors.

## Scope Lock & Stop Conditions
- Touch ONLY `backend/` and `frontend/` inside `.worktrees\phase-2-prep` (plus the single Bootstrap allowlisted commit of the Phase 2 plan on `master`). NEVER modify `docs/specs/*`, `DESIGN.md`, `AGENTS.md`, `spikes/`, or anything outside `C:\local-ai\Memory\Memory\AI-Tutor\`.
- NEVER run `git add -A` or `git add .`. NEVER commit `docs/lecs-test/`, `backend/config.local.json`, `.agents/`, or `.serena/`.
- NEVER install CUDA PyTorch, NEVER pass removed `picture_area_threshold`/`bitmap_area_threshold` kwargs to `docling==2.159.2` `PdfPipelineOptions`, and NEVER let Docling download models into `C:\Users\Ahmed\.cache\`.
- STOP and ask the user ONLY before: installing any package beyond `python-multipart`, destructive/irreversible actions, or merging/pushing branches.

## Done Criteria
- `pytest backend\tests -m "not live" -q`: 100% PASS (Phase 1 + Phase 2).
- `pytest backend\tests\test_docling_prep.py backend\tests\test_prep_pipeline.py -m live -v`: PASS on real PDF (`docs/lecs-test/`) & real vault (`C:\local-ai\Memory\Memory\AI-Tutor\`) with cache under `D:\ai-cache\docling` and worker PID exited.
- `npx vitest run --reporter=dot` & `npm run build` in `frontend/`: 100% PASS.
- Live browser check at `http://localhost:5173`: `PrepView` upload/preview/edit/Start Lesson verified with zero console errors.
- All 4 per-task reviews and final whole-branch review clean.
```

---

## Pre-Execution Bootstrap (Run Once Before Task 1)

- [ ] **Bootstrap Step 1: Commit allowlisted Phase 2 plan on `master`**
  ```powershell
  git add docs/plans/2026-12-26-phase-2-vault-and-lecture-prep-plan.md
  git commit -m "docs: add phase 2 obsidian vault and lecture prep plan"
  ```
  Expected: Clean commit on `master`; `git status -s` shows ONLY untracked `.agents/`, `.serena/`, `docs/lecs-test/`.

- [ ] **Bootstrap Step 2: Install pure-Python `python-multipart` into `backend\.venv` via `uv`**
  ```powershell
  uv pip install --python D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe python-multipart
  & D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -c "import torch, multipart, docling, yaml, psutil; assert not torch.cuda.is_available(), 'CUDA torch forbidden!'; print('OK', torch.__version__, multipart.__version__)"
  ```
  Expected: `OK 2.16.0+cpu <ver>` with zero CUDA/torch changes.

- [ ] **Bootstrap Step 3: Create isolated Phase 2 git worktree (`using-git-worktrees`)**
  ```powershell
  git worktree add .worktrees\phase-2-prep -b phase-2-prep
  ```
  Expected: `git worktree list` shows main checkout (`master`) and `.worktrees\phase-2-prep` (`phase-2-prep`). Perform all Tasks 1–4 edits, tests, and commits inside `.worktrees\phase-2-prep`.

- [ ] **Bootstrap Step 4: Initialize SDD workspace, ledger & pre-flight interface scan**
  From `.worktrees\phase-2-prep`:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\sdd-workspace.ps1" "D:\projects\local-ai-tutor\docs\plans\2026-12-26-phase-2-vault-and-lecture-prep-plan.md"
  ```
  Create `<workspace>/progress.md` with first line `# SDD ledger — plan: D:/projects/local-ai-tutor/docs/plans/2026-12-26-phase-2-vault-and-lecture-prep-plan.md`, then run `subagent-driven-development/references/preflight.md` scanning Task 1↔2, 1↔3, 2↔3, and 3↔4 interfaces and append the conflict scan table to the ledger.

---

### Task 1: Obsidian Vault Manager & Vault Isolation Contract

**Files:**
- Modify: `backend/app/models/settings.py` (add `docling_cache_dir: str = r"D:\ai-cache\docling"` to `AppSettings`)
- Create: `backend/app/vault/__init__.py`
- Create: `backend/app/vault/models.py`
- Create: `backend/app/vault/manager.py`
- Test: `backend/tests/test_vault.py`

**Interfaces:**
- Consumes: `AppSettings` (`backend/app/models/settings.py`), `PyYAML` (`yaml`), stdlib `pathlib`, `os`, `json`, `re`, `datetime`.
- Produces (consumed by Tasks 2, 3, and Phases 3–7):
  - `app.models.settings.AppSettings`: adds field `docling_cache_dir: str = r"D:\ai-cache\docling"` (preserves all existing defaults and `extra="forbid"`).
  - `app.vault.models`:
    - `DiagramDescription(diagram_id: str, filename: str, page_number: int | None = None, caption: str = "", status: Literal["grounded", "vision_skipped"] = "grounded", summary: str = "", components: list[str] = [], relationships: list[str] = [], labels: list[str] = [], skip_reason: str = "")`
    - `ObjectiveChunk(number: int, slug: str, title: str, source_pages: list[int] = [], concepts_md: str, code_and_equations: list[str] = [], diagram_refs: list[str] = [], visual_sequence: list[str] = [], quiz_prompt: str, quiz_rubric: list[str] = [], token_count: int = 0)`
    - `ObjectiveSummary(number: int, slug: str, filename: str, title: str, token_count: int, source_pages: list[int] = [])`
    - `LectureIndex(slug: str, title: str, source_filename: str, source_hash: str, created_at: str, updated_at: str, ocr_mode: str = "standard", ocr_engine_used: str = "", diagram_count: int = 0, warnings: list[str] = [], objectives: list[ObjectiveSummary] = [])`
    - `LectureSummary(slug: str, title: str, source_filename: str, objective_count: int, diagram_count: int, updated_at: str, warnings: list[str] = [])`
    - `LectureDetail(index: LectureIndex, objectives: list[ObjectiveChunk], diagrams: list[DiagramDescription])`
  - `app.vault.manager`:
    - `VaultError(RuntimeError)`, `VaultNotConfiguredError(VaultError)`, `VaultPathEscapeError(VaultError)`, `VaultNotFoundError(VaultError, FileNotFoundError)`
    - `resolve_ai_tutor_root(vault_path: str | Path) -> Path`
    - `slugify(name: str, max_len: int = 64) -> str`
    - `VaultManager(vault_path: str | Path)`: `.root: Path`, `.ensure_structure() -> Path`, `.allocate_lecture_slug(base_name: str) -> str`, `.lecture_dir(slug: str) -> Path`, `.lecture_assets_dir(slug: str) -> Path`, `.resolve_lecture_asset(slug: str, filename: str) -> Path`, `.write_lecture(index: LectureIndex, objectives: list[ObjectiveChunk], diagrams: list[DiagramDescription] | None = None) -> Path`, `.list_lectures() -> list[LectureSummary]`, `.read_lecture_index(slug: str) -> LectureIndex`, `.read_lecture_detail(slug: str) -> LectureDetail`, `.read_objective(slug: str, objective_number: int) -> ObjectiveChunk`, `.write_objective(slug: str, objective: ObjectiveChunk) -> Path`, `.read_diagram_descriptions(slug: str) -> list[DiagramDescription]`, `.write_diagram_descriptions(slug: str, diagrams: list[DiagramDescription]) -> Path`, `.read_learning_profile() -> str`, `.write_learning_profile(content: str) -> Path`, `.read_reflection_history() -> str`, `.append_reflection_entry(entry_md: str) -> Path`, `.write_session_handoff(filename: str, content: str) -> Path`, `.read_session_handoff(filename: str) -> str`, `.write_board(filename: str, scene: dict[str, Any]) -> Path`, `.read_board(filename: str) -> dict[str, Any]`, `.append_telemetry_event(session_id: str, event: dict[str, Any]) -> Path`, `.read_telemetry_events(session_id: str) -> list[dict[str, Any]]`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_vault.py`**

Pin folder creation, Review Focus #1 (double-nesting guard + strict sibling isolation + path traversal), slug uniqueness, and round-trip read/write for every vault artifact type:
```python
from pathlib import Path
import pytest

from app.models.settings import AppSettings
from app.vault.manager import (
    VaultManager,
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
    resolve_ai_tutor_root,
    slugify,
)
from app.vault.models import DiagramDescription, LectureIndex, ObjectiveChunk, ObjectiveSummary


def test_vault_isolation_prevents_double_nesting_and_path_traversal(tmp_path: Path):
    assert AppSettings().docling_cache_dir == r"D:\ai-cache\docling"

    # Unconfigured or missing directory raises VaultNotConfiguredError
    with pytest.raises(VaultNotConfiguredError):
        resolve_ai_tutor_root("")
    with pytest.raises(VaultNotConfiguredError):
        resolve_ai_tutor_root(tmp_path / "does-not-exist")

    # Sibling folders in vault must stay untouched
    obsidian = tmp_path / ".obsidian"
    agent_dir = tmp_path / "_agent"
    obsidian.mkdir()
    agent_dir.mkdir()
    sentinel = obsidian / "app.json"
    sentinel.write_text('{"keep": true}', encoding="utf-8")

    mgr_root = VaultManager(tmp_path)
    mgr_root.ensure_structure()
    for sub in ("profile", "lectures", "sessions", "boards", "telemetry"):
        assert (tmp_path / "AI-Tutor" / sub).is_dir()

    # Passing <Vault>/AI-Tutor directly must NOT create AI-Tutor/AI-Tutor
    mgr_direct = VaultManager(tmp_path / "AI-Tutor")
    assert mgr_direct.root == mgr_root.root
    assert not (tmp_path / "AI-Tutor" / "AI-Tutor").exists()
    assert sentinel.read_text(encoding="utf-8") == '{"keep": true}'

    # Path traversal attempts must raise VaultPathEscapeError
    with pytest.raises(VaultPathEscapeError):
        mgr_root.lecture_dir("../.obsidian")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.resolve_lecture_asset("os-09", "../../.obsidian/app.json")
    with pytest.raises(VaultPathEscapeError):
        mgr_root.write_session_handoff("../escape.md", "bad")


def test_slug_uniqueness_and_lecture_roundtrip(tmp_path: Path):
    mgr = VaultManager(tmp_path)
    mgr.ensure_structure()

    assert slugify("Lab 9 - Greedy Algorithms.pdf") == "lab-9-greedy-algorithms-pdf"
    slug1 = mgr.allocate_lecture_slug("OS Lecture 09: Paging!")
    assert slug1 == "os-lecture-09-paging"
    mgr.lecture_dir(slug1).mkdir(parents=True)
    slug2 = mgr.allocate_lecture_slug("OS Lecture 09: Paging!")
    assert slug2 == "os-lecture-09-paging-2"

    obj1 = ObjectiveChunk(
        number=1,
        slug="page-tables",
        title="Page Tables & Address Translation",
        source_pages=[2, 3],
        concepts_md="Virtual addresses split into VPN and offset.",
        code_and_equations=["PA = frame * page_size + offset"],
        diagram_refs=["fig-001"],
        visual_sequence=["Draw VA split box", "Connect VPN to Page Table"],
        quiz_prompt="Translate VA 0x14 given 16-byte pages.",
        quiz_rubric=["Shows VPN=1, offset=4", "Maps frame from table"],
        token_count=120,
    )
    diag1 = DiagramDescription(
        diagram_id="fig-001",
        filename="fig-001.png",
        page_number=2,
        caption="Paging hardware",
        status="grounded",
        summary="CPU emits VA split into p and d.",
        components=["CPU", "Page Table", "Physical Memory"],
        relationships=["VPN indexes Page Table -> Frame"],
        labels=["p", "d", "f"],
    )
    index = LectureIndex(
        slug=slug1,
        title="OS-09 Paging",
        source_filename="OS-09.pdf",
        source_hash="abc123",
        created_at="2026-12-26T12:00:00Z",
        updated_at="2026-12-26T12:00:00Z",
        ocr_mode="standard",
        ocr_engine_used="rapidocr",
        diagram_count=1,
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                filename="obj-01-page-tables.md",
                title=obj1.title,
                token_count=obj1.token_count,
                source_pages=obj1.source_pages,
            )
        ],
    )

    mgr.write_lecture(index, [obj1], [diag1])
    lectures = mgr.list_lectures()
    assert len(lectures) == 1 and lectures[0].slug == slug1

    detail = mgr.read_lecture_detail(slug1)
    assert detail.index.source_hash == "abc123"
    assert detail.objectives[0].quiz_rubric == obj1.quiz_rubric
    assert detail.diagrams[0].components == diag1.components

    # Update objective 1 and confirm index + file stay in sync
    edited = obj1.model_copy(update={"title": "Updated Paging", "token_count": 135})
    mgr.write_objective(slug1, edited)
    reloaded = mgr.read_objective(slug1, 1)
    assert reloaded.title == "Updated Paging"
    assert mgr.read_lecture_index(slug1).objectives[0].title == "Updated Paging"

    with pytest.raises(VaultNotFoundError):
        mgr.read_objective(slug1, 99)


def test_profile_session_board_and_telemetry_roundtrip(tmp_path: Path):
    mgr = VaultManager(tmp_path)
    mgr.ensure_structure()

    mgr.write_learning_profile("# Profile\n- Prefer concrete numbers.")
    assert "concrete numbers" in mgr.read_learning_profile()

    mgr.append_reflection_entry("## 2026-12-26\n- Slow down on TLB misses.")
    mgr.append_reflection_entry("## 2026-12-27\n- More memory tables.")
    hist = mgr.read_reflection_history()
    assert "2026-12-26" in hist and "2026-12-27" in hist

    mgr.write_session_handoff("2026-12-26-os-09-en.md", "# Handoff\nObj 1 beat 2")
    assert "beat 2" in mgr.read_session_handoff("2026-12-26-os-09-en.md")

    board_path = mgr.write_board("2026-12-26-os-09-obj01", {"type": "excalidraw", "elements": []})
    assert board_path.suffix == ".excalidraw"
    assert mgr.read_board("2026-12-26-os-09-obj01")["type"] == "excalidraw"

    mgr.append_telemetry_event("sess-1", {"event": "interrupt", "beat": 2})
    mgr.append_telemetry_event("sess-1", {"event": "quiz", "passed": True})
    events = mgr.read_telemetry_events("sess-1")
    assert len(events) == 2 and events[1]["passed"] is True
```

- [ ] **Step 2: Run `pytest` to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_vault.py -q
```
Expected: FAIL (`ModuleNotFoundError: No module named 'app.vault'`).

- [ ] **Step 3: Implement `settings.py` addition, `app/vault/models.py`, `app/vault/manager.py`, and `app/vault/__init__.py`**

- Add `docling_cache_dir: str = r"D:\ai-cache\docling"` to `AppSettings` in `backend/app/models/settings.py`.
- Implement Pydantic v2 schemas in `backend/app/vault/models.py` matching **Interfaces** exactly.
- Implement `backend/app/vault/manager.py`:
  - `resolve_ai_tutor_root`: strips whitespace, checks non-empty + `Path(p).is_dir()`, returns `p.resolve()` if `p.name.lower() == "ai-tutor"` else `(p.resolve() / "AI-Tutor")`.
  - `_safe_path(*parts)`: rejects empty segments, `..`, path separators inside single filename args, and verifies `target.resolve().is_relative_to(self.root)` (raising `VaultPathEscapeError`).
  - `_atomic_write_text` / `_atomic_write_bytes`: creates parent dirs (strictly inside `self.root`), writes `.tmp` sibling, calls `os.replace`.
  - Serialize `index.md` and `obj-XX-<slug>.md` with YAML frontmatter (`---\n...\n---\n`) via `yaml.safe_dump(..., sort_keys=False, allow_unicode=True)` + human-readable Obsidian Markdown sections (`## Core Concepts`, `## Code & Equations`, `## Diagrams`, `## Visual Teaching Sequence`, `## Whiteboard Quiz`, `## Grading Rubric`). Store structured fields cleanly in frontmatter (or parse deterministically from frontmatter + body) so round-trip `write_lecture` → `read_lecture_detail` and `write_objective` → `read_objective` are lossless AND remain pleasant to read/edit in Obsidian!
  - `write_objective(slug, objective)`: locates existing `obj-{n:02d}-*.md` (or writes `obj-{n:02d}-{slugify(objective.slug)}.md`), updates `index.md` matching `ObjectiveSummary` entry + `updated_at`.
  - `write_board`: ensures `.excalidraw` suffix; `append_telemetry_event`: appends compact single-line JSON + `\n` to `<root>/telemetry/{safe_session_id}.jsonl`.

- [ ] **Step 4: Run `pytest` (Phase 1 + Task 1) to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: All Phase 1 tests + all `test_vault.py` tests PASS, exit code `0`.

- [ ] **Step 5: Commit Task 1 (allowlisted files only)**

```powershell
git add backend/app/models/settings.py backend/app/vault/__init__.py backend/app/vault/models.py backend/app/vault/manager.py backend/tests/test_vault.py
git commit -m "feat(vault): add isolated AI-Tutor Obsidian vault manager and schemas"
```

---

### Task 2: Isolated Docling 2.159.2 Extraction Subprocess & RAM Lifecycle

**Files:**
- Create: `backend/app/prep/__init__.py`
- Create: `backend/app/prep/models.py`
- Create: `backend/app/prep/docling_worker.py`
- Create: `backend/app/prep/runner.py`
- Test: `backend/tests/test_docling_prep.py`

**Interfaces:**
- Consumes: `docling==2.159.2` (`DocumentConverter`, `PdfFormatOption`, `ImageFormatOption`, `InputFormat`, `PdfPipelineOptions`, `RapidOcrOptions`, `TesseractCliOcrOptions`, `OcrMode`, `AcceleratorOptions`, `AcceleratorDevice`, `docling.datamodel.settings.settings`), `docling_core.types.doc` (`PictureItem`, `ImageRefMode`), `PIL.Image`, `psutil`.
- Produces (consumed by Task 3):
  - `app.prep.models`:
    - `OcrModeChoice = Literal["standard", "scanned_arabic"]`
    - `VisionModeChoice = Literal["auto", "local_llama_vision", "openai_compatible_vision", "gemini_free_vision", "skip"]`
    - `PrepStage = Literal["extracting", "describing_diagrams", "building_objectives", "ready", "failed"]`
    - `ExtractedDiagram(diagram_id: str, filename: str, page_number: int | None = None, caption: str = "")`
    - `ExtractionResult(markdown: str, diagrams: list[ExtractedDiagram] = [], page_count: int = 0, ocr_engine_used: str = "", worker_pid: int | None = None, peak_rss_mb: float | None = None)`
    - `PrepJobStatus(job_id: str, stage: PrepStage, progress: float, source_filename: str, lecture_slug: str | None = None, warnings: list[str] = [], error: str | None = None, ocr_engine_used: str = "", peak_rss_mb: float | None = None)`
    - `ObjectiveUpdateRequest(title: str, source_pages: list[int] = [], concepts_md: str, code_and_equations: list[str] = [], diagram_refs: list[str] = [], visual_sequence: list[str] = [], quiz_prompt: str, quiz_rubric: list[str] = [])`
  - `app.prep.docling_worker`:
    - `build_pdf_pipeline_options(ocr_mode: OcrModeChoice, *, has_tesseract: bool | None = None) -> tuple[PdfPipelineOptions, str]`
    - `replace_image_placeholders(markdown: str, diagram_ids: list[str], placeholder: str = "<!-- image -->") -> str`
    - CLI entrypoint `python -m app.prep.docling_worker --input <path> --assets-dir <dir> --output-json <path> --ocr-mode <standard|scanned_arabic> --cache-dir <dir>`
  - `app.prep.runner`:
    - `SUPPORTED_EXTENSIONS: frozenset[str]` (`.pdf`, `.pptx`, `.docx`, `.md`, `.markdown`, `.png`, `.jpg`, `.jpeg`, `.webp`)
    - `MAX_UPLOAD_BYTES: int = 25 * 1024 * 1024`
    - `ExtractionError(RuntimeError)`
    - `build_docling_env(cache_dir: Path, base_env: Mapping[str, str] | None = None) -> dict[str, str]`
    - `async def extract_document(input_path: Path, assets_dir: Path, *, ocr_mode: OcrModeChoice = "standard", cache_dir: Path = Path(r"D:\ai-cache\docling"), python_executable: str = sys.executable, timeout_s: float = 600.0) -> ExtractionResult`

- [ ] **Step 1: Write failing tests in `backend/tests/test_docling_prep.py`**

Pin Review Focus #2 (Docling 2.159.2 `PdfPipelineOptions` CPU/OCR options, `CUDA_VISIBLE_DEVICES=""` + `D:\ai-cache\docling` env isolation, `.md` zero-subprocess fast path, placeholder indexing, error propagation) plus `@pytest.mark.live` real PDF extraction test:
```python
import json
import os
from pathlib import Path
import sys
import psutil
import pytest

from docling.datamodel.accelerator_options import AcceleratorDevice
from docling.datamodel.pipeline_options import OcrMode, RapidOcrOptions, TesseractCliOcrOptions

from app.prep.docling_worker import build_pdf_pipeline_options, replace_image_placeholders
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.runner import ExtractionError, build_docling_env, extract_document


def test_docling_worker_options_and_subprocess_env_isolation(tmp_path: Path):
    opts_std, eng_std = build_pdf_pipeline_options("standard", has_tesseract=False)
    assert opts_std.accelerator_options.device == AcceleratorDevice.CPU
    assert opts_std.accelerator_options.num_threads == 4
    assert opts_std.do_table_structure is True
    assert opts_std.generate_picture_images is True
    assert opts_std.images_scale == 2.0
    assert isinstance(opts_std.ocr_options, RapidOcrOptions)
    assert opts_std.ocr_options.backend == "onnxruntime"
    assert eng_std == "rapidocr_en"

    # Scanned/Arabic without Tesseract falls back to CPU RapidOCR Arabic FULL_PAGE
    opts_ar, eng_ar = build_pdf_pipeline_options("scanned_arabic", has_tesseract=False)
    assert isinstance(opts_ar.ocr_options, RapidOcrOptions)
    assert opts_ar.ocr_options.mode == OcrMode.FULL_PAGE
    assert eng_ar == "rapidocr_ar_fullpage"

    # Scanned/Arabic with Tesseract uses TesseractCliOcrOptions(eng+ara)
    opts_tess, eng_tess = build_pdf_pipeline_options("scanned_arabic", has_tesseract=True)
    assert isinstance(opts_tess.ocr_options, TesseractCliOcrOptions)
    assert opts_tess.ocr_options.mode == OcrMode.FULL_PAGE
    assert eng_tess == "tesseract_eng_ara"

    env = build_docling_env(tmp_path / "docling-cache", base_env={"PATH": "C:\\Windows"})
    assert env["CUDA_VISIBLE_DEVICES"] == ""
    assert env["DOCLING_CACHE_DIR"] == str(tmp_path / "docling-cache")
    assert env["HF_HOME"] == str(tmp_path / "docling-cache" / "hf")
    assert env["HF_HUB_CACHE"] == str(tmp_path / "docling-cache" / "hf" / "hub")
    assert env["TORCH_HOME"] == str(tmp_path / "docling-cache" / "torch")

    md = replace_image_placeholders("A\n<!-- image -->\nB\n<!-- image -->", ["fig-001", "fig-002"])
    assert "<!-- DIAGRAM:fig-001 -->" in md and "<!-- DIAGRAM:fig-002 -->" in md


async def test_markdown_upload_bypasses_docling_subprocess(tmp_path: Path):
    src = tmp_path / "notes.md"
    # Includes fullwidth compatibility chars to verify NFKC normalization
    src.write_text("# Ｐａｇｉｎｇ\n\nFrame size = 4KB\n", encoding="utf-8")
    assets = tmp_path / "assets"

    res = await extract_document(src, assets, python_executable="SHOULD_NOT_BE_CALLED")
    assert res.markdown.startswith("# Paging")
    assert res.diagrams == []
    assert res.worker_pid is None
    assert res.ocr_engine_used == "direct_markdown"

    bad = tmp_path / "archive.zip"
    bad.write_bytes(b"PK")
    with pytest.raises(ExtractionError):
        await extract_document(bad, assets)


async def test_extract_document_runs_isolated_subprocess_and_parses_output(tmp_path: Path, monkeypatch):
    pdf = tmp_path / "lecture.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    assets = tmp_path / "assets"
    captured = {}

    async def fake_exec(*cmd, **kwargs):
        captured["cmd"] = list(cmd)
        captured["env"] = kwargs["env"]
        out_idx = captured["cmd"].index("--output-json") + 1
        out_path = Path(captured["cmd"][out_idx])
        payload = ExtractionResult(
            markdown="# OS Paging\n<!-- DIAGRAM:fig-001 -->",
            diagrams=[ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1, caption="Fig 1")],
            page_count=3,
            ocr_engine_used="rapidocr_en",
            worker_pid=99999,
            peak_rss_mb=512.5,
        )
        out_path.write_text(payload.model_dump_json(), encoding="utf-8")

        class FakeProc:
            returncode = 0
            async def communicate(self):
                return (b"", b"")
            def kill(self):
                pass
        return FakeProc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", fake_exec)
    res = await extract_document(pdf, assets, ocr_mode="standard", cache_dir=tmp_path / "cache")
    assert captured["cmd"][:3] == [sys.executable, "-m", "app.prep.docling_worker"]
    assert captured["env"]["CUDA_VISIBLE_DEVICES"] == ""
    assert res.worker_pid == 99999
    assert res.diagrams[0].diagram_id == "fig-001"


@pytest.mark.live
async def test_live_docling_extracts_real_lecture_pdf_and_releases_worker(tmp_path: Path):
    sample_pdf = Path(r"D:\projects\local-ai-tutor\docs\lecs-test\Lab 9 - Greedy Algorithms.pdf")
    if not sample_pdf.is_file():
        pytest.skip(f"Sample lecture PDF not found: {sample_pdf}")

    cache_dir = Path(r"D:\ai-cache\docling")
    assets = tmp_path / "assets"
    res = await extract_document(sample_pdf, assets, ocr_mode="standard", cache_dir=cache_dir)

    assert len(res.markdown.strip()) > 200
    assert res.worker_pid is not None and res.worker_pid != os.getpid()
    assert not psutil.pid_exists(res.worker_pid), "Docling worker process must have exited to free RAM"
    assert cache_dir.is_dir()
    for diag in res.diagrams:
        assert (assets / diag.filename).is_file()
```

- [ ] **Step 2: Run `pytest` to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_docling_prep.py -m "not live" -q
```
Expected: FAIL (`ModuleNotFoundError: No module named 'app.prep'`).

- [ ] **Step 3: Implement `app/prep/models.py`, `app/prep/docling_worker.py`, `app/prep/runner.py`, and `app/prep/__init__.py`**

- `backend/app/prep/models.py`: exact Pydantic v2 models listed in **Interfaces**.
- `backend/app/prep/docling_worker.py`:
  - `build_pdf_pipeline_options(ocr_mode, has_tesseract=None)`: builds `PdfPipelineOptions` with `AcceleratorOptions(device=AcceleratorDevice.CPU, num_threads=4)`, `do_table_structure=True`, `generate_picture_images=True`, `images_scale=2.0`, `do_ocr=True`, and OCR options (`RapidOcrOptions(backend="onnxruntime", lang=["iso:en"], mode=OcrMode.DEFAULT)` for `"standard"`; `TesseractCliOcrOptions(lang=["eng", "ara"], mode=OcrMode.FULL_PAGE)` if `has_tesseract` else `RapidOcrOptions(backend="onnxruntime", lang=["iso:ar"], mode=OcrMode.FULL_PAGE)` for `"scanned_arabic"`). Do NOT pass `picture_area_threshold` or `bitmap_area_threshold`.
  - `replace_image_placeholders(markdown, diagram_ids, placeholder="<!-- image -->")`: replaces sequential `<!-- image -->` occurrences 1-to-1 with `<!-- DIAGRAM:{diagram_id} -->` (any remaining diagrams without placeholders get appended under `## Extracted Figures`).
  - `run_worker(input_path, assets_dir, output_json, ocr_mode, cache_dir)`:
    - Configures `docling.datamodel.settings.settings.cache_dir = cache_dir` and `perf.page_batch_size = 2`.
    - Builds `DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pdf_opts), InputFormat.IMAGE: ImageFormatOption(pipeline_options=pdf_opts)})`.
    - Converts `input_path`, iterates `doc.iterate_items()` collecting every `PictureItem` whose `item.get_image(doc)` returns a PIL image: downscales only if `max(img.size) > 1600` (`Image.Resampling.LANCZOS`), saves PNG to `assets_dir / f"fig-{idx:03d}.png"`, records `page_number` (`item.prov[0].page_no` if present) and `NFKC`-normalized `caption_text(doc)`.
    - If `input_path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}` and zero `PictureItem` crops were extracted, converts & saves the uploaded image itself as `assets_dir / "fig-001.png"` so standalone slide/whiteboard photos still undergo Vision grounding.
    - Exports Markdown (`doc.export_to_markdown(image_mode=ImageRefMode.PLACEHOLDER, image_placeholder="<!-- image -->")`), applies `unicodedata.normalize("NFKC", raw_md)`, calls `replace_image_placeholders`, records `worker_pid=os.getpid()` and `peak_rss_mb=round(psutil.Process().memory_info().rss / (1024 * 1024), 1)`, and atomically writes `ExtractionResult.model_dump_json()` to `output_json`.
- `backend/app/prep/runner.py`:
  - Validates `input_path.is_file()` and `input_path.suffix.lower() in SUPPORTED_EXTENSIONS` (raises `ExtractionError`).
  - Fast path for `.md`/`.markdown`: reads UTF-8 (`errors="replace"`), applies `NFKC`, returns `ExtractionResult(markdown=..., diagrams=[], page_count=1, ocr_engine_used="direct_markdown", worker_pid=None, peak_rss_mb=None)`.
  - `build_docling_env(cache_dir, base_env=None)`: sets `CUDA_VISIBLE_DEVICES=""`, `DOCLING_CACHE_DIR`, `HF_HOME`, `HF_HUB_CACHE`, `TORCH_HOME` inside `cache_dir` (and ensures `cache_dir` exists).
  - `extract_document(...)`: creates `assets_dir`, writes worker result to a temp JSON path inside `assets_dir.parent` (removed in `finally`), spawns `[python_executable, "-m", "app.prep.docling_worker", ...]` via `asyncio.create_subprocess_exec` with `cwd=Path(__file__).resolve().parents[2]` (so `app.prep.docling_worker` resolves reliably from any working directory!), `env=build_docling_env(cache_dir)`, `creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0`, waits with `asyncio.wait_for(proc.communicate(), timeout=timeout_s)` (killing proc on timeout!), raises `ExtractionError` with bounded last 600 chars of stderr on non-zero exit, and returns `ExtractionResult.model_validate_json(...)`.

- [ ] **Step 4: Run offline `pytest` to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: All Phase 1 + Task 1 + Task 2 offline tests PASS, exit code `0`.

- [ ] **Step 5: Commit Task 2 (allowlisted files only)**

```powershell
git add backend/app/prep/__init__.py backend/app/prep/models.py backend/app/prep/docling_worker.py backend/app/prep/runner.py backend/tests/test_docling_prep.py
git commit -m "feat(prep): add isolated CPU Docling 2.159.2 extraction subprocess worker"
```

---

### Task 3: Diagram Grounder, Objective Lesson Builder & Prep REST API

**Files:**
- Create: `backend/app/prep/token_budget.py`
- Create: `backend/app/prep/lesson_builder.py`
- Create: `backend/app/api/prep.py`
- Modify: `backend/app/prep/__init__.py`
- Modify: `backend/app/main.py`
- Test: `backend/tests/test_prep_pipeline.py`

**Interfaces:**
- Consumes:
  - From Phase 1: `SettingsStore`, `ProviderRegistry`, `LLMProvider`, `LLMRequest`, `ChatMessage`, `VisionProvider`, `VisionRequest`, `ProviderUnavailableError`, `VisionUnavailableError`, `get_settings_store`, `get_provider_registry` (`backend/app/api/system.py`).
  - From Task 1: `VaultManager`, `VaultNotConfiguredError`, `VaultNotFoundError`, `VaultPathEscapeError`, `DiagramDescription`, `ObjectiveChunk`, `ObjectiveSummary`, `LectureIndex`, `LectureSummary`, `LectureDetail`, `slugify`.
  - From Task 2: `extract_document`, `ExtractionError`, `SUPPORTED_EXTENSIONS`, `MAX_UPLOAD_BYTES`, `ExtractedDiagram`, `ExtractionResult`, `OcrModeChoice`, `VisionModeChoice`, `PrepStage`, `PrepJobStatus`, `ObjectiveUpdateRequest`.
- Produces (consumed by Task 4 & Phases 4–7):
  - `app.prep.token_budget`:
    - `MAX_OBJECTIVE_TOKENS: int = 1200`
    - `estimate_tokens(text: str) -> int`
    - `render_objective_text_for_budget(obj: ObjectiveChunk) -> str`
    - `enforce_objective_token_cap(obj: ObjectiveChunk, max_tokens: int = MAX_OBJECTIVE_TOKENS) -> ObjectiveChunk`
  - `app.prep.lesson_builder`:
    - `strip_think_blocks(text: str) -> str`
    - `async def ground_diagrams(diagrams: list[ExtractedDiagram], assets_dir: Path, vision_provider: VisionProvider | None, *, skip_vision: bool = False) -> tuple[list[DiagramDescription], list[str]]`
    - `inject_diagram_descriptions(markdown: str, diagrams: list[DiagramDescription]) -> str`
    - `async def build_objectives(grounded_markdown: str, *, lecture_title: str, llm_provider: LLMProvider, max_chunk_tokens: int = 2600, max_objective_tokens: int = MAX_OBJECTIVE_TOKENS) -> list[ObjectiveChunk]`
    - `PrepJobManager(settings_store: SettingsStore, provider_registry: ProviderRegistry, *, extractor=extract_document)`: `.start_job(temp_file: Path, source_filename: str, *, ocr_mode: OcrModeChoice = "standard", vision_mode: VisionModeChoice = "auto") -> PrepJobStatus`, `.get_job(job_id: str) -> PrepJobStatus | None`, `async def wait_for_job(job_id: str) -> PrepJobStatus`, `async def aclose() -> None`
  - `app.api.prep`:
    - `router: APIRouter` (prefix `/api`, tags `["prep"]`)
    - `get_prep_job_manager(request: Request) -> PrepJobManager`
    - Endpoints:
      - `POST /api/prep/upload` (HTTP `202` -> `PrepJobStatus`; `400` unconfigured vault / bad extension / empty file; `413` >25 MB)
      - `GET /api/prep/jobs/{job_id}` (HTTP `200` -> `PrepJobStatus`; `404` unknown)
      - `GET /api/lectures` (HTTP `200` -> `list[LectureSummary]`; `400` unconfigured vault)
      - `GET /api/lectures/{slug}` (HTTP `200` -> `LectureDetail`; `404` missing)
      - `GET /api/lectures/{slug}/assets/{filename}` (HTTP `200` -> `FileResponse`; `400` traversal; `404` missing)
      - `GET /api/lectures/{slug}/objectives/{objective_number}` (HTTP `200` -> `ObjectiveChunk`; `404` missing)
      - `PUT /api/lectures/{slug}/objectives/{objective_number}` (HTTP `200` -> `ObjectiveChunk`; `404` missing; `422` if edited objective exceeds `1200` tokens)

- [ ] **Step 1: Write failing tests in `backend/tests/test_prep_pipeline.py`**

Pin Review Focus #1 (asset route traversal), #3 (graceful vision skip, long-doc chunking inside `-c 6144`, `<think>` stripping, `<= 1200` cap, manual edit `422`), and #4 (upload validation & temp-file cleanup on failure), plus `@pytest.mark.live` real-PDF + Obsidian vault E2E test:
```python
import json
from pathlib import Path
import time
import pytest
from fastapi.testclient import TestClient

from app.api import prep as prep_api
from app.api.prep import get_prep_job_manager
from app.api.system import get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings
from app.prep.lesson_builder import PrepJobManager, build_objectives, ground_diagrams
from app.prep.models import ExtractedDiagram, ExtractionResult
from app.prep.token_budget import MAX_OBJECTIVE_TOKENS, estimate_tokens
from app.providers.base import LLMProvider, LLMRequest, LLMResponse, VisionProvider, VisionRequest, VisionResponse
from app.providers.errors import VisionUnavailableError
from app.providers.registry import ProviderRegistry
from app.vault.manager import VaultManager


class FakeLLM(LLMProvider):
    def __init__(self, payloads: list[str] | None = None):
        self.calls: list[LLMRequest] = []
        self._payloads = payloads or []

    @property
    def provider_id(self) -> str:
        return "fake_llm"

    async def complete(self, request: LLMRequest, cancel_event=None) -> LLMResponse:
        self.calls.append(request)
        if self._payloads:
            text = self._payloads[min(len(self.calls) - 1, len(self._payloads) - 1)]
        else:
            text = (
                "<think>planning chunks</think>"
                + json.dumps({
                    "objectives": [
                        {
                            "title": f"Objective {len(self.calls)}A",
                            "source_pages": [1, 2],
                            "concepts_md": "Virtual memory splits addresses into VPN and offset. " * 220,
                            "code_and_equations": ["PA = frame * 4096 + offset"],
                            "diagram_refs": ["fig-001"],
                            "visual_sequence": ["Draw VA box", "Arrow to Page Table"],
                            "quiz_prompt": "Map VA 0x1024 through the page table.",
                            "quiz_rubric": ["Correct VPN", "Correct offset"],
                        },
                        {
                            "title": f"Objective {len(self.calls)}B",
                            "source_pages": [3],
                            "concepts_md": "TLB caches recent VPN-to-frame translations.",
                            "code_and_equations": ["EAT = hit * (t_tlb + t_mem) + (1 - hit) * (t_tlb + 2*t_mem)"],
                            "diagram_refs": [],
                            "visual_sequence": ["Draw TLB lookup before PT"],
                            "quiz_prompt": "Compute EAT for 90% TLB hit rate.",
                            "quiz_rubric": ["Substitutes hit=0.9 cleanly"],
                        },
                        {
                            "title": f"Objective {len(self.calls)}C",
                            "source_pages": [4],
                            "concepts_md": "Multi-level page tables avoid allocating unused PTEs.",
                            "code_and_equations": [],
                            "diagram_refs": [],
                            "visual_sequence": ["Draw 2-level directory -> table"],
                            "quiz_prompt": "Sketch a 2-level page table lookup.",
                            "quiz_rubric": ["Shows outer + inner index"],
                        },
                    ]
                })
            )
        return LLMResponse(text=text, completion_tokens=300, model="fake")

    async def stream(self, request: LLMRequest, cancel_event=None):
        yield  # pragma: no cover


class FailingVision(VisionProvider):
    @property
    def provider_id(self) -> str:
        return "failing_vision"

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        raise VisionUnavailableError("mmproj not loaded")


async def test_prep_pipeline_graceful_vision_skip_long_doc_chunking_and_token_cap(tmp_path: Path):
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")

    diags, warnings = await ground_diagrams(
        [ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=2, caption="Paging HW")],
        assets,
        FailingVision(),
    )
    assert len(diags) == 1
    assert diags[0].status == "vision_skipped"
    assert "mmproj" in diags[0].skip_reason
    assert len(warnings) >= 1

    # Long markdown (>2600 tokens) must split across multiple LLM calls to protect -c 6144
    long_md = "\n\n".join(
        f"## Section {i}\n" + ("Paging maps virtual pages to physical frames efficiently. " * 60)
        for i in range(1, 10)
    )
    assert estimate_tokens(long_md) > 3000

    llm = FakeLLM()
    objs = await build_objectives(long_md, lecture_title="OS-09", llm_provider=llm, max_chunk_tokens=1500)
    assert len(llm.calls) >= 2
    assert all(call.enable_thinking is True for call in llm.calls)
    assert 3 <= len(objs) <= 8
    assert all(1 <= obj.token_count <= MAX_OBJECTIVE_TOKENS for obj in objs)


def test_upload_validation_and_temp_file_cleanup_on_failure(tmp_path: Path, monkeypatch):
    store = SettingsStore(tmp_path / "config.local.json")
    # Unconfigured vault => 400
    store.save(AppSettings(obsidian_vault_path=""))
    reg = ProviderRegistry(store.current)
    seen_temp_paths: list[Path] = []

    async def failing_extractor(input_path: Path, assets_dir: Path, **kw):
        seen_temp_paths.append(input_path)
        raise RuntimeError("boom")

    mgr = PrepJobManager(store, reg, extractor=failing_extractor)
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_unconf = client.post("/api/prep/upload", files={"file": ("lec.pdf", b"%PDF-1.4 hi", "application/pdf")})
            assert r_unconf.status_code == 400

            vault = tmp_path / "vault"
            vault.mkdir()
            store.save(AppSettings(obsidian_vault_path=str(vault)))

            r_ext = client.post("/api/prep/upload", files={"file": ("bad.exe", b"MZ", "application/octet-stream")})
            assert r_ext.status_code == 400

            r_empty = client.post("/api/prep/upload", files={"file": ("empty.pdf", b"", "application/pdf")})
            assert r_empty.status_code == 400

            monkeypatch.setattr(prep_api, "MAX_UPLOAD_BYTES", 16)
            r_big = client.post("/api/prep/upload", files={"file": ("big.pdf", b"x" * 32, "application/pdf")})
            assert r_big.status_code == 413
            monkeypatch.setattr(prep_api, "MAX_UPLOAD_BYTES", 25 * 1024 * 1024)

            r_ok = client.post("/api/prep/upload", files={"file": ("fail.pdf", b"%PDF-1.4 hi", "application/pdf")})
            assert r_ok.status_code == 202
            job_id = r_ok.json()["job_id"]
            status = None
            for _ in range(50):
                status = client.get(f"/api/prep/jobs/{job_id}").json()
                if status["stage"] == "failed":
                    break
                time.sleep(0.01)
            assert status is not None and status["stage"] == "failed"
    finally:
        app.dependency_overrides.clear()

    assert len(seen_temp_paths) == 1
    assert not seen_temp_paths[0].exists()


def test_objective_put_persists_to_vault_and_rejects_over_budget_edit(tmp_path: Path, monkeypatch):
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)
    monkeypatch.setattr(reg, "get_llm", lambda: FakeLLM())
    monkeypatch.setattr(reg, "get_vision", lambda: FailingVision())

    async def fake_extractor(input_path: Path, assets_dir: Path, **kw):
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / "fig-001.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
        return ExtractionResult(
            markdown="# OS Paging\n<!-- DIAGRAM:fig-001 -->\nVirtual memory basics.",
            diagrams=[ExtractedDiagram(diagram_id="fig-001", filename="fig-001.png", page_number=1, caption="Fig 1")],
            page_count=2,
            ocr_engine_used="rapidocr_en",
            worker_pid=1234,
            peak_rss_mb=220.0,
        )

    mgr = PrepJobManager(store, reg, extractor=fake_extractor)
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    app.dependency_overrides[get_prep_job_manager] = lambda: mgr
    try:
        with TestClient(app) as client:
            r_up = client.post("/api/prep/upload", files={"file": ("OS-09.pdf", b"%PDF-1.4 sample", "application/pdf")})
            assert r_up.status_code == 202
            job_id = r_up.json()["job_id"]

            for _ in range(50):
                job = client.get(f"/api/prep/jobs/{job_id}").json()
                if job["stage"] in ("ready", "failed"):
                    break
                time.sleep(0.01)
            assert job["stage"] == "ready", job
            slug = job["lecture_slug"]

            detail = client.get(f"/api/lectures/{slug}").json()
            assert len(detail["objectives"]) == 3
            assert all(o["token_count"] <= MAX_OBJECTIVE_TOKENS for o in detail["objectives"])
            assert detail["diagrams"][0]["status"] == "vision_skipped"

            # Asset route serves valid PNG and rejects traversal
            assert client.get(f"/api/lectures/{slug}/assets/fig-001.png").status_code == 200
            assert client.get(f"/api/lectures/{slug}/assets/..%2F..%2Fsecret.txt").status_code in (400, 404)

            # Valid objective edit persists to Obsidian (exact ObjectiveUpdateRequest fields)
            obj1 = client.get(f"/api/lectures/{slug}/objectives/1").json()
            edit_payload = {
                "title": "Edited Paging Objective",
                "source_pages": obj1["source_pages"],
                "concepts_md": "Clean concise concept summary.",
                "code_and_equations": obj1["code_and_equations"],
                "diagram_refs": obj1["diagram_refs"],
                "visual_sequence": obj1["visual_sequence"],
                "quiz_prompt": obj1["quiz_prompt"],
                "quiz_rubric": obj1["quiz_rubric"],
            }
            r_put = client.put(f"/api/lectures/{slug}/objectives/1", json=edit_payload)
            assert r_put.status_code == 200
            assert VaultManager(vault).read_objective(slug, 1).title == "Edited Paging Objective"

            # Over-budget edit (>1200 tokens) returns HTTP 422
            too_big = dict(edit_payload, concepts_md="overflow token budget text " * 600)
            r_422 = client.put(f"/api/lectures/{slug}/objectives/1", json=too_big)
            assert r_422.status_code == 422
    finally:
        app.dependency_overrides.clear()


def test_asset_route_rejects_path_traversal(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    (vault / "secret.txt").write_text("top-secret", encoding="utf-8")
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    app.dependency_overrides[get_settings_store] = lambda: store
    try:
        with TestClient(app) as client:
            r = client.get("/api/lectures/..%2F/assets/secret.txt")
            assert r.status_code in (400, 404)
    finally:
        app.dependency_overrides.clear()
```

- [ ] **Step 2: Run `pytest` to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_prep_pipeline.py -m "not live" -q
```
Expected: FAIL (`ModuleNotFoundError: No module named 'app.prep.token_budget'`).

- [ ] **Step 3: Implement `token_budget.py`, `lesson_builder.py`, `api/prep.py`, and wire `main.py`**

- `backend/app/prep/token_budget.py`:
  - `MAX_OBJECTIVE_TOKENS = 1200`.
  - `estimate_tokens(text: str) -> int`: returns `0` for whitespace-only; otherwise `max(len(re.findall(r"\w+|[^\w\s]", text)), math.ceil(len(text) / 3.5))` (conservative across English, code, LaTeX, and Arabic with zero external downloads).
  - `render_objective_text_for_budget(obj: ObjectiveChunk) -> str`: joins title, concepts_md, code_and_equations, visual_sequence, quiz_prompt, and quiz_rubric.
  - `enforce_objective_token_cap(obj: ObjectiveChunk, max_tokens: int = MAX_OBJECTIVE_TOKENS) -> ObjectiveChunk`: computes `token_count`; if `<= max_tokens`, returns copy with exact `token_count`; otherwise trims `concepts_md` (and if still over, trims `code_and_equations` / `visual_sequence` while preserving `title`, `quiz_prompt`, `quiz_rubric`) until `estimate_tokens(...) <= max_tokens`.
- `backend/app/prep/lesson_builder.py`:
  - `strip_think_blocks(text: str) -> str`: strips `<think>...</think>` blocks (case-insensitive, DOTALL) and outer markdown code fences before JSON extraction.
  - `ground_diagrams(...)`: if `skip_vision` or `vision_provider is None`, marks every diagram `status="vision_skipped"` with clear `skip_reason`; otherwise calls `vision_provider.describe_image(VisionRequest(image_png=png_bytes, prompt=..., max_tokens=350, temperature=0.1))` sequentially (protects CPU/VRAM!), parsing optional JSON (`summary`, `components`, `relationships`, `labels`) or falling back to clean prose `summary`. On `VisionUnavailableError`, degrades that diagram to `status="vision_skipped"`, records a single clear warning, and skips redundant retries on subsequent diagrams for the same unavailable provider!
  - `inject_diagram_descriptions(markdown, diagrams)`: replaces `<!-- DIAGRAM:fig-XXX -->` with compact Markdown blocks (`> [Diagram fig-XXX (p. N)]: <summary> | Components: ... | Relations: ...`).
  - `build_objectives(grounded_markdown, *, lecture_title, llm_provider, max_chunk_tokens=2600, max_objective_tokens=1200)`:
    - Splits `grounded_markdown` along Markdown headings / paragraph breaks into chunks each `<= max_chunk_tokens` so `llama-server` (`-c 6144`) NEVER overflows.
    - Calls `llm_provider.complete(LLMRequest(messages=[...], max_tokens=2048, temperature=0.2, enable_thinking=True, response_format={"type": "json_object"}))` per chunk (retrying once on JSON parse error; if 2nd attempt still unparseable, raises `ProviderUnavailableError` with clean detail).
    - Normalizes combined objective list to `3..8` objectives (if >8, keeps/merges cleanly into 8; numbers sequentially `1..N`, assigns unique `slugify(title)`), and runs `enforce_objective_token_cap(obj, max_objective_tokens)` on every objective!
  - `PrepJobManager`: stores active/completed `PrepJobStatus` in memory (capped dict), launches `asyncio.Task` per upload running `extracting (0.15)` -> `describing_diagrams (0.45)` -> `building_objectives (0.75)` -> `ready (1.0)` (or `failed` with sanitized error), always deletes `temp_file` in `finally`, and resolves `vision_mode` (`"skip"` -> `skip_vision=True`; `"auto"` -> `registry.get_vision()`; `"local_llama_vision"` -> local vision using settings; other explicit modes -> configured provider or `VisionUnavailableError` degraded cleanly).
- `backend/app/api/prep.py` (follow `fastapi` skill: `Annotated` dependencies, explicit return models):
  - `POST /api/prep/upload`: checks vault configured & valid (`VaultManager` -> `400` on `VaultNotConfiguredError`), validates filename extension in `SUPPORTED_EXTENSIONS` (`400`), streams upload into a temp file enforcing `MAX_UPLOAD_BYTES` (`413` if exceeded, deleting partial file) and non-empty (`400`), starts `PrepJobManager.start_job(...)`, returns `202` `PrepJobStatus`.
  - `GET /api/prep/jobs/{job_id}`, `GET /api/lectures`, `GET /api/lectures/{slug}`, `GET /api/lectures/{slug}/assets/{filename}` (validates via `VaultManager.resolve_lecture_asset` returning `400` on `VaultPathEscapeError`, `404` if missing), `GET /api/lectures/{slug}/objectives/{objective_number}`, `PUT /api/lectures/{slug}/objectives/{objective_number}` (recomputes `token_count`, returns `422` if `> 1200`, else persists via `VaultManager.write_objective`).
- Update `backend/app/main.py`: attach `app.state.prep_job_manager = PrepJobManager(store, app.state.provider_registry)`, include `prep_router`, and call `await app.state.prep_job_manager.aclose()` in lifespan `finally`.
- Also add a `@pytest.mark.live` E2E test in `backend/tests/test_prep_pipeline.py` that runs `extract_document` on `D:\projects\local-ai-tutor\docs\lecs-test\Lab 9 - Greedy Algorithms.pdf` (caching under `D:\ai-cache\docling`), runs `PrepJobManager` into `C:\local-ai\Memory\Memory` (using live `llama-server` if reachable on `:8081` or a deterministic offline LLM stub if stopped, explicitly noted), asserts `index.md` + `obj-*.md` (`<= 1200` tokens) exist under `C:\local-ai\Memory\Memory\AI-Tutor\lectures\` while `.obsidian/` and `_agent/` remain untouched, and cleans up the synthetic live-test lecture directory in `finally`!

- [ ] **Step 4: Run offline `pytest` to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: All Phase 1 + Tasks 1–3 offline tests PASS, exit code `0`.

- [ ] **Step 5: Commit Task 3 (allowlisted files only)**

```powershell
git add backend/app/prep/__init__.py backend/app/prep/token_budget.py backend/app/prep/lesson_builder.py backend/app/api/prep.py backend/app/main.py backend/tests/test_prep_pipeline.py
git commit -m "feat(prep): add diagram grounder, chunked objective builder, and prep REST API"
```

---

### Task 4: Frontend Lecture Prep & Sanity Preview UI (`PrepView`, `ObjectiveEditor` & Top Bar Toggle)

**Files:**
- Modify: `frontend/src/types/system.ts` (add `ProviderSettings` and `AppSettings` interfaces)
- Modify: `frontend/src/api/system.ts` (add `fetchSettings`, `saveSettings`)
- Create: `frontend/src/types/prep.ts`
- Create: `frontend/src/api/prep.ts`
- Create: `frontend/src/state/prepStore.ts`
- Create: `frontend/src/components/ObjectiveEditor.tsx`
- Create: `frontend/src/components/PrepView.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/components/PrepView.test.tsx`

**Interfaces:**
- Consumes:
  - From Task 3 backend: `POST /api/prep/upload`, `GET /api/prep/jobs/{job_id}`, `GET /api/lectures`, `GET /api/lectures/{slug}`, `GET /api/lectures/{slug}/assets/{filename}`, `PUT /api/lectures/{slug}/objectives/{n}`, plus Phase 1's `GET /api/settings`, `PUT /api/settings`, `GET /api/health`.
  - From Phase 1 frontend: `useSystemStore` (`frontend/src/state/systemStore.ts`), `ExcalidrawBoard` (`frontend/src/whiteboard/ExcalidrawBoard.tsx`), CSS tokens (`frontend/src/styles/tokens.css`), and **Reference A**.
- Produces (consumed by Phases 3–7):
  - `frontend/src/types/prep.ts`: `OcrModeChoice`, `VisionModeChoice`, `PrepStage`, `PrepJobStatus`, `DiagramDescription`, `ObjectiveSummary`, `ObjectiveChunk`, `LectureIndex`, `LectureSummary`, `LectureDetail`, `ObjectiveUpdateRequest`, `ActiveLesson` (`{ slug: string; title: string; language: "en" | "ar-EG" }`).
  - `frontend/src/api/prep.ts`: `uploadLecture(file, opts)`, `fetchPrepJob(jobId, signal?)`, `fetchLectures(signal?)`, `fetchLectureDetail(slug, signal?)`, `updateObjective(slug, objectiveNumber, payload)`, `lectureAssetUrl(slug, filename)`.
  - `frontend/src/state/prepStore.ts`: `usePrepStore` (`activeView: "whiteboard" | "prep"`, `lectures`, `selectedLecture`, `activeJob`, `activeLesson`, `loadingLectures`, `uploading`, `error`, `setActiveView`, `loadLectures`, `selectLecture`, `startUpload`, `stopPolling`, `saveObjectiveEdit`, `startLesson`).
  - `frontend/src/components/ObjectiveEditor.tsx` & `frontend/src/components/PrepView.tsx`.

- [ ] **Step 1: Write failing Vitest tests in `frontend/src/components/PrepView.test.tsx`**

Pin Review Focus #5 (inline Vault setup bar when unconfigured, drag/file upload -> 4-stage progress -> warning banner -> sanity preview, inline objective edit save + 422 budget error, polling cleanup on unmount, and Start Lesson -> Whiteboard handoff):
- `test("shows inline Obsidian vault setup bar when vault is unconfigured and saves via PUT /api/settings")`: sets `useSystemStore` with `obsidian_vault.status = "unconfigured"`, renders `<PrepView />`, types `C:\local-ai\Memory\Memory`, clicks `Save Vault Path`, asserts `GET /api/settings` + `PUT /api/settings` called with updated `obsidian_vault_path` and `refreshHealth()` invoked.
- `test("uploads a PDF with OCR/Vision options, tracks 4-stage progress, shows vision_skipped warning, and loads lecture preview")`: mocks `uploadLecture` (returns `stage: "extracting"`), `fetchPrepJob` (returns `"building_objectives"` then `"ready"` with `warnings: ["Vision skipped"]`), and `fetchLectureDetail` (returns 1 objective + 1 `vision_skipped` diagram), asserts progress steps, warning banner, and objective card render.
- `test("edits and persists Objective 1 inline and surfaces 422 token-cap errors")`: opens inline `Edit`, updates title & concepts, clicks `Save Changes`, asserts `PUT /api/lectures/{slug}/objectives/1` called and updated title displayed; then mocks a `422` response and asserts inline error text renders without discarding edit inputs.
- `test("stops polling on unmount and transitions to Whiteboard on Start Lesson (English / Egyptian Arabic)")`: starts an in-progress job, unmounts `<PrepView />`, advances timers, and confirms zero extra `fetchPrepJob` calls after unmount; on a loaded lecture, clicks `Start Lesson (Egyptian Arabic)` and asserts `usePrepStore.getState().activeLesson` has `{ slug, language: "ar-EG" }` and `activeView === "whiteboard"`.

- [ ] **Step 2: Run `vitest` to verify RED**

Run:
```powershell
Set-Location frontend; npx vitest run src/components/PrepView.test.tsx --reporter=dot
```
Expected: FAIL (missing `PrepView` / `prepStore` modules).

- [ ] **Step 3: Implement `types/prep.ts`, `api/prep.ts`, `api/system.ts` additions, `state/prepStore.ts`, `ObjectiveEditor.tsx`, `PrepView.tsx`, and `App.tsx` view toggle**

- Follow **Reference A** exactly for styling, tokens, and Top Bar layout.
- In `frontend/src/state/prepStore.ts`:
  - `activeView` MUST default to `"whiteboard"` (guarantees Phase 1 `ExcalidrawBoard.test.tsx` passes untouched!).
  - Track polling timer ID + `AbortController` in module/store scope; `stopPolling()` clears timer and aborts in-flight poll immediately. `PrepView` calls `stopPolling()` in its `useEffect` cleanup on unmount.
  - `loadLectures()` is triggered inside `PrepView`'s `useEffect` when `health?.obsidian_vault.status === "valid"` (NEVER inside `App.tsx` on initial Whiteboard mount!).
- In `frontend/src/api/prep.ts`: parse FastAPI `detail` strings from non-OK JSON responses so HTTP `400` / `413` / `422` errors surface exact server messages (e.g., `"Objective exceeds 1200-token budget"`).
- In `frontend/src/components/ObjectiveEditor.tsx`: render expandable objective card with `token_count / 1200 tok` badge, monospace `dir="ltr"` code/equations, diagram thumbnails (`lectureAssetUrl(slug, d.filename)`) + `vision_skipped` badge, visual teaching sequence, quiz prompt/rubric, and inline `Edit` / `Save Changes` / `Cancel` controls.
- In `frontend/src/App.tsx`: add compact `Whiteboard` | `Prep Lecture` switcher buttons in Top Bar, display active lesson pill (`<title> · <EN|ar-EG>`) when `activeLesson` is set, and conditionally render `<ExcalidrawBoard />` vs `<PrepView />`.

- [ ] **Step 4: Run full Vitest suite and TypeScript/Vite production build to verify GREEN**

Run:
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: All Phase 1 (`system.test.ts`, `ExcalidrawBoard.test.tsx`) + Phase 2 (`PrepView.test.tsx`) tests PASS and `tsc -b && vite build` exits `0`.

- [ ] **Step 5: Commit Task 4 (allowlisted files only)**

```powershell
git add frontend/src/types/system.ts frontend/src/api/system.ts frontend/src/types/prep.ts frontend/src/api/prep.ts frontend/src/state/prepStore.ts frontend/src/components/ObjectiveEditor.tsx frontend/src/components/PrepView.tsx frontend/src/components/PrepView.test.tsx frontend/src/App.tsx
git commit -m "feat(frontend): add PrepView lecture upload, objective editor, and top bar switcher"
```
