import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeAudioSettings } from "../audio/audioSettings";
import {
  VadController,
  type VadControllerCallbacks,
  type VadControllerLike,
} from "../audio/vadController";
import {
  useSessionStore,
  type createSessionStore,
} from "../state/sessionStore";
import type { MicMode, VoiceCaptureSource } from "../types/session";

export type SessionStoreHook = ReturnType<typeof createSessionStore>;

export interface UseVoiceTutorOptions {
  store?: SessionStoreHook;
  createController?: (callbacks: VadControllerCallbacks) => VadControllerLike;
}

export interface VoiceTutorControls {
  micMode: MicMode;
  isVoiceInitializing: boolean;
  activeVoiceCapture: VoiceCaptureSource;
  toggleAutoVad: () => void;
  startPttPress: () => void;
  endPttPress: () => void;
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const el =
    target instanceof Element
      ? target
      : "nodeType" in target &&
          (target as Node).nodeType === 3 &&
          (target as Node).parentElement
        ? (target as Node).parentElement
        : null;
  if (!el) {
    return false;
  }

  const tag = el.tagName?.toUpperCase();
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON" ||
    tag === "A"
  ) {
    return true;
  }

  if ((el as HTMLElement).isContentEditable) {
    return true;
  }

  const contentEditableAttr = el.getAttribute?.("contenteditable");
  if (
    contentEditableAttr === "" ||
    contentEditableAttr?.toLowerCase() === "true"
  ) {
    return true;
  }

  if (
    typeof el.closest === "function" &&
    el.closest(
      "[contenteditable='true'], [contenteditable=''], input, textarea, select, button, a, [role='textbox']",
    )
  ) {
    return true;
  }

  return false;
}

export function useVoiceTutor(
  options: UseVoiceTutorOptions = {},
): VoiceTutorControls {
  const store = options.store ?? useSessionStore;

  const sessionId = store((s) => s.sessionId);
  const sessionMode = store((s) => s.snapshot?.mode ?? null);
  const micMode = store((s) => s.micMode);
  const activeVoiceCapture = store((s) => s.activeVoiceCapture);

  const isSessionActive = Boolean(sessionId) && sessionMode !== "ended";

  const [isVoiceInitializing, setIsVoiceInitializing] = useState(false);
  const [audioSettingsVersion, setAudioSettingsVersion] = useState(0);

  const controllerRef = useRef<VadControllerLike | null>(null);
  const pendingAudioSettingsReloadRef = useRef(false);
  const createControllerRef = useRef(options.createController);
  createControllerRef.current = options.createController;

  const autoVadStartedRef = useRef(false);
  const pttHeldRef = useRef(false);
  const spaceKeyHeldRef = useRef(false);
  const pttPressSeqRef = useRef(0);

  useEffect(() => {
    return subscribeAudioSettings(() => {
      const busy =
        store.getState().activeVoiceCapture !== null ||
        pttHeldRef.current ||
        spaceKeyHeldRef.current ||
        Boolean(controllerRef.current?.isPttActive());
      if (busy) {
        pendingAudioSettingsReloadRef.current = true;
        return;
      }
      setAudioSettingsVersion((v) => v + 1);
    });
  }, [store]);

  useEffect(() => {
    if (
      activeVoiceCapture === null &&
      !pttHeldRef.current &&
      !spaceKeyHeldRef.current &&
      !controllerRef.current?.isPttActive() &&
      pendingAudioSettingsReloadRef.current
    ) {
      pendingAudioSettingsReloadRef.current = false;
      setAudioSettingsVersion((v) => v + 1);
    }
  }, [activeVoiceCapture]);

  useEffect(() => {
    autoVadStartedRef.current = false;
    pttHeldRef.current = false;
    spaceKeyHeldRef.current = false;
    pttPressSeqRef.current += 1;

    if (!isSessionActive) {
      setIsVoiceInitializing(false);
      return;
    }

    let instance: VadControllerLike | null = null;
    const callbacks: VadControllerCallbacks = {
      onBargeInStart: (src) => {
        if (instance && controllerRef.current !== instance) {
          return;
        }
        const state = store.getState();
        if (src === "vad" && state.quiz?.submitting) {
          return;
        }
        if (state.activeVoiceCapture === src) {
          return;
        }
        state.beginVoiceBargeIn(src);
      },
      onSpeechSegment: ({ audioB64 }) => {
        if (instance && controllerRef.current !== instance) {
          return;
        }
        const state = store.getState();
        if (state.quiz?.submitting && state.activeVoiceCapture === null) {
          return;
        }
        pttHeldRef.current = false;
        spaceKeyHeldRef.current = false;
        state.completeVoiceBargeIn(audioB64);
      },
      onCaptureCancelled: () => {
        if (instance && controllerRef.current !== instance) {
          return;
        }
        pttHeldRef.current = false;
        spaceKeyHeldRef.current = false;
        store.getState().cancelVoiceCapture(null);
      },
      onError: (err) => {
        if (instance && controllerRef.current !== instance) {
          return;
        }
        pttHeldRef.current = false;
        spaceKeyHeldRef.current = false;
        setIsVoiceInitializing(false);
        store.getState().setMicMode("off");
        store.getState().cancelVoiceCapture(err.message);
      },
    };

    instance = createControllerRef.current
      ? createControllerRef.current(callbacks)
      : new VadController(callbacks);
    controllerRef.current = instance;

    return () => {
      if (controllerRef.current === instance) {
        controllerRef.current = null;
      }
      autoVadStartedRef.current = false;
      pttHeldRef.current = false;
      spaceKeyHeldRef.current = false;
      pttPressSeqRef.current += 1;
      if (store.getState().activeVoiceCapture !== null) {
        store.getState().cancelVoiceCapture(null);
      }
      void instance.destroy();
    };
  }, [isSessionActive, sessionId, store, audioSettingsVersion]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!isSessionActive || !controller) {
      setIsVoiceInitializing(false);
      return;
    }

    let cancelled = false;
    if (micMode === "auto-vad") {
      autoVadStartedRef.current = true;
      setIsVoiceInitializing(true);
      void Promise.resolve(controller.startAutoVad())
        .then((ok) => {
          if (cancelled || controllerRef.current !== controller) {
            return;
          }
          if (ok === false && store.getState().micMode === "auto-vad") {
            store.getState().setMicMode("off");
          }
        })
        .finally(() => {
          if (!cancelled && controllerRef.current === controller) {
            setIsVoiceInitializing(false);
          }
        });
    } else {
      setIsVoiceInitializing(false);
      if (autoVadStartedRef.current || controller.isAutoVadActive()) {
        autoVadStartedRef.current = false;
        void controller.stopAutoVad();
      }
    }

    return () => {
      cancelled = true;
    };
  }, [isSessionActive, sessionId, micMode, store, audioSettingsVersion]);

  const toggleAutoVad = useCallback(() => {
    if (isVoiceInitializing) {
      return;
    }
    const next: MicMode =
      store.getState().micMode === "auto-vad" ? "off" : "auto-vad";
    store.getState().setMicMode(next);
  }, [isVoiceInitializing, store]);

  const startPttPress = useCallback(() => {
    const controller = controllerRef.current;
    const state = store.getState();
    if (
      !controller ||
      !state.sessionId ||
      state.snapshot?.mode === "ended" ||
      !state.wsConnected ||
      state.quiz?.submitting ||
      pttHeldRef.current
    ) {
      return;
    }
    pttHeldRef.current = true;
    const pressId = ++pttPressSeqRef.current;
    state.beginVoiceBargeIn("ptt");
    void Promise.resolve(controller.startPushToTalk()).then((ok) => {
      if (
        ok === false &&
        pttPressSeqRef.current === pressId &&
        controllerRef.current === controller
      ) {
        pttHeldRef.current = false;
        spaceKeyHeldRef.current = false;
        if (store.getState().activeVoiceCapture === "ptt") {
          store.getState().cancelVoiceCapture(null);
        }
      }
    });
  }, [store]);

  const endPttPress = useCallback(() => {
    const controller = controllerRef.current;
    const wasHeld = pttHeldRef.current || spaceKeyHeldRef.current;
    pttHeldRef.current = false;
    spaceKeyHeldRef.current = false;
    if (!controller) {
      return;
    }
    if (wasHeld || controller.isPttActive()) {
      void controller.stopPushToTalk();
    }
  }, []);

  useEffect(() => {
    if (!isSessionActive) {
      return;
    }

    const isSpaceKey = (ev: KeyboardEvent): boolean =>
      ev.code === "Space" || ev.key === " ";

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (!isSpaceKey(ev)) {
        return;
      }
      if (ev.ctrlKey || ev.altKey || ev.metaKey) {
        return;
      }
      const board = store.getState().board;
      const isEditingTarget = (target: EventTarget | null): boolean =>
        isEditableKeyboardTarget(target) || Boolean(board?.isEditingText(target));

      const activeEl =
        typeof document !== "undefined" ? document.activeElement : null;
      if (
        isEditingTarget(ev.target) ||
        ((ev.target === window ||
          ev.target === document ||
          (typeof document !== "undefined" && ev.target === document.body)) &&
          isEditingTarget(activeEl))
      ) {
        return;
      }

      if (ev.repeat || spaceKeyHeldRef.current || pttHeldRef.current) {
        if (spaceKeyHeldRef.current || pttHeldRef.current) {
          ev.preventDefault();
        }
        return;
      }

      const state = store.getState();
      if (
        !controllerRef.current ||
        !state.sessionId ||
        state.snapshot?.mode === "ended" ||
        !state.wsConnected ||
        state.quiz?.activeItem?.format === "whiteboard_draw"
      ) {
        return;
      }

      ev.preventDefault();
      spaceKeyHeldRef.current = true;
      startPttPress();
    };

    const handleKeyUp = (ev: KeyboardEvent) => {
      if (!isSpaceKey(ev)) {
        return;
      }
      if (!spaceKeyHeldRef.current && !pttHeldRef.current) {
        return;
      }
      ev.preventDefault();
      endPttPress();
    };

    const handleWindowBlur = () => {
      if (
        spaceKeyHeldRef.current ||
        pttHeldRef.current ||
        controllerRef.current?.isPttActive()
      ) {
        endPttPress();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [isSessionActive, store, startPttPress, endPttPress]);

  return {
    micMode,
    isVoiceInitializing,
    activeVoiceCapture,
    toggleAutoVad,
    startPttPress,
    endPttPress,
  };
}
