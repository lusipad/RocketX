import { create } from 'zustand';
import { isTauriRuntime } from '../lib/client';
import type {
  TokenUsageEngineFilter,
  TokenUsageRange,
  TokenUsageReport,
} from '../lib/tokenUsage';
import { queryButlerTokenUsage } from '../platform/desktopCommands';

interface TokenUsageState {
  report: TokenUsageReport | null;
  loading: boolean;
  error: string | null;
  range: TokenUsageRange;
  engineFilter: TokenUsageEngineFilter;
  lastRefreshedAt: number | null;
  setRange: (range: TokenUsageRange) => void;
  setEngineFilter: (engine: TokenUsageEngineFilter) => void;
  refresh: () => Promise<void>;
  setReportForTests: (report: TokenUsageReport | null) => void;
}

let inFlightPromise: Promise<void> | null = null;
let customFetcherForTests: (() => Promise<TokenUsageReport>) | null = null;

export function setTokenUsageFetcherForTests(
  fetcher: (() => Promise<TokenUsageReport>) | null,
): void {
  customFetcherForTests = fetcher;
}

export const useTokenUsage = create<TokenUsageState>((set) => ({
  report: null,
  loading: false,
  error: null,
  range: '7d',
  engineFilter: 'all',
  lastRefreshedAt: null,

  setRange: (range) => set({ range }),
  setEngineFilter: (engineFilter) => set({ engineFilter }),

  refresh: async () => {
    if (inFlightPromise) return inFlightPromise;
    const fetcher = customFetcherForTests ?? (isTauriRuntime() ? queryButlerTokenUsage : null);
    if (!fetcher) {
      set({
        loading: false,
        error: null,
        lastRefreshedAt: Date.now(),
      });
      return;
    }

    set({ loading: true, error: null });
    inFlightPromise = (async () => {
      try {
        const report = await fetcher();
        set({
          report,
          loading: false,
          error: null,
          lastRefreshedAt: Date.now(),
        });
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        inFlightPromise = null;
      }
    })();

    return inFlightPromise;
  },

  setReportForTests: (report) =>
    set({
      report,
      loading: false,
      error: null,
      lastRefreshedAt: report ? report.generatedAt : null,
    }),
}));
