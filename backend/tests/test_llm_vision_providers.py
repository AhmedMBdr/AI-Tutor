import asyncio
import base64
import json
import httpx
import pytest

from app.providers.base import ChatMessage, LLMRequest, VisionRequest
from app.providers.errors import ProviderCancelledError, ProviderUnavailableError, VisionUnavailableError
from app.providers.llm import LocalLlamaProvider, OpenAICompatibleLLMProvider, has_think_leak
from app.providers.vision import GeminiFreeVisionProvider, LocalLlamaVisionProvider, OpenAICompatibleVisionProvider


async def test_local_llama_sends_top_level_enable_thinking_false_and_streams():
    seen = {}
    sse = (
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"world."}}],"usage":{"completion_tokens":2}}\n\n'
        'data: [DONE]\n\n'
    )

    def handler(req: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, text=sse)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        chunks = [ch async for ch in prov.stream(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))]

    assert seen["body"]["chat_template_kwargs"] == {"enable_thinking": False}
    assert "extra_body" not in seen["body"]
    assert "".join(ch.text for ch in chunks) == "Hello world."
    assert chunks[-1].is_final is True
    assert chunks[-1].completion_tokens == 2
    assert all(not ch.had_think_leak for ch in chunks)


async def test_llm_stream_cancellation_and_think_leak_detection():
    # 1. Pre-set or mid-stream cancel_event must abort cleanly with ProviderCancelledError
    class SlowStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"first "}}]}\n\n'
            await asyncio.sleep(5)
            yield b'data: {"choices":[{"delta":{"content":"never"}}]}\n\n'

    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=SlowStream()))) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        cancel = asyncio.Event()
        got = []
        with pytest.raises(ProviderCancelledError):
            async for ch in prov.stream(LLMRequest(messages=[ChatMessage(role="user", content="hi")]), cancel_event=cancel):
                got.append(ch.text)
                cancel.set()
        assert got == ["first "]

    # 2. <think> tag or reasoning_content sets had_think_leak=True
    sse_leak = (
        'data: {"choices":[{"delta":{"reasoning_content":"secret"}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"<think>x</think>Ok."}}]}\n\n'
        'data: [DONE]\n\n'
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=sse_leak))) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        chunks = [ch async for ch in prov.stream(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))]
    assert any(ch.had_think_leak for ch in chunks)
    assert has_think_leak("<think>abc") is True


async def test_openai_compatible_llm_validates_config_and_sends_bearer_token():
    with pytest.raises(ProviderUnavailableError):
        OpenAICompatibleLLMProvider(base_url="", model="gpt-4o-mini")

    seen_headers = {}
    def handler(req: httpx.Request) -> httpx.Response:
        seen_headers.update(req.headers)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": {"completion_tokens": 1}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        prov = OpenAICompatibleLLMProvider("https://api.example.com/v1", model="my-model", api_key="k123", client=c)
        res = await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))
    assert res.text == "ok"
    assert seen_headers["authorization"] == "Bearer k123"


async def test_local_vision_raises_vision_unavailable_when_mmproj_missing_or_rejected():
    req = VisionRequest(image_png=b"\x89PNG\r\n\x1a\nfake", prompt="Describe diagram")

    # Disabled in settings
    prov_off = LocalLlamaVisionProvider("http://127.0.0.1:8081", mmproj_enabled=False)
    with pytest.raises(VisionUnavailableError):
        await prov_off.describe_image(req)

    # Server rejects multimodal because mmproj not loaded
    def reject(r: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"message": "image input is not supported; load mmproj"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(reject)) as c:
        prov = LocalLlamaVisionProvider("http://127.0.0.1:8081", mmproj_enabled=True, client=c)
        with pytest.raises(VisionUnavailableError):
            await prov.describe_image(req)

    # Valid local vision payload sends base64 data URL & top-level enable_thinking=False
    captured = {}
    def accept(r: httpx.Request) -> httpx.Response:
        captured["body"] = json.loads(r.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "Box A -> Box B"}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(accept)) as c:
        prov = LocalLlamaVisionProvider("http://127.0.0.1:8081", mmproj_enabled=True, client=c)
        res = await prov.describe_image(req)
    assert res.text == "Box A -> Box B"
    assert captured["body"]["chat_template_kwargs"] == {"enable_thinking": False}
    img_url = captured["body"]["messages"][0]["content"][1]["image_url"]["url"]
    assert img_url == f"data:image/png;base64,{base64.b64encode(req.image_png).decode('ascii')}"


async def test_gemini_and_openai_vision_providers():
    req = VisionRequest(image_png=b"pngbytes", prompt="Grade sketch")

    with pytest.raises(VisionUnavailableError):
        await GeminiFreeVisionProvider(api_key="").describe_image(req)

    seen_gemini = {}
    def gem_handler(r: httpx.Request) -> httpx.Response:
        seen_gemini["url"] = str(r.url)
        seen_gemini["key"] = r.headers.get("x-goog-api-key")
        seen_gemini["body"] = json.loads(r.content)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Correct AVL rotation"}]}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(gem_handler)) as c:
        g = GeminiFreeVisionProvider(api_key="gem-key", model="gemini-2.5-flash", client=c)
        res = await g.describe_image(req)
    assert res.text == "Correct AVL rotation"
    assert seen_gemini["key"] == "gem-key"
    assert seen_gemini["body"]["contents"][0]["parts"][1]["inline_data"]["mime_type"] == "image/png"

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"choices": [{"message": {"content": "OpenAI vision ok"}}]}))
    ) as c:
        ov = OpenAICompatibleVisionProvider("https://api.example.com/v1", model="vision-1", api_key="k", client=c)
        res2 = await ov.describe_image(req)
    assert res2.text == "OpenAI vision ok"


async def test_complete_cancellation_and_provider_edge_cases():
    cancel = asyncio.Event()
    cancel.set()
    prov = LocalLlamaProvider("http://127.0.0.1:8081")
    with pytest.raises(ProviderCancelledError):
        await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="hi")]), cancel_event=cancel)
    await prov.aclose()

    # OpenAI-compatible LLM omits chat_template_kwargs
    seen = {}
    def handler(req: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok", "reasoning_content": "r"}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        oc = OpenAICompatibleLLMProvider("https://api.example.com/v1", model="m", api_key="secret-xyz", client=c)
        res = await oc.complete(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))
    assert "chat_template_kwargs" not in seen["body"]
    assert res.had_think_leak is True

    # OpenAI-compatible vision validates config and never leaks API key on error
    with pytest.raises(VisionUnavailableError):
        OpenAICompatibleVisionProvider(base_url="", model="vision-1")

    def boom(req: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": {"message": "bad key secret-xyz"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(boom)) as c:
        ov = OpenAICompatibleVisionProvider("https://api.example.com/v1", model="v1", api_key="secret-xyz", client=c)
        with pytest.raises(VisionUnavailableError) as exc_info:
            await ov.describe_image(VisionRequest(image_png=b"png", prompt="desc"))
    assert "secret-xyz" not in str(exc_info.value)

    async with httpx.AsyncClient(transport=httpx.MockTransport(boom)) as c:
        gv = GeminiFreeVisionProvider(api_key="gem-secret-999", client=c)
        with pytest.raises(VisionUnavailableError) as exc_info2:
            await gv.describe_image(VisionRequest(image_png=b"png", prompt="desc"))
    assert "gem-secret-999" not in str(exc_info2.value)


async def test_mid_flight_cancellation_races_and_closes_stream():
    # 1. stream(): cancel from another task while anext(line_iter) is blocked
    stream_entered = asyncio.Event()
    stream_closed = False

    class MidFlightSlowStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"first "}}]}\n\n'
            stream_entered.set()
            await asyncio.sleep(5)
            yield b'data: {"choices":[{"delta":{"content":"never"}}]}\n\n'

        async def aclose(self):
            nonlocal stream_closed
            stream_closed = True

    cancel_stream = asyncio.Event()

    async def cancel_after_stream_blocks():
        await stream_entered.wait()
        await asyncio.sleep(0)
        cancel_stream.set()

    got = []
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=MidFlightSlowStream()))
    ) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        canceller = asyncio.create_task(cancel_after_stream_blocks())
        try:
            with pytest.raises(ProviderCancelledError):
                async def consume():
                    async for ch in prov.stream(
                        LLMRequest(messages=[ChatMessage(role="user", content="hi")]),
                        cancel_event=cancel_stream,
                    ):
                        got.append(ch.text)
                await asyncio.wait_for(consume(), timeout=1.0)
        finally:
            await canceller

    assert got == ["first "]
    assert stream_closed is True

    # 2. complete(): cancel from another task while POST is blocked
    post_entered = asyncio.Event()
    cancel_post = asyncio.Event()

    async def slow_handler(req: httpx.Request) -> httpx.Response:
        post_entered.set()
        await asyncio.sleep(5)
        return httpx.Response(200, json={"choices": [{"message": {"content": "late"}}]})

    async def cancel_after_post_blocks():
        await post_entered.wait()
        await asyncio.sleep(0)
        cancel_post.set()

    async with httpx.AsyncClient(transport=httpx.MockTransport(slow_handler)) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        canceller = asyncio.create_task(cancel_after_post_blocks())
        try:
            with pytest.raises(ProviderCancelledError):
                await asyncio.wait_for(
                    prov.complete(
                        LLMRequest(messages=[ChatMessage(role="user", content="hi")]),
                        cancel_event=cancel_post,
                    ),
                    timeout=1.0,
                )
        finally:
            await canceller


async def test_local_llama_timeout_default_and_empty_http_error_detail():
    assert LocalLlamaProvider("http://127.0.0.1:8081")._timeout_s == 900.0

    def timeout_handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("")

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout_handler)) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        with pytest.raises(ProviderUnavailableError, match="local_llama request failed: ReadTimeout"):
            await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))


def test_reasoning_kwargs_never_mix_enable_thinking_and_reasoning_effort():
    from app.providers.llm import reasoning_chat_template_kwargs

    low = reasoning_chat_template_kwargs("low")
    assert low == {"chat_template_kwargs": {"reasoning_effort": "low"}}
    assert "enable_thinking" not in low["chat_template_kwargs"]

    off = reasoning_chat_template_kwargs("off")
    assert off == {"chat_template_kwargs": {"enable_thinking": False}}
    assert "reasoning_effort" not in off["chat_template_kwargs"]

    assert reasoning_chat_template_kwargs("default") == {}


async def test_openai_compatible_llm_and_vision_strip_chat_template_kwargs_on_400():
    # 1. LLM complete(): first call sends chat_template_kwargs -> 400 -> retries without -> latches off
    llm_bodies: list[dict] = []

    def llm_handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        llm_bodies.append(body)
        if "chat_template_kwargs" in body:
            return httpx.Response(400, json={"error": {"message": "unknown field chat_template_kwargs"}})
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": {"completion_tokens": 1}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(llm_handler)) as c:
        prov = OpenAICompatibleLLMProvider(
            "https://api.example.com/v1",
            model="qwen4",
            api_key="k",
            default_reasoning_mode="low",
            client=c,
        )
        r1 = await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="hi")]))
        r2 = await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="again")]))

    assert r1.text == "ok" and r2.text == "ok"
    assert len(llm_bodies) == 3
    assert llm_bodies[0]["chat_template_kwargs"] == {"reasoning_effort": "low"}
    assert "chat_template_kwargs" not in llm_bodies[1]
    assert "chat_template_kwargs" not in llm_bodies[2]

    # 2. LLM stream(): same 400 strip-and-latch behavior
    stream_bodies: list[dict] = []
    sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'

    def stream_handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        stream_bodies.append(body)
        if "chat_template_kwargs" in body:
            return httpx.Response(400, json={"error": {"message": "unsupported chat_template_kwargs"}})
        return httpx.Response(200, text=sse)

    async with httpx.AsyncClient(transport=httpx.MockTransport(stream_handler)) as c:
        prov_s = OpenAICompatibleLLMProvider(
            "https://api.example.com/v1",
            model="qwen4",
            default_reasoning_mode="low",
            client=c,
        )
        c1 = [ch async for ch in prov_s.stream(LLMRequest(messages=[ChatMessage(role="user", content="1")]))]
        c2 = [ch async for ch in prov_s.stream(LLMRequest(messages=[ChatMessage(role="user", content="2")]))]

    assert "".join(ch.text for ch in c1) == "hi"
    assert "".join(ch.text for ch in c2) == "hi"
    assert len(stream_bodies) == 3
    assert stream_bodies[0]["chat_template_kwargs"] == {"reasoning_effort": "low"}
    assert "chat_template_kwargs" not in stream_bodies[1]
    assert "chat_template_kwargs" not in stream_bodies[2]

    # 3. Vision describe_image(): same 400 strip-and-latch behavior
    vision_bodies: list[dict] = []

    def vision_handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        vision_bodies.append(body)
        if "chat_template_kwargs" in body:
            return httpx.Response(400, json={"error": {"message": "unsupported chat_template_kwargs"}})
        return httpx.Response(200, json={"choices": [{"message": {"content": "diagram ok"}}]})

    vreq = VisionRequest(image_png=b"\x89PNG\r\n\x1a\nfake", prompt="describe")
    async with httpx.AsyncClient(transport=httpx.MockTransport(vision_handler)) as c:
        vprov = OpenAICompatibleVisionProvider(
            "https://api.example.com/v1",
            model="qwen4-vl",
            default_reasoning_mode="off",
            client=c,
        )
        vr1 = await vprov.describe_image(vreq)
        vr2 = await vprov.describe_image(vreq)

    assert vr1.text == "diagram ok" and vr2.text == "diagram ok"
    assert len(vision_bodies) == 3
    assert vision_bodies[0]["chat_template_kwargs"] == {"enable_thinking": False}
    assert "chat_template_kwargs" not in vision_bodies[1]
    assert "chat_template_kwargs" not in vision_bodies[2]


async def test_local_llama_defaults_to_enable_thinking_false_unless_explicitly_low():
    bodies: list[dict] = []

    def handler(req: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(req.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": {"completion_tokens": 1}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        prov = LocalLlamaProvider("http://127.0.0.1:8081", client=c)
        await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="default")]))
        await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="low")], reasoning_mode="low"))
        await prov.complete(LLMRequest(messages=[ChatMessage(role="user", content="none")], reasoning_mode="default"))

    assert bodies[0]["chat_template_kwargs"] == {"enable_thinking": False}
    assert bodies[1]["chat_template_kwargs"] == {"reasoning_effort": "low"}
    assert "enable_thinking" not in bodies[1]["chat_template_kwargs"]
    assert "chat_template_kwargs" not in bodies[2]

    # Local vision also defaults to enable_thinking=False and accepts explicit reasoning_mode="low"
    vbodies: list[dict] = []

    def vhandler(req: httpx.Request) -> httpx.Response:
        vbodies.append(json.loads(req.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(vhandler)) as c:
        vprov = LocalLlamaVisionProvider("http://127.0.0.1:8081", client=c)
        await vprov.describe_image(VisionRequest(image_png=b"png", prompt="a"))
        await vprov.describe_image(VisionRequest(image_png=b"png", prompt="b", reasoning_mode="low"))

    assert vbodies[0]["chat_template_kwargs"] == {"enable_thinking": False}
    assert vbodies[1]["chat_template_kwargs"] == {"reasoning_effort": "low"}


async def test_settings_registry_and_turn_runner_reasoning_profiles():
    from app.models.settings import AppSettings, ProviderSettings
    from app.providers.registry import ProviderRegistry
    from app.session.turn_runner import LIVE_TURN_MAX_TOKENS, REMOTE_LOW_THINK_LIVE_MAX_TOKENS, TurnRunner

    assert LIVE_TURN_MAX_TOKENS == 1200
    assert REMOTE_LOW_THINK_LIVE_MAX_TOKENS == 2000

    ps = ProviderSettings()
    assert ps.prep_reasoning_mode == "low"
    assert ps.live_reasoning_mode == "low"
    assert ps.llm_ctx_size == 16384

    settings = AppSettings(
        providers=ProviderSettings(
            llm_provider="openai_compatible",
            llm_base_url="https://api.example.com/v1",
            llm_model="qwen4",
            vision_provider="openai_compatible_vision",
            vision_base_url="https://api.example.com/v1",
            vision_model="qwen4-vl",
            prep_reasoning_mode="low",
            live_reasoning_mode="low",
            llm_ctx_size=8192,
        )
    )
    reg = ProviderRegistry(settings)
    try:
        assert reg.prep_reasoning_mode == "low"
        assert reg.live_reasoning_mode == "low"
        assert reg.llm_ctx_size == 8192
        assert reg.get_llm()._default_reasoning_mode == "low"
        assert reg.get_vision()._default_reasoning_mode == "off"
    finally:
        await reg.aclose()

    # Verify TurnRunner uses 2000 for remote "low", 1200 for remote "off", and 1200 + "off" for local_llama
    class _SpyLLM:
        def __init__(self, pid: str) -> None:
            self.provider_id = pid
            self.requests: list[LLMRequest] = []

        async def stream(self, req: LLMRequest, cancel_event=None):
            self.requests.append(req)
            if False:
                yield

    class _Reg:
        def __init__(self, llm, live_mode: str) -> None:
            self._llm = llm
            self.live_reasoning_mode = live_mode

        def get_llm(self):
            return self._llm

    class _FakePrepared:
        class budget_report:
            messages = [ChatMessage(role="user", content="teach")]

    async def _noop_emit(_payload: dict) -> None:
        return None

    for pid, mode, exp_mode, exp_tokens in (
        ("local_llama", "low", "off", 1200),
        ("openai_compatible", "low", "low", 2000),
        ("openai_compatible", "off", "off", 1200),
        ("openai_compatible", "default", "default", 1200),
    ):
        spy = _SpyLLM(pid)
        runner = TurnRunner(orchestrator=None, provider_registry=_Reg(spy, mode), emit=_noop_emit)  # type: ignore[arg-type]
        _ = [ch async for ch in runner._stream_llm(spy, _FakePrepared(), asyncio.Event())]  # type: ignore[arg-type]
        assert len(spy.requests) == 1
        assert spy.requests[0].reasoning_mode == exp_mode
        assert spy.requests[0].max_tokens == exp_tokens
        assert spy.requests[0].enable_thinking is False
