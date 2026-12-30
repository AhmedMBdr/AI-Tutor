import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useExamStore } from "../state/examStore";
import { useSystemStore } from "../state/systemStore";
import { usePrepStore } from "../state/prepStore";
import type { AppSettings, HealthResponse } from "../types/system";
import type { LectureDetail, LectureSummary, PrepJobStatus } from "../types/prep";
import { PrepView } from "./PrepView";

const baseSettings: AppSettings = {
  obsidian_vault_path: "",
  default_language: "en",
  llama_server_url: "http://127.0.0.1:8081",
  llama_server_exe: "C:\\local-ai\\llama\\llama-server.exe",
  llama_model_path: "C:\\local-ai\\models\\qwen3.5-4b-uncensored.gguf",
  llama_mmproj_path:
    "C:\\local-ai\\models\\mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf",
  enable_local_vision: true,
  llama_ctx_size: 6144,
  llama_gpu_layers: 99,
  stt_cache_root: "D:\\ai-cache",
  docling_cache_dir: "D:\\ai-cache\\docling",
  piper_voices_dir: "D:\\ai-cache\\piper-voices",
  providers: {
    llm_provider: "local_llama",
    llm_base_url: "",
    llm_model: "",
    llm_api_key: "",
    vision_provider: "local_llama_vision",
    vision_base_url: "",
    vision_model: "",
    vision_api_key: "",
    stt_provider: "faster_whisper_cpu",
    stt_base_url: "",
    stt_model: "",
    stt_api_key: "",
    tts_provider: "piper_local",
    piper_voice_en: "en_US-lessac-medium.onnx",
    piper_voice_ar: "ar_JO-kareem-medium.onnx",
    edge_voice_en: "en-US-AndrewNeural",
    edge_voice_ar: "ar-EG-ShakirNeural",
  },
};

function makeHealth(vaultStatus: "unconfigured" | "valid" | "invalid", path = ""): HealthResponse {
  return {
    status: vaultStatus === "valid" ? "ok" : "degraded",
    backend_status: "ok",
    llama_server: {
      status: "ok",
      url: "http://127.0.0.1:8081",
      models: ["qwen3.5-4b-uncensored.gguf"],
      managed: false,
      pid: null,
      detail: "",
    },
    obsidian_vault: {
      status: vaultStatus,
      path,
      detail: vaultStatus === "valid" ? "" : "Vault not configured",
    },
    stt: {
      en: { status: "ready", path: "D:\\ai-cache\\small.en", detail: "" },
      "ar-EG": { status: "not_downloaded", path: null, detail: "" },
    },
    tts: {
      en: { status: "ready", path: "D:\\ai-cache\\piper-voices\\en_US-lessac-medium.onnx", detail: "" },
    },
    active_providers: {
      llm: "local_llama",
      vision: "local_llama_vision",
      stt: "faster_whisper_cpu",
      tts: "piper_local",
    },
  };
}

const sampleLectureDetail: LectureDetail = {
  index: {
    slug: "virtual-memory-basics",
    title: "Virtual Memory Basics",
    source_filename: "lecture05.pdf",
    source_hash: "abc123",
    created_at: "2026-12-26T10:00:00Z",
    updated_at: "2026-12-26T10:05:00Z",
    ocr_mode: "standard",
    ocr_engine_used: "docling-cpu",
    diagram_count: 1,
    warnings: ["Vision skipped"],
    objectives: [
      {
        number: 1,
        slug: "paging-tables",
        filename: "obj-01-paging-tables.md",
        title: "Page Tables & Address Translation",
        token_count: 420,
        source_pages: [1, 2],
      },
    ],
  },
  objectives: [
    {
      number: 1,
      slug: "paging-tables",
      title: "Page Tables & Address Translation",
      source_pages: [1, 2],
      concepts_md: "Virtual addresses split into VPN and offset.",
      code_and_equations: ["PA = PFN << 12 | offset"],
      diagram_refs: ["fig-1"],
      visual_sequence: ["Draw VA split box", "Arrow to page table"],
      quiz_prompt: "What happens on a TLB miss?",
      quiz_rubric: ["Walks the page table in memory"],
      token_count: 420,
    },
  ],
  diagrams: [
    {
      diagram_id: "fig-1",
      filename: "fig-1.png",
      page_number: 2,
      caption: "Address translation flow",
      status: "vision_skipped",
      summary: "",
      components: [],
      relationships: [],
      labels: [],
      skip_reason: "Vision skipped by user",
    },
  ],
};

const sampleLectureSummary: LectureSummary = {
  slug: "virtual-memory-basics",
  title: "Virtual Memory Basics",
  source_filename: "lecture05.pdf",
  objective_count: 1,
  diagram_count: 1,
  updated_at: "2026-12-26T10:05:00Z",
  warnings: ["Vision skipped"],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PrepView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePrepStore.getState().stopPolling();
    useExamStore.getState().stopExamPolling();
    usePrepStore.setState({
      activeView: "prep",
      lectures: [],
      selectedLecture: null,
      activeJob: null,
      activeUploadJob: null,
      activeAlignJob: null,
      activeLesson: null,
      loadingLectures: false,
      uploading: false,
      aligningExam: false,
      error: null,
    });
    useExamStore.setState({
      exams: [],
      activeExamJob: null,
      uploadingExam: false,
      error: null,
    });
    useSystemStore.setState({
      health: makeHealth("valid", "C:\\local-ai\\Memory\\Memory"),
      loading: false,
      error: null,
    });
  });

  afterEach(() => {
    usePrepStore.getState().stopPolling();
    useExamStore.getState().stopExamPolling();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows inline Obsidian vault setup bar when vault is unconfigured and saves via PUT /api/settings", async () => {
    const refreshHealthSpy = vi.fn().mockResolvedValue(undefined);
    useSystemStore.setState({
      health: makeHealth("unconfigured", ""),
      loading: false,
      error: null,
      refreshHealth: refreshHealthSpy,
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/settings" && method === "GET") {
        return Promise.resolve(jsonResponse(baseSettings));
      }
      if (url === "/api/settings" && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as AppSettings;
        return Promise.resolve(jsonResponse(body));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    render(<PrepView />);

    const input = screen.getByPlaceholderText("C:\\local-ai\\Memory\\Memory");
    fireEvent.change(input, { target: { value: "C:\\local-ai\\Memory\\Memory" } });
    fireEvent.click(screen.getByRole("button", { name: /save vault path/i }));

    await waitFor(() => {
      expect(refreshHealthSpy).toHaveBeenCalledTimes(1);
    });

    const putCall = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/settings" && init?.method === "PUT",
    );
    expect(putCall).toBeTruthy();
    const sentPayload = JSON.parse(String(putCall?.[1]?.body)) as AppSettings;
    expect(sentPayload.obsidian_vault_path).toBe("C:\\local-ai\\Memory\\Memory");
    expect(sentPayload.docling_cache_dir).toBe("D:\\ai-cache\\docling");
  });

  it("uploads a PDF with OCR/Vision options, tracks 4-stage progress, shows vision_skipped warning, and loads lecture preview", async () => {
    vi.useFakeTimers();

    const jobPollResponses: PrepJobStatus[] = [
      {
        job_id: "job-1",
        stage: "building_objectives",
        progress: 0.7,
        source_filename: "lecture05.pdf",
        lecture_slug: null,
        warnings: [],
        error: null,
        ocr_engine_used: "docling-cpu",
        peak_rss_mb: 820,
      },
      {
        job_id: "job-1",
        stage: "ready",
        progress: 1.0,
        source_filename: "lecture05.pdf",
        lecture_slug: "virtual-memory-basics",
        warnings: ["Vision skipped"],
        error: null,
        ocr_engine_used: "docling-cpu",
        peak_rss_mb: 820,
      },
    ];
    let pollIdx = 0;
    let uploadedFormData: FormData | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse(pollIdx >= 2 ? [sampleLectureSummary] : []));
      }
      if (url === "/api/prep/upload" && method === "POST") {
        uploadedFormData = init?.body as FormData;
        const initial: PrepJobStatus = {
          job_id: "job-1",
          stage: "extracting",
          progress: 0.15,
          source_filename: "lecture05.pdf",
          lecture_slug: null,
          warnings: [],
          error: null,
          ocr_engine_used: "",
          peak_rss_mb: null,
        };
        return Promise.resolve(jsonResponse(initial, 202));
      }
      if (url === "/api/prep/jobs/job-1" && method === "GET") {
        const next = jobPollResponses[Math.min(pollIdx, jobPollResponses.length - 1)]!;
        pollIdx += 1;
        return Promise.resolve(jsonResponse(next));
      }
      if (url === "/api/lectures/virtual-memory-basics" && method === "GET") {
        return Promise.resolve(jsonResponse(sampleLectureDetail));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const { container } = render(<PrepView />);
    await act(async () => {
      await Promise.resolve();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const pdfFile = new File(["%PDF-1.4"], "lecture05.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });

    fireEvent.click(screen.getByRole("button", { name: /scanned \/ arabic/i }));
    fireEvent.click(screen.getByRole("button", { name: /skip vision/i }));
    fireEvent.click(screen.getByRole("button", { name: /prepare lecture/i }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(uploadedFormData).toBeTruthy();
    expect(uploadedFormData!.get("ocr_mode")).toBe("scanned_arabic");
    expect(uploadedFormData!.get("vision_mode")).toBe("skip");
    expect(screen.getByText("Extracting")).toBeInTheDocument();

    // First poll -> building_objectives
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText("Building Objectives")).toBeInTheDocument();

    // Second poll -> ready + loads lecture detail
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });

    expect(screen.getByText("Vision skipped")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Virtual Memory Basics" })).toBeInTheDocument();
    expect(screen.getByText("Page Tables & Address Translation")).toBeInTheDocument();
    expect(screen.getByText(/vision_skipped/i)).toBeInTheDocument();
  });

  it("edits and persists Objective 1 inline and surfaces 422 token-cap errors", async () => {
    let putCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/lectures/virtual-memory-basics/objectives/1" && method === "PUT") {
        putCount += 1;
        if (putCount === 1) {
          const payload = JSON.parse(String(init?.body)) as {
            title: string;
            concepts_md: string;
          };
          return Promise.resolve(
            jsonResponse({
              ...sampleLectureDetail.objectives[0],
              title: payload.title,
              concepts_md: payload.concepts_md,
              token_count: 455,
            }),
          );
        }
        return Promise.resolve(
          jsonResponse(
            { detail: "Edited objective exceeds maximum token cap (1350 > 1200)." },
            422,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      lectures: [sampleLectureSummary],
      selectedLecture: sampleLectureDetail,
    });

    render(<PrepView />);

    fireEvent.click(screen.getByRole("button", { name: /^edit$/i }));

    const titleInput = screen.getByLabelText(/objective title/i);
    const conceptsInput = screen.getByLabelText(/concept facts/i);
    fireEvent.change(titleInput, { target: { value: "Multi-Level Page Tables" } });
    fireEvent.change(conceptsInput, {
      target: { value: "Two-level page tables save memory for sparse address spaces." },
    });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(screen.getByText("Multi-Level Page Tables")).toBeInTheDocument();
    });
    expect(putCount).toBe(1);

    // Trigger 422 token-cap error on second edit and verify inputs are preserved
    fireEvent.click(screen.getByRole("button", { name: /^edit$/i }));
    const titleInput2 = screen.getByLabelText(/objective title/i);
    fireEvent.change(titleInput2, { target: { value: "Oversized Objective Title" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    expect(
      await screen.findByText(/exceeds maximum token cap \(1350 > 1200\)/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/objective title/i)).toHaveValue("Oversized Objective Title");
  });

  it("stops polling on unmount and transitions to Whiteboard on Start Lesson (English / Egyptian Arabic)", async () => {
    vi.useFakeTimers();

    let pollCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/prep/upload" && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              job_id: "job-unmount",
              stage: "extracting",
              progress: 0.2,
              source_filename: "lec.pdf",
              lecture_slug: null,
              warnings: [],
              error: null,
              ocr_engine_used: "",
              peak_rss_mb: null,
            },
            202,
          ),
        );
      }
      if (url === "/api/prep/jobs/job-unmount" && method === "GET") {
        pollCount += 1;
        return Promise.resolve(
          jsonResponse({
            job_id: "job-unmount",
            stage: "extracting",
            progress: 0.3,
            source_filename: "lec.pdf",
            lecture_slug: null,
            warnings: [],
            error: null,
            ocr_engine_used: "",
            peak_rss_mb: null,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const { container, unmount } = render(<PrepView />);
    await act(async () => {
      await Promise.resolve();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["%PDF"], "lec.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: /prepare lecture/i }));
    await act(async () => {
      await Promise.resolve();
    });

    unmount();
    const countAtUnmount = pollCount;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(pollCount).toBe(countAtUnmount);

    // Now test Start Lesson (Egyptian Arabic) -> Whiteboard transition
    vi.useRealTimers();
    usePrepStore.setState({
      activeView: "prep",
      lectures: [sampleLectureSummary],
      selectedLecture: sampleLectureDetail,
      activeLesson: null,
    });

    render(<PrepView />);
    await waitFor(() => {
      expect(usePrepStore.getState().loadingLectures).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /start lesson \(egyptian arabic\)/i }));

    const state = usePrepStore.getState();
    expect(state.activeLesson).toEqual({
      slug: "virtual-memory-basics",
      title: "Virtual Memory Basics",
      language: "ar-EG",
    });
    expect(state.activeView).toBe("whiteboard");
  });

  it("allows clearing an invalid prefilled vault path without snapping back", () => {
    useSystemStore.setState({
      health: makeHealth("invalid", "D:\\Broken\\Vault"),
      loading: false,
      error: null,
    });

    render(<PrepView />);

    const input = screen.getByLabelText(/obsidian vault path/i);
    expect(input).toHaveValue("D:\\Broken\\Vault");

    fireEvent.change(input, { target: { value: "" } });
    expect(input).toHaveValue("");
  });

  it("does not schedule polling when unmounted while uploadLecture is still pending", async () => {
    vi.useFakeTimers();

    let resolveUpload!: (res: Response) => void;
    const uploadPromise = new Promise<Response>((resolve) => {
      resolveUpload = resolve;
    });
    let pollCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      if (url === "/api/prep/upload" && method === "POST") {
        return uploadPromise;
      }
      if (url === "/api/prep/jobs/job-race" && method === "GET") {
        pollCount += 1;
        return Promise.resolve(
          jsonResponse({
            job_id: "job-race",
            stage: "extracting",
            progress: 0.2,
            source_filename: "lec.pdf",
            lecture_slug: null,
            warnings: [],
            error: null,
            ocr_engine_used: "",
            peak_rss_mb: null,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const { container, unmount } = render(<PrepView />);
    await act(async () => {
      await Promise.resolve();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["%PDF"], "lec.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: /prepare lecture/i }));

    // Unmount before upload POST resolves
    unmount();

    await act(async () => {
      resolveUpload(
        jsonResponse(
          {
            job_id: "job-race",
            stage: "extracting",
            progress: 0.1,
            source_filename: "lec.pdf",
            lecture_slug: null,
            warnings: [],
            error: null,
            ocr_engine_used: "",
            peak_rss_mb: null,
          },
          202,
        ),
      );
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(pollCount).toBe(0);
  });

  it("renders diagram caption and notes without an img element when diagram filename is empty", async () => {
    const detailWithoutThumb: LectureDetail = {
      ...sampleLectureDetail,
      diagrams: [
        {
          ...sampleLectureDetail.diagrams[0]!,
          filename: "",
          caption: "Greedy choice diagram",
          summary: "Shows optimal substructure without an extracted image.",
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/lectures/virtual-memory-basics" && method === "GET") {
        return Promise.resolve(jsonResponse(detailWithoutThumb));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const { container } = render(<PrepView />);
    const lectureBtn = await screen.findByRole("button", { name: /virtual memory basics/i });
    fireEvent.click(lectureBtn);

    expect(await screen.findByText("Greedy choice diagram")).toBeInTheDocument();
    expect(
      screen.getByText("Shows optimal substructure without an extracted image."),
    ).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("preserves multi-line code_and_equations blocks and saves teaching fields on objective edit", async () => {
    const multiLineCode =
      "low = 0\nhigh = n - 1\nwhile low <= high:\n    mid = (low + high) // 2";
    const detailWithCode: LectureDetail = {
      ...sampleLectureDetail,
      objectives: [
        {
          ...sampleLectureDetail.objectives[0]!,
          why_it_matters: "Original why",
          intuition: "Original intuition",
          prerequisites: ["Sorted arrays"],
          worked_example: "Original worked example",
          code_and_equations: [multiLineCode],
          misconceptions: ["Off-by-one on high"],
          teaching_steps: [
            {
              goal: "Show interval",
              draw: "Draw array [2, 5, 8]",
              say: "Start with low=0 and high=2.",
            },
          ],
        },
      ],
    };

    let sentPayload: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/lectures/virtual-memory-basics/objectives/1" && method === "PUT") {
        sentPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Promise.resolve(
          jsonResponse({
            ...detailWithCode.objectives[0]!,
            ...sentPayload,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      lectures: [sampleLectureSummary],
      selectedLecture: detailWithCode,
    });

    render(<PrepView />);

    fireEvent.click(screen.getByRole("button", { name: /^edit$/i }));

    const whyInput = screen.getByLabelText(/why it matters/i);
    const workedInput = screen.getByLabelText(/worked example/i);
    fireEvent.change(whyInput, { target: { value: "Cuts lookup time to O(log n)." } });
    fireEvent.change(workedInput, {
      target: { value: "Search 8 in [2, 5, 8]: mid=1 (5<8) -> low=2 -> found." },
    });

    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(sentPayload).not.toBeNull();
    });

    expect(sentPayload!.code_and_equations).toEqual([multiLineCode]);
    expect(sentPayload!.why_it_matters).toBe("Cuts lookup time to O(log n).");
    expect(sentPayload!.worked_example).toBe(
      "Search 8 in [2, 5, 8]: mid=1 (5<8) -> low=2 -> found.",
    );
  });

  it("test_prep_view_attaches_exam_on_upload_and_realigns_or_detaches_existing_lecture", async () => {
    vi.useFakeTimers();

    const examEntry = {
      slug: "os-midterm-2025",
      title: "OS Midterm 2025",
      source_filename: "os-midterm-2025.pdf",
      source_hash: "examhash",
      question_count: 10,
      has_answer_key: true,
      dominant_format: "mcq",
      created_at: "2026-12-29T10:00:00Z",
      updated_at: "2026-12-29T10:00:00Z",
      warnings: [],
    };

    let uploadedFormData: FormData | null = null;
    const alignPayloads: Array<{ exam_slug: string | null; mode: string }> = [];
    let currentDetail: LectureDetail = {
      ...sampleLectureDetail,
      index: {
        ...sampleLectureDetail.index,
        exam_slug: null,
        exam_title: "",
        exam_alignment_mode: "none",
        matched_exam_question_count: 0,
      },
    };
    let alignStep = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/exams" && method === "GET") {
        return Promise.resolve(jsonResponse([examEntry]));
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/prep/upload" && method === "POST") {
        uploadedFormData = init?.body as FormData;
        return Promise.resolve(
          jsonResponse(
            {
              job_id: "job-exam-upload",
              stage: "ready",
              progress: 1.0,
              source_filename: "lecture05.pdf",
              lecture_slug: "virtual-memory-basics",
              warnings: [],
              error: null,
              ocr_engine_used: "docling-cpu",
              peak_rss_mb: 500,
            } satisfies PrepJobStatus,
            202,
          ),
        );
      }
      if (url === "/api/lectures/virtual-memory-basics/align-exam" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          exam_slug: string | null;
          exam_slugs?: string[];
          mode: string;
        };
        alignPayloads.push(body);
        alignStep += 1;
        if (body.mode === "ignore") {
          currentDetail = {
            ...currentDetail,
            index: {
              ...currentDetail.index,
              exam_slug: null,
              exam_title: "",
              exam_slugs: [],
              exam_titles: [],
              exam_alignment_mode: "none",
              matched_exam_question_count: 0,
            },
          };
        } else if (body.mode === "style_only") {
          currentDetail = {
            ...currentDetail,
            index: {
              ...currentDetail.index,
              exam_slug: body.exam_slug,
              exam_title: "OS Midterm 2025",
              exam_slugs: body.exam_slugs ?? (body.exam_slug ? [body.exam_slug] : []),
              exam_titles: ["OS Midterm 2025"],
              exam_alignment_mode: "style_only",
              matched_exam_question_count: 0,
            },
          };
        } else {
          currentDetail = {
            ...currentDetail,
            index: {
              ...currentDetail.index,
              exam_slug: body.exam_slug,
              exam_title: "OS Midterm 2025",
              exam_slugs: body.exam_slugs ?? (body.exam_slug ? [body.exam_slug] : []),
              exam_titles: ["OS Midterm 2025"],
              exam_alignment_mode: "matched_questions",
              matched_exam_question_count: 4,
            },
          };
        }
        return Promise.resolve(
          jsonResponse(
            {
              job_id: `align-job-${alignStep}`,
              stage: "aligning_exam",
              progress: 0.4,
              source_filename: "lecture05.pdf",
              lecture_slug: "virtual-memory-basics",
              warnings: [],
              error: null,
              ocr_engine_used: "",
              peak_rss_mb: null,
            } satisfies PrepJobStatus,
            202,
          ),
        );
      }
      if (url.startsWith("/api/prep/jobs/align-job-") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            job_id: url.split("/").pop()!,
            stage: "ready",
            progress: 1.0,
            source_filename: "lecture05.pdf",
            lecture_slug: "virtual-memory-basics",
            warnings: [],
            error: null,
            ocr_engine_used: "",
            peak_rss_mb: null,
          } satisfies PrepJobStatus),
        );
      }
      if (url === "/api/lectures/virtual-memory-basics" && method === "GET") {
        return Promise.resolve(jsonResponse(currentDetail));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const { container } = render(<PrepView />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Attach exam on lecture upload
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["%PDF"], "lecture05.pdf", { type: "application/pdf" })] },
    });
    const attachExamsGroup = screen.getByRole("group", { name: /attach exams/i });
    fireEvent.click(within(attachExamsGroup).getByRole("checkbox", { name: /os midterm 2025/i }));
    fireEvent.click(screen.getByRole("button", { name: /prepare lecture/i }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(uploadedFormData).toBeTruthy();
    expect(uploadedFormData!.get("exam_slug")).toBe("os-midterm-2025");
    expect(uploadedFormData!.get("exam_slugs")).toBe(JSON.stringify(["os-midterm-2025"]));
    expect(screen.getByText(/no exam linked/i)).toBeInTheDocument();

    // Align existing lecture in auto mode -> Matched 4 exam questions
    const alignExamsGroup = screen.getByRole("group", { name: /exams to align/i });
    fireEvent.click(within(alignExamsGroup).getByRole("checkbox", { name: /os midterm 2025/i }));
    fireEvent.click(screen.getByRole("button", { name: /^align exam$/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(alignPayloads[0]).toEqual({
      exam_slug: "os-midterm-2025",
      exam_slugs: ["os-midterm-2025"],
      mode: "auto",
    });
    expect(screen.getByText(/matched 4 exam questions/i)).toBeInTheDocument();

    // Re-align in style_only mode -> Style-only (0 matched)
    const alignModeSelect = screen.getByLabelText(/alignment mode/i);
    fireEvent.change(alignModeSelect, { target: { value: "style_only" } });
    fireEvent.click(screen.getByRole("button", { name: /^align exam$/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(alignPayloads[1]).toEqual({
      exam_slug: "os-midterm-2025",
      exam_slugs: ["os-midterm-2025"],
      mode: "style_only",
    });
    expect(screen.getByText(/style-only \(0 matched\)/i)).toBeInTheDocument();

    // Detach / Ignore
    fireEvent.click(screen.getByRole("button", { name: /ignore \/ detach/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(alignPayloads[2]).toEqual({ exam_slug: null, exam_slugs: [], mode: "ignore" });
    expect(screen.getByText(/no exam linked/i)).toBeInTheDocument();
  });

  it("test_objective_read_view_renders_exam_focus_when_present", async () => {
    const detailWithExamFocus: LectureDetail = {
      ...sampleLectureDetail,
      objectives: [
        {
          ...sampleLectureDetail.objectives[0]!,
          exam_focus: [
            "Compute VPN and page offset bits from 32-bit virtual addresses.",
            "Distinguish TLB hit latency vs multi-level page walk latency.",
          ],
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/exams" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      lectures: [sampleLectureSummary],
      selectedLecture: detailWithExamFocus,
    });

    render(<PrepView />);
    await waitFor(() => {
      expect(usePrepStore.getState().loadingLectures).toBe(false);
    });

    expect(screen.getByText(/exam focus/i)).toBeInTheDocument();
    expect(
      screen.getByText(/compute vpn and page offset bits from 32-bit virtual addresses/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/distinguish tlb hit latency vs multi-level page walk latency/i),
    ).toBeInTheDocument();
  });

  it("resets aligningExam, uploading, and non-terminal activeJob on unmount so remounted PrepView is not locked out", async () => {
    vi.useFakeTimers();

    const examEntry = {
      slug: "os-midterm-2025",
      title: "OS Midterm 2025",
      source_filename: "os-midterm-2025.pdf",
      source_hash: "examhash",
      question_count: 10,
      has_answer_key: true,
      dominant_format: "mcq",
      created_at: "2026-12-29T10:00:00Z",
      updated_at: "2026-12-29T10:00:00Z",
      warnings: [],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLectureSummary]));
      }
      if (url === "/api/exams" && method === "GET") {
        return Promise.resolve(jsonResponse([examEntry]));
      }
      if (url === "/api/lectures/virtual-memory-basics/align-exam" && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              job_id: "align-lock-1",
              stage: "aligning_exam",
              progress: 0.3,
              source_filename: "lecture05.pdf",
              lecture_slug: "virtual-memory-basics",
              warnings: [],
              error: null,
              ocr_engine_used: "",
              peak_rss_mb: null,
            } satisfies PrepJobStatus,
            202,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      lectures: [sampleLectureSummary],
      selectedLecture: sampleLectureDetail,
    });
    useExamStore.setState({ exams: [examEntry] });

    const { unmount } = render(<PrepView />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const alignExamsGroup = screen.getByRole("group", { name: /exams to align/i });
    fireEvent.click(within(alignExamsGroup).getByRole("checkbox", { name: /os midterm 2025/i }));
    fireEvent.click(screen.getByRole("button", { name: /^align exam$/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(usePrepStore.getState().aligningExam).toBe(true);
    expect(screen.getByRole("button", { name: /aligning/i })).toBeDisabled();

    // Unmount mid-alignment (e.g. user switches tab)
    unmount();

    expect(usePrepStore.getState().aligningExam).toBe(false);
    expect(usePrepStore.getState().uploading).toBe(false);
    expect(usePrepStore.getState().activeJob).toBeNull();

    // Remounting PrepView shows unlocked controls
    render(<PrepView />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: /^align exam$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^prepare lecture$/i })).toBeInTheDocument();
  });

  it("renders non-blocking background vision badge when selected lecture vision_status is running", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([{ ...sampleLectureSummary, vision_status: "running" }]));
      }
      if (url === "/api/exams" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      lectures: [{ ...sampleLectureSummary, vision_status: "running" }],
      selectedLecture: {
        ...sampleLectureDetail,
        index: { ...sampleLectureDetail.index, vision_status: "running" },
      },
    });

    render(<PrepView />);
    await waitFor(() => {
      expect(usePrepStore.getState().loadingLectures).toBe(false);
    });

    expect(screen.getByText(/enriching diagrams in background/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start lesson \(english\)/i })).toBeEnabled();
  });
});
