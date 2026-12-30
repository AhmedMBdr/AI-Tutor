import asyncio
from collections.abc import AsyncIterator
import contextlib
import json
import re
from typing import Any

import httpx

from app.providers.base import LLMProvider, LLMRequest, LLMResponse, LLMStreamChunk, ReasoningMode
from app.providers.errors import ProviderCancelledError, ProviderUnavailableError

_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)


def reasoning_chat_template_kwargs(mode: ReasoningMode) -> dict[str, Any]:
    """Build top-level chat_template_kwargs without mixing enable_thinking & reasoning_effort."""
    if mode == "off":
        return {"chat_template_kwargs": {"enable_thinking": False}}
    if mode == "low":
        return {"chat_template_kwargs": {"reasoning_effort": "low"}}
    return {}


def has_think_leak(text: str, reasoning_content: str = "") -> bool:
    return bool(reasoning_content) or bool(_THINK_TAG_RE.search(text or ""))


def _chat_completions_url(base_url: str) -> str:
    cleaned = base_url.rstrip("/")
    return f"{cleaned}/chat/completions" if cleaned.endswith("/v1") else f"{cleaned}/v1/chat/completions"


def _sanitize(text: str, secret: str) -> str:
    return text.replace(secret, "[REDACTED]") if secret else text


def _exc_detail(exc: Exception, secret: str) -> str:
    return _sanitize(str(exc), secret) or type(exc).__name__


class _BaseOpenAIChatLLM(LLMProvider):
    _allow_strip_chat_template_kwargs: bool = False

    def __init__(
        self,
        base_url: str,
        default_model: str,
        api_key: str = "",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 300.0,
        default_reasoning_mode: ReasoningMode = "default",
    ) -> None:
        self._base_url = base_url.strip().rstrip("/")
        self._default_model = default_model.strip()
        self._api_key = api_key
        self._client = client
        self._owns_client = client is None
        self._timeout_s = timeout_s
        self._default_reasoning_mode: ReasoningMode = default_reasoning_mode
        self._chat_template_kwargs_supported: bool = True

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout_s)
        return self._client

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        return headers

    def _extra_payload(self, request: LLMRequest) -> dict[str, Any]:
        return {}

    def _build_payload(self, request: LLMRequest, *, stream: bool) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": request.model or self._default_model,
            "messages": [m.model_dump() for m in request.messages],
            "max_tokens": request.max_tokens,
            "temperature": request.temperature,
            "stream": stream,
        }
        if request.response_format is not None:
            payload["response_format"] = request.response_format
        payload.update(self._extra_payload(request))
        return payload

    async def _post_with_cancel(
        self,
        url: str,
        payload: dict[str, Any],
        cancel_event: asyncio.Event | None,
    ) -> httpx.Response:
        client = self._get_client()
        post_task = asyncio.create_task(client.post(url, headers=self._headers(), json=payload))
        cancel_task: asyncio.Task[bool] | None = None
        try:
            if cancel_event is not None:
                cancel_task = asyncio.create_task(cancel_event.wait())
                done, _ = await asyncio.wait({post_task, cancel_task}, return_when=asyncio.FIRST_COMPLETED)
                if cancel_task in done:
                    post_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await post_task
                    raise ProviderCancelledError(f"{self.provider_id} request cancelled")
            return await post_task
        except httpx.HTTPError as exc:
            raise ProviderUnavailableError(
                f"{self.provider_id} request failed: {_exc_detail(exc, self._api_key)}"
            ) from exc
        finally:
            if not post_task.done():
                post_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await post_task
            if cancel_task is not None and not cancel_task.done():
                cancel_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await cancel_task

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} request cancelled before send")

        url = _chat_completions_url(self._base_url)
        payload = self._build_payload(request, stream=False)
        resp = await self._post_with_cancel(url, payload, cancel_event)
        if (
            resp.status_code == 400
            and self._allow_strip_chat_template_kwargs
            and "chat_template_kwargs" in payload
        ):
            retry_payload = {k: v for k, v in payload.items() if k != "chat_template_kwargs"}
            resp = await self._post_with_cancel(url, retry_payload, cancel_event)
            if resp.status_code < 400:
                self._chat_template_kwargs_supported = False

        if resp.status_code >= 400:
            raise ProviderUnavailableError(f"{self.provider_id} returned HTTP {resp.status_code}")

        try:
            data = resp.json()
            choice = data["choices"][0]
            message = choice.get("message") or {}
            text = message.get("content") or ""
            reasoning = message.get("reasoning_content") or ""
            usage = data.get("usage") or {}
            completion_tokens = int(usage.get("completion_tokens") or 0)
            model = str(data.get("model") or request.model or self._default_model)
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            raise ProviderUnavailableError(f"{self.provider_id} returned malformed response") from exc

        return LLMResponse(
            text=text,
            completion_tokens=completion_tokens,
            had_think_leak=has_think_leak(text, reasoning),
            model=model,
        )

    async def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        if cancel_event is not None and cancel_event.is_set():
            raise ProviderCancelledError(f"{self.provider_id} stream cancelled before send")

        url = _chat_completions_url(self._base_url)
        client = self._get_client()
        payload = self._build_payload(request, stream=True)
        completion_tokens: int | None = None
        had_leak = False
        emitted_final = False

        try:
            for attempt in range(2):
                async with client.stream("POST", url, headers=self._headers(), json=payload) as resp:
                    if (
                        resp.status_code == 400
                        and attempt == 0
                        and self._allow_strip_chat_template_kwargs
                        and "chat_template_kwargs" in payload
                    ):
                        payload = {k: v for k, v in payload.items() if k != "chat_template_kwargs"}
                        continue
                    if resp.status_code >= 400:
                        raise ProviderUnavailableError(f"{self.provider_id} returned HTTP {resp.status_code}")
                    if attempt == 1:
                        self._chat_template_kwargs_supported = False

                    line_iter = resp.aiter_lines()
                    while True:
                        if cancel_event is not None:
                            if cancel_event.is_set():
                                raise ProviderCancelledError(f"{self.provider_id} stream cancelled")
                            line_task = asyncio.create_task(anext(line_iter))
                            cancel_task = asyncio.create_task(cancel_event.wait())
                            try:
                                done, _ = await asyncio.wait(
                                    {line_task, cancel_task}, return_when=asyncio.FIRST_COMPLETED
                                )
                                if cancel_task in done:
                                    line_task.cancel()
                                    with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                                        await line_task
                                    raise ProviderCancelledError(f"{self.provider_id} stream cancelled")
                                line = line_task.result()
                            except StopAsyncIteration:
                                break
                            finally:
                                if not line_task.done():
                                    line_task.cancel()
                                    with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                                        await line_task
                                if not cancel_task.done():
                                    cancel_task.cancel()
                                    with contextlib.suppress(asyncio.CancelledError):
                                        await cancel_task
                        else:
                            try:
                                line = await anext(line_iter)
                            except StopAsyncIteration:
                                break

                        stripped = line.strip()
                        if not stripped or not stripped.startswith("data:"):
                            continue
                        payload_str = stripped[5:].strip()
                        if payload_str == "[DONE]":
                            emitted_final = True
                            yield LLMStreamChunk(
                                text="",
                                is_final=True,
                                completion_tokens=completion_tokens,
                                had_think_leak=had_leak,
                            )
                            break

                        try:
                            data = json.loads(payload_str)
                        except ValueError as exc:
                            raise ProviderUnavailableError(
                                f"{self.provider_id} returned malformed SSE payload"
                            ) from exc

                        usage = data.get("usage")
                        if isinstance(usage, dict) and usage.get("completion_tokens") is not None:
                            completion_tokens = int(usage["completion_tokens"])

                        choices = data.get("choices") or []
                        delta = choices[0].get("delta") if choices and isinstance(choices[0], dict) else None
                        if not isinstance(delta, dict):
                            continue

                        text = delta.get("content") or ""
                        reasoning = delta.get("reasoning_content") or ""
                        chunk_leak = has_think_leak(text, reasoning)
                        had_leak = had_leak or chunk_leak
                        if text or chunk_leak:
                            yield LLMStreamChunk(
                                text=text,
                                is_final=False,
                                completion_tokens=None,
                                had_think_leak=chunk_leak,
                            )
                break
        except httpx.HTTPError as exc:
            raise ProviderUnavailableError(
                f"{self.provider_id} stream failed: {_exc_detail(exc, self._api_key)}"
            ) from exc

        if not emitted_final:
            yield LLMStreamChunk(
                text="",
                is_final=True,
                completion_tokens=completion_tokens,
                had_think_leak=had_leak,
            )

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None


class LocalLlamaProvider(_BaseOpenAIChatLLM):
    def __init__(
        self,
        base_url: str,
        default_model: str = "local",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 900.0,
        default_reasoning_mode: ReasoningMode = "off",
    ) -> None:
        if not base_url.strip():
            raise ProviderUnavailableError("local_llama requires a non-empty base_url")
        super().__init__(
            base_url=base_url,
            default_model=default_model,
            client=client,
            timeout_s=timeout_s,
            default_reasoning_mode=default_reasoning_mode,
        )

    @property
    def provider_id(self) -> str:
        return "local_llama"

    def _extra_payload(self, request: LLMRequest) -> dict[str, Any]:
        # Top-level only: llama-server ignores nested extra_body.
        if request.reasoning_mode is not None:
            return reasoning_chat_template_kwargs(request.reasoning_mode)
        if request.enable_thinking:
            return {"chat_template_kwargs": {"enable_thinking": True}}
        return reasoning_chat_template_kwargs(self._default_reasoning_mode)


class OpenAICompatibleLLMProvider(_BaseOpenAIChatLLM):
    _allow_strip_chat_template_kwargs: bool = True

    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str = "",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 300.0,
        default_reasoning_mode: ReasoningMode = "default",
    ) -> None:
        if not base_url.strip() or not model.strip():
            raise ProviderUnavailableError("openai_compatible requires non-empty base_url and model")
        super().__init__(
            base_url=base_url,
            default_model=model,
            api_key=api_key,
            client=client,
            timeout_s=timeout_s,
            default_reasoning_mode=default_reasoning_mode,
        )

    @property
    def provider_id(self) -> str:
        return "openai_compatible"

    def _extra_payload(self, request: LLMRequest) -> dict[str, Any]:
        if not self._chat_template_kwargs_supported:
            return {}
        mode = request.reasoning_mode if request.reasoning_mode is not None else self._default_reasoning_mode
        return reasoning_chat_template_kwargs(mode)
