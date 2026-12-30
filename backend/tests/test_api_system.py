from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from app.api.system import get_health_http_client, get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.settings import AppSettings
from app.providers.registry import ProviderRegistry


async def test_health_reports_kokoro_local_status(tmp_path: Path):
    kokoro_dir = tmp_path / "kokoro"
    kokoro_dir.mkdir()
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()

    settings = AppSettings(
        obsidian_vault_path=str(vault_dir),
        stt_cache_root=str(tmp_path),
        piper_voices_dir=str(tmp_path),
        kokoro_models_dir=str(kokoro_dir),
    )
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(settings)
    registry = ProviderRegistry(settings)
    mock_http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"data": [{"id": "qwen"}]}))
    )

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: registry
    app.dependency_overrides[get_health_http_client] = lambda: mock_http
    try:
        with TestClient(app) as client:
            r_missing = client.get("/api/health")
            assert r_missing.status_code == 200
            tts_missing = r_missing.json()["tts"]
            assert "kokoro_local" in tts_missing
            assert tts_missing["kokoro_local"]["status"] == "not_downloaded"

            (kokoro_dir / "kokoro-v1.0.int8.onnx").write_bytes(b"int8")
            (kokoro_dir / "voices-v1.0.bin").write_bytes(b"voices")

            r_ready = client.get("/api/health")
            assert r_ready.status_code == 200
            tts_ready = r_ready.json()["tts"]
            assert tts_ready["kokoro_local"]["status"] == "ready"
            assert tts_ready["kokoro_local"]["path"].endswith("kokoro-v1.0.int8.onnx")
    finally:
        app.dependency_overrides.clear()
        await registry.aclose()
        await mock_http.aclose()
