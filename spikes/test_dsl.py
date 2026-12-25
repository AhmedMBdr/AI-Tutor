from __future__ import annotations

import argparse
import sys
import time
from typing import Any

import httpx

from spikes.dsl_schema import (
    DSL_SYSTEM_PROMPT,
    get_tutor_turn_json_schema,
    parse_and_validate_turn,
)
from spikes.llama_client import (
    LlamaServerUnavailableError,
    build_non_thinking_payload,
    check_llama_server,
    query_vram_mib,
    resolve_llama_url,
)

CS_PROMPTS: list[tuple[str, str]] = [
    (
        "os_paging",
        "Teach Operating Systems Virtual-to-Physical Page Table lookup in 2-3 beats. "
        "Include a virtual address box, a page table via add_table, a physical frame box, "
        "connect arrows, highlight the matched entry, and annotate the page offset.",
    ),
    (
        "avl_rl_rotation",
        "Teach an AVL Tree Right-Left (RL) Rotation in 2-3 beats. First draw the 3 unbalanced "
        "nodes with connect arrows and highlight the imbalanced node with style warn; then use "
        "replace_simplified to redraw the clean balanced 3-node tree.",
    ),
    (
        "risc_pipeline_hazard",
        "Teach a 5-Stage RISC Pipeline (IF, ID, EX, MEM, WB) RAW data hazard in 3 beats. "
        "Draw the pipeline stages and highlight the hazard with style warn, then open_branch "
        "titled 'Data Forwarding' with one explanatory node and close_branch back to main.",
    ),
]


def build_response_format(mode: str, schema: dict[str, Any]) -> dict[str, Any] | None:
    if mode == "json_schema":
        return {
            "type": "json_schema",
            "json_schema": {
                "name": "tutor_turn",
                "strict": True,
                "schema": schema,
            },
        }
    if mode == "json_object_schema":
        return {
            "type": "json_object",
            "schema": schema,
        }
    if mode == "prompt_only":
        return None
    raise ValueError(f"Unsupported response_format mode: {mode!r}")


def _post_completion(
    client: httpx.Client,
    base_url: str,
    payload: dict[str, Any],
) -> tuple[int, str, str, str]:
    url = f"{base_url.rstrip('/')}/v1/chat/completions"
    try:
        resp = client.post(url, json=payload)
    except httpx.HTTPError as exc:
        return 0, "", "", f"HTTP transport error: {exc}"

    if resp.status_code != 200:
        return resp.status_code, "", "", f"HTTP {resp.status_code}: {resp.text[:240]}"

    try:
        body = resp.json()
        msg = body["choices"][0]["message"]
        content = msg.get("content") or ""
        reasoning = msg.get("reasoning_content") or ""
        return 200, str(content), str(reasoning), ""
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        return resp.status_code, "", "", f"Malformed chat completion response: {exc}"


def probe_response_format_modes(
    base_url: str,
    client: httpx.Client | None = None,
    *,
    model: str = "local",
    timeout_s: float = 60.0,
) -> tuple[str, dict[str, dict[str, Any]]]:
    schema = get_tutor_turn_json_schema()
    probe_messages = [
        {"role": "system", "content": DSL_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": "Emit a minimal 1-beat TutorTurn with one box node titled 'CPU' and highlight it.",
        },
    ]

    own_client = client is None
    c = client if client is not None else httpx.Client(timeout=timeout_s)
    report: dict[str, dict[str, Any]] = {}
    try:
        for mode in ("json_schema", "json_object_schema"):
            t0 = time.perf_counter()
            payload = build_non_thinking_payload(
                probe_messages,
                model=model,
                max_tokens=256,
                temperature=0.1,
                stream=False,
                response_format=build_response_format(mode, schema),
            )
            status, content, reasoning, http_err = _post_completion(c, base_url, payload)
            elapsed_s = time.perf_counter() - t0
            if http_err:
                report[mode] = {
                    "ok": False,
                    "status_code": status,
                    "latency_s": round(elapsed_s, 3),
                    "error": http_err,
                }
                continue

            val = parse_and_validate_turn(content, reasoning)
            report[mode] = {
                "ok": val.turn is not None and not val.errors,
                "status_code": status,
                "latency_s": round(elapsed_s, 3),
                "had_think_leak": val.had_think_leak,
                "used_repair": val.used_repair,
                "errors": val.errors,
            }

        if report["json_schema"]["ok"]:
            winner = "json_schema"
        elif report["json_object_schema"]["ok"]:
            winner = "json_object_schema"
        else:
            winner = "prompt_only"
        return winner, report
    finally:
        if own_client:
            c.close()


def generate_validated_turn(
    base_url: str,
    topic_id: str,
    user_prompt: str,
    mode: str,
    *,
    client: httpx.Client | None = None,
    max_retries: int = 1,
    model: str = "local",
    timeout_s: float = 120.0,
) -> dict[str, Any]:
    schema = get_tutor_turn_json_schema()
    rf = build_response_format(mode, schema)
    messages: list[dict[str, str]] = [
        {"role": "system", "content": DSL_SYSTEM_PROMPT},
        {"role": "user", "content": user_prompt},
    ]

    own_client = client is None
    c = client if client is not None else httpx.Client(timeout=timeout_s)
    t0 = time.perf_counter()
    last_errors: list[str] = []
    any_think_leak = False
    last_used_repair = False

    try:
        for attempt in range(1, max_retries + 2):
            payload = build_non_thinking_payload(
                messages,
                model=model,
                max_tokens=900,
                temperature=0.1,
                stream=False,
                response_format=rf,
            )
            _status, content, reasoning, http_err = _post_completion(c, base_url, payload)
            if http_err:
                last_errors = [http_err]
                if attempt <= max_retries:
                    continue
                break

            val = parse_and_validate_turn(content, reasoning)
            last_errors = val.errors
            any_think_leak = any_think_leak or val.had_think_leak
            last_used_repair = val.used_repair

            if val.turn is not None and not val.errors:
                elapsed_s = time.perf_counter() - t0
                errors = (
                    ["Thinking leak detected on an earlier attempt"]
                    if any_think_leak
                    else []
                )
                return {
                    "topic": topic_id,
                    "mode": mode,
                    "attempts": attempt,
                    "beats": len(val.turn.beats),
                    "actions": sum(len(b.actions) for b in val.turn.beats),
                    "think_leak": any_think_leak,
                    "used_repair": val.used_repair,
                    "latency_s": round(elapsed_s, 3),
                    "passed": not any_think_leak,
                    "errors": errors,
                }

            if attempt <= max_retries:
                messages.append({"role": "assistant", "content": content})
                messages.append(
                    {
                        "role": "user",
                        "content": (
                            "Fix these exact validation errors and return ONLY the corrected "
                            f"TutorTurn JSON: {'; '.join(val.errors)}"
                        ),
                    }
                )

        elapsed_s = time.perf_counter() - t0
        return {
            "topic": topic_id,
            "mode": mode,
            "attempts": max_retries + 1,
            "beats": 0,
            "actions": 0,
            "think_leak": any_think_leak,
            "used_repair": last_used_repair,
            "latency_s": round(elapsed_s, 3),
            "passed": False,
            "errors": last_errors,
        }
    finally:
        if own_client:
            c.close()


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Phase 0 Qwen 3.5 4B Whiteboard DSL compliance spike")
    parser.add_argument("--llama-url", default=None, help="llama-server base URL (default: http://127.0.0.1:8081)")
    parser.add_argument(
        "--mode",
        default="auto",
        choices=["auto", "json_schema", "json_object_schema", "prompt_only"],
        help="response_format mode (default: auto probe)",
    )
    parser.add_argument("--max-retries", type=int, default=1, help="Max validation retries per prompt")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    base_url = resolve_llama_url(args.llama_url)

    try:
        models = check_llama_server(base_url)
    except LlamaServerUnavailableError as exc:
        print(f"ERROR (LlamaServerUnavailableError): {exc}", file=sys.stderr)
        return 2

    model_id = models[0]
    if args.mode == "auto":
        mode, probe_report = probe_response_format_modes(base_url, model=model_id)
        print(f"probe_winner={mode} report={probe_report}")
    else:
        mode = args.mode
        print(f"probe_winner={mode} (forced via --mode)")

    results: list[dict[str, Any]] = []
    vram_samples: list[int] = [query_vram_mib().used_mib]
    for topic_id, prompt in CS_PROMPTS:
        res = generate_validated_turn(
            base_url,
            topic_id,
            prompt,
            mode,
            max_retries=args.max_retries,
            model=model_id,
        )
        results.append(res)
        vram_samples.append(query_vram_mib().used_mib)
        print(
            f"topic={res['topic']} mode={res['mode']} attempts={res['attempts']} "
            f"beats={res['beats']} actions={res['actions']} think_leak={res['think_leak']} "
            f"used_repair={res['used_repair']} latency_s={res['latency_s']} passed={res['passed']}"
        )
        if res["errors"]:
            print(f"  errors={res['errors']}")

    passed_count = sum(1 for r in results if r["passed"] and not r["think_leak"])
    any_think_leak = any(r["think_leak"] for r in results)
    peak_vram_mib = max(vram_samples)
    print(
        f"summary={passed_count}/{len(CS_PROMPTS)} mode={mode} "
        f"any_think_leak={any_think_leak} peak_vram_mib={peak_vram_mib}"
    )
    return 0 if passed_count == len(CS_PROMPTS) and not any_think_leak else 1


if __name__ == "__main__":
    raise SystemExit(main())
