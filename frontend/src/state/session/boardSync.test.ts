import { describe, expect, it, vi } from "vitest";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn(
    (skeletons: Array<Record<string, unknown>> | null) =>
      (skeletons ?? []).map((el, idx) => ({
        ...el,
        id: typeof el.id === "string" ? el.id : `el_${idx}`,
        x: typeof el.x === "number" ? el.x : 0,
        y: typeof el.y === "number" ? el.y : 0,
        width: typeof el.width === "number" ? el.width : 120,
        height: typeof el.height === "number" ? el.height : 60,
        isDeleted: false,
      })) as unknown as OrderedExcalidrawElement[],
  ),
}));

import type {
  BoardAdapter,
  BoardRenderPayload,
  RestoredBoard,
} from "../../whiteboard/boardAdapter";
import {
  WhiteboardLayoutEngine,
  type SceneGraph,
} from "../../whiteboard/layoutEngine";
import { createBoardSync, createLectureFigureLoader } from "./boardSync";
import { createSessionRuntime } from "./runtime";

function extractPayloadIds(payload: BoardRenderPayload): string[] {
  const scene = payload.opaque as SceneGraph;
  const baseIds = (scene.baseSnapshot?.elements ?? [])
    .map((el) => (el as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === "string");
  const itemIds = scene.items.map((item) => item.id);
  return [...baseIds, ...itemIds];
}

function makeFakeBoardAdapter() {
  const rendered: Array<{ payload: BoardRenderPayload; newIds: readonly string[] }> = [];
  const adapter: BoardAdapter = {
    render: vi.fn((payload, newIds) => {
      rendered.push({ payload, newIds });
    }),
    serialize: vi.fn(() => ({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} })),
    restore: vi.fn((raw): RestoredBoard | null => {
      if (!raw || typeof raw !== "object") return null;
      const rec = raw as Record<string, unknown>;
      return {
        elements: Array.isArray(rec.elements) ? structuredClone(rec.elements) : [],
        appState:
          rec.appState && typeof rec.appState === "object"
            ? structuredClone(rec.appState as Record<string, unknown>)
            : {},
        files:
          rec.files && typeof rec.files === "object"
            ? structuredClone(rec.files as Record<string, unknown>)
            : {},
      };
    }),
    isEditingText: vi.fn(() => false),
    setDrawingMode: vi.fn(),
    exportImage: vi.fn(async () => null),
    getStudentElements: vi.fn(() => []),
    clearForQuiz: vi.fn(),
  };
  return { adapter, rendered };
}

function makeRawScene(id = "tlb"): Record<string, unknown> {
  return {
    type: "excalidraw",
    version: 2,
    source: "local-ai-tutor",
    elements: [
      {
        id,
        type: "rectangle",
        x: 100,
        y: 120,
        width: 180,
        height: 70,
        isDeleted: false,
        customData: { semanticId: id, label: "TLB Cache", kind: "box" },
      },
    ],
    appState: { viewBackgroundColor: "#F8FCFF" },
    files: {},
  };
}

describe("createBoardSync deferred restore & detached serialization", () => {
  it("preserves pendingRestoreScene across syncEngineToBoard while detached and restores on attachBoard", () => {
    const rt = createSessionRuntime();
    const engine = new WhiteboardLayoutEngine();
    const set = vi.fn();
    const sync = createBoardSync(
      { set, rt, engine },
      { pushTrackItem: vi.fn() },
    );

    const rawScene = makeRawScene("tlb_base");
    sync.restoreSavedBoard(rawScene);
    // A sync before board mounts must NOT drop pendingRestoreScene.
    sync.syncEngineToBoard(["some_beat_el"]);

    const { adapter, rendered } = makeFakeBoardAdapter();
    sync.attachBoard(adapter);

    expect(adapter.restore).toHaveBeenCalledWith(rawScene);
    expect(engine.getElements().some((el) => el.id === "tlb_base")).toBe(true);
    expect(rendered).toHaveLength(1);
    expect(extractPayloadIds(rendered[0]!.payload)).toContain("tlb_base");
  });

  it("merges restored base elements with beats that landed in engine while detached", async () => {
    const rt = createSessionRuntime();
    const engine = new WhiteboardLayoutEngine();
    const set = vi.fn();
    const sync = createBoardSync(
      { set, rt, engine },
      { pushTrackItem: vi.fn() },
    );

    sync.restoreSavedBoard(makeRawScene("tlb_base"));

    // Beat arrives before Excalidraw mounts.
    const res = await engine.applyActions([
      {
        type: "add_node",
        id: "vpn_live",
        kind: "box",
        label: "Virtual Page Number",
        zone: "left",
      },
    ]);
    sync.syncEngineToBoard(res.newElements.map((el) => el.id));

    const { adapter, rendered } = makeFakeBoardAdapter();
    sync.attachBoard(adapter);

    const elementIds = engine.getElements().map((el) => el.id);
    expect(elementIds).toContain("tlb_base");
    expect(elementIds).toContain("vpn_live");
    expect(rendered).toHaveLength(1);
    expect(extractPayloadIds(rendered[0]!.payload)).toEqual(
      expect.arrayContaining(["tlb_base", "vpn_live"]),
    );
  });

  it("serializeCurrentBoard returns a deep clone of pendingRestoreScene when detached", () => {
    const rt = createSessionRuntime();
    const engine = new WhiteboardLayoutEngine();
    const set = vi.fn();
    const sync = createBoardSync(
      { set, rt, engine },
      { pushTrackItem: vi.fn() },
    );

    const rawScene = makeRawScene("tlb_saved");
    sync.restoreSavedBoard(rawScene);

    const serialized = sync.serializeCurrentBoard();
    expect(serialized).toEqual(rawScene);
    expect(serialized).not.toBe(rawScene);

    // Mutating the serialized clone must not corrupt pendingRestoreScene.
    (serialized.elements as Array<Record<string, unknown>>).push({ id: "mutated" });
    const serializedAgain = sync.serializeCurrentBoard();
    expect((serializedAgain.elements as Array<{ id: string }>).map((e) => e.id)).toEqual([
      "tlb_saved",
    ]);
  });

  it("clearPendingRestore drops stale pendingRestoreScene so attachBoard does not restore it", () => {
    const rt = createSessionRuntime();
    const engine = new WhiteboardLayoutEngine();
    const set = vi.fn();
    const sync = createBoardSync(
      { set, rt, engine },
      { pushTrackItem: vi.fn() },
    );

    sync.restoreSavedBoard(makeRawScene("stale_node"));
    sync.clearPendingRestore();

    const { adapter } = makeFakeBoardAdapter();
    sync.attachBoard(adapter);

    expect(adapter.restore).not.toHaveBeenCalled();
    expect(engine.getElements()).toHaveLength(0);
  });

  it("catches restore errors during deferred attachBoard, sets lastError, and still renders detached engine elements", async () => {
    const rt = createSessionRuntime();
    const engine = new WhiteboardLayoutEngine();
    const set = vi.fn();
    const sync = createBoardSync(
      { set, rt, engine },
      { pushTrackItem: vi.fn() },
    );

    sync.restoreSavedBoard({ corrupted: true });

    const res = await engine.applyActions([
      {
        type: "add_node",
        id: "live_node_after_corrupt",
        kind: "box",
        label: "Detached Beat Node",
        zone: "left",
      },
    ]);
    sync.syncEngineToBoard(res.newElements.map((el) => el.id));

    const { adapter, rendered } = makeFakeBoardAdapter();
    vi.mocked(adapter.restore).mockImplementation(() => {
      throw new Error("Corrupted .excalidraw handoff scene");
    });

    expect(() => sync.attachBoard(adapter)).not.toThrow();
    expect(set).toHaveBeenCalledWith({
      lastError: "Corrupted .excalidraw handoff scene",
    });
    expect(rendered).toHaveLength(1);
    expect(extractPayloadIds(rendered[0]!.payload)).toContain(
      "live_node_after_corrupt",
    );
  });

  it("createLectureFigureLoader resolves matching lecture_figures and safely returns null when absent", async () => {
    const emptyLoader = createLectureFigureLoader(() => []);
    expect(await emptyLoader("missing_fig")).toBeNull();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
    );

    const loader = createLectureFigureLoader(() => [
      {
        diagram_id: "fig_cpu_01",
        filename: "fig_cpu_01.png",
        asset_url: "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
        caption: "CPU Datapath",
        page_number: 3,
      },
    ]);

    const loaded = await loader("fig_cpu_01");
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
    );
    expect(loaded).not.toBeNull();
    expect(loaded!.fileId).toBe("fig_file_fig_cpu_01");
    expect(loaded!.assetUrl).toBe("/api/prep/lectures/cs101/assets/fig_cpu_01.png");
    expect(loaded!.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    fetchSpy.mockRestore();
  });
});
