import { create } from 'zustand';

/**
 * Account-scoped switches for everything the AI checks on its own:
 * - `enabled` is the master switch; off pauses every proactive check without
 *   forgetting the individual choices, so turning it back on restores them.
 * - Remote radar (ADO / GitHub polling) has its own switch and cadence here.
 * Look Around cadence lives on the Bot's Look Around setting; background
 * awareness and the daily tidy-up live on Butler cognition.
 */
export const RADAR_INTERVAL_CHOICES = [2, 5, 15, 30, 60] as const;
export const DEFAULT_RADAR_INTERVAL_MINUTES = 30;

export interface ProactiveChecksSettings {
  enabled: boolean;
  radar: boolean;
  radarIntervalMinutes: number;
}

export const DEFAULT_PROACTIVE_CHECKS: ProactiveChecksSettings = {
  enabled: false,
  radar: true,
  radarIntervalMinutes: DEFAULT_RADAR_INTERVAL_MINUTES,
};

const STORAGE_PREFIX = 'rcx-proactive-checks-v1:';

function storageKey(scope: string): string {
  return STORAGE_PREFIX + (scope.trim() || 'local-user@local');
}

export function normalizeProactiveChecks(raw: unknown): ProactiveChecksSettings {
  const value = raw && typeof raw === 'object' ? raw as Partial<ProactiveChecksSettings> : {};
  const interval = value.radarIntervalMinutes;
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : DEFAULT_PROACTIVE_CHECKS.enabled,
    radar: typeof value.radar === 'boolean' ? value.radar : DEFAULT_PROACTIVE_CHECKS.radar,
    radarIntervalMinutes: typeof interval === 'number' && (RADAR_INTERVAL_CHOICES as readonly number[]).includes(interval)
      ? interval
      : DEFAULT_PROACTIVE_CHECKS.radarIntervalMinutes,
  };
}

/** Synchronous read for background loops; missing or broken data means defaults. */
export function readProactiveChecks(scope: string): ProactiveChecksSettings {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_PROACTIVE_CHECKS };
  try {
    return normalizeProactiveChecks(JSON.parse(localStorage.getItem(storageKey(scope)) ?? 'null'));
  } catch {
    return { ...DEFAULT_PROACTIVE_CHECKS };
  }
}

function writeProactiveChecks(scope: string, settings: ProactiveChecksSettings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(settings));
  } catch {
    // Storage full or unavailable: the in-memory value still applies this session.
  }
}

interface ProactiveChecksState {
  accountScope: string;
  settings: ProactiveChecksSettings;
  hydrate: (scope: string) => void;
  update: (scope: string, patch: Partial<ProactiveChecksSettings>) => ProactiveChecksSettings;
}

export const useProactiveChecks = create<ProactiveChecksState>((set, get) => ({
  accountScope: '',
  settings: { ...DEFAULT_PROACTIVE_CHECKS },
  hydrate: (scope) => {
    if (get().accountScope === scope) return;
    set({ accountScope: scope, settings: readProactiveChecks(scope) });
  },
  update: (scope, patch) => {
    const next = normalizeProactiveChecks({ ...readProactiveChecks(scope), ...patch });
    writeProactiveChecks(scope, next);
    if (get().accountScope === scope || !get().accountScope) set({ accountScope: scope, settings: next });
    return next;
  },
}));

/** True when the master switch allows proactive checks for this account. */
export function proactiveChecksEnabled(scope: string): boolean {
  return readProactiveChecks(scope).enabled;
}
