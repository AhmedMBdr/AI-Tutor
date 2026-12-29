import { useEffect } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { HealthResponse } from "../types/system";
import { useSystemStore } from "../state/systemStore";

const {
  mockGetSceneElements,
  mockUpdateScene,
  mockSetActiveTool,
  mockConvertToExcalidrawElements,
} = vi.hoisted(() => ({
  mockGetSceneElements: vi.fn<ExcalidrawImperativeAPI["getSceneElements"]>(() => []),
  mockUpdateScene: vi.fn(),
  mockSetActiveTool: vi.fn(),
  mockConvertToExcalidrawElements: vi.fn(
    (elements: Array<Record<string, unknown>>, _opts?: { regenerateIds?: boolean }) =>
      elements.map((el) => ({
        ...el,
        id: el.id ?? "generated-id",
        customData: el.customData,
      })) as unknown as ExcalidrawElement[],
  ),
}));

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: mockConvertToExcalidrawElements,
  Excalidraw: ({
    excalidrawAPI,
    viewModeEnabled,
  }: {
    excalidrawAPI?: (api: {
      getSceneElements: typeof mockGetSceneElements;
      updateScene: typeof mockUpdateScene;
      setActiveTool: typeof mockSetActiveTool;
    }) => void;
    viewModeEnabled?: boolean;
  }) => {
    useEffect(() => {
      excalidrawAPI?.({
        getSceneElements: mockGetSceneElements,
        updateScene: mockUpdateScene,
        setActiveTool: mockSetActiveTool,
      });
    }, [excalidrawAPI]);
    return (
      <div
        data-testid="excalidraw-mock"
        data-view-mode={viewModeEnabled === undefined ? "unset" : String(viewModeEnabled)}
      />
    );
  },
}));

import App from "../App";
import {
  ExcalidrawBoard,
  applySemanticElements,
  type SemanticElementSkeleton,
} from "./ExcalidrawBoard";

const healthyResponse: HealthResponse = {
  status: "ok",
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
    status: "unconfigured",
    path: "",
    detail: "",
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

describe("ExcalidrawBoard and App health shell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSceneElements.mockReturnValue([]);
    useSystemStore.setState({ health: null, loading: false, error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("applySemanticElements enforces regenerateIds: false and preserves customData", () => {
    const mockApi = {
      getSceneElements: mockGetSceneElements,
      updateScene: mockUpdateScene,
    };
    const skeleton: SemanticElementSkeleton = {
      type: "rectangle",
      id: "node_va",
      x: 40,
      y: 40,
      width: 200,
      height: 80,
      label: { text: "VA: 0x14" },
      customData: {
        semanticId: "node_va",
        label: "VA: 0x14",
        kind: "box",
      },
    };

    const result = applySemanticElements(mockApi, [skeleton]);

    expect(mockConvertToExcalidrawElements).toHaveBeenCalledWith(
      [skeleton],
      { regenerateIds: false },
    );
    expect(mockUpdateScene).toHaveBeenCalledTimes(1);
    expect(result[0]?.id).toBe("node_va");
    expect(result[0]?.customData?.semanticId).toBe("node_va");
  });

  it("App renders green Backend Online pill when healthy and red Backend Offline pill when unreachable, and Test Draw calls updateScene", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(healthyResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const { unmount } = render(<App />);

    const onlinePill = await screen.findByTestId("health-pill");
    await waitFor(() => {
      expect(onlinePill).toHaveAttribute("data-status", "online");
    });
    expect(onlinePill).toHaveTextContent("Backend Online");

    fireEvent.click(screen.getByRole("button", { name: /test draw/i }));
    await waitFor(() => {
      expect(mockUpdateScene).toHaveBeenCalledTimes(1);
    });
    const sceneArg = mockUpdateScene.mock.calls[0]?.[0] as {
      elements?: Array<{ id?: string; customData?: { semanticId?: string } }>;
    };
    expect(sceneArg.elements?.[0]?.customData?.semanticId).toBeTruthy();

    unmount();
    useSystemStore.setState({ health: null, loading: false, error: null });
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));

    render(<App />);

    const offlinePill = await screen.findByTestId("health-pill");
    await waitFor(() => {
      expect(offlinePill).toHaveAttribute("data-status", "offline");
    });
    expect(offlinePill).toHaveTextContent("Backend Offline");
  });

  it("ExcalidrawBoard drawingMode prop switches freedraw/selection tool and clears viewModeEnabled", async () => {
    const { rerender } = render(<ExcalidrawBoard drawingMode={true} />);

    await waitFor(() => {
      expect(mockSetActiveTool).toHaveBeenCalledWith({ type: "freedraw" });
    });
    expect(mockUpdateScene).toHaveBeenCalledWith({
      appState: { viewModeEnabled: false },
    });
    expect(screen.getByTestId("excalidraw-mock")).toHaveAttribute(
      "data-view-mode",
      "false",
    );

    mockSetActiveTool.mockClear();
    mockUpdateScene.mockClear();

    rerender(<ExcalidrawBoard drawingMode={false} />);
    await waitFor(() => {
      expect(mockSetActiveTool).toHaveBeenCalledWith({ type: "selection" });
    });
    expect(mockUpdateScene).not.toHaveBeenCalled();
    expect(screen.getByTestId("excalidraw-mock")).toHaveAttribute(
      "data-view-mode",
      "unset",
    );
  });
});
