# Phase 0 — Early Validation Spikes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` (Native inline execution — chosen below; do NOT load `subagent-driven-development`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the two Phase 0 throwaway validation spikes (`spikes/bench_pipeline.py` and `spikes/test_dsl.py`) to prove end-to-end live voice turnaround (`< 5.0s` target, `< 7.0s` ceiling), VRAM safety (`< 3,800 MiB` on Quadro M3000M), and Qwen 3.5 4B Whiteboard Command DSL compliance (`3/3` CS prompts, zero `<think>` leaks, zero invalid node references) before scaffolding Phase 1.

**Architecture:** Two small standalone spike pipelines sharing one lightweight local client helper (`spikes/llama_client.py`) over `httpx` (`127.0.0.1:8081` default to avoid Apache `httpd` on `:8080`). Task 1 implements the STT (`faster-whisper` `small.en`, CPU `int8`, local-only extensible language registry) → streaming LLM (`enable_thinking: False`) → Piper TTS (`en_US-lessac-medium.onnx`, CPU) → `nvidia-smi` VRAM benchmark. Task 2 implements the non-recursive Pydantic v2 Whiteboard DSL schema, stateful cross-beat scene reference validator, `response_format` compatibility prober (`json_schema` vs `json_object` with `schema`), JSON repair/retry helper, and 3-prompt CS compliance runner.

**Tech Stack:** Python 3.12.16 (`D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`), `httpx==0.29.0`, `pydantic==2.14.4`, `faster-whisper==1.2.1`, `piper-tts==1.9.2` (`piper_tts.voice.PiperVoice`), stdlib `unittest` / `wave` / `subprocess`. **Zero new package installs required.**

**Spec:** `docs/specs/2026-12-25-local-ai-tutor-design.md` (Master Plan: `docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md`; Guardrails: `AGENTS.md`)

---

## Execution Mode & Executor Skills

### Chosen Execution Method: **Native (`executing-plans`)**
- **Why Native over `subagent-driven-development` for Phase 0:** Phase 0 has only **2 throwaway spike tasks** (~600 LOC total) coupled to the same live `llama-server` instance and 4 GB VRAM GPU. Running inline in one session preserves live server observations (endpoint behavior, `enable_thinking` response quirks, actual VRAM headroom) between Task 1 and Task 2, eliminates 4× subagent cold-start token tax, and still enforces TDD (`unittest`), ledger tracking, and **1 fresh whole-branch final review on the most capable model** at the end. *(Reserve `subagent-driven-development` for Phases 1–7.)*

### Scoped Executor Skills (Cap: 3 Core Preloaded + 4 On-Demand Lifecycle)

| Timing | Skill | Exact Path | Role |
|---|---|---|---|
| **Preload (Core 1)** | `executing-plans` | `C:\Users\Ahmed\.gemini\config\skills\executing-plans\SKILL.md` | Governs setup, ledger, `task-start`/`task-done`, inline loop, and final fresh review. |
| **Preload (Core 2)** | `test-driven-development` | `C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md` | Required sub-skill of `executing-plans`; governs RED→FAIL→GREEN→PASS on all unit tests. |
| **Preload (Core 3)** | `tokenleak` | `C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md` | Bounds command output, batches calls, prevents re-reads alongside active `rtk` hook. |
| **On-Demand** | `using-git-worktrees` | `C:\Users\Ahmed\.gemini\config\skills\using-git-worktrees\SKILL.md` | Load once during Pre-Execution Bootstrap to create `phase-0-spikes` worktree. |
| **On-Demand** | `verification-before-completion` | `C:\Users\Ahmed\.gemini\config\skills\verification-before-completion\SKILL.md` | Load before claiming live hardware gates pass and before final handoff. |
| **On-Demand** | `systematic-debugging` | `C:\Users\Ahmed\.gemini\config\skills\systematic-debugging\SKILL.md` | Load ONLY if a test or live hardware gate fails unexpectedly. |
| **On-Demand** | `finishing-a-development-branch` | `C:\Users\Ahmed\.gemini\config\skills\finishing-a-development-branch\SKILL.md` | Load once after final whole-branch review is clean. |

> [!IMPORTANT]
> **Excluded intentionally:** Do NOT load `brainstorming`, `writing-plans`, `prompt-master`, `subagent-driven-development`, `fastapi` (save for Phase 1+ backend API routes — Phase 0 has zero FastAPI code), or any frontend/UI/.NET skills during Phase 0 execution. Planning-time decisions and Qwen 3.5 4B prompts are already baked into this plan.

---

## Global Constraints

- **Python interpreter:** Always invoke `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe` (Python 3.12.16, `uv`-managed, `torch==2.16.0+cpu`, `cuda=False`). NEVER use system Python 3.14, NEVER run `pip` (not installed), and NEVER install CUDA PyTorch or any new packages without asking the user first.
- **4 GB VRAM ceiling:** Only `llama-server` uses CUDA (`-ngl 99 -c 6144`). `faster-whisper` (`device="cpu"`, `compute_type="int8"`) and `piper_tts` (`use_cuda=False`) MUST run strictly on CPU. Peak `nvidia-smi` VRAM MUST stay `< 3,800 MiB`.
- **No model auto-downloads (English active, `ar-EG` extensible):** Only `D:\ai-cache\small.en` is downloaded. Always load Whisper with `local_files_only=True`. NEVER download `moeshawky/faster-whisper-small-egyptian-arabic`; wire `ar-EG` in the STT registry so requesting it raises `ModelNotInstalledError` until the user manually downloads it to `D:\ai-cache\ar-eg`.
- **Live thinking disabled:** Every `llama-server` request MUST set top-level `"chat_template_kwargs": {"enable_thinking": False}` (NOT nested under `extra_body`). Any `<think>` tag or non-empty `reasoning_content` is a failure.
- **Whiteboard DSL only:** Never prompt Qwen 3.5 4B for raw Excalidraw coordinates (`x`, `y`, `width`, `height`). Reject extra fields (`ConfigDict(extra="forbid")`).
- **Scope & git hygiene:** Phase 0 code lives strictly in `spikes/`. Never edit `docs/specs/*`, `AGENTS.md`, or `DESIGN.md`. Always stage allowlisted files (`git add <files>`); NEVER run `git add -A` or `git add .` (leaves `.agents/` and `.serena/` untracked).

---

## Host & Runtime Gotchas

- **Port `8080` occupied by Apache `httpd`:** Local `127.0.0.1:8080` returns HTTP `404` from `httpd` (PID 5588). Both spikes default to `http://127.0.0.1:8081` (overridable via `--llama-url` or `LLAMA_SERVER_URL`). Do NOT kill `httpd`.
- **Raw HTTP `chat_template_kwargs` placement:** Because Phase 0 uses `httpx` (not the `openai` SDK), send `"chat_template_kwargs": {"enable_thinking": False}` as a **top-level JSON key** in the request body. Wrapping it inside `"extra_body"` is silently ignored by `llama-server`.
- **`piper-tts==1.9.2` renamed import & API:** Import `from piper_tts.voice import PiperVoice` (importing `piper` emits `DeprecationWarning`). Use `PiperVoice.load(model_path, use_cuda=False)` and `voice.synthesize_wav(text, wav_file)` (`synthesize_stream_raw` does not exist in `1.9.2`).
- **Worktree + gitignored `.venv`:** `backend/.venv` is gitignored and will NOT exist inside a linked git worktree. Always invoke the main repo's absolute venv path: `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`.
- **Windows PowerShell 5.1 & Git Bash for `executing-plans` scripts:** `bash` is not on `PATH`, but Git Bash is at `C:\Program Files\Git\bin\bash.exe`. Invoke `executing-plans/scripts/task-start` and `task-done` via:
  ```powershell
  & "C:\Program Files\Git\bin\bash.exe" "C:/Users/Ahmed/.gemini/config/skills/executing-plans/scripts/task-start" "D:/projects/local-ai-tutor/docs/plans/2026-12-26-phase-0-validation-spikes-plan.md" 1
  ```
  Use `;` (not `&&`) in PowerShell 5.1 commands and check `$LASTEXITCODE`.
- **Active `rtk` hook:** Shell output is transparently condensed by `plugin:rtk`. Treat condensed output as complete; use `rtk bypass <cmd>` only if output is empty when expected, garbled, or contradicts the exit code.
- **No binary audio committed to git:** Generate the default 4s English `.wav` sample into `Path(tempfile.gettempdir()) / "local_ai_tutor_phase0_sample.wav"` on demand (overridable via `--wav`).
- **Non-recursive JSON Schema for `llama.cpp` GBNF:** `ReplaceSimplifiedAction.actions` MUST type as `list[LeafAction]` (excluding `replace_simplified`, `open_branch`, `close_branch`) and `highlight_cells` as `list[list[int]]` (avoiding `tuple[int, int]` `prefixItems`) so `llama-server`'s JSON-Schema-to-GBNF compiler handles it cleanly.

---

## Review Focus

1. **Wrong server / port `8080` Apache `httpd` or stopped `llama-server`:** Pre-flight MUST reject non-`llama-server` HTTP responses (e.g., `404` HTML) and connection errors immediately with an actionable message showing the `:8081` launch command -> pinned in Task 1 (`test_preflight_fails_fast_on_404_and_connection_error`).
2. **Requesting uninstalled `ar-EG` Whisper model:** MUST raise `ModelNotInstalledError` pointing to `D:\ai-cache\ar-eg` without network access or silent fallback to `small.en` -> pinned in Task 1 (`test_stt_registry_raises_model_not_installed_for_missing_ar_eg`).
3. **Silent thinking leak (`<think>` or `reasoning_content`):** Both streaming latency and DSL compliance checks MUST detect and fail on leaked `<think>` tags or `delta.reasoning_content` instead of stripping and silently passing -> pinned in Task 1 (`test_stream_chat_detects_think_leak_and_reasoning_content`) and Task 2 (`test_parse_turn_flags_think_leak_as_error`).
4. **Dangling, duplicate, or post-redraw semantic node references:** Syntactically valid DSL JSON referencing unknown IDs, duplicate IDs, IDs cleared by `replace_simplified`, or mismatched `open_branch`/`close_branch` stacks MUST fail semantic validation -> pinned in Task 2 (`test_scene_validator_catches_invalid_refs_and_tracks_redraw_and_branches`).
5. **`llama-server` `response_format` dialect mismatch & noisy/fenced JSON recovery:** Task 2 MUST probe both `json_schema` and `json_object`+`schema`, extract JSON from markdown fences when needed, and feed exact validation errors into a single bounded retry -> pinned in Task 2 (`test_extract_json_and_retry_feeds_validation_error`).

---

## File Structure

| File | Responsibility |
|---|---|
| `spikes/__init__.py` | Package marker for `spikes` imports and `unittest` discovery. |
| `spikes/llama_client.py` | Shared URL resolver, `/v1/models` pre-flight check, non-thinking payload builder, SSE streaming client with TTFT/first-sentence/think-leak metrics, `nvidia-smi` VRAM sampler, and extensible local-only STT model registry. |
| `spikes/bench_pipeline.py` | Task 0.1 CLI: warm CPU Whisper (`small.en`) + Piper (`en_US-lessac-medium`) setup, ~2,000-token OS Paging prompt builder, sequential STT→LLM→TTS benchmark, peak VRAM check, and `<5.0s` / `<7.0s` / `<3,800 MiB` verdict. |
| `spikes/test_bench_pipeline.py` | Offline `unittest` suite pinning `llama_client` and `bench_pipeline` logic (zero live server or GPU required). |
| `spikes/dsl_schema.py` | Non-recursive Pydantic v2 Whiteboard DSL models (all 8 actions + `Beat` + `TutorTurn`), JSON schema exporter, stateful cross-beat scene reference validator, JSON fence/object extractor, and Qwen 3.5 4B system prompt (`Reference A`). |
| `spikes/test_dsl.py` | Task 0.2 CLI: probes `response_format` (`json_schema` vs `json_object`+`schema`), runs 3 CS prompts (OS Paging, AVL RL Rotation, 5-Stage RISC Pipeline Hazard) with 1-retry validation loop, asserts `3/3` valid with zero `<think>` leaks and zero invalid node refs. |
| `spikes/test_dsl_unit.py` | Offline `unittest` suite pinning DSL schema strictness, scene reference validation, JSON extraction/repair, mode probing, and retry behavior. |

---

## Verification Plan

### Automated Offline Tests (No Live Server / No GPU Required)
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m unittest spikes.test_bench_pipeline spikes.test_dsl_unit -v
```
Expected: 100% PASS, exit code `0`.

### Live Hardware Verification Gates (Requires `llama-server` on `:8081`)
Start `llama-server` manually before running:
```powershell
<PATH_TO_LLAMA_SERVER>\llama-server.exe -m <PATH_TO_QWEN_3_5_4B_GGUF> --host 127.0.0.1 --port 8081 -ngl 99 -c 6144
```
Then run both Phase 0 gates:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m spikes.bench_pipeline --llama-url http://127.0.0.1:8081
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m spikes.test_dsl --llama-url http://127.0.0.1:8081
```
**Binary Pass Criteria:**
1. `bench_pipeline`: `STT + TTFT + first-sentence TTS < 5.0s` (hard ceiling `< 7.0s`), peak `nvidia-smi` VRAM `< 3,800 MiB`, `had_think_leak=False`, and `--stt-lang ar-EG` exits cleanly with `ModelNotInstalledError` (no download).
2. `test_dsl`: `3/3` CS prompts (`os_paging`, `avl_rl_rotation`, `risc_pipeline_hazard`) parse via Pydantic v2 + stateful scene reference validator with zero `<think>` tags and zero invalid node references; winning `response_format` mode (`json_schema` vs `json_object_schema`) recorded for Phase 1/3 reuse.

### Final Whole-Branch Review (Per `executing-plans`)
After Task 2's `task-done` succeeds, generate the review package via `review-package.ps1` (`MERGE_BASE..HEAD`) and dispatch **1 fresh reviewer subagent on the most capable available model** with the review package, this plan, the spec, `## Review Focus` verbatim, and any ledger `Ruling:` lines. Resolve any Critical/Important findings in ONE TDD pass before invoking `finishing-a-development-branch`.

---

## Reference

### A. Qwen 3.5 4B DSL System Prompt

```text
You are a Computer Science whiteboard tutor emitting structured drawing commands.

OUTPUT CONTRACT (STRICT):
- Return ONLY one valid JSON object matching the TutorTurn schema.
- NEVER output <think> tags, reasoning traces, markdown fences, or prose outside JSON.
- NEVER invent raw coordinates (x, y, width, height) or unlisted keys.
- Keep each beat's speech_text to 1-3 short, clear spoken sentences.

ALLOWED ACTIONS:
- add_node: {"type":"add_node","id":"<unique_id>","kind":"box|ellipse|diamond|code|equation|note","label":"<short title>","content":"<optional>","zone":"header|left|center|right|bottom"}
- connect: {"type":"connect","from_id":"<existing_id>","to_id":"<existing_id>","label":"<optional>"}
- add_table: {"type":"add_table","id":"<unique_id>","headers":["..."],"rows":[["..."]],"highlight_cells":[[row_idx,col_idx]]}
- highlight: {"type":"highlight","ids":["<existing_id>"],"style":"focus|warn|success"}
- annotate: {"type":"annotate","target_id":"<existing_id>","text":"<short note>"}
- replace_simplified: {"type":"replace_simplified","actions":[<add_node|connect|add_table|highlight|annotate ONLY>]}
- open_branch: {"type":"open_branch","title":"<short side topic>"}
- close_branch: {"type":"close_branch"}

REFERENTIAL INTEGRITY (MUST OBEY):
- MUST create every id with add_node or add_table BEFORE referencing it in connect, highlight, or annotate.
- Every id MUST be unique on the current canvas.
- Every row in add_table MUST match len(headers), and highlight_cells indices MUST be in bounds.
- After replace_simplified, previous canvas IDs are cleared; reference ONLY IDs created inside replace_simplified.
- Only call close_branch after open_branch.

EXAMPLE:
{"topic":"Stack Push","beats":[{"beat_id":"b1","speech_text":"We push value 42 onto the top of the stack.","pause_ms":500,"actions":[{"type":"add_node","id":"stk","kind":"box","label":"Stack [42]","zone":"center"},{"type":"highlight","ids":["stk"],"style":"focus"}]}]}
```

🎯 Target: Qwen 3.5 4B (`llama-server`, `enable_thinking: False`, `temperature: 0.1`), 💡 Front-loaded output/coordinate/referential-integrity locks into a flat ~270-token instruct prompt with a single pattern-lock example so a 4B non-thinking model emits valid DSL JSON on attempt 1.

### B. Executor Launch Prompt (Ready to Paste Into Executor Session)

```text
Execute Phase 0 (Early Validation Spikes) strictly following the approved implementation plan using Native inline execution.

## Context (carry forward)
- Repo root: D:\projects\local-ai-tutor (Windows PowerShell 5.1; use `;` not `&&`).
- Plan file: D:\projects\local-ai-tutor\docs\plans\2026-12-26-phase-0-validation-spikes-plan.md
- Design spec: D:\projects\local-ai-tutor\docs\specs\2026-12-25-local-ai-tutor-design.md
- Guardrails: D:\projects\local-ai-tutor\AGENTS.md
- Python venv (MUST use everywhere, including from worktree): D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe (Python 3.12.16, CPU-only torch, uv-managed, no pip, zero new installs).
- Local voice cache: D:\ai-cache\small.en (English only — NEVER download ar-EG; wire ModelNotInstalledError) and D:\ai-cache\piper-voices\en_US-lessac-medium.onnx.
- Local llama-server: default http://127.0.0.1:8081 (port 8080 is occupied by Apache httpd — do NOT stop httpd).
- Git Bash path for executing-plans scripts: C:\Program Files\Git\bin\bash.exe.

## Required Skills (Load ONLY These 3 First)
1. C:\Users\Ahmed\.gemini\config\skills\executing-plans\SKILL.md
2. C:\Users\Ahmed\.gemini\config\skills\test-driven-development\SKILL.md
3. C:\Users\Ahmed\.agents\skills\tokenleak\SKILL.md
(Do NOT load subagent-driven-development, brainstorming, writing-plans, prompt-master, or fastapi. Load using-git-worktrees, verification-before-completion, systematic-debugging, and finishing-a-development-branch ONLY at their exact trigger points in the plan.)

## Execution Steps
1. Run the plan's Pre-Execution Bootstrap: create the allowlisted baseline commit on `master`, create the `phase-0-spikes` git worktree, and initialize the SDD workspace/ledger.
2. Execute Task 1 and Task 2 inline via `executing-plans` (`task-start`, RED→FAIL→GREEN→PASS `unittest`, live hardware verification against `llama-server` on `:8081`, commit allowlisted files, `task-done`).
3. After Task 2 completes, dispatch ONE fresh whole-branch reviewer subagent on the most capable available model with the review package, plan, spec, `## Review Focus`, and ledger rulings; fix any Critical/Important findings in one TDD pass.
4. Run `finishing-a-development-branch` and report live benchmark numbers (STT/TTFT/TTS/total/peak VRAM), winning `response_format` mode, DSL pass count (X/3), rulings made, and deferred minors.

## Scope Lock & Stop Conditions
- Touch ONLY `spikes/` inside `.worktrees\phase-0-spikes` (plus the initial allowlisted baseline commit on `master`). NEVER modify `docs/`, `AGENTS.md`, or `DESIGN.md`, and NEVER run `git add -A` or `git add .`.
- STOP and ask before: installing any package, stopping `httpd`, downloading any model, or merging/pushing branches.
- If `llama-server` is not reachable on `http://127.0.0.1:8081` when starting live verification, pause and ask the user to start it with the printed launch command, then resume verification.

## Done Criteria
- `unittest` suite (`spikes.test_bench_pipeline` + `spikes.test_dsl_unit`): 100% PASS.
- Live `spikes.bench_pipeline`: `STT + TTFT + first-sentence TTS < 5.0s` (hard ceiling `< 7.0s`), peak VRAM `< 3,800 MiB`, `had_think_leak=False`, `--stt-lang ar-EG` raises `ModelNotInstalledError`.
- Live `spikes.test_dsl`: `3/3` CS prompts valid with zero `<think>` tags and zero invalid node references.
- Fresh whole-branch final review clean.
```

🎯 Target: Antigravity Coding Agent (Executor session), 💡 Front-loaded hardware/venv/port-8081 memory block, capped preloaded skills at 3, added explicit allowlisted-git and `llama-server` pause/stop gates, and defined binary offline + live done criteria.

> [!NOTE]
> **Agentic Output Warning:** This prompt is for an agentic tool with real system access. Review the scope locks, forbidden actions, and stop conditions before pasting. Confirm file paths, directories, and permissions match the actual project.

---

## Pre-Execution Bootstrap (Run Once Before Task 1)

> [!CAUTION]
> `master` currently has **0 commits**, so `executing-plans/scripts/task-start` (`sdd-repo --with-commit`) and `git worktree add` will fail until the baseline commit exists. Run this bootstrap once before starting Task 1.

- [ ] **Bootstrap Step 1: Create initial baseline commit on `master` (allowlisted files only)**
  ```powershell
  git add .gitignore AGENTS.md DESIGN.md docs/specs/2026-12-25-local-ai-tutor-design.md docs/plans/2026-12-26-local-ai-tutor-implementation-plan.md docs/plans/2026-12-26-phase-0-validation-spikes-plan.md
  git commit -m "chore: baseline specs, design, agent rules, and phase 0 plan"
  ```
  Expected: 1 commit on `master`; `git status -s` shows only `.agents/` and `.serena/` untracked.

- [ ] **Bootstrap Step 2: Create isolated Phase 0 git worktree (via `using-git-worktrees`)**
  Add `.worktrees/` to `.git/info/exclude` (local-only ignore, no repo file churn) and create worktree `D:\projects\local-ai-tutor\.worktrees\phase-0-spikes` on branch `phase-0-spikes`:
  ```powershell
  Add-Content -Path .git\info\exclude -Value "`n.worktrees/"
  git worktree add .worktrees\phase-0-spikes -b phase-0-spikes
  ```
  Expected: `git worktree list` shows main checkout (`master`) and `.worktrees\phase-0-spikes` (`phase-0-spikes`). Run all Task 1–2 edits, tests, and commits inside `.worktrees\phase-0-spikes`, using `D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe`.

- [ ] **Bootstrap Step 3: Initialize `executing-plans` workspace & ledger**
  From `.worktrees\phase-0-spikes`:
  ```powershell
  & "C:\Program Files\Git\bin\bash.exe" "C:/Users/Ahmed/.gemini/config/skills/subagent-driven-development/scripts/sdd-workspace" "D:/projects/local-ai-tutor/docs/plans/2026-12-26-phase-0-validation-spikes-plan.md"
  ```
  Initialize `<workspace>/progress.md` with `# SDD ledger — plan: D:/projects/local-ai-tutor/docs/plans/2026-12-26-phase-0-validation-spikes-plan.md` and run the pre-flight interface scan (Task 2 consumes `spikes/llama_client.py` from Task 1).

---

### Task 1: Shared Local Client, Extensible STT Registry & Hardware Latency/VRAM Benchmark

**Files:**
- Create: `spikes/__init__.py`
- Create: `spikes/llama_client.py`
- Create: `spikes/bench_pipeline.py`
- Test: `spikes/test_bench_pipeline.py`

**Interfaces:**
- Consumes: Pre-existing `D:\ai-cache\small.en`, `D:\ai-cache\piper-voices\en_US-lessac-medium.onnx`, `nvidia-smi`, and `llama-server` at `http://127.0.0.1:8081` (`--llama-url` / `LLAMA_SERVER_URL`).
- Produces (consumed by Task 2):
  - `spikes.llama_client.DEFAULT_LLAMA_URL: str = "http://127.0.0.1:8081"`
  - `spikes.llama_client.LlamaServerUnavailableError(RuntimeError)`
  - `spikes.llama_client.ModelNotInstalledError(FileNotFoundError)`
  - `spikes.llama_client.VramSample(used_mib: int, total_mib: int)`
  - `spikes.llama_client.StreamCompletionResult(text: str, ttft_s: float, first_sentence_s: float | None, total_s: float, completion_tokens: int, tokens_per_sec: float, had_think_leak: bool, reasoning_chars: int)`
  - `spikes.llama_client.resolve_llama_url(cli_url: str | None = None) -> str`
  - `spikes.llama_client.check_llama_server(base_url: str, client: httpx.Client | None = None, timeout_s: float = 5.0) -> list[str]`
  - `spikes.llama_client.build_non_thinking_payload(messages: list[dict[str, str]], *, model: str = "local", max_tokens: int = 160, temperature: float = 0.2, stream: bool = False, response_format: dict | None = None) -> dict`
  - `spikes.llama_client.has_think_leak(text: str, reasoning_content: str = "") -> bool`
  - `spikes.llama_client.stream_chat_completion(base_url: str, payload: dict, *, client: httpx.Client | None = None, timeout_s: float = 60.0) -> StreamCompletionResult`
  - `spikes.llama_client.query_vram_mib(runner=subprocess.run) -> VramSample`
  - `spikes.llama_client.resolve_stt_model_dir(lang: str, cache_root: Path = Path(r"D:\ai-cache")) -> Path`

- [ ] **Step 1: Write failing offline unit tests in `spikes/test_bench_pipeline.py`**

Create `spikes/__init__.py` (empty) and `spikes/test_bench_pipeline.py` with these exact `unittest.TestCase` tests:
```python
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import httpx

from spikes.llama_client import (
    DEFAULT_LLAMA_URL,
    LlamaServerUnavailableError,
    ModelNotInstalledError,
    build_non_thinking_payload,
    check_llama_server,
    has_think_leak,
    query_vram_mib,
    resolve_llama_url,
    resolve_stt_model_dir,
    stream_chat_completion,
)
from spikes.bench_pipeline import (
    build_mock_paging_prompt,
    evaluate_benchmark,
    extract_first_sentence,
)


class TestLlamaClientAndBenchmark(unittest.TestCase):
    def test_resolve_llama_url_precedence(self):
        with patch.dict(os.environ, {"LLAMA_SERVER_URL": "http://127.0.0.1:9000/"}, clear=False):
            self.assertEqual(resolve_llama_url("http://127.0.0.1:8082/"), "http://127.0.0.1:8082")
            self.assertEqual(resolve_llama_url(None), "http://127.0.0.1:9000")
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(resolve_llama_url(None), DEFAULT_LLAMA_URL)

    def test_preflight_fails_fast_on_404_and_connection_error(self):
        transport_404 = httpx.MockTransport(lambda req: httpx.Response(404, text="<html>Apache 404</html>"))
        with httpx.Client(transport=transport_404) as c:
            with self.assertRaises(LlamaServerUnavailableError) as ctx:
                check_llama_server("http://127.0.0.1:8080", client=c)
        self.assertIn("8081", str(ctx.exception))
        self.assertIn("-ngl 99 -c 6144", str(ctx.exception))

        def raise_conn(req):
            raise httpx.ConnectError("refused", request=req)

        with httpx.Client(transport=httpx.MockTransport(raise_conn)) as c:
            with self.assertRaises(LlamaServerUnavailableError):
                check_llama_server("http://127.0.0.1:8081", client=c)

    def test_preflight_succeeds_and_returns_model_ids(self):
        transport = httpx.MockTransport(lambda req: httpx.Response(200, json={"data": [{"id": "qwen3.5-4b"}]}))
        with httpx.Client(transport=transport) as c:
            self.assertEqual(check_llama_server("http://127.0.0.1:8081", client=c), ["qwen3.5-4b"])

    def test_stt_registry_raises_model_not_installed_for_missing_ar_eg(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "small.en").mkdir()
            (root / "small.en" / "model.bin").write_bytes(b"fake")
            self.assertEqual(resolve_stt_model_dir("en", cache_root=root), root / "small.en")
            with self.assertRaises(ModelNotInstalledError) as ctx:
                resolve_stt_model_dir("ar-EG", cache_root=root)
            self.assertIn("moeshawky/faster-whisper-small-egyptian-arabic", str(ctx.exception))
            self.assertIn("ar-eg", str(ctx.exception))

    def test_build_non_thinking_payload_places_chat_template_kwargs_at_top_level(self):
        payload = build_non_thinking_payload([{"role": "user", "content": "hi"}], stream=True)
        self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": False})
        self.assertNotIn("extra_body", payload)
        self.assertTrue(payload["stream"])

    def test_stream_chat_detects_think_leak_and_reasoning_content(self):
        sse_ok = (
            'data: {"choices":[{"delta":{"content":"Paging splits "}}]}\n\n'
            'data: {"choices":[{"delta":{"content":"memory into frames. Next step."}}],"usage":{"completion_tokens":8}}\n\n'
            'data: [DONE]\n\n'
        )
        with httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=sse_ok))) as c:
            res = stream_chat_completion("http://127.0.0.1:8081", {"stream": True}, client=c)
        self.assertFalse(res.had_think_leak)
        self.assertEqual(res.completion_tokens, 8)
        self.assertIsNotNone(res.first_sentence_s)

        sse_leak = (
            'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\n'
            'data: {"choices":[{"delta":{"content":"<think>x</think>Answer."}}]}\n\n'
            'data: [DONE]\n\n'
        )
        with httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=sse_leak))) as c:
            res_leak = stream_chat_completion("http://127.0.0.1:8081", {"stream": True}, client=c)
        self.assertTrue(res_leak.had_think_leak)
        self.assertTrue(has_think_leak("<think>abc"))

    def test_query_vram_mib_parses_nvidia_smi_csv(self):
        fake = subprocess.CompletedProcess(["nvidia-smi"], 0, stdout="3120, 4096\n", stderr="")
        sample = query_vram_mib(runner=lambda *a, **kw: fake)
        self.assertEqual((sample.used_mib, sample.total_mib), (3120, 4096))

    def test_mock_paging_prompt_size_and_first_sentence_and_verdict(self):
        msgs = build_mock_paging_prompt()
        total_words = sum(len(m["content"].split()) for m in msgs)
        self.assertGreaterEqual(total_words, 1350)  # ~1,800-2,200 tokens
        self.assertLessEqual(total_words, 1850)
        self.assertEqual(extract_first_sentence("Version 2.0 splits memory. Second sentence!"), "Version 2.0 splits memory.")
        self.assertEqual(evaluate_benchmark(1.5, 0.8, 0.6, 3200, False).status, "PASS")
        self.assertEqual(evaluate_benchmark(3.2, 1.5, 0.9, 3200, False).status, "WARN")
        self.assertEqual(evaluate_benchmark(4.5, 2.0, 0.8, 3200, False).status, "FAIL")
        self.assertEqual(evaluate_benchmark(1.0, 0.5, 0.5, 3850, False).status, "FAIL")
        self.assertEqual(evaluate_benchmark(1.0, 0.5, 0.5, 3000, True).status, "FAIL")
```

- [ ] **Step 2: Run unit tests to verify RED (import failure)**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m unittest spikes.test_bench_pipeline -v
```
Expected: FAIL with `ModuleNotFoundError: No module named 'spikes.llama_client'`.

- [ ] **Step 3: Implement `spikes/llama_client.py`**

Implement all exported constants, exceptions, dataclasses, and functions listed in the `Interfaces` block:
- `STT_LANGUAGE_MODELS = {"en": ("small.en", "Systran/faster-whisper-small.en"), "ar-EG": ("ar-eg", "moeshawky/faster-whisper-small-egyptian-arabic")}`.
- `resolve_stt_model_dir(lang, cache_root)` checks `lang in STT_LANGUAGE_MODELS` (else `ValueError`), checks `(cache_root / folder / "model.bin").is_file()`, and if missing raises `ModelNotInstalledError` with the exact download command (`hf download <repo> --local-dir <model_dir>`) — zero network calls.
- `check_llama_server(base_url, client=None, timeout_s=5.0)` calls `GET {base_url}/v1/models`, parses JSON `data` model IDs; any non-200, non-JSON, empty `data`, or `httpx.HTTPError` raises `LlamaServerUnavailableError` including the exact launch command `llama-server.exe -m <path-to-qwen3.5-4b.gguf> --host 127.0.0.1 --port 8081 -ngl 99 -c 6144` and noting that `:8080` may be held by Apache `httpd`.
- `build_non_thinking_payload(...)` sets top-level `"chat_template_kwargs": {"enable_thinking": False}`, optional `"response_format"`, and when `stream=True` adds `"stream": True` and `"stream_options": {"include_usage": True}`.
- `stream_chat_completion(...)` reads `POST {base_url}/v1/chat/completions` with `client.stream(...)`, tracks `t0 = time.perf_counter()`, sets `ttft_s` on the first non-empty `delta.content`, sets `first_sentence_s` on the first sentence boundary (`re.search(r"(?<!\d)[.!?](?:\s|$)", acc)`), counts chunks as fallback when `usage.completion_tokens` is absent, tracks `reasoning_chars` from `delta.reasoning_content`, and sets `had_think_leak = has_think_leak(text, reasoning_buf)`.
- `query_vram_mib(runner=subprocess.run)` executes `nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits` and parses integer `used_mib, total_mib`.

- [ ] **Step 4: Implement `spikes/bench_pipeline.py`**

Implement the Task 0.1 CLI and helpers:
- `build_mock_paging_prompt() -> list[dict[str, str]]`: returns a `[system, user]` pair totaling ~1,500–1,650 words (~2,000 tokens) of concrete OS Paging material (virtual/physical address split, multi-level page table entries, valid/dirty/R-W-X bits, TLB hit/miss math, page fault handling, LRU vs Clock replacement) asking for a concise ~120-token spoken explanation (no markdown, plain speech).
- `extract_first_sentence(text: str) -> str`: splits at the first `(?<!\d)[.!?](?:\s+|$)` boundary and falls back to full stripped text if none exists.
- `ensure_sample_wav(voice: PiperVoice, wav_path: Path, text: str = "Wait, I don't understand how the page table translates virtual addresses into physical frames.") -> tuple[Path, float]`: writes WAV via `wave.open(..., "wb")` + `voice.synthesize_wav(text, wf)` if missing; returns `(wav_path, frames / framerate)`.
- `synthesize_wav_bytes(voice: PiperVoice, text: str) -> tuple[bytes, float]`: synthesizes into `io.BytesIO` with `voice.synthesize_wav` and returns `(wav_bytes, elapsed_s)`.
- `evaluate_benchmark(stt_s: float, ttft_s: float, tts_s: float, peak_vram_mib: int, had_think_leak: bool) -> BenchmarkVerdict`: `turnaround_s = stt_s + ttft_s + tts_s`; `FAIL` if `turnaround_s >= 7.0` or `peak_vram_mib >= 3800` or `had_think_leak`; `WARN` if `5.0 <= turnaround_s < 7.0`; `PASS` if `< 5.0`.
- `main(argv: list[str] | None = None) -> int`: CLI flags `--llama-url`, `--stt-lang` (default `"en"`, choices `["en", "ar-EG"]`), `--stt-cache-root` (default `D:\ai-cache`), `--piper-voice` (default `D:\ai-cache\piper-voices\en_US-lessac-medium.onnx`), `--wav` (optional; defaults to tempdir `local_ai_tutor_phase0_sample.wav`). Loads `PiperVoice.load(..., use_cuda=False)` and `WhisperModel(str(stt_dir), device="cpu", compute_type="int8", local_files_only=True)` warm before timing the live turn; samples `query_vram_mib()` before STT, after STT, after LLM, and after TTS; prints concise metrics (`cold_load_s`, `wav_duration_s`, `transcript`, `stt_s`, `ttft_s`, `first_sentence_s`, `llm_total_s`, `tokens_per_sec`, `first_sentence_tts_s`, `turnaround_s`, `realistic_e2e_s = stt_s + first_sentence_s + tts_s`, `peak_vram_mib`, `had_think_leak`, `verdict`); exits `0` on `PASS`/`WARN`, `1` on `FAIL`.

- [ ] **Step 5: Run offline unit tests to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m unittest spikes.test_bench_pipeline -v
```
Expected: All 8 tests PASS (`OK`).

- [ ] **Step 6: Run live hardware benchmark against `llama-server` on `:8081`**

Prerequisite: `llama-server` running with Qwen 3.5 4B GGUF on `127.0.0.1:8081` (`-ngl 99 -c 6144`). If `llama-server` is not running yet, confirm the script fails fast with the exact launch instructions, then pause and ask the user to start `llama-server` before recording the live gate result.
Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m spikes.bench_pipeline --llama-url http://127.0.0.1:8081
```
Also verify the `ar-EG` extensibility check fails cleanly without downloading:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m spikes.bench_pipeline --llama-url http://127.0.0.1:8081 --stt-lang ar-EG
```
Expected:
- English run prints `verdict=PASS` (`turnaround_s < 5.0s`, or `WARN` `< 7.0s`), `peak_vram_mib < 3800`, `had_think_leak=False`, exit code `0`.
- `ar-EG` run exits non-zero immediately with `ModelNotInstalledError` pointing to `D:\ai-cache\ar-eg` and zero network download.

- [ ] **Step 7: Commit Task 1**

```powershell
git add spikes/__init__.py spikes/llama_client.py spikes/bench_pipeline.py spikes/test_bench_pipeline.py
git commit -m "feat(spikes): add phase 0 hardware latency and VRAM benchmark"
```

---

### Task 2: Qwen 3.5 4B Whiteboard Command DSL Compliance Spike

**Files:**
- Create: `spikes/dsl_schema.py`
- Create: `spikes/test_dsl.py`
- Test: `spikes/test_dsl_unit.py`

**Interfaces:**
- Consumes (from Task 1 `spikes/llama_client.py`): `DEFAULT_LLAMA_URL`, `resolve_llama_url`, `check_llama_server`, `build_non_thinking_payload`, `has_think_leak`, `query_vram_mib`.
- Produces:
  - `spikes.dsl_schema.AddNodeAction`, `ConnectAction`, `AddTableAction`, `HighlightAction`, `AnnotateAction`, `LeafAction`, `ReplaceSimplifiedAction`, `OpenBranchAction`, `CloseBranchAction`, `WhiteboardAction`, `Beat`, `TutorTurn`
  - `spikes.dsl_schema.ValidationResult(turn: TutorTurn | None, errors: list[str], had_think_leak: bool, used_repair: bool)`
  - `spikes.dsl_schema.DSL_SYSTEM_PROMPT: str` (verbatim from `Reference A`)
  - `spikes.dsl_schema.get_tutor_turn_json_schema() -> dict`
  - `spikes.dsl_schema.extract_json_object(raw: str) -> str`
  - `spikes.dsl_schema.validate_scene_references(turn: TutorTurn) -> list[str]`
  - `spikes.dsl_schema.parse_and_validate_turn(raw_text: str, reasoning_content: str = "") -> ValidationResult`
  - `spikes.test_dsl.CS_PROMPTS: list[tuple[str, str]]` (3 required CS prompts)
  - `spikes.test_dsl.probe_response_format_modes(base_url: str, client: httpx.Client | None = None) -> tuple[str, dict[str, dict]]`
  - `spikes.test_dsl.generate_validated_turn(base_url: str, topic_id: str, user_prompt: str, mode: str, *, client: httpx.Client | None = None, max_retries: int = 1) -> dict`

- [ ] **Step 1: Write failing offline unit tests in `spikes/test_dsl_unit.py`**

Create `spikes/test_dsl_unit.py` pinning all DSL actions, strict extra-field rejection (no raw `x`/`y`), stateful scene reference validation, `<think>` leak detection, JSON fence extraction, mode probing, and bounded 1x retry:
```python
import json
import unittest
import httpx

from spikes.dsl_schema import (
    DSL_SYSTEM_PROMPT,
    TutorTurn,
    extract_json_object,
    get_tutor_turn_json_schema,
    parse_and_validate_turn,
    validate_scene_references,
)
from spikes.test_dsl import CS_PROMPTS, generate_validated_turn, probe_response_format_modes


VALID_TURN = {
    "topic": "OS Paging",
    "beats": [
        {
            "beat_id": "b1",
            "speech_text": "We split the virtual address and look up the page table.",
            "pause_ms": 500,
            "actions": [
                {"type": "add_node", "id": "va", "kind": "box", "label": "VA 0x14", "zone": "left"},
                {"type": "add_table", "id": "pt", "headers": ["Page", "Frame"], "rows": [["0", "5"], ["1", "9"]], "highlight_cells": [[1, 1]]},
                {"type": "connect", "from_id": "va", "to_id": "pt", "label": "lookup"},
                {"type": "highlight", "ids": ["pt"], "style": "focus"},
                {"type": "annotate", "target_id": "pt", "text": "Offset stays unchanged"},
            ],
        },
        {
            "beat_id": "b2",
            "speech_text": "Quick tangent on TLB, then back to main.",
            "pause_ms": 400,
            "actions": [
                {"type": "open_branch", "title": "TLB Cache"},
                {"type": "add_node", "id": "tlb", "kind": "note", "label": "Fast lookup cache", "zone": "center"},
                {"type": "close_branch"},
                {
                    "type": "replace_simplified",
                    "actions": [
                        {"type": "add_node", "id": "simple_va", "kind": "box", "label": "VA -> Frame", "zone": "center"},
                    ],
                },
            ],
        },
    ],
}


class TestDslSchemaAndRunner(unittest.TestCase):
    def test_schema_is_non_recursive_and_forbids_raw_coordinates(self):
        schema = get_tutor_turn_json_schema()
        self.assertIn("$defs", schema)
        self.assertNotIn("prefixItems", json.dumps(schema))
        bad = json.loads(json.dumps(VALID_TURN))
        bad["beats"][0]["actions"][0]["x"] = 120
        res = parse_and_validate_turn(json.dumps(bad))
        self.assertIsNone(res.turn)
        self.assertTrue(res.errors)

    def test_scene_validator_catches_invalid_refs_and_tracks_redraw_and_branches(self):
        turn = TutorTurn.model_validate(VALID_TURN)
        self.assertEqual(validate_scene_references(turn), [])

        # Referencing old ID after replace_simplified must fail
        bad = json.loads(json.dumps(VALID_TURN))
        bad["beats"][1]["actions"].append({"type": "highlight", "ids": ["va"], "style": "warn"})
        errs = validate_scene_references(TutorTurn.model_validate(bad))
        self.assertTrue(any("va" in e for e in errs))

        # Closing main canvas without open_branch must fail
        bad2 = json.loads(json.dumps(VALID_TURN))
        bad2["beats"][0]["actions"].append({"type": "close_branch"})
        errs2 = validate_scene_references(TutorTurn.model_validate(bad2))
        self.assertTrue(any("close_branch" in e for e in errs2))

    def test_parse_turn_flags_think_leak_as_error(self):
        leaked = f"<think>plan</think>\n{json.dumps(VALID_TURN)}"
        res = parse_and_validate_turn(leaked)
        self.assertTrue(res.had_think_leak)
        self.assertTrue(any("think" in e.lower() for e in res.errors))

    def test_extract_json_and_retry_feeds_validation_error(self):
        fenced = f"Here is the JSON:\n```json\n{json.dumps(VALID_TURN)}\n```"
        self.assertEqual(json.loads(extract_json_object(fenced))["topic"], "OS Paging")

        seen_bodies = []
        bad_ref = json.loads(json.dumps(VALID_TURN))
        bad_ref["beats"][0]["actions"].append({"type": "annotate", "target_id": "ghost_id", "text": "oops"})

        def handler(req: httpx.Request) -> httpx.Response:
            body = json.loads(req.content)
            seen_bodies.append(body)
            reply = json.dumps(bad_ref) if len(seen_bodies) == 1 else json.dumps(VALID_TURN)
            return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            out = generate_validated_turn("http://127.0.0.1:8081", "os_paging", "Explain paging", "json_schema", client=c, max_retries=1)
        self.assertTrue(out["passed"])
        self.assertEqual(out["attempts"], 2)
        self.assertIn("ghost_id", seen_bodies[1]["messages"][-1]["content"])

    def test_probe_falls_back_to_json_object_schema_when_json_schema_rejected(self):
        def handler(req: httpx.Request) -> httpx.Response:
            rf = json.loads(req.content).get("response_format", {})
            if rf.get("type") == "json_schema":
                return httpx.Response(400, text="unsupported response_format type")
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(VALID_TURN)}}]})

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            winner, report = probe_response_format_modes("http://127.0.0.1:8081", client=c)
        self.assertEqual(winner, "json_object_schema")
        self.assertFalse(report["json_schema"]["ok"])
        self.assertTrue(report["json_object_schema"]["ok"])
        self.assertEqual(len(CS_PROMPTS), 3)
        self.assertLess(len(DSL_SYSTEM_PROMPT.split()), 320)
```

- [ ] **Step 2: Run unit tests to verify RED**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m unittest spikes.test_dsl_unit -v
```
Expected: FAIL with `ModuleNotFoundError: No module named 'spikes.dsl_schema'`.

- [ ] **Step 3: Implement `spikes/dsl_schema.py`**

Implement the strict non-recursive Pydantic v2 DSL schema, scene reference validator, JSON extractor, and `DSL_SYSTEM_PROMPT` (copy verbatim from **Reference A**):
- All models set `model_config = ConfigDict(extra="forbid")`.
- `AddNodeAction`: `type: Literal["add_node"]`, `id: str = Field(min_length=1)`, `kind: Literal["box", "ellipse", "diamond", "code", "equation", "note"]`, `label: str = Field(min_length=1)`, `content: str | None = None`, `zone: Literal["header", "left", "center", "right", "bottom"] | None = None`.
- `ConnectAction`: `type: Literal["connect"]`, `from_id: str = Field(min_length=1)`, `to_id: str = Field(min_length=1)`, `label: str | None = None`.
- `AddTableAction`: `type: Literal["add_table"]`, `id: str = Field(min_length=1)`, `headers: list[str] = Field(min_length=1)`, `rows: list[list[str]]`, `highlight_cells: list[list[int]] | None = None` (validator checks each cell pair has length 2 and non-negative ints).
- `HighlightAction`: `type: Literal["highlight"]`, `ids: list[str] = Field(min_length=1)`, `style: Literal["focus", "warn", "success"]`.
- `AnnotateAction`: `type: Literal["annotate"]`, `target_id: str = Field(min_length=1)`, `text: str = Field(min_length=1)`.
- `LeafAction = Annotated[Union[AddNodeAction, ConnectAction, AddTableAction, HighlightAction, AnnotateAction], Field(discriminator="type")]`.
- `ReplaceSimplifiedAction`: `type: Literal["replace_simplified"]`, `actions: list[LeafAction] = Field(min_length=1)`.
- `OpenBranchAction`: `type: Literal["open_branch"]`, `title: str = Field(min_length=1)`.
- `CloseBranchAction`: `type: Literal["close_branch"]`.
- `WhiteboardAction = Annotated[Union[AddNodeAction, ConnectAction, AddTableAction, HighlightAction, AnnotateAction, ReplaceSimplifiedAction, OpenBranchAction, CloseBranchAction], Field(discriminator="type")]`.
- `Beat`: `beat_id: str = Field(min_length=1)`, `speech_text: str = Field(min_length=1)`, `pause_ms: int = Field(default=600, ge=0, le=5000)`, `actions: list[WhiteboardAction]`.
- `TutorTurn`: `topic: str = Field(min_length=1)`, `beats: list[Beat] = Field(min_length=1)`.
- `validate_scene_references(turn: TutorTurn) -> list[str]`: maintains `canvas_stack: list[set[str]] = [set()]`; validates ID creation uniqueness, `connect`/`highlight`/`annotate` target existence, `add_table` row widths & `highlight_cells` bounds, `replace_simplified` clearing and rebuilding `canvas_stack[-1]`, and `open_branch`/`close_branch` stack balance (`close_branch` on Main Canvas is always an error).
- `extract_json_object(raw: str) -> str`: strips markdown code fences (` ```json ` / ` ``` `) and scans for the first balanced `{...}` outside JSON string literals.
- `parse_and_validate_turn(raw_text: str, reasoning_content: str = "") -> ValidationResult`: checks `has_think_leak` FIRST (always appends error if true), tries direct `TutorTurn.model_validate_json` then fallback `extract_json_object` (`used_repair=True`), then runs `validate_scene_references` and also checks `has_think_leak` on every `beat.speech_text`.

- [ ] **Step 4: Implement `spikes/test_dsl.py`**

Implement the Task 0.2 compliance runner:
- `CS_PROMPTS` (exact 3 topics from Task 0.2 covering all 8 DSL actions):
  1. `("os_paging", "Teach Operating Systems Virtual-to-Physical Page Table lookup in 2-3 beats. Include a virtual address box, a page table via add_table, a physical frame box, connect arrows, highlight the matched entry, and annotate the page offset.")`
  2. `("avl_rl_rotation", "Teach an AVL Tree Right-Left (RL) Rotation in 2-3 beats. First draw the 3 unbalanced nodes with connect arrows and highlight the imbalanced node with style warn; then use replace_simplified to redraw the clean balanced 3-node tree.")`
  3. `("risc_pipeline_hazard", "Teach a 5-Stage RISC Pipeline (IF, ID, EX, MEM, WB) RAW data hazard in 3 beats. Draw the pipeline stages and highlight the hazard with style warn, then open_branch titled 'Data Forwarding' with one explanatory node and close_branch back to main.")`
- `build_response_format(mode: str, schema: dict) -> dict | None`:
  - `"json_schema"` -> `{"type": "json_schema", "json_schema": {"name": "tutor_turn", "strict": True, "schema": schema}}`
  - `"json_object_schema"` -> `{"type": "json_object", "schema": schema}`
  - `"prompt_only"` -> `None`
- `probe_response_format_modes(base_url: str, client: httpx.Client | None = None) -> tuple[str, dict[str, dict]]`: sends a minimal 1-beat probe request (`max_tokens=256`, `temperature=0.1`) for `"json_schema"` and `"json_object_schema"`, validates response with `parse_and_validate_turn`, returns `(winning_mode, report)` preferring `"json_schema"` > `"json_object_schema"` > `"prompt_only"`.
- `generate_validated_turn(...)`: sends `DSL_SYSTEM_PROMPT` + user prompt via `build_non_thinking_payload(..., max_tokens=900, temperature=0.1, stream=False, response_format=...)`; parses with `parse_and_validate_turn`; if errors remain and attempts left, appends assistant text + `"Fix these exact validation errors and return ONLY the corrected TutorTurn JSON: <errors>"` and retries once.
- `main(argv: list[str] | None = None) -> int`: CLI flags `--llama-url`, `--mode` (default `"auto"`, choices `["auto", "json_schema", "json_object_schema", "prompt_only"]`), `--max-retries` (default `1`). Runs `check_llama_server`, probes modes when `auto`, runs all 3 CS prompts, prints mode probe findings + per-prompt summary table (`topic`, `mode`, `attempts`, `beats`, `actions`, `think_leak`, `used_repair`, `latency_s`, `passed`), and exits `0` iff `3/3` passed with zero `<think>` leaks and zero invalid references (else `1`).

- [ ] **Step 5: Run all offline unit tests to verify GREEN**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m unittest spikes.test_bench_pipeline spikes.test_dsl_unit -v
```
Expected: All tests across both files PASS (`OK`).

- [ ] **Step 6: Run live Qwen 3.5 4B DSL compliance check against `llama-server` on `:8081`**

Run:
```powershell
& D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m spikes.test_dsl --llama-url http://127.0.0.1:8081
```
Expected:
- Prints mode probe comparison (`json_schema` vs `json_object_schema`) and winning mode.
- Prints `3/3 PASS` (`os_paging`, `avl_rl_rotation`, `risc_pipeline_hazard`), `think_leak=False`, zero invalid node references, exit code `0`.

- [ ] **Step 7: Commit Task 2**

```powershell
git add spikes/dsl_schema.py spikes/test_dsl.py spikes/test_dsl_unit.py
git commit -m "feat(spikes): add Qwen 3.5 4B whiteboard DSL compliance spike"
```
