from __future__ import annotations

from dataclasses import dataclass, field
import logging
import time
from typing import Any


def _fmt_sec(ms: float) -> str:
    return f"{ms / 1000.0:.2f}s"


@dataclass
class TurnMetrics:
    turn_id: str
    turn_seq: int = 0
    stt_ms: float | None = None
    llm_ttft_ms: float | None = None
    llm_total_ms: float | None = None
    sanitizer_ms: float = 0.0
    tts_beat_ms: list[float] = field(default_factory=list)
    ws_dispatch_ms: float = 0.0
    total_ms: float = 0.0
    warnings_count: int = 0
    dropped_actions_count: int = 0

    def to_payload(self) -> dict[str, Any]:
        return {
            "turn_id": self.turn_id,
            "turn_seq": self.turn_seq,
            "stt_ms": round(self.stt_ms, 2) if self.stt_ms is not None else None,
            "llm_ttft_ms": round(self.llm_ttft_ms, 2) if self.llm_ttft_ms is not None else None,
            "llm_total_ms": round(self.llm_total_ms, 2) if self.llm_total_ms is not None else None,
            "sanitizer_ms": round(self.sanitizer_ms, 2),
            "tts_beat_ms": [round(ms, 2) for ms in self.tts_beat_ms],
            "ws_dispatch_ms": round(self.ws_dispatch_ms, 2),
            "total_ms": round(self.total_ms, 2),
            "warnings_count": self.warnings_count,
            "dropped_actions_count": self.dropped_actions_count,
        }

    def format_summary(self) -> str:
        parts = [f"[Turn #{self.turn_seq}]"]
        if self.stt_ms is not None:
            parts.append(f"STT: {_fmt_sec(self.stt_ms)}")
        if self.llm_total_ms is not None:
            llm_part = f"LLM: {_fmt_sec(self.llm_total_ms)}"
            if self.llm_ttft_ms is not None:
                llm_part += f" (ttft {_fmt_sec(self.llm_ttft_ms)})"
            parts.append(llm_part)
        else:
            parts.append("LLM: n/a")
        tts_list = ", ".join(_fmt_sec(ms) for ms in self.tts_beat_ms)
        parts.append(f"TTS: [{tts_list}]")
        parts.append(f"Total: {_fmt_sec(self.total_ms)}")
        parts.append(f"warn={self.warnings_count} dropped={self.dropped_actions_count}")
        return " | ".join(parts).replace("[Turn #" + str(self.turn_seq) + "] | ", f"[Turn #{self.turn_seq}] ")


class StageTimer:
    def __init__(self) -> None:
        self._origin: float | None = None
        self._active: dict[str, float] = {}
        self._timings: dict[str, float] = {}

    def start(self, stage: str) -> None:
        now = time.perf_counter()
        if self._origin is None:
            self._origin = now
        self._active[stage] = now

    def stop(self, stage: str) -> float:
        started = self._active.pop(stage, None)
        if started is None:
            return 0.0
        elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
        self._timings[stage] = elapsed_ms
        return elapsed_ms

    def add(self, stage: str, elapsed_ms: float) -> float:
        total = round(self._timings.get(stage, 0.0) + max(0.0, elapsed_ms), 2)
        self._timings[stage] = total
        return total

    def as_dict(self) -> dict[str, float]:
        out = {k: round(float(v), 2) for k, v in self._timings.items()}
        if "total_prep_ms" not in out:
            if self._origin is not None:
                out["total_prep_ms"] = round((time.perf_counter() - self._origin) * 1000.0, 2)
            else:
                out["total_prep_ms"] = round(sum(out.values()), 2)
        return out

    def format_summary(self, label: str) -> str:
        timings = self.as_dict()
        kv = " ".join(f"{k}={v:.2f}ms" for k, v in timings.items())
        return f"[{label}] {kv}" if kv else f"[{label}]"


def log_turn_metrics(logger: logging.Logger, metrics: TurnMetrics) -> None:
    logger.info("%s", metrics.format_summary())


def log_prep_timings(logger: logging.Logger, label: str, timings: dict[str, float]) -> None:
    kv = " ".join(f"{k}={v:.2f}ms" for k, v in timings.items())
    logger.info("[%s] %s", label, kv)
