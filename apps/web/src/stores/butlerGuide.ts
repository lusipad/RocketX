import { create } from 'zustand';

/**
 * Account-scoped completion record for the Butler onboarding / guide page.
 * Stored per account so each account sees the guide once on first visit to
 * Butler and can still reopen it anytime from the Butler workspace.
 */
export const BUTLER_GUIDE_STORAGE_PREFIX = 'rcx-butler-guide-v1:';
const DEFAULT_LOCAL_SCOPE = 'local-user@local';

export type ButlerGuideProactiveMode = 'off' | 'low';

export interface ButlerGuideRecord {
  completed: boolean;
  completedAt?: number;
  selectedMode?: ButlerGuideProactiveMode;
}

export const DEFAULT_BUTLER_GUIDE: ButlerGuideRecord = {
  completed: false,
};

export function butlerGuideStorageKey(scope: string): string {
  return BUTLER_GUIDE_STORAGE_PREFIX + (scope.trim() || DEFAULT_LOCAL_SCOPE);
}

export function normalizeButlerGuideRecord(raw: unknown): ButlerGuideRecord {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BUTLER_GUIDE };
  const value = raw as Partial<ButlerGuideRecord>;
  const completed = value.completed === true;
  const completedAt =
    typeof value.completedAt === 'number' && Number.isFinite(value.completedAt) && value.completedAt > 0
      ? Math.floor(value.completedAt)
      : undefined;
  const selectedMode =
    value.selectedMode === 'off' || value.selectedMode === 'low'
      ? value.selectedMode
      : undefined;
  return {
    completed,
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(selectedMode !== undefined ? { selectedMode } : {}),
  };
}

export function readButlerGuide(scope: string): ButlerGuideRecord {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_BUTLER_GUIDE };
  try {
    return normalizeButlerGuideRecord(
      JSON.parse(localStorage.getItem(butlerGuideStorageKey(scope)) ?? 'null'),
    );
  } catch {
    return { ...DEFAULT_BUTLER_GUIDE };
  }
}

export function isButlerGuideCompleted(scope: string): boolean {
  return readButlerGuide(scope).completed;
}

function writeButlerGuide(scope: string, record: ButlerGuideRecord): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(butlerGuideStorageKey(scope), JSON.stringify(record));
  } catch {
    // Storage full or restricted: in-memory state still applies for this session.
  }
}

interface ButlerGuideState {
  accountScope: string;
  record: ButlerGuideRecord;
  hydrate: (scope: string) => void;
  complete: (scope: string, selectedMode?: ButlerGuideProactiveMode) => ButlerGuideRecord;
  reset: (scope: string) => ButlerGuideRecord;
}

export const useButlerGuide = create<ButlerGuideState>((set, get) => ({
  accountScope: '',
  record: { ...DEFAULT_BUTLER_GUIDE },
  hydrate: (scope) => {
    const normalized = scope.trim() || DEFAULT_LOCAL_SCOPE;
    if (get().accountScope === normalized) return;
    set({ accountScope: normalized, record: readButlerGuide(normalized) });
  },
  complete: (scope, selectedMode) => {
    const normalized = scope.trim() || DEFAULT_LOCAL_SCOPE;
    const prev = readButlerGuide(normalized);
    const next: ButlerGuideRecord = {
      completed: true,
      completedAt: Date.now(),
      ...(selectedMode ? { selectedMode } : prev.selectedMode ? { selectedMode: prev.selectedMode } : {}),
    };
    writeButlerGuide(normalized, next);
    if (get().accountScope === normalized || !get().accountScope) {
      set({ accountScope: normalized, record: next });
    }
    return next;
  },
  reset: (scope) => {
    const normalized = scope.trim() || DEFAULT_LOCAL_SCOPE;
    const next: ButlerGuideRecord = { ...DEFAULT_BUTLER_GUIDE };
    writeButlerGuide(normalized, next);
    if (get().accountScope === normalized || !get().accountScope) {
      set({ accountScope: normalized, record: next });
    }
    return next;
  },
}));
