import { create } from 'zustand';
import { isTauri } from '../lib/http';
import {
  deleteNativeWorkView,
  listNativeWorkViews,
  upsertNativeWorkView,
  type NativeWorkViewRecord,
} from '../platform/desktopCommands';

const STORAGE_KEY = 'rcx-work-views-v1';

function loadFallback(): NativeWorkViewRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as NativeWorkViewRecord[]) : [];
  } catch {
    return [];
  }
}

function saveFallback(rows: NativeWorkViewRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  } catch {
    // ignore
  }
}

interface WorkViewsState {
  views: NativeWorkViewRecord[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  upsertView: (input: {
    id?: string | null;
    name: string;
    filtersJson: string;
    viewMode?: string;
    pinned?: boolean;
    position?: number;
  }) => Promise<NativeWorkViewRecord>;
  deleteView: (id: string) => Promise<void>;
}

export const useWorkViews = create<WorkViewsState>((set, get) => ({
  views: isTauri ? [] : loadFallback(),
  hydrated: !isTauri,

  hydrate: async () => {
    if (!isTauri) {
      set({ views: loadFallback(), hydrated: true });
      return;
    }
    try {
      const rows = await listNativeWorkViews();
      set({ views: rows, hydrated: true });
    } catch {
      set({ hydrated: true });
    }
  },

  upsertView: async (input) => {
    const name = input.name.trim();
    if (!name) throw new Error('视图名称不能为空');
    if (isTauri) {
      const saved = await upsertNativeWorkView({ ...input, name });
      set((s) => ({
        views: [...s.views.filter((v) => v.id !== saved.id), saved],
      }));
      return saved;
    }
    const now = Date.now();
    const existing = input.id ? get().views.find((v) => v.id === input.id) : undefined;
    const saved: NativeWorkViewRecord = {
      id: existing?.id ?? input.id ?? `view-${crypto.randomUUID().slice(0, 8)}`,
      name,
      filtersJson: input.filtersJson,
      viewMode: input.viewMode ?? existing?.viewMode ?? 'list',
      pinned: input.pinned ?? existing?.pinned ?? true,
      position: input.position ?? existing?.position ?? get().views.length,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = [...get().views.filter((v) => v.id !== saved.id), saved];
    saveFallback(next);
    set({ views: next });
    return saved;
  },

  deleteView: async (id) => {
    if (isTauri) await deleteNativeWorkView(id);
    const next = get().views.filter((v) => v.id !== id);
    if (!isTauri) saveFallback(next);
    set({ views: next });
  },
}));
