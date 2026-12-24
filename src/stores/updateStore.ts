import { create } from "zustand";
import { persist } from "zustand/middleware";
import { installedVersion, latestUpdate, releaseRepository } from "../lib/appUpdates";

export const checkInterval = 24 * 60 * 60 * 1000;

interface UpdateState {
  lastAttempt: number;
  available: string | null;
  skipped: string | null;
  hasResult: boolean;
  checking: boolean;
  manualError: boolean;
  check: (manual?: boolean) => Promise<void>;
  skip: () => void;
}

export const useUpdateStore = create<UpdateState>()(persist((set, get) => ({
  lastAttempt: 0,
  available: null,
  skipped: null,
  hasResult: false,
  checking: false,
  manualError: false,
  check: async (manual = false) => {
    const { checking, lastAttempt } = get();
    const elapsed = Date.now() - lastAttempt;
    if (checking || (!manual && elapsed >= 0 && elapsed < checkInterval)) return;
    set({ checking: true, manualError: false, lastAttempt: Date.now() });
    try {
      const available = await latestUpdate();
      set({ available, hasResult: true });
    } catch {
      set({ manualError: manual, hasResult: false });
    } finally {
      set({ checking: false });
    }
  },
  skip: () => set({ skipped: get().available }),
}), {
  name: `hostdeck-updates:${releaseRepository}:${installedVersion}`,
  partialize: ({ lastAttempt, available, skipped, hasResult }) => ({
    lastAttempt, available, skipped, hasResult,
  }),
}));
