import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useExamStore } from "../../state/examStore";
import type { ExamAlignMode, ExamIndex, ExamJobStatus } from "../../types/exam";
import type { LectureIndex } from "../../types/prep";
import { ExamAlignBar } from "./ExamAlignBar";
import { ExamLibraryCard } from "./ExamLibraryCard";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sampleExam: ExamIndex = {
  slug: "os-midterm-2025",
  title: "OS Midterm 2025",
  source_filename: "os-midterm-2025.pdf",
  source_hash: "hash123",
  question_count: 12,
  has_answer_key: true,
  dominant_format: "mcq",
  created_at: "2026-12-29T10:00:00Z",
  updated_at: "2026-12-29T10:05:00Z",
  warnings: [],
};

describe("ExamLibraryCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useExamStore.getState().stopExamPolling();
    useExamStore.setState({
      exams: [],
      activeExamJob: null,
      uploadingExam: false,
      error: null,
    });
  });

  afterEach(() => {
    useExamStore.getState().stopExamPolling();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("test_exam_library_uploads_lists_and_deletes_exam", async () => {
    vi.useFakeTimers();

    const pollStatuses: ExamJobStatus[] = [
      {
        job_id: "ex-job-1",
        stage: "parsing_questions",
        progress: 0.5,
        source_filename: "os-midterm-2025.pdf",
        exam_slug: null,
        question_count: 0,
        warnings: [],
        error: null,
      },
      {
        job_id: "ex-job-1",
        stage: "ready",
        progress: 1.0,
        source_filename: "os-midterm-2025.pdf",
        exam_slug: "os-midterm-2025",
        question_count: 12,
        warnings: [],
        error: null,
      },
    ];
    let pollIdx = 0;
    let deletedSlug: string | null = null;
    let uploadedForm: FormData | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/exams/upload" && method === "POST") {
        uploadedForm = init?.body as FormData;
        return Promise.resolve(
          jsonResponse(
            {
              job_id: "ex-job-1",
              stage: "extracting",
              progress: 0.15,
              source_filename: "os-midterm-2025.pdf",
              exam_slug: null,
              question_count: 0,
              warnings: [],
              error: null,
            } satisfies ExamJobStatus,
            202,
          ),
        );
      }
      if (url === "/api/exams/jobs/ex-job-1" && method === "GET") {
        const next = pollStatuses[Math.min(pollIdx, pollStatuses.length - 1)]!;
        pollIdx += 1;
        return Promise.resolve(jsonResponse(next));
      }
      if (url === "/api/exams" && method === "GET") {
        return Promise.resolve(jsonResponse(deletedSlug ? [] : [sampleExam]));
      }
      if (url === "/api/exams/os-midterm-2025" && method === "DELETE") {
        deletedSlug = "os-midterm-2025";
        return Promise.resolve(jsonResponse({ deleted: "os-midterm-2025" }));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    render(<ExamLibraryCard vaultValid={true} />);

    const fileInput = screen.getByLabelText(/exam file/i) as HTMLInputElement;
    const pdfFile = new File(["%PDF-1.4"], "os-midterm-2025.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });

    fireEvent.click(screen.getByRole("button", { name: /upload exam/i }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(uploadedForm).toBeTruthy();
    expect((uploadedForm!.get("file") as File).name).toBe("os-midterm-2025.pdf");

    // Advance first poll -> parsing_questions
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText(/parsing questions/i)).toBeInTheDocument();

    // Advance second poll -> ready + refreshes /api/exams
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });

    expect(screen.getByText("OS Midterm 2025")).toBeInTheDocument();
    expect(screen.getByText(/12 questions/i)).toBeInTheDocument();
    expect(screen.getByText(/^mcq$/i)).toBeInTheDocument();

    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: /delete/i }));
    expect(deletedSlug).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }));

    await waitFor(() => {
      expect(deletedSlug).toBe("os-midterm-2025");
      expect(screen.queryByText("OS Midterm 2025")).not.toBeInTheDocument();
    });
  });

  it("resets uploadingExam and clears non-terminal activeExamJob on stopExamPolling so UI is not locked out", async () => {
    vi.useFakeTimers();

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/exams/upload" && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              job_id: "ex-job-lock",
              stage: "extracting",
              progress: 0.2,
              source_filename: "midterm.pdf",
              exam_slug: null,
              question_count: 0,
              warnings: [],
              error: null,
            } satisfies ExamJobStatus,
            202,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    render(<ExamLibraryCard vaultValid={true} />);

    const fileInput = screen.getByLabelText(/exam file/i) as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["%PDF-1.4"], "midterm.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: /upload exam/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole("button", { name: /analyzing/i })).toBeDisabled();

    act(() => {
      useExamStore.getState().stopExamPolling();
    });

    expect(useExamStore.getState().uploadingExam).toBe(false);
    expect(useExamStore.getState().activeExamJob).toBeNull();
    expect(screen.getByRole("button", { name: /upload exam/i })).not.toBeDisabled();
  });

  it("test_displays_figure_count_badge_and_multi_exam_align_bar", () => {
    const examA: ExamIndex = {
      ...sampleExam,
      slug: "exam-a",
      title: "Midterm A",
      diagram_count: 2,
    };
    const examB: ExamIndex = {
      ...sampleExam,
      slug: "exam-b",
      title: "Final B",
      diagram_count: 0,
    };

    useExamStore.setState({ exams: [examA, examB] });
    render(<ExamLibraryCard vaultValid={true} />);

    expect(screen.getByText("2 figures")).toBeInTheDocument();

    const lecture: LectureIndex = {
      slug: "os-paging",
      title: "OS Paging",
      source_filename: "paging.pdf",
      source_hash: "h1",
      created_at: "2026-12-30T10:00:00Z",
      updated_at: "2026-12-30T10:00:00Z",
      ocr_mode: "standard",
      ocr_engine_used: "pymupdf_fast",
      diagram_count: 0,
      warnings: [],
      objectives: [],
    };
    const onAlign = vi.fn<(examSlugs: string[], mode: ExamAlignMode) => void>();

    render(
      <ExamAlignBar
        lecture={lecture}
        exams={[examA, examB]}
        aligning={false}
        onAlign={onAlign}
      />,
    );

    const checkboxA = screen.getByRole("checkbox", { name: /Midterm A/i });
    const checkboxB = screen.getByRole("checkbox", { name: /Final B/i });
    fireEvent.click(checkboxA);
    fireEvent.click(checkboxB);

    fireEvent.click(screen.getByRole("button", { name: /^align exam$/i }));
    expect(onAlign).toHaveBeenCalledWith(["exam-a", "exam-b"], "auto");
  });
});
