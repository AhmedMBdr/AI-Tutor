import { describe, expect, it, vi } from "vitest";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type { ExcalidrawElement, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn(
    (skeletons: Array<Record<string, unknown>> | null) =>
      (skeletons ?? []).map((el, idx) => ({
        ...el,
        id: typeof el.id === "string" ? el.id : `default_${idx}`,
      })) as unknown as OrderedExcalidrawElement[],
  ),
}));

import type { Beat, WhiteboardAction } from "../types/dsl";
import { DARK_MODE_LOGICAL_PALETTE, getHighlightStyle } from "./themePalette";
import {
  MIN_ELEMENT_GAP,
  WhiteboardLayoutEngine,
  boxesOverlap,
  scrollIfOutsideViewport,
  shouldScrollToElements,
  type BoundingBox,
} from "./layoutEngine";
import { convertSemanticSkeletons, type ConvertElementsFn } from "./semanticElements";

function createDeterministicConvertStub() {
  return vi.fn<ConvertElementsFn>(
    (skeletons: ExcalidrawElementSkeleton[] | null, _opts?: { regenerateIds: boolean }) => {
      if (!skeletons) return [];
      const out: ExcalidrawElement[] = [];
      for (const raw of skeletons) {
        const s = raw as Record<string, unknown>;
        const id = typeof s.id === "string" ? s.id : `gen_${out.length}`;
        const container = {
          ...s,
          id,
          type: s.type,
          x: typeof s.x === "number" ? s.x : 0,
          y: typeof s.y === "number" ? s.y : 0,
          width: typeof s.width === "number" ? s.width : 0,
          height: typeof s.height === "number" ? s.height : 0,
          customData: s.customData,
        } as unknown as ExcalidrawElement;
        out.push(container);

        const label = s.label as { text?: string; fontSize?: number; fontFamily?: number } | undefined;
        if (label && typeof label.text === "string") {
          // Deliberately omit customData on bound text to prove convertSemanticSkeletons propagates it.
          const boundText = {
            id: `${id}_text`,
            type: "text",
            containerId: id,
            text: label.text,
            x: container.x + 4,
            y: container.y + 4,
            width: Math.max(10, container.width - 8),
            height: Math.max(10, container.height - 8),
            fontSize: label.fontSize ?? 16,
            fontFamily: label.fontFamily ?? 2,
          } as unknown as ExcalidrawElement;
          out.push(boundText);
        }
      }
      return out as OrderedExcalidrawElement[];
    },
  );
}

function assertAllNodesNonOverlapping(nodes: ReadonlyArray<{ semanticId: string; bbox: BoundingBox }>) {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      expect(
        boxesOverlap(a.bbox, b.bbox, MIN_ELEMENT_GAP),
        `Expected ${a.semanticId} ${JSON.stringify(a.bbox)} and ${b.semanticId} ${JSON.stringify(b.bbox)} to keep >= ${MIN_ELEMENT_GAP}px gap`,
      ).toBe(false);
    }
  }
}

function edgeMidpoints(b: BoundingBox): Array<{ x: number; y: number }> {
  return [
    { x: b.x + b.width / 2, y: b.y },
    { x: b.x + b.width / 2, y: b.y + b.height },
    { x: b.x, y: b.y + b.height / 2 },
    { x: b.x + b.width, y: b.y + b.height / 2 },
  ];
}

function isOnEdgeMidpoint(pt: { x: number; y: number }, box: BoundingBox): boolean {
  return edgeMidpoints(box).some(
    (m) => Math.abs(m.x - pt.x) < 0.01 && Math.abs(m.y - pt.y) < 0.01,
  );
}

describe("WhiteboardLayoutEngine", () => {
  it("os_paging_layout_non_overlapping_with_table_cells_and_connectors", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine = new WhiteboardLayoutEngine({ convertElements: convertStub });

    const beat1: Beat = {
      beat_id: "b1",
      speech_text: "Let's trace virtual-to-physical address translation with a Page Table.",
      actions: [
        { type: "add_node", id: "hdr", kind: "box", label: "OS Paging Translation", zone: "header" },
        { type: "add_node", id: "va", kind: "box", label: "Virtual Address", content: "VPN=1 | Off=0x20", zone: "left" },
        {
          type: "add_table",
          id: "pt",
          headers: ["VPN", "Frame"],
          rows: [
            ["0", "0x04"],
            ["1", "0x09"],
            ["2", "0x02"],
          ],
          highlight_cells: [[1, 1]],
        },
        { type: "add_node", id: "frame", kind: "box", label: "Physical Frame", content: "0x09 | 0x20", zone: "right" },
        {
          type: "add_node",
          id: "eq_pa",
          kind: "equation",
          label: "Physical Address",
          content: "PA = Frame \\times 2^{12} + Offset",
          zone: "bottom",
        },
      ],
    };

    const beat2: Beat = {
      beat_id: "b2",
      speech_text: "Follow VPN 1 into row 2 of the page table; the offset is copied unchanged.",
      actions: [
        { type: "connect", from_id: "va", to_id: "pt", label: "VPN lookup" },
        { type: "connect", from_id: "pt", to_id: "frame", label: "Frame 0x09" },
        { type: "highlight", ids: ["pt"], style: "focus" },
        { type: "annotate", target_id: "pt", text: "Offset copied unchanged" },
      ],
    };

    await engine.applyBeat(beat1);
    const res2 = await engine.applyBeat(beat2);

    // Every conversion call enforces { regenerateIds: false }
    expect(convertStub).toHaveBeenCalled();
    for (const call of convertStub.mock.calls) {
      expect(call[1]).toEqual({ regenerateIds: false });
    }

    // All top-level semantic nodes (header, va, pt, frame, eq_pa, annotation) must be >= 32px apart
    const nodes = engine.getNodes();
    expect(nodes.map((n) => n.semanticId)).toEqual(
      expect.arrayContaining(["hdr", "va", "pt", "frame", "eq_pa"]),
    );
    expect(nodes.length).toBe(6); // 5 primary nodes + 1 annotation callout
    assertAllNodesNonOverlapping(nodes);

    // Table cells: distinct per-cell customData, header uses tableHeader fill, [1,1] uses focus fill
    const allElements = res2.elements;
    const tableCellContainers = allElements.filter(
      (el) =>
        el.type === "rectangle" &&
        el.customData?.kind === "table_cell" &&
        el.customData?.tableId === "pt",
    );
    expect(tableCellContainers.length).toBe(8); // 2 headers + 3*2 data cells

    const cellSemanticIds = new Set(tableCellContainers.map((el) => el.customData?.semanticId));
    expect(cellSemanticIds.size).toBe(8);

    const headerCells = tableCellContainers.filter((el) => el.customData?.rowIndex === -1);
    expect(headerCells.length).toBe(2);
    for (const h of headerCells) {
      expect(h.backgroundColor).toBe(DARK_MODE_LOGICAL_PALETTE.tableHeader.backgroundColor);
    }

    const highlightedCell = tableCellContainers.find(
      (el) => el.customData?.rowIndex === 1 && el.customData?.colIndex === 1,
    );
    expect(highlightedCell).toBeDefined();
    expect(highlightedCell?.backgroundColor).toBe(getHighlightStyle("focus").backgroundColor);
    expect(highlightedCell?.customData?.label).toContain("Row 2");

    // Bound text elements also inherit customData from their container
    const boundTexts = allElements.filter((el) => el.type === "text" && "containerId" in el && el.containerId);
    expect(boundTexts.length).toBeGreaterThan(0);
    for (const txt of boundTexts) {
      expect(txt.customData?.semanticId).toBeTruthy();
      expect(txt.customData?.kind).toBeTruthy();
    }

    // Connectors start/end on source/target edge midpoints with kind === "connector"
    const connectors = allElements.filter(
      (el) => el.type === "arrow" && el.customData?.kind === "connector",
    );
    const vaPtArrow = connectors.find((el) => el.customData?.label === "VPN lookup");
    const ptFrameArrow = connectors.find((el) => el.customData?.label === "Frame 0x09");
    expect(vaPtArrow).toBeDefined();
    expect(ptFrameArrow).toBeDefined();

    const vaBox = nodes.find((n) => n.semanticId === "va")!.bbox;
    const ptBox = nodes.find((n) => n.semanticId === "pt")!.bbox;
    const frameBox = nodes.find((n) => n.semanticId === "frame")!.bbox;

    for (const [arrow, src, dst] of [
      [vaPtArrow!, vaBox, ptBox],
      [ptFrameArrow!, ptBox, frameBox],
    ] as const) {
      const pts = (arrow as unknown as { points: Array<[number, number]> }).points;
      const startPt = { x: arrow.x + pts[0]![0], y: arrow.y + pts[0]![1] };
      const endPt = { x: arrow.x + pts[pts.length - 1]![0], y: arrow.y + pts[pts.length - 1]![1] };
      expect(isOnEdgeMidpoint(startPt, src)).toBe(true);
      expect(isOnEdgeMidpoint(endPt, dst)).toBe(true);
    }
  });

  it("avl_rl_rotation_replace_simplified_archives_and_clears_active_canvas", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine = new WhiteboardLayoutEngine({ convertElements: convertStub });

    const beat1: Beat = {
      beat_id: "avl_1",
      speech_text: "Node 30 has a right-left imbalance.",
      actions: [
        { type: "add_node", id: "n_30", kind: "ellipse", label: "30 (BF=-2)", zone: "center" },
        { type: "add_node", id: "n_50", kind: "ellipse", label: "50 (BF=+1)", zone: "right" },
        { type: "add_node", id: "n_40", kind: "ellipse", label: "40", zone: "bottom" },
        { type: "connect", from_id: "n_30", to_id: "n_50" },
        { type: "connect", from_id: "n_50", to_id: "n_40" },
        { type: "highlight", ids: ["n_30"], style: "warn" },
      ],
    };

    const res1 = await engine.applyBeat(beat1);
    const preRedrawElementIds = res1.elements.map((e) => e.id);

    const beat2: Beat = {
      beat_id: "avl_2",
      speech_text: "After the RL rotation, 40 becomes the balanced root.",
      actions: [
        {
          type: "replace_simplified",
          actions: [
            { type: "add_node", id: "bal_40", kind: "ellipse", label: "40 (root)", zone: "center" },
            { type: "add_node", id: "bal_30", kind: "ellipse", label: "30", zone: "left" },
            { type: "add_node", id: "bal_50", kind: "ellipse", label: "50", zone: "right" },
            { type: "connect", from_id: "bal_40", to_id: "bal_30" },
            { type: "connect", from_id: "bal_40", to_id: "bal_50" },
          ],
        },
      ],
    };

    const res2 = await engine.applyBeat(beat2);

    expect(res2.replaceScene).toBe(true);
    expect(engine.getArchivedScenes()).toHaveLength(1);
    expect(engine.getArchivedScenes()[0]!.map((e) => e.id)).toEqual(preRedrawElementIds);

    const activeIds = engine.getNodes().map((n) => n.semanticId).sort();
    expect(activeIds).toEqual(["bal_30", "bal_40", "bal_50"]);
    assertAllNodesNonOverlapping(engine.getNodes());
  });

  it("risc_pipeline_open_and_close_branch_restores_main_canvas_verbatim", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine = new WhiteboardLayoutEngine({ convertElements: convertStub });

    const beat1: Beat = {
      beat_id: "pipe_1",
      speech_text: "Here are the 5 RISC pipeline stages with an EX-stage data hazard.",
      actions: [
        { type: "add_node", id: "IF", kind: "box", label: "IF", zone: "header" },
        { type: "add_node", id: "ID", kind: "box", label: "ID", zone: "left" },
        { type: "add_node", id: "EX", kind: "box", label: "EX", zone: "center" },
        { type: "add_node", id: "MEM", kind: "box", label: "MEM", zone: "right" },
        { type: "add_node", id: "WB", kind: "box", label: "WB", zone: "bottom" },
        { type: "highlight", ids: ["EX"], style: "warn" },
      ],
    };

    await engine.applyBeat(beat1);
    const mainElementsSnapshot = structuredClone(engine.getElements());
    const mainNodeIdsSnapshot = engine.getNodes().map((n) => n.semanticId).sort();

    const beat2: Beat = {
      beat_id: "pipe_branch_open",
      speech_text: "Let's open a side-branch to explain Data Forwarding.",
      actions: [
        { type: "open_branch", title: "Data Forwarding" },
        { type: "add_node", id: "fwd_mux", kind: "diamond", label: "Forwarding Mux", zone: "center" },
        { type: "add_node", id: "ex_mem", kind: "box", label: "EX/MEM Latch", zone: "left" },
      ],
    };

    const branchRes = await engine.applyBeat(beat2);
    expect(branchRes.replaceScene).toBe(true);
    expect(branchRes.activeBranchTitle).toBe("Data Forwarding");
    expect(branchRes.branchStack).toEqual(["Data Forwarding"]);
    expect(engine.getBranchTitles()).toEqual(["Data Forwarding"]);

    const branchNodeIds = engine.getNodes().map((n) => n.semanticId).sort();
    expect(branchNodeIds).toEqual(["ex_mem", "fwd_mux"]);
    for (const mainId of mainNodeIdsSnapshot) {
      expect(branchNodeIds).not.toContain(mainId);
    }

    const beat3: Beat = {
      beat_id: "pipe_branch_close",
      speech_text: "Returning to the main 5-stage pipeline.",
      actions: [{ type: "close_branch" }],
    };

    const closeRes = await engine.applyBeat(beat3);
    expect(closeRes.replaceScene).toBe(true);
    expect(closeRes.activeBranchTitle).toBeNull();
    expect(closeRes.branchStack).toEqual([]);
    expect(engine.getNodes().map((n) => n.semanticId).sort()).toEqual(mainNodeIdsSnapshot);
    expect(engine.getElements()).toEqual(mainElementsSnapshot);
  });

  it("auto_flow_unzoned_dense_nodes_never_overlap", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine = new WhiteboardLayoutEngine({ convertElements: convertStub });

    const actions: WhiteboardAction[] = [
      { type: "add_node", id: "u1", kind: "box", label: "Process Control Block" },
      { type: "add_node", id: "u2", kind: "ellipse", label: "Ready Queue" },
      { type: "add_node", id: "u3", kind: "diamond", label: "Time Quantum Expired?" },
      {
        type: "add_node",
        id: "u4",
        kind: "code",
        label: "Scheduler Loop",
        content: "while (ready.size() > 0) {\n  run(ready.pop());\n}",
      },
      { type: "add_node", id: "u5", kind: "note", label: "Context switch costs ~2us" },
      { type: "add_node", id: "u6", kind: "equation", label: "Turnaround", content: "T = T_{comp} - T_{arr}" },
      { type: "add_node", id: "u7", kind: "box", label: "Running State" },
      { type: "add_node", id: "u8", kind: "ellipse", label: "Blocked / I/O Wait" },
      { type: "add_node", id: "u9", kind: "diamond", label: "Interrupt Pending?" },
      { type: "add_node", id: "u10", kind: "note", label: "Preemptive SJF minimizes average wait" },
    ];

    await engine.applyActions(actions);
    const nodes = engine.getNodes();
    expect(nodes).toHaveLength(10);
    assertAllNodesNonOverlapping(nodes);
  });

  it("equation_mode_svg_emits_image_element_and_binary_file", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine = new WhiteboardLayoutEngine({
      equationMode: "svg",
      convertElements: convertStub,
    });

    const result = await engine.applyActions([
      {
        type: "add_node",
        id: "eq_sum",
        kind: "equation",
        label: "Arithmetic Series",
        content: "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
        zone: "bottom",
      },
    ]);

    expect(result.filesToAdd).toHaveLength(1);
    const file = result.filesToAdd[0]!;
    expect(file.mimeType).toBe("image/svg+xml");
    expect(file.dataURL.startsWith("data:image/svg+xml;base64,")).toBe(true);

    const imgEl = result.elements.find((el) => el.id === "eq_sum");
    expect(imgEl).toBeDefined();
    expect(imgEl?.type).toBe("image");
    expect((imgEl as unknown as { fileId?: string }).fileId).toBe(file.id);
    expect(imgEl?.customData).toEqual({
      semanticId: "eq_sum",
      label: "Arithmetic Series",
      kind: "equation",
    });
    expect(engine.getFiles()[file.id]).toEqual(file);
  });

  it("highlight_updates_existing_node_in_place_without_shifting_bbox", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine = new WhiteboardLayoutEngine({ convertElements: convertStub });

    await engine.applyActions([
      { type: "add_node", id: "n1", kind: "box", label: "Cache Line", zone: "center" },
    ]);

    const initialBbox = { ...engine.getNodes()[0]!.bbox };

    const warnRes = await engine.applyActions([
      { type: "highlight", ids: ["n1"], style: "warn" },
    ]);
    const warnEl = warnRes.elements.find((el) => el.id === "n1")!;
    expect(warnEl.strokeColor).toBe(getHighlightStyle("warn").strokeColor);
    expect(warnEl.backgroundColor).toBe(getHighlightStyle("warn").backgroundColor);
    expect(warnEl.strokeWidth).toBe(3);
    expect(engine.getNodes()[0]!.bbox).toEqual(initialBbox);
    expect({ x: warnEl.x, y: warnEl.y, width: warnEl.width, height: warnEl.height }).toEqual(initialBbox);

    const successRes = await engine.applyActions([
      { type: "highlight", ids: ["n1"], style: "success" },
    ]);
    const successEl = successRes.elements.find((el) => el.id === "n1")!;
    expect(successEl.strokeColor).toBe(getHighlightStyle("success").strokeColor);
    expect(successEl.backgroundColor).toBe(getHighlightStyle("success").backgroundColor);
    expect(engine.getNodes()[0]!.bbox).toEqual(initialBbox);
    expect({ x: successEl.x, y: successEl.y, width: successEl.width, height: successEl.height }).toEqual(
      initialBbox,
    );
  });

  it("scroll_if_outside_viewport_only_scrolls_when_clipped", () => {
    const viewportBounds: readonly [number, number, number, number] = [0, 0, 1200, 800];
    const insideEl = {
      id: "in_1",
      type: "rectangle",
      x: 100,
      y: 120,
      width: 240,
      height: 80,
    } as unknown as ExcalidrawElement;
    const clippedRightEl = {
      id: "out_right",
      type: "rectangle",
      x: 1050,
      y: 200,
      width: 220,
      height: 80,
    } as unknown as ExcalidrawElement;
    const clippedBottomEl = {
      id: "out_bottom",
      type: "rectangle",
      x: 100,
      y: 760,
      width: 200,
      height: 90,
    } as unknown as ExcalidrawElement;

    expect(shouldScrollToElements([insideEl], viewportBounds)).toBe(false);
    expect(shouldScrollToElements([clippedRightEl], viewportBounds)).toBe(true);
    expect(shouldScrollToElements([clippedBottomEl], viewportBounds)).toBe(true);

    const scrollToContent = vi.fn();
    const api = {
      getAppState: () =>
        ({
          scrollX: 0,
          scrollY: 0,
          width: 1200,
          height: 800,
          zoom: { value: 1 },
        }) as ReturnType<ExcalidrawImperativeAPI["getAppState"]>,
      scrollToContent,
    } as unknown as Pick<ExcalidrawImperativeAPI, "getAppState" | "scrollToContent">;

    expect(scrollIfOutsideViewport(api, [insideEl])).toBe(false);
    expect(scrollToContent).not.toHaveBeenCalled();

    expect(scrollIfOutsideViewport(api, [clippedRightEl])).toBe(true);
    expect(scrollToContent).toHaveBeenCalledTimes(1);
    expect(scrollToContent).toHaveBeenCalledWith([clippedRightEl], {
      fitToContent: false,
      animate: true,
    });
  });

  it("loadSnapshot reconstructs nodes and avoids overlapping subsequent additions", async () => {
    const convertStub = createDeterministicConvertStub();
    const engine1 = new WhiteboardLayoutEngine({ convertElements: convertStub });
    await engine1.applyActions([
      { type: "add_node", id: "s1", kind: "box", label: "Loaded Node", zone: "center" },
    ]);

    const engine2 = new WhiteboardLayoutEngine({ convertElements: convertStub });
    engine2.loadSnapshot({ elements: engine1.getElements(), files: engine1.getFiles() });
    expect(engine2.getNodes().map((n) => n.semanticId)).toEqual(["s1"]);

    await engine2.applyActions([
      { type: "add_node", id: "s2", kind: "box", label: "New After Load", zone: "center" },
    ]);
    assertAllNodesNonOverlapping(engine2.getNodes());

    const directConverted = convertSemanticSkeletons([
      {
        type: "rectangle",
        id: "direct_1",
        x: 0,
        y: 0,
        width: 100,
        height: 60,
        customData: { semanticId: "direct_1", label: "Direct", kind: "box" },
      },
    ]);
    expect(directConverted[0]?.customData?.semanticId).toBe("direct_1");
  });
});
