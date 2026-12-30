from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
import contextlib
import json
import logging
import re
import time
from typing import Any
import uuid

from app.models.dsl import Beat, get_tutor_turn_json_schema, repair_json_text, sanitize_single_beat, sanitize_tutor_turn
from app.models.dsl_sanitizer import MAX_BEATS_PER_TURN
from app.providers.base import LLMProvider, LLMRequest, LLMStreamChunk, ReasoningMode, TTSResult, json_schema_format
from app.providers.errors import ModelNotInstalledError, ProviderCancelledError, ProviderUnavailableError
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import PreparedTurnContext, SessionOrchestrator
from app.session.telemetry import TurnMetrics, log_turn_metrics
from app.session.tts_prefetch import TTSPrefetchPipeline, tts_concurrency_for

logger = logging.getLogger(__name__)

TurnEventEmitter = Callable[[dict[str, Any]], Awaitable[None]]

LIVE_TURN_MAX_TOKENS: int = 1200
REMOTE_LOW_THINK_LIVE_MAX_TOKENS: int = 2000

_BEATS_ARRAY_RE = re.compile(r'"beats"\s*:\s*\[')


def _tutor_turn_json_schema_format() -> dict[str, Any]:
    return json_schema_format("tutor_turn", get_tutor_turn_json_schema())


class IncrementalBeatExtractor:
    """Streams individual sanitized Beat objects as soon as each JSON object closes."""

    def __init__(
        self,
        existing_ids: Iterable[str] | None = None,
        branch_depth: int = 0,
    ) -> None:
        self._existing_ids: list[str] = list(existing_ids or ())
        self._branch_depth: int = max(0, branch_depth)
        self._canvas_stack: list[set[str]] = [
            set() for _ in range(self._branch_depth)
        ] + [set(self._existing_ids)]
        self._raw_chunks: list[str] = []
        self._think_buf: str = ""
        self._in_think: bool = False
        self._scan_buf: str = ""
        self._found_beats_array: bool = False
        self._beats_closed: bool = False
        self._emitted_count: int = 0
        self.warnings: list[str] = []
        self.dropped_actions: int = 0
        self.had_think_leak: bool = False

    def _filter_think_chunk(self, chunk_text: str) -> str:
        self._think_buf += chunk_text
        out: list[str] = []
        while self._think_buf:
            lower = self._think_buf.lower()
            if self._in_think:
                end_idx = lower.find("</think>")
                if end_idx != -1:
                    self._think_buf = self._think_buf[end_idx + len("</think>") :]
                    self._in_think = False
                    continue
                if len(self._think_buf) > 7:
                    self._think_buf = self._think_buf[-7:]
                break

            start_idx = lower.find("<think>")
            stray_end_idx = lower.find("</think>")
            if stray_end_idx != -1 and (start_idx == -1 or stray_end_idx < start_idx):
                out.append(self._think_buf[:stray_end_idx])
                self.had_think_leak = True
                self._think_buf = self._think_buf[stray_end_idx + len("</think>") :]
                continue
            if start_idx != -1:
                out.append(self._think_buf[:start_idx])
                self.had_think_leak = True
                self._in_think = True
                self._think_buf = self._think_buf[start_idx + len("<think>") :]
                continue

            hold = 0
            for tag in ("<think>", "</think>"):
                max_prefix = min(len(tag) - 1, len(lower))
                for k in range(max_prefix, 0, -1):
                    if lower.endswith(tag[:k]):
                        hold = max(hold, k)
                        break
            if hold:
                if len(self._think_buf) > hold:
                    out.append(self._think_buf[:-hold])
                    self._think_buf = self._think_buf[-hold:]
                break
            out.append(self._think_buf)
            self._think_buf = ""
        return "".join(out)

    def _drain_beats(self) -> list[Beat]:
        if self._beats_closed:
            return []

        if not self._found_beats_array:
            match = _BEATS_ARRAY_RE.search(self._scan_buf)
            if not match:
                return []
            self._found_beats_array = True
            self._scan_buf = self._scan_buf[match.end() :]

        beats: list[Beat] = []
        while self._scan_buf:
            self._scan_buf = self._scan_buf.lstrip(" \t\r\n,")
            if not self._scan_buf:
                break
            if self._scan_buf[0] == "]":
                self._beats_closed = True
                self._scan_buf = ""
                break
            if self._scan_buf[0] != "{":
                self._beats_closed = True
                break
            if self._emitted_count >= MAX_BEATS_PER_TURN:
                self._beats_closed = True
                self._scan_buf = ""
                self.warnings.append(
                    f"Applied beat cap: kept first {MAX_BEATS_PER_TURN} beats (truncated remaining streamed beats)"
                )
                break

            depth = 0
            in_string = False
            escaped = False
            end_idx: int | None = None
            for idx, ch in enumerate(self._scan_buf):
                if in_string:
                    if escaped:
                        escaped = False
                    elif ch == "\\":
                        escaped = True
                    elif ch == '"':
                        in_string = False
                    continue
                if ch == '"':
                    in_string = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        end_idx = idx
                        break

            if end_idx is None:
                break

            raw_obj_str = self._scan_buf[: end_idx + 1]
            self._scan_buf = self._scan_buf[end_idx + 1 :]

            parsed: Any = None
            try:
                parsed = json.loads(raw_obj_str)
            except json.JSONDecodeError:
                try:
                    parsed = json.loads(repair_json_text(raw_obj_str))
                except json.JSONDecodeError as exc:
                    self.warnings.append(f"Failed to parse streamed beat JSON: {exc}")
                    continue

            beat, beat_warnings, beat_dropped, beat_leak = sanitize_single_beat(
                parsed,
                beat_index=self._emitted_count,
                canvas_stack=self._canvas_stack,
            )
            self.warnings.extend(beat_warnings)
            self.dropped_actions += beat_dropped
            self.had_think_leak = self.had_think_leak or beat_leak
            if beat is not None:
                self._emitted_count += 1
                beats.append(beat)

        return beats

    def feed(self, chunk_text: str) -> list[Beat]:
        if not chunk_text:
            return []
        self._raw_chunks.append(chunk_text)
        filtered = self._filter_think_chunk(chunk_text)
        if filtered:
            self._scan_buf += filtered
        return self._drain_beats()

    def finalize(self) -> list[Beat]:
        if not self._in_think and self._think_buf:
            self._scan_buf += self._think_buf
            self._think_buf = ""
        beats = self._drain_beats()
        if self._emitted_count == 0:
            raw_full = "".join(self._raw_chunks)
            if raw_full.strip():
                res = sanitize_tutor_turn(
                    raw_full,
                    existing_ids=self._existing_ids,
                    branch_depth=self._branch_depth,
                )
                self.warnings.extend(res.warnings)
                self.dropped_actions += res.dropped_actions
                self.had_think_leak = self.had_think_leak or res.had_think_leak
                if res.turn is not None:
                    self._emitted_count = len(res.turn.beats)
                    return list(res.turn.beats)
        return beats


class TurnRunner:
    """Streams LLM beats directly into TTS and WS events with <100 ms turn abort."""

    def __init__(
        self,
        *,
        orchestrator: SessionOrchestrator,
        provider_registry: ProviderRegistry,
        emit: TurnEventEmitter,
    ) -> None:
        self._orchestrator = orchestrator
        self._provider_registry = provider_registry
        self._emit = emit
        self.active_task: asyncio.Task[None] | None = None
        self.cancel_event: asyncio.Event | None = None
        self.active_turn_id: str | None = None
        self.active_turn_seq: int = 0
        self._cancelling: bool = False
        self._closing: bool = False

    async def start_turn(self, prepared: PreparedTurnContext, *, stt_ms: float | None = None) -> str:
        if self.active_task is not None and not self.active_task.done():
            await self.cancel_active_turn()

        turn_id = f"turn-{uuid.uuid4().hex[:8]}"
        cancel_event = asyncio.Event()
        turn_seq = self._orchestrator.next_turn_seq()
        self.active_turn_id = turn_id
        self.active_turn_seq = turn_seq
        self.cancel_event = cancel_event
        self._cancelling = False
        self.active_task = asyncio.create_task(self._run_turn(turn_id, prepared, cancel_event, turn_seq, stt_ms))
        return turn_id

    async def _emit_timed(self, payload: dict[str, Any], metrics: TurnMetrics) -> None:
        t0 = time.perf_counter()
        await self._emit(payload)
        metrics.ws_dispatch_ms += (time.perf_counter() - t0) * 1000.0

    async def cancel_active_turn(self) -> bool:
        task = self.active_task
        cancel_event = self.cancel_event
        turn_id = self.active_turn_id
        turn_seq = self.active_turn_seq
        if task is None or task.done():
            self.active_task = None
            self.active_turn_id = None
            return False

        self._cancelling = True
        if cancel_event is not None:
            cancel_event.set()
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

        self.active_task = None
        self.active_turn_id = None
        self._cancelling = False

        if not self._closing and turn_id is not None:
            await self._emit({"type": "TURN_CANCELLED", "turn_id": turn_id, "turn_seq": turn_seq})
        return True

    async def wait_current_turn(self) -> None:
        task = self.active_task
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def aclose(self) -> None:
        self._closing = True
        await self.cancel_active_turn()

    async def _stream_llm(
        self,
        llm: LLMProvider,
        prepared: PreparedTurnContext,
        cancel_event: asyncio.Event,
    ) -> AsyncIterator[LLMStreamChunk]:
        is_local = llm.provider_id == "local_llama"
        live_reasoning_mode: ReasoningMode = (
            "off" if is_local else getattr(self._provider_registry, "live_reasoning_mode", "low")
        )
        max_tokens = (
            REMOTE_LOW_THINK_LIVE_MAX_TOKENS
            if not is_local and live_reasoning_mode == "low"
            else LIVE_TURN_MAX_TOKENS
        )
        response_format: dict[str, Any] | None = (
            _tutor_turn_json_schema_format()
            if is_local
            else {"type": "json_object"}
        )
        request = LLMRequest(
            messages=prepared.budget_report.messages,
            max_tokens=max_tokens,
            temperature=0.2,
            enable_thinking=False,
            reasoning_mode=live_reasoning_mode,
            response_format=response_format,
        )
        received_any = False
        try:
            async for chunk in llm.stream(request, cancel_event=cancel_event):
                received_any = True
                yield chunk
            return
        except ProviderUnavailableError as exc:
            if (
                received_any
                or llm.provider_id == "local_llama"
                or request.response_format is None
                or "400" not in str(exc)
            ):
                raise

        fallback_request = request.model_copy(update={"response_format": None})
        async for chunk in llm.stream(fallback_request, cancel_event=cancel_event):
            yield chunk

    async def _emit_beat_result(
        self,
        *,
        turn_id: str,
        turn_seq: int,
        beat: Beat,
        beat_index: int,
        tts_result: TTSResult | None,
        tts_err: Exception | None,
        tts_ms: float,
        cancel_event: asyncio.Event,
        tts_state: dict[str, bool],
        metrics: TurnMetrics,
    ) -> bool:
        if cancel_event.is_set():
            return False

        if self._orchestrator.mode == "quiz" and beat.actions:
            beat = beat.model_copy(update={"actions": []})

        branch_event = self._orchestrator.record_committed_beat(beat)
        if branch_event is not None:
            if branch_event["event"] == "branch_opened":
                await self._emit_timed({"type": "BRANCH_OPENED", "turn_id": turn_id, "turn_seq": turn_seq, "branch": branch_event["branch"].model_dump(mode="json")}, metrics)
            elif branch_event["event"] == "branch_closed":
                await self._emit_timed({"type": "BRANCH_CLOSED", "turn_id": turn_id, "turn_seq": turn_seq, "branch": branch_event["branch"].model_dump(mode="json"), "duration_s": branch_event.get("duration_s", 0.0)}, metrics)

        if cancel_event.is_set():
            return False

        await self._emit_timed({"type": "BEAT_ACTIONS", "turn_id": turn_id, "turn_seq": turn_seq, "beat_id": beat.beat_id, "beat_index": beat_index, "beat": beat.model_dump(mode="json")}, metrics)

        if cancel_event.is_set():
            return False

        if isinstance(tts_err, ModelNotInstalledError):
            if not tts_state["missing"]:
                tts_state["missing"] = True
                await self._emit_timed({"type": "ERROR", "turn_id": turn_id, "turn_seq": turn_seq, "code": "tts_unavailable", "message": str(tts_err), "recoverable": True}, metrics)
        elif tts_err is not None:
            logger.warning("Transient TTS failure on turn %s beat %s: %s", turn_id, beat.beat_id, tts_err)
        elif tts_result is not None and not tts_state["missing"]:
            metrics.tts_beat_ms.append(tts_ms)
            if tts_result.audio_bytes:
                await self._emit_timed({
                    "type": "TTS_AUDIO_CHUNK", "turn_id": turn_id, "turn_seq": turn_seq, "beat_id": beat.beat_id,
                    "chunk_index": 0, "media_type": tts_result.media_type, "voice": tts_result.voice,
                    "audio_b64": base64.b64encode(tts_result.audio_bytes).decode("ascii"),
                }, metrics)

        if cancel_event.is_set():
            return False

        await self._emit_timed({"type": "BEAT_DONE", "turn_id": turn_id, "turn_seq": turn_seq, "beat_id": beat.beat_id, "beat_index": beat_index}, metrics)
        return True

    async def _run_turn(
        self, turn_id: str, prepared: PreparedTurnContext,
        cancel_event: asyncio.Event, turn_seq: int = 0, stt_ms: float | None = None,
    ) -> None:
        extractor = IncrementalBeatExtractor(existing_ids=prepared.existing_canvas_ids, branch_depth=prepared.branch_depth)
        committed_beats: list[Beat] = []
        tts_state = {"missing": False}
        metrics = TurnMetrics(turn_id=turn_id, turn_seq=turn_seq, stt_ms=stt_ms)
        t_turn = time.perf_counter()
        tts = self._provider_registry.get_tts()
        pipeline = TTSPrefetchPipeline(
            tts=tts,
            language=self._orchestrator.language,
            cancel_event=cancel_event,
            max_concurrency=tts_concurrency_for(tts),
        )
        dispatcher_task: asyncio.Task[None] | None = None

        async def _drain_pipeline() -> None:
            await pipeline.cancel_and_drain()
            if dispatcher_task is not None and not dispatcher_task.done():
                dispatcher_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await dispatcher_task

        async def _dispatch_beats() -> None:
            async for beat_index, beat, tts_result, tts_err, tts_ms in pipeline.iter_ordered_results():
                ok = await self._emit_beat_result(
                    turn_id=turn_id, turn_seq=turn_seq, beat=beat, beat_index=beat_index,
                    tts_result=tts_result, tts_err=tts_err, tts_ms=tts_ms,
                    cancel_event=cancel_event, tts_state=tts_state, metrics=metrics,
                )
                if not ok:
                    return
                committed_beats.append(beat)

        try:
            if prepared.handoff_written is not None and not cancel_event.is_set():
                await self._emit_timed({"type": "HANDOFF_WRITTEN", "turn_seq": turn_seq, "handoff": prepared.handoff_written.model_dump(mode="json"), "switch_to_language": None}, metrics)
            if prepared.immediate_branch_closed is not None and not cancel_event.is_set():
                await self._emit_timed({"type": "BRANCH_CLOSED", "turn_id": turn_id, "turn_seq": turn_seq, "branch": prepared.immediate_branch_closed.model_dump(mode="json")}, metrics)

            if cancel_event.is_set():
                return

            await self._emit_timed({
                "type": "TURN_STARTED", "turn_id": turn_id, "turn_seq": turn_seq, "turn_kind": prepared.turn_kind,
                "trigger": prepared.trigger, "prompt_tokens": prepared.budget_report.total_tokens,
            }, metrics)

            dispatcher_task = asyncio.create_task(_dispatch_beats())
            enqueued_count = 0
            llm = self._provider_registry.get_llm()
            t_llm = time.perf_counter()
            async for chunk in self._stream_llm(llm, prepared, cancel_event):
                if cancel_event.is_set():
                    return
                if chunk.had_think_leak:
                    extractor.had_think_leak = True
                if not chunk.text:
                    continue
                if metrics.llm_ttft_ms is None:
                    metrics.llm_ttft_ms = (time.perf_counter() - t_llm) * 1000.0
                t_san = time.perf_counter()
                fed_beats = extractor.feed(chunk.text)
                metrics.sanitizer_ms += (time.perf_counter() - t_san) * 1000.0
                for beat in fed_beats:
                    pipeline.enqueue(enqueued_count, beat)
                    enqueued_count += 1
            metrics.llm_total_ms = (time.perf_counter() - t_llm) * 1000.0

            if cancel_event.is_set():
                return

            t_san = time.perf_counter()
            tail_beats = extractor.finalize()
            metrics.sanitizer_ms += (time.perf_counter() - t_san) * 1000.0
            for beat in tail_beats:
                pipeline.enqueue(enqueued_count, beat)
                enqueued_count += 1
            pipeline.finish()
            await dispatcher_task

            if cancel_event.is_set():
                return

            if not committed_beats:
                await self._emit_timed({"type": "ERROR", "turn_id": turn_id, "turn_seq": turn_seq, "code": "invalid_dsl_output", "message": "Tutor response contained no valid whiteboard beats.", "recoverable": True}, metrics)

            objective_complete = self._orchestrator.finalize_committed_turn(prepared, committed_beats)
            metrics.warnings_count = len(extractor.warnings)
            metrics.dropped_actions_count = extractor.dropped_actions
            metrics.total_ms = (time.perf_counter() - t_turn) * 1000.0
            log_turn_metrics(logger, metrics)
            await self._emit_timed({
                "type": "TURN_DONE", "turn_id": turn_id, "turn_seq": turn_seq, "committed_beat_count": len(committed_beats),
                "objective_complete": objective_complete, "had_think_leak": extractor.had_think_leak,
                "timings": metrics.to_payload(),
            }, metrics)
            await self._emit({"type": "SESSION_STATE", "snapshot": self._orchestrator.snapshot().model_dump(mode="json")})
        except (ProviderCancelledError, asyncio.CancelledError):
            await _drain_pipeline()
            if not self._cancelling and not self._closing:
                await self._emit({"type": "TURN_CANCELLED", "turn_id": turn_id, "turn_seq": turn_seq})
        except (ProviderUnavailableError, ModelNotInstalledError) as exc:
            was_cancelled = cancel_event.is_set()
            await _drain_pipeline()
            if not was_cancelled and not self._closing:
                await self._emit({"type": "ERROR", "turn_id": turn_id, "turn_seq": turn_seq, "code": "llm_unavailable", "message": str(exc), "recoverable": True})
                await self._emit({"type": "TURN_CANCELLED", "turn_id": turn_id, "turn_seq": turn_seq})
        except Exception as exc:
            was_cancelled = cancel_event.is_set()
            await _drain_pipeline()
            if not was_cancelled and not self._closing:
                await self._emit({"type": "ERROR", "turn_id": turn_id, "turn_seq": turn_seq, "code": "llm_error", "message": str(exc) or exc.__class__.__name__, "recoverable": True})
                await self._emit({"type": "TURN_CANCELLED", "turn_id": turn_id, "turn_seq": turn_seq})
        finally:
            await _drain_pipeline()
            if self.active_turn_id == turn_id and not self._cancelling:
                self.active_task = None
                self.active_turn_id = None
