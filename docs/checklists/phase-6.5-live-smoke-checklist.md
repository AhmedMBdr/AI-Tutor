# Phase 6.5 Live Smoke Checklist

Run after all Phase 6.5 automated tests pass, against a live backend (`uvicorn app.main:app`), frontend (`npm run dev`), and running `llama-server` (local Quadro M3000M or Colab remote).

## Colab / Remote `llama-server` Launch Note

- **Omit `--reasoning-effort` from the `llama-server` CLI flags** (some builds reject or lock it server-side and conflict with per-request template kwargs).
- Keep thinking controlled exclusively via per-request `chat_template_kwargs` (never send `enable_thinking` and `reasoning_effort` together: `"off"` → `{"enable_thinking": False}`, `"low"` → `{"reasoning_effort": "low"}`, `"default"` → omit).
- Local `llama-server` remains `-ngl 99 -c 6144` with `live_reasoning_mode="off"` (`LIVE_TURN_MAX_TOKENS = 1200`). Remote `live_reasoning_mode="low"` uses `REMOTE_LOW_THINK_LIVE_MAX_TOKENS = 2000`.

## Automated Pre-Flight

```powershell
# Offline deterministic smoke (skips @pytest.mark.live)
Push-Location backend; D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest -q tests/test_phase6_5_smoke.py -m "not live"; Pop-Location

# Opt-in live benchmark (requires RUN_LIVE_SMOKE=1 and reachable LLM server)
$env:RUN_LIVE_SMOKE = "1"
Push-Location backend; D:\projects\local-ai-tutor\backend\.venv\Scripts\python.exe -m pytest -v -s tests/test_phase6_5_smoke.py -m live; Pop-Location
Remove-Item Env:RUN_LIVE_SMOKE
```

## Manual Live Runtime Checks

- [ ] **10-page PDF prep `< 45s`:** Upload a ~10-page digital CS PDF (e.g., `docs/lecs-test/W-ch02.pdf`) via Prep view. Confirm backend log emits `[prep ...]` with `extract_ms < 5000ms` (`pymupdf_fast`), junk header/logo icons are filtered (`dropped_diagram_count >= 0`), Pass 2 objectives finish with `total_prep_ms < 45000ms`, and `vision_status` transitions cleanly in the background without blocking lecture readiness.
- [ ] **5 consecutive live turns + KV prefix reuse:** Run 5 back-to-back tutoring turns in one session. Verify `[Turn #1]`..`[Turn #5]` appear in backend logs with strictly increasing `turn_seq`, steady/declining `llm_ttft_ms` on turns 2–5 (confirming KV prefix reuse), zero `<think>` leaks on spoken output, and beats stream/render cleanly.
- [ ] **3 rapid mid-sentence barge-ins:** Interrupt the tutor 3 times mid-sentence using push-to-talk/mic. Confirm audio stops immediately, previous turn cancels without lingering TTS playback, stale `TURN_STARTED`/audio frames with older `turn_seq` are ignored, and the newest turn completes normally without the audio watchdog stalling.
- [ ] **Simulated TTS failure fallback:** Temporarily break primary `edge_tts` (e.g., disconnect network or raise in test config) with `kokoro_local` INT8 (when installed) and `piper_local` voices present. Confirm spoken audio falls back through `edge_tts` → `kokoro_local` → `piper_local` without dropping the live turn or hanging beat advancement.
- [ ] **Quiz submit + non-blocking `EXIT_QUIZ`:** Start a quiz, submit a wrong answer (triggering LLM explanation), and immediately click **Exit Quiz** while grading is still in flight. Confirm UI exits immediately (`QUIZ_CLOSED`), backend cancels grading off the WS loop, prior mode is restored, and no stale `QUIZ_RESULT` or `QUIZ_FEEDBACK_AUDIO` arrives afterward.
- [ ] **`WhiteboardSandbox` Mermaid & Figure visual inspection:** Open `/dev/whiteboard` (or `WhiteboardSandbox`). Render both `render_mermaid` (flowchart/sequence/state) and `show_figure` (with a lecture PNG), apply `highlight` frames over the figure, verify legible layout/contrast, reload from saved `.excalidraw` v2 JSON, and confirm only transient `figureAssetUrl` binary `files` are stripped while diagrams and highlight frames survive round-trip.
- [ ] **Arabic (`ar-EG`) sanity check (if voice/STT installed):** Switch language to `ar-EG`, verify live system prompt stays `≤ 780` tokens, localized quiz messages display cleanly, and `kokoro_local` missing `ar-EG` falls back cleanly to `piper_local` (or surfaces `ModelNotInstalledError` when unconfigured).
