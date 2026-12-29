import type { LessonTrackItem } from "../../types/session";
import type { StoreCtx } from "./runtime";

export const MAX_TRACK_ITEMS = 80;

export function nowIso(): string {
  return new Date().toISOString();
}

export type TrackItems = ReturnType<typeof createTrackItems>;

export function createTrackItems(ctx: Pick<StoreCtx, "set" | "rt">) {
  const pushTrackItem = (item: Omit<LessonTrackItem, "id" | "timestamp">) => {
    ctx.rt.trackSeq += 1;
    const entry: LessonTrackItem = {
      ...item,
      id: `trk-${ctx.rt.trackSeq}`,
      timestamp: nowIso(),
    };
    ctx.set((state) => {
      const next = [...state.lessonTrack, entry];
      return {
        lessonTrack:
          next.length > MAX_TRACK_ITEMS
            ? next.slice(next.length - MAX_TRACK_ITEMS)
            : next,
      };
    });
  };

  return { pushTrackItem };
}
