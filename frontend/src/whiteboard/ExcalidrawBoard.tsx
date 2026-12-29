import { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import {
  convertSemanticSkeletons,
  type SemanticCustomData,
  type SemanticElementSkeleton,
} from "./semanticElements";
import {
  getSelectedSemanticElement,
  hitTestPointer,
  type PointedElement,
} from "./pointerTracker";

export type { SemanticCustomData, SemanticElementSkeleton };

type BoardApi = Pick<ExcalidrawImperativeAPI, "getSceneElements" | "updateScene">;

export function applySemanticElements(
  api: BoardApi,
  skeletons: SemanticElementSkeleton[],
  opts: { replace?: boolean } = {},
): readonly ExcalidrawElement[] {
  const enriched = convertSemanticSkeletons(skeletons);

  const nextElements = opts.replace
    ? enriched
    : [...api.getSceneElements(), ...enriched];

  api.updateScene({ elements: nextElements });
  return enriched;
}

interface ExcalidrawBoardProps {
  onApiReady?: (api: ExcalidrawImperativeAPI) => void;
  onPointerElementChange?: (pointed: PointedElement | null) => void;
  drawingMode?: boolean;
}

function applyDrawingMode(api: ExcalidrawImperativeAPI, enabled: boolean): void {
  if (enabled) {
    api.updateScene({ appState: { viewModeEnabled: false } });
  }
  api.setActiveTool?.({ type: enabled ? "freedraw" : "selection" });
}

function samePointed(a: PointedElement | null, b: PointedElement | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.semanticId === b.semanticId && a.label === b.label && a.kind === b.kind;
}

export function ExcalidrawBoard({
  onApiReady,
  onPointerElementChange,
  drawingMode,
}: ExcalidrawBoardProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const drawingModeRef = useRef<boolean | undefined>(drawingMode);
  drawingModeRef.current = drawingMode;
  const selectedRef = useRef<PointedElement | null>(null);
  const hoveredRef = useRef<PointedElement | null>(null);
  const activeRef = useRef<PointedElement | null>(null);
  const [pointed, setPointed] = useState<PointedElement | null>(null);

  const publishPointed = useCallback(
    (next: PointedElement | null) => {
      if (samePointed(activeRef.current, next)) {
        return;
      }
      activeRef.current = next;
      setPointed(next);
      onPointerElementChange?.(next);
    },
    [onPointerElementChange],
  );

  const handleApi = useCallback(
    (api: ExcalidrawImperativeAPI) => {
      apiRef.current = api;
      if (drawingModeRef.current !== undefined) {
        applyDrawingMode(api, drawingModeRef.current);
      }
      onApiReady?.(api);
    },
    [onApiReady],
  );

  useEffect(() => {
    if (apiRef.current && drawingMode !== undefined) {
      applyDrawingMode(apiRef.current, drawingMode);
    }
  }, [drawingMode]);

  const handlePointerUpdate = useCallback(
    (payload: { pointer: { x: number; y: number } }) => {
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const hit = hitTestPointer(
        payload.pointer.x,
        payload.pointer.y,
        api.getSceneElements(),
      );
      hoveredRef.current = hit;
      // Selection takes precedence while a semantic element is selected.
      publishPointed(selectedRef.current ?? hit);
    },
    [publishPointed],
  );

  const handleChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
      const selected = getSelectedSemanticElement(
        elements,
        appState?.selectedElementIds,
      );
      selectedRef.current = selected;
      if (
        hoveredRef.current &&
        !elements.some(
          (el) =>
            !el.isDeleted &&
            (el.customData as { semanticId?: unknown } | undefined)
              ?.semanticId === hoveredRef.current?.semanticId,
        )
      ) {
        hoveredRef.current = null;
      }
      publishPointed(selected ?? hoveredRef.current);
    },
    [publishPointed],
  );

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <Excalidraw
        theme="dark"
        viewModeEnabled={drawingMode === true ? false : undefined}
        excalidrawAPI={handleApi}
        onPointerUpdate={handlePointerUpdate}
        onChange={handleChange}
        initialData={{
          appState: {
            // Excalidraw's dark theme applies invert(93%) hue-rotate(180deg) to logical light colors.
            viewBackgroundColor: "#F8FCFF",
          },
        }}
      />
      {pointed && (
        <div
          data-testid="pointer-hud"
          style={{
            position: "absolute",
            left: "16px",
            bottom: "16px",
            zIndex: 20,
            pointerEvents: "none",
            display: "inline-flex",
            alignItems: "center",
            gap: "8px",
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "999px",
            padding: "5px 12px",
            fontSize: "12px",
            color: "var(--text-primary)",
            boxShadow: "0 2px 8px rgba(0, 0, 0, 0.35)",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: "8px",
              height: "8px",
              borderRadius: "999px",
              backgroundColor: "var(--accent-main)",
              flexShrink: 0,
            }}
          />
          <span>
            Pointing at: &ldquo;{pointed.label}&rdquo; ({pointed.semanticId})
          </span>
        </div>
      )}
    </div>
  );
}
