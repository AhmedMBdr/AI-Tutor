import asyncio
from pathlib import Path
import subprocess
import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import SettingsStore
from app.llama_manager import (
    LlamaPortConflictError,
    LlamaProcessManager,
    build_launch_args,
    check_llama_models,
)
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


async def test_llama_manager_concurrent_start_spawns_once(tmp_path: Path):
    s = _make_fake_assets(tmp_path)
    state = {"spawns": 0, "terminated": False}

    class FakeProc:
        pid = 5151

        def poll(self):
            return 0 if state["terminated"] else None

        def terminate(self):
            state["terminated"] = True

        def wait(self, timeout=None):
            return 0

        def kill(self):
            state["terminated"] = True

    def fake_popen(args, **kwargs):
        state["spawns"] += 1
        return FakeProc()

    async def fake_health(url, **kw):
        await asyncio.sleep(0.02)
        return (False, [], "connection refused") if state["spawns"] == 0 else (True, ["qwen3.5-4b"], "")

    mgr = LlamaProcessManager(log_dir=tmp_path, popen_factory=fake_popen, health_checker=fake_health)
    r1, r2 = await asyncio.gather(
        mgr.start(s, startup_timeout_s=2.0, poll_interval_s=0.01),
        mgr.start(s, startup_timeout_s=2.0, poll_interval_s=0.01),
    )
    assert state["spawns"] == 1
    assert {r1.state, r2.state} == {"started", "already_running_managed"}

    stopped = await mgr.stop()
    assert stopped.state == "stopped"


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, text="<html><body>Not llama</body></html>"),
        httpx.Response(200, json={"status": "ok"}),
        httpx.Response(200, json={"data": []}),
    ],
)
async def test_check_llama_models_flags_non_llama_http_200_as_port_conflict(
    tmp_path: Path, response: httpx.Response
):
    s = _make_fake_assets(tmp_path)
    spawned = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: response)) as client:
        healthy, models, detail = await check_llama_models(s.llama_server_url, client=client)
        assert healthy is False
        assert models == []
        assert detail.startswith("HTTP 200")

        mgr = LlamaProcessManager(
            log_dir=tmp_path,
            popen_factory=lambda *a, **kw: spawned.append(a),
            health_checker=lambda url, **kw: check_llama_models(url, client=client),
        )
        with pytest.raises(LlamaPortConflictError):
            await mgr.start(s)
    assert spawned == []


async def _async_return(val):
    return val
