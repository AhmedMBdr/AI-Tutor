from __future__ import annotations

import json

from app.models.dsl import sanitize_tutor_turn, validate_tutor_turn_strict
from app.session.canvas_tracker import apply_actions_to_canvas_ids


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


def test_render_mermaid_strips_code_fences_and_allows_highlight_annotate() -> None:
    payload = json.dumps(
        {
            "topic": "TCP Handshake",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Here is the TCP three-way handshake sequence.",
                    "pause_ms": 500,
                    "actions": [
                        {
                            "type": "render_mermaid",
                            "id": "tcp_seq",
                            "code": "```mermaid\nsequenceDiagram\nA->>B: SYN\n```",
                            "label": "TCP Handshake",
                            "zone": "center",
                        },
                        {
                            "type": "highlight",
                            "ids": ["tcp_seq"],
                            "style": "focus",
                        },
                        {
                            "type": "annotate",
                            "target_id": "tcp_seq",
                            "text": "3-way handshake",
                        },
                    ],
                }
            ],
        }
    )

    result = sanitize_tutor_turn(payload)
    assert result.turn is not None
    assert result.dropped_actions == 0
    actions = result.turn.beats[0].actions
    assert len(actions) == 3
    assert actions[0].type == "render_mermaid"
    assert actions[0].code == "sequenceDiagram\nA->>B: SYN"
    assert result.final_canvas_ids == ["tcp_seq"]

    strict = validate_tutor_turn_strict(result.turn.model_dump_json())
    assert strict.turn is not None
    assert strict.errors == []

    # Whitespace-only fenced mermaid code is dropped cleanly
    empty_payload = json.dumps(
        {
            "topic": "Empty Mermaid",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Skipping empty diagram.",
                    "actions": [
                        {
                            "type": "render_mermaid",
                            "id": "empty_m",
                            "code": "```mermaid\n   \n```",
                        }
                    ],
                }
            ],
        }
    )
    empty_res = sanitize_tutor_turn(empty_payload)
    assert empty_res.turn is not None
    assert empty_res.dropped_actions == 1
    assert empty_res.turn.beats[0].actions == []


def test_show_figure_validates_and_registers_canvas_id() -> None:
    payload = json.dumps(
        {
            "topic": "CPU Datapath",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Let's inspect the lecture CPU datapath figure.",
                    "pause_ms": 500,
                    "actions": [
                        {
                            "type": "show_figure",
                            "id": "cpu_fig",
                            "figure_id": "fig-001",
                            "zone": "center",
                        },
                        {
                            "type": "annotate",
                            "target_id": "cpu_fig",
                            "text": "ALU path",
                        },
                    ],
                }
            ],
        }
    )

    result = sanitize_tutor_turn(payload)
    assert result.turn is not None
    assert result.dropped_actions == 0
    assert len(result.turn.beats[0].actions) == 2
    assert result.turn.beats[0].actions[0].type == "show_figure"
    assert result.final_canvas_ids == ["cpu_fig"]

    tracked: set[str] = set()
    apply_actions_to_canvas_ids(tracked, result.turn.beats[0].actions)
    assert tracked == {"cpu_fig"}

    # Blank figure_id is rejected
    bad_payload = json.dumps(
        {
            "topic": "CPU Datapath",
            "beats": [
                {
                    "beat_id": "b1",
                    "speech_text": "Bad figure ref.",
                    "actions": [
                        {
                            "type": "show_figure",
                            "id": "cpu_fig",
                            "figure_id": "   ",
                        }
                    ],
                }
            ],
        }
    )
    bad_res = sanitize_tutor_turn(bad_payload)
    assert bad_res.turn is not None
    assert bad_res.dropped_actions == 1
    assert bad_res.turn.beats[0].actions == []
