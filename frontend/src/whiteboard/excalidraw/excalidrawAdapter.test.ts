import { describe, expect, it, vi } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFiles,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

vi.mock("@excalidraw/excalidraw", () => ({
  serializeAsJSON: vi.fn(
    (
      elements: readonly ExcalidrawElement[],
      appState: Record<string, unknown>,
      files: BinaryFiles,
    ) =>
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        source: "excalidraw-mock",
        elements,
        appState,
        files,
      }),
  ),
  // Simulate Excalidraw restore stripping customData so we verify adapter preserves it.
  restore: vi.fn(
    (data: {
      elements?: ExcalidrawElement[];
      appState?: Record<string, unknown>;
      files?: BinaryFiles;
    }) => ({
      elements: (data.elements ?? []).map((el) => {
        const clone = { ...el } as Record<string, unknown>;
        delete clone.customData;
        return clone;
      }),
      appState: data.appState ?? {},
      files: data.files ?? {},
    }),
  ),
}));

import { createExcalidrawAdapter } from "./excalidrawAdapter";

function makeElement(
  overrides: Partial<ExcalidrawElement> & { id: string },
): ExcalidrawElement {
  return {
    type: "rectangle",
    x: 50,
    y: 50,
    width: 160,
    height: 70,
    isDeleted: false,
    ...overrides,
  } as unknown as ExcalidrawElement;
}

function makeFakeApi(overrides: Partial<ExcalidrawImperativeAPI> = {}) {
  const calls: string[] = [];
  let elements: ExcalidrawElement[] = [];
  const files: BinaryFiles = {};

  const addFiles = vi.fn((incoming: BinaryFileData[]) => {
    calls.push("addFiles");
    for (const file of incoming) {
      files[file.id] = file;
    }
  });
  const updateScene = vi.fn((scene: { elements?: readonly ExcalidrawElement[] }) => {
    calls.push("updateScene");
    if (scene.elements) {
      elements = Array.from(scene.elements);
    }
  });
  const scrollToContent = vi.fn(() => {
    calls.push("scrollToContent");
  });
  const getSceneElements = vi.fn(() => elements);
  const getAppState = vi.fn(() => ({
    scrollX: 0,
    scrollY: 0,
    width: 800,
    height: 600,
    zoom: { value: 1 },
  }));
  const getFiles = vi.fn(() => files);
  const setActiveTool = vi.fn((tool: { type: string }) => {
    calls.push(`setActiveTool:${tool.type}`);
  });

  const api = {
    addFiles,
    updateScene,
    scrollToContent,
    getSceneElements,
    getAppState,
    getFiles,
    setActiveTool,
    ...overrides,
  } as unknown as ExcalidrawImperativeAPI;

  return {
    api,
    calls,
    addFiles,
    updateScene,
    scrollToContent,
    getSceneElements,
    getAppState,
    getFiles,
    setActiveTool,
    setElements(next: ExcalidrawElement[]) {
      elements = next;
    },
  };
}

describe("createExcalidrawAdapter", () => {
  it("render calls addFiles before updateScene when files are present and skips addFiles when empty", () => {
    const mock = makeFakeApi();
    const adapter = createExcalidrawAdapter(mock.api);

    const file: BinaryFileData = {
      id: "eq-svg-1" as BinaryFileData["id"],
      dataURL: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" as DataURL,
      mimeType: "image/svg+xml",
      created: 1,
    };
    const el = makeElement({
      id: "eq_node",
      customData: { semanticId: "eq_node", label: "E=mc^2", kind: "equation" },
    });

    adapter.render(
      { opaque: { elements: [el], files: { [file.id]: file } } },
      [],
    );

    expect(mock.calls).toEqual(["addFiles", "updateScene"]);
    expect(mock.addFiles).toHaveBeenCalledWith([file]);
    expect(mock.updateScene).toHaveBeenCalledWith({ elements: [el] });

    mock.calls.length = 0;
    mock.addFiles.mockClear();
    mock.updateScene.mockClear();

    adapter.render({ opaque: { elements: [el], files: {} } }, []);

    expect(mock.calls).toEqual(["updateScene"]);
    expect(mock.addFiles).not.toHaveBeenCalled();
  });

  it("render scrolls via scrollIfOutsideViewport when newIds matches semanticId, tableId, or element id", () => {
    const mock = makeFakeApi();
    const adapter = createExcalidrawAdapter(mock.api);

    const offscreenNode = makeElement({
      id: "raw_el_1",
      x: 1200,
      y: 100,
      customData: { semanticId: "node_cpu", label: "CPU", kind: "box" },
    });
    const offscreenTableCell = makeElement({
      id: "raw_cell_0_0",
      x: 1400,
      y: 220,
      customData: {
        semanticId: "tbl_page_cell_0_0",
        tableId: "tbl_page",
        label: "VPN",
        kind: "table_cell",
      },
    });
    const offscreenDirect = makeElement({
      id: "direct_el",
      x: 1600,
      y: 300,
    });
    const onscreenNode = makeElement({
      id: "in_view",
      x: 100,
      y: 100,
      customData: { semanticId: "node_in_view", label: "Visible", kind: "box" },
    });

    const elements = [
      offscreenNode,
      offscreenTableCell,
      offscreenDirect,
      onscreenNode,
    ];

    adapter.render({ opaque: { elements, files: {} } }, ["node_cpu"]);
    expect(mock.scrollToContent).toHaveBeenCalledTimes(1);
    expect(mock.scrollToContent).toHaveBeenLastCalledWith([offscreenNode], {
      fitToContent: false,
      animate: true,
    });

    mock.scrollToContent.mockClear();
    adapter.render({ opaque: { elements, files: {} } }, ["tbl_page"]);
    expect(mock.scrollToContent).toHaveBeenCalledTimes(1);
    expect(mock.scrollToContent).toHaveBeenLastCalledWith(
      [offscreenTableCell],
      { fitToContent: false, animate: true },
    );

    mock.scrollToContent.mockClear();
    adapter.render({ opaque: { elements, files: {} } }, ["direct_el"]);
    expect(mock.scrollToContent).toHaveBeenCalledTimes(1);
    expect(mock.scrollToContent).toHaveBeenLastCalledWith([offscreenDirect], {
      fitToContent: false,
      animate: true,
    });

    mock.scrollToContent.mockClear();
    adapter.render({ opaque: { elements, files: {} } }, ["node_in_view"]);
    expect(mock.scrollToContent).not.toHaveBeenCalled();
  });

  it("isEditingText returns true for a child of .excalidraw-textEditorContainer and false for a plain div", () => {
    const mock = makeFakeApi();
    const adapter = createExcalidrawAdapter(mock.api);

    const container = document.createElement("div");
    container.className = "excalidraw-textEditorContainer";
    const child = document.createElement("span");
    const textNode = document.createTextNode("editing");
    child.appendChild(textNode);
    container.appendChild(child);

    const plainDiv = document.createElement("div");

    expect(adapter.isEditingText(child)).toBe(true);
    expect(adapter.isEditingText(textNode)).toBe(true);
    expect(adapter.isEditingText(container)).toBe(true);
    expect(adapter.isEditingText(plainDiv)).toBe(false);
    expect(adapter.isEditingText(null)).toBe(false);
  });

  it("serialize and restore preserve customData, respect excludeDeleted, and return null for null input", () => {
    const mock = makeFakeApi();
    const active = makeElement({
      id: "vpn_box",
      customData: {
        semanticId: "vpn_box",
        label: "Virtual Page Number",
        kind: "box",
      },
    });
    const deleted = makeElement({
      id: "old_box",
      isDeleted: true,
      customData: { semanticId: "old_box", label: "Deleted", kind: "box" },
    });
    mock.setElements([active, deleted]);

    const adapter = createExcalidrawAdapter(mock.api);
    const serialized = adapter.serialize({ excludeDeleted: true });

    expect(serialized.type).toBe("excalidraw");
    expect((serialized.elements as ExcalidrawElement[])).toHaveLength(1);
    expect((serialized.elements as ExcalidrawElement[])[0]?.customData).toEqual({
      semanticId: "vpn_box",
      label: "Virtual Page Number",
      kind: "box",
    });

    const restored = adapter.restore(serialized);
    expect(restored).not.toBeNull();
    expect(restored!.elements).toHaveLength(1);
    expect((restored!.elements[0] as ExcalidrawElement).customData).toEqual({
      semanticId: "vpn_box",
      label: "Virtual Page Number",
      kind: "box",
    });

    expect(adapter.restore(null)).toBeNull();
  });

  it("test_set_drawing_mode_activates_freedraw_and_restores_selection", () => {
    const mock = makeFakeApi();
    const adapter = createExcalidrawAdapter(mock.api);

    adapter.setDrawingMode(true);
    expect(mock.setActiveTool).toHaveBeenCalledWith({ type: "freedraw" });
    expect(mock.updateScene).toHaveBeenCalledWith({
      appState: { viewModeEnabled: false },
    });

    mock.setActiveTool.mockClear();
    mock.updateScene.mockClear();

    adapter.setDrawingMode(false);
    expect(mock.setActiveTool).toHaveBeenCalledWith({ type: "selection" });
    expect(mock.updateScene).not.toHaveBeenCalled();
  });

  it("test_get_student_elements_excludes_tutor_semantic_nodes_and_merges_bound_text", () => {
    const mock = makeFakeApi();
    const tutorNode = makeElement({
      id: "tutor_pt",
      x: 10,
      y: 10,
      customData: { semanticId: "tutor_pt", label: "Page Table", kind: "box" },
    });
    const studentRect = makeElement({
      id: "student_rect_1",
      type: "rectangle",
      x: 100,
      y: 120,
      width: 140,
      height: 60,
    });
    const boundText = makeElement({
      id: "student_text_1",
      type: "text",
      x: 110,
      y: 135,
      width: 80,
      height: 24,
      containerId: "student_rect_1",
      text: "Page 4",
    } as Partial<ExcalidrawElement> & { id: string });
    const studentStroke = makeElement({
      id: "student_draw_1",
      type: "freedraw",
      x: 20,
      y: 30,
      width: 80,
      height: 40,
    });
    const deletedNode = makeElement({
      id: "deleted_student_1",
      isDeleted: true,
    });
    mock.setElements([
      tutorNode,
      studentRect,
      boundText,
      studentStroke,
      deletedNode,
    ]);

    const adapter = createExcalidrawAdapter(mock.api);
    const studentEls = adapter.getStudentElements();

    expect(studentEls).toEqual([
      {
        id: "student_rect_1",
        type: "rectangle",
        text: "Page 4",
        x: 100,
        y: 120,
        width: 140,
        height: 60,
      },
      {
        id: "student_draw_1",
        type: "freedraw",
        text: "",
        x: 20,
        y: 30,
        width: 80,
        height: 40,
      },
    ]);
  });

  it("test_get_student_elements_includes_standalone_student_text_and_ignores_tutor_bound_text", () => {
    const mock = makeFakeApi();
    const tutorNode = makeElement({
      id: "tutor_box",
      customData: { semanticId: "tutor_box", label: "CPU", kind: "box" },
    });
    const tutorBoundText = makeElement({
      id: "tutor_bound_txt",
      type: "text",
      containerId: "tutor_box",
      text: "CPU",
    } as Partial<ExcalidrawElement> & { id: string });
    const standaloneText = makeElement({
      id: "student_label",
      type: "text",
      x: 300,
      y: 220,
      width: 90,
      height: 24,
      containerId: null,
      text: "TLB Hit",
    } as Partial<ExcalidrawElement> & { id: string });
    mock.setElements([tutorNode, tutorBoundText, standaloneText]);

    const adapter = createExcalidrawAdapter(mock.api);
    expect(adapter.getStudentElements()).toEqual([
      {
        id: "student_label",
        type: "text",
        text: "TLB Hit",
        x: 300,
        y: 220,
        width: 90,
        height: 24,
      },
    ]);
  });

  it("test_export_image_caps_dimensions_to_1024_and_returns_null_when_empty", async () => {
    const mock = makeFakeApi();
    const fakeExportToBlob = vi.fn(
      async () => new Blob(["png-bytes"], { type: "image/png" }),
    );
    const drawImage = vi.fn();
    const closeBitmap = vi.fn();
    const decodeImage = vi.fn(async () => ({
      source: { tag: "fake-bitmap" } as unknown as CanvasImageSource,
      width: 2048,
      height: 1024,
      close: closeBitmap,
    }));
    const createCanvas = vi.fn((width: number, height: number) => ({
      width,
      height,
      getContext: () => ({ drawImage }),
      toDataURL: () => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
    }));

    const adapter = createExcalidrawAdapter(mock.api, {
      imageExport: {
        exportToBlob: fakeExportToBlob,
        decodeImage,
        createCanvas,
      },
    });

    // Empty scene -> null
    expect(await adapter.exportImage()).toBeNull();
    expect(fakeExportToBlob).not.toHaveBeenCalled();

    // Only deleted elements -> null
    mock.setElements([makeElement({ id: "gone", isDeleted: true })]);
    expect(await adapter.exportImage()).toBeNull();
    expect(fakeExportToBlob).not.toHaveBeenCalled();

    // Active element -> exports & scales 2048x1024 down to 1024x512, stripping data-URI prefix
    const active = makeElement({ id: "student_box" });
    mock.setElements([active]);

    const exported = await adapter.exportImage();
    expect(fakeExportToBlob).toHaveBeenCalledTimes(1);
    expect(createCanvas).toHaveBeenCalledWith(1024, 512);
    expect(drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      1024,
      512,
    );
    expect(closeBitmap).toHaveBeenCalledTimes(1);
    expect(exported).toEqual({
      pngBase64: "iVBORw0KGgoAAAANSUhEUg==",
      width: 1024,
      height: 512,
    });
    expect(exported!.pngBase64.startsWith("data:")).toBe(false);
  });

  it("test_clear_for_quiz_clears_or_renders_starter", () => {
    const mock = makeFakeApi();
    const adapter = createExcalidrawAdapter(mock.api);

    mock.setElements([makeElement({ id: "existing" })]);
    adapter.clearForQuiz();
    expect(mock.updateScene).toHaveBeenLastCalledWith({ elements: [] });

    const starterEl = makeElement({
      id: "starter_1",
      customData: { semanticId: "starter_1", label: "Starter", kind: "box" },
    });
    mock.updateScene.mockClear();
    adapter.clearForQuiz({ opaque: { elements: [starterEl], files: {} } });
    expect(mock.updateScene).toHaveBeenCalledWith({ elements: [starterEl] });
  });

  it("test_clear_for_quiz_clears_stale_files_and_get_student_elements_ignores_mermaid_and_figure", () => {
    const mock = makeFakeApi();
    const adapter = createExcalidrawAdapter(mock.api);

    const staleFile: BinaryFileData = {
      id: "stale_fig_file" as BinaryFileData["id"],
      dataURL: "data:image/png;base64,AAAA" as DataURL,
      mimeType: "image/png",
      created: 1,
    };
    const mermaidPart = makeElement({
      id: "tcp_seq__box1",
      customData: {
        semanticId: "tcp_seq__box1",
        diagramId: "tcp_seq",
        label: "TCP Handshake",
        kind: "mermaid_part",
      },
    });
    const figureEl = makeElement({
      id: "cpu_fig",
      type: "image",
      customData: {
        semanticId: "cpu_fig",
        label: "CPU Datapath",
        kind: "figure",
        figureId: "fig_cpu_01",
      },
    });
    const studentStroke = makeElement({
      id: "student_ink_1",
      type: "freedraw",
      x: 10,
      y: 20,
      width: 50,
      height: 30,
    });

    adapter.render(
      {
        opaque: {
          elements: [mermaidPart, figureEl, studentStroke],
          files: { [staleFile.id]: staleFile },
        },
      },
      [],
    );

    expect(Object.keys(mock.getFiles())).toEqual(["stale_fig_file"]);
    expect(adapter.getStudentElements().map((e) => e.id)).toEqual(["student_ink_1"]);

    adapter.clearForQuiz();
    expect(Object.keys(mock.getFiles())).toEqual([]);
    expect(mock.updateScene).toHaveBeenLastCalledWith({ elements: [] });
  });
});
