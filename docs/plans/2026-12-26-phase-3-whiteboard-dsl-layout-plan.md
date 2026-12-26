# Phase 3 — Whiteboard Command DSL & Deterministic Layout Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended & chosen below; do NOT load `executing-plans`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Promote the Phase 0 Whiteboard Command DSL into production backend/frontend contracts with resilient partial-action sanitization, build a zero-overlap deterministic Excalidraw 0.18.1 layout engine with dual equation rendering (`unicode` default + persistent lazy-loaded `mathjax-full` `svg` toggle), add O(N) semantic pointer tracking + `<300`-token board summaries + `.excalidraw` Obsidian Vault persistence (`/api/boards`), and expose a Phase 3 Whiteboard Sandbox UI preserving all Phase 1/2 tests.

**Architecture:** Four independently testable slices building directly on Phase 1's Excalidraw/FastAPI shell and Phase 2's `VaultManager`: (1) backend strict + resilient-sanitizing DSL contract (`app/models/dsl.py`), `equation_render_mode` setting persistence (`AppSettings` + `HealthResponse`), and thin `/api/boards` REST routes backed by `VaultManager.write_board`/`read_board`; (2) frontend mirrored DSL types, Excalidraw dark-filter pre-inverted semantic palette, and dual synchronous-Unicode / lazy-`mathjax-full`-SVG equation renderer with automatic malformed-TeX fallback; (3) pure-TS incremental zone-grid `WhiteboardLayoutEngine` supporting all 8 DSL actions (`>= 32px` non-overlap guarantee, per-cell table IDs, edge-midpoint arrows, `replace_simplified` archive, branch snapshot stack, viewport-gated `scrollToContent`); and (4) semantic `pointerTracker` (shapes, table cells, arrow segments) + `<300`-token `getVisibleBoardSummary()`, `.excalidraw` `sceneSerializer`, pointer HUD pill, and interactive 3-CS-topic Whiteboard Sandbox.

**Tech Stack:**
- **Backend:** Python 3.12.16 (`D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`, `uv`), `fastapi==0.168.5`, `pydantic==2.14.4`, `pytest==9.2.0` (zero new Python dependencies required).
- **Frontend:** Vite 8 + React 18.3 + TypeScript (`strict`, `moduleResolution: "bundler"`) + `@excalidraw/excalidraw@^0.18.1` + Zustand 5 + Lucide React + Vitest 5 + Testing Library + **1 new lazy-loaded npm dependency:** `mathjax-full@3.2.2` (loaded ONLY via dynamic `import()` when `equation_render_mode === "svg"`).

**Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md` (Master Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`; UI Spec: `DESIGN.md`; Guardrails: `AGENTS.md`)

---

## Execution Mode & Executor Skills

### Chosen Execution Method: **`subagent-driven-development`**
- **Why SDD over Native (`executing-plans`) for Phase 3:**
  1. **Four cross-stack, contract-heavy tasks** (Python DSL sanitizer + FastAPI boards API, TS dual equation renderer with lazy `mathjax-full`, geometric incremental `LayoutEngine`, and pointer/serializer/sandbox UI) benefit from fresh per-task context windows.
  2. **High downstream blast radius:** Phases 4 (Live Beats & Branching), 5 (Voice Barge-In & Pointer Context), and 6 (Whiteboard Quiz) consume Phase 3's exact DSL schemas, `LayoutEngine` branch stack, `pointerTracker`, `<300`-token board summary, and `.excalidraw` serializer; per-task spec+quality review gates catch geometry, dark-theme color inversion, or sanitizer bugs before downstream phases build on them.
  3. **Native Windows PowerShell 5.1 tooling:** `subagent-driven-development/scripts/` ships native `.ps1` scripts (`sdd-workspace.ps1`, `task-brief.ps1`, `review-package.ps1`), while `executing-plans/scripts/` is POSIX bash-only.

### Coordinator vs. Per-Task Subagent Skills (Strict Scoping — Never Preload Subagent-Only Skills in Coordinator)

| Role | Timing | Skills (Exact Paths) | Cap / Rationale |
|---|---|---|---|
| **Coordinator** (Main Executor Session) | **Preload (2)** | `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | Governs SDD loop, ledger, brief/review packaging, and context hygiene (`plugin:rtk` rule is already active). |
| **Coordinator** | **On-Demand (3)** | `C:\Users\Ahmed\.gemini\config\skills\using-git-worktrees\SKILL.md` (Bootstrap)<br>`C:\Users\Ahmed\.gemini\config\skills\verification-before-completion\SKILL.md` (Final gate)<br>`C:\Users\Ahmed\.gemini\config\skills\finishing-a-development-branch\SKILL.md` (Finish) | Load ONLY at each lifecycle phase. NEVER preload `fastapi`, `test-driven-development`, `ponytail`, `executing-plans`, `brainstorming`, `writing-plans`, `prompt-master`, `interface-design`, `ui-ux-pro-max`, or `design-system` in coordinator context. |
| **Task 1 Implementer** (Backend DSL, Sanitizer, Setting & `/api/boards`) | **Brief (4)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`D:\projects\local-ai-tutor\.agents\skills\fastapi\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Adds Pydantic v2 DSL/sanitizer models, `AppSettings` field, and FastAPI `/api/boards` router. |
| **Task 2 Implementer** (Frontend DSL Types, Palette & Dual Equation Renderer) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure TypeScript contracts, pre-inverted hex palette, and lazy `mathjax-full@3.2.2` SVG renderer. |
| **Task 3 Implementer** (Deterministic `LayoutEngine` & 3-CS-Topic Tests) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | Pure TypeScript incremental zone-grid geometry, collision avoidance, and branch/redraw stack. |
| **Task 4 Implementer** (`pointerTracker`, `sceneSerializer`, HUD & Sandbox UI) | **Brief (3)** | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md`<br>`C:\Users\Ahmed\.agents\skills\ponytail\SKILL.md` | `DESIGN.md` §2/§5/§6 tokens and sandbox anatomy are baked into `Reference A`; do NOT load `interface-design`, `ui-ux-pro-max`, or `design-system`. |
| **All Subagents** | **On-Demand Only** | `C:\Users\Ahmed\.gemini\config\skills\systematic-debugging\SKILL.md` | Load ONLY after 2 unexpected test/build failures. |
| **Per-Task & Final Reviewers** | **Brief (1)** | `C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | SDD reviewer templates already carry the spec + quality rubric. |

### Recommended Antigravity Model & Effort Tiering (Coordinator MUST Specify `Model` Explicitly)

| Seat | Antigravity Model & Effort | Rationale |
|---|---|---|
| **Orchestrator / Coordinator (Outer SDD Session)** | **`Gemini Neon (Medium)`** *(budget alt: `Gemini Helium (High)`)* | Plan locks every signature, color hex, and test; orchestrator manages briefs, ledger, reviews, and rulings. Do NOT select `Orchestrator (Neon)` as outer SDD session (redundant nested orchestration). |
| **Task 1 Implementer** (Backend DSL, Sanitizer & `/api/boards`) | **`Gemini Neon (Medium)`** | Stateful partial-action sanitizer (`canvas_stack`, table clamping, partial drops) + FastAPI router. |
| **Task 2 Implementer** (Types, Palette & Dual Equation Renderer) | **`Gemini Neon (Medium)`** | Dynamic `mathjax-full@3.2.2` `liteAdaptor` SVG bundling + LaTeX→Unicode fallback without Vite polyfills. |
| **Task 3 Implementer** (Deterministic `LayoutEngine`) | **`Gemini Neon (High)`** | Highest algorithmic density: zone grid, ≥32px AABB collision nudging, per-cell table geometry, edge-midpoint arrows, `replace_simplified` archive, branch stack. |
| **Task 4 Implementer** (`pointerTracker`, `sceneSerializer` & Sandbox UI) | **`Gemini Neon (Medium)`** | O(N) shape/cell/arrow hit-testing, `<300`-token summary budget, `.excalidraw` restore, UI integration with zero Phase 1/2 regressions. |
| **Per-Task Reviewers** | **`Gemini Helium (High)`** *(Tasks 1, 2, 4)* / **`Gemini Neon (Medium)`** *(Task 3)* | Scales review rigor to Task 3's geometric state complexity. |
| **Fix-Loop Escalation (Rounds 4–5 only)** | **`Gemini Neon (High)`** | Only if an implementer stalls past round 3. |
| **Final Whole-Branch Reviewer** | **`Gemini Neon (High)`** *(or `Gemini Neon (XHigh)`)* | One fresh flagship review checking all 5 `Review Focus` invariants and cross-task contracts. |
| **Live Browser Verification** | `browser` subagent on **`flash`** | Verifies `http://localhost:5173` CS demo beats, `Unicode | SVG` toggle, pointer HUD pill, and Save Board. |

---

## Global Constraints

- **Python interpreter & zero new Python packages:** Always run `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` (Python 3.12.16, CPU-only `torch`). NEVER use system Python 3.14, NEVER install CUDA PyTorch, and install ZERO new Python packages in Phase 3.
- **Single new frontend dependency (lazy-loaded):** Install ONLY `mathjax-full@3.2.2` in `frontend/package.json`. NEVER import `mathjax-full` statically at module top level in `layoutEngine.ts`, `equationRenderer.ts`, `ExcalidrawBoard.tsx`, or `App.tsx`; it MUST ONLY be dynamically imported inside `equationRenderer.ts` when `equation_render_mode === "svg"`.
- **Whiteboard Command DSL Only:** Strict backend `TutorTurn` schema (`extra="forbid"`) MUST reject raw Excalidraw coordinates (`x`, `y`, `width`, `height`) and produce a non-recursive JSON Schema compatible with `llama-server`. Resilient `sanitize_tutor_turn` MUST recover valid actions (and keep speech-only beats) without crashing live turns.
- **Excalidraw Integration Guardrails:** Keep `@excalidraw/excalidraw/index.css` imported in `ExcalidrawBoard.tsx`; ALWAYS call `convertToExcalidrawElements(..., { regenerateIds: false })`; ALWAYS attach `customData: { semanticId, label, kind }` (plus optional `tableId`, `rowIndex`, `colIndex` for table cells) to every generated container, image, arrow, and bound text element.
- **Obsidian Vault strict isolation:** Board persistence routes (`/api/boards`) MUST write/read ONLY through `VaultManager.write_board` / `VaultManager.read_board` inside `<Vault>/AI-Tutor/boards/*.excalidraw` and NEVER touch `.obsidian/`, `_agent/`, or sibling folders.
- **Zero regressions & secret safety:** All 37 offline Phase 1/2 backend tests and 11 Phase 1/2 frontend tests MUST stay green. `App.tsx` MUST still default to `"whiteboard"`, keep `Test Draw`, and issue **only 1** initial mount `fetch` (`/api/health`). NEVER commit `backend/config.local.json`, `backend/.venv/`, `frontend/node_modules/`, `docs/lecs-test/`, `.agents/`, or `.serena/`. Always use explicit allowlisted `git add <files>`.

---

## Host & Runtime Gotchas

- **Windows PowerShell 5.1:** Use `;` (NOT `&&` or `||`) and check `$LASTEXITCODE`. Use native SDD `.ps1` scripts under `C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\`.
- **Worktree gitignored directories:** `.worktrees\phase-3-whiteboard` will NOT have `backend\.venv` or `frontend\node_modules`. Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` for backend commands, and install `frontend/node_modules` inside the worktree via `npm --prefix frontend ci --silent` (before adding `mathjax-full@3.2.2`).
- **Excalidraw 0.18.1 Dark-Theme Dual-Filter Rule (Verified in `dist/prod/index.css` & `chunk-K2UTITRG.js`):**
  - `.excalidraw.theme--dark` applies `--theme-filter: invert(93%) hue-rotate(180deg)` to the canvas, so **vector shapes** (`rectangle`, `ellipse`, `diamond`, `arrow`, `text`) MUST use the **pre-inverted logical hexes** in `Reference A` (e.g., `#0C3F83` stroke / `#D6E4F3` fill renders as `#95C1FC` / `#202C39`, matching `DESIGN.md` §2 AND remaining legible in Obsidian light mode).
  - By contrast, Excalidraw's renderer pre-applies `invert(93%) hue-rotate(180deg)` to **`type: "image"`** elements so embedded images cancel out the dark canvas filter and keep their literal RGB pixels. Therefore `equationSvg.ts` MUST embed **direct dark-mode hexes** (`#1E1B2E` card fill, `#C084FC` card border, `#E6EDF3` math glyphs) inside the generated SVG!
- **Excalidraw 0.18.1 APIs (Verified in `dist/types/excalidraw/`):**
  - `Excalidraw` exports `convertToExcalidrawElements`, `serializeAsJSON`, `restore`, `FONT_FAMILY` (`FONT_FAMILY.Cascadia` for monospace code & Unicode equations), `getVisibleSceneBounds`.
  - `ExcalidrawImperativeAPI` exposes `getSceneElements()`, `getAppState()`, `getFiles()`, `updateScene(...)`, `addFiles(data: BinaryFileData[])`, `scrollToContent(target, opts)`.
  - `Excalidraw` props: `onPointerUpdate={({ pointer: { x, y } }) => ...}` delivers **scene coordinates** directly; `onChange={(elements, appState, files) => ...}` exposes `appState.selectedElementIds`.
- **`mathjax-full@3.2.2` in Vite 8 + Vitest jsdom (Zero Node Polyfills):**
  - Import paths: `mathjax-full/js/mathjax.js`, `mathjax-full/js/input/tex.js`, `mathjax-full/js/output/svg.js`, `mathjax-full/js/adaptors/liteAdaptor.js`, `mathjax-full/js/handlers/html.js`, `mathjax-full/js/input/tex/base/BaseConfiguration.js`, `mathjax-full/js/input/tex/ams/AmsConfiguration.js`.
  - Use `liteAdaptor()` (works identically in browser AND jsdom tests without DOM mutations!), `new TeX({ packages: ["base", "ams"] })`, and `new SVG({ fontCache: "local" })` (bundles `<path>` glyphs inline so the SVG data URL is 100% self-contained with zero external fonts).
  - Encode SVG to base64 using browser-safe UTF-8 `btoa` (`const bytes = new TextEncoder().encode(svg); ...`) — NEVER use Node `Buffer` or deprecated `unescape()`.
  - `mathjax-full@3.2.2` ships built-in `.d.ts` files alongside `js/*.js`; no `@types/mathjax-full` package exists or is needed.
- **Backward compatibility with Phase 1/2 TypeScript test fixtures:** `frontend/src/api/system.test.ts`, `frontend/src/whiteboard/ExcalidrawBoard.test.tsx`, and `frontend/src/components/PrepView.test.tsx` construct literal `AppSettings` and `HealthResponse` objects without `equation_render_mode`. Typing `equation_render_mode?: EquationRenderMode` as optional in `frontend/src/types/system.ts` (defaulting via `?? "unicode"`) keeps all 11 existing frontend tests green with zero fixture churn.
- **Existing `ExcalidrawBoard.test.tsx` mock:** Mocks `@excalidraw/excalidraw` with `{ convertToExcalidrawElements, Excalidraw }` only. Any new imports from `@excalidraw/excalidraw` (such as `FONT_FAMILY`, `serializeAsJSON`, `restore`, `getVisibleSceneBounds`) MUST either live in modules with defensive fallbacks when undefined under partial mocks or be guarded safely in `ExcalidrawBoard.tsx` / `sceneSerializer.ts` so `ExcalidrawBoard.test.tsx` passes unmodified!

---

## Review Focus

1. **Resilient partial-action sanitization & multi-turn canvas ID continuity:** `sanitize_tutor_turn` MUST honor pre-existing `existing_ids` and `branch_depth`, strip/recover from stray raw coordinates (`x`/`y`/`width`/`height`) or drop only the broken action with structured `warnings[]`, clamp ragged `add_table` rows and out-of-bounds `highlight_cells`, keep valid actions and speech-only beats alive, and strip `<think>` leaks → pinned in **Task 1** (`test_sanitize_tutor_turn_partial_recovery_and_existing_canvas_ids`).
2. **Dual equation rendering isolation & malformed-LaTeX fallback:** Default `"unicode"` mode MUST execute synchronously without dynamically importing `mathjax-full`; `"svg"` mode MUST lazily render a self-contained base64 `image/svg+xml` `BinaryFileData` using direct dark-mode colors (`#1E1B2E`/`#C084FC`/`#E6EDF3`) and MUST fall back cleanly to `"unicode"` (never throwing) on invalid TeX or loader failure → pinned in **Task 2** (`equationRenderer.test.ts`).
3. **Zero-overlap layout, `replace_simplified` archiving, branch restoration & viewport-gated scrolling:** Multi-beat CS layouts (OS Paging, AVL RL Rotation, RISC Pipeline, plus 8+ unzoned auto-flow nodes) MUST maintain `>= 32px` non-overlapping bounding boxes on active nodes, archive old elements on `replace_simplified`, freeze/restore Main Canvas verbatim across `open_branch`/`close_branch`, and skip `scrollToContent` when new elements already fit within the current viewport → pinned in **Task 3** (`layoutEngine.test.ts`).
4. **Specific semantic hit-testing (table cells + arrows + deleted exclusion) & strict `<300`-token board summary:** `hitTestPointer` MUST prefer the innermost matching semantic element (table cell over outer bounds), detect arrow segments within `<= 10px`, and ignore `isDeleted: true` elements; `getVisibleBoardSummary()` MUST exclude deleted elements and stay strictly `< 300` tokens even on a dense 40-element board → pinned in **Task 4** (`pointerTracker.test.ts`).
5. **Obsidian `.excalidraw` persistence security, `customData`/SVG round-trip & zero Phase 1/2 regression:** `POST/GET /api/boards/{filename}` MUST reject path traversal (`..`, slashes, colons) and invalid non-Excalidraw payloads with HTTP `400`/`422`, round-trip `.excalidraw` JSON preserving `customData` + SVG `files`, and `App.tsx` MUST preserve default `"whiteboard"` view, `Test Draw`, and 1 initial mount fetch → pinned in **Task 1** (`test_boards_api_roundtrip_and_security`) and **Task 4** (`sceneSerializer.test.ts`, `ExcalidrawBoard.test.tsx`).

---

## File Structure

| File | Task | Responsibility |
|---|---|---|
| `backend/app/models/dsl.py` | 1 | Production Pydantic v2 Whiteboard DSL schemas (`TutorTurn`, `Beat`, 8 actions), `DSL_SYSTEM_PROMPT`, `get_tutor_turn_json_schema()`, strict validator, JSON repair, and partial-action `sanitize_tutor_turn()`. |
| `backend/app/models/settings.py` | 1 | Add `EquationRenderMode = Literal["unicode", "svg"]` and `equation_render_mode: EquationRenderMode = "unicode"` to `AppSettings` and `HealthResponse`. |
| `backend/app/api/system.py` | 1 | Include `equation_render_mode=settings.equation_render_mode` in `GET /api/health` response. |
| `backend/app/api/boards.py` | 1 | Thin FastAPI routes (`GET /api/boards`, `POST /api/boards/{filename}`, `GET /api/boards/{filename}`) backed by `VaultManager.write_board` / `read_board`. |
| `backend/app/main.py` | 1 | Register `boards_router` on FastAPI `app`. |
| `backend/tests/test_dsl_and_boards.py` | 1 | Offline unit + API tests for strict schema, partial-action sanitizer, multi-turn `existing_ids`, `equation_render_mode` persistence, and `/api/boards` security & round-trip. |
| `frontend/package.json` | Bootstrap / 2 | Add pinned `mathjax-full@3.2.2` dependency. |
| `frontend/src/types/system.ts` | 2 | Add `EquationRenderMode` and optional `equation_render_mode?: EquationRenderMode` on `AppSettings` and `HealthResponse`. |
| `frontend/src/types/dsl.ts` | 2 | Exact TypeScript mirror of `backend/app/models/dsl.py` + shared `SemanticCustomData`. |
| `frontend/src/whiteboard/themePalette.ts` | 2 | Verified pre-inverted logical hex palette for Excalidraw dark-filter vector shapes + direct dark hexes for embedded SVG equations. |
| `frontend/src/whiteboard/equationSvg.ts` | 2 | Lazy-loaded `mathjax-full@3.2.2` (`liteAdaptor`, `base`+`ams`, `fontCache: "local"`) TeX → self-contained SVG card data URL generator. |
| `frontend/src/whiteboard/equationRenderer.ts` | 2 | Synchronous LaTeX→Unicode formatter (default) + async `renderEquation()` dispatching `"unicode"` vs. lazy `"svg"` with graceful malformed-TeX fallback. |
| `frontend/src/whiteboard/equationRenderer.test.ts` | 2 | Vitest suite verifying Unicode formatting, zero MathJax load in `"unicode"` mode, real MathJax SVG card output in `"svg"` mode, and fallback on invalid TeX. |
| `frontend/src/whiteboard/semanticElements.ts` | 3 | Shared `convertSemanticSkeletons()` calling `convertToExcalidrawElements(..., { regenerateIds: false })` and propagating `customData` to containers and bound text. |
| `frontend/src/whiteboard/layoutEngine.ts` | 3 | Stateful `WhiteboardLayoutEngine` implementing zone-grid packing (`>= 32px` gap + AABB nudging), all 8 DSL actions, per-cell semantic table IDs, edge-midpoint arrows, `replace_simplified` archive, branch snapshot stack, and viewport-gated `scrollToContent`. |
| `frontend/src/whiteboard/layoutEngine.test.ts` | 3 | Vitest suite proving zero overlap across OS Paging, AVL RL Rotation, RISC Pipeline, and 8+ unzoned nodes, plus highlight/annotate/branch/redraw/SVG-equation/viewport-scroll checks. |
| `frontend/src/whiteboard/pointerTracker.ts` | 4 | O(N) `hitTestPointer` (shapes, table cells, arrow segments), `getSelectedSemanticElement`, and `<300`-token `getVisibleBoardSummary()`. |
| `frontend/src/whiteboard/sceneSerializer.ts` | 4 | `.excalidraw` JSON v2 serializer/restorer preserving `customData` and SVG `files`. |
| `frontend/src/api/boards.ts` | 4 | Typed fetch client for `GET /api/boards`, `POST /api/boards/{filename}`, `GET /api/boards/{filename}`. |
| `frontend/src/whiteboard/mockLessons.ts` | 4 | Three multi-beat CS demo `TutorTurn` fixtures (`os_paging`, `avl_rl_rotation`, `risc_pipeline`) exercising all 8 actions + code + equations. |
| `frontend/src/whiteboard/ExcalidrawBoard.tsx` | 4 | Re-export `convertSemanticSkeletons`, wire `onPointerUpdate` + `onChange` selection tracking, render bottom-left `Pointing at:` HUD pill. |
| `frontend/src/App.tsx` | 4 | Add compact Phase 3 Whiteboard Sandbox toolbar (demo picker, Next Beat, Reset, `Unicode | SVG` persistent toggle, Save Board to Obsidian + JSON fallback, branch pill) while preserving `Test Draw` and single initial `/api/health` fetch. |
| `frontend/src/whiteboard/pointerTracker.test.ts` | 4 | Vitest tests for cell/arrow/deleted hit-testing, selection precedence, and `<300`-token summary cap on dense boards. |
| `frontend/src/whiteboard/sceneSerializer.test.ts` | 4 | Vitest tests for `.excalidraw` serialize/restore round-trip preserving `customData` + SVG `files` and Sandbox UI integration. |

---

## Pre-Execution Bootstrap (Coordinator Runs Before Task 1)

1. **Commit ONLY the Phase 3 plan file on `master` (HEAD `7d731c1`):**
   ```powershell
   git add docs/plans/2026-12-26-phase-3-whiteboard-dsl-layout-plan.md; if ($LASTEXITCODE -eq 0) { git commit -m "docs: add phase 3 whiteboard dsl and layout plan" }
   ```
   *(NEVER `git add -A` or `git add .` — `.agents/`, `.serena/`, and `docs/lecs-test/` stay untracked.)*
2. **Create isolated worktree** via `using-git-worktrees`:
   ```powershell
   git worktree add .worktrees\phase-3-whiteboard -b phase-3-whiteboard
   ```
3. **Install worktree frontend packages + pinned `mathjax-full@3.2.2`** inside `.worktrees\phase-3-whiteboard`:
   ```powershell
   Set-Location .worktrees\phase-3-whiteboard\frontend; npm ci --silent; if ($LASTEXITCODE -eq 0) { npm install --save-exact mathjax-full@3.2.2 --silent }
   ```
   Commit the dependency addition ONLY in Task 2 (or stage `frontend/package.json` + `frontend/package-lock.json` during Task 2's commit; keep `node_modules` gitignored).
4. **Initialize SDD workspace & ledger:**
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\sdd-workspace.ps1" "docs/plans/2026-12-26-phase-3-whiteboard-dsl-layout-plan.md"
   ```
   Create `<workspace>/progress.md` with `# SDD ledger — plan: docs/plans/2026-12-26-phase-3-whiteboard-dsl-layout-plan.md`, run the pre-flight interface scan (`Task 1↔2`, `Task 2↔3`, `Task 3↔4`, `Task 1↔4`), and record the table in `<workspace>/progress.md`.

---

## Tasks

### Task 1: Backend DSL Contract, Partial-Action Sanitizer, Equation Mode Setting & `/api/boards` Routes

**Files:**
- Create: `backend/app/models/dsl.py`
- Modify: `backend/app/models/settings.py:1-113`
- Modify: `backend/app/api/system.py:100-140`
- Create: `backend/app/api/boards.py`
- Modify: `backend/app/main.py:1-47`
- Test: `backend/tests/test_dsl_and_boards.py`

**Interfaces:**
- Consumes: `VaultManager` (`write_board`, `read_board`, `VaultNotConfiguredError`, `VaultNotFoundError`, `VaultPathEscapeError`) from `backend/app/vault/manager.py`; `SettingsStoreDep` from `backend/app/api/system.py`.
- Produces:
  - `backend/app/models/dsl.py`: `NodeKind`, `ZoneName`, `HighlightStyle`, `AddNodeAction`, `ConnectAction`, `AddTableAction`, `HighlightAction`, `AnnotateAction`, `LeafAction`, `ReplaceSimplifiedAction`, `OpenBranchAction`, `CloseBranchAction`, `WhiteboardAction`, `Beat`, `TutorTurn`, `DSL_SYSTEM_PROMPT`, `StrictValidationResult`, `SanitizedTurnResult`, `get_tutor_turn_json_schema()`, `strip_think_tags(raw: str) -> tuple[str, bool]`, `extract_json_object(raw: str) -> str`, `repair_json_text(raw: str) -> str`, `validate_scene_references(turn: TutorTurn, *, existing_ids: Iterable[str] | None = None, branch_depth: int = 0) -> list[str]`, `validate_tutor_turn_strict(...) -> StrictValidationResult`, `sanitize_tutor_turn(...) -> SanitizedTurnResult`.
  - `backend/app/models/settings.py`: `EquationRenderMode = Literal["unicode", "svg"]`, `AppSettings.equation_render_mode: EquationRenderMode = "unicode"`, `HealthResponse.equation_render_mode: EquationRenderMode = "unicode"`.
  - `backend/app/api/boards.py`: `BoardScenePayload`, `BoardSaveResponse`, `router` exposing `GET /api/boards`, `POST /api/boards/{filename}`, `GET /api/boards/{filename}`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_dsl_and_boards.py`**

Cover all 4 test groups:
1. `test_strict_dsl_schema_forbids_coordinates_and_tracks_existing_ids`:
   - `get_tutor_turn_json_schema()` contains `"$defs"`, has no `"prefixItems"`, and forbids extra coordinate keys (`x`, `y`, `width`, `height`) via `validate_tutor_turn_strict`.
   - `validate_tutor_turn_strict` accepts a turn whose beat references an ID passed in `existing_ids={"va_prev"}` and rejects unknown IDs, duplicate IDs, mismatched table row widths, out-of-bounds `highlight_cells`, and `close_branch` when `branch_depth == 0`.
2. `test_sanitize_tutor_turn_partial_recovery_and_existing_canvas_ids`:
   - Feeds fenced JSON wrapped with `<think>draft</think>` + trailing comma containing 2 beats:
     - Beat 1 has: valid `add_node` with stray `"x": 120, "y": 40` (sanitized by stripping coordinate keys or recovered with warning), `add_table` with a short row `["0"]` vs 2 headers and an out-of-bounds `highlight_cells: [[0, 1], [9, 9]]` (padded to `["0", ""]`, out-of-bounds cell dropped, valid `[0, 1]` kept), `connect` from pre-existing `"prev_node"` to new table (kept), `connect` to `"ghost"` (dropped with warning), `highlight` with `ids=["prev_node", "ghost"]` (filtered to `["prev_node"]` with warning), and duplicate `add_node` id (dropped with warning).
     - Beat 2 has ONLY one invalid `close_branch` at `branch_depth=0` -> action dropped, **beat preserved as speech-only** (`actions == []`), `had_think_leak is True`, `used_repair is True`, `dropped_actions >= 2`, `len(warnings) >= 4`, and `final_canvas_ids` contains `"prev_node"` + valid newly created IDs.
   - Completely unparseable prose returns `SanitizedTurnResult(turn=None, warnings=[...], ...)`.
3. `test_equation_render_mode_setting_defaults_and_persists_in_health`:
   - `AppSettings().equation_render_mode == "unicode"`; invalid mode raises `ValidationError`.
   - With `TestClient(app)` and isolated `SettingsStore(tmp_path / "config.local.json")`, `GET /api/health` returns `"equation_render_mode": "unicode"`; `PUT /api/settings` with `"equation_render_mode": "svg"` persists and `GET /api/health` returns `"svg"`.
4. `test_boards_api_roundtrip_and_security`:
   - Unconfigured vault returns HTTP `400` on `GET /api/boards`, `POST /api/boards/demo`, `GET /api/boards/demo`.
   - With valid `tmp_path` vault: `POST /api/boards/paging-obj01` saves valid `BoardScenePayload` (preserving `customData` and SVG `files`), `GET /api/boards` lists `"paging-obj01.excalidraw"`, `GET /api/boards/paging-obj01` returns the identical scene, missing board returns `404`, path traversal (`..`, `sub%2Fdir`, `C:evil`) returns `400`/`404`, and non-Excalidraw payload (`{"type": "invalid"}`) returns `422`.

- [ ] **Step 2: Run test to verify it fails**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_dsl_and_boards.py -q`
Expected: FAIL (`ModuleNotFoundError: No module named 'app.models.dsl'`).

- [ ] **Step 3: Implement `backend/app/models/dsl.py`**

Promote `spikes/dsl_schema.py` schemas cleanly into `backend/app/models/dsl.py` without importing from `spikes/`:
- Define strict `_StrictModel` (`ConfigDict(extra="forbid")`), all 8 action models (`AddNodeAction`, `ConnectAction`, `AddTableAction`, `HighlightAction`, `AnnotateAction`, `ReplaceSimplifiedAction`, `OpenBranchAction`, `CloseBranchAction`), `LeafAction`, `WhiteboardAction`, `Beat`, `TutorTurn`, and `DSL_SYSTEM_PROMPT`.
- Implement `strip_think_tags(raw: str) -> tuple[str, bool]` (strips `<think>...</think>` blocks and any stray `</?think>` tags, returning `(cleaned, had_leak)`), `extract_json_object(raw: str) -> str` (brace-balanced string-aware extractor), and `repair_json_text(raw: str) -> str` (strips BOM, markdown code fences, and trailing commas before `}` or `]`).
- Implement `validate_scene_references(turn, *, existing_ids=None, branch_depth=0)` initializing `canvas_stack` with `branch_depth` empty outer frames plus `set(existing_ids or ())` as the active top frame.
- Implement `validate_tutor_turn_strict(...)` and `sanitize_tutor_turn(...)`:
  - In `sanitize_tutor_turn`: strip `<think>` tags (flagging `had_think_leak` if tags or `reasoning_content` present), parse JSON via direct load -> `repair_json_text` -> `extract_json_object` + `repair_json_text`.
  - Walk `raw_obj["beats"]` item-by-item: skip non-dict beats or beats missing non-empty `speech_text`; default missing `beat_id` to `f"b{idx + 1}"` and clamp `pause_ms` to `[0, 5000]`.
  - For each raw action dict: strip accidental raw coordinate keys (`x`, `y`, `width`, `height`) with a warning if present; for `add_table`, pad/truncate rows to `len(headers)` and drop out-of-bounds `highlight_cells` with warnings; validate against action model; check referential integrity against live `canvas_stack`:
    - `add_node` / `add_table`: drop if `id` already in `canvas_stack[-1]` (warning); else register `id`.
    - `connect`: drop if `from_id` or `to_id` missing from `canvas_stack[-1]` (warning).
    - `highlight`: filter `ids` to those present in `canvas_stack[-1]`; warn on dropped IDs; drop action only if zero valid IDs remain.
    - `annotate`: drop if `target_id` missing from `canvas_stack[-1]` (warning).
    - `replace_simplified`: sanitize inner leaf actions against a fresh `new_ids` set; drop action if zero valid leaf actions survive, else replace `canvas_stack[-1] = new_ids`.
    - `open_branch`: push fresh `set()` onto `canvas_stack`.
    - `close_branch`: drop with warning if `len(canvas_stack) <= 1`, else pop `canvas_stack`.
  - Preserve beats whose `actions` became `[]` as speech-only beats so narration never dies. Return `SanitizedTurnResult` with `final_canvas_ids=sorted(canvas_stack[-1])` and `final_branch_depth=len(canvas_stack) - 1`.

- [ ] **Step 4: Add `equation_render_mode` to `settings.py` / `system.py` and create `backend/app/api/boards.py` + wire `main.py`**

- In `backend/app/models/settings.py`: add `EquationRenderMode = Literal["unicode", "svg"]`, `equation_render_mode: EquationRenderMode = "unicode"` to `AppSettings` and `HealthResponse`.
- In `backend/app/api/system.py`: pass `equation_render_mode=settings.equation_render_mode` in `get_health`.
- In `backend/app/api/boards.py`: create `router = APIRouter(prefix="/api", tags=["boards"])` using `SettingsStoreDep` + `VaultManager`:
  - `GET /api/boards`: ensures `boards` dir read (returns sorted `*.excalidraw` filenames; empty list if `boards/` doesn't exist yet).
  - `POST /api/boards/{filename}`: validates `BoardScenePayload`, calls `vm.ensure_structure()` + `vm.write_board(filename, payload.model_dump(mode="json"))`, returns `BoardSaveResponse(filename=written.name, path=str(written), element_count=len(payload.elements))`.
  - `GET /api/boards/{filename}`: calls `vm.read_board(filename)`; maps `VaultNotFoundError` -> `404`, `VaultPathEscapeError` / `VaultNotConfiguredError` -> `400`.
- In `backend/app/main.py`: import and include `boards_router`.

- [ ] **Step 5: Run backend test suite to verify pass and zero regressions**

Run: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q`
Expected: PASS (41+ tests, 0 failures, exit code `0`).

- [ ] **Step 6: Commit**

```powershell
git add backend/app/models/dsl.py backend/app/models/settings.py backend/app/api/system.py backend/app/api/boards.py backend/app/main.py backend/tests/test_dsl_and_boards.py; if ($LASTEXITCODE -eq 0) { git commit -m "feat(dsl): add production DSL sanitizer, equation mode setting, and boards API" }
```

---

### Task 2: Frontend DSL Types, Dark-Filter Theme Palette & Dual Equation Renderer (`unicode` Default + Lazy `mathjax-full` `svg`)

**Files:**
- Modify: `frontend/package.json` (and `frontend/package-lock.json` from Bootstrap `mathjax-full@3.2.2` install)
- Modify: `frontend/src/types/system.ts:1-80`
- Create: `frontend/src/types/dsl.ts`
- Create: `frontend/src/whiteboard/themePalette.ts`
- Create: `frontend/src/whiteboard/equationSvg.ts`
- Create: `frontend/src/whiteboard/equationRenderer.ts`
- Test: `frontend/src/whiteboard/equationRenderer.test.ts`

**Interfaces:**
- Consumes: Backend DSL & settings contract from Task 1 (`backend/app/models/dsl.py`, `backend/app/models/settings.py`); `mathjax-full@3.2.2`.
- Produces:
  - `frontend/src/types/system.ts`: `EquationRenderMode = "unicode" | "svg"`, optional `equation_render_mode?: EquationRenderMode` on `AppSettings` and `HealthResponse`.
  - `frontend/src/types/dsl.ts`: `NodeKind`, `ZoneName`, `HighlightStyle`, `AddNodeAction`, `ConnectAction`, `AddTableAction`, `HighlightAction`, `AnnotateAction`, `LeafAction`, `ReplaceSimplifiedAction`, `OpenBranchAction`, `CloseBranchAction`, `WhiteboardAction`, `Beat`, `TutorTurn`, `SemanticCustomData`.
  - `frontend/src/whiteboard/themePalette.ts`: `ShapeStyleTokens`, `DARK_MODE_LOGICAL_PALETTE`, `SVG_EQUATION_DIRECT_COLORS`, `FONT_FAMILY_CODE` (`3` = Cascadia), `FONT_FAMILY_SANS` (`2` = Helvetica/Nunito fallback), `getNodeStyle(kind: NodeKind): ShapeStyleTokens`, `getHighlightStyle(style: HighlightStyle): ShapeStyleTokens`.
  - `frontend/src/whiteboard/equationSvg.ts`: `renderLatexToSvgCard(tex: string, label?: string): { dataURL: string; width: number; height: number }`.
  - `frontend/src/whiteboard/equationRenderer.ts`: `RenderedEquation`, `formatLatexToUnicode(tex: string): string`, `renderEquationSync(label: string, content?: string | null): Extract<RenderedEquation, { mode: "unicode" }>`, `renderEquation(label: string, content: string | null | undefined, mode: EquationRenderMode, opts?: { svgLoader?: () => Promise<typeof import("./equationSvg")> }): Promise<RenderedEquation>`.

- [ ] **Step 1: Write failing tests in `frontend/src/whiteboard/equationRenderer.test.ts`**

Cover all 5 assertions:
1. `formatLatexToUnicode` converts `\frac{n(n+1)}{2}`, `\sum_{i=1}^{n} i`, `O(n \log n)`, `PA = Frame \times 2^{12} + Offset`, `\alpha \rightarrow \beta`, `\sqrt{x}`, `\le`, `\ge`, `\neq` cleanly with zero stray raw `\frac`/`\sum`/`\rightarrow` commands.
2. `renderEquation("Paging", "PA = Frame \\times 2^{12} + Offset", "unicode", { svgLoader })` returns `mode: "unicode"` and **NEVER invokes `svgLoader`** (proving zero lazy-load cost in default mode).
3. `renderEquation("Sum", "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}", "svg")` (using the real `equationSvg.ts` + `mathjax-full@3.2.2`, NO mock!) returns `mode: "svg"`, `mimeType: "image/svg+xml"`, `dataURL` starting with `"data:image/svg+xml;base64,"`, decoded SVG containing `<svg`, `<path`, `SVG_EQUATION_DIRECT_COLORS.fill` (`#1E1B2E`), `SVG_EQUATION_DIRECT_COLORS.stroke` (`#C084FC`), and bounded positive `width`/`height`.
4. `renderEquation("Broken", "\\frac{a", "svg")` (malformed LaTeX) OR rejecting `svgLoader` catches the error and falls back cleanly to `mode: "unicode"` without throwing.
5. `themePalette` returns distinct logical pre-inverted hexes matching `Reference A` for `box`, `code`, `equation`, `note`, `focus`, `warn`, `success` (confirming dark vector fills are pre-inverted light hexes, while `SVG_EQUATION_DIRECT_COLORS` uses direct dark hexes `#1E1B2E` / `#C084FC` / `#E6EDF3`).

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location frontend; npx vitest run src/whiteboard/equationRenderer.test.ts --reporter=dot`
Expected: FAIL (cannot resolve `./equationRenderer`).

- [ ] **Step 3: Implement `types/system.ts`, `types/dsl.ts`, `themePalette.ts`, `equationSvg.ts`, and `equationRenderer.ts`**

- `frontend/src/types/system.ts`: export `EquationRenderMode = "unicode" | "svg"`; add optional `equation_render_mode?: EquationRenderMode;` to `AppSettings` and `HealthResponse`.
- `frontend/src/types/dsl.ts`: exact TypeScript interfaces mirroring Task 1's `backend/app/models/dsl.py` plus `SemanticCustomData` (`{ semanticId: string; label: string; kind: string; tableId?: string; rowIndex?: number; colIndex?: number }`).
- `frontend/src/whiteboard/themePalette.ts`: define exact verified hex constants from `Reference A` (pre-inverted logical hexes for vector shapes; direct dark hexes `#1E1B2E`/`#C084FC`/`#E6EDF3` for `SVG_EQUATION_DIRECT_COLORS`). Use numeric `FONT_FAMILY_CODE = 3` (Excalidraw `FONT_FAMILY.Cascadia`) and `FONT_FAMILY_SANS = 2` (Helvetica) so unit tests never break under partial `@excalidraw/excalidraw` mocks.
- `frontend/src/whiteboard/equationSvg.ts`: singleton lazy-initialized MathJax v3 converter using `liteAdaptor()`, `RegisterHTMLHandler(adaptor)`, `new TeX({ packages: ["base", "ams"] })`, `new SVG({ fontCache: "local" })`; rejects TeX that renders `<g data-mml-node="merror">` (so malformed TeX triggers fallback!); wraps the generated `<svg>` inside a padded rounded card SVG with `SVG_EQUATION_DIRECT_COLORS` (`#1E1B2E` fill, `#C084FC` stroke, `#E6EDF3` glyph fill, optional top-left label), encodes to base64 via `TextEncoder` + `btoa` (zero Node `Buffer`), and returns `{ dataURL, width, height }`.
- `frontend/src/whiteboard/equationRenderer.ts`: deterministic `formatLatexToUnicode` (handles nested `\frac{a}{b}` -> `(a)/(b)`, `\sqrt{x}` -> `√(x)`, `\text{...}` -> inner text, superscripts/subscripts, operators, Greek letters) + `renderEquationSync` + `renderEquation` (dynamically calls `import("./equationSvg")` ONLY when `mode === "svg"`, deterministic `fileId` hash from `label + tex`, catches any parse/import failure and falls back to `renderEquationSync`).

- [ ] **Step 4: Run tests and TypeScript check**

Run: `Set-Location frontend; npx vitest run src/whiteboard/equationRenderer.test.ts --reporter=dot; if ($LASTEXITCODE -eq 0) { npx tsc -b }`
Expected: PASS and `tsc -b` exits `0`.

- [ ] **Step 5: Commit**

```powershell
git add frontend/package.json frontend/package-lock.json frontend/src/types/system.ts frontend/src/types/dsl.ts frontend/src/whiteboard/themePalette.ts frontend/src/whiteboard/equationSvg.ts frontend/src/whiteboard/equationRenderer.ts frontend/src/whiteboard/equationRenderer.test.ts; if ($LASTEXITCODE -eq 0) { git commit -m "feat(whiteboard): add DSL types, dark-filter palette, and dual Unicode/MathJax equation renderer" }
```

---

### Task 3: Deterministic Excalidraw Layout Engine (`layoutEngine.ts` + 3-CS-Topic Non-Overlap Suite)

**Files:**
- Create: `frontend/src/whiteboard/semanticElements.ts`
- Create: `frontend/src/whiteboard/layoutEngine.ts`
- Test: `frontend/src/whiteboard/layoutEngine.test.ts`

**Interfaces:**
- Consumes: Task 2 exports (`types/dsl.ts`, `themePalette.ts`, `equationRenderer.ts`, `EquationRenderMode`); `@excalidraw/excalidraw` (`convertToExcalidrawElements`).
- Produces:
  - `frontend/src/whiteboard/semanticElements.ts`: `SemanticElementSkeleton`, `convertSemanticSkeletons(skeletons: SemanticElementSkeleton[], convertFn?: typeof convertToExcalidrawElements): ExcalidrawElement[]`.
  - `frontend/src/whiteboard/layoutEngine.ts`:
    - `MIN_ELEMENT_GAP = 32`
    - `BoundingBox = { x: number; y: number; width: number; height: number }`
    - `PlacedNode = { semanticId: string; label: string; kind: string; zone: ZoneName; bbox: BoundingBox; primaryElementId: string; elementIds: string[] }`
    - `LayoutApplyResult = { elements: ExcalidrawElement[]; newElements: ExcalidrawElement[]; filesToAdd: BinaryFileData[]; replaceScene: boolean; branchStack: string[]; activeBranchTitle: string | null; warnings: string[] }`
    - `boxesOverlap(a: BoundingBox, b: BoundingBox, minGap?: number): boolean`
    - `shouldScrollToElements(newElements: readonly ExcalidrawElement[], viewportBounds: readonly [number, number, number, number]): boolean`
    - `scrollIfOutsideViewport(api: Pick<ExcalidrawImperativeAPI, "getAppState" | "scrollToContent">, newElements: readonly ExcalidrawElement[]): boolean`
    - `class WhiteboardLayoutEngine` with `setEquationMode`, `getEquationMode`, `getNodes`, `getElements`, `getFiles`, `getArchivedScenes`, `getBranchTitles`, `reset`, `loadSnapshot`, `applyActions`, `applyBeat`.

- [ ] **Step 1: Write failing tests in `frontend/src/whiteboard/layoutEngine.test.ts`**

Use a deterministic `convertElements` stub (or real `convertToExcalidrawElements` if supported in jsdom—injectable via constructor `convertElements` option so tests assert exact geometry AND assert `{ regenerateIds: false }` is always passed!). Cover all 7 test cases:
1. `os_paging_layout_non_overlapping_with_table_cells_and_connectors`:
   - Multi-beat OS Paging turn: `header` title box, `left` VA box, `center` Page Table (`add_table` with 2 headers, 3 rows, `highlight_cells: [[1, 1]]`), `right` Physical Frame box, `bottom` equation node, `connect` arrows (`va -> pt`, `pt -> frame`), `highlight(["pt"], "focus")`, `annotate("pt", "Offset copied unchanged")`.
   - Assert every pair of distinct top-level semantic nodes (excluding connectors and internal table cells belonging to the same table) satisfies `!boxesOverlap(a.bbox, b.bbox, MIN_ELEMENT_GAP)`.
   - Assert table cells carry distinct per-cell `customData` (`tableId: "pt"`, `rowIndex`, `colIndex`, human-readable label including `"Row 2"`) and header row uses `tableHeader` fill while highlighted cell `[1, 1]` uses `focus` fill.
   - Assert `connect` arrows start/end on source/target edge midpoints with `customData.kind === "connector"`.
2. `avl_rl_rotation_replace_simplified_archives_and_clears_active_canvas`:
   - Beat 1 draws 3 unbalanced tree nodes + 2 arrows + `highlight("n_30", "warn")`; Beat 2 calls `replace_simplified` with 3 clean balanced nodes + 2 arrows.
   - Assert `result.replaceScene === true`, `engine.getArchivedScenes().length === 1` (containing the pre-redraw elements), `engine.getNodes()` contains ONLY the new balanced IDs, and all active nodes are non-overlapping (`>= 32px`).
3. `risc_pipeline_open_and_close_branch_restores_main_canvas_verbatim`:
   - Beat 1 draws 5 pipeline stages (`IF`, `ID`, `EX`, `MEM`, `WB`) + `highlight` hazard; Beat 2 calls `open_branch("Data Forwarding")` + draws 2 branch nodes; Beat 3 calls `close_branch()`.
   - Assert inside branch: `activeBranchTitle === "Data Forwarding"`, main IDs are NOT in active `getNodes()`; after `close_branch()`: `activeBranchTitle === null`, `replaceScene === true`, and active elements + node IDs match the pre-branch Main Canvas snapshot verbatim!
4. `auto_flow_unzoned_dense_nodes_never_overlap`:
   - Adds 10 `add_node` actions with `zone: undefined` across mixed kinds (`box`, `ellipse`, `diamond`, `code`, `note`, `equation`) and asserts zero pairwise overlap with `MIN_ELEMENT_GAP = 32`.
5. `equation_mode_svg_emits_image_element_and_binary_file`:
   - Instantiates `WhiteboardLayoutEngine({ equationMode: "svg" })`, applies an `add_node` with `kind: "equation"`, and asserts `result.filesToAdd.length === 1` (`mimeType === "image/svg+xml"`), element `type === "image"` with matching `fileId`, and `customData: { semanticId, label, kind: "equation" }`.
6. `highlight_updates_existing_node_in_place_without_shifting_bbox`:
   - Applies `highlight` with `style: "warn"` then `"success"` and verifies stroke/fill update to `themePalette` values while `bbox` coordinates stay identical.
7. `scroll_if_outside_viewport_only_scrolls_when_clipped`:
   - `shouldScrollToElements` returns `false` when new elements lie fully inside `[0, 0, 1200, 800]` and `true` when an element extends past the right/bottom edge; `scrollIfOutsideViewport` invokes `api.scrollToContent(newElements, { fitToContent: false, animate: true })` ONLY in the clipped case.

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location frontend; npx vitest run src/whiteboard/layoutEngine.test.ts --reporter=dot`
Expected: FAIL (cannot resolve `./layoutEngine`).

- [ ] **Step 3: Implement `semanticElements.ts` and `layoutEngine.ts`**

- `frontend/src/whiteboard/semanticElements.ts`:
  - Extract `convertSemanticSkeletons(skeletons, convertFn = convertToExcalidrawElements)` calling `convertFn(skeletons, { regenerateIds: false })` and attaching `customData` onto both each element and any bound text element whose `containerId` matches a skeleton `id`.
- `frontend/src/whiteboard/layoutEngine.ts`:
  - **Zone geometry constants** (logical scene coordinate space, generous padding):
    - `header`: anchor `(x: 80, y: 40)`, horizontal flow up to `maxWidth: 1120`.
    - `left`: column `x: 80`, starts `y: 180`, stacks vertically with `MIN_ELEMENT_GAP = 32`.
    - `center`: column `x: 460`, starts `y: 180`, stacks vertically.
    - `right`: column `x: 880`, starts `y: 180`, stacks vertically.
    - `bottom`: row starting `y: 620` (or below lowest `left`/`center`/`right` node + `MIN_ELEMENT_GAP`), horizontal flow from `x: 80`.
    - Unzoned (`zone == null`): pick the least-loaded column among `left` -> `center` -> `right` -> `bottom` (round-robin or shortest `bottomY` column) so auto-flow distributes nodes naturally across the canvas.
  - **Deterministic sizing** (`DESIGN.md` §5):
    - Standard concept shapes (`box` -> `rectangle`, `ellipse` -> `ellipse`, `diamond` -> `diamond`, `note` -> `rectangle`): `minWidth = 180` (diamonds `minWidth = 200, minHeight = 110`), `padding = 14`, `fontSize = 16`, auto-wrapped line count estimating width/height cleanly with breathing room.
    - `code`: `rectangle`, `FONT_FAMILY_CODE` (`3`), `fontSize = 14`, `textAlign = "left"`, width computed from longest line (`minWidth = 240`, `maxWidth = 460`).
    - `equation`: delegates to `renderEquation(action.label, action.content, this.equationMode)`; `"unicode"` emits purple-styled `rectangle` (`FONT_FAMILY_CODE`, `fontSize = 15`); `"svg"` emits `type: "image"` skeleton with `fileId`, pushes `BinaryFileData` into `filesToAdd`, and stores it in `this.files`.
  - **Collision resolution (`placeNonOverlapping`):** Given a preferred `(x, y, width, height)`, check against all active `PlacedNode` bboxes using `boxesOverlap(candidate, existing, MIN_ELEMENT_GAP)`. While colliding, advance `y` below the colliding box (`existing.y + existing.height + MIN_ELEMENT_GAP`) (or advance `x` rightwards for `header`/`bottom` horizontal zones, wrapping to a new row if exceeding `1240px`) until 100% collision-free!
  - **`add_table`:** Computes column widths from max header/cell text length (`minColW = 110`, `rowH = 40`, `headerH = 44`), places total table bounding box via `placeNonOverlapping` (default zone `"center"`), emits one rectangle skeleton per header cell and data cell with exact contiguous grid coords (`x + colOffset`, `y + rowOffset`), distinct `tableHeader` fill for headers, `focus` fill for `highlight_cells`, and `customData: { semanticId: `${action.id}_r${r}_c${c}`, label: `${tableName} Row ${r + 1} ${header}`, kind: "table_cell", tableId: action.id, rowIndex: r, colIndex: c }`. Registers parent `PlacedNode` under `action.id` spanning the full table bbox so `connect`/`highlight`/`annotate` targeting `action.id` work seamlessly.
  - **`connect`:** Computes shortest edge-midpoint pair between `fromNode.bbox` and `toNode.bbox`, emits `type: "arrow"` skeleton (`x = start.x`, `y = start.y`, `points = [[0, 0], [end.x - start.x, end.y - start.y]]`, `start: { id: fromNode.primaryElementId }`, `end: { id: toNode.primaryElementId }`, optional `label: { text: action.label }`, `customData: { semanticId: `edge_${from}_${to}_${seq}`, label: action.label || `${fromNode.label} -> ${toNode.label}`, kind: "connector" }`).
  - **`highlight`:** Updates matching element(s) in `this.elements` in place (`strokeColor`, `backgroundColor`, `strokeWidth: 3`) using `getHighlightStyle(action.style)` without altering coordinates.
  - **`annotate`:** Places a compact `note`-styled callout near `targetNode.bbox` (preferring right -> below -> above -> left, running `placeNonOverlapping`) tagged `kind: "annotation"`, plus a subtle dashed arrow pointing to `targetNode`.
  - **`replace_simplified`:** Pushes a deep clone of current `this.elements` into `this.archivedScenes`, clears active `this.nodes`, `this.elements`, and resets zone cursors, applies inner `action.actions`, and marks `replaceScene = true`.
  - **`open_branch` / `close_branch`:** `open_branch(title)` snapshots `{ title, nodes, elements, files }` onto `this.branchStack`, resets active canvas to empty, and marks `replaceScene = true`; `close_branch()` pops the snapshot, restores `nodes`, `elements`, and `files` verbatim, and marks `replaceScene = true` (gracefully logs a warning if stack is empty).
  - **`scrollIfOutsideViewport`:** Computes `[viewLeft, viewTop, viewRight, viewBottom]` from `appState` (`scrollX`, `scrollY`, `width`, `height`, `zoom.value`), checks `shouldScrollToElements`, and calls `api.scrollToContent(newElements, { fitToContent: false, animate: true })` ONLY when clipped.

- [ ] **Step 4: Run tests and TypeScript check**

Run: `Set-Location frontend; npx vitest run src/whiteboard/layoutEngine.test.ts --reporter=dot; if ($LASTEXITCODE -eq 0) { npx tsc -b }`
Expected: PASS and `tsc -b` exits `0`.

- [ ] **Step 5: Commit**

```powershell
git add frontend/src/whiteboard/semanticElements.ts frontend/src/whiteboard/layoutEngine.ts frontend/src/whiteboard/layoutEngine.test.ts; if ($LASTEXITCODE -eq 0) { git commit -m "feat(whiteboard): implement deterministic zone-grid LayoutEngine with branch and redraw support" }
```

---

### Task 4: Semantic Pointer Tracker, `.excalidraw` Persistence, HUD & Phase 3 Sandbox UI

**Files:**
- Create: `frontend/src/whiteboard/pointerTracker.ts`
- Create: `frontend/src/whiteboard/sceneSerializer.ts`
- Create: `frontend/src/api/boards.ts`
- Create: `frontend/src/whiteboard/mockLessons.ts`
- Modify: `frontend/src/whiteboard/ExcalidrawBoard.tsx:1-92`
- Modify: `frontend/src/App.tsx:1-316`
- Test: `frontend/src/whiteboard/pointerTracker.test.ts`
- Test: `frontend/src/whiteboard/sceneSerializer.test.ts`

**Interfaces:**
- Consumes: Task 1 (`GET/POST /api/boards`, `HealthResponse.equation_render_mode`, `PUT /api/settings`), Task 2 (`types/dsl.ts`, `types/system.ts`), Task 3 (`semanticElements.ts`, `WhiteboardLayoutEngine`, `scrollIfOutsideViewport`).
- Produces:
  - `frontend/src/whiteboard/pointerTracker.ts`: `PointedElement`, `estimateBoardTokens(text: string): number`, `hitTestPointer(sceneX, sceneY, elements, opts?) -> PointedElement | null`, `getSelectedSemanticElement(elements, selectedElementIds) -> PointedElement | null`, `getVisibleBoardSummary(elements, opts?: { maxTokens?: number; pointed?: PointedElement | null }) -> string`.
  - `frontend/src/whiteboard/sceneSerializer.ts`: `ExcalidrawScenePayload`, `RestoredBoardScene`, `serializeBoardToExcalidraw(elements, appState, files) -> ExcalidrawScenePayload`, `restoreBoardFromExcalidraw(raw) -> RestoredBoardScene`.
  - `frontend/src/api/boards.ts`: `listBoards`, `saveBoard`, `loadBoard`.
  - `frontend/src/whiteboard/mockLessons.ts`: `MockLessonId`, `MOCK_LESSONS`.
  - `frontend/src/whiteboard/ExcalidrawBoard.tsx`: preserves `applySemanticElements` + `SemanticCustomData` + `SemanticElementSkeleton` exports; adds `onPointerElementChange` and bottom-left `data-testid="pointer-hud"` pill.

- [ ] **Step 1: Write failing tests in `pointerTracker.test.ts` and `sceneSerializer.test.ts`**

1. In `frontend/src/whiteboard/pointerTracker.test.ts`:
   - `hitTestPointer` returns `{ semanticId: "pt_r1_c0", label: "Page Table Row 2 Page", kind: "table_cell" }` when hovering over a table cell (preferring smallest-area/topmost match over larger shapes), returns connector `PointedElement` when hovering within `10px` of an arrow segment (`points: [[0,0],[120,0]]`), returns `null` on empty canvas, and **ignores elements with `isDeleted: true`**.
   - `getSelectedSemanticElement` returns the selected element's `PointedElement` when `selectedElementIds` has a matching semantic element.
   - `getVisibleBoardSummary` groups committed non-deleted nodes, tables (summarized concisely by table ID/rows), edges, annotations, and optional `Pointing at:` line, excludes deleted elements, and asserts `estimateBoardTokens(summary) < 300` even when fed a 40-element board!
2. In `frontend/src/whiteboard/sceneSerializer.test.ts`:
   - `serializeBoardToExcalidraw` produces `{ type: "excalidraw", version: 2, source: "local-ai-tutor", elements, appState, files }` preserving `customData` on shapes and `BinaryFileData` SVG entries in `files`.
   - `restoreBoardFromExcalidraw` round-trips both JSON string and object payloads preserving `customData` + `files`, and throws a clear `Error` on malformed non-Excalidraw input.
   - Sandbox UI test (rendering `<App />` with mocked `fetch`): verifies switching `Eq: Unicode | SVG` persists `equation_render_mode: "svg"` via `PUT /api/settings`, clicking `Next Beat` draws beat 1 of `OS Paging` via `updateScene`, and clicking `Save Board` posts valid `.excalidraw` JSON to `/api/boards/...` when vault is valid.

- [ ] **Step 2: Run new tests to verify they fail**

Run: `Set-Location frontend; npx vitest run src/whiteboard/pointerTracker.test.ts src/whiteboard/sceneSerializer.test.ts --reporter=dot`
Expected: FAIL (modules do not exist yet).

- [ ] **Step 3: Implement `pointerTracker.ts`, `sceneSerializer.ts`, `api/boards.ts`, and `mockLessons.ts`**

- `frontend/src/whiteboard/pointerTracker.ts`:
  - `hitTestPointer`: filter `!el.isDeleted && Boolean(el.customData?.semanticId)`. For arrows/lines (`type === "arrow" || type === "line"` with `points`), compute minimum Euclidean distance from `(sceneX, sceneY)` to each polyline segment `(el.x + p[i][0], el.y + p[i][1]) -> (el.x + p[i+1][0], el.y + p[i+1][1])` against `arrowThresholdPx = 10`. For bounded shapes/images/text, check AABB containment (`el.x <= sceneX <= el.x + el.width` and `el.y <= sceneY <= el.y + el.height`). Among matches, choose smallest area (preferring specific cells/labels over outer boxes; breaking ties by later z-order).
  - `getVisibleBoardSummary`: deduplicate bound text elements sharing a `semanticId` with their container; group `kind === "table_cell"` elements under their `tableId` (e.g. `Table pt (3 rows): Row 1 [0|5], Row 2 [1|9]`); emit compact lines (`Nodes:`, `Tables:`, `Edges:`, `Notes:`, plus `[Pointing at: "<label>" (<semanticId>)]` if provided); truncate cleanly line-by-line if `estimateBoardTokens(out) >= maxTokens` (default `290`, guaranteeing strictly `< 300` tokens).
- `frontend/src/whiteboard/sceneSerializer.ts`:
  - Call `serializeAsJSON` from `@excalidraw/excalidraw` when available (with direct spec-compliant fallback if mocked out in tests), stamp `source: "local-ai-tutor"`, filter out deleted elements only on explicit option (keep Excalidraw standard format so Obsidian opens it cleanly), and implement `restoreBoardFromExcalidraw` validating `parsed.type === "excalidraw" && Array.isArray(parsed.elements)` and calling Excalidraw's `restore(...)` (with safe fallback) while preserving `customData` and `files`.
- `frontend/src/api/boards.ts`: typed `fetch` wrappers for `GET /api/boards`, `POST /api/boards/${encodeURIComponent(filename)}`, `GET /api/boards/${encodeURIComponent(filename)}`.
- `frontend/src/whiteboard/mockLessons.ts`: 3 rich multi-beat `TutorTurn` objects (`os_paging`, `avl_rl_rotation`, `risc_pipeline`) exercising every DSL action (`add_node` with `box`/`ellipse`/`diamond`/`code`/`equation`/`note`, `add_table`, `connect`, `highlight`, `annotate`, `replace_simplified`, `open_branch`, `close_branch`).

- [ ] **Step 4: Wire `ExcalidrawBoard.tsx` (Pointer HUD) and `App.tsx` (Phase 3 Sandbox Toolbar)**

- `frontend/src/whiteboard/ExcalidrawBoard.tsx`:
  - Delegate `applySemanticElements` conversion to `convertSemanticSkeletons` from `./semanticElements` (keeping `applySemanticElements`, `SemanticCustomData`, and `SemanticElementSkeleton` exported with identical signatures so Phase 1's `ExcalidrawBoard.test.tsx` needs zero changes!).
  - Wire Excalidraw's `onPointerUpdate` (running `hitTestPointer` against `apiRef.current.getSceneElements()`, throttled lightly via latest-value comparison so React doesn't re-render when `semanticId` is unchanged!) and `onChange` (tracking `getSelectedSemanticElement`, giving selection precedence while a semantic element is selected).
  - Render the subtle bottom-left pointer HUD pill (`Reference A`, `data-testid="pointer-hud"`) whenever an element is hovered or selected: `Pointing at: "<label>" (<semanticId>)`.
- `frontend/src/App.tsx`:
  - Maintain a `useRef(new WhiteboardLayoutEngine())` + beat cursor (`demoId`, `beatIndex`, `activeBranchTitle`, `equationMode`, `boardSaveNotice`).
  - Sync `equationMode` whenever `health?.equation_render_mode` arrives (ZERO extra mount `fetch` calls!).
  - When user clicks the `Eq: Unicode | SVG` toggle: update engine + UI state immediately, then best-effort persist via `fetchSettings()` -> `saveSettings({ ...settings, equation_render_mode: nextMode })` (swallowing offline errors cleanly with subtle status text).
  - Add compact 36px Phase 3 Sandbox strip below the top header (rendered ONLY when `activeView === "whiteboard"`, styled with `Reference A` tokens):
    - Demo select (`OS Paging`, `AVL RL Rotation`, `RISC Pipeline`), `Next Beat (k/N)`, `Reset`, `Eq: Unicode` / `Eq: SVG` segmented toggle, `Save Board` button (calls `saveBoard(...)` when `health?.obsidian_vault.status === "valid"`, else triggers browser `.excalidraw` JSON download), and amber branch badge (`Branch: <title>`) when inside a branch.
  - Keep existing `Test Draw` button in the top header untouched!

- [ ] **Step 5: Run full frontend test suite + TypeScript production build + full backend suite**

Run:
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
And:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: All Phase 1, Phase 2, and Phase 3 frontend & backend tests PASS (0 failures), and `tsc -b && vite build` exits `0` (verifying `mathjax-full` emits as a separate lazy chunk!).

- [ ] **Step 6: Commit**

```powershell
git add frontend/src/whiteboard/pointerTracker.ts frontend/src/whiteboard/sceneSerializer.ts frontend/src/api/boards.ts frontend/src/whiteboard/mockLessons.ts frontend/src/whiteboard/ExcalidrawBoard.tsx frontend/src/App.tsx frontend/src/whiteboard/pointerTracker.test.ts frontend/src/whiteboard/sceneSerializer.test.ts; if ($LASTEXITCODE -eq 0) { git commit -m "feat(whiteboard): add semantic pointer tracker, .excalidraw persistence, HUD, and sandbox UI" }
```

---

## Verification Plan

### 1. Offline Automated Backend Tests (Zero GPU/Network)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q
```
Expected: 100% PASS across all Phase 1, Phase 2, and Phase 3 tests (`test_dsl_and_boards.py`), exit code `0`.

### 2. Automated Frontend Tests & Production Bundle Check
```powershell
Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: 100% PASS across `system.test.ts`, `ExcalidrawBoard.test.tsx`, `PrepView.test.tsx`, `equationRenderer.test.ts`, `layoutEngine.test.ts`, `pointerTracker.test.ts`, and `sceneSerializer.test.ts`; `vite build` exits `0` and splits `equationSvg` / `mathjax-full` into a separate async chunk.

### 3. Live Browser & Obsidian Vault Integration Check (Final Gate via `verification-before-completion`)
1. Start backend (`uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000`) and frontend (`npm --prefix frontend run dev`).
2. Dispatch Antigravity `browser` subagent (`Model: "flash"`) to `http://localhost:5173`:
   - Confirm default `"whiteboard"` view shows green `Backend Online` pill, Excalidraw dark canvas, and Phase 3 Sandbox bar.
   - Step through `OS Paging` beats (`Next Beat`) and confirm crisp non-overlapping boxes, aligned Page Table with shaded header + highlighted row, arrows, dark code/purple equation node (in default `Unicode` mode), and zero white inverted boxes.
   - Hover over a table cell or node and verify the bottom-left pointer HUD pill displays `Pointing at: "..." (...)`.
   - Switch `Eq: Unicode` -> `Eq: SVG`, click `Reset`, step through `OS Paging` again, and confirm the equation renders as a sharp stacked-math SVG card (reloading page confirms `"svg"` persisted in `config.local.json`, then toggle back to `"unicode"` default).
   - Step through `AVL RL Rotation` (`replace_simplified` clean redraw) and `RISC Pipeline` (`open_branch` amber indicator -> `close_branch` restores Main Canvas).
   - Click `Save Board` and confirm a valid `.excalidraw` JSON file is written inside `C:\local-ai\Memory\Memory\AI-Tutor\boards\` (if vault is configured; inspect file structure and remove temporary smoke file after verification so the user's vault stays clean!).
   - Stop both dev servers cleanly after verification.

### 4. Final Whole-Branch Review (Per `subagent-driven-development`)
Run `review-package.ps1 -Exclude 'frontend/package-lock.json' docs/plans/2026-12-26-phase-3-whiteboard-dsl-layout-plan.md <MERGE_BASE> HEAD` and dispatch **1 fresh whole-branch reviewer on `Gemini Neon (High)`** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.

---

## Reference

### A. Baked Frontend Visual Spec & Verified Dark-Filter Palette (From `DESIGN.md` §2, §5, §6)

#### 1. Verified Pre-Inverted Logical Hexes for Excalidraw Vector Shapes (`theme="dark"` applies `invert(93%) hue-rotate(180deg)`)
| Semantic Token | `DESIGN.md` Dark Target (Stroke / Fill) | Logical Hex to Emit (Stroke / Fill) | Text Logical Hex |
|---|---|---|---|
| `box` / `ellipse` / `diamond` | `#93C5FD` / `#1E293B` | `#0C3F83` / `#D6E4F3` | `#050B1C` |
| `code` (Cascadia, `14px`, left) | `#64748B` / `#0B0F17` | `#7F90AC` / `#F1F9F8` | `#050B1C` |
| `equation` (`unicode`, Cascadia, `15px`) | `#C084FC` / `#1E1B2E` | `#8E47D2` / `#EDEAFB` | `#050B1C` |
| `note` / `annotation` | `#FBBF24` / `#292112` | `#924E00` / `#EFE8CF` | `#050B1C` |
| `tableHeader` | `#93C5FD` / `#263349` | `#0C3F83` / `#C8DBEE` | `#050B1C` |
| `highlight: focus` | `#38BDF8` / `#0C2D48` | `#0074BF` / `#BFE7FE` | `#050B1C` |
| `highlight: warn` | `#F87171` / `#3B1518` | `#E74B4B` / `#FFE5DF` | `#050B1C` |
| `highlight: success` | `#4ADE80` / `#123120` | `#00742B` / `#C2E8D2` | `#050B1C` |

#### 2. Direct Dark-Mode Hexes for Embedded MathJax SVG `image` Elements (Excalidraw Pre-Inverts Images)
- Card background: `#1E1B2E` (`rx="10"`)
- Card border: `#C084FC` (`stroke-width="2"`)
- Equation glyph fill: `#E6EDF3`
- Optional header label text: `#C4B5FD` (`12px` sans-serif)

#### 3. Pointer HUD Pill & Sandbox Toolbar Anatomy (`tokens.css` variables only — no CSS framework)
- **Pointer HUD Pill (`ExcalidrawBoard.tsx`):** Fixed inside the canvas wrapper at `position: absolute; left: 16px; bottom: 16px; z-index: 20; pointer-events: none;`, `background: var(--bg-surface)`, `border: 1px solid var(--border-subtle)`, `border-radius: 999px`, `padding: 5px 12px`, `font-size: 12px`, `color: var(--text-primary)`, showing an `--accent-main` dot + `Pointing at: "<label>" (<semanticId>)`.
- **Phase 3 Whiteboard Sandbox Bar (`App.tsx`, 36px height, shown only when `activeView === "whiteboard"`):** `background: var(--bg-surface)`, `border-bottom: 1px solid var(--border-subtle)`, `padding: 0 16px`, compact flex row containing: demo `<select>` (`OS Paging`, `AVL RL Rotation`, `RISC Pipeline`), `Next Beat` (`--accent-main`), `Reset`, segmented `Eq: Unicode` | `SVG` buttons, `Save Board` button (with brief inline confirmation/error text — zero modal spam!), and conditional amber `--accent-branch` pill when inside a branch.

### B. Executor Launch Prompt (Ready to Paste Into Antigravity Executor Session)

```text
Execute Phase 3 (Whiteboard Command DSL & Deterministic Layout Engine) strictly following the approved implementation plan using Subagent-Driven Development.

## Context (carry forward)
- Repo root: D:\projects\local-ai-tutor (Windows PowerShell 5.1 — MUST use `;` not `&&`, and check `$LASTEXITCODE`).
- Baseline: `master` at commit `7d731c1` (Phases 0–2 complete; 37 offline backend + 11 frontend tests green).
- Plan file: D:\projects\local-ai-tutor\docs\plans\2026-12-26-phase-3-whiteboard-dsl-layout-plan.md
- Design spec: D:\projects\local-ai-tutor\docs\specs\2026-12-25-local-ai-tutor-design.md
- UI spec: D:\projects\local-ai-tutor\DESIGN.md (Phase 3 verified palette, HUD, and Sandbox bar are baked into plan Reference A).
- Guardrails: D:\projects\local-ai-tutor\AGENTS.md
- Runtime & dependency rules:
  - Backend Python venv (MUST use everywhere, including from worktree): D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe (Python 3.12.16, CPU-only torch). Install ZERO new Python packages.
  - Frontend adds ONLY `mathjax-full@3.2.2` (pinned, lazy-loaded via dynamic `import("./equationSvg")` ONLY when `equation_render_mode === "svg"` — NEVER statically imported in default `"unicode"` mode).
  - Excalidraw 0.18.1 dual dark-filter rule: vector shapes MUST emit the pre-inverted logical hexes in plan Reference A; embedded MathJax SVG `image` cards MUST emit direct dark hexes (`#1E1B2E` fill, `#C084FC` border, `#E6EDF3` glyphs).
  - Existing Phase 1/2 TS test literals (`system.test.ts`, `ExcalidrawBoard.test.tsx`, `PrepView.test.tsx`) MUST remain green without churn: type `equation_render_mode?: EquationRenderMode` optional in TS `AppSettings`/`HealthResponse` and keep `App.tsx` at 1 initial mount fetch (`/api/health`) with `Test Draw` intact.
- Native Windows SDD helper scripts: C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\scripts\{sdd-workspace,task-brief,review-package}.ps1.

## Required Coordinator Skills (Load ONLY These 2 First)
1. C:\Users\Ahmed\.gemini\config\skills\subagent-driven-development\SKILL.md
2. C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md
- NEVER preload task-only skills (`fastapi`, `test-driven-development`, `ponytail`, `systematic-debugging`, `executing-plans`, `brainstorming`, `writing-plans`, `prompt-master`, `interface-design`, `ui-ux-pro-max`, `design-system`) into coordinator context. Pass each task's exact `SKILL.md` paths from the plan's Skill Table inside its subagent dispatch prompt.
- Load `using-git-worktrees`, `verification-before-completion`, and `finishing-a-development-branch` ONLY at their exact lifecycle phases.

## Execution Protocol
1. Run Pre-Execution Bootstrap from the plan:
   - Commit ONLY allowlisted `docs/plans/2026-12-26-phase-3-whiteboard-dsl-layout-plan.md` on `master` (NEVER stage `.agents/`, `.serena/`, or `docs/lecs-test/`).
   - Create isolated worktree `.worktrees\phase-3-whiteboard` on branch `phase-3-whiteboard`.
   - Inside `.worktrees\phase-3-whiteboard\frontend`, run `npm ci --silent` then `npm install --save-exact mathjax-full@3.2.2 --silent`.
   - Initialize the SDD workspace/ledger via `sdd-workspace.ps1` and write the pre-flight interface scan (`Task 1↔2`, `Task 2↔3`, `Task 3↔4`, `Task 1↔4`) to `<workspace>/progress.md`.
2. Execute Tasks 1 through 4 sequentially via `subagent-driven-development`:
   - Record `BASE = git rev-parse HEAD` and generate each brief via `task-brief.ps1`.
   - Dispatch a fresh implementer subagent (`TypeName: "self"`, explicit `Model` from the plan's Model Tiering table: Task 1/2/4 `Gemini Neon (Medium)`, Task 3 `Gemini Neon (High)`, no-subagents contract, allowlisted `git add <files>` only).
   - After `DONE`, package diffs via `review-package.ps1 -Exclude 'frontend/package-lock.json'` and dispatch a fresh task reviewer (`Gemini Helium (High)` for Tasks 1/2/4, `Gemini Neon (Medium)` for Task 3) checking Spec Compliance + Task Quality. Resolve all Critical/Important findings via the SDD fix loop before advancing.
   - Append each task completion line and deferred minors to `<workspace>/progress.md` immediately.
3. Run the final verification gate (real commands, real output):
   - Backend offline tests: `& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest backend\tests -m "not live" -q` (100% PASS, zero Phase 1/2 regressions).
   - Frontend tests + production build: `Set-Location frontend; npx vitest run --reporter=dot; if ($LASTEXITCODE -eq 0) { npm run build }` (100% PASS, `vite build` splits `equationSvg` / `mathjax-full` into a separate async chunk).
   - Live browser verification: start FastAPI (`:8000`) and Vite (`:5173`), dispatch Antigravity `browser` subagent (`Model: "flash"`) to `http://localhost:5173` to verify `OS Paging`, `AVL RL Rotation` (`replace_simplified`), `RISC Pipeline` (`open_branch`/`close_branch`), dark-mode colors (zero inverted white boxes), bottom-left `Pointing at:` HUD pill, `Eq: Unicode | SVG` toggle + reload persistence (then restore `unicode`), and `Save Board` writing valid `.excalidraw` JSON to `<Vault>/AI-Tutor/boards/` (clean up temporary smoke board afterward), then stop both dev servers.
4. Generate the whole-branch review package (`review-package.ps1 -Exclude 'frontend/package-lock.json' docs/plans/2026-12-26-phase-3-whiteboard-dsl-layout-plan.md <MERGE_BASE> HEAD`) and dispatch ONE fresh whole-branch reviewer on **`Gemini Neon (High)`** with the package, plan, spec, `## Review Focus` verbatim, and ledger rulings.
5. Finish via `finishing-a-development-branch`. Report exact backend/frontend test counts, `vite build` chunk check, live browser verification evidence, rulings made, and deferred minors.

## Scope Lock & Stop Conditions
- Touch ONLY `backend/` and `frontend/` inside `.worktrees\phase-3-whiteboard` (plus the single Bootstrap allowlisted commit of the Phase 3 plan on `master`). NEVER modify `docs/specs/*`, `DESIGN.md`, `AGENTS.md`, `spikes/`, or anything outside `<Vault>/AI-Tutor/`.
- NEVER run `git add -A` or `git add .`. NEVER commit `docs/lecs-test/`, `backend/config.local.json`, `.agents/`, `.serena/`, `backend/.venv/`, or `frontend/node_modules/`.
- NEVER install CUDA PyTorch or any package other than `mathjax-full@3.2.2`.
- STOP and ask the user ONLY before: installing any package beyond `mathjax-full@3.2.2`, destructive/irreversible actions, or merging/pushing branches.
```
