import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import httpx

from spikes.llama_client import (
    DEFAULT_LLAMA_URL,
    LlamaServerUnavailableError,
    ModelNotInstalledError,
    build_non_thinking_payload,
    check_llama_server,
    has_think_leak,
    query_vram_mib,
    resolve_llama_url,
    resolve_stt_model_dir,
    stream_chat_completion,
)
from spikes.bench_pipeline import (
    build_mock_paging_prompt,
    evaluate_benchmark,
    extract_first_sentence,
    load_wav_as_16k_float32,
    main as bench_main,
)


class TestLlamaClientAndBenchmark(unittest.TestCase):
    def test_resolve_llama_url_precedence(self):
        with patch.dict(os.environ, {"LLAMA_SERVER_URL": "http://127.0.0.1:9000/"}, clear=False):
            self.assertEqual(resolve_llama_url("http://127.0.0.1:8082/"), "http://127.0.0.1:8082")
            self.assertEqual(resolve_llama_url(None), "http://127.0.0.1:9000")
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(resolve_llama_url(None), DEFAULT_LLAMA_URL)

    def test_preflight_fails_fast_on_404_and_connection_error(self):
        transport_404 = httpx.MockTransport(lambda req: httpx.Response(404, text="<html>Apache 404</html>"))
        with httpx.Client(transport=transport_404) as c:
            with self.assertRaises(LlamaServerUnavailableError) as ctx:
                check_llama_server("http://127.0.0.1:8080", client=c)
        self.assertIn("8081", str(ctx.exception))
        self.assertIn("-ngl 99 -c 6144", str(ctx.exception))

        def raise_conn(req):
            raise httpx.ConnectError("refused", request=req)

        with httpx.Client(transport=httpx.MockTransport(raise_conn)) as c:
            with self.assertRaises(LlamaServerUnavailableError):
                check_llama_server("http://127.0.0.1:8081", client=c)

    def test_preflight_succeeds_and_returns_model_ids(self):
        transport = httpx.MockTransport(lambda req: httpx.Response(200, json={"data": [{"id": "qwen3.5-4b"}]}))
        with httpx.Client(transport=transport) as c:
            self.assertEqual(check_llama_server("http://127.0.0.1:8081", client=c), ["qwen3.5-4b"])

    def test_stt_registry_raises_model_not_installed_for_missing_ar_eg(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "small.en").mkdir()
            (root / "small.en" / "model.bin").write_bytes(b"fake")
            self.assertEqual(resolve_stt_model_dir("en", cache_root=root), root / "small.en")
            with self.assertRaises(ModelNotInstalledError) as ctx:
                resolve_stt_model_dir("ar-EG", cache_root=root)
            self.assertIn("moeshawky/faster-whisper-small-egyptian-arabic", str(ctx.exception))
            self.assertIn("ar-eg", str(ctx.exception))

    def test_build_non_thinking_payload_places_chat_template_kwargs_at_top_level(self):
        payload = build_non_thinking_payload([{"role": "user", "content": "hi"}], stream=True)
        self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": False})
        self.assertNotIn("extra_body", payload)
        self.assertTrue(payload["stream"])

    def test_stream_chat_detects_think_leak_and_reasoning_content(self):
        sse_ok = (
            'data: {"choices":[{"delta":{"content":"Paging splits "}}]}\n\n'
            'data: {"choices":[{"delta":{"content":"memory into frames. Next step."}}],"usage":{"completion_tokens":8}}\n\n'
            'data: [DONE]\n\n'
        )
        with httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=sse_ok))) as c:
            res = stream_chat_completion("http://127.0.0.1:8081", {"stream": True}, client=c)
        self.assertFalse(res.had_think_leak)
        self.assertEqual(res.completion_tokens, 8)
        self.assertIsNotNone(res.first_sentence_s)

        sse_leak = (
            'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\n'
            'data: {"choices":[{"delta":{"content":"<think>x</think>Answer."}}]}\n\n'
            'data: [DONE]\n\n'
        )
        with httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=sse_leak))) as c:
            res_leak = stream_chat_completion("http://127.0.0.1:8081", {"stream": True}, client=c)
        self.assertTrue(res_leak.had_think_leak)
        self.assertTrue(has_think_leak("<think>abc"))

    def test_query_vram_mib_parses_nvidia_smi_csv(self):
        fake = subprocess.CompletedProcess(["nvidia-smi"], 0, stdout="3120, 4096\n", stderr="")
        sample = query_vram_mib(runner=lambda *a, **kw: fake)
        self.assertEqual((sample.used_mib, sample.total_mib), (3120, 4096))

    def test_mock_paging_prompt_size_and_first_sentence_and_verdict(self):
        msgs = build_mock_paging_prompt()
        total_words = sum(len(m["content"].split()) for m in msgs)
        self.assertGreaterEqual(total_words, 1350)  # ~1,800-2,200 tokens
        self.assertLessEqual(total_words, 1850)
        self.assertEqual(extract_first_sentence("Version 2.0 splits memory. Second sentence!"), "Version 2.0 splits memory.")
        self.assertEqual(evaluate_benchmark(1.5, 0.8, 0.6, 3200, False).status, "PASS")
        self.assertEqual(evaluate_benchmark(3.2, 1.5, 0.9, 3200, False).status, "WARN")
        self.assertEqual(evaluate_benchmark(4.5, 2.0, 0.8, 3200, False).status, "FAIL")
        self.assertEqual(evaluate_benchmark(1.0, 0.5, 0.5, 3850, False).status, "FAIL")
        self.assertEqual(evaluate_benchmark(1.0, 0.5, 0.5, 3000, True).status, "FAIL")

    def test_load_wav_as_16k_float32_resamples_and_normalizes(self):
        import wave
        import numpy as np

        with tempfile.TemporaryDirectory() as tmp:
            wav_path = Path(tmp) / "tone.wav"
            sr = 22050
            samples = (np.sin(np.linspace(0, 2 * np.pi * 440, sr)) * 16000).astype(np.int16)
            with wave.open(str(wav_path), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(samples.tobytes())

            audio = load_wav_as_16k_float32(wav_path)
            self.assertEqual(audio.dtype, np.float32)
            self.assertEqual(audio.ndim, 1)
            self.assertEqual(len(audio), 16000)
            self.assertLessEqual(float(np.max(np.abs(audio))), 1.0)

    def test_main_fails_fast_when_explicit_wav_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "small.en").mkdir()
            (root / "small.en" / "model.bin").write_bytes(b"fake")
            fake_voice = root / "voice.onnx"
            fake_voice.write_bytes(b"fake")
            missing_wav = root / "does_not_exist" / "input.wav"

            with patch("spikes.bench_pipeline.check_llama_server", return_value=["qwen3.5-4b"]):
                rc = bench_main([
                    "--llama-url", "http://127.0.0.1:8081",
                    "--stt-cache-root", str(root),
                    "--piper-voice", str(fake_voice),
                    "--wav", str(missing_wav),
                ])
            self.assertEqual(rc, 2)
            self.assertFalse(missing_wav.exists())


