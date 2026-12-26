import { create } from "zustand";
import { fetchHealth } from "../api/system";
import type { HealthResponse } from "../types/system";

interface SystemState {
  health: HealthResponse | null;
  loading: boolean;
  error: string | null;
  refreshHealth: () => Promise<void>;
}

export const useSystemStore = create<SystemState>((set) => ({
  health: null,
  loading: false,
  error: null,
  refreshHealth: async () => {
    set({ loading: true });
    try {
      const health = await fetchHealth();
      set({ health, loading: false, error: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Backend unreachable";
      set({ health: null, loading: false, error: message });
    }
  },
}));
