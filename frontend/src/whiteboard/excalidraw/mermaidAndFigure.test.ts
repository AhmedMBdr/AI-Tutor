import { describe, expect, it, vi } from "vitest";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn(
    (
      skeletons: Array<Record<string, unknown>> | null,
      opts?: { regenerateIds?: boolean },
    ) => {
      const out: ExcalidrawElement[] = [];
      let idx = 0;
      for (const s of skeletons ?? []) {
        const regenerate = opts?.regenerateIds !== false;
        const id =
          !regenerate && typeof s.id === "string" ? s.id : `gen_${idx}`;
        idx += 1;

        const label = s.label as
          | {
              text?: string;
              fontSize?: number;
              fontFamily?: number;
              textAlign?: string;
              strokeColor?: string;
            }
          | undefined;
        const boundTextId =
          label && typeof label.text === "string" ? `txt_${id}_${idx}` : null;

        const { label: _omittedLabel, ...rest } = s;
        const container = {
          ...rest,
          id,
          isDeleted: false,
          seed: idx,
          version: 1,
          versionNonce: idx,
          updated: 1,
          index: `a${idx}`,
          boundElements: boundTextId
            ? [{ id: boundTextId, type: "text" }]
            : null,
        } as unknown as ExcalidrawElement;
        out.push(container);

        if (boundTextId && label && typeof label.text === "string") {
          const boundText = {
            id: boundTextId,
            type: "text",
            containerId: id,
            text: label.text,
            x: typeof s.x === "number" ? s.x + 4 : 4,
            y: typeof s.y === "number" ? s.y + 4 : 4,
            width: typeof s.width === "number" ? Math.max(10, s.width - 8) : 10,
            height:
              typeof s.height === "number" ? Math.max(10, s.height - 8) : 10,
            fontSize: label.fontSize ?? 16,
            fontFamily: label.fontFamily ?? 2,
            textAlign: label.textAlign ?? "center",
            strokeColor: label.strokeColor ?? "#050B1C",
            isDeleted: false,
            seed: idx + 1000,
            version: 1,
            versionNonce: idx + 1000,
            updated: 1,
            index: `a${idx}t`,
          } as unknown as ExcalidrawElement;
          out.push(boundText);
        }
      }
      return out as OrderedExcalidrawElement[];
    },
  ),
}));

import { SceneLayoutEngine } from "../layout/engine";
import { getHighlightStyle } from "../themePalette";
import { extractStudentElements } from "./excalidrawAdapter";
import { compileMermaid } from "./mermaidCompiler";
import { sceneToElements } from "./sceneToElements";

const TCP_SEQUENCE = `sequenceDiagram
    Client->>Server: SYN
    Server-->>Client: SYN-ACK
    Client->>Server: ACK`;

const PROCESS_STATE = `stateDiagram-v2
    [*] --> New
    New --> Ready
    Ready --> Running
    Running --> Waiting
    Waiting --> Ready
    Running --> Terminated
    Terminated --> [*]`;

describe("render_mermaid & show_figure adapter-isolated pipeline", () => {
  it("test_renders_sequence_and_state_diagrams_with_semantic_custom_data_and_unique_prefixed_ids", async () => {
    const engine = new SceneLayoutEngine({ compileMermaid });

    const res = await engine.applyActions([
      {
        type: "render_mermaid",
        id: "tcp_seq",
        code: TCP_SEQUENCE,
        label: "TCP 3-Way Handshake",
        zone: "left",
      },
      {
        type: "render_mermaid",
        id: "proc_state",
        code: PROCESS_STATE,
        label: "Process Lifecycle",
        zone: "right",
      },
    ]);

    expect(res.warnings).toEqual([]);
    const { elements } = sceneToElements(res.scene);
    expect(elements.length).toBeGreaterThan(6);

    const tcpEls = elements.filter(
      (el) =>
        (el.customData as Record<string, unknown> | undefined)?.diagramId ===
        "tcp_seq",
    );
    const stateEls = elements.filter(
      (el) =>
        (el.customData as Record<string, unknown> | undefined)?.diagramId ===
        "proc_state",
    );

    expect(tcpEls.length).toBeGreaterThan(2);
    expect(stateEls.length).toBeGreaterThan(2);

    // Native Excalidraw shapes and arrows produced for both diagrams
    expect(tcpEls.some((el) => el.type === "arrow" || el.type === "line")).toBe(true);
    expect(tcpEls.some((el) => el.type === "rectangle")).toBe(true);
    expect(stateEls.some((el) => el.type === "arrow")).toBe(true);
    expect(
      stateEls.some((el) => el.type === "rectangle" || el.type === "ellipse"),
    ).toBe(true);

    // Every single element carries prefixed semanticId, diagramId, label, kind: "mermaid_part"
    const seenIds = new Set<string>();
    for (const el of elements) {
      expect(seenIds.has(el.id)).toBe(false);
      seenIds.add(el.id);

      const cd = el.customData as Record<string, unknown> | undefined;
      expect(cd).toBeDefined();
      expect(cd?.kind).toBe("mermaid_part");
      expect(typeof cd?.diagramId).toBe("string");
      expect(typeof cd?.semanticId).toBe("string");
      expect((cd?.semanticId as string).startsWith(`${cd?.diagramId}__`)).toBe(
        true,
      );
      expect(typeof cd?.label).toBe("string");
    }

    // Phase 6 quiz safety: student element extraction MUST ignore all Mermaid parts
    expect(extractStudentElements(elements)).toEqual([]);
  });

  it("test_malformed_mermaid_falls_back_gracefully_to_labeled_note", async () => {
    const engine = new SceneLayoutEngine({ compileMermaid });

    const res = await engine.applyActions([
      {
        type: "render_mermaid",
        id: "bad_diag",
        code: "notAValidDiagramType\n  --> %%% broken {{{",
        label: "Broken Diagram",
        zone: "center",
      },
    ]);

    expect(res.warnings.length).toBeGreaterThan(0);
    const { elements } = sceneToElements(res.scene);
    expect(elements.length).toBeGreaterThan(0);

    const rect = elements.find((el) => el.type === "rectangle");
    expect(rect).toBeDefined();
    expect((rect?.customData as Record<string, unknown>)?.diagramId).toBe("bad_diag");
    expect((rect?.customData as Record<string, unknown>)?.kind).toBe("mermaid_part");
    expect(extractStudentElements(elements)).toEqual([]);
  });

  it("test_show_figure_preserves_aspect_ratio_and_highlight_adds_frame_rect", async () => {
    const loadFigureImage = vi.fn(async (figureId: string) => {
      if (figureId !== "fig_cpu_01") return null;
      return {
        fileId: "file_fig_cpu_01",
        mime: "image/png",
        dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
        assetUrl: "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
        naturalWidth: 1200,
        naturalHeight: 600,
        created: 1700000000000,
      };
    });

    const engine = new SceneLayoutEngine({ compileMermaid, loadFigureImage });
    const res = await engine.applyActions([
      {
        type: "show_figure",
        id: "cpu_fig",
        figure_id: "fig_cpu_01",
        label: "CPU Datapath",
        zone: "center",
      },
      {
        type: "highlight",
        ids: ["cpu_fig"],
        style: "focus",
      },
      {
        type: "annotate",
        target_id: "cpu_fig",
        text: "ALU",
      },
    ]);

    expect(res.warnings).toEqual([]);
    const { elements, files } = sceneToElements(res.scene);

    // Image element preserves 2:1 aspect ratio
    const imgIdx = elements.findIndex((el) => el.id === "cpu_fig" && el.type === "image");
    expect(imgIdx).toBeGreaterThan(-1);
    const img = elements[imgIdx]!;
    expect(Math.abs(img.width / img.height - 2)).toBeLessThan(0.05);
    expect(img.customData).toEqual({
      semanticId: "cpu_fig",
      label: "CPU Datapath",
      kind: "figure",
      figureId: "fig_cpu_01",
      figureAssetUrl: "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
    });
    expect(files.some((f) => f.id === "file_fig_cpu_01")).toBe(true);

    // Visible colored highlight frame rectangle is prepended behind the image
    const frameIdx = elements.findIndex(
      (el) =>
        el.type === "rectangle" &&
        (el.customData as Record<string, unknown> | undefined)?.semanticId ===
          "cpu_fig" &&
        el.backgroundColor === "transparent",
    );
    expect(frameIdx).toBeGreaterThan(-1);
    expect(frameIdx).toBeLessThan(imgIdx);
    const frame = elements[frameIdx]!;
    expect(frame.x).toBe(img.x - 6);
    expect(frame.y).toBe(img.y - 6);
    expect(frame.width).toBe(img.width + 12);
    expect(frame.height).toBe(img.height + 12);
    expect(frame.strokeColor).toBe(getHighlightStyle("focus").strokeColor);
    expect(frame.strokeWidth).toBe(3);

    // Annotation box + dashed arrow bound to figure
    const annBox = elements.find(
      (el) =>
        el.type === "rectangle" &&
        (el.customData as Record<string, unknown> | undefined)?.kind ===
          "annotation",
    );
    const annArrow = elements.find((el) => el.type === "arrow");
    expect(annBox).toBeDefined();
    expect(annArrow).toBeDefined();

    expect(extractStudentElements(elements)).toEqual([]);
  });

  it("test_load_snapshot_restores_mermaid_and_figure_nodes_for_subsequent_annotate", async () => {
    const loadFigureImage = vi.fn(async () => ({
      fileId: "file_fig_cpu_01",
      mime: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
      assetUrl: "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
      naturalWidth: 800,
      naturalHeight: 400,
      created: 1700000000000,
    }));

    const engine1 = new SceneLayoutEngine({ compileMermaid, loadFigureImage });
    const first = await engine1.applyActions([
      {
        type: "render_mermaid",
        id: "tcp_seq",
        code: TCP_SEQUENCE,
        label: "TCP 3-Way Handshake",
        zone: "left",
      },
      {
        type: "show_figure",
        id: "cpu_fig",
        figure_id: "fig_cpu_01",
        label: "CPU Datapath",
        zone: "right",
      },
    ]);
    const rendered = sceneToElements(first.scene);

    // Round-trip through loadSnapshot on a brand new engine
    const engine2 = new SceneLayoutEngine({ compileMermaid, loadFigureImage });
    engine2.loadSnapshot({
      elements: rendered.elements,
      files: Object.fromEntries(rendered.files.map((f) => [f.id, f])),
    });

    const nodeIds = engine2.getNodes().map((n) => n.semanticId);
    expect(nodeIds).toContain("tcp_seq");
    expect(nodeIds).toContain("cpu_fig");

    const afterAnnotate = await engine2.applyActions([
      { type: "annotate", target_id: "tcp_seq", text: "Handshake completes here" },
      { type: "annotate", target_id: "cpu_fig", text: "Control path" },
    ]);

    expect(afterAnnotate.warnings).toEqual([]);
    expect(afterAnnotate.addedItems.filter((i) => i.type === "annotation")).toHaveLength(2);
    expect(afterAnnotate.addedItems.filter((i) => i.type === "edge")).toHaveLength(2);
  });

  it("test_rehighlighting_restored_highlighted_image_replaces_frame_without_duplicate_ids", async () => {
    const loadFigureImage = vi.fn(async () => ({
      fileId: "file_fig_cpu_01",
      mime: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
      assetUrl: "/api/prep/lectures/cs101/assets/fig_cpu_01.png",
      naturalWidth: 800,
      naturalHeight: 400,
      created: 1700000000000,
    }));

    const engine1 = new SceneLayoutEngine({ compileMermaid, loadFigureImage });
    const first = await engine1.applyActions([
      {
        type: "show_figure",
        id: "cpu_fig",
        figure_id: "fig_cpu_01",
        label: "CPU Datapath",
        zone: "center",
      },
      { type: "highlight", ids: ["cpu_fig"], style: "focus" },
    ]);
    const saved = sceneToElements(first.scene);

    // Restore into a new engine and re-highlight with a different style ("warn")
    const engine2 = new SceneLayoutEngine({ compileMermaid, loadFigureImage });
    engine2.loadSnapshot({
      elements: saved.elements,
      files: Object.fromEntries(saved.files.map((f) => [f.id, f])),
    });
    const rehighlighted = await engine2.applyActions([
      { type: "highlight", ids: ["cpu_fig"], style: "warn" },
    ]);
    const { elements } = sceneToElements(rehighlighted.scene);

    // Every element ID must be unique (no duplicate cpu_fig__hl_frame)
    const ids = elements.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);

    const frames = elements.filter((e) => e.id === "cpu_fig__hl_frame");
    expect(frames).toHaveLength(1);
    expect(frames[0]!.strokeColor).toBe(getHighlightStyle("warn").strokeColor);

    const frameIdx = elements.findIndex((e) => e.id === "cpu_fig__hl_frame");
    const imgIdx = elements.findIndex((e) => e.id === "cpu_fig");
    expect(frameIdx).toBeGreaterThan(-1);
    expect(frameIdx).toBeLessThan(imgIdx);
  });
});
