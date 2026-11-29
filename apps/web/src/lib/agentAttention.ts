export type AttentionBucket = 'needs_you' | 'working' | 'done' | 'idle';

export type AttentionSourceKind =
  | 'butler_approval'
  | 'acp_permission'
  | 'hook_permission'
  | 'work_card'
  | 'external_lock'
  | 'external_git'
  | 'pty_osc'
  | 'hook_event';

export type AttentionSeverity = 'high' | 'medium' | 'info';

export type AttentionTargetView = 'conversation' | 'kanban' | 'acp-hub' | 'assistant';

export interface AttentionItem {
  id: string;
  sourceKind: AttentionSourceKind;
  bucket: AttentionBucket;
  severity: AttentionSeverity;
  title: string;
  summary: string;
  workspaceRoot?: string | null;
  provider?: string | null;
  targetView: AttentionTargetView;
  targetId?: string | null;
  requestId?: string | null;
  stateStartedAt: number;
  updatedAt: number;
  manualUnread?: boolean;
  readAt?: number | null;
}

export interface UserPresenceSnapshot {
  windowFocused: boolean;
  lastUserInputAt: number;
  now: number;
}

export const DESKTOP_AWAY_MS = 60_000;

const BUCKET_RANK: Record<AttentionBucket, number> = {
  needs_you: 0,
  done: 1,
  working: 2,
  idle: 3,
};

const SEVERITY_RANK: Record<AttentionSeverity, number> = {
  high: 0,
  medium: 1,
  info: 2,
};

/**
 * Presence-gated anti-false-dismissal:
 * - Never auto-dismiss active `needs_you` items (approvals, blockers, questions).
 * - Never auto-dismiss items explicitly pinned as unread by the user.
 * - Only auto-acknowledge `done` notifications when the window is focused AND
 *   recent real keyboard/pointer activity happened AFTER `stateStartedAt`.
 */
export function shouldAutoAcknowledgeAttention(
  item: Pick<AttentionItem, 'bucket' | 'stateStartedAt' | 'manualUnread' | 'readAt'>,
  presence: UserPresenceSnapshot,
  awayWindowMs = DESKTOP_AWAY_MS,
): boolean {
  if (item.manualUnread) return false;
  if (item.readAt != null && item.readAt >= item.stateStartedAt) return false;
  if (item.bucket !== 'done') return false;
  if (!presence.windowFocused) return false;
  if (presence.lastUserInputAt <= item.stateStartedAt) return false;
  if (presence.now - presence.lastUserInputAt > awayWindowMs) return false;
  return true;
}

export function isAttentionUnread(
  item: Pick<AttentionItem, 'bucket' | 'stateStartedAt' | 'manualUnread' | 'readAt'>,
): boolean {
  if (item.manualUnread) return true;
  if (item.bucket === 'needs_you') return true;
  if (item.bucket === 'done') {
    return item.readAt == null || item.readAt < item.stateStartedAt;
  }
  return false;
}

export function sortAttentionItems(items: readonly AttentionItem[]): AttentionItem[] {
  return [...items].sort((a, b) => {
    const bucketDiff = BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket];
    if (bucketDiff !== 0) return bucketDiff;
    const unreadDiff = Number(isAttentionUnread(b)) - Number(isAttentionUnread(a));
    if (unreadDiff !== 0) return unreadDiff;
    const severityDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (severityDiff !== 0) return severityDiff;
    return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
  });
}

export function normalizeHookStateToBucket(rawState: string): AttentionBucket {
  const normalized = rawState.trim().toLowerCase();
  if (normalized === 'blocked' || normalized === 'waiting' || normalized === 'needs_you' || normalized === 'waiting_approval' || normalized === 'waiting_input') {
    return 'needs_you';
  }
  if (normalized === 'working' || normalized === 'running' || normalized === 'monitoring') {
    return 'working';
  }
  if (normalized === 'done' || normalized === 'completed' || normalized === 'finished') {
    return 'done';
  }
  return 'idle';
}
