from __future__ import annotations

import asyncio
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from app.prep.text_utils import _extract_json_object
from app.providers.base import ChatMessage, LLMProvider, LLMRequest, ReasoningMode, json_schema_format
from app.providers.errors import ProviderCancelledError, ProviderUnavailableError

THINK_LEAK_RETRY_BONUS: int = 1024
THINK_LEAK_RETRY_MAX_TOKENS: int = 4096

_T = TypeVar("_T", bound=BaseModel)


async def complete_structured(
    llm_provider: LLMProvider,
    messages: list[ChatMessage],
    *,
    max_tokens: int,
    schema_name: str,
    model_cls: type[_T],
    context_label: str,
    pass_name: str,
    enable_thinking: bool = False,
    reasoning_mode: ReasoningMode | None = None,
    temperature: float = 0.2,
    cancel_event: asyncio.Event | None = None,
) -> _T:
    """Call an LLM with strict JSON schema, 400 format fallback, and 1 validation retry."""
    schema_fmt = json_schema_format(schema_name, model_cls.model_json_schema())
    is_remote = llm_provider.provider_id != "local_llama"
    formats: list[dict[str, Any] | None] = [schema_fmt]
    if is_remote:
        formats.extend([{"type": "json_object"}, None])

    fmt_index = 0
    effective_max_tokens = max_tokens
    last_err: Exception | None = None
    for attempt in range(2):
        attempt_messages = list(messages)
        if attempt == 1:
            err_hint = f" Parse error: {last_err}." if last_err is not None else ""
            attempt_messages.append(
                ChatMessage(
                    role="user",
                    content=(
                        f"Your previous reply was not valid JSON matching the required schema.{err_hint} "
                        "Return ONLY a single valid JSON object matching every required field. "
                        'Escape all internal double quotes as \\" and newlines as \\n, and do not use trailing commas.'
                    ),
                )
            )

        while True:
            if cancel_event is not None and cancel_event.is_set():
                raise ProviderCancelledError("Structured LLM call cancelled.")
            req = LLMRequest(
                messages=attempt_messages,
                max_tokens=effective_max_tokens,
                temperature=temperature,
                enable_thinking=enable_thinking,
                reasoning_mode=reasoning_mode,
                response_format=formats[fmt_index],
            )
            try:
                resp = await llm_provider.complete(req, cancel_event=cancel_event)
                break
            except ProviderUnavailableError as exc:
                can_fallback = (
                    is_remote
                    and "400" in str(exc)
                    and fmt_index + 1 < len(formats)
                )
                if can_fallback:
                    fmt_index += 1
                    continue
                raise

        if not resp.text.strip():
            last_err = ValueError(
                f"Response content was empty (thinking tokens exhausted max_tokens={effective_max_tokens})"
                if resp.had_think_leak
                else "Response did not contain a valid JSON object"
            )
            if resp.had_think_leak:
                effective_max_tokens = min(
                    effective_max_tokens + THINK_LEAK_RETRY_BONUS,
                    max(THINK_LEAK_RETRY_MAX_TOKENS, effective_max_tokens),
                )
            if is_remote and fmt_index + 1 < len(formats):
                fmt_index += 1
            continue

        try:
            data = _extract_json_object(resp.text)
            return model_cls.model_validate(data)
        except ValidationError as exc:
            last_err = exc
        except ValueError as exc:
            last_err = exc
            if resp.had_think_leak or (
                resp.completion_tokens and resp.completion_tokens >= effective_max_tokens - 16
            ):
                effective_max_tokens = min(
                    effective_max_tokens + THINK_LEAK_RETRY_BONUS,
                    max(THINK_LEAK_RETRY_MAX_TOKENS, effective_max_tokens),
                )

    raise ProviderUnavailableError(
        f"LLM failed to produce valid {pass_name} JSON for '{context_label}': {last_err}"
    )
