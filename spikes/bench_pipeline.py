from __future__ import annotations

import argparse
import io
import re
import sys
import tempfile
import time
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from spikes.llama_client import (
    LlamaServerUnavailableError,
    ModelNotInstalledError,
    build_non_thinking_payload,
    check_llama_server,
    query_vram_mib,
    resolve_llama_url,
    resolve_stt_model_dir,
    stream_chat_completion,
)

_FIRST_SENTENCE_SPLIT_RE = re.compile(r"(?<!\d)[.!?](?:\s+|$)")

DEFAULT_SAMPLE_TEXT = (
    "Wait, I don't understand how the page table translates virtual addresses into physical frames."
)


@dataclass(frozen=True)
class BenchmarkVerdict:
    status: str
    turnaround_s: float
    peak_vram_mib: int
    had_think_leak: bool
    reasons: list[str]


_PAGING_LECTURE_SECTIONS: list[str] = [
    (
        "Section 1: Virtual Memory Motivation and Address Spaces. "
        "Modern operating systems present each running process with a private, contiguous virtual address space "
        "starting at address zero, even when physical DRAM is fragmented across dozens of concurrent programs. "
        "Without virtual memory, every executable would have to be linked for fixed physical addresses, programs "
        "could corrupt each other's heap or stack frames, and workloads larger than installed RAM could never run. "
        "Paging solves all three problems by dividing the virtual address space into fixed-size blocks called pages "
        "and dividing physical RAM into identically sized slots called frames. On a classic 32-bit x86 or MIPS-like "
        "system with 4 KiB pages, each page contains 4,096 bytes, which equals two to the twelfth power. Consequently, "
        "every 32-bit virtual address is split into two bitfields: the upper 20 bits form the virtual page number "
        "(VPN), indexing up to 1,048,576 possible pages per process, while the lower 12 bits form the page offset, "
        "identifying the exact byte inside that 4 KiB page. Crucially, the Memory Management Unit (MMU) translates "
        "only the VPN into a physical frame number (PFN) and copies the 12-bit offset unchanged into the final "
        "physical address. Because pages and frames share the exact same size, external fragmentation disappears "
        "completely; the only wasted space is internal fragmentation in the last partially filled page of a segment."
    ),
    (
        "Section 2: Page Table Entries and Protection Metadata. "
        "For every process, the operating system maintains a per-process page table stored in main memory, and the "
        "CPU holds the physical base address of the active process's page table inside a privileged control register "
        "such as CR3 on x86 or SATP on RISC-V. Each Page Table Entry (PTE) stores far more than a physical frame "
        "number. A typical 32-bit or 64-bit PTE includes a valid (present) bit indicating whether the page currently "
        "resides in physical RAM or is unmapped/swapped out to disk; read, write, and execute permission bits (R/W/X) "
        "enforcing memory protection so code pages remain read-only and stack pages remain non-executable; a user/"
        "supervisor bit preventing user-mode instructions from reading kernel structures; a referenced (accessed) bit "
        "set by hardware whenever the page is read or written; and a dirty (modified) bit set by hardware whenever a "
        "store modifies any byte in the frame. When a program attempts to write to a read-only copy-on-write page or "
        "dereferences an address whose valid bit is zero, the MMU aborts the instruction and raises a synchronous page "
        "fault exception into the kernel trap handler. The kernel inspects the faulting virtual address, checks the "
        "process's virtual memory area descriptors, and either allocates a zero-filled frame, duplicates a copy-on-write "
        "frame, schedules a disk read from swap space, or terminates the process with a segmentation fault."
    ),
    (
        "Section 3: Multi-Level Page Tables and Space Efficiency. "
        "A flat single-level linear page table for a 32-bit address space with 4 KiB pages and 4-byte PTEs requires "
        "four megabytes of contiguous physical memory per process, even if a small utility only uses three pages for "
        "code, heap, and stack. On a 64-bit architecture with 48-bit virtual addresses, a flat page table would be "
        "astronomically large and completely infeasible. Operating systems solve this with hierarchical multi-level "
        "page tables—a tree of fixed-size page-table pages. In a two-level 32-bit design, the 20-bit VPN is split "
        "into a 10-bit outer page directory index and a 10-bit inner page table index. The outer page directory always "
        "occupies exactly one 4 KiB frame (1,024 four-byte entries), and each valid directory entry points to an inner "
        "page table frame only for regions of the virtual address space that are actually allocated. Unmapped gaps "
        "between the heap and stack leave their page directory entries marked invalid, requiring zero inner tables. "
        "On x86-64 with four-level paging (PML4, PDPT, PD, PT), each level consumes 9 bits of the 36-bit VPN plus "
        "the 12-bit offset. The trade-off is translation latency: on a cache miss, the hardware page table walker must "
        "issue up to four sequential physical memory reads before it can even fetch the requested data byte."
    ),
    (
        "Section 4: Translation Lookaside Buffer (TLB) and Effective Access Time. "
        "Because paying multiple DRAM reads on every instruction fetch and load/store would slow the CPU by a factor "
        "of four to five, the MMU includes a small, fast, associative hardware cache called the Translation Lookaside "
        "Buffer (TLB). Each TLB entry caches a recent VPN-to-PFN mapping along with its permission bits and an Address "
        "Space Identifier (ASID) or Process Context Identifier (PCID). On every memory reference, the MMU searches "
        "the TLB in parallel in roughly one clock cycle. On a TLB hit, the physical address is formed immediately "
        "without touching main memory for the page table. On a TLB miss, the hardware walker traverses the multi-level "
        "page table in memory, inserts the resulting PTE into the TLB (evicting an older entry if full), and retries "
        "the memory access. Effective Access Time (EAT) quantifies this impact: if a TLB hit takes 1 nanosecond, "
        "main memory takes 100 nanoseconds, and a two-level page walk requires two extra memory reads, then at a 99% "
        "TLB hit rate EAT = 0.99 * (1 + 100) + 0.01 * (1 + 300) = 102.99 nanoseconds—nearly indistinguishable from "
        "untranslated physical RAM. Context switches traditionally flushed the entire TLB to prevent one process from "
        "using another's mappings, causing cold-start misses; tagging TLB entries with ASIDs allows entries from "
        "multiple processes to coexist safely across context switches."
    ),
    (
        "Section 5: Demand Paging, Page Faults, and Replacement Policies. "
        "Demand paging defers loading pages from disk until the process actually references them. When the valid bit "
        "is zero for a backed page, the hardware triggers a page fault, traps into the OS, finds a free physical frame, "
        "reads the 4 KiB page from storage via DMA while blocking the faulting thread and scheduling another ready "
        "thread, updates the PTE with the PFN and valid=1, and restarts the faulting instruction. Because disk or SSD "
        "I/O takes tens of microseconds to milliseconds, even a 0.1% page fault rate can dominate runtime—a condition "
        "known as thrashing when the working set of active processes exceeds available physical frames. When no free "
        "frame exists, the kernel runs a page replacement policy to pick a victim frame. If the victim's dirty bit is "
        "set, the OS must write its modified contents back to swap before reusing the frame; clean frames can be "
        "discarded immediately. Belady's optimal algorithm (MIN) evicts the page used farthest in the future and "
        "serves as a theoretical lower bound. FIFO is simple but suffers from Belady's anomaly where adding frames "
        "can increase faults. Exact Least Recently Used (LRU) tracks recency well but is too expensive to update on "
        "every memory instruction. Real kernels approximate LRU using the Clock (Second-Chance) algorithm: frames sit "
        "in a circular list with a clock hand that inspects each frame's hardware referenced bit, clearing 1 to 0 for "
        "a second chance and evicting the first frame encountered with referenced=0 (often preferring clean frames "
        "over dirty frames to avoid extra disk writes)."
    ),
    (
        "Section 6: Worked Numerical Example of Address Translation. "
        "Consider a simplified 16-bit virtual address system with 256-byte pages and 4 KiB of physical memory "
        "(16 physical frames). Because 256 equals two to the eighth power, the lower 8 bits are the page offset and "
        "the upper 8 bits are the VPN. Suppose the process executes a load from virtual address 0x032A. Splitting the "
        "hexadecimal address yields VPN = 0x03 (page 3) and offset = 0x2A (byte 42). The MMU checks the TLB for VPN "
        "0x03; suppose it misses. The MMU indexes the page table at entry 3, reads PTE[3] = {valid: 1, R: 1, W: 0, "
        "PFN: 0x0B}, verifies the operation is a read (allowed since R=1), caches (0x03 -> 0x0B, R) in the TLB, and "
        "concatenates PFN 0x0B with the unchanged offset 0x2A to produce physical address 0x0B2A. If the next "
        "instruction writes to 0x032B, the TLB hits on VPN 0x03, immediately sees W=0, and raises a protection fault "
        "without ever touching DRAM. Meanwhile, if the process accesses 0x0410 where PTE[4] has valid=0, the MMU "
        "raises a page-not-present fault so the OS can bring page 4 from disk into a free frame such as 0x07, set "
        "PTE[4].valid=1 and PTE[4].PFN=0x07, and restart the instruction so the CPU translates 0x0410 to 0x0710."
    ),
]


def build_mock_paging_prompt(student_question: str | None = None) -> list[dict[str, str]]:
    system_prompt = (
        "You are a concise Computer Science tutor speaking aloud at a whiteboard. "
        "Respond in plain spoken English (no markdown, no bullet lists, no code fences, no <think> tags). "
        "Keep your answer focused, accurate, and around 100 to 120 tokens in 3 to 5 clear sentences."
    )
    context_block = "\n\n".join(_PAGING_LECTURE_SECTIONS)
    question = student_question or DEFAULT_SAMPLE_TEXT
    user_prompt = (
        "### Active Objective Ground Truth (OS Virtual Memory & Paging)\n"
        f"{context_block}\n\n"
        "### Current Whiteboard State\n"
        "- Node `va`: Virtual Address split into VPN (upper bits) and Offset (lower bits)\n"
        "- Table `pt`: Page Table mapping VPN -> PFN + valid/dirty/R-W-X bits\n"
        "- Node `tlb`: TLB cache sitting beside the MMU\n"
        "- Student cursor is pointing at: Page Table (`pt`)\n\n"
        f"### Student Spoken Interruption\n{question}\n\n"
        "Explain clearly how the page table translates a virtual address into a physical frame, "
        "referencing the VPN, offset, valid bit, and TLB."
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def extract_first_sentence(text: str) -> str:
    stripped = text.strip()
    if not stripped:
        return ""
    match = _FIRST_SENTENCE_SPLIT_RE.search(stripped)
    if not match:
        return stripped
    # Include the terminal punctuation mark at match.start(), exclude trailing spaces.
    return stripped[: match.start() + 1].strip()


def ensure_sample_wav(
    voice: Any,
    wav_path: Path,
    text: str = DEFAULT_SAMPLE_TEXT,
) -> tuple[Path, float]:
    wav_path.parent.mkdir(parents=True, exist_ok=True)
    if not wav_path.is_file():
        with wave.open(str(wav_path), "wb") as wf:
            voice.synthesize_wav(text, wf)
    with wave.open(str(wav_path), "rb") as wf:
        duration_s = wf.getnframes() / float(wf.getframerate())
    return wav_path, duration_s


def load_wav_as_16k_float32(wav_path: Path, target_sr: int = 16000) -> Any:
    import numpy as np

    with wave.open(str(wav_path), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())

    if sampwidth != 2:
        raise ValueError(f"Unsupported WAV sample width {sampwidth} bytes (expected 16-bit PCM)")

    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if n_channels > 1:
        audio = audio.reshape(-1, n_channels).mean(axis=1)
    if framerate != target_sr and audio.size > 0:
        n_out = max(1, int(round(audio.size * target_sr / float(framerate))))
        x_old = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=n_out, endpoint=False)
        audio = np.interp(x_new, x_old, audio).astype(np.float32)
    return np.ascontiguousarray(audio, dtype=np.float32)


def synthesize_wav_bytes(voice: Any, text: str) -> tuple[bytes, float]:
    t0 = time.perf_counter()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        voice.synthesize_wav(text, wf)
    elapsed_s = time.perf_counter() - t0
    return buf.getvalue(), elapsed_s


def evaluate_benchmark(
    stt_s: float,
    ttft_s: float,
    tts_s: float,
    peak_vram_mib: int,
    had_think_leak: bool,
) -> BenchmarkVerdict:
    turnaround_s = stt_s + ttft_s + tts_s
    reasons: list[str] = []
    if had_think_leak:
        reasons.append("thinking leak detected (<think> or reasoning_content)")
    if peak_vram_mib >= 3800:
        reasons.append(f"peak VRAM {peak_vram_mib} MiB >= 3800 MiB ceiling")
    if turnaround_s >= 7.0:
        reasons.append(f"turnaround {turnaround_s:.2f}s >= 7.0s hard ceiling")

    if reasons:
        status = "FAIL"
    elif turnaround_s >= 5.0:
        status = "WARN"
        reasons.append(f"turnaround {turnaround_s:.2f}s >= 5.0s target (< 7.0s ceiling)")
    else:
        status = "PASS"

    return BenchmarkVerdict(
        status=status,
        turnaround_s=turnaround_s,
        peak_vram_mib=peak_vram_mib,
        had_think_leak=had_think_leak,
        reasons=reasons,
    )


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Phase 0 hardware latency & VRAM benchmark")
    parser.add_argument("--llama-url", default=None, help="llama-server base URL (default: http://127.0.0.1:8081)")
    parser.add_argument("--stt-lang", default="en", choices=["en", "ar-EG"], help="STT language registry key")
    parser.add_argument("--stt-cache-root", default=r"D:\ai-cache", help="Local faster-whisper cache root")
    parser.add_argument(
        "--piper-voice",
        default=r"D:\ai-cache\piper-voices\en_US-lessac-medium.onnx",
        help="Path to local Piper ONNX voice model",
    )
    parser.add_argument(
        "--wav",
        default=None,
        help="Optional input WAV path (defaults to generated tempdir sample)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    base_url = resolve_llama_url(args.llama_url)

    try:
        stt_dir = resolve_stt_model_dir(args.stt_lang, cache_root=Path(args.stt_cache_root))
    except ModelNotInstalledError as exc:
        print(f"ERROR (ModelNotInstalledError): {exc}", file=sys.stderr)
        return 2

    try:
        models = check_llama_server(base_url)
    except LlamaServerUnavailableError as exc:
        print(f"ERROR (LlamaServerUnavailableError): {exc}", file=sys.stderr)
        return 2

    piper_path = Path(args.piper_voice)
    if not piper_path.is_file():
        print(f"ERROR: Piper voice model not found at {piper_path}", file=sys.stderr)
        return 2

    explicit_wav: Path | None = Path(args.wav) if args.wav else None
    if explicit_wav is not None and not explicit_wav.is_file():
        print(f"ERROR: Input WAV file not found at {explicit_wav}", file=sys.stderr)
        return 2

    from faster_whisper import WhisperModel
    from piper_tts.voice import PiperVoice

    t_load = time.perf_counter()
    voice = PiperVoice.load(str(piper_path), use_cuda=False)
    whisper = WhisperModel(
        str(stt_dir),
        device="cpu",
        compute_type="int8",
        local_files_only=True,
    )
    cold_load_s = time.perf_counter() - t_load

    if explicit_wav is not None:
        wav_path = explicit_wav
        with wave.open(str(wav_path), "rb") as wf:
            wav_duration_s = wf.getnframes() / float(wf.getframerate())
    else:
        default_wav = Path(tempfile.gettempdir()) / "local_ai_tutor_phase0_sample.wav"
        wav_path, wav_duration_s = ensure_sample_wav(voice, default_wav)

    vram_samples: list[int] = [query_vram_mib().used_mib]

    # 1. STT on CPU (decode WAV to 16kHz float32 ndarray to bypass PyAV 19.x metadata_errors incompatibility)
    t_stt = time.perf_counter()
    audio_16k = load_wav_as_16k_float32(wav_path)
    segments, _info = whisper.transcribe(audio_16k, beam_size=1)
    transcript = " ".join(seg.text.strip() for seg in segments).strip()
    stt_s = time.perf_counter() - t_stt
    vram_samples.append(query_vram_mib().used_mib)

    # 2. Streaming LLM on CUDA llama-server (non-thinking)
    messages = build_mock_paging_prompt(student_question=transcript or DEFAULT_SAMPLE_TEXT)
    payload = build_non_thinking_payload(
        messages,
        model=models[0],
        max_tokens=160,
        temperature=0.2,
        stream=True,
    )
    llm_res = stream_chat_completion(base_url, payload)
    vram_samples.append(query_vram_mib().used_mib)

    # 3. First-sentence TTS on CPU
    first_sentence = extract_first_sentence(llm_res.text)
    wav_bytes, tts_s = synthesize_wav_bytes(voice, first_sentence or "Okay, let's trace the page table.")
    vram_samples.append(query_vram_mib().used_mib)

    peak_vram_mib = max(vram_samples)
    verdict = evaluate_benchmark(
        stt_s=stt_s,
        ttft_s=llm_res.ttft_s,
        tts_s=tts_s,
        peak_vram_mib=peak_vram_mib,
        had_think_leak=llm_res.had_think_leak,
    )
    first_sent_llm_s = llm_res.first_sentence_s if llm_res.first_sentence_s is not None else llm_res.total_s
    realistic_e2e_s = stt_s + first_sent_llm_s + tts_s

    print(f"model={models[0]} stt_lang={args.stt_lang} cold_load_s={cold_load_s:.2f}")
    print(f"wav={wav_path} wav_duration_s={wav_duration_s:.2f}")
    print(f"transcript={transcript!r}")
    print(f"first_sentence={first_sentence!r} tts_bytes={len(wav_bytes)}")
    print(
        f"stt_s={stt_s:.3f} ttft_s={llm_res.ttft_s:.3f} "
        f"first_sentence_s={first_sent_llm_s:.3f} llm_total_s={llm_res.total_s:.3f} "
        f"tokens_per_sec={llm_res.tokens_per_sec:.2f} first_sentence_tts_s={tts_s:.3f}"
    )
    print(
        f"turnaround_s={verdict.turnaround_s:.3f} realistic_e2e_s={realistic_e2e_s:.3f} "
        f"peak_vram_mib={peak_vram_mib} had_think_leak={llm_res.had_think_leak} "
        f"reasoning_chars={llm_res.reasoning_chars}"
    )
    reason_str = f" ({'; '.join(verdict.reasons)})" if verdict.reasons else ""
    print(f"verdict={verdict.status}{reason_str}")
    return 0 if verdict.status in {"PASS", "WARN"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
