import type { WhiteboardAction } from "../../types/dsl";
import type { WhiteboardLayoutEngine } from "../../whiteboard/layoutEngine";
import type { BoardSync } from "./boardSync";
import { recordCancelledTurnId, type StoreCtx } from "./runtime";
import type { TrackItems } from "./trackItems";
import type { WsClient } from "./wsClient";

export type BeatQueue = ReturnType<typeof createBeatQueue>;
type SnapshotArg = Parameters<WhiteboardLayoutEngine["loadSnapshot"]>[0];

export type BeatQueueDeps = Pick<TrackItems, "pushTrackItem"> &
  Pick<WsClient, "sendWs"> &
  Pick<
    BoardSync,
    | "syncEngineToBoard"
    | "syncBranchState"
    | "applyBranchOpenIdempotent"
    | "applyBranchCloseIdempotent"
  >;

export function createBeatQueue(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "engine" | "audioPlayer">,
  deps: BeatQueueDeps,
) {
  const { set, get, rt, engine, audioPlayer } = ctx;
  const {
    pushTrackItem,
    sendWs,
    syncEngineToBoard,
    syncBranchState,
    applyBranchOpenIdempotent,
    applyBranchCloseIdempotent,
  } = deps;

  const cancelLocalTurn = (recordTurnId = true) => {
    const currentTurnId = get().activeTurnId;
    if (recordTurnId) {
      if (currentTurnId) {
        recordCancelledTurnId(rt, currentTurnId);
      }
      if (rt.lastSeenTurnSeq > 0) {
        rt.minAcceptedTurnSeq = Math.max(
          rt.minAcceptedTurnSeq,
          rt.lastSeenTurnSeq + 1,
        );
      }
    }
    rt.cancelFence += 1;
    rt.workQueue = [];
    rt.wsClosedBranchCountByTurn.clear();
    rt.turnDonePending = null;
    rt.pendingAutoNextBeat = false;
    audioPlayer.stopAll();
    set({ activeTurnId: null, activeBeatId: null });
  };

  const maybeFinishTurn = () => {
    const pending = rt.turnDonePending;
    if (!pending || rt.draining || rt.workQueue.length > 0) {
      return;
    }
    if (pending.turnId !== get().activeTurnId) {
      return;
    }
    rt.turnDonePending = null;
    set({ activeTurnId: null, activeBeatId: null });

    if (pending.objectiveComplete) {
      set({ status: "idle" });
      return;
    }

    const state = get();
    if (
      state.quiz !== null ||
      state.snapshot?.mode === "quiz" ||
      state.snapshot?.mode === "ended" ||
      state.snapshot?.mode === "objective_complete"
    ) {
      set({ status: "idle" });
      return;
    }

    if (state.isPaused) {
      rt.pendingAutoNextBeat = true;
      set({ status: "paused" });
      return;
    }

    if (state.wsConnected) {
      set({ status: "thinking" });
      sendWs({ type: "NEXT_BEAT" });
    } else {
      set({ status: "idle" });
    }
  };

  const drainWorkQueue = async () => {
    if (rt.draining) {
      return;
    }
    rt.draining = true;
    const myDrainId = ++rt.activeDrainId;
    const myFence = rt.cancelFence;

    try {
      while (rt.workQueue.length > 0 && myFence === rt.cancelFence) {
        const item = rt.workQueue.shift()!;
        if (item.turnId && rt.cancelledTurnIds.has(item.turnId)) {
          continue;
        }

        try {
          if (item.kind === "branch_open") {
            await applyBranchOpenIdempotent(item.branch.title);
            continue;
          }

          if (item.kind === "branch_close") {
            const closed = await applyBranchCloseIdempotent(item.branch.title);
            if (closed && item.turnId) {
              rt.wsClosedBranchCountByTurn.set(
                item.turnId,
                (rt.wsClosedBranchCountByTurn.get(item.turnId) ?? 0) + 1,
              );
            }
            continue;
          }

          // Beat execution: filter redundant open_branch/close_branch actions
          // so WS branch events and DSL actions never double-push/pop.
          const { beat, turnId } = item;
          if (turnId !== get().activeTurnId || myFence !== rt.cancelFence) {
            break;
          }

          const filteredActions: WhiteboardAction[] = [];
          const simulatedStack = [...engine.getBranchTitles()];
          let wsCloseCredits = rt.wsClosedBranchCountByTurn.get(turnId) ?? 0;
          let openedBranchTitle: string | null = null;
          let closedBranchTitle: string | null = null;

          for (const action of beat.actions) {
            if (action.type === "open_branch") {
              if (
                simulatedStack.length > 0 &&
                simulatedStack[simulatedStack.length - 1] === action.title
              ) {
                continue;
              }
              simulatedStack.push(action.title);
              openedBranchTitle = action.title;
            } else if (action.type === "close_branch") {
              if (wsCloseCredits > 0) {
                wsCloseCredits -= 1;
                continue;
              }
              if (simulatedStack.length === 0) {
                continue;
              }
              closedBranchTitle = simulatedStack.pop() ?? null;
            }
            filteredActions.push(action);
          }
          rt.wsClosedBranchCountByTurn.delete(turnId);

          const inWhiteboardQuiz =
            get().quiz?.activeItem?.format === "whiteboard_draw";
          if (!inWhiteboardQuiz || filteredActions.length > 0) {
            if (inWhiteboardQuiz && rt.board) {
              const snap = rt.board.restore(
                rt.board.serialize({ excludeDeleted: true }),
              );
              if (snap) {
                engine.loadSnapshot({
                  elements: snap.elements as SnapshotArg["elements"],
                  files: snap.files as SnapshotArg["files"],
                });
              }
            }
            const preSessionId = get().sessionId;
            const preObjIdx = get().snapshot?.current_objective_index;
            const preQuizItemId = get().quiz?.activeItem?.item_id ?? null;
            const preInBranch = engine.getBranchTitles().length > 0;
            const preElements = engine.getElements();
            const preFiles = engine.getFiles();

            const layoutResult = await engine.applyActions(filteredActions);
            if (myFence !== rt.cancelFence || turnId !== get().activeTurnId) {
              if (
                !preInBranch &&
                get().sessionId === preSessionId &&
                get().snapshot?.current_objective_index === preObjIdx &&
                (get().quiz?.activeItem?.item_id ?? null) === preQuizItemId
              ) {
                engine.loadSnapshot({
                  elements: preElements,
                  files: preFiles,
                });
                syncBranchState();
              }
              break;
            }

            syncEngineToBoard(layoutResult.newElements.map((el) => el.id));
            syncBranchState();
          }

          if (openedBranchTitle) {
            pushTrackItem({
              kind: "branch_open",
              text: `Branch: ${openedBranchTitle}`,
              branchTitle: openedBranchTitle,
              inBranch: true,
            });
          }
          if (closedBranchTitle) {
            pushTrackItem({
              kind: "branch_close",
              text: `Returned from ${closedBranchTitle}`,
              branchTitle: closedBranchTitle,
              inBranch: false,
            });
          }

          const inBranch = engine.getBranchTitles().length > 0;
          set({
            activeBeatId: beat.beat_id,
            currentCaption: beat.speech_text,
            status: get().isPaused ? "paused" : "speaking",
          });
          pushTrackItem({
            kind: "beat",
            text: beat.speech_text,
            beatId: beat.beat_id,
            language: get().snapshot?.language,
            inBranch,
          });

          const playResult = await audioPlayer.playBeatSpeech(
            beat.beat_id,
            beat.speech_text,
            beat.pause_ms ?? 0,
            turnId,
          );
          if (myFence !== rt.cancelFence || playResult.aborted) {
            break;
          }
          set({ hasReplayableBeat: audioPlayer.hasReplayableBeat() });
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "Failed to render tutor beat.";
          set({ lastError: message });
        }
      }
    } finally {
      if (rt.activeDrainId === myDrainId) {
        rt.draining = false;
      }
    }

    if (rt.workQueue.length > 0 && !rt.draining) {
      void drainWorkQueue();
      return;
    }

    if (myFence === rt.cancelFence) {
      maybeFinishTurn();
    }
  };

  return { cancelLocalTurn, maybeFinishTurn, drainWorkQueue };
}
