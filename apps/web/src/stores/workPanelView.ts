import { create } from 'zustand';
import { workContextPathKey } from '../lib/workContext';
import type { GitHubWorkRadarSnapshot } from '../platform/desktopCommands';
import type {
  ManualStatusOverride,
  WorkPanelViewMode,
  WorkspaceGitBrief,
} from '../lib/workCardDigest';

const STORAGE_PREFIX = 'rcx-work-panel-v1:';

interface PersistedWorkPanelScopeState {
  viewMode: WorkPanelViewMode | null;
  collapsedGroups: Record<string, boolean>;
  manualOverrides: Record<string, ManualStatusOverride>;
  customSummaries: Record<string, string>;
  dismissedInspectionIds: Record<string, number>;
}

function defaultPersistedState(): PersistedWorkPanelScopeState {
  return {
    viewMode: null,
    collapsedGroups: { history: true },
    manualOverrides: {},
    customSummaries: {},
    dismissedInspectionIds: {},
  };
}

function readScopeStorageKey(scope?: string): string {
  if (scope?.trim()) return `${STORAGE_PREFIX}${scope.trim()}`;
  try {
    const owner = globalThis.localStorage?.getItem('rcx-owner')?.trim();
    return `${STORAGE_PREFIX}${owner || 'default'}`;
  } catch {
    return `${STORAGE_PREFIX}default`;
  }
}

function loadScopeState(scope?: string): PersistedWorkPanelScopeState {
  try {
    const raw = globalThis.localStorage?.getItem(readScopeStorageKey(scope));
    if (!raw) return defaultPersistedState();
    const parsed = JSON.parse(raw) as Partial<PersistedWorkPanelScopeState>;
    return {
      viewMode: parsed.viewMode === 'kanban' || parsed.viewMode === 'list' ? parsed.viewMode : null,
      collapsedGroups:
        parsed.collapsedGroups && typeof parsed.collapsedGroups === 'object'
          ? parsed.collapsedGroups
          : { history: true },
      manualOverrides:
        parsed.manualOverrides && typeof parsed.manualOverrides === 'object'
          ? parsed.manualOverrides
          : {},
      customSummaries:
        parsed.customSummaries && typeof parsed.customSummaries === 'object'
          ? parsed.customSummaries
          : {},
      dismissedInspectionIds:
        parsed.dismissedInspectionIds && typeof parsed.dismissedInspectionIds === 'object'
          ? parsed.dismissedInspectionIds
          : {},
    };
  } catch {
    return defaultPersistedState();
  }
}

function saveScopeState(scope: string, state: PersistedWorkPanelScopeState): void {
  try {
    globalThis.localStorage?.setItem(readScopeStorageKey(scope), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in constrained environments.
  }
}

function currentOwnerScope(): string {
  try {
    return globalThis.localStorage?.getItem('rcx-owner')?.trim() || 'default';
  } catch {
    return 'default';
  }
}

export interface WorkPanelViewState extends PersistedWorkPanelScopeState {
  scope: string;
  gitBriefs: Record<string, WorkspaceGitBrief>;
  githubRadar: GitHubWorkRadarSnapshot | null;
  syncing: boolean;
  lastSyncedAt: number | null;
  focusWorkId: string | null;
  hydrateScope: (scope?: string) => void;
  setViewMode: (viewMode: WorkPanelViewMode) => void;
  toggleGroupCollapsed: (groupKey: string) => void;
  setManualOverride: (cardId: string, override: ManualStatusOverride | null, scopeOverride?: string) => void;
  setCustomSummary: (cardId: string, summary: string | null) => void;
  dismissInspection: (id: string) => void;
  setGitBrief: (brief: WorkspaceGitBrief) => void;
  setGithubRadar: (snapshot: GitHubWorkRadarSnapshot | null) => void;
  setSyncStatus: (patch: { syncing?: boolean; lastSyncedAt?: number | null }) => void;
  setFocusWorkId: (workId: string | null) => void;
}

export const useWorkPanelView = create<WorkPanelViewState>((set, get) => {
  const initialScope = currentOwnerScope();
  const initial = loadScopeState(initialScope);

  const persistCurrent = (next: Partial<PersistedWorkPanelScopeState>, targetScope?: string) => {
    const active = get();
    const scope = targetScope ?? active.scope;
    const merged: PersistedWorkPanelScopeState = {
      viewMode: next.viewMode !== undefined ? next.viewMode : active.viewMode,
      collapsedGroups: next.collapsedGroups ?? active.collapsedGroups,
      manualOverrides: next.manualOverrides ?? active.manualOverrides,
      customSummaries: next.customSummaries ?? active.customSummaries,
      dismissedInspectionIds: next.dismissedInspectionIds ?? active.dismissedInspectionIds,
    };
    saveScopeState(scope, merged);
    set({ ...merged, scope });
  };

  return {
    scope: initialScope,
    ...initial,
    gitBriefs: {},
    githubRadar: null,
    syncing: false,
    lastSyncedAt: null,
    focusWorkId: null,

    hydrateScope: (explicitScope) => {
      const nextScope = explicitScope?.trim() || currentOwnerScope();
      const loaded = loadScopeState(nextScope);
      set({
        scope: nextScope,
        ...loaded,
        gitBriefs: get().scope === nextScope ? get().gitBriefs : {},
        githubRadar: get().scope === nextScope ? get().githubRadar : null,
      });
    },

    setViewMode: (viewMode) => {
      persistCurrent({ viewMode });
    },

    toggleGroupCollapsed: (groupKey) => {
      const current = get().collapsedGroups;
      persistCurrent({
        collapsedGroups: {
          ...current,
          [groupKey]: !current[groupKey],
        },
      });
    },

    setManualOverride: (cardId, override, scopeOverride) => {
      const targetScope = scopeOverride?.trim() || get().scope;
      if (targetScope !== get().scope) {
        const external = loadScopeState(targetScope);
        const nextOverrides = { ...external.manualOverrides };
        if (override) nextOverrides[cardId] = override;
        else delete nextOverrides[cardId];
        saveScopeState(targetScope, { ...external, manualOverrides: nextOverrides });
        return;
      }
      const nextOverrides = { ...get().manualOverrides };
      if (override) nextOverrides[cardId] = override;
      else delete nextOverrides[cardId];
      persistCurrent({ manualOverrides: nextOverrides }, targetScope);
    },

    setCustomSummary: (cardId, summary) => {
      const nextSummaries = { ...get().customSummaries };
      const trimmed = summary?.trim() ?? '';
      if (trimmed) nextSummaries[cardId] = trimmed;
      else delete nextSummaries[cardId];
      persistCurrent({ customSummaries: nextSummaries });
    },

    dismissInspection: (id) => {
      const nextDismissed = { ...get().dismissedInspectionIds, [id]: Date.now() };
      persistCurrent({ dismissedInspectionIds: nextDismissed });
    },

    setGitBrief: (brief) => {
      const key = workContextPathKey(brief.workspaceRoot);
      if (!key) return;
      set((state) => ({
        gitBriefs: {
          ...state.gitBriefs,
          [key]: brief,
        },
      }));
    },

    setGithubRadar: (githubRadar) => set({ githubRadar }),

    setSyncStatus: (patch) => {
      set((state) => ({
        syncing: patch.syncing !== undefined ? patch.syncing : state.syncing,
        lastSyncedAt: patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : state.lastSyncedAt,
      }));
    },

    setFocusWorkId: (focusWorkId) => set({ focusWorkId }),
  };
});
