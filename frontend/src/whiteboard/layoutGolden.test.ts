import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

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
        const randSuffix = Math.random().toString(36).slice(2, 10);
        const id =
          !regenerate && typeof s.id === "string"
            ? s.id
            : `gen_${idx}_${randSuffix}`;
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
          label && typeof label.text === "string"
            ? `txt_${idx}_${Math.random().toString(36).slice(2, 10)}`
            : null;

        const { label: _omittedLabel, ...rest } = s;
        const container = {
          ...rest,
          id,
          isDeleted: false,
          seed: Math.floor(Math.random() * 1_000_000),
          version: 1,
          versionNonce: Math.floor(Math.random() * 1_000_000),
          updated: Date.now(),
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
            seed: Math.floor(Math.random() * 1_000_000),
            version: 1,
            versionNonce: Math.floor(Math.random() * 1_000_000),
            updated: Date.now(),
            index: `a${idx}t`,
          } as unknown as ExcalidrawElement;
          out.push(boundText);
        }
      }
      return out as OrderedExcalidrawElement[];
    },
  ),
}));

import { createExcalidrawAdapter } from "./excalidraw/excalidrawAdapter";
import { WhiteboardLayoutEngine } from "./layoutEngine";
import { MOCK_LESSONS, type MockLessonId } from "./mockLessons";

const FIXTURES_DIR = path.resolve(__dirname, "__fixtures__");

const LESSON_FIXTURES: ReadonlyArray<{
  lessonId: MockLessonId;
  fixtureFile: string;
}> = [
  { lessonId: "os_paging", fixtureFile: "golden-paging.json" },
  { lessonId: "avl_rl_rotation", fixtureFile: "golden-avl.json" },
  { lessonId: "risc_pipeline", fixtureFile: "golden-pipeline.json" },
];

const VOLATILE_ELEMENT_KEYS = new Set([
  "seed",
  "version",
  "versionNonce",
  "updated",
  "index",
]);

function hasOwnSemanticId(el: Record<string, unknown>): boolean {
  const cd = el.customData as Record<string, unknown> | undefined;
  return (
    typeof cd?.semanticId === "string" &&
    cd.semanticId.length > 0 &&
    el.id === cd.semanticId
  );
}

export function normalize(
  elements: readonly ExcalidrawElement[],
): Array<Record<string, unknown>> {
  const idMap = new Map<string, string>();
  let ordinal = 0;

  for (const raw of elements) {
    const el = raw as unknown as Record<string, unknown>;
    const id = typeof el.id === "string" ? el.id : "";
    if (!hasOwnSemanticId(el) && id && !idMap.has(id)) {
      idMap.set(id, `e${ordinal}`);
      ordinal += 1;
    }
  }

  const remapId = (id: unknown): unknown =>
    typeof id === "string" ? (idMap.get(id) ?? id) : id;

  return elements.map((raw) => {
    const source = raw as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
      if (VOLATILE_ELEMENT_KEYS.has(key)) {
        continue;
      }
      if (key === "id") {
        out.id = remapId(value);
      } else if (key === "containerId") {
        out.containerId = remapId(value);
      } else if (key === "boundElements" && Array.isArray(value)) {
        out.boundElements = value.map((entry) => {
          if (entry && typeof entry === "object" && "id" in entry) {
            const rec = entry as Record<string, unknown>;
            return { ...rec, id: remapId(rec.id) };
          }
          return entry;
        });
      } else if (
        (key === "startBinding" || key === "endBinding") &&
        value &&
        typeof value === "object"
      ) {
        const binding = value as Record<string, unknown>;
        out[key] = {
          ...binding,
          elementId: remapId(binding.elementId),
        };
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

function normalizeFiles(
  files: Record<string, BinaryFileData>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const key of Object.keys(files).sort()) {
    const entry = files[key] as unknown as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(entry)) {
      if (field === "created") {
        continue;
      }
      cleaned[field] = value;
    }
    out[key] = cleaned;
  }
  return out;
}

interface GoldenSnapshot {
  lessonId: MockLessonId;
  beats: Array<{
    beatId: string;
    replaceScene: boolean;
    branchStack: string[];
    activeBranchTitle: string | null;
    warnings: string[];
    elements: Array<Record<string, unknown>>;
    files: Record<string, Record<string, unknown>>;
  }>;
  archivedScenes: Array<Array<Record<string, unknown>>>;
}

async function runLesson(lessonId: MockLessonId): Promise<GoldenSnapshot> {
  const spec = MOCK_LESSONS[lessonId];
  const engine = new WhiteboardLayoutEngine();
  const beats: GoldenSnapshot["beats"] = [];

  for (const beat of spec.turn.beats) {
    const res = await engine.applyBeat(beat);
    beats.push({
      beatId: beat.beat_id,
      replaceScene: res.replaceScene,
      branchStack: res.branchStack,
      activeBranchTitle: res.activeBranchTitle,
      warnings: res.warnings,
      elements: normalize(engine.getElements()),
      files: normalizeFiles(engine.getFiles()),
    });
  }

  return {
    lessonId,
    beats,
    archivedScenes: engine.getArchivedScenes().map((scene) => normalize(scene)),
  };
}

describe("WhiteboardLayoutEngine golden fixtures", () => {
  for (const { lessonId, fixtureFile } of LESSON_FIXTURES) {
    it(`matches golden fixture for ${lessonId}`, async () => {
      const actual = await runLesson(lessonId);
      const serialized = `${JSON.stringify(actual, null, 2)}\n`;
      const fixturePath = path.join(FIXTURES_DIR, fixtureFile);

      if (process.env.UPDATE_GOLDEN === "1") {
        fs.mkdirSync(FIXTURES_DIR, { recursive: true });
        fs.writeFileSync(fixturePath, serialized, "utf8");
      }

      expect(fs.existsSync(fixturePath)).toBe(true);
      const expected = fs.readFileSync(fixturePath, "utf8").replace(/\r\n/g, "\n");
      expect(serialized).toBe(expected);
    });
  }

  it("test_load_snapshot_preserved_across_scene_render", async () => {
    const engine = new WhiteboardLayoutEngine();

    const freehandEl = {
      id: "student_freedraw_1",
      type: "freedraw",
      x: 40,
      y: 420,
      width: 120,
      height: 60,
      angle: 0,
      strokeColor: "#0C3F83",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      isDeleted: false,
      boundElements: null,
      link: null,
      locked: false,
      points: [
        [0, 0],
        [60, 20],
        [120, 60],
      ],
      pressures: [],
      simulatePressure: true,
      lastCommittedPoint: null,
    } as unknown as ExcalidrawElement;

    const restoredBox = {
      id: "restored_box",
      type: "rectangle",
      x: 80,
      y: 180,
      width: 180,
      height: 68,
      angle: 0,
      strokeColor: "#0C3F83",
      backgroundColor: "#D6E4F3",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: { type: 3 },
      isDeleted: false,
      boundElements: null,
      link: null,
      locked: false,
      customData: {
        semanticId: "restored_box",
        label: "Restored Box",
        kind: "box",
      },
    } as unknown as ExcalidrawElement;

    const restoredFile: BinaryFileData = {
      id: "restored_file_1" as BinaryFileData["id"],
      mimeType: "image/svg+xml",
      dataURL:
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" as BinaryFileData["dataURL"],
      created: 1_700_000_000_000,
    };

    engine.loadSnapshot({
      elements: [freehandEl, restoredBox],
      files: {
        [restoredFile.id]: restoredFile,
      },
    });

    const applyRes = await engine.applyActions([
      {
        type: "add_node",
        id: "new_after_restore",
        kind: "box",
        label: "New After Restore",
        zone: "right",
      },
    ]);

    let renderedElements: ExcalidrawElement[] = [];
    const fakeFiles: BinaryFiles = {};
    const fakeApi = {
      addFiles: vi.fn((incoming: BinaryFileData[]) => {
        for (const f of incoming) {
          fakeFiles[f.id] = f;
        }
      }),
      updateScene: vi.fn((scene: { elements?: readonly ExcalidrawElement[] }) => {
        if (scene.elements) {
          renderedElements = Array.from(scene.elements);
        }
      }),
      getAppState: vi.fn(() => ({
        scrollX: 0,
        scrollY: 0,
        width: 1400,
        height: 900,
        zoom: { value: 1 },
      })),
      scrollToContent: vi.fn(),
      getSceneElements: vi.fn(() => renderedElements),
      getFiles: vi.fn(() => fakeFiles),
    } as unknown as ExcalidrawImperativeAPI;

    const adapter = createExcalidrawAdapter(fakeApi);
    adapter.render(
      engine.getRenderPayload(),
      applyRes.newElements.map((el) => el.id),
    );

    expect(fakeApi.updateScene).toHaveBeenCalledTimes(1);
    expect(fakeApi.addFiles).toHaveBeenCalledTimes(1);
    expect(fakeApi.addFiles).toHaveBeenCalledWith([restoredFile]);
    expect(fakeFiles[restoredFile.id]).toEqual(restoredFile);

    const renderedIds = renderedElements.map((el) => el.id);
    expect(renderedIds).toContain("student_freedraw_1");
    expect(renderedIds).toContain("restored_box");
    expect(renderedIds).toContain("new_after_restore");
    expect(renderedIds.indexOf("student_freedraw_1")).toBeLessThan(
      renderedIds.indexOf("new_after_restore"),
    );
    expect(renderedIds.indexOf("restored_box")).toBeLessThan(
      renderedIds.indexOf("new_after_restore"),
    );

    const renderedFreehand = renderedElements.find(
      (el) => el.id === "student_freedraw_1",
    );
    expect(renderedFreehand?.type).toBe("freedraw");

    // Verify baseSnapshot elements and files survive an open_branch -> close_branch cycle.
    const openRes = await engine.applyActions([
      { type: "open_branch", title: "Side Detour" },
      {
        type: "add_node",
        id: "branch_only_node",
        kind: "box",
        label: "Branch Only",
        zone: "center",
      },
    ]);
    adapter.render(
      engine.getRenderPayload(),
      openRes.newElements.map((el) => el.id),
    );
    expect(renderedElements.map((el) => el.id)).toContain("branch_only_node");
    expect(renderedElements.map((el) => el.id)).not.toContain(
      "student_freedraw_1",
    );

    delete fakeFiles[restoredFile.id];
    const closeRes = await engine.applyActions([{ type: "close_branch" }]);
    adapter.render(
      engine.getRenderPayload(),
      closeRes.newElements.map((el) => el.id),
    );

    const postBranchIds = renderedElements.map((el) => el.id);
    expect(postBranchIds).toContain("student_freedraw_1");
    expect(postBranchIds).toContain("restored_box");
    expect(postBranchIds).toContain("new_after_restore");
    expect(postBranchIds).not.toContain("branch_only_node");
    expect(postBranchIds.indexOf("student_freedraw_1")).toBeLessThan(
      postBranchIds.indexOf("new_after_restore"),
    );
    expect(postBranchIds.indexOf("restored_box")).toBeLessThan(
      postBranchIds.indexOf("new_after_restore"),
    );
    expect(fakeFiles[restoredFile.id]).toEqual(restoredFile);
    expect(fakeApi.addFiles).toHaveBeenCalledTimes(2);
    expect(fakeApi.addFiles).toHaveBeenLastCalledWith([restoredFile]);
  });
});
