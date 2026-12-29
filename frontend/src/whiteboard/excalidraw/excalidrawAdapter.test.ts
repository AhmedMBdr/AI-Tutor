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

  const api = {
    addFiles,
    updateScene,
    scrollToContent,
    getSceneElements,
    getAppState,
    getFiles,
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
});
