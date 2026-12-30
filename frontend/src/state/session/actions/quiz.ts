import type { ClientQuizItem, QuizServerWsMessage, QuizUiState } from "../../../types/quiz";
import type { WhiteboardLayoutEngine } from "../../../whiteboard/layoutEngine";
import type { BeatQueue } from "../beatQueue";
import type { BoardSync } from "../boardSync";
import { recordCancelledTurnId, type StoreCtx } from "../runtime";
import type { WsClient } from "../wsClient";

export type QuizActionDeps = Pick<BeatQueue, "cancelLocalTurn"> &
  Pick<WsClient, "sendWs"> &
  Pick<BoardSync, "serializeCurrentBoard" | "restoreSavedBoard" | "syncEngineToBoard">;

export type QuizSlice = ReturnType<typeof createQuizActions>;
type SnapshotArg = Parameters<WhiteboardLayoutEngine["loadSnapshot"]>[0];
type QuizMsg<T extends QuizServerWsMessage["type"]> = Extract<QuizServerWsMessage, { type: T }>;

const EMPTY_DRAFT = {
  selectedOption: "",
  textAnswer: "",
  submitting: false,
  lastResult: null,
  verbalFallback: null,
} as const;

export function createQuizActions(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "engine" | "audioPlayer">,
  deps: QuizActionDeps,
) {
  const { set, get, rt, engine, audioPlayer } = ctx;
  const { cancelLocalTurn, sendWs, serializeCurrentBoard, restoreSavedBoard, syncEngineToBoard } = deps;

  const patchQuiz = (patch: Partial<QuizUiState>, extra: Record<string, unknown> = {}) =>
    set((s) => (s.quiz ? { ...extra, quiz: { ...s.quiz, ...patch } } : extra));

  const prepareBoardForItem = (item: ClientQuizItem | null) => {
    if (!item || item.format !== "whiteboard_draw") {
      rt.board?.setDrawingMode(false);
      return;
    }
    engine.reset();
    if (item.starter_actions && item.starter_actions.length > 0) {
      const itemId = item.item_id;
      void engine
        .applyActions(item.starter_actions)
        .then(() => {
          if (get().quiz?.activeItem?.item_id === itemId) {
            rt.board?.clearForQuiz(engine.getRenderPayload());
            rt.board?.setDrawingMode(true);
          }
        })
        .catch(() => {
          if (get().quiz?.activeItem?.item_id === itemId) {
            rt.board?.clearForQuiz();
            rt.board?.setDrawingMode(true);
          }
        });
      return;
    }
    rt.board?.clearForQuiz();
    rt.board?.setDrawingMode(true);
  };

  const restoreLessonBoardAfterQuiz = () => {
    rt.board?.setDrawingMode(false);
    const saved = rt.savedLessonBoardBeforeQuiz;
    rt.savedLessonBoardBeforeQuiz = null;
    if (saved) restoreSavedBoard(saved);
  };

  const cancelActiveHintTurn = () => {
    const activeTurnId = get().activeTurnId;
    if (activeTurnId) {
      recordCancelledTurnId(rt, activeTurnId);
    }
    if (activeTurnId !== null || rt.draining || rt.workQueue.length > 0) {
      cancelLocalTurn(false);
    }
  };

  const startQuiz = (formatOverride?: "whiteboard_draw") => {
    if (!get().wsConnected || rt.startingQuiz) return;
    rt.startingQuiz = true;
    cancelLocalTurn(true);
    sendWs({ type: "CANCEL_TURN" });
    if (!rt.savedLessonBoardBeforeQuiz) rt.savedLessonBoardBeforeQuiz = serializeCurrentBoard();
    set({ lastError: null });
    const sent = sendWs({
      type: "START_QUIZ",
      board_scene: rt.savedLessonBoardBeforeQuiz,
      format_override: formatOverride ?? null,
    });
    if (!sent) rt.startingQuiz = false;
  };

  const setQuizSelectedOption = (selectedOption: string) => patchQuiz({ selectedOption });
  const setQuizTextAnswer = (textAnswer: string) => patchQuiz({ textAnswer });

  const submitQuizAnswer = (input?: { selectedOption?: string; textAnswer?: string }) => {
    const quiz = get().quiz;
    const item = quiz?.activeItem;
    if (!quiz || !item) return;
    const selectedOption = input?.selectedOption ?? quiz.selectedOption;
    const textAnswer = input?.textAnswer ?? quiz.textAnswer;
    patchQuiz({ selectedOption, textAnswer, submitting: true, lastResult: null, verbalFallback: null }, { lastError: null, status: "thinking" });
    sendWs({
      type: "SUBMIT_QUIZ",
      item_id: item.item_id,
      selected_option: item.format === "mcq" ? selectedOption : null,
      text_answer: item.format === "short_answer" ? textAnswer : null,
    });
  };

  const submitQuizDrawing = async (): Promise<void> => {
    const item = get().quiz?.activeItem;
    if (!item) return;
    const itemId = item.item_id;
    patchQuiz({ submitting: true, lastResult: null, verbalFallback: null }, { lastError: null, status: "thinking" });
    let exported: { pngBase64: string; width: number; height: number } | null = null;
    if (rt.board) {
      try { exported = await rt.board.exportImage({ maxSidePx: 1024 }); } catch { exported = null; }
    }
    if (get().quiz?.activeItem?.item_id !== itemId) return;
    const studentElements = rt.board ? rt.board.getStudentElements() : [];
    const hasStarterActions = (item.starter_actions?.length ?? 0) > 0;
    if (
      (hasStarterActions && studentElements.length === 0) ||
      (!exported && studentElements.length === 0)
    ) {
      patchQuiz({ submitting: false }, { status: "idle", lastError: "Draw on the whiteboard before submitting." });
      return;
    }
    sendWs({
      type: "SUBMIT_QUIZ",
      item_id: itemId,
      canvas_png_b64: exported?.pngBase64 ?? null,
      student_elements: studentElements,
    });
  };

  const submitVerbalWalkthrough = (walkthroughText: string) => {
    const trimmed = walkthroughText.trim();
    const item = get().quiz?.activeItem;
    if (!trimmed || !item) return;
    patchQuiz({ submitting: true, verbalFallback: null }, { lastError: null, status: "thinking" });
    sendWs({
      type: "SUBMIT_QUIZ",
      item_id: item.item_id,
      verbal_walkthrough: trimmed,
      student_elements: rt.board ? rt.board.getStudentElements() : [],
    });
  };

  const retryQuizItem = () => {
    audioPlayer.stopAll();
    patchQuiz({ ...EMPTY_DRAFT }, { lastError: null });
    sendWs({ type: "RETRY_QUIZ_ITEM" });
  };

  const nextQuizItem = () => {
    audioPlayer.stopAll();
    patchQuiz({ submitting: false, lastResult: null, verbalFallback: null }, { lastError: null });
    sendWs({ type: "NEXT_QUIZ_ITEM" });
  };

  const exitQuiz = () => {
    rt.startingQuiz = false;
    audioPlayer.stopAll();
    restoreLessonBoardAfterQuiz();
    set({ quiz: null, lastError: null, status: "idle" });
    sendWs({ type: "EXIT_QUIZ" });
  };

  const handlers = {
    onQuizStarted: (msg: QuizMsg<"QUIZ_STARTED">) => {
      rt.startingQuiz = false;
      cancelActiveHintTurn();
      const items = msg.items ?? [];
      const currentIndex = Math.max(0, Math.min(msg.current_index ?? 0, Math.max(0, items.length - 1)));
      const activeItem = items[currentIndex] ?? null;
      set({
        lastError: null,
        status: "idle",
        quiz: {
          ...EMPTY_DRAFT,
          objectiveNumber: msg.objective_number,
          items,
          currentIndex,
          activeItem,
          visionAvailable: Boolean(msg.vision_available),
          examAlignmentMode: msg.exam_alignment_mode ?? "none",
          examTitle: msg.exam_title ?? "",
          lessonBoardFilename: msg.lesson_board_filename ?? null,
          passedItemIds: [],
        },
      });
      prepareBoardForItem(activeItem);
    },

    onQuizItemReady: (msg: QuizMsg<"QUIZ_ITEM_READY">) => {
      cancelActiveHintTurn();
      const prev = get().quiz;
      const items = prev ? [...prev.items] : [];
      items[msg.current_index] = msg.item;
      set({
        lastError: null,
        status: "idle",
        quiz: {
          ...EMPTY_DRAFT,
          objectiveNumber: msg.objective_number,
          items,
          currentIndex: msg.current_index,
          activeItem: msg.item,
          visionAvailable: prev?.visionAvailable ?? false,
          examAlignmentMode: prev?.examAlignmentMode ?? "none",
          examTitle: prev?.examTitle ?? "",
          lessonBoardFilename: prev?.lessonBoardFilename ?? null,
          passedItemIds: prev?.passedItemIds ?? [],
        },
      });
      prepareBoardForItem(msg.item);
    },

    onQuizFinishRequested: (msg: QuizMsg<"QUIZ_FINISH_REQUESTED">) => {
      const quiz = get().quiz;
      const item = quiz?.activeItem;
      if (!quiz || !item || quiz.submitting) return;
      if (quiz.verbalFallback && quiz.verbalFallback.itemId === item.item_id) {
        const walkthrough = msg.transcript.trim();
        if (walkthrough) submitVerbalWalkthrough(walkthrough);
        else set({ status: "idle", lastError: "Explain your drawing before submitting." });
        return;
      }
      if (item.format === "whiteboard_draw") void submitQuizDrawing();
      else if (item.format === "mcq") {
        if (quiz.selectedOption.trim()) submitQuizAnswer({ selectedOption: quiz.selectedOption });
        else set({ status: "idle", lastError: "Select an answer option before submitting." });
      } else if (quiz.textAnswer.trim()) submitQuizAnswer({ textAnswer: quiz.textAnswer });
      else set({ status: "idle", lastError: "Enter an answer before submitting." });
    },

    onQuizNeedsVerbalWalkthrough: (msg: QuizMsg<"QUIZ_NEEDS_VERBAL_WALKTHROUGH">) =>
      patchQuiz({ submitting: false, verbalFallback: { itemId: msg.item_id, reason: msg.reason, prompt: msg.prompt } }, { status: "idle" }),

    onQuizResult: (msg: QuizMsg<"QUIZ_RESULT">) => {
      const { type: _type, ...resultPayload } = msg;
      set((s) => {
        if (!s.quiz) return { status: "idle" };
        const passedItemIds = resultPayload.passed && !s.quiz.passedItemIds.includes(resultPayload.item_id)
          ? [...s.quiz.passedItemIds, resultPayload.item_id]
          : s.quiz.passedItemIds;
        return { status: "idle", quiz: { ...s.quiz, submitting: false, verbalFallback: null, lastResult: resultPayload, passedItemIds } };
      });
      if (msg.board_actions.length > 0 && rt.board) {
        const snap = rt.board.restore(rt.board.serialize({ excludeDeleted: true }));
        if (snap) {
          engine.loadSnapshot({
            elements: snap.elements as SnapshotArg["elements"],
            files: snap.files as SnapshotArg["files"],
          });
        }
        void engine.applyActions(msg.board_actions).then((res) => {
          const cur = get().quiz;
          if (cur?.activeItem?.item_id === msg.item_id && cur?.lastResult?.item_id === msg.item_id) {
            syncEngineToBoard(res.newElements.map((el) => el.id));
          }
        });
      }
    },

    onQuizFeedbackAudio: (msg: QuizMsg<"QUIZ_FEEDBACK_AUDIO">) => {
      void audioPlayer.playEphemeralAudio({
        audioB64: msg.audio_b64,
        mediaType: msg.media_type,
        fallbackText: get().quiz?.lastResult?.feedback ?? "",
      });
    },

    onQuizClosed: (_msg: QuizMsg<"QUIZ_CLOSED">) => {
      rt.startingQuiz = false;
      if (get().quiz !== null || rt.savedLessonBoardBeforeQuiz !== null) {
        restoreLessonBoardAfterQuiz();
        set({ quiz: null, status: "idle" });
      }
    },
  };

  return {
    actions: {
      startQuiz, setQuizSelectedOption, setQuizTextAnswer, submitQuizAnswer,
      submitQuizDrawing, submitVerbalWalkthrough, retryQuizItem, nextQuizItem, exitQuiz,
    },
    handlers,
  };
}
