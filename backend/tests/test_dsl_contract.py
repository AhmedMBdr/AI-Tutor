from __future__ import annotations

import json
import os
from pathlib import Path

from app.models.dsl import TutorTurn

SCHEMA_PATH = (
    Path(__file__).resolve().parents[2]
    / "frontend"
    / "src"
    / "types"
    / "tutorTurn.schema.json"
)


def test_frontend_schema_snapshot_is_current() -> None:
    schema = TutorTurn.model_json_schema()
    rendered = json.dumps(schema, indent=2, sort_keys=True) + "\n"

    if os.environ.get("UPDATE_CONTRACTS") == "1":
        SCHEMA_PATH.parent.mkdir(parents=True, exist_ok=True)
        SCHEMA_PATH.write_text(rendered, encoding="utf-8", newline="\n")
        return

    assert SCHEMA_PATH.exists(), (
        f"Missing DSL schema snapshot at {SCHEMA_PATH}. "
        "Run with UPDATE_CONTRACTS=1 to generate it."
    )
    assert SCHEMA_PATH.read_text(encoding="utf-8") == rendered, (
        "frontend/src/types/tutorTurn.schema.json is out of sync with "
        "backend/app/models/dsl.py. Re-run with UPDATE_CONTRACTS=1."
    )
