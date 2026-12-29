import type { SceneGraph } from "../scene/types";
import type { PlacedNode } from "./engine";
import type { ZoneCursors } from "./zoneGrid";

export interface BranchSnapshot {
  title: string;
  scene: SceneGraph;
  nodes: Map<string, PlacedNode>;
  zoneCursors: ZoneCursors;
  seq: number;
}

export class BranchStack {
  private stack: BranchSnapshot[] = [];

  push(snapshot: BranchSnapshot): void {
    this.stack.push({
      title: snapshot.title,
      scene: structuredClone(snapshot.scene),
      nodes: structuredClone(snapshot.nodes),
      zoneCursors: structuredClone(snapshot.zoneCursors),
      seq: snapshot.seq,
    });
  }

  pop(): BranchSnapshot | undefined {
    return this.stack.pop();
  }

  getTitles(): string[] {
    return this.stack.map((entry) => entry.title);
  }

  clear(): void {
    this.stack = [];
  }
}
