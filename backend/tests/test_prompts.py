import pytest

from app.prompts import load_prompt, render_prompt
from app.providers.base import json_schema_format


def test_load_prompt_reads_packaged_files():
    for name in ("live_system", "prep_outline", "prep_objective", "vision_diagram"):
        assert load_prompt(name).strip()


def test_render_prompt_substitutes_and_rejects_leftovers_and_unused():
    out = render_prompt("prep_outline", min_objectives=3, max_objectives=8)
    assert "3-8 objectives" in out and "{{" not in out
    with pytest.raises(KeyError, match="max_objectives"):
        render_prompt("prep_outline", min_objectives=3)
    with pytest.raises(KeyError, match="extra_key"):
        render_prompt("prep_outline", min_objectives=3, max_objectives=8, extra_key="x")


def test_render_prompt_preserves_literal_json_braces():
    out = render_prompt("vision_diagram", page_hint=" (Page 2)", caption_hint="")
    assert '{"summary":' in out and "(Page 2)" in out


def test_render_prompt_prep_objective_substitutes_max_tokens():
    out = render_prompt("prep_objective", max_tokens=1200)
    assert "under 1200 tokens" in out and "{{" not in out


def test_json_schema_format_shape():
    f = json_schema_format("x", {"type": "object"})
    assert f == {
        "type": "json_schema",
        "json_schema": {"name": "x", "strict": True, "schema": {"type": "object"}},
    }
