import json
import unittest
import httpx

from spikes.dsl_schema import (
    DSL_SYSTEM_PROMPT,
    TutorTurn,
    extract_json_object,
    get_tutor_turn_json_schema,
    parse_and_validate_turn,
    validate_scene_references,
)
from spikes.test_dsl import CS_PROMPTS, generate_validated_turn, probe_response_format_modes


VALID_TURN = {
    "topic": "OS Paging",
    "beats": [
        {
            "beat_id": "b1",
            "speech_text": "We split the virtual address and look up the page table.",
            "pause_ms": 500,
            "actions": [
                {"type": "add_node", "id": "va", "kind": "box", "label": "VA 0x14", "zone": "left"},
                {"type": "add_table", "id": "pt", "headers": ["Page", "Frame"], "rows": [["0", "5"], ["1", "9"]], "highlight_cells": [[1, 1]]},
                {"type": "connect", "from_id": "va", "to_id": "pt", "label": "lookup"},
                {"type": "highlight", "ids": ["pt"], "style": "focus"},
                {"type": "annotate", "target_id": "pt", "text": "Offset stays unchanged"},
            ],
        },
        {
            "beat_id": "b2",
            "speech_text": "Quick tangent on TLB, then back to main.",
            "pause_ms": 400,
            "actions": [
                {"type": "open_branch", "title": "TLB Cache"},
                {"type": "add_node", "id": "tlb", "kind": "note", "label": "Fast lookup cache", "zone": "center"},
                {"type": "close_branch"},
                {
                    "type": "replace_simplified",
                    "actions": [
                        {"type": "add_node", "id": "simple_va", "kind": "box", "label": "VA -> Frame", "zone": "center"},
                    ],
                },
            ],
        },
    ],
}


class TestDslSchemaAndRunner(unittest.TestCase):
    def test_schema_is_non_recursive_and_forbids_raw_coordinates(self):
        schema = get_tutor_turn_json_schema()
        self.assertIn("$defs", schema)
        self.assertNotIn("prefixItems", json.dumps(schema))
        bad = json.loads(json.dumps(VALID_TURN))
        bad["beats"][0]["actions"][0]["x"] = 120
        res = parse_and_validate_turn(json.dumps(bad))
        self.assertIsNone(res.turn)
        self.assertTrue(res.errors)

    def test_scene_validator_catches_invalid_refs_and_tracks_redraw_and_branches(self):
        turn = TutorTurn.model_validate(VALID_TURN)
        self.assertEqual(validate_scene_references(turn), [])

        # Referencing old ID after replace_simplified must fail
        bad = json.loads(json.dumps(VALID_TURN))
        bad["beats"][1]["actions"].append({"type": "highlight", "ids": ["va"], "style": "warn"})
        errs = validate_scene_references(TutorTurn.model_validate(bad))
        self.assertTrue(any("va" in e for e in errs))

        # Closing main canvas without open_branch must fail
        bad2 = json.loads(json.dumps(VALID_TURN))
        bad2["beats"][0]["actions"].append({"type": "close_branch"})
        errs2 = validate_scene_references(TutorTurn.model_validate(bad2))
        self.assertTrue(any("close_branch" in e for e in errs2))

        # Duplicate node ID must fail
        dup = json.loads(json.dumps(VALID_TURN))
        dup["beats"][0]["actions"].append({"type": "add_node", "id": "va", "kind": "box", "label": "Dup"})
        self.assertTrue(any("duplicate" in e.lower() for e in validate_scene_references(TutorTurn.model_validate(dup))))

        # Dangling connect from_id / to_id must fail
        bad_conn = json.loads(json.dumps(VALID_TURN))
        bad_conn["beats"][0]["actions"].append({"type": "connect", "from_id": "missing_a", "to_id": "missing_b"})
        conn_errs = validate_scene_references(TutorTurn.model_validate(bad_conn))
        self.assertTrue(any("missing_a" in e for e in conn_errs))
        self.assertTrue(any("missing_b" in e for e in conn_errs))

        # Branch isolation: main-canvas ID unavailable inside branch; branch-only ID unavailable after close_branch
        branch_leak = json.loads(json.dumps(VALID_TURN))
        branch_leak["beats"][1]["actions"].insert(1, {"type": "highlight", "ids": ["va"], "style": "focus"})
        branch_leak["beats"][1]["actions"].insert(4, {"type": "highlight", "ids": ["tlb"], "style": "focus"})
        branch_errs = validate_scene_references(TutorTurn.model_validate(branch_leak))
        self.assertTrue(any("va" in e for e in branch_errs))
        self.assertTrue(any("tlb" in e for e in branch_errs))

        # add_table row-width mismatch and out-of-bounds highlight_cells must fail
        bad_tbl = json.loads(json.dumps(VALID_TURN))
        bad_tbl["beats"][0]["actions"][1]["rows"] = [["0"]]
        bad_tbl["beats"][0]["actions"][1]["highlight_cells"] = [[5, 0]]
        tbl_errs = validate_scene_references(TutorTurn.model_validate(bad_tbl))
        self.assertTrue(any("cols" in e for e in tbl_errs))
        self.assertTrue(any("out of bounds" in e for e in tbl_errs))

    def test_parse_turn_flags_think_leak_as_error(self):
        leaked = f"<think>plan</think>\n{json.dumps(VALID_TURN)}"
        res = parse_and_validate_turn(leaked)
        self.assertTrue(res.had_think_leak)
        self.assertTrue(any("think" in e.lower() for e in res.errors))

    def test_extract_json_and_retry_feeds_validation_error(self):
        fenced = f"Here is the JSON:\n```json\n{json.dumps(VALID_TURN)}\n```"
        self.assertEqual(json.loads(extract_json_object(fenced))["topic"], "OS Paging")

        seen_bodies = []
        bad_ref = json.loads(json.dumps(VALID_TURN))
        bad_ref["beats"][0]["actions"].append({"type": "annotate", "target_id": "ghost_id", "text": "oops"})

        def handler(req: httpx.Request) -> httpx.Response:
            body = json.loads(req.content)
            seen_bodies.append(body)
            reply = json.dumps(bad_ref) if len(seen_bodies) == 1 else json.dumps(VALID_TURN)
            return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            out = generate_validated_turn("http://127.0.0.1:8081", "os_paging", "Explain paging", "json_schema", client=c, max_retries=1)
        self.assertTrue(out["passed"])
        self.assertEqual(out["attempts"], 2)
        self.assertIn("ghost_id", seen_bodies[1]["messages"][-1]["content"])

    def test_probe_falls_back_to_json_object_schema_when_json_schema_rejected(self):
        def handler(req: httpx.Request) -> httpx.Response:
            rf = json.loads(req.content).get("response_format", {})
            if rf.get("type") == "json_schema":
                return httpx.Response(400, text="unsupported response_format type")
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(VALID_TURN)}}]})

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            winner, report = probe_response_format_modes("http://127.0.0.1:8081", client=c)
        self.assertEqual(winner, "json_object_schema")
        self.assertFalse(report["json_schema"]["ok"])
        self.assertTrue(report["json_object_schema"]["ok"])
        self.assertEqual(len(CS_PROMPTS), 3)
        self.assertLess(len(DSL_SYSTEM_PROMPT.split()), 320)

    def test_retry_does_not_mask_attempt_one_think_leak(self):
        calls = 0

        def handler(req: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if calls == 1:
                return httpx.Response(
                    200,
                    json={"choices": [{"message": {"content": f"<think>secret</think>{json.dumps(VALID_TURN)}"}}]},
                )
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(VALID_TURN)}}]})

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            out = generate_validated_turn(
                "http://127.0.0.1:8081",
                "os_paging",
                "Explain paging",
                "json_schema",
                client=c,
                max_retries=1,
            )
        self.assertTrue(out["think_leak"])
        self.assertFalse(out["passed"])

