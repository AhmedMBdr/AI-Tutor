import { describe, expect, it } from "vitest";
import type {
  AddNodeAction,
  AddTableAction,
  AnnotateAction,
  Beat,
  CloseBranchAction,
  ConnectAction,
  HighlightAction,
  HighlightStyle,
  NodeKind,
  OpenBranchAction,
  RenderMermaidAction,
  ReplaceSimplifiedAction,
  ShowFigureAction,
  TutorTurn,
  ZoneName,
} from "./dsl";
import schema from "./tutorTurn.schema.json";

describe("DSL contract with backend tutorTurn.schema.json", () => {
  it("keeps all action, Beat, and TutorTurn keys aligned with Pydantic schema", () => {
    const addNode = {
      type: "add_node",
      id: "n1",
      kind: "box",
      label: "Node",
      content: null,
      zone: "center",
    } satisfies Required<AddNodeAction>;

    const connect = {
      type: "connect",
      from_id: "n1",
      to_id: "n2",
      label: null,
    } satisfies Required<ConnectAction>;

    const addTable = {
      type: "add_table",
      id: "t1",
      headers: ["A"],
      rows: [["1"]],
      highlight_cells: null,
    } satisfies Required<AddTableAction>;

    const highlight = {
      type: "highlight",
      ids: ["n1"],
      style: "focus",
    } satisfies Required<HighlightAction>;

    const annotate = {
      type: "annotate",
      target_id: "n1",
      text: "Note",
    } satisfies Required<AnnotateAction>;

    const renderMermaid = {
      type: "render_mermaid",
      id: "m1",
      code: "graph TD\nA-->B",
      label: null,
      zone: "center",
    } satisfies Required<RenderMermaidAction>;

    const showFigure = {
      type: "show_figure",
      id: "f1",
      figure_id: "fig-001",
      label: null,
      zone: "center",
    } satisfies Required<ShowFigureAction>;

    const replaceSimplified = {
      type: "replace_simplified",
      actions: [addNode],
    } satisfies Required<ReplaceSimplifiedAction>;

    const openBranch = {
      type: "open_branch",
      title: "Branch",
    } satisfies Required<OpenBranchAction>;

    const closeBranch = {
      type: "close_branch",
    } satisfies Required<CloseBranchAction>;

    const beat = {
      beat_id: "b1",
      speech_text: "Hello",
      pause_ms: 600,
      actions: [addNode],
    } satisfies Required<Beat>;

    const tutorTurn = {
      topic: "Trees",
      beats: [beat],
    } satisfies Required<TutorTurn>;

    const defSamples: Record<string, object> = {
      AddNodeAction: addNode,
      ConnectAction: connect,
      AddTableAction: addTable,
      HighlightAction: highlight,
      AnnotateAction: annotate,
      RenderMermaidAction: renderMermaid,
      ShowFigureAction: showFigure,
      ReplaceSimplifiedAction: replaceSimplified,
      OpenBranchAction: openBranch,
      CloseBranchAction: closeBranch,
      Beat: beat,
    };

    expect(Object.keys(schema.$defs).sort()).toEqual(
      Object.keys(defSamples).sort(),
    );

    for (const [name, sample] of Object.entries(defSamples)) {
      const def = schema.$defs[name as keyof typeof schema.$defs];
      expect(Object.keys(sample).sort(), name).toEqual(
        Object.keys(def.properties).sort(),
      );
    }

    expect(Object.keys(tutorTurn).sort(), "TutorTurn").toEqual(
      Object.keys(schema.properties).sort(),
    );
  });

  it("keeps literal union values aligned with schema enums", () => {
    const kinds: Record<NodeKind, true> = {
      box: true,
      ellipse: true,
      diamond: true,
      code: true,
      equation: true,
      note: true,
    };
    const zones: Record<ZoneName, true> = {
      header: true,
      left: true,
      center: true,
      right: true,
      bottom: true,
    };
    const styles: Record<HighlightStyle, true> = {
      focus: true,
      warn: true,
      success: true,
    };

    expect(Object.keys(kinds).sort()).toEqual(
      [...schema.$defs.AddNodeAction.properties.kind.enum].sort(),
    );
    const zoneEnum = schema.$defs.AddNodeAction.properties.zone.anyOf[0].enum ?? [];
    expect(Object.keys(zones).sort()).toEqual([...zoneEnum].sort());
    expect(Object.keys(styles).sort()).toEqual(
      [...schema.$defs.HighlightAction.properties.style.enum].sort(),
    );
  });
});
