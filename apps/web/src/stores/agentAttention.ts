import { create } from 'zustand';
import {
  normalizeHookStateToBucket,
  shouldAutoAcknowledgeAttention,
  type AttentionItem,
  type UserPresenceSnapshot,
} from '../lib/agentAttention';

export interface LiveHookSignalInput {
  source: string;
  provider: string;
  sessionId?: string | null;
  terminalId?: string | null;
  workspaceRoot?: string | null;
  eventName: string;
  state: string;
  toolName?: string | null;
  message?: string | null;
  requestId?: string | null;
  holdPermission?: boolean;
  timestampMs: number;
}

interface AgentAttentionState {
  drawerOpen: boolean;
  liveSignals: Record<string, AttentionItem>;
  readWatermarks: Record<string, number>;
  manualUnreadIds: Record<string, boolean>;
  windowFocused: boolean;
  lastUserInputAt: number;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  setWindowFocused: (focused: boolean) => void;
  recordUserPresence: (now?: number) => void;
  upsertLiveSignal: (item: AttentionItem) => void;
  ingestHookSignal: (signal: LiveHookSignalInput) => void;
  removeSignal: (id: string) => void;
  markRead: (id: string, at?: number) => void;
  markUnread: (id: string) => void;
  applyPresenceAutoAck: (items: readonly AttentionItem[], now?: number) => void;
  clearResolvedPermission: (requestId: string) => void;
}

const READ_STORAGE_KEY = 'rcx-agent-attention-read-v1';

function loadReadWatermarks(): Record<string, number> {
  try {
    const raw = localStorage.getItem(READ_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
      }
      return clean;
    }
  } catch {
    // ignore storage unavailable
  }
  return {};
}

function persistReadWatermarks(map: Record<string, number>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore quota errors
  }
}

export const useAgentAttention = create<AgentAttentionState>((set, get) => ({
  drawerOpen: false,
  liveSignals: {},
  readWatermarks: loadReadWatermarks(),
  manualUnreadIds: {},
  windowFocused: typeof document !== 'undefined' ? document.hasFocus() : true,
  lastUserInputAt: Date.now(),

  setDrawerOpen: (open) => set({ drawerOpen: open }),
  toggleDrawer: () => set((state) => ({ drawerOpen: !state.drawerOpen })),

  setWindowFocused: (focused) => set({ windowFocused: focused }),

  recordUserPresence: (now = Date.now()) => set({ lastUserInputAt: now }),

  upsertLiveSignal: (item) =>
    set((state) => ({
      liveSignals: {
        ...state.liveSignals,
        [item.id]: item,
      },
    })),

  ingestHookSignal: (signal) => {
    const bucket = signal.holdPermission
      ? 'needs_you'
      : normalizeHookStateToBucket(signal.state);
    const key = signal.holdPermission && signal.requestId
      ? `hook-perm:${signal.requestId}`
      : `live:${signal.source}:${signal.provider}:${signal.sessionId || signal.terminalId || signal.workspaceRoot || 'default'}`;

    const prev = get().liveSignals[key];
    const now = signal.timestampMs || Date.now();
    const stateChanged = !prev || prev.bucket !== bucket;

    const title = signal.holdPermission
      ? `${signal.provider} 请求工具审批${signal.toolName ? `（${signal.toolName}）` : ''}`
      : `${signal.provider} · ${signal.eventName}`;
    const summary = signal.message?.trim()
      || (signal.toolName ? `工具：${signal.toolName}` : `状态：${signal.state}`);

    const nextItem: AttentionItem = {
      id: key,
      sourceKind: signal.holdPermission
        ? 'hook_permission'
        : signal.source === 'osc7501'
          ? 'pty_osc'
          : 'hook_event',
      bucket,
      severity: signal.holdPermission ? 'high' : bucket === 'needs_you' ? 'high' : bucket === 'done' ? 'medium' : 'info',
      title,
      summary,
      workspaceRoot: signal.workspaceRoot ?? null,
      provider: signal.provider,
      targetView: signal.provider.toLowerCase().includes('acp') ? 'acp-hub' : 'conversation',
      targetId: signal.sessionId ?? signal.terminalId ?? null,
      requestId: signal.requestId ?? null,
      stateStartedAt: stateChanged ? now : prev.stateStartedAt,
      updatedAt: now,
    };

    set((state) => ({
      liveSignals: {
        ...state.liveSignals,
        [key]: nextItem,
      },
    }));
  },

  removeSignal: (id) =>
    set((state) => {
      if (!(id in state.liveSignals)) return state;
      const next = { ...state.liveSignals };
      delete next[id];
      return { liveSignals: next };
    }),

  clearResolvedPermission: (requestId) => {
    const key = `hook-perm:${requestId}`;
    get().removeSignal(key);
  },

  markRead: (id, at = Date.now()) =>
    set((state) => {
      const nextWatermarks = { ...state.readWatermarks, [id]: at };
      const nextManual = { ...state.manualUnreadIds };
      delete nextManual[id];
      persistReadWatermarks(nextWatermarks);
      return {
        readWatermarks: nextWatermarks,
        manualUnreadIds: nextManual,
      };
    }),

  markUnread: (id) =>
    set((state) => ({
      manualUnreadIds: {
        ...state.manualUnreadIds,
        [id]: true,
      },
    })),

  applyPresenceAutoAck: (items, now = Date.now()) => {
    const state = get();
    const presence: UserPresenceSnapshot = {
      windowFocused: state.windowFocused,
      lastUserInputAt: state.lastUserInputAt,
      now,
    };
    let changed = false;
    const nextWatermarks = { ...state.readWatermarks };
    for (const item of items) {
      const merged = {
        ...item,
        manualUnread: Boolean(state.manualUnreadIds[item.id] ?? item.manualUnread),
        readAt: state.readWatermarks[item.id] ?? item.readAt ?? null,
      };
      if (shouldAutoAcknowledgeAttention(merged, presence)) {
        nextWatermarks[item.id] = now;
        changed = true;
      }
    }
    if (changed) {
      persistReadWatermarks(nextWatermarks);
      set({ readWatermarks: nextWatermarks });
    }
  },
}));
