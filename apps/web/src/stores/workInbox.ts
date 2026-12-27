import { create } from 'zustand';
import { isTauri } from '../lib/http';
import {
  archiveAllNativeWorkNotifications,
  listNativeWorkNotifications,
  patchNativeWorkNotification,
  upsertNativeWorkNotification,
  type NativeWorkCard,
  type NativeWorkCommentRecord,
  type NativeWorkNotificationRecord,
  type NativeWorkRunRecord,
  type WorkNotificationKind,
} from '../platform/desktopCommands';

const STORAGE_KEY = 'rcx-work-notifications-v1';

export type InboxTab = 'live' | 'snoozed' | 'archived';

interface UndoSnapshot {
  label: string;
  previous: NativeWorkNotificationRecord[];
}

function loadFallback(): NativeWorkNotificationRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as NativeWorkNotificationRecord[]) : [];
  } catch {
    return [];
  }
}

function saveFallback(items: NativeWorkNotificationRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 300)));
  } catch {
    // ignore storage quota errors
  }
}

export function classifyNotificationTab(
  item: NativeWorkNotificationRecord,
  nowMs: number = Date.now(),
): InboxTab {
  if (item.archivedAt != null) return 'archived';
  if (item.snoozedUntil != null && item.snoozedUntil > nowMs) return 'snoozed';
  return 'live';
}

interface WorkInboxState {
  notifications: NativeWorkNotificationRecord[];
  hydrated: boolean;
  undoStack: UndoSnapshot[];
  hydrate: () => Promise<void>;
  syncFromLedger: (input: {
    cards: readonly NativeWorkCard[];
    comments: readonly NativeWorkCommentRecord[];
    runs: readonly NativeWorkRunRecord[];
  }) => Promise<void>;
  upsertNotification: (input: {
    id: string;
    todoId: string;
    kind: WorkNotificationKind;
    title: string;
    body?: string;
    actorName?: string;
    createdAt?: number;
  }) => Promise<NativeWorkNotificationRecord>;
  markRead: (id: string, read: boolean) => Promise<void>;
  snooze: (id: string, snoozedUntil: number | null) => Promise<void>;
  archive: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
  archiveAllLive: () => Promise<number>;
  undoLast: () => Promise<string | null>;
}

export const useWorkInbox = create<WorkInboxState>((set, get) => ({
  notifications: isTauri ? [] : loadFallback(),
  hydrated: !isTauri,
  undoStack: [],

  hydrate: async () => {
    if (!isTauri) {
      set({ notifications: loadFallback(), hydrated: true });
      return;
    }
    try {
      const rows = await listNativeWorkNotifications(200);
      set({ notifications: rows, hydrated: true });
    } catch {
      set({ notifications: loadFallback(), hydrated: true });
    }
  },

  upsertNotification: async (input) => {
    const now = Date.now();
    if (isTauri) {
      const saved = await upsertNativeWorkNotification(input);
      set((state) => ({
        notifications: [saved, ...state.notifications.filter((n) => n.id !== saved.id)].sort(
          (a, b) => b.createdAt - a.createdAt,
        ),
      }));
      return saved;
    }
    const existing = get().notifications.find((n) => n.id === input.id);
    const saved: NativeWorkNotificationRecord = existing
      ? {
          ...existing,
          title: input.title,
          body: input.body ?? existing.body,
          actorName: input.actorName ?? existing.actorName,
          updatedAt: now,
        }
      : {
          id: input.id,
          todoId: input.todoId,
          kind: input.kind,
          title: input.title,
          body: input.body ?? '',
          actorName: input.actorName ?? '',
          readAt: null,
          archivedAt: null,
          snoozedUntil: null,
          createdAt: input.createdAt ?? now,
          updatedAt: now,
        };
    const next = [saved, ...get().notifications.filter((n) => n.id !== saved.id)].sort(
      (a, b) => b.createdAt - a.createdAt,
    );
    saveFallback(next);
    set({ notifications: next });
    return saved;
  },

  syncFromLedger: async ({ cards, comments, runs }) => {
    const existingIds = new Set(get().notifications.map((n) => n.id));
    const cardMap = new Map(cards.map((c) => [c.id, c]));
    const toCreate: Array<{
      id: string;
      todoId: string;
      kind: WorkNotificationKind;
      title: string;
      body: string;
      actorName: string;
      createdAt: number;
    }> = [];

    // 1. Unanswered AgentQuestion comments
    for (const c of comments) {
      if (c.kind !== 'question' || c.answeredAt) continue;
      const card = cardMap.get(c.todoId);
      if (!card || card.done || card.state.waitState === 'canceled') continue;
      const id = `notif:q:${c.id}`;
      if (existingIds.has(id)) continue;
      toCreate.push({
        id,
        todoId: c.todoId,
        kind: 'question',
        title: `需要决策：${card.title}`,
        body: c.body.slice(0, 180),
        actorName: c.authorName || 'Agent',
        createdAt: c.createdAt,
      });
    }

    // 2. Cards explicitly waiting for human input/approval/blocked
    for (const card of cards) {
      if (card.done || card.state.stage === 'done' || card.state.waitState === 'canceled') continue;
      if (
        card.state.waitState === 'waiting_input'
        || card.state.waitState === 'waiting_approval'
        || card.state.waitState === 'blocked'
      ) {
        const id = `notif:wait:${card.id}:${card.state.waitState}`;
        if (existingIds.has(id)) continue;
        toCreate.push({
          id,
          todoId: card.id,
          kind: card.state.waitState === 'waiting_approval' ? 'approval' : 'change',
          title: card.title,
          body: card.state.waitReason || card.state.nextStep || card.state.goal || '等待你的确认或补充信息',
          actorName: card.state.projectKey || card.adoProject || '工作台',
          createdAt: card.updatedAt ?? card.createdAt,
        });
      }
    }

    // 3. Recent failed runs (latest 20)
    for (const run of runs.slice(-20)) {
      if (run.status !== 'failed') continue;
      const card = cardMap.get(run.todoId);
      if (!card || card.done || card.state.waitState === 'canceled') continue;
      const id = `notif:runfail:${run.id}`;
      if (existingIds.has(id)) continue;
      toCreate.push({
        id,
        todoId: run.todoId,
        kind: 'run_failed',
        title: `执行失败：${card.title}`,
        body: run.summary || '运行异常中止，可进入查看轨迹或重试',
        actorName: run.agentName,
        createdAt: run.endedAt ?? run.startedAt,
      });
    }

    if (toCreate.length === 0) return;
    for (const item of toCreate) {
      await get().upsertNotification(item);
    }
  },

  markRead: async (id, read) => {
    const readAt = read ? Date.now() : null;
    if (isTauri) {
      const updated = await patchNativeWorkNotification({ id, readAt });
      set((state) => ({
        notifications: state.notifications.map((n) => (n.id === id ? updated : n)),
      }));
      return;
    }
    const next = get().notifications.map((n) =>
      n.id === id ? { ...n, readAt, updatedAt: Date.now() } : n,
    );
    saveFallback(next);
    set({ notifications: next });
  },

  snooze: async (id, snoozedUntil) => {
    const target = get().notifications.find((n) => n.id === id);
    if (!target) return;
    const snapshot: UndoSnapshot = {
      label: snoozedUntil ? '已暂缓通知' : '已唤醒通知',
      previous: [target],
    };
    if (isTauri) {
      const updated = await patchNativeWorkNotification({ id, snoozedUntil, archivedAt: null });
      set((state) => ({
        notifications: state.notifications.map((n) => (n.id === id ? updated : n)),
        undoStack: [snapshot, ...state.undoStack].slice(0, 10),
      }));
      return;
    }
    const next = get().notifications.map((n) =>
      n.id === id ? { ...n, snoozedUntil, archivedAt: null, updatedAt: Date.now() } : n,
    );
    saveFallback(next);
    set((state) => ({
      notifications: next,
      undoStack: [snapshot, ...state.undoStack].slice(0, 10),
    }));
  },

  archive: async (id) => {
    const target = get().notifications.find((n) => n.id === id);
    if (!target) return;
    const now = Date.now();
    const snapshot: UndoSnapshot = {
      label: '已归档 1 条通知',
      previous: [target],
    };
    if (isTauri) {
      const updated = await patchNativeWorkNotification({
        id,
        archivedAt: now,
        readAt: target.readAt ?? now,
        snoozedUntil: null,
      });
      set((state) => ({
        notifications: state.notifications.map((n) => (n.id === id ? updated : n)),
        undoStack: [snapshot, ...state.undoStack].slice(0, 10),
      }));
      return;
    }
    const next = get().notifications.map((n) =>
      n.id === id
        ? { ...n, archivedAt: now, readAt: n.readAt ?? now, snoozedUntil: null, updatedAt: now }
        : n,
    );
    saveFallback(next);
    set((state) => ({
      notifications: next,
      undoStack: [snapshot, ...state.undoStack].slice(0, 10),
    }));
  },

  restore: async (id) => {
    const target = get().notifications.find((n) => n.id === id);
    if (!target) return;
    if (isTauri) {
      const updated = await patchNativeWorkNotification({
        id,
        archivedAt: null,
        snoozedUntil: null,
      });
      set((state) => ({
        notifications: state.notifications.map((n) => (n.id === id ? updated : n)),
      }));
      return;
    }
    const next = get().notifications.map((n) =>
      n.id === id ? { ...n, archivedAt: null, snoozedUntil: null, updatedAt: Date.now() } : n,
    );
    saveFallback(next);
    set({ notifications: next });
  },

  archiveAllLive: async () => {
    const now = Date.now();
    const live = get().notifications.filter((n) => classifyNotificationTab(n, now) === 'live');
    if (live.length === 0) return 0;
    const snapshot: UndoSnapshot = {
      label: `已归档 ${live.length} 条通知`,
      previous: live,
    };
    if (isTauri) {
      const count = await archiveAllNativeWorkNotifications();
      const rows = await listNativeWorkNotifications(200);
      set((state) => ({
        notifications: rows,
        undoStack: [snapshot, ...state.undoStack].slice(0, 10),
      }));
      return count;
    }
    const liveIds = new Set(live.map((n) => n.id));
    const next = get().notifications.map((n) =>
      liveIds.has(n.id)
        ? { ...n, archivedAt: now, readAt: n.readAt ?? now, snoozedUntil: null, updatedAt: now }
        : n,
    );
    saveFallback(next);
    set((state) => ({
      notifications: next,
      undoStack: [snapshot, ...state.undoStack].slice(0, 10),
    }));
    return live.length;
  },

  undoLast: async () => {
    const [top, ...rest] = get().undoStack;
    if (!top) return null;
    if (isTauri) {
      for (const prev of top.previous) {
        await patchNativeWorkNotification({
          id: prev.id,
          readAt: prev.readAt,
          archivedAt: prev.archivedAt,
          snoozedUntil: prev.snoozedUntil,
        });
      }
      const rows = await listNativeWorkNotifications(200);
      set({ notifications: rows, undoStack: rest });
      return top.label;
    }
    const prevMap = new Map(top.previous.map((p) => [p.id, p]));
    const next = get().notifications.map((n) => prevMap.get(n.id) ?? n);
    saveFallback(next);
    set({ notifications: next, undoStack: rest });
    return top.label;
  },
}));
