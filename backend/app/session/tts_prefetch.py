from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import contextlib
import time

from app.models.dsl import Beat
from app.providers.base import TTSProvider, TTSResult
from app.providers.errors import ModelNotInstalledError, ProviderCancelledError

_LOCAL_CPU_TTS_PROVIDERS = frozenset({"piper_local", "kokoro_local"})
_CANCEL_DRAIN_TIMEOUT_S = 0.15


def tts_concurrency_for(provider: TTSProvider) -> int:
    """Bound local CPU TTS to 1 on 4C/4T machines; allow 3 concurrent async I/O calls remotely."""
    if provider.provider_id in _LOCAL_CPU_TTS_PROVIDERS:
        return 1
    return 3


class TTSPrefetchPipeline:
    """Prefetches Beat N+1 TTS concurrently while yielding results strictly in beat_index order."""

    def __init__(
        self,
        *,
        tts: TTSProvider,
        language: str,
        cancel_event: asyncio.Event,
        max_concurrency: int,
    ) -> None:
        self._tts = tts
        self._language = language
        self._cancel_event = cancel_event
        self._sem = asyncio.Semaphore(max(1, max_concurrency))
        self._tasks: dict[
            int,
            tuple[Beat, asyncio.Task[tuple[TTSResult | None, Exception | None, float]]],
        ] = {}
        self._notify = asyncio.Event()
        self._finished = False
        self._model_missing = False
        self._next_index = 0

    def enqueue(self, beat_index: int, beat: Beat) -> None:
        if self._cancel_event.is_set() or self._finished:
            return
        task = asyncio.create_task(self._synthesize_beat(beat))
        self._tasks[beat_index] = (beat, task)
        self._notify.set()

    def finish(self) -> None:
        self._finished = True
        self._notify.set()

    async def _synthesize_beat(
        self, beat: Beat
    ) -> tuple[TTSResult | None, Exception | None, float]:
        if self._cancel_event.is_set() or self._model_missing or not beat.speech_text.strip():
            return (None, None, 0.0)
        async with self._sem:
            if self._cancel_event.is_set() or self._model_missing:
                return (None, None, 0.0)
            t0 = time.perf_counter()
            try:
                result = await self._tts.synthesize(
                    beat.speech_text,
                    language=self._language,
                    cancel_event=self._cancel_event,
                )
            except (ProviderCancelledError, asyncio.CancelledError):
                raise asyncio.CancelledError
            except ModelNotInstalledError as exc:
                self._model_missing = True
                return (None, exc, (time.perf_counter() - t0) * 1000.0)
            except Exception as exc:
                return (None, exc, (time.perf_counter() - t0) * 1000.0)
            return (result, None, (time.perf_counter() - t0) * 1000.0)

    async def _wait_for_update_or_cancel(self) -> None:
        if self._cancel_event.is_set() or self._notify.is_set():
            self._notify.clear()
            return
        wait_notify = asyncio.create_task(self._notify.wait())
        wait_cancel = asyncio.create_task(self._cancel_event.wait())
        try:
            _, pending = await asyncio.wait(
                {wait_notify, wait_cancel},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
        finally:
            self._notify.clear()

    async def _await_task_or_cancel(
        self,
        task: asyncio.Task[tuple[TTSResult | None, Exception | None, float]],
    ) -> tuple[TTSResult | None, Exception | None, float] | None:
        if self._cancel_event.is_set():
            return None
        if task.done():
            return None if task.cancelled() else task.result()
        wait_cancel = asyncio.create_task(self._cancel_event.wait())
        try:
            done, pending = await asyncio.wait(
                {task, wait_cancel},
                return_when=asyncio.FIRST_COMPLETED,
            )
            if wait_cancel in pending:
                wait_cancel.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await wait_cancel
            if self._cancel_event.is_set() or task not in done or task.cancelled():
                return None
            return task.result()
        except asyncio.CancelledError:
            wait_cancel.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await wait_cancel
            raise

    async def iter_ordered_results(
        self,
    ) -> AsyncIterator[tuple[int, Beat, TTSResult | None, Exception | None, float]]:
        while not self._cancel_event.is_set():
            entry = self._tasks.get(self._next_index)
            if entry is None:
                if self._finished:
                    break
                await self._wait_for_update_or_cancel()
                continue

            beat, task = entry
            result = await self._await_task_or_cancel(task)
            if result is None or self._cancel_event.is_set():
                break
            tts_result, exc, elapsed_ms = result
            idx = self._next_index
            self._tasks.pop(idx, None)
            self._next_index += 1
            yield (idx, beat, tts_result, exc, elapsed_ms)

    async def cancel_and_drain(self) -> None:
        self._cancel_event.set()
        self._finished = True
        self._notify.set()
        tasks = [task for _, task in self._tasks.values()]
        self._tasks.clear()
        for task in tasks:
            if not task.done():
                task.cancel()
        if not tasks:
            return
        done, _ = await asyncio.wait(tasks, timeout=_CANCEL_DRAIN_TIMEOUT_S)
        for task in done:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                task.exception()
