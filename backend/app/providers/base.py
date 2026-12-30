from abc import ABC, abstractmethod
import asyncio
from collections.abc import AsyncIterator
from typing import Any, Literal

from pydantic import BaseModel

from app.models.settings import ReasoningMode


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str


class LLMRequest(BaseModel):
    messages: list[ChatMessage]
    max_tokens: int = 512
    temperature: float = 0.2
    enable_thinking: bool = False
    reasoning_mode: ReasoningMode | None = None
    response_format: dict[str, Any] | None = None
    model: str | None = None


def json_schema_format(name: str, schema: dict[str, Any]) -> dict[str, Any]:
    """Build an OpenAI-compatible strict json_schema response_format payload."""
    return {
        "type": "json_schema",
        "json_schema": {
            "name": name,
            "strict": True,
            "schema": schema,
        },
    }


class LLMStreamChunk(BaseModel):
    text: str
    is_final: bool = False
    completion_tokens: int | None = None
    had_think_leak: bool = False


class LLMResponse(BaseModel):
    text: str
    completion_tokens: int
    had_think_leak: bool = False
    model: str = ""


class VisionRequest(BaseModel):
    image_png: bytes
    prompt: str
    max_tokens: int = 512
    temperature: float = 0.1
    reasoning_mode: ReasoningMode | None = None
    model: str | None = None


class VisionResponse(BaseModel):
    text: str
    model: str = ""


class STTResult(BaseModel):
    text: str
    language: str
    duration_s: float | None = None


class TTSResult(BaseModel):
    audio_bytes: bytes
    media_type: Literal["audio/wav", "audio/mpeg"]
    voice: str


class LLMProvider(ABC):
    @property
    @abstractmethod
    def provider_id(self) -> str: ...

    @abstractmethod
    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse: ...

    @abstractmethod
    def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]: ...

    async def aclose(self) -> None:
        return None


class VisionProvider(ABC):
    @property
    @abstractmethod
    def provider_id(self) -> str: ...

    @abstractmethod
    async def describe_image(self, request: VisionRequest) -> VisionResponse: ...

    async def aclose(self) -> None:
        return None


class STTProvider(ABC):
    @property
    @abstractmethod
    def provider_id(self) -> str: ...

    @abstractmethod
    async def transcribe(
        self, audio_bytes: bytes, language: str = "en", filename: str = "audio.wav"
    ) -> STTResult: ...

    async def aclose(self) -> None:
        return None


class TTSProvider(ABC):
    @property
    @abstractmethod
    def provider_id(self) -> str: ...

    @abstractmethod
    async def synthesize(
        self,
        text: str,
        language: str = "en",
        voice: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> TTSResult: ...

    async def aclose(self) -> None:
        return None
