import { create } from 'zustand';
import { workContextPathKey } from '../lib/workContext';
import type {
  ManualStatusOverride,
  WorkInspectionItem,
  WorkPanelViewMode,
  WorkspaceGitBrief,
} from '../lib/workCardDigest';
import type {
  EpisodicDecisionRecord,
  PreparedWorkBrief,
  TriageAIAnnotation,
  WorkBoardSurface,
} from '../lib/workIntelligence';
import type { WorkCardDelegateRef } from '../lib/workDelegationPrompt';
import type { GitHubWorkRadarSnapshot } from '../platform/desktopCommands';

const STORAGE_PREFIX = 'rcx-work-panel-v1:';
const MAX_EPISODIC_RECORDS = 80;
const MAX_ANNOTATIONS = 100;

interface PersistedWorkPanelScopeState {
  viewMode: WorkPanelViewMode | null;
  collapsedGroups: Record<string, boolean>;
  manualOverrides: Record<string, ManualStatusOverride>;
  customSummaries: Record<string, string>;
  dismissedInspectionIds: Record<string, number>;
  episodicMemory: EpisodicDecisionRecord[];
  triageAnnotations: Record<string, TriageAIAnnotation>;
  intelligenceFingerprint: string | null;
  preparedBriefs: Record<string, PreparedWorkBrief>;
  cardCompletionNotes: Record<string, string>;
}

function defaultPersistedState(): PersistedWorkPanelScopeState {
  return {
    viewMode: null,
    collapsedGroups: { history: true },
    manualOverrides: {},
    customSummaries: {},
    dismissedInspectionIds: {},
    episodicMemory: [],
    triageAnnotations: {},
    intelligenceFingerprint: null,
    preparedBriefs: {},
    cardCompletionNotes: {},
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
      episodicMemory: Array.isArray(parsed.episodicMemory)
        ? parsed.episodicMemory.slice(0, MAX_EPISODIC_RECORDS)
        : [],
      triageAnnotations:
        parsed.triageAnnotations && typeof parsed.triageAnnotations === 'object'
          ? parsed.triageAnnotations
          : {},
      intelligenceFingerprint:
        typeof parsed.intelligenceFingerprint === 'string' ? parsed.intelligenceFingerprint : null,
      preparedBriefs:
        parsed.preparedBriefs && typeof parsed.preparedBriefs === 'object'
          ? parsed.preparedBriefs
          : {},
      cardCompletionNotes:
        parsed.cardCompletionNotes && typeof parsed.cardCompletionNotes === 'object'
          ? parsed.cardCompletionNotes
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
  activeSurface: WorkBoardSurface;
  gitBriefs: Record<string, WorkspaceGitBrief>;
  githubRadar: GitHubWorkRadarSnapshot | null;
  syncing: boolean;
  triageRunning: boolean;
  preInvestigatingCount: number;
  lastSyncedAt: number | null;
  focusWorkId: string | null;
  composerWorkRefs: WorkCardDelegateRef[];
  hydrateScope: (scope?: string) => void;
  setComposerWorkRefs: (refs: WorkCardDelegateRef[]) => void;
  removeComposerWorkRef: (cardId: string) => void;
  clearComposerWorkRefs: () => void;
  setActiveSurface: (surface: WorkBoardSurface) => void;
  setViewMode: (viewMode: WorkPanelViewMode) => void;
  toggleGroupCollapsed: (groupKey: string) => void;
  setManualOverride: (cardId: string, override: ManualStatusOverride | null, scopeOverride?: string) => void;
  setCustomSummary: (cardId: string, summary: string | null) => void;
  recordEpisodicDecision: (
    decision: Omit<EpisodicDecisionRecord, 'id' | 'createdAt'> & {
      id?: string;
      createdAt?: number;
    },
    scopeOverride?: string,
  ) => EpisodicDecisionRecord;
  setTriageAnnotations: (
    annotations: Record<string, TriageAIAnnotation>,
    fingerprint?: string | null,
    scopeOverride?: string,
  ) => void;
  setPreparedBrief: (cardId: string, brief: PreparedWorkBrief | null, scopeOverride?: string) => void;
  dismissPreparedBrief: (cardId: string) => void;
  setCardCompletionNote: (cardId: string, note: string | null, scopeOverride?: string) => void;
  setTriageRunning: (running: boolean) => void;
  setPreInvestigatingCount: (count: number) => void;
  dismissInspection: (id: string, item?: WorkInspectionItem) => void;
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
    const scope = targetScope?.trim() || active.scope;
    const rawOwner = (() => {
      try {
        return globalThis.localStorage?.getItem('rcx-owner')?.trim() || null;
      } catch {
        return null;
      }
    })();
    if (scope !== active.scope || (rawOwner && scope !== rawOwner)) {
      return;
    }
    const base = active;
    const merged: PersistedWorkPanelScopeState = {
      viewMode: next.viewMode !== undefined ? next.viewMode : base.viewMode,
      collapsedGroups: next.collapsedGroups ?? base.collapsedGroups,
      manualOverrides: next.manualOverrides ?? base.manualOverrides,
      customSummaries: next.customSummaries ?? base.customSummaries,
      dismissedInspectionIds: next.dismissedInspectionIds ?? base.dismissedInspectionIds,
      episodicMemory: next.episodicMemory ?? base.episodicMemory,
      triageAnnotations: next.triageAnnotations ?? base.triageAnnotations,
      intelligenceFingerprint:
        next.intelligenceFingerprint !== undefined
          ? next.intelligenceFingerprint
          : base.intelligenceFingerprint,
      preparedBriefs: next.preparedBriefs ?? base.preparedBriefs,
      cardCompletionNotes: next.cardCompletionNotes ?? base.cardCompletionNotes,
    };
    saveScopeState(scope, merged);
    set({ ...merged, scope });
  };

  return {
    scope: initialScope,
    activeSurface: 'my-work',
    ...initial,
    gitBriefs: {},
    githubRadar: null,
    syncing: false,
    triageRunning: false,
    preInvestigatingCount: 0,
    lastSyncedAt: null,
    focusWorkId: null,
    composerWorkRefs: [],

    hydrateScope: (explicitScope) => {
      const nextScope = explicitScope?.trim() || currentOwnerScope();
      const loaded = loadScopeState(nextScope);
      set({
        scope: nextScope,
        activeSurface: get().scope === nextScope ? get().activeSurface : 'my-work',
        ...loaded,
        gitBriefs: get().scope === nextScope ? get().gitBriefs : {},
        githubRadar: get().scope === nextScope ? get().githubRadar : null,
        composerWorkRefs: get().scope === nextScope ? get().composerWorkRefs : [],
      });
    },

    setComposerWorkRefs: (composerWorkRefs) => set({ composerWorkRefs }),
    removeComposerWorkRef: (cardId) =>
      set((state) => ({
        composerWorkRefs: state.composerWorkRefs.filter((ref) => ref.id !== cardId),
      })),
    clearComposerWorkRefs: () => set({ composerWorkRefs: [] }),

    setActiveSurface: (activeSurface) => set({ activeSurface }),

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
      const base = targetScope === get().scope ? get() : loadScopeState(targetScope);
      const nextOverrides = { ...base.manualOverrides };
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

    recordEpisodicDecision: (decision, scopeOverride) => {
      const targetScope = scopeOverride?.trim() || get().scope;
      const base = targetScope === get().scope ? get() : loadScopeState(targetScope);
      const created: EpisodicDecisionRecord = {
        id: decision.id ?? `ep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: decision.kind,
        targetKey: decision.targetKey,
        title: decision.title.slice(0, 140),
        reason: decision.reason ? decision.reason.slice(0, 180) : null,
        linkedCardId: decision.linkedCardId ?? null,
        linkedCardTitle: decision.linkedCardTitle ?? null,
        projectOrRepo: decision.projectOrRepo ?? null,
        snoozeUntil: decision.snoozeUntil ?? null,
        createdAt: decision.createdAt ?? Date.now(),
      };
      const filtered = base.episodicMemory.filter(
        (existing) => !(existing.targetKey === created.targetKey && existing.kind === created.kind),
      );
      const nextMemory = [created, ...filtered].slice(0, MAX_EPISODIC_RECORDS);
      persistCurrent({ episodicMemory: nextMemory }, targetScope);
      return created;
    },

    setTriageAnnotations: (annotations, fingerprint, scopeOverride) => {
      const targetScope = scopeOverride?.trim() || get().scope;
      const base = targetScope === get().scope ? get() : loadScopeState(targetScope);
      const mergedEntries = Object.entries({
        ...base.triageAnnotations,
        ...annotations,
      })
        .sort((a, b) => (b[1].evaluatedAt || 0) - (a[1].evaluatedAt || 0))
        .slice(0, MAX_ANNOTATIONS);
      persistCurrent(
        {
          triageAnnotations: Object.fromEntries(mergedEntries),
          ...(fingerprint !== undefined ? { intelligenceFingerprint: fingerprint } : {}),
        },
        targetScope,
      );
    },

    setPreparedBrief: (cardId, brief, scopeOverride) => {
      const targetScope = scopeOverride?.trim() || get().scope;
      const base = targetScope === get().scope ? get() : loadScopeState(targetScope);
      const nextBriefs = { ...base.preparedBriefs };
      if (brief) nextBriefs[cardId] = brief;
      else delete nextBriefs[cardId];
      persistCurrent({ preparedBriefs: nextBriefs }, targetScope);
    },

    dismissPreparedBrief: (cardId) => {
      const existing = get().preparedBriefs[cardId];
      if (!existing) return;
      get().recordEpisodicDecision({
        kind: 'dismissed_draft',
        targetKey: `draft:${existing.incidentKey}`,
        title: existing.headline,
        linkedCardId: cardId,
      });
      const nextBriefs = { ...get().preparedBriefs };
      nextBriefs[cardId] = { ...existing, dismissedAt: Date.now() };
      persistCurrent({ preparedBriefs: nextBriefs });
    },

    setCardCompletionNote: (cardId, note, scopeOverride) => {
      const targetScope = scopeOverride?.trim() || get().scope;
      const base = targetScope === get().scope ? get() : loadScopeState(targetScope);
      const nextNotes = { ...base.cardCompletionNotes };
      const clean = note?.trim() ?? '';
      if (clean) nextNotes[cardId] = clean;
      else delete nextNotes[cardId];
      persistCurrent({ cardCompletionNotes: nextNotes }, targetScope);
    },

    setTriageRunning: (triageRunning) => set({ triageRunning }),
    setPreInvestigatingCount: (preInvestigatingCount) => set({ preInvestigatingCount }),

    dismissInspection: (id, item) => {
      const now = Date.now();
      const nextDismissed: Record<string, number> = {
        ...get().dismissedInspectionIds,
        [id]: now,
      };
      if (item?.remoteKey) {
        nextDismissed[`remote:${item.remoteKey}`] = now;
      }
      if (item?.cardId) {
        nextDismissed[`card:${item.cardId}:${item.kind}`] = now;
      }
      if (item?.workspaceRoot) {
        const normRoot = item.workspaceRoot.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
        nextDismissed[`repo:${normRoot}:${item.kind}`] = now;
      }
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
