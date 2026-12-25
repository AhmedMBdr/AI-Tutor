from __future__ import annotations

import json
import os
import re
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import httpx

DEFAULT_LLAMA_URL: str = "http://127.0.0.1:8081"

STT_LANGUAGE_MODELS: dict[str, tuple[str, str]] = {
    "en": ("small.en", "Systran/faster-whisper-small.en"),
    "ar-EG": ("ar-eg", "moeshawky/faster-whisper-small-egyptian-arabic"),
}

_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)
_FIRST_SENTENCE_RE = re.compile(r"(?<!\d)[.!?](?:\s|$)")


class LlamaServerUnavailableError(RuntimeError):
    """Raised when llama-server is unreachable or responds with a non-llama-server payload."""


class ModelNotInstalledError(FileNotFoundError):
    """Raised when a requested local STT model directory is not installed on disk."""


@dataclass(frozen=True)
class VramSample:
    used_mib: int
    total_mib: int


@dataclass(frozen=True)
class StreamCompletionResult:
    text: str
    ttft_s: float
    first_sentence_s: float | None
    total_s: float
    completion_tokens: int
    tokens_per_sec: float
    had_think_leak: bool
    reasoning_chars: int


def resolve_llama_url(cli_url: str | None = None) -> str:
    raw = cli_url or os.environ.get("LLAMA_SERVER_URL") or DEFAULT_LLAMA_URL
    return raw.rstrip("/")


def _unavailable_hint(base_url: str, detail: str) -> str:
    return (
        f"llama-server unavailable at {base_url} ({detail}). "
        "Note: port 8080 may be held by Apache httpd — do not stop httpd. "
        "Start llama-server on :8081 with:\n"
        "  llama-server.exe -m <path-to-qwen3.5-4b.gguf> "
        "--host 127.0.0.1 --port 8081 -ngl 99 -c 6144"
    )


def check_llama_server(
    base_url: str,
    client: httpx.Client | None = None,
    timeout_s: float = 5.0,
) -> list[str]:
    url = f"{base_url.rstrip('/')}/v1/models"
    own_client = client is None
    c = client if client is not None else httpx.Client(timeout=timeout_s)
    try:
        try:
            resp = c.get(url)
        except httpx.HTTPError as exc:
            raise LlamaServerUnavailableError(_unavailable_hint(base_url, f"HTTP error: {exc}")) from exc

        if resp.status_code != 200:
            raise LlamaServerUnavailableError(
                _unavailable_hint(base_url, f"HTTP {resp.status_code}")
            )

        try:
            body = resp.json()
        except ValueError as exc:
            raise LlamaServerUnavailableError(
                _unavailable_hint(base_url, "non-JSON response")
            ) from exc

        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, list) or not data:
            raise LlamaServerUnavailableError(
                _unavailable_hint(base_url, "missing or empty 'data' list in /v1/models")
            )

        model_ids = [
            str(item["id"])
            for item in data
            if isinstance(item, dict) and item.get("id")
        ]
        if not model_ids:
            raise LlamaServerUnavailableError(
                _unavailable_hint(base_url, "no model IDs found in /v1/models")
            )
        return model_ids
    finally:
        if own_client:
            c.close()


def build_non_thinking_payload(
    messages: list[dict[str, str]],
    *,
    model: str = "local",
    max_tokens: int = 160,
    temperature: float = 0.2,
    stream: bool = False,
    response_format: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": stream,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    if stream:
        payload["stream_options"] = {"include_usage": True}
    if response_format is not None:
        payload["response_format"] = response_format
    return payload


def has_think_leak(text: str, reasoning_content: str = "") -> bool:
    if reasoning_content and reasoning_content.strip():
        return True
    return bool(_THINK_TAG_RE.search(text or ""))


def stream_chat_completion(
    base_url: str,
    payload: dict[str, Any],
    *,
    client: httpx.Client | None = None,
    timeout_s: float = 60.0,
) -> StreamCompletionResult:
    url = f"{base_url.rstrip('/')}/v1/chat/completions"
    own_client = client is None
    c = client if client is not None else httpx.Client(timeout=timeout_s)
    try:
        t0 = time.perf_counter()
        ttft_s: float | None = None
        first_sentence_s: float | None = None
        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        usage_tokens: int | None = None
        chunk_count = 0

        with c.stream("POST", url, json=payload) as resp:
            resp.raise_for_status()
            for raw_line in resp.iter_lines():
                line = raw_line.strip()
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    event = json.loads(data_str)
                except ValueError:
                    continue

                usage = event.get("usage")
                if isinstance(usage, dict) and isinstance(usage.get("completion_tokens"), int):
                    usage_tokens = usage["completion_tokens"]

                choices = event.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}

                reasoning_chunk = delta.get("reasoning_content")
                if isinstance(reasoning_chunk, str) and reasoning_chunk:
                    reasoning_parts.append(reasoning_chunk)

                content_chunk = delta.get("content")
                if isinstance(content_chunk, str) and content_chunk:
                    now = time.perf_counter() - t0
                    if ttft_s is None:
                        ttft_s = now
                    content_parts.append(content_chunk)
                    chunk_count += 1
                    if first_sentence_s is None:
                        acc = "".join(content_parts)
                        if _FIRST_SENTENCE_RE.search(acc):
                            first_sentence_s = now

        total_s = time.perf_counter() - t0
        text = "".join(content_parts)
        reasoning_buf = "".join(reasoning_parts)
        completion_tokens = usage_tokens if usage_tokens is not None else chunk_count
        tokens_per_sec = (completion_tokens / total_s) if total_s > 0 else 0.0
        return StreamCompletionResult(
            text=text,
            ttft_s=ttft_s if ttft_s is not None else total_s,
            first_sentence_s=first_sentence_s,
            total_s=total_s,
            completion_tokens=completion_tokens,
            tokens_per_sec=tokens_per_sec,
            had_think_leak=has_think_leak(text, reasoning_buf),
            reasoning_chars=len(reasoning_buf),
        )
    finally:
        if own_client:
            c.close()


def query_vram_mib(runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run) -> VramSample:
    proc = runner(
        [
            "nvidia-smi",
            "--query-gpu=memory.used,memory.total",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    first_line = next((ln.strip() for ln in proc.stdout.splitlines() if ln.strip()), "")
    parts = [p.strip() for p in first_line.split(",")]
    if len(parts) < 2:
        raise RuntimeError(f"Unexpected nvidia-smi output: {proc.stdout!r}")
    return VramSample(used_mib=int(parts[0]), total_mib=int(parts[1]))


def resolve_stt_model_dir(
    lang: str,
    cache_root: Path = Path(r"D:\ai-cache"),
) -> Path:
    if lang not in STT_LANGUAGE_MODELS:
        supported = ", ".join(sorted(STT_LANGUAGE_MODELS))
        raise ValueError(f"Unsupported STT language {lang!r}. Supported: {supported}")
    folder, repo_id = STT_LANGUAGE_MODELS[lang]
    model_dir = cache_root / folder
    if not (model_dir / "model.bin").is_file():
        raise ModelNotInstalledError(
            f"STT model for '{lang}' is not installed at {model_dir}. "
            f"Download it manually without auto-download:\n"
            f"  hf download {repo_id} --local-dir {model_dir}"
        )
    return model_dir
