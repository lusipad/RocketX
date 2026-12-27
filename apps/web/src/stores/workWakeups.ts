import { create } from 'zustand';
import { isTauri } from '../lib/http';
import { wouldCreateDependencyCycle } from '../lib/workDependencies';
import {
  addNativeWorkDependency,
  deleteNativeWorkWakeup,
  listNativeWorkDependencies,
  listNativeWorkWakeups,
  removeNativeWorkDependency,
  upsertNativeWorkWakeup,
  type NativeWorkDependencyRecord,
  type NativeWorkWakeupRecord,
  type WorkWakeupKind,
} from '../platform/desktopCommands';

const WAKEUPS_KEY = 'rcx-work-wakeups-v1';
const DEPS_KEY = 'rcx-work-dependencies-v1';

function loadFallback<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function saveFallback<T>(key: string, rows: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(rows));
  } catch {
    // ignore quota
  }
}

interface WorkWakeupsState {
  wakeups: NativeWorkWakeupRecord[];
  dependencies: NativeWorkDependencyRecord[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  upsertWakeup: (input: {
    id?: string | null;
    todoId: string;
    kind: WorkWakeupKind;
    cronExpr?: string | null;
    fireAt?: number | null;
    conditionJson?: string | null;
    instruction?: string;
    targetAgentId?: string | null;
    enabled?: boolean;
    maxFires?: number;
    fireCount?: number;
    nextFireAt?: number | null;
    lastFiredAt?: number | null;
    lastOutcome?: string | null;
  }) => Promise<NativeWorkWakeupRecord>;
  deleteWakeup: (id: string) => Promise<void>;
  addDependency: (todoId: string, dependsOnId: string) => Promise<NativeWorkDependencyRecord>;
  removeDependency: (todoId: string, dependsOnId: string) => Promise<void>;
}

export const useWorkWakeups = create<WorkWakeupsState>((set, get) => ({
  wakeups: isTauri ? [] : loadFallback<NativeWorkWakeupRecord>(WAKEUPS_KEY),
  dependencies: isTauri ? [] : loadFallback<NativeWorkDependencyRecord>(DEPS_KEY),
  hydrated: !isTauri,

  hydrate: async () => {
    if (!isTauri) {
      set({
        wakeups: loadFallback<NativeWorkWakeupRecord>(WAKEUPS_KEY),
        dependencies: loadFallback<NativeWorkDependencyRecord>(DEPS_KEY),
        hydrated: true,
      });
      return;
    }
    try {
      const [wakeups, dependencies] = await Promise.all([
        listNativeWorkWakeups(),
        listNativeWorkDependencies(),
      ]);
      set({ wakeups, dependencies, hydrated: true });
    } catch {
      set({ hydrated: true });
    }
  },

  upsertWakeup: async (input) => {
    if (isTauri) {
      const saved = await upsertNativeWorkWakeup(input);
      set((s) => ({
        wakeups: [...s.wakeups.filter((w) => w.id !== saved.id), saved],
      }));
      return saved;
    }
    const now = Date.now();
    const existing = input.id ? get().wakeups.find((w) => w.id === input.id) : undefined;
    const saved: NativeWorkWakeupRecord = {
      id: existing?.id ?? input.id ?? `wk-${crypto.randomUUID().slice(0, 8)}`,
      todoId: input.todoId,
      kind: input.kind,
      cronExpr: input.cronExpr ?? existing?.cronExpr ?? null,
      fireAt: input.fireAt ?? existing?.fireAt ?? null,
      conditionJson: input.conditionJson ?? existing?.conditionJson ?? null,
      instruction: input.instruction ?? existing?.instruction ?? '',
      targetAgentId: input.targetAgentId ?? existing?.targetAgentId ?? null,
      enabled: input.enabled ?? existing?.enabled ?? true,
      maxFires: input.maxFires ?? existing?.maxFires ?? 0,
      fireCount: input.fireCount ?? existing?.fireCount ?? 0,
      nextFireAt: input.nextFireAt !== undefined ? input.nextFireAt : (input.fireAt ?? existing?.nextFireAt ?? null),
      lastFiredAt: input.lastFiredAt !== undefined ? input.lastFiredAt : (existing?.lastFiredAt ?? null),
      lastOutcome: input.lastOutcome !== undefined ? input.lastOutcome : (existing?.lastOutcome ?? null),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = [...get().wakeups.filter((w) => w.id !== saved.id), saved];
    saveFallback(WAKEUPS_KEY, next);
    set({ wakeups: next });
    return saved;
  },

  deleteWakeup: async (id) => {
    if (isTauri) await deleteNativeWorkWakeup(id);
    const next = get().wakeups.filter((w) => w.id !== id);
    if (!isTauri) saveFallback(WAKEUPS_KEY, next);
    set({ wakeups: next });
  },

  addDependency: async (todoId, dependsOnId) => {
    if (wouldCreateDependencyCycle(get().dependencies, todoId, dependsOnId)) {
      throw new Error('检测到循环依赖，无法添加');
    }
    if (isTauri) {
      const saved = await addNativeWorkDependency(todoId, dependsOnId);
      set((s) => ({
        dependencies: [
          ...s.dependencies.filter((d) => !(d.todoId === todoId && d.dependsOnId === dependsOnId)),
          saved,
        ],
      }));
      return saved;
    }
    const saved: NativeWorkDependencyRecord = {
      todoId,
      dependsOnId,
      createdAt: Date.now(),
    };
    const next = [
      ...get().dependencies.filter((d) => !(d.todoId === todoId && d.dependsOnId === dependsOnId)),
      saved,
    ];
    saveFallback(DEPS_KEY, next);
    set({ dependencies: next });
    return saved;
  },

  removeDependency: async (todoId, dependsOnId) => {
    if (isTauri) await removeNativeWorkDependency(todoId, dependsOnId);
    const next = get().dependencies.filter(
      (d) => !(d.todoId === todoId && d.dependsOnId === dependsOnId),
    );
    if (!isTauri) saveFallback(DEPS_KEY, next);
    set({ dependencies: next });
  },
}));
