import asyncio
import subprocess
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import IO, Any
from urllib.parse import urlparse

import httpx

from app.models.settings import AppSettings, LlamaActionResponse

HealthChecker = Callable[..., Awaitable[tuple[bool, list[str], str]]]


class LlamaLaunchError(RuntimeError):
    pass


class LlamaPortConflictError(LlamaLaunchError):
    pass


async def check_llama_models(
    base_url: str,
    *,
    client: httpx.AsyncClient | None = None,
    timeout_s: float = 3.0,
) -> tuple[bool, list[str], str]:
    endpoint = f"{base_url.rstrip('/')}/v1/models"
    owns_client = client is None
    http_client = client or httpx.AsyncClient(timeout=timeout_s)
    try:
        resp = await http_client.get(endpoint, timeout=timeout_s)
    except httpx.RequestError as exc:
        return (False, [], str(exc) or type(exc).__name__)
    finally:
        if owns_client:
            await http_client.aclose()

    if resp.status_code != 200:
        return (False, [], f"HTTP {resp.status_code}")

    try:
        payload = resp.json()
    except ValueError:
        return (False, [], "HTTP 200: Invalid JSON from /v1/models")

    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        return (False, [], "HTTP 200: Invalid /v1/models payload")

    model_ids = [
        item["id"]
        for item in data
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"]
    ]
    if not model_ids:
        return (False, [], "HTTP 200: No models reported by /v1/models")

    return (True, model_ids, "")


def build_launch_args(settings: AppSettings) -> list[str]:
    parsed = urlparse(settings.llama_server_url)
    if parsed.scheme not in ("http", "https") or parsed.hostname not in ("127.0.0.1", "localhost"):
        raise LlamaLaunchError(
            f"llama_server_url must target loopback (127.0.0.1 or localhost): {settings.llama_server_url}"
        )
    if parsed.port is None:
        raise LlamaLaunchError(f"llama_server_url must include an explicit port: {settings.llama_server_url}")

    if not Path(settings.llama_server_exe).is_file():
        raise LlamaLaunchError(f"llama-server executable not found: {settings.llama_server_exe}")
    if not Path(settings.llama_model_path).is_file():
        raise LlamaLaunchError(f"Model file not found: {settings.llama_model_path}")

    args = [
        settings.llama_server_exe,
        "-m",
        settings.llama_model_path,
        "--host",
        parsed.hostname,
        "--port",
        str(parsed.port),
        "-ngl",
        str(settings.llama_gpu_layers),
        "-c",
        str(settings.llama_ctx_size),
    ]
    if settings.enable_local_vision:
        if not Path(settings.llama_mmproj_path).is_file():
            raise LlamaLaunchError(f"mmproj file not found: {settings.llama_mmproj_path}")
        # Keep mmproj off CUDA so Qwen 3.5 4B retains the 4 GB VRAM ceiling.
        args.extend(["--mmproj", settings.llama_mmproj_path, "--no-mmproj-offload"])
    else:
        args.append("--no-mmproj")
    return args


class LlamaProcessManager:
    def __init__(
        self,
        log_dir: Path | None = None,
        popen_factory: Callable[..., Any] = subprocess.Popen,
        health_checker: HealthChecker = check_llama_models,
    ) -> None:
        self.log_dir = log_dir if log_dir is not None else Path(__file__).resolve().parents[1] / "logs"
        self._popen_factory = popen_factory
        self._health_checker = health_checker
        self._proc: Any = None
        self._log_fh: IO[bytes] | None = None
        self._url = ""
        self._lock = asyncio.Lock()

    @property
    def is_managed_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    @property
    def managed_pid(self) -> int | None:
        return self._proc.pid if self.is_managed_running else None

    def _close_log(self) -> None:
        if self._log_fh is not None:
            try:
                self._log_fh.close()
            finally:
                self._log_fh = None

    async def start(
        self,
        settings: AppSettings,
        *,
        startup_timeout_s: float = 20.0,
        poll_interval_s: float = 0.25,
    ) -> LlamaActionResponse:
        async with self._lock:
            if self.is_managed_running:
                return LlamaActionResponse(
                    state="already_running_managed",
                    pid=self.managed_pid,
                    url=self._url or settings.llama_server_url,
                )

            healthy, models, detail = await self._health_checker(settings.llama_server_url)
            if healthy:
                return LlamaActionResponse(
                    state="already_running_external",
                    url=settings.llama_server_url,
                    models=models,
                )
            if detail.startswith("HTTP "):
                raise LlamaPortConflictError(
                    f"Port conflict at {settings.llama_server_url}: {detail}"
                )

            args = build_launch_args(settings)
            self.log_dir.mkdir(parents=True, exist_ok=True)
            log_path = self.log_dir / "llama-server.log"
            log_fh = log_path.open("ab")
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            try:
                proc = self._popen_factory(
                    args,
                    stdout=log_fh,
                    stderr=subprocess.STDOUT,
                    creationflags=creationflags,
                )
            except Exception as exc:
                log_fh.close()
                raise LlamaLaunchError(f"Failed to launch llama-server: {exc}") from exc

            self._proc = proc
            self._log_fh = log_fh
            self._url = settings.llama_server_url

            deadline = time.monotonic() + startup_timeout_s
            while True:
                if proc.poll() is not None:
                    code = proc.returncode
                    self._proc = None
                    self._url = ""
                    self._close_log()
                    raise LlamaLaunchError(
                        f"llama-server exited early (code {code}); see {log_path}"
                    )

                ok, models, detail = await self._health_checker(settings.llama_server_url)
                if ok:
                    return LlamaActionResponse(
                        state="started",
                        pid=proc.pid,
                        url=settings.llama_server_url,
                        models=models,
                    )
                if time.monotonic() >= deadline:
                    await self._stop_unlocked()
                    raise LlamaLaunchError(
                        f"llama-server did not become healthy within {startup_timeout_s}s ({detail}); see {log_path}"
                    )
                await asyncio.sleep(poll_interval_s)

    async def stop(self) -> LlamaActionResponse:
        async with self._lock:
            return await self._stop_unlocked()

    async def _stop_unlocked(self) -> LlamaActionResponse:
        if not self.is_managed_running:
            self._proc = None
            self._url = ""
            self._close_log()
            return LlamaActionResponse(state="not_running")

        proc = self._proc
        pid = proc.pid
        url = self._url
        try:
            proc.terminate()
            try:
                await asyncio.to_thread(proc.wait, 5.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                await asyncio.to_thread(proc.wait, 5.0)
        finally:
            self._proc = None
            self._url = ""
            self._close_log()
        return LlamaActionResponse(state="stopped", pid=pid, url=url)
