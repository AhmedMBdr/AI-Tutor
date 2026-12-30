import { createElement, useEffect } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, BinaryFiles, DataURL } from "@excalidraw/excalidraw/types";
import type { AppSettings, HealthResponse } from "../types/system";
import { useSystemStore } from "../state/systemStore";
import { usePrepStore } from "../state/prepStore";

const {
  mockGetSceneElements,
  mockUpdateScene,
  mockGetAppState,
  mockGetFiles,
  mockAddFiles,
  mockScrollToContent,
  mockConvertToExcalidrawElements,
  mockSerializeAsJSON,
  mockRestore,
  excalidrawExportsState,
} = vi.hoisted(() => {
  const serializeFn = vi.fn(
    (
      elements: readonly ExcalidrawElement[],
      appState: Record<string, unknown>,
      files: BinaryFiles,
      _type: string,
    ) =>
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        source: "https://excalidraw.com",
        elements,
        appState: { viewBackgroundColor: appState.viewBackgroundColor ?? "#ffffff" },
        files,
      }),
  );
  const restoreFn = vi.fn(
    (
      data: {
        elements?: ExcalidrawElement[];
        appState?: Record<string, unknown>;
        files?: BinaryFiles;
      },
      _localAppState: unknown,
      _localElements: unknown,
    ) => ({
      // Simulate Excalidraw restore normalizing elements and stripping customData + omitting files
      elements: (data.elements ?? []).map((el) => {
        const copy = { ...el } as Record<string, unknown>;
        delete copy.customData;
        return { ...copy, version: 3 } as unknown as ExcalidrawElement;
      }),
      appState: { ...(data.appState ?? {}), gridSize: null },
      files: {} as BinaryFiles,
    }),
  );

  return {
    mockGetSceneElements: vi.fn<() => readonly ExcalidrawElement[]>(() => []),
    mockUpdateScene: vi.fn(),
    mockGetAppState: vi.fn(() => ({
      viewBackgroundColor: "#F8FCFF",
      scrollX: 0,
      scrollY: 0,
      width: 1280,
      height: 720,
      zoom: { value: 1 },
    })),
    mockGetFiles: vi.fn<() => BinaryFiles>(() => ({})),
    mockAddFiles: vi.fn(),
    mockScrollToContent: vi.fn(),
    mockConvertToExcalidrawElements: vi.fn(
      (elements: Array<Record<string, unknown>>, _opts?: { regenerateIds?: boolean }) =>
        elements.map((el) => ({
          ...el,
          id: el.id ?? "generated-id",
          isDeleted: false,
          customData: el.customData,
        })) as unknown as ExcalidrawElement[],
    ),
    mockSerializeAsJSON: serializeFn,
    mockRestore: restoreFn,
    excalidrawExportsState: {
      enablePrimary: true,
    },
  };
});

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: mockConvertToExcalidrawElements,
  get serializeAsJSON() {
    return excalidrawExportsState.enablePrimary ? mockSerializeAsJSON : undefined;
  },
  get restore() {
    return excalidrawExportsState.enablePrimary ? mockRestore : undefined;
  },
  Excalidraw: ({
    excalidrawAPI,
  }: {
    excalidrawAPI?: (api: {
      getSceneElements: typeof mockGetSceneElements;
      updateScene: typeof mockUpdateScene;
      getAppState: typeof mockGetAppState;
      getFiles: typeof mockGetFiles;
      addFiles: typeof mockAddFiles;
      scrollToContent: typeof mockScrollToContent;
    }) => void;
  }) => {
    useEffect(() => {
      excalidrawAPI?.({
        getSceneElements: mockGetSceneElements,
        updateScene: mockUpdateScene,
        getAppState: mockGetAppState,
        getFiles: mockGetFiles,
        addFiles: mockAddFiles,
        scrollToContent: mockScrollToContent,
      });
    }, [excalidrawAPI]);
    return createElement("div", { "data-testid": "excalidraw-mock" });
  },
}));

import App from "../App";
import { WhiteboardLayoutEngine, type LayoutApplyResult } from "./layoutEngine";
import {
  rehydrateFigureFiles,
  restoreBoardFromExcalidraw,
  serializeBoardToExcalidraw,
} from "./sceneSerializer";

const validVaultHealth: HealthResponse = {
  status: "ok",
  backend_status: "ok",
  llama_server: {
    status: "ok",
    url: "http://127.0.0.1:8081",
    models: ["qwen3.5-4b.gguf"],
    managed: false,
    pid: null,
    detail: "",
  },
  obsidian_vault: {
    status: "valid",
    path: "C:\\local-ai\\Memory",
    detail: "",
  },
  stt: {
    en: { status: "ready", path: "D:\\ai-cache\\small.en", detail: "" },
    "ar-EG": { status: "not_downloaded", path: null, detail: "" },
  },
  tts: {
    en: { status: "ready", path: "D:\\ai-cache\\piper.onnx", detail: "" },
  },
  active_providers: {
    llm: "local_llama",
    vision: "local_llama_vision",
    stt: "faster_whisper_cpu",
    tts: "piper_local",
  },
  equation_render_mode: "unicode",
};

const baseSettings: AppSettings = {
  obsidian_vault_path: "C:\\local-ai\\Memory",
  default_language: "en",
  llama_server_url: "http://127.0.0.1:8081",
  llama_server_exe: "C:\\local-ai\\llama\\llama-server.exe",
  llama_model_path: "C:\\local-ai\\models\\qwen3.5-4b.gguf",
  llama_mmproj_path: "",
  enable_local_vision: false,
  llama_ctx_size: 6144,
  llama_gpu_layers: 99,
  stt_cache_root: "D:\\ai-cache",
  docling_cache_dir: "D:\\ai-cache\\docling",
  piper_voices_dir: "D:\\ai-cache\\piper-voices",
  equation_render_mode: "unicode",
  providers: {
    llm_provider: "local_llama",
    llm_base_url: "http://127.0.0.1:8081/v1",
    llm_model: "qwen3.5-4b",
    llm_api_key: "",
    vision_provider: "local_llama_vision",
    vision_base_url: "http://127.0.0.1:8081/v1",
    vision_model: "qwen3.5-4b",
    vision_api_key: "",
    stt_provider: "faster_whisper_cpu",
    stt_base_url: "",
    stt_model: "small.en",
    stt_api_key: "",
    tts_provider: "piper_local",
    piper_voice_en: "en_US-lessac-medium.onnx",
    piper_voice_ar: "",
    edge_voice_en: "en-US-AriaNeural",
    edge_voice_ar: "ar-EG-SalmaNeural",
  },
};

describe("sceneSerializer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    excalidrawExportsState.enablePrimary = true;
  });

  it("uses primary serializeAsJSON path, stamps local-ai-tutor source, preserves customData and SVG files", () => {
    const elements = [
      {
        id: "eq_1",
        type: "image",
        fileId: "file_eq_1",
        x: 80,
        y: 120,
        width: 280,
        height: 90,
        isDeleted: false,
        customData: {
          semanticId: "eq_1",
          label: "PA = Frame * PageSize + Offset",
          kind: "equation",
        },
      },
      {
        id: "deleted_1",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 50,
        height: 50,
        isDeleted: true,
      },
    ] as unknown as ExcalidrawElement[];

    const svgFile: BinaryFileData = {
      id: "file_eq_1" as BinaryFileData["id"],
      mimeType: "image/svg+xml",
      dataURL: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" as DataURL,
      created: 1700000000000,
    };

    const payload = serializeBoardToExcalidraw(
      elements,
      { viewBackgroundColor: "#F8FCFF", ephemeralFlag: true },
      { file_eq_1: svgFile },
      { excludeDeleted: true },
    );

    expect(mockSerializeAsJSON).toHaveBeenCalledTimes(1);
    expect(payload.type).toBe("excalidraw");
    expect(payload.version).toBe(2);
    expect(payload.source).toBe("local-ai-tutor");
    expect(payload.elements).toHaveLength(1);
    expect(payload.elements[0]?.customData).toEqual({
      semanticId: "eq_1",
      label: "PA = Frame * PageSize + Offset",
      kind: "equation",
    });
    expect(payload.appState).toEqual({ viewBackgroundColor: "#F8FCFF" });
    expect(payload.files.file_eq_1?.mimeType).toBe("image/svg+xml");
  });

  it("uses primary restore path, re-merges customData and files even when Excalidraw restore strips them, and throws on malformed input", () => {
    const rawPayload = {
      type: "excalidraw",
      version: 2,
      source: "local-ai-tutor",
      elements: [
        {
          id: "node_va",
          type: "rectangle",
          x: 80,
          y: 80,
          width: 200,
          height: 70,
          isDeleted: false,
          customData: { semanticId: "node_va", label: "VA", kind: "box" },
        },
      ],
      appState: { viewBackgroundColor: "#F8FCFF" },
      files: {
        f1: {
          id: "f1",
          mimeType: "image/svg+xml",
          dataURL: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
          created: 1700000000000,
        },
      },
    };

    const fromObj = restoreBoardFromExcalidraw(rawPayload);
    expect(mockRestore).toHaveBeenCalledTimes(1);
    expect(fromObj.elements[0]?.customData).toEqual({
      semanticId: "node_va",
      label: "VA",
      kind: "box",
    });
    expect(fromObj.appState.gridSize).toBeNull();
    expect(fromObj.files.f1?.mimeType).toBe("image/svg+xml");

    const fromStr = restoreBoardFromExcalidraw(JSON.stringify(rawPayload));
    expect(mockRestore).toHaveBeenCalledTimes(2);
    expect(fromStr.elements).toHaveLength(1);
    expect(fromStr.elements[0]?.customData?.semanticId).toBe("node_va");

    expect(() => restoreBoardFromExcalidraw("{not valid json")).toThrow(/excalidraw|json/i);
    expect(() => restoreBoardFromExcalidraw({ type: "other", elements: [] })).toThrow(
      /excalidraw/i,
    );
    expect(() => restoreBoardFromExcalidraw({ type: "excalidraw", elements: "bad" })).toThrow(
      /excalidraw|elements/i,
    );
  });

  it("falls back cleanly when serializeAsJSON and restore are absent from partial mocks", () => {
    excalidrawExportsState.enablePrimary = false;

    const elements = [
      {
        id: "node_fallback",
        type: "rectangle",
        x: 10,
        y: 20,
        width: 100,
        height: 50,
        isDeleted: false,
        customData: { semanticId: "node_fallback", label: "Fallback", kind: "box" },
      },
    ] as unknown as ExcalidrawElement[];

    const serialized = serializeBoardToExcalidraw(
      elements,
      { viewBackgroundColor: "#F8FCFF" },
      {},
    );
    expect(mockSerializeAsJSON).not.toHaveBeenCalled();
    expect(serialized.source).toBe("local-ai-tutor");
    expect(serialized.elements[0]?.customData?.semanticId).toBe("node_fallback");

    const restored = restoreBoardFromExcalidraw(serialized);
    expect(mockRestore).not.toHaveBeenCalled();
    expect(restored.elements[0]?.customData?.semanticId).toBe("node_fallback");
  });

  it("test_serialize_strips_figure_asset_binary_files_and_preserves_url", async () => {
    const elements = [
      {
        id: "cpu_fig",
        type: "image",
        fileId: "file_cpu_fig",
        x: 400,
        y: 120,
        width: 480,
        height: 240,
        isDeleted: false,
        customData: {
          semanticId: "cpu_fig",
          label: "CPU Datapath",
          kind: "figure",
          figureId: "fig_cpu_01",
          figureAssetUrl: "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
        },
      },
      {
        id: "eq_1",
        type: "image",
        fileId: "file_eq_1",
        x: 80,
        y: 120,
        width: 280,
        height: 90,
        isDeleted: false,
        customData: {
          semanticId: "eq_1",
          label: "E = mc^2",
          kind: "equation",
        },
      },
    ] as unknown as ExcalidrawElement[];

    const files: BinaryFiles = {
      file_cpu_fig: {
        id: "file_cpu_fig" as BinaryFileData["id"],
        mimeType: "image/png",
        dataURL: "data:image/png;base64,HUGEBASE64PAYLOAD" as DataURL,
        created: 1700000000000,
      },
      file_eq_1: {
        id: "file_eq_1" as BinaryFileData["id"],
        mimeType: "image/svg+xml",
        dataURL: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" as DataURL,
        created: 1700000000000,
      },
    };

    const serialized = serializeBoardToExcalidraw(
      elements,
      { viewBackgroundColor: "#F8FCFF" },
      files,
    );

    expect(serialized.files.file_cpu_fig).toBeUndefined();
    expect(serialized.files.file_eq_1?.mimeType).toBe("image/svg+xml");
    const serializedFig = serialized.elements.find((e) => e.id === "cpu_fig");
    expect(
      (serializedFig?.customData as Record<string, unknown> | undefined)
        ?.figureAssetUrl,
    ).toBe("/api/prep/lectures/cs101/assets/fig_cpu_01.png");

    // Re-hydrating on restore fetches only the missing figure asset URL
    const fetchAsset = vi.fn(async (assetUrl: string) => ({
      mimeType: "image/png",
      dataURL: `data:image/png;base64,REHYDRATED(${assetUrl})`,
    }));
    const rehydrated = await rehydrateFigureFiles(
      serialized.elements,
      serialized.files,
      fetchAsset,
    );

    expect(fetchAsset).toHaveBeenCalledTimes(1);
    expect(fetchAsset).toHaveBeenCalledWith(
      "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
    );
    expect(rehydrated.file_cpu_fig?.dataURL).toContain("REHYDRATED");
    expect(rehydrated.file_eq_1?.mimeType).toBe("image/svg+xml");
  });
});

describe("Phase 3 Sandbox UI in App", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    excalidrawExportsState.enablePrimary = true;
    mockGetSceneElements.mockReturnValue([]);
    mockGetFiles.mockReturnValue({});
    useSystemStore.setState({ health: null, loading: false, error: null });
    usePrepStore.setState({ activeView: "whiteboard", activeLesson: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("persists equation_render_mode via PUT /api/settings, draws beat 1 on Next Beat, and posts valid .excalidraw JSON on Save Board", async () => {
    let sceneElements: ExcalidrawElement[] = [];
    mockUpdateScene.mockImplementation((scene: { elements?: ExcalidrawElement[] }) => {
      if (scene.elements) {
        sceneElements = scene.elements;
      }
    });
    mockGetSceneElements.mockImplementation(() => sceneElements);

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/health" && method === "GET") {
        return new Response(JSON.stringify(validVaultHealth), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/settings" && method === "GET") {
        return new Response(JSON.stringify(baseSettings), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/settings" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as AppSettings;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("/api/boards/") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { elements?: unknown[] };
        return new Response(
          JSON.stringify({
            filename: "os_paging.excalidraw",
            path: "C:\\local-ai\\Memory\\AI-Tutor\\boards\\os_paging.excalidraw",
            element_count: body.elements?.length ?? 0,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    render(createElement(App));

    // Only 1 initial mount fetch (/api/health)
    await waitFor(() => {
      expect(screen.getByTestId("health-pill")).toHaveAttribute("data-status", "online");
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/health", expect.anything());

    // Switch Eq: Unicode -> Eq: SVG and confirm PUT /api/settings
    fireEvent.click(screen.getByRole("button", { name: /^SVG$/i }));
    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([url, init]) => url === "/api/settings" && init?.method === "PUT",
      );
      expect(putCall).toBeDefined();
      const sent = JSON.parse(String(putCall?.[1]?.body ?? "{}")) as AppSettings;
      expect(sent.equation_render_mode).toBe("svg");
    });

    // Switch back to Unicode before stepping OS Paging so test doesn't trigger MathJax SVG import
    fireEvent.click(screen.getByRole("button", { name: /Unicode/i }));

    // Click Next Beat -> draws beat 1 of OS Paging via updateScene
    fireEvent.click(screen.getByRole("button", { name: /Next Beat/i }));
    await waitFor(() => {
      expect(mockUpdateScene).toHaveBeenCalled();
    });
    expect(sceneElements.length).toBeGreaterThan(0);

    // Click Save Board -> posts valid .excalidraw JSON to /api/boards/...
    fireEvent.click(screen.getByRole("button", { name: /Save Board/i }));
    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          typeof url === "string" &&
          url.startsWith("/api/boards/") &&
          init?.method === "POST",
      );
      expect(postCall).toBeDefined();
      const sent = JSON.parse(String(postCall?.[1]?.body ?? "{}")) as {
        type?: string;
        version?: number;
        source?: string;
        elements?: unknown[];
      };
      expect(sent.type).toBe("excalidraw");
      expect(sent.version).toBe(2);
      expect(sent.source).toBe("local-ai-tutor");
      expect(Array.isArray(sent.elements)).toBe(true);
      expect((sent.elements ?? []).length).toBeGreaterThan(0);
    });
  });

  it("ignores stale in-flight applyBeat resolution after Reset and re-enables Next Beat", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(validVaultHealth), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    let resolveBeat!: (value: LayoutApplyResult) => void;
    const pendingBeat = new Promise<LayoutApplyResult>((resolve) => {
      resolveBeat = resolve;
    });
    vi.spyOn(WhiteboardLayoutEngine.prototype, "applyBeat").mockReturnValueOnce(pendingBeat);

    render(createElement(App));

    await waitFor(() => {
      expect(screen.getByTestId("health-pill")).toHaveAttribute("data-status", "online");
    });

    const nextBeatBtn = screen.getByRole("button", { name: /Next Beat/i });
    fireEvent.click(nextBeatBtn);
    expect(nextBeatBtn).toBeDisabled();

    // Reset while applyBeat is still in flight
    fireEvent.click(screen.getByRole("button", { name: /^Reset$/i }));
    expect(nextBeatBtn).not.toBeDisabled();
    expect(nextBeatBtn).toHaveTextContent("Next Beat (0/3)");
    expect(mockUpdateScene).toHaveBeenLastCalledWith({ elements: [] });
    const callsAfterReset = mockUpdateScene.mock.calls.length;

    // Now resolve the stale promise from before Reset
    resolveBeat({
      elements: [
        {
          id: "stale_node",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 100,
          height: 50,
          isDeleted: false,
        } as unknown as ExcalidrawElement,
      ],
      newElements: [],
      filesToAdd: [],
      replaceScene: false,
      branchStack: [],
      activeBranchTitle: null,
      warnings: [],
    });

    // Flush microtasks and confirm stale beat was ignored
    await Promise.resolve();
    await Promise.resolve();

    expect(mockUpdateScene).toHaveBeenCalledTimes(callsAfterReset);
    expect(screen.getByRole("button", { name: /Next Beat/i })).toHaveTextContent(
      "Next Beat (0/3)",
    );
    expect(screen.getByRole("button", { name: /Next Beat/i })).not.toBeDisabled();
  });
});
