import { create } from 'zustand';
import {
  addTabToLeaf,
  closeTabInTree,
  createInitialSplitTree,
  findFirstBranch,
  findLeafByPaneKind,
  findSecondaryLeaf,
  normalizeSplitTree,
  setBranchDirection,
  setBranchRatio,
  setLeafActiveTab,
  splitLeafWithTab,
  type PaneTab,
  type SplitDirection,
  type SplitNode,
} from '../lib/splitLayout';

export type SplitDockMode = 'overlay' | 'split';

export const SPLIT_WORKBENCH_STORAGE_KEY = 'rcx-split-workbench-v1';
export const DEFAULT_WORKSPACE_KEY = '__default__';

const MAX_PERSISTED_WORKSPACES = 40;
const DEFAULT_SPLIT_TREE: SplitNode = createInitialSplitTree();

interface PersistedSplitWorkbench {
  version: 1;
  activeDockMode: SplitDockMode;
  layoutsByWorkspace: Record<string, SplitNode>;
}

export interface SplitWorkbenchState {
  layoutsByWorkspace: Record<string, SplitNode>;
  activeDockMode: SplitDockMode;
  getLayout: (workspaceKey: string) => SplitNode;
  dockPane: (
    workspaceKey: string,
    tab: PaneTab,
    direction?: SplitDirection,
  ) => void;
  closePane: (workspaceKey: string, tabId: string) => void;
  resizeSplit: (workspaceKey: string, branchId: string, ratio: number) => void;
  setSplitDirection: (
    workspaceKey: string,
    branchId: string,
    direction: SplitDirection,
  ) => void;
  focusTab: (workspaceKey: string, leafId: string, tabId: string) => void;
  resetLayout: (workspaceKey: string) => void;
  setActiveDockMode: (mode: SplitDockMode) => void;
}

function normalizeWorkspaceKey(workspaceKey: string): string {
  const trimmed = typeof workspaceKey === 'string' ? workspaceKey.trim() : '';
  return trimmed || DEFAULT_WORKSPACE_KEY;
}

function loadPersistedState(): {
  activeDockMode: SplitDockMode;
  layoutsByWorkspace: Record<string, SplitNode>;
} {
  if (typeof localStorage === 'undefined') {
    return { activeDockMode: 'overlay', layoutsByWorkspace: {} };
  }
  try {
    const raw = localStorage.getItem(SPLIT_WORKBENCH_STORAGE_KEY);
    if (!raw) {
      return { activeDockMode: 'overlay', layoutsByWorkspace: {} };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { activeDockMode: 'overlay', layoutsByWorkspace: {} };
    }
    const record = parsed as Record<string, unknown>;
    const activeDockMode: SplitDockMode =
      record.activeDockMode === 'split' ? 'split' : 'overlay';

    const layoutsByWorkspace: Record<string, SplitNode> = {};
    const rawLayouts = record.layoutsByWorkspace;
    if (rawLayouts && typeof rawLayouts === 'object' && !Array.isArray(rawLayouts)) {
      const entries = Object.entries(rawLayouts as Record<string, unknown>).slice(
        -MAX_PERSISTED_WORKSPACES,
      );
      for (const [key, value] of entries) {
        const cleanKey = normalizeWorkspaceKey(key);
        layoutsByWorkspace[cleanKey] = normalizeSplitTree(value);
      }
    }
    return { activeDockMode, layoutsByWorkspace };
  } catch {
    return { activeDockMode: 'overlay', layoutsByWorkspace: {} };
  }
}

function persistState(
  activeDockMode: SplitDockMode,
  layoutsByWorkspace: Record<string, SplitNode>,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const trimmedEntries = Object.entries(layoutsByWorkspace).slice(
      -MAX_PERSISTED_WORKSPACES,
    );
    const payload: PersistedSplitWorkbench = {
      version: 1,
      activeDockMode,
      layoutsByWorkspace: Object.fromEntries(trimmedEntries),
    };
    localStorage.setItem(SPLIT_WORKBENCH_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

const initialPersisted = loadPersistedState();

export const useSplitWorkbench = create<SplitWorkbenchState>((set, get) => ({
  layoutsByWorkspace: initialPersisted.layoutsByWorkspace,
  activeDockMode: initialPersisted.activeDockMode,

  getLayout: (workspaceKey) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    return get().layoutsByWorkspace[key] ?? DEFAULT_SPLIT_TREE;
  },

  dockPane: (workspaceKey, tab, direction) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    set((state) => {
      const current = state.layoutsByWorkspace[key] ?? createInitialSplitTree();
      const existingLeaf = findLeafByPaneKind(current, tab.kind);

      let nextTree: SplitNode;
      if (existingLeaf) {
        nextTree = splitLeafWithTab(
          current,
          existingLeaf.id,
          direction ?? 'horizontal',
          tab,
        );
      } else {
        const secondaryLeaf = findSecondaryLeaf(current);
        if (secondaryLeaf) {
          nextTree = addTabToLeaf(current, secondaryLeaf.id, tab);
        } else {
          const primaryLeaf =
            findLeafByPaneKind(current, 'conversation') ??
            (current.type === 'leaf' ? current : null);
          nextTree = primaryLeaf
            ? splitLeafWithTab(
                current,
                primaryLeaf.id,
                direction ?? 'horizontal',
                tab,
              )
            : createInitialSplitTree();
        }
      }

      if (direction) {
        const rootBranch = findFirstBranch(nextTree);
        if (rootBranch && rootBranch.direction !== direction) {
          nextTree = setBranchDirection(nextTree, rootBranch.id, direction);
        }
      }

      const nextLayouts = {
        ...state.layoutsByWorkspace,
        [key]: nextTree,
      };
      const nextDockMode: SplitDockMode = 'split';
      persistState(nextDockMode, nextLayouts);
      return {
        layoutsByWorkspace: nextLayouts,
        activeDockMode: nextDockMode,
      };
    });
  },

  closePane: (workspaceKey, tabId) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    set((state) => {
      const current = state.layoutsByWorkspace[key];
      if (!current) return state;
      const nextTree = closeTabInTree(current, tabId);
      if (nextTree === current) return state;
      const nextLayouts = {
        ...state.layoutsByWorkspace,
        [key]: nextTree,
      };
      persistState(state.activeDockMode, nextLayouts);
      return { layoutsByWorkspace: nextLayouts };
    });
  },

  resizeSplit: (workspaceKey, branchId, ratio) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    set((state) => {
      const current = state.layoutsByWorkspace[key];
      if (!current) return state;
      const nextTree = setBranchRatio(current, branchId, ratio);
      if (nextTree === current) return state;
      const nextLayouts = {
        ...state.layoutsByWorkspace,
        [key]: nextTree,
      };
      persistState(state.activeDockMode, nextLayouts);
      return { layoutsByWorkspace: nextLayouts };
    });
  },

  setSplitDirection: (workspaceKey, branchId, direction) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    set((state) => {
      const current = state.layoutsByWorkspace[key];
      if (!current) return state;
      const nextTree = setBranchDirection(current, branchId, direction);
      if (nextTree === current) return state;
      const nextLayouts = {
        ...state.layoutsByWorkspace,
        [key]: nextTree,
      };
      persistState(state.activeDockMode, nextLayouts);
      return { layoutsByWorkspace: nextLayouts };
    });
  },

  focusTab: (workspaceKey, leafId, tabId) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    set((state) => {
      const current = state.layoutsByWorkspace[key];
      if (!current) return state;
      const nextTree = setLeafActiveTab(current, leafId, tabId);
      if (nextTree === current) return state;
      const nextLayouts = {
        ...state.layoutsByWorkspace,
        [key]: nextTree,
      };
      persistState(state.activeDockMode, nextLayouts);
      return { layoutsByWorkspace: nextLayouts };
    });
  },

  resetLayout: (workspaceKey) => {
    const key = normalizeWorkspaceKey(workspaceKey);
    set((state) => {
      const nextLayouts = {
        ...state.layoutsByWorkspace,
        [key]: createInitialSplitTree(),
      };
      persistState(state.activeDockMode, nextLayouts);
      return { layoutsByWorkspace: nextLayouts };
    });
  },

  setActiveDockMode: (mode) => {
    const safeMode: SplitDockMode = mode === 'split' ? 'split' : 'overlay';
    set((state) => {
      if (state.activeDockMode === safeMode) return state;
      persistState(safeMode, state.layoutsByWorkspace);
      return { activeDockMode: safeMode };
    });
  },
}));
