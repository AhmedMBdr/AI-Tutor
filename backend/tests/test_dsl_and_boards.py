import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api.system import get_health_http_client, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.dsl import (
    AddNodeAction,
    AddTableAction,
    ConnectAction,
    HighlightAction,
    get_tutor_turn_json_schema,
    sanitize_tutor_turn,
    validate_tutor_turn_strict,
)
from app.models.settings import AppSettings


def test_strict_dsl_schema_forbids_coordinates_and_tracks_existing_ids():
    schema = get_tutor_turn_json_schema()
    assert "$defs" in schema
    assert "prefixItems" not in json.dumps(schema)

    # Extra coordinate keys must be rejected in strict mode.
    coord_payload = json.dumps(
        {
            "topic": "Paging",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Virtual address maps to physical frame.",
                    "pause_ms": 400,
                    "actions": [
                        {
                            "type": "add_node",
                            "id": "va",
                            "kind": "box",
                            "label": "VA",
                            "x": 100,
                            "y": 200,
                            "width": 160,
                            "height": 80,
                        }
                    ],
                }
            ],
        }
    )
    coord_res = validate_tutor_turn_strict(coord_payload)
    assert coord_res.turn is None
    assert coord_res.errors

    # Referencing an ID from existing_ids must succeed.
    valid_existing_payload = json.dumps(
        {
            "topic": "Paging",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Highlight the previous virtual address node.",
                    "actions": [
                        {"type": "add_node", "id": "pa_new", "kind": "box", "label": "PA"},
                        {"type": "connect", "from_id": "va_prev", "to_id": "pa_new"},
                        {"type": "highlight", "ids": ["va_prev"], "style": "focus"},
                    ],
                }
            ],
        }
    )
    ok_res = validate_tutor_turn_strict(valid_existing_payload, existing_ids={"va_prev"})
    assert ok_res.errors == []
    assert ok_res.turn is not None

    # Reject unknown IDs, duplicate IDs, mismatched table row widths, out-of-bounds highlight_cells,
    # and close_branch when branch_depth == 0.
    bad_refs_payload = json.dumps(
        {
            "topic": "Bad Refs",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Testing referential integrity errors.",
                    "actions": [
                        {"type": "add_node", "id": "va_prev", "kind": "box", "label": "Dup"},
                        {"type": "connect", "from_id": "va_prev", "to_id": "missing_node"},
                        {
                            "type": "add_table",
                            "id": "pt",
                            "headers": ["VPN", "PFN"],
                            "rows": [["0"]],
                            "highlight_cells": [[0, 1], [5, 0]],
                        },
                        {"type": "close_branch"},
                    ],
                }
            ],
        }
    )
    bad_res = validate_tutor_turn_strict(
        bad_refs_payload, existing_ids={"va_prev"}, branch_depth=0
    )
    assert bad_res.turn is None
    joined = "\n".join(bad_res.errors)
    assert "duplicate" in joined.lower()
    assert "missing_node" in joined
    assert "expected 2" in joined
    assert "out of bounds" in joined.lower()
    assert "close_branch" in joined

    # close_branch is allowed when branch_depth == 1.
    branch_close_payload = json.dumps(
        {
            "topic": "Return",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Returning to main board.",
                    "actions": [{"type": "close_branch"}],
                }
            ],
        }
    )
    branch_ok = validate_tutor_turn_strict(branch_close_payload, branch_depth=1)
    assert branch_ok.errors == []
    assert branch_ok.turn is not None


def test_sanitize_tutor_turn_partial_recovery_and_existing_canvas_ids():
    raw_llm_output = """<think>drafting the paging board</think>
```json
{
  "topic": "Paging Walkthrough",
  "beats": [
    {
      "beat_id": "b1",
      "speech_text": "First we draw the virtual address and page table.",
      "pause_ms": 500,
      "actions": [
        {
          "type": "add_node",
          "id": "n1",
          "kind": "box",
          "label": "Virtual Addr",
          "x": 120,
          "y": 40
        },
        {
          "type": "add_table",
          "id": "t1",
          "headers": ["VPN", "PFN"],
          "rows": [["0"]],
          "highlight_cells": [[0, 1], [9, 9]]
        },
        {
          "type": "connect",
          "from_id": "prev_node",
          "to_id": "t1",
          "label": "lookup"
        },
        {
          "type": "connect",
          "from_id": "prev_node",
          "to_id": "ghost"
        },
        {
          "type": "highlight",
          "ids": ["prev_node", "ghost"],
          "style": "focus"
        },
        {
          "type": "add_node",
          "id": "n1",
          "kind": "box",
          "label": "Duplicate Node"
        }
      ]
    },
    {
      "beat_id": "b2",
      "speech_text": "Now let us summarize without drawing.",
      "actions": [
        {"type": "close_branch"}
      ]
    },
  ]
}
```"""

    res = sanitize_tutor_turn(raw_llm_output, existing_ids={"prev_node"}, branch_depth=0)
    assert res.turn is not None
    assert res.had_think_leak is True
    assert res.used_repair is True
    assert res.dropped_actions >= 2
    assert len(res.warnings) >= 4
    assert len(res.turn.beats) == 2

    b1_actions = res.turn.beats[0].actions
    assert len(b1_actions) == 4
    assert isinstance(b1_actions[0], AddNodeAction)
    assert b1_actions[0].id == "n1"
    assert isinstance(b1_actions[1], AddTableAction)
    assert b1_actions[1].rows == [["0", ""]]
    assert b1_actions[1].highlight_cells == [[0, 1]]
    assert isinstance(b1_actions[2], ConnectAction)
    assert b1_actions[2].from_id == "prev_node"
    assert b1_actions[2].to_id == "t1"
    assert isinstance(b1_actions[3], HighlightAction)
    assert b1_actions[3].ids == ["prev_node"]

    # Beat 2 had only an invalid close_branch -> preserved as speech-only.
    b2 = res.turn.beats[1]
    assert b2.speech_text == "Now let us summarize without drawing."
    assert b2.actions == []

    assert res.final_canvas_ids == sorted(["prev_node", "n1", "t1"])
    assert res.final_branch_depth == 0

    # Completely unparseable prose returns turn=None with warnings.
    unparseable = sanitize_tutor_turn(
        "Sure! Here is an explanation of paging without any JSON at all.",
        existing_ids={"prev_node"},
    )
    assert unparseable.turn is None
    assert unparseable.warnings
    assert unparseable.final_canvas_ids == ["prev_node"]


def test_equation_render_mode_setting_defaults_and_persists_in_health(tmp_path: Path):
    assert AppSettings().equation_render_mode == "unicode"
    with pytest.raises(ValidationError):
        AppSettings(equation_render_mode="latex")  # type: ignore[arg-type]

    store = SettingsStore(tmp_path / "config.local.json")
    store.load()
    mock_http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda req: httpx.Response(503))
    )
    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_health_http_client] = lambda: mock_http
    try:
        with TestClient(app) as client:
            r1 = client.get("/api/health")
            assert r1.status_code == 200
            assert r1.json()["equation_render_mode"] == "unicode"

            updated = store.current.model_copy(update={"equation_render_mode": "svg"})
            r_put = client.put("/api/settings", json=updated.model_dump())
            assert r_put.status_code == 200
            assert r_put.json()["equation_render_mode"] == "svg"

            r2 = client.get("/api/health")
            assert r2.status_code == 200
            assert r2.json()["equation_render_mode"] == "svg"
    finally:
        app.dependency_overrides.clear()


def test_boards_api_roundtrip_and_security(tmp_path: Path):
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=""))

    scene_payload = {
        "type": "excalidraw",
        "version": 2,
        "source": "local-ai-tutor",
        "elements": [
            {
                "id": "node-va",
                "type": "rectangle",
                "x": 80,
                "y": 120,
                "width": 200,
                "height": 80,
                "customData": {
                    "semanticId": "va",
                    "label": "Virtual Address",
                    "kind": "box",
                },
            }
        ],
        "appState": {"viewBackgroundColor": "#ffffff"},
        "files": {
            "eq-file-1": {
                "id": "eq-file-1",
                "mimeType": "image/svg+xml",
                "dataURL": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
                "created": 1700000000000,
            }
        },
    }

    app.dependency_overrides[get_settings_store] = lambda: store
    try:
        with TestClient(app) as client:
            # 1. Unconfigured vault => 400 across all /api/boards routes.
            assert client.get("/api/boards").status_code == 400
            assert client.post("/api/boards/demo", json=scene_payload).status_code == 400
            assert client.get("/api/boards/demo").status_code == 400

            # 2. Configure valid vault.
            vault_dir = tmp_path / "vault"
            vault_dir.mkdir()
            store.save(AppSettings(obsidian_vault_path=str(vault_dir)))

            assert client.get("/api/boards").status_code == 200
            assert client.get("/api/boards").json() == []

            # Save board & verify roundtrip preserves customData and SVG files.
            r_save = client.post("/api/boards/paging-obj01", json=scene_payload)
            assert r_save.status_code == 200
            save_body = r_save.json()
            assert save_body["filename"] == "paging-obj01.excalidraw"
            assert save_body["element_count"] == 1
            assert Path(save_body["path"]).is_file()

            r_list = client.get("/api/boards")
            assert r_list.status_code == 200
            assert r_list.json() == ["paging-obj01.excalidraw"]

            r_get = client.get("/api/boards/paging-obj01")
            assert r_get.status_code == 200
            loaded = r_get.json()
            assert loaded == scene_payload
            assert loaded["elements"][0]["customData"]["semanticId"] == "va"
            assert loaded["files"]["eq-file-1"]["mimeType"] == "image/svg+xml"

            # Missing board => 404.
            assert client.get("/api/boards/does-not-exist").status_code == 404

            # Path traversal attempts => 400 or 404.
            for bad_name in ("..", "sub%2Fdir", "C:evil"):
                assert client.get(f"/api/boards/{bad_name}").status_code in (400, 404)
                assert client.post(f"/api/boards/{bad_name}", json=scene_payload).status_code in (
                    400,
                    404,
                )

            # Non-Excalidraw payload => 422.
            assert client.post("/api/boards/bad-payload", json={"type": "invalid"}).status_code == 422
    finally:
        app.dependency_overrides.clear()
