import { create } from 'zustand';
import type { RcMessage } from '@rcx/rc-client';
import type { MessageFollowupSource } from './messageFollowupRoom';

type Status = 'following' | 'decision' | 'done' | 'retrying' | 'unavailable' | 'needs_setup';

export interface FollowupQuestionResolution {
  answer: string;
  answeredBy: string;
  channel: 'room' | 'dm' | 'panel';
  answeredAt: number;
}

export interface FollowupDeliveredReceipt {
  messageId: string;
  rid: string;
  rootId: string;
  deliveredAt: number;
  text: string;
}

export interface FollowupFreezeState {
  at: number;
  reason: string;
  channel: 'room' | 'dm' | 'panel';
}

export interface FollowupRecord extends MessageFollowupSource {
  status: Status;
  reviewed?: string;
  question?: {
    id: string;
    text: string;
    priorOwnerReplyIds?: string[];
    deciderId?: string;
    requirementsVersion?: number;
    resolution?: FollowupQuestionResolution;
  };
  pending?: { id: string; text: string; question?: string; priorOwnerReplyIds?: string[]; reviewed: string };
  frozen?: FollowupFreezeState;
  deliveredReceipt?: FollowupDeliveredReceipt;
  linkedCardId?: string;
  sourcePreview?: string;
  updatedAt?: number;
  attempts?: number;
  retryAt?: number;
}

const prefix = 'rcx-message-followup-v1/';
export const recordKey = (s: MessageFollowupSource) =>
  prefix + [s.accountScope, s.rid, s.sourceId].map(encodeURIComponent).join('/');

const useRecords = create<{ scope: string | null; byKey: Record<string, FollowupRecord> }>(
  () => ({ scope: null, byKey: {} }),
);

export function useMessageFollowupStatus(message: RcMessage): Status | null {
  return useRecords(({ byKey, scope }) => scope ? byKey[recordKey({
    accountScope: scope, rid: message.rid, sourceId: message._id, rootId: message.tmid || message._id,
  })]?.status ?? null : null);
}

export function useMessageFollowupRecord(message: Pick<RcMessage, '_id' | 'rid' | 'tmid'>): FollowupRecord | null {
  return useRecords(({ byKey, scope }) =>
    scope
      ? byKey[
          recordKey({
            accountScope: scope,
            rid: message.rid,
            sourceId: message._id,
            rootId: message.tmid || message._id,
          })
        ] ?? null
      : null,
  );
}

export function useAllFollowupRecords(): FollowupRecord[] {
  const byKey = useRecords((state) => state.byKey);
  return Object.values(byKey);
}

export function readRecord(key: string): FollowupRecord | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as FollowupRecord;
    if (!record?.rootId || recordKey(record) !== key ||
        !['following', 'decision', 'done', 'retrying', 'unavailable', 'needs_setup'].includes(record.status)) return null;
    return record;
  } catch { return null; }
}

export function hydrateFollowups(scope: string | null): void {
  const byKey: Record<string, FollowupRecord> = {};
  if (scope) {
    const start = prefix + encodeURIComponent(scope) + '/';
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(start)) continue;
      const record = readRecord(key);
      if (record) byKey[key] = record;
    }
  }
  useRecords.setState({ scope, byKey });
}

export function saveFollowup(record: FollowupRecord): void {
  const key = recordKey(record);
  const stamped: FollowupRecord = { ...record, updatedAt: record.updatedAt ?? Date.now() };
  localStorage.setItem(key, JSON.stringify(stamped));
  const { byKey, scope } = useRecords.getState();
  if (scope === stamped.accountScope) useRecords.setState({ byKey: { ...byKey, [key]: stamped } });
}

export const followupRecords = () => Object.values(useRecords.getState().byKey);
export const isFollowupStorageChange = (key: string | null) => key === null || key.startsWith(prefix);
