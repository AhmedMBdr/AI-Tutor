from __future__ import annotations

import json

from app.models.dsl import sanitize_tutor_turn


def test_sanitize_tutor_turn_caps_runaway_beats_with_warning() -> None:
    payload = json.dumps(
        {
            "topic": "Binary Search",
            "beats": [
                {
                    "beat_id": f"b{i}",
                    "speech_text": f"Beat {i} explains the next step.",
                    "pause_ms": 400,
                    "actions": [
                        {
                            "type": "add_node",
                            "id": f"n{i}",
                            "kind": "box",
                            "label": f"Node {i}",
                        }
                    ],
                }
                for i in range(1, 9)
            ],
        }
    )

    result = sanitize_tutor_turn(payload)
    assert result.turn is not None
    assert len(result.turn.beats) == 6
    assert any("beat cap" in warning.lower() for warning in result.warnings)
    assert result.final_canvas_ids == [f"n{i}" for i in range(1, 7)]
