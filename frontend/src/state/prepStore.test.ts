import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LectureDetail, LectureSummary, PrepJobStatus } from "../types/prep";
import { usePrepStore } from "./prepStore";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const baseLectureSummary: LectureSummary = {
  slug: "virtual-memory",
  title: "Virtual Memory",
  source_filename: "vm.pdf",
  objective_count: 1,
  diagram_count: 1,
  updated_at: "2026-12-30T10:00:00Z",
  warnings: [],
  vision_status: "running",
};

const baseLectureDetail: LectureDetail = {
  index: {
    slug: "virtual-memory",
    title: "Virtual Memory",
    source_filename: "vm.pdf",
    source_hash: "abc",
    created_at: "2026-12-30T10:00:00Z",
    updated_at: "2026-12-30T10:00:00Z",
    ocr_mode: "standard",
    ocr_engine_used: "pymupdf_fast",
    diagram_count: 1,
    vision_status: "running",
    warnings: [],
    objectives: [
      {
        number: 1,
        slug: "paging",
        filename: "obj-01-paging.md",
        title: "Paging",
        token_count: 120,
        source_pages: [1],
      },
    ],
  },
  objectives: [
    {
      number: 1,
      slug: "paging",
      title: "Paging",
      source_pages: [1],
      concepts_md: "Virtual addresses map to frames.",
      code_and_equations: [],
      diagram_refs: ["fig-001"],
      visual_sequence: ["Draw VA split"],
      quiz_prompt: "Explain VPN.",
      quiz_rubric: ["VPN maps to frame"],
      token_count: 120,
    },
  ],
  diagrams: [
    {
      diagram_id: "fig-001",
      filename: "fig-001.png",
      page_number: 1,
      caption: "Page table",
      status: "vision_skipped",
      summary: "",
      components: [],
      relationships: [],
      labels: [],
      skip_reason: "pending_background_vision",
    },
  ],
};

describe("prepStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePrepStore.getState().stopPolling();
    usePrepStore.setState({
      activeView: "prep",
      lectures: [baseLectureSummary],
      selectedLecture: baseLectureDetail,
      activeJob: null,
      activeUploadJob: null,
      activeAlignJob: null,
      activeLesson: null,
      loadingLectures: false,
      uploading: false,
      aligningExam: false,
      error: null,
    });
  });

  afterEach(() => {
    usePrepStore.getState().stopPolling();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("test_upload_and_align_jobs_poll_independently_and_show_background_vision_badge", async () => {
    vi.useFakeTimers();

    let uploadPolls = 0;
    let alignPolls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/prep/upload" && method === "POST") {
        const job: PrepJobStatus = {
          job_id: "upload-1",
          stage: "extracting",
          progress: 0.2,
          source_filename: "lec2.pdf",
          lecture_slug: null,
          warnings: [],
          error: null,
          ocr_engine_used: "",
          peak_rss_mb: null,
          vision_status: "pending",
        };
        return Promise.resolve(jsonResponse(job, 202));
      }
      if (url === "/api/lectures/virtual-memory/align-exam" && method === "POST") {
        const job: PrepJobStatus = {
          job_id: "align-1",
          stage: "aligning_exam",
          progress: 0.3,
          source_filename: "vm.pdf",
          lecture_slug: "virtual-memory",
          warnings: [],
          error: null,
          ocr_engine_used: "",
          peak_rss_mb: null,
          vision_status: "done",
        };
        return Promise.resolve(jsonResponse(job, 202));
      }
      if (url === "/api/prep/jobs/upload-1" && method === "GET") {
        uploadPolls += 1;
        return Promise.resolve(
          jsonResponse({
            job_id: "upload-1",
            stage: "building_objectives",
            progress: 0.7,
            source_filename: "lec2.pdf",
            lecture_slug: null,
            warnings: [],
            error: null,
            ocr_engine_used: "pymupdf_fast",
            peak_rss_mb: 120,
            vision_status: "pending",
          } satisfies PrepJobStatus),
        );
      }
      if (url === "/api/prep/jobs/align-1" && method === "GET") {
        alignPolls += 1;
        return Promise.resolve(
          jsonResponse({
            job_id: "align-1",
            stage: "ready",
            progress: 1.0,
            source_filename: "vm.pdf",
            lecture_slug: "virtual-memory",
            warnings: [],
            error: null,
            ocr_engine_used: "",
            peak_rss_mb: null,
            vision_status: "done",
          } satisfies PrepJobStatus),
        );
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([baseLectureSummary]));
      }
      if (url === "/api/lectures/virtual-memory" && method === "GET") {
        return Promise.resolve(jsonResponse(baseLectureDetail));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const pdf = new File(["%PDF-1.4"], "lec2.pdf", { type: "application/pdf" });
    await usePrepStore.getState().startUpload(pdf, {
      ocrMode: "force_ocr",
      visionMode: "auto",
    });

    // Starting exam alignment while upload is polling must NOT cancel the upload poll!
    await usePrepStore.getState().alignSelectedLectureWithExam("midterm-1", "auto");

    expect(usePrepStore.getState().activeUploadJob?.job_id).toBe("upload-1");
    expect(usePrepStore.getState().activeAlignJob?.job_id).toBe("align-1");

    await vi.advanceTimersByTimeAsync(1100);

    expect(uploadPolls).toBeGreaterThanOrEqual(1);
    expect(alignPolls).toBe(1);
    expect(usePrepStore.getState().activeUploadJob?.stage).toBe("building_objectives");
    expect(usePrepStore.getState().activeAlignJob?.stage).toBe("ready");
    expect(usePrepStore.getState().aligningExam).toBe(false);

    // stopPolling() stops active timers without wiping selectedLecture's background vision_status.
    usePrepStore.getState().stopPolling();
    expect(usePrepStore.getState().selectedLecture?.index.vision_status).toBe("running");
    expect(usePrepStore.getState().activeUploadJob).toBeNull();
  });

  it("updates activeUploadJob.vision_status and stops polling when background vision completes", async () => {
    vi.useFakeTimers();

    let detailFetches = 0;
    const doneDetail: LectureDetail = {
      ...baseLectureDetail,
      index: {
        ...baseLectureDetail.index,
        vision_status: "done",
        warnings: ["Grounded with note"],
      },
      diagrams: [
        {
          ...baseLectureDetail.diagrams[0]!,
          status: "grounded",
          summary: "Page table diagram summary",
          skip_reason: "",
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/prep/upload" && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              job_id: "upload-bg-1",
              stage: "ready",
              progress: 1.0,
              source_filename: "vm.pdf",
              lecture_slug: "virtual-memory",
              warnings: ["Initial warning"],
              error: null,
              ocr_engine_used: "pymupdf_fast",
              peak_rss_mb: 100,
              vision_status: "pending",
            } satisfies PrepJobStatus,
            202,
          ),
        );
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([baseLectureSummary]));
      }
      if (url === "/api/lectures/virtual-memory" && method === "GET") {
        detailFetches += 1;
        return Promise.resolve(jsonResponse(detailFetches === 1 ? baseLectureDetail : doneDetail));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const pdf = new File(["%PDF-1.4"], "vm.pdf", { type: "application/pdf" });
    await usePrepStore.getState().startUpload(pdf, {
      ocrMode: "standard",
      visionMode: "auto",
    });

    expect(usePrepStore.getState().activeUploadJob?.vision_status).toBe("pending");
    expect(usePrepStore.getState().selectedLecture?.index.vision_status).toBe("running");

    // Advance past VISION_POLL_INTERVAL_MS (2500ms) so background vision refresh runs.
    await vi.advanceTimersByTimeAsync(2600);

    expect(detailFetches).toBe(2);
    expect(usePrepStore.getState().selectedLecture?.index.vision_status).toBe("done");
    expect(usePrepStore.getState().activeUploadJob?.vision_status).toBe("done");
    expect(usePrepStore.getState().activeJob?.vision_status).toBe("done");
    expect(usePrepStore.getState().activeUploadJob?.warnings).toContain("Grounded with note");

    // Polling must have stopped after reaching terminal vision_status.
    await vi.advanceTimersByTimeAsync(6000);
    expect(detailFetches).toBe(2);
  });

  it("ignores stale selectLecture response after stopPolling and does not leak vision polling timer", async () => {
    vi.useFakeTimers();

    let resolveDetail!: (res: Response) => void;
    const pendingDetail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    let detailFetches = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/lectures/virtual-memory" && method === "GET") {
        detailFetches += 1;
        if (detailFetches === 1) {
          return pendingDetail;
        }
        return Promise.resolve(jsonResponse(baseLectureDetail));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({ selectedLecture: null });
    const selectPromise = usePrepStore.getState().selectLecture("virtual-memory");

    // Unmount / stopPolling before fetchLectureDetail resolves.
    usePrepStore.getState().stopPolling();

    resolveDetail(jsonResponse(baseLectureDetail));
    await selectPromise;

    expect(usePrepStore.getState().selectedLecture).toBeNull();

    // No leaked visionSlot timer should fire later.
    await vi.advanceTimersByTimeAsync(10000);
    expect(detailFetches).toBe(1);
  });

  it("test_start_upload_and_align_exam_forward_exam_slugs_array", async () => {
    const uploadForms: FormData[] = [];
    const alignBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/prep/upload" && method === "POST") {
        uploadForms.push(init?.body as FormData);
        return Promise.resolve(
          jsonResponse(
            {
              job_id: `upload-multi-${uploadForms.length}`,
              stage: "ready",
              progress: 1.0,
              source_filename: "lec.pdf",
              lecture_slug: "virtual-memory",
              warnings: [],
              error: null,
              ocr_engine_used: "pymupdf_fast",
              peak_rss_mb: 90,
              vision_status: "done",
            } satisfies PrepJobStatus,
            202,
          ),
        );
      }
      if (url === "/api/lectures/virtual-memory/align-exam" && method === "POST") {
        alignBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Promise.resolve(
          jsonResponse(
            {
              job_id: `align-multi-${alignBodies.length}`,
              stage: "ready",
              progress: 1.0,
              source_filename: "vm.pdf",
              lecture_slug: "virtual-memory",
              warnings: [],
              error: null,
              ocr_engine_used: "",
              peak_rss_mb: null,
              vision_status: "done",
            } satisfies PrepJobStatus,
            202,
          ),
        );
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([baseLectureSummary]));
      }
      if (url === "/api/lectures/virtual-memory" && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            ...baseLectureDetail,
            index: { ...baseLectureDetail.index, vision_status: "done" },
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    const pdf = new File(["%PDF-1.4"], "lec.pdf", { type: "application/pdf" });

    // Multi-exam startUpload
    await usePrepStore.getState().startUpload(pdf, {
      ocrMode: "standard",
      visionMode: "skip",
      examSlugs: ["exam-a", "exam-b"],
      examMode: "auto",
    });
    expect(uploadForms[0]?.get("exam_slug")).toBe("exam-a");
    expect(uploadForms[0]?.get("exam_slugs")).toBe(JSON.stringify(["exam-a", "exam-b"]));
    expect(uploadForms[0]?.get("exam_mode")).toBe("auto");

    // Single-slug backward compatibility on startUpload
    await usePrepStore.getState().startUpload(pdf, {
      ocrMode: "standard",
      visionMode: "skip",
      examSlug: "exam-single",
      examMode: "style_only",
    });
    expect(uploadForms[1]?.get("exam_slug")).toBe("exam-single");
    expect(uploadForms[1]?.get("exam_slugs")).toBe(JSON.stringify(["exam-single"]));
    expect(uploadForms[1]?.get("exam_mode")).toBe("style_only");

    // Multi-exam alignSelectedLectureWithExam
    await usePrepStore.getState().alignSelectedLectureWithExam(["exam-a", "exam-b"], "auto");
    expect(alignBodies[0]).toEqual({
      exam_slug: "exam-a",
      exam_slugs: ["exam-a", "exam-b"],
      mode: "auto",
    });

    // Single-slug backward compatibility on alignSelectedLectureWithExam
    await usePrepStore.getState().alignSelectedLectureWithExam("exam-single", "style_only");
    expect(alignBodies[1]).toEqual({
      exam_slug: "exam-single",
      exam_slugs: ["exam-single"],
      mode: "style_only",
    });

    // Detach / ignore
    await usePrepStore.getState().alignSelectedLectureWithExam(null, "ignore");
    expect(alignBodies[2]).toEqual({
      exam_slug: null,
      exam_slugs: [],
      mode: "ignore",
    });
  });
});
