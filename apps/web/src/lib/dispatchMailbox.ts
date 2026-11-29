/**
 * Strict DP1 pure module: persistent dispatch mailbox contracts, thread grouping,
 * pending/escalation triage helpers, and stale lifecycle authority error detection.
 *
 * ZERO imports from stores/, agent/, kernel/, lan/, or platform/.
 */

export const NESTED_WORKER_MAX_DEPTH = 4;
export const MAILBOX_MAX_BODY_BYTES = 64 * 1024;
export const STALE_LIFECYCLE_AUTHORITY_PREFIX = 'stale_lifecycle_authority:';

export type MailboxMessageKind =
  | 'ask'
  | 'reply'
  | 'worker_done'
  | 'escalation'
  | 'gate';

export type MailboxMessageStatus =
  | 'pending'
  | 'delivered'
  | 'resolved'
  | 'rejected_stale';

export interface DispatchAuthorityRecord {
  dispatchId: string;
  taskId: string;
  expectedIncarnation: string;
  expectedSessionId: string | null;
  expectedPaneKey: string | null;
  depth: number;
  createdAt: number;
}

export interface MailboxMessageRecord {
  id: string;
  threadId: string;
  taskId: string;
  dispatchId: string;
  kind: MailboxMessageKind;
  senderId: string;
  recipientId: string;
  incarnation: string | null;
  sessionId: string | null;
  paneKey: string | null;
  bodyJson: string;
  replyToId: string | null;
  status: MailboxMessageStatus;
  createdAt: number;
  updatedAt: number;
}

export interface RegisterDispatchAuthorityInput {
  dispatchId: string;
  taskId: string;
  expectedIncarnation: string;
  expectedSessionId?: string | null;
  expectedPaneKey?: string | null;
  depth: number;
}

export interface MailboxSendInput {
  id?: string | null;
  threadId?: string | null;
  taskId: string;
  dispatchId: string;
  kind: MailboxMessageKind;
  senderId: string;
  recipientId: string;
  incarnation?: string | null;
  sessionId?: string | null;
  paneKey?: string | null;
  bodyJson: string;
  replyToId?: string | null;
}

export interface MailboxReplyInput {
  replyToId: string;
  senderId: string;
  recipientId?: string | null;
  bodyJson: string;
  incarnation?: string | null;
  sessionId?: string | null;
  paneKey?: string | null;
}

export interface MailboxListFilter {
  taskId?: string | null;
  threadId?: string | null;
  dispatchId?: string | null;
  recipientId?: string | null;
  senderId?: string | null;
  kind?: MailboxMessageKind | null;
  status?: MailboxMessageStatus | null;
  limit?: number | null;
}

export interface MailboxThreadGroup {
  threadId: string;
  taskId: string;
  dispatchId: string;
  messages: MailboxMessageRecord[];
  latestMessage: MailboxMessageRecord;
  pendingCount: number;
  pendingEscalationCount: number;
  rejectedStaleCount: number;
  hasWorkerDone: boolean;
  latestAt: number;
}

export interface ParsedMailboxBody {
  summary: string;
  detail: string | null;
  prettyJson: string;
  hasStructuredDetails: boolean;
}

const ACTIONABLE_PENDING_KINDS = new Set<MailboxMessageKind>([
  'ask',
  'escalation',
  'gate',
]);

const PENDING_KIND_PRIORITY: Record<MailboxMessageKind, number> = {
  escalation: 0,
  gate: 1,
  ask: 2,
  worker_done: 3,
  reply: 4,
};

function isActionablePending(message: MailboxMessageRecord): boolean {
  return message.status === 'pending' && ACTIONABLE_PENDING_KINDS.has(message.kind);
}

/**
 * Groups mailbox records by `threadId`, orders messages chronologically inside each
 * thread, and ranks threads so pending escalations and unresolved items surface first.
 */
export function groupMailboxByThread(
  messages: readonly MailboxMessageRecord[],
): MailboxThreadGroup[] {
  const buckets = new Map<string, MailboxMessageRecord[]>();

  for (const message of messages) {
    const key = message.threadId.trim() || message.id;
    const existing = buckets.get(key);
    if (existing) {
      existing.push(message);
    } else {
      buckets.set(key, [message]);
    }
  }

  const groups: MailboxThreadGroup[] = [];

  for (const [threadId, threadMessages] of buckets.entries()) {
    const sorted = [...threadMessages].sort(
      (a, b) =>
        a.createdAt - b.createdAt
        || a.updatedAt - b.updatedAt
        || a.id.localeCompare(b.id),
    );
    const latestMessage = sorted[sorted.length - 1];
    let pendingCount = 0;
    let pendingEscalationCount = 0;
    let rejectedStaleCount = 0;
    let hasWorkerDone = false;
    let latestAt = 0;

    for (const msg of sorted) {
      if (isActionablePending(msg)) {
        pendingCount += 1;
      }
      if (msg.kind === 'escalation' && msg.status === 'pending') {
        pendingEscalationCount += 1;
      }
      if (msg.status === 'rejected_stale') {
        rejectedStaleCount += 1;
      }
      if (msg.kind === 'worker_done' && msg.status !== 'rejected_stale') {
        hasWorkerDone = true;
      }
      const activityTs = Math.max(msg.createdAt, msg.updatedAt);
      if (activityTs > latestAt) {
        latestAt = activityTs;
      }
    }

    groups.push({
      threadId,
      taskId: latestMessage.taskId,
      dispatchId: latestMessage.dispatchId,
      messages: sorted,
      latestMessage,
      pendingCount,
      pendingEscalationCount,
      rejectedStaleCount,
      hasWorkerDone,
      latestAt,
    });
  }

  groups.sort(
    (a, b) =>
      Number(b.pendingEscalationCount > 0) - Number(a.pendingEscalationCount > 0)
      || Number(b.pendingCount > 0) - Number(a.pendingCount > 0)
      || b.latestAt - a.latestAt
      || a.threadId.localeCompare(b.threadId),
  );

  return groups;
}

/**
 * Returns unresolved actionable mailbox items (`ask`, `escalation`, `gate` with
 * `status === 'pending'`), prioritized by severity (`escalation` -> `gate` -> `ask`)
 * and newest timestamp first.
 */
export function filterPendingMailboxItems(
  messages: readonly MailboxMessageRecord[],
): MailboxMessageRecord[] {
  return messages
    .filter(isActionablePending)
    .sort(
      (a, b) =>
        PENDING_KIND_PRIORITY[a.kind] - PENDING_KIND_PRIORITY[b.kind]
        || b.createdAt - a.createdAt
        || a.id.localeCompare(b.id),
    );
}

/**
 * Counts unresolved `escalation` items currently awaiting operator or coordinator action.
 */
export function countPendingEscalations(
  messages: readonly MailboxMessageRecord[],
): number {
  let count = 0;
  for (const message of messages) {
    if (message.kind === 'escalation' && message.status === 'pending') {
      count += 1;
    }
  }
  return count;
}

/**
 * Detects whether an error returned by Rust `butler_mailbox_send` indicates a
 * fenced stale lifecycle authority rejection (`stale_lifecycle_authority: ...`).
 */
export function isStaleAuthorityError(error: unknown): boolean {
  if (typeof error === 'string') {
    return error.toLowerCase().includes('stale_lifecycle_authority');
  }
  if (error instanceof Error) {
    return error.message.toLowerCase().includes('stale_lifecycle_authority');
  }
  if (error && typeof error === 'object' && 'message' in error) {
    const candidate = (error as { message?: unknown }).message;
    if (typeof candidate === 'string') {
      return candidate.toLowerCase().includes('stale_lifecycle_authority');
    }
  }
  return false;
}

function readFirstStringField(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return null;
}

/**
 * Safely parses `bodyJson` into displayable summary, optional detail text,
 * and formatted JSON for inspection.
 */
export function parseMailboxBody(bodyJson: string): ParsedMailboxBody {
  const raw = bodyJson.trim();
  if (!raw) {
    return {
      summary: '',
      detail: null,
      prettyJson: '{}',
      hasStructuredDetails: false,
    };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'string') {
      const text = parsed.trim();
      return {
        summary: text,
        detail: null,
        prettyJson: JSON.stringify(parsed, null, 2),
        hasStructuredDetails: false,
      };
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const summary =
        readFirstStringField(obj, [
          'summary',
          'question',
          'message',
          'text',
          'prompt',
          'gate',
          'decision',
          'reply',
          'title',
          'result',
          'reason',
          'error',
        ]) ?? JSON.stringify(obj);
      const detail = readFirstStringField(obj, [
        'detail',
        'details',
        'context',
        'reason',
        'error',
        'nextStep',
        'note',
      ]);
      const distinctDetail = detail && detail !== summary ? detail : null;
      const keys = Object.keys(obj);
      return {
        summary,
        detail: distinctDetail,
        prettyJson: JSON.stringify(obj, null, 2),
        hasStructuredDetails: keys.length > 1 || distinctDetail !== null,
      };
    }
    const serialized = JSON.stringify(parsed, null, 2);
    return {
      summary: String(parsed),
      detail: null,
      prettyJson: serialized,
      hasStructuredDetails: Array.isArray(parsed),
    };
  } catch {
    return {
      summary: raw,
      detail: null,
      prettyJson: raw,
      hasStructuredDetails: false,
    };
  }
}

/**
 * Builds a valid JSON body string for mailbox replies.
 */
export function buildMailboxReplyBodyJson(
  text: string,
  extras?: Record<string, unknown>,
): string {
  const trimmed = text.trim();
  return JSON.stringify(extras ? { ...extras, text: trimmed } : { text: trimmed });
}
