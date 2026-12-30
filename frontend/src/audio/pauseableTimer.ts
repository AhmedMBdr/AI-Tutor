export interface TimerHandle {
  cancel: () => void;
}

interface ActiveTimer {
  remainingMs: number;
  startedAt: number | null;
  timerId: ReturnType<typeof setTimeout> | null;
  onFire: () => void;
  onCancel?: () => void;
}

export class PauseableTimerPool {
  private paused = false;
  private active = new Set<ActiveTimer>();
  private resumeWaiters = new Set<() => void>();

  isPaused(): boolean { return this.paused; }

  private arm(entry: ActiveTimer): void {
    entry.startedAt = Date.now();
    entry.timerId = setTimeout(() => {
      entry.timerId = null;
      entry.startedAt = null;
      this.active.delete(entry);
      entry.onFire();
    }, Math.max(0, entry.remainingMs));
  }

  schedule(ms: number, onFire: () => void, onCancel?: () => void): TimerHandle {
    const entry: ActiveTimer = {
      remainingMs: Math.max(0, ms),
      startedAt: null,
      timerId: null,
      onFire,
      onCancel,
    };
    this.active.add(entry);
    if (!this.paused) this.arm(entry);
    return {
      cancel: () => {
        if (!this.active.delete(entry)) return;
        if (entry.timerId !== null) clearTimeout(entry.timerId);
        entry.timerId = null;
        entry.startedAt = null;
      },
    };
  }

  sleep(ms: number, isAlive: () => boolean): Promise<boolean> {
    if (!isAlive()) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      this.schedule(ms, () => done(isAlive()), () => done(false));
    });
  }

  waitIfPaused(isAlive: () => boolean): Promise<boolean> {
    if (!isAlive()) return Promise.resolve(false);
    if (!this.paused) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      this.resumeWaiters.add(() => resolve(isAlive()));
    });
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    const now = Date.now();
    for (const entry of this.active) {
      if (entry.timerId !== null) clearTimeout(entry.timerId);
      entry.timerId = null;
      if (entry.startedAt !== null) {
        entry.remainingMs = Math.max(0, entry.remainingMs - (now - entry.startedAt));
        entry.startedAt = null;
      }
    }
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const waiters = Array.from(this.resumeWaiters);
    this.resumeWaiters.clear();
    for (const wake of waiters) wake();
    for (const entry of this.active) {
      if (entry.timerId === null) this.arm(entry);
    }
  }

  cancelAll(): void {
    const entries = Array.from(this.active);
    this.active.clear();
    for (const entry of entries) {
      if (entry.timerId !== null) clearTimeout(entry.timerId);
      entry.timerId = null;
      entry.onCancel?.();
    }
    const waiters = Array.from(this.resumeWaiters);
    this.resumeWaiters.clear();
    for (const wake of waiters) wake();
  }
}
