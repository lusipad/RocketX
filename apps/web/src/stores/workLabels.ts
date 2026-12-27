import { create } from 'zustand';
import { isTauri } from '../lib/http';
import {
  deleteNativeWorkLabel,
  listNativeWorkLabels,
  upsertNativeWorkLabel,
  type NativeWorkLabelRecord,
} from '../platform/desktopCommands';

const STORAGE_KEY = 'rcx-work-labels-v1';

const DEFAULT_LABELS: NativeWorkLabelRecord[] = [
  { id: 'lbl-bug', name: '缺陷', color: '#ef4444', description: '线上或测试发现的缺陷', updatedAt: 0 },
  { id: 'lbl-feat', name: '功能', color: '#2563eb', description: '新能力与需求交付', updatedAt: 0 },
  { id: 'lbl-ci', name: 'CI/构建', color: '#d97706', description: '流水线与发布门禁', updatedAt: 0 },
  { id: 'lbl-refactor', name: '重构', color: '#7c3aed', description: '架构与代码整理', updatedAt: 0 },
];

function loadFallbackLabels(): NativeWorkLabelRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_LABELS;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as NativeWorkLabelRecord[]) : DEFAULT_LABELS;
  } catch {
    return DEFAULT_LABELS;
  }
}

function saveFallbackLabels(labels: NativeWorkLabelRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(labels));
  } catch {
    // ignore storage quota errors
  }
}

interface WorkLabelsState {
  labels: NativeWorkLabelRecord[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  upsertLabel: (input: { id?: string | null; name: string; color?: string; description?: string }) => Promise<NativeWorkLabelRecord>;
  deleteLabel: (id: string) => Promise<void>;
}

export const useWorkLabels = create<WorkLabelsState>((set, get) => ({
  labels: isTauri ? DEFAULT_LABELS : loadFallbackLabels(),
  hydrated: !isTauri,

  hydrate: async () => {
    if (!isTauri) {
      set({ labels: loadFallbackLabels(), hydrated: true });
      return;
    }
    try {
      const rows = await listNativeWorkLabels();
      if (rows.length === 0) {
        set({ labels: DEFAULT_LABELS, hydrated: true });
      } else {
        set({ labels: rows, hydrated: true });
      }
    } catch {
      set({ labels: loadFallbackLabels(), hydrated: true });
    }
  },

  upsertLabel: async (input) => {
    const name = input.name.trim();
    if (!name) throw new Error('标签名称不能为空');
    if (isTauri) {
      const saved = await upsertNativeWorkLabel({
        id: input.id ?? null,
        name,
        color: input.color ?? '#2563eb',
        description: input.description ?? '',
      });
      set((state) => ({
        labels: [...state.labels.filter((l) => l.id !== saved.id && l.name !== saved.name), saved]
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
      }));
      return saved;
    }
    const existing = get().labels.find((l) => l.id === input.id || l.name === name);
    const saved: NativeWorkLabelRecord = {
      id: existing?.id ?? `lbl-${crypto.randomUUID().slice(0, 8)}`,
      name,
      color: input.color ?? existing?.color ?? '#2563eb',
      description: input.description ?? existing?.description ?? '',
      updatedAt: Date.now(),
    };
    const next = [...get().labels.filter((l) => l.id !== saved.id), saved].sort((a, b) =>
      a.name.localeCompare(b.name, 'zh-CN'),
    );
    saveFallbackLabels(next);
    set({ labels: next });
    return saved;
  },

  deleteLabel: async (id) => {
    if (isTauri) {
      await deleteNativeWorkLabel(id);
    }
    const next = get().labels.filter((l) => l.id !== id);
    if (!isTauri) saveFallbackLabels(next);
    set({ labels: next });
  },
}));
