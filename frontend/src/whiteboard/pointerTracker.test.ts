import { describe, expect, it, vi } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn(
    (skeletons: Array<Record<string, unknown>> | null) => {
      const out: ExcalidrawElement[] = [];
      for (const s of skeletons ?? []) {
        const id = typeof s.id === "string" ? s.id : `gen_${out.length}`;
        const container = {
          ...s,
          id,
          isDeleted: false,
        } as unknown as ExcalidrawElement;
        out.push(container);
        const label = s.label as { text?: string } | undefined;
        if (label && typeof label.text === "string") {
          out.push({
            id: `${id}_text`,
            type: "text",
            containerId: id,
            text: label.text,
            isDeleted: false,
          } as unknown as ExcalidrawElement);
        }
      }
      return out;
    },
  ),
}));

import { WhiteboardLayoutEngine } from "./layoutEngine";
import {
  estimateBoardTokens,
  getSelectedSemanticElement,
  getVisibleBoardSummary,
  hitTestPointer,
  type PointedElement,
} from "./pointerTracker";

function makeRect(
  overrides: Partial<ExcalidrawElement> & {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    customData?: Record<string, unknown>;
  },
): ExcalidrawElement {
  return {
    type: "rectangle",
    isDeleted: false,
    ...overrides,
  } as unknown as ExcalidrawElement;
}

function makeArrow(
  overrides: Partial<ExcalidrawElement> & {
    id: string;
    x: number;
    y: number;
    points: readonly (readonly [number, number])[];
    customData?: Record<string, unknown>;
  },
): ExcalidrawElement {
  return {
    type: "arrow",
    width: 120,
    height: 0,
    isDeleted: false,
    ...overrides,
  } as unknown as ExcalidrawElement;
}

describe("pointerTracker", () => {
  it("hitTestPointer prefers smallest-area match (table cell over outer box)", () => {
    const outerBox = makeRect({
      id: "outer_container",
      x: 100,
      y: 100,
      width: 400,
      height: 300,
      customData: {
        semanticId: "outer_container",
        label: "Memory Region",
        kind: "box",
      },
    });
    const tableCell = makeRect({
      id: "pt_r1_c0",
      x: 140,
      y: 180,
      width: 110,
      height: 40,
      customData: {
        semanticId: "pt_r1_c0",
        label: "Page Table Row 2 Page",
        kind: "table_cell",
        tableId: "pt",
        rowIndex: 1,
        colIndex: 0,
      },
    });

    const hit = hitTestPointer(170, 195, [outerBox, tableCell]);
    expect(hit).toEqual({
      semanticId: "pt_r1_c0",
      label: "Page Table Row 2 Page",
      kind: "table_cell",
    });
  });

  it("hitTestPointer detects arrow segments within 10px threshold and misses beyond it", () => {
    const arrow = makeArrow({
      id: "edge_va_pt",
      x: 200,
      y: 150,
      points: [
        [0, 0],
        [120, 0],
      ],
      customData: {
        semanticId: "edge_va_pt",
        label: "lookup VPN",
        kind: "connector",
      },
    });

    const nearHit = hitTestPointer(260, 158, [arrow]);
    expect(nearHit).toEqual({
      semanticId: "edge_va_pt",
      label: "lookup VPN",
      kind: "connector",
    });

    const farMiss = hitTestPointer(260, 165, [arrow]);
    expect(farMiss).toBeNull();
  });

  it("hitTestPointer returns null on empty canvas and ignores deleted elements", () => {
    expect(hitTestPointer(50, 50, [])).toBeNull();

    const deletedRect = makeRect({
      id: "deleted_box",
      x: 10,
      y: 10,
      width: 100,
      height: 80,
      isDeleted: true,
      customData: {
        semanticId: "deleted_box",
        label: "Deleted Box",
        kind: "box",
      },
    });

    expect(hitTestPointer(50, 50, [deletedRect])).toBeNull();
  });

  it("getSelectedSemanticElement returns the selected semantic element and ignores deleted ones", () => {
    const active = makeRect({
      id: "node_cpu",
      x: 0,
      y: 0,
      width: 180,
      height: 70,
      customData: {
        semanticId: "node_cpu",
        label: "CPU",
        kind: "box",
      },
    });
    const deleted = makeRect({
      id: "node_old",
      x: 0,
      y: 100,
      width: 180,
      height: 70,
      isDeleted: true,
      customData: {
        semanticId: "node_old",
        label: "Old",
        kind: "box",
      },
    });

    expect(getSelectedSemanticElement([active, deleted], { node_cpu: true })).toEqual({
      semanticId: "node_cpu",
      label: "CPU",
      kind: "box",
    });
    expect(getSelectedSemanticElement([active, deleted], { node_old: true })).toBeNull();
    expect(getSelectedSemanticElement([active, deleted], {})).toBeNull();
  });

  it("getVisibleBoardSummary groups nodes, tables, edges, annotations, excludes deleted, and stays under 300 tokens on a 40-element board", () => {
    const elements: ExcalidrawElement[] = [
      makeRect({
        id: "node_va",
        x: 80,
        y: 80,
        width: 200,
        height: 70,
        customData: { semanticId: "node_va", label: "Virtual Address 0x14", kind: "box" },
      }),
      // Bound text sharing semanticId should be deduplicated
      {
        id: "node_va_text",
        type: "text",
        containerId: "node_va",
        text: "Virtual Address 0x14",
        isDeleted: false,
        customData: { semanticId: "node_va", label: "Virtual Address 0x14", kind: "box" },
      } as unknown as ExcalidrawElement,
      // Deleted node should be excluded
      makeRect({
        id: "node_removed",
        x: 80,
        y: 200,
        width: 200,
        height: 70,
        isDeleted: true,
        customData: { semanticId: "node_removed", label: "Ghost Node", kind: "box" },
      }),
      // Table cells
      makeRect({
        id: "pt_r0_c0",
        x: 400,
        y: 100,
        width: 100,
        height: 36,
        customData: {
          semanticId: "pt_r0_c0",
          label: "0",
          kind: "table_cell",
          tableId: "pt",
          rowIndex: 0,
          colIndex: 0,
        },
      }),
      makeRect({
        id: "pt_r0_c1",
        x: 500,
        y: 100,
        width: 100,
        height: 36,
        customData: {
          semanticId: "pt_r0_c1",
          label: "5",
          kind: "table_cell",
          tableId: "pt",
          rowIndex: 0,
          colIndex: 1,
        },
      }),
      makeArrow({
        id: "edge_va_pt",
        x: 280,
        y: 115,
        points: [
          [0, 0],
          [120, 0],
        ],
        customData: { semanticId: "edge_va_pt", label: "VPN lookup", kind: "connector" },
      }),
      makeRect({
        id: "ann_pt_1",
        x: 620,
        y: 100,
        width: 180,
        height: 60,
        customData: { semanticId: "ann_pt_1", label: "Frame 5 in RAM", kind: "annotation" },
      }),
    ];

    const pointed: PointedElement = {
      semanticId: "pt_r0_c1",
      label: "5",
      kind: "table_cell",
    };

    const summary = getVisibleBoardSummary(elements, { pointed });
    expect(summary).toContain("Virtual Address 0x14");
    expect(summary).not.toContain("Ghost Node");
    expect(summary).toContain("pt");
    expect(summary).toContain("VPN lookup");
    expect(summary).toContain("Frame 5 in RAM");
    expect(summary).toContain('Pointing at: "5" (pt_r0_c1)');
    expect(estimateBoardTokens(summary)).toBeLessThan(300);

    // 40-element board stress test
    const largeBoard: ExcalidrawElement[] = [];
    for (let i = 0; i < 40; i++) {
      largeBoard.push(
        makeRect({
          id: `node_${i}`,
          x: (i % 5) * 240,
          y: Math.floor(i / 5) * 120,
          width: 200,
          height: 80,
          customData: {
            semanticId: `node_${i}`,
            label: `Pipeline Stage Instruction Buffer Entry Number ${i} with Detailed Metadata`,
            kind: i % 4 === 0 ? "annotation" : "box",
          },
        }),
      );
    }

    const largeSummary = getVisibleBoardSummary(largeBoard, { pointed });
    expect(estimateBoardTokens(largeSummary)).toBeLessThan(300);
    expect(largeSummary).toContain('Pointing at: "5" (pt_r0_c1)');
  });

  it("summarizes real WhiteboardLayoutEngine add_table output with Headers, actual cell values, and accurate data row count", async () => {
    const engine = new WhiteboardLayoutEngine();
    const result = await engine.applyActions([
      {
        type: "add_table",
        id: "pt",
        headers: ["VPN", "Frame", "Valid"],
        rows: [
          ["0", "5", "1"],
          ["1", "9", "1"],
        ],
      },
    ]);

    const summary = getVisibleBoardSummary(result.elements);
    expect(summary).not.toContain("Row 0");
    expect(summary).toContain("Table pt (2 rows):");
    expect(summary).toContain("Headers [VPN|Frame|Valid]");
    expect(summary).toContain("Row 1 [0|5|1]");
    expect(summary).toContain("Row 2 [1|9|1]");
    expect(estimateBoardTokens(summary)).toBeLessThan(300);
  });

  it("collapses mermaid_part to diagramId in hitTest, selection, and board summary, and skips highlight_frame", () => {
    const part1 = makeRect({
      id: "diag_flow__r0",
      x: 100,
      y: 100,
      width: 140,
      height: 60,
      customData: {
        semanticId: "diag_flow__r0",
        diagramId: "diag_flow",
        label: "Packet Flow",
        kind: "mermaid_part",
      },
    });
    const part2 = makeRect({
      id: "diag_flow__r1",
      x: 280,
      y: 100,
      width: 140,
      height: 60,
      customData: {
        semanticId: "diag_flow__r1",
        diagramId: "diag_flow",
        label: "Packet Flow",
        kind: "mermaid_part",
      },
    });
    const partArrow = makeArrow({
      id: "diag_flow__a0",
      x: 240,
      y: 130,
      points: [
        [0, 0],
        [40, 0],
      ],
      customData: {
        semanticId: "diag_flow__a0",
        diagramId: "diag_flow",
        label: "Packet Flow",
        kind: "mermaid_part",
      },
    });
    const highlightFrame = makeRect({
      id: "hl_diag_flow",
      x: 110,
      y: 110,
      width: 80,
      height: 40,
      customData: {
        semanticId: "hl_diag_flow",
        label: "Highlight",
        kind: "highlight_frame",
      },
    });
    const elements = [part1, part2, partArrow, highlightFrame];

    // Hit-testing inside both highlightFrame and part1 skips highlight_frame and returns canonical diagramId.
    expect(hitTestPointer(130, 125, elements)).toEqual({
      semanticId: "diag_flow",
      label: "Packet Flow",
      kind: "mermaid_part",
    });

    // Selection resolves mermaid_part to diagramId and ignores highlight_frame.
    expect(getSelectedSemanticElement(elements, { diag_flow__r1: true })).toEqual({
      semanticId: "diag_flow",
      label: "Packet Flow",
      kind: "mermaid_part",
    });
    expect(getSelectedSemanticElement(elements, { hl_diag_flow: true })).toBeNull();

    // Board summary deduplicates all mermaid_part entries into one diagramId and omits highlight_frame.
    const summary = getVisibleBoardSummary(elements);
    expect(summary).toContain("Packet Flow (diag_flow)");
    expect(summary.match(/diag_flow/g)?.length).toBe(1);
    expect(summary).not.toContain("diag_flow__");
    expect(summary).not.toContain("hl_diag_flow");
    expect(summary).not.toContain("Highlight");
  });
});
