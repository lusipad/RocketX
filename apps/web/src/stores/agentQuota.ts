import { create } from 'zustand';
import {
  normalizeQuotaWindow,
  type AgentAccountProfilesSnapshot,
  type ProviderQuotaSnapshot,
} from '../lib/agentQuota';

export interface AgentQuotaState {
  snapshot: AgentAccountProfilesSnapshot | null;
  quotas: ProviderQuotaSnapshot[];
  loading: boolean;
  error: string | null;
  lastPolledAt: number | null;
  retryAfterUntil: number | null;
  setSnapshot: (snapshot: AgentAccountProfilesSnapshot | null) => void;
  setQuotas: (quotas: readonly ProviderQuotaSnapshot[], polledAt?: number) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setRetryAfter: (retryAfterUntil: number | null) => void;
  reset: () => void;
}

const INITIAL_STATE = {
  snapshot: null,
  quotas: [] as ProviderQuotaSnapshot[],
  loading: false,
  error: null,
  lastPolledAt: null,
  retryAfterUntil: null,
};

export const useAgentQuota = create<AgentQuotaState>((set) => ({
  ...INITIAL_STATE,

  setSnapshot: (snapshot) => set({ snapshot }),

  setQuotas: (quotas, polledAt = Date.now()) =>
    set({
      quotas: quotas.map((item) => ({
        ...item,
        windows: item.windows.map((window) => normalizeQuotaWindow(window)),
      })),
      lastPolledAt: Number.isFinite(polledAt) ? polledAt : Date.now(),
    }),

  setLoading: (loading) => set({ loading }),

  setError: (error) => set({ error }),

  setRetryAfter: (retryAfterUntil) =>
    set({
      retryAfterUntil:
        typeof retryAfterUntil === 'number' &&
        Number.isFinite(retryAfterUntil) &&
        retryAfterUntil > 0
          ? retryAfterUntil
          : null,
    }),

  reset: () => set({ ...INITIAL_STATE, quotas: [] }),
}));
