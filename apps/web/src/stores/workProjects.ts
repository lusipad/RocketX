import { create } from 'zustand';
import { isTauri } from '../lib/http';
import {
  deleteNativeWorkProject,
  listNativeWorkProjects,
  upsertNativeWorkProject,
  type NativeWorkCard,
  type NativeWorkProjectRecord,
  type WorkProjectStatus,
} from '../platform/desktopCommands';

const STORAGE_KEY = 'rcx-work-projects-v1';

function loadFallback(): NativeWorkProjectRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as NativeWorkProjectRecord[]) : [];
  } catch {
    return [];
  }
}

function saveFallback(rows: NativeWorkProjectRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  } catch {
    // ignore
  }
}

interface WorkProjectsState {
  projects: NativeWorkProjectRecord[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  ensureFromCards: (cards: readonly NativeWorkCard[]) => Promise<void>;
  upsertProject: (input: {
    id?: string | null;
    projectKey: string;
    title: string;
    description?: string;
    status?: WorkProjectStatus;
    priority?: number;
    leadAgentId?: string | null;
    repoUrl?: string | null;
    localDir?: string | null;
    executionMode?: 'in_place' | 'worktree';
    checkinEnabled?: boolean;
    checkinIntervalSec?: number;
    checkinLastAt?: number | null;
    checkinLastHash?: string | null;
    checkinIdlePaused?: boolean;
    archivedAt?: number | null;
  }) => Promise<NativeWorkProjectRecord>;
  deleteProject: (id: string) => Promise<void>;
}

export const useWorkProjects = create<WorkProjectsState>((set, get) => ({
  projects: isTauri ? [] : loadFallback(),
  hydrated: !isTauri,

  hydrate: async () => {
    if (!isTauri) {
      set({ projects: loadFallback(), hydrated: true });
      return;
    }
    try {
      const rows = await listNativeWorkProjects();
      set({ projects: rows, hydrated: true });
    } catch {
      set({ hydrated: true });
    }
  },

  ensureFromCards: async (cards) => {
    const existingKeys = new Set(get().projects.map((p) => p.projectKey.trim().toLowerCase()));
    const missingKeys = new Set<string>();
    for (const c of cards) {
      const key = (c.state.projectKey || c.adoProject || '').trim();
      if (!key) continue;
      if (!existingKeys.has(key.toLowerCase())) {
        missingKeys.add(key);
      }
    }
    for (const key of missingKeys) {
      await get()
        .upsertProject({
          projectKey: key,
          title: key,
          description: '',
          status: 'active',
        })
        .catch(() => undefined);
    }
  },

  upsertProject: async (input) => {
    const key = input.projectKey.trim();
    const title = input.title.trim() || key;
    if (!key) throw new Error('项目标识不能为空');
    if (isTauri) {
      const saved = await upsertNativeWorkProject({ ...input, projectKey: key, title });
      set((s) => ({
        projects: [saved, ...s.projects.filter((p) => p.id !== saved.id && p.projectKey !== saved.projectKey)],
      }));
      return saved;
    }
    const now = Date.now();
    const existing = get().projects.find((p) => p.id === input.id || p.projectKey === key);
    const saved: NativeWorkProjectRecord = {
      id: existing?.id ?? input.id ?? `proj-${crypto.randomUUID().slice(0, 8)}`,
      projectKey: key,
      title,
      description: input.description ?? existing?.description ?? '',
      status: input.status ?? existing?.status ?? 'active',
      priority: input.priority ?? existing?.priority ?? 3,
      leadAgentId: input.leadAgentId !== undefined ? input.leadAgentId : (existing?.leadAgentId ?? null),
      repoUrl: input.repoUrl !== undefined ? input.repoUrl : (existing?.repoUrl ?? null),
      localDir: input.localDir !== undefined ? input.localDir : (existing?.localDir ?? null),
      executionMode: input.executionMode ?? existing?.executionMode ?? 'worktree',
      checkinEnabled: input.checkinEnabled ?? existing?.checkinEnabled ?? false,
      checkinIntervalSec: input.checkinIntervalSec ?? existing?.checkinIntervalSec ?? 3600,
      checkinLastAt: input.checkinLastAt !== undefined ? input.checkinLastAt : (existing?.checkinLastAt ?? null),
      checkinLastHash: input.checkinLastHash !== undefined ? input.checkinLastHash : (existing?.checkinLastHash ?? null),
      checkinIdlePaused: input.checkinIdlePaused ?? existing?.checkinIdlePaused ?? false,
      archivedAt: input.archivedAt !== undefined ? input.archivedAt : (existing?.archivedAt ?? null),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = [saved, ...get().projects.filter((p) => p.id !== saved.id)];
    saveFallback(next);
    set({ projects: next });
    return saved;
  },

  deleteProject: async (id) => {
    if (isTauri) await deleteNativeWorkProject(id);
    const next = get().projects.filter((p) => p.id !== id);
    if (!isTauri) saveFallback(next);
    set({ projects: next });
  },
}));
