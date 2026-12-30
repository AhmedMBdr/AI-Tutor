import base64
from typing import Any

import httpx

from app.providers.base import ReasoningMode, VisionProvider, VisionRequest, VisionResponse
from app.providers.errors import VisionUnavailableError
from app.providers.llm import _chat_completions_url, _sanitize, reasoning_chat_template_kwargs


def _image_data_url(image_png: bytes) -> str:
    return f"data:image/png;base64,{base64.b64encode(image_png).decode('ascii')}"


class _OpenAIChatVisionBase(VisionProvider):
    _allow_strip_chat_template_kwargs: bool = False

    def __init__(
        self,
        base_url: str,
        default_model: str,
        api_key: str = "",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 90.0,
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

    def _extra_payload(self, request: VisionRequest) -> dict[str, Any]:
        return {}

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        model = request.model or self._default_model
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": request.prompt},
                        {"type": "image_url", "image_url": {"url": _image_data_url(request.image_png)}},
                    ],
                }
            ],
            "max_tokens": request.max_tokens,
            "temperature": request.temperature,
        }
        payload.update(self._extra_payload(request))

        url = _chat_completions_url(self._base_url)
        client = self._get_client()
        try:
            resp = await client.post(url, headers=headers, json=payload)
            if (
                resp.status_code == 400
                and self._allow_strip_chat_template_kwargs
                and "chat_template_kwargs" in payload
            ):
                retry_payload = {k: v for k, v in payload.items() if k != "chat_template_kwargs"}
                resp = await client.post(url, headers=headers, json=retry_payload)
                if resp.status_code < 400:
                    self._chat_template_kwargs_supported = False
        except httpx.HTTPError as exc:
            raise VisionUnavailableError(
                f"{self.provider_id} request failed: {_sanitize(str(exc), self._api_key)}"
            ) from exc

        if resp.status_code >= 400:
            raise VisionUnavailableError(f"{self.provider_id} returned HTTP {resp.status_code}")

        try:
            data = resp.json()
            text = data["choices"][0]["message"].get("content")
            if text is None:
                text = ""
            if not isinstance(text, str):
                raise TypeError("content is not a string")
            resp_model = str(data.get("model") or model)
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            raise VisionUnavailableError(f"{self.provider_id} returned malformed response") from exc

        return VisionResponse(text=text, model=resp_model)

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None


class LocalLlamaVisionProvider(_OpenAIChatVisionBase):
    def __init__(
        self,
        base_url: str,
        default_model: str = "local",
        mmproj_enabled: bool = True,
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 90.0,
        default_reasoning_mode: ReasoningMode = "off",
    ) -> None:
        super().__init__(
            base_url=base_url,
            default_model=default_model,
            client=client,
            timeout_s=timeout_s,
            default_reasoning_mode=default_reasoning_mode,
        )
        self._mmproj_enabled = mmproj_enabled

    @property
    def provider_id(self) -> str:
        return "local_llama_vision"

    def _extra_payload(self, request: VisionRequest) -> dict[str, Any]:
        mode = request.reasoning_mode if request.reasoning_mode is not None else self._default_reasoning_mode
        return reasoning_chat_template_kwargs(mode)

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        if not self._mmproj_enabled:
            raise VisionUnavailableError("local_llama_vision is disabled because mmproj is not enabled")
        if not self._base_url:
            raise VisionUnavailableError("local_llama_vision requires a non-empty base_url")
        return await super().describe_image(request)


class OpenAICompatibleVisionProvider(_OpenAIChatVisionBase):
    _allow_strip_chat_template_kwargs: bool = True

    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str = "",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 90.0,
        default_reasoning_mode: ReasoningMode = "default",
    ) -> None:
        if not base_url.strip() or not model.strip():
            raise VisionUnavailableError("openai_compatible_vision requires non-empty base_url and model")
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
        return "openai_compatible_vision"

    def _extra_payload(self, request: VisionRequest) -> dict[str, Any]:
        if not self._chat_template_kwargs_supported:
            return {}
        mode = request.reasoning_mode if request.reasoning_mode is not None else self._default_reasoning_mode
        return reasoning_chat_template_kwargs(mode)


class GeminiFreeVisionProvider(VisionProvider):
    def __init__(
        self,
        api_key: str,
        model: str = "gemini-2.5-flash",
        base_url: str = "https://generativelanguage.googleapis.com/v1beta",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 90.0,
    ) -> None:
        self._api_key = api_key
        self._model = model.strip()
        self._base_url = base_url.strip().rstrip("/")
        self._client = client
        self._owns_client = client is None
        self._timeout_s = timeout_s

    @property
    def provider_id(self) -> str:
        return "gemini_free_vision"

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout_s)
        return self._client

    async def describe_image(self, request: VisionRequest) -> VisionResponse:
        if not self._api_key.strip():
            raise VisionUnavailableError("gemini_free_vision requires a configured api_key")
        model = request.model or self._model
        url = f"{self._base_url}/models/{model}:generateContent"
        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": request.prompt},
                        {
                            "inline_data": {
                                "mime_type": "image/png",
                                "data": base64.b64encode(request.image_png).decode("ascii"),
                            }
                        },
                    ]
                }
            ],
            "generationConfig": {
                "maxOutputTokens": request.max_tokens,
                "temperature": request.temperature,
            },
        }
        headers = {"Content-Type": "application/json", "x-goog-api-key": self._api_key}

        try:
            resp = await self._get_client().post(url, headers=headers, json=payload)
        except httpx.HTTPError as exc:
            raise VisionUnavailableError(
                f"{self.provider_id} request failed: {_sanitize(str(exc), self._api_key)}"
            ) from exc

        if resp.status_code >= 400:
            raise VisionUnavailableError(f"{self.provider_id} returned HTTP {resp.status_code}")

        try:
            data = resp.json()
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            raise VisionUnavailableError(f"{self.provider_id} returned malformed response") from exc

        return VisionResponse(text=text, model=model)

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None
