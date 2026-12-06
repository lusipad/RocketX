/**
 * Strict DP4 Zustand store: per-account-scope veto-to-`/correct` teaching
 * feedback records, escalated rule mappings, and dismissed cluster timestamps.
 *
 * DSM Rules (DP4):
 * - Imports ONLY from `zustand` and `../lib/*`.
 * - MUST NOT import from `stores/*`, `lib/client.ts`, `agent/`, `kernel/`,
 *   `lan/`, `platform/`, or direct Tauri SDKs.
 * - Every action receives an explicit `accountScope: string`.
 */

import { create } from 'zustand';
import { containsAnySecret } from '../lib/botLookAround';
import {
  clusterRecurrentVetoReasons,
  isVetoReasonTag,
  RECURRENT_VETO_THRESHOLD,
  type ActionableVetoReasonTag,
  type VetoFeedbackRecord,
  type VetoReasonTag,
} from '../lib/ketchupFeed';

export const VETO_FEEDBACK_STORAGE_PREFIX = 'rcx-veto-feedback-v1';
export const MAX_VETO_FEEDBACK_RECORDS = 200;

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const REDACTED_TITLE = '[redacted]';
const MAX_TARGET_TITLE_LENGTH = 200;
const MAX_NOTE_LENGTH = 400;
const MAX_ID_LENGTH = 128;

const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;
const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;

const FORBIDDEN_MAP_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export interface RecordVetoFeedbackInput {
  botId: string;
  reasonTag: VetoReasonTag;
  note?: string | null;
  targetTitle: string;
  vetoActionId?: string | null;
  suggestionId?: string | null;
  nowMs?: number;
}

export interface RecordVetoFeedbackResult {
  record: VetoFeedbackRecord;
  clusterCount: number;
  reachedEscalationThreshold: boolean;
}

export interface VetoFeedbackState {
  accountScope: string;
  hydrated: boolean;
  records: VetoFeedbackRecord[];
  escalatedByTag: Record<string, string>;
  dismissedAtByTag: Record<string, number>;
}

export interface VetoFeedbackActions {
  hydrate: (accountScope: string, force?: boolean) => void;
  recordFeedback: (
    accountScope: string,
    input: RecordVetoFeedbackInput,
  ) => RecordVetoFeedbackResult;
  markClusterEscalated: (
    accountScope: string,
    reasonTag: Exclude<VetoReasonTag, 'skip_only'>,
    ruleId: string,
  ) => void;
  dismissCluster: (
    accountScope: string,
    reasonTag: Exclude<VetoReasonTag, 'skip_only'>,
    nowMs?: number,
  ) => void;
  resetForScope: (accountScope: string) => void;
}

export type VetoFeedbackStore = VetoFeedbackState & VetoFeedbackActions;

interface PersistedVetoFeedbackBucket {
  records: VetoFeedbackRecord[];
  escalatedByTag: Record<string, string>;
  dismissedAtByTag: Record<string, number>;
}

const memoryFallbackBuckets = new Map<string, PersistedVetoFeedbackBucket>();
let localIdCounter = 0;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isSafeMapKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_MAP_KEYS.has(key);
}

function isActionableVetoReasonTag(value: unknown): value is ActionableVetoReasonTag {
  return isVetoReasonTag(value) && value !== 'skip_only';
}

function normalizeAccountScope(accountScope: string): string {
  const trimmed = typeof accountScope === 'string' ? accountScope.trim() : '';
  const scope = trimmed || DEFAULT_LOCAL_SCOPE;
  if (scope.length > 256 || CONTROL_CHAR_TEST_RE.test(scope)) {
    throw new Error('accountScope must be 1..=256 characters with no control characters');
  }
  return scope;
}

function normalizeRequiredBotId(botId: string): string {
  const trimmed = typeof botId === 'string' ? botId.trim() : '';
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || CONTROL_CHAR_TEST_RE.test(trimmed)) {
    throw new Error('botId must be a non-empty string with no control characters');
  }
  if (!isSafeMapKey(trimmed)) {
    throw new Error('botId uses a reserved key name');
  }
  if (containsAnySecret(botId) || containsAnySecret(trimmed)) {
    throw new Error('botId must not contain secrets or credentials');
  }
  return trimmed;
}

function normalizeTimestamp(value?: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return Date.now();
}

function sanitizeSingleLine(value: string, maxLength: number): string {
  return value
    .replace(WHITESPACE_CONTROL_RE, ' ')
    .replace(ALL_CONTROL_CHAR_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function sanitizeMultiline(value: string, maxLength: number): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeOptionalNote(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (containsAnySecret(value)) return undefined;
  const cleaned = sanitizeMultiline(value, MAX_NOTE_LENGTH);
  if (!cleaned || containsAnySecret(cleaned)) return undefined;
  return cleaned;
}

function sanitizeTargetTitle(value: string | null | undefined): string {
  if (typeof value !== 'string') return '(untitled)';
  if (containsAnySecret(value)) return REDACTED_TITLE;
  const cleaned = sanitizeSingleLine(value, MAX_TARGET_TITLE_LENGTH);
  if (!cleaned) return '(untitled)';
  if (containsAnySecret(cleaned)) return REDACTED_TITLE;
  return cleaned;
}

function sanitizeOptionalId(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (containsAnySecret(value)) return undefined;
  const cleaned = sanitizeSingleLine(value, MAX_ID_LENGTH);
  if (!cleaned || containsAnySecret(cleaned)) return undefined;
  return cleaned;
}

function storageKeyForScope(scope: string): string {
  return `${VETO_FEEDBACK_STORAGE_PREFIX}:${scope}`;
}

function createEmptyBucket(): PersistedVetoFeedbackBucket {
  return {
    records: [],
    escalatedByTag: {},
    dismissedAtByTag: {},
  };
}

function createInitialState(rawScope = DEFAULT_LOCAL_SCOPE): VetoFeedbackState {
  const scope = normalizeAccountScope(rawScope);
  return {
    accountScope: scope,
    hydrated: false,
    records: [],
    escalatedByTag: {},
    dismissedAtByTag: {},
  };
}

function cloneBucket(bucket: PersistedVetoFeedbackBucket): PersistedVetoFeedbackBucket {
  return {
    records: bucket.records.map((rec) => ({ ...rec })),
    escalatedByTag: { ...bucket.escalatedByTag },
    dismissedAtByTag: { ...bucket.dismissedAtByTag },
  };
}

function enforceFifoCap(records: VetoFeedbackRecord[]): VetoFeedbackRecord[] {
  if (records.length <= MAX_VETO_FEEDBACK_RECORDS) {
    return records;
  }
  return records.slice(records.length - MAX_VETO_FEEDBACK_RECORDS);
}

function sanitizePersistedRecords(raw: unknown, scope: string): VetoFeedbackRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: VetoFeedbackRecord[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (!isVetoReasonTag(rec.reasonTag)) continue;
    if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt) || rec.createdAt < 0) {
      continue;
    }
    const id = sanitizeOptionalId(typeof rec.id === 'string' ? rec.id : undefined);
    const botId = sanitizeOptionalId(typeof rec.botId === 'string' ? rec.botId : undefined);
    if (!id || !botId || !isSafeMapKey(botId)) continue;

    const targetTitle = sanitizeTargetTitle(
      typeof rec.targetTitle === 'string' ? rec.targetTitle : undefined,
    );
    const note = sanitizeOptionalNote(typeof rec.note === 'string' ? rec.note : undefined);
    const vetoActionId = sanitizeOptionalId(
      typeof rec.vetoActionId === 'string' ? rec.vetoActionId : undefined,
    );
    const suggestionId = sanitizeOptionalId(
      typeof rec.suggestionId === 'string' ? rec.suggestionId : undefined,
    );

    out.push({
      id,
      accountScope: scope,
      botId,
      reasonTag: rec.reasonTag,
      ...(note !== undefined ? { note } : {}),
      targetTitle,
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
      ...(suggestionId !== undefined ? { suggestionId } : {}),
      createdAt: Math.floor(rec.createdAt),
    });
  }
  return enforceFifoCap(out);
}

function sanitizeEscalatedMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of Object.keys(obj)) {
    if (!isActionableVetoReasonTag(key) || !isSafeMapKey(key)) continue;
    const val = obj[key];
    const safeRuleId = sanitizeOptionalId(typeof val === 'string' ? val : undefined);
    if (safeRuleId) {
      out[key] = safeRuleId;
    }
  }
  return out;
}

function sanitizeDismissedMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const key of Object.keys(obj)) {
    if (!isActionableVetoReasonTag(key) || !isSafeMapKey(key)) continue;
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      out[key] = Math.floor(val);
    }
  }
  return out;
}

function loadScopeBucket(scope: string): PersistedVetoFeedbackBucket {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedVetoFeedbackBucket>;
        return {
          records: sanitizePersistedRecords(parsed.records, scope),
          escalatedByTag: sanitizeEscalatedMap(parsed.escalatedByTag),
          dismissedAtByTag: sanitizeDismissedMap(parsed.dismissedAtByTag),
        };
      }
      return createEmptyBucket();
    }
  } catch {
    // Fall back to in-memory scope map when localStorage is unavailable or corrupt.
  }

  const existing = memoryFallbackBuckets.get(scope);
  if (existing) {
    return cloneBucket(existing);
  }
  const empty = createEmptyBucket();
  memoryFallbackBuckets.set(scope, cloneBucket(empty));
  return empty;
}

function saveScopeBucket(scope: string, bucket: PersistedVetoFeedbackBucket): void {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(bucket));
      return;
    }
  } catch {
    // Fall back to in-memory scope map when localStorage rejects writes.
  }
  memoryFallbackBuckets.set(scope, cloneBucket(bucket));
}

function deleteScopeBucket(scope: string): void {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors and still clear in-memory fallback.
  }
  memoryFallbackBuckets.delete(scope);
}

function resolveBucketForScope(
  state: VetoFeedbackState,
  scope: string,
): PersistedVetoFeedbackBucket {
  if (state.hydrated && state.accountScope === scope) {
    return {
      records: state.records,
      escalatedByTag: state.escalatedByTag,
      dismissedAtByTag: state.dismissedAtByTag,
    };
  }
  return loadScopeBucket(scope);
}

function nextFeedbackId(nowMs: number): string {
  localIdCounter += 1;
  return `vf-${nowMs.toString(36)}-${localIdCounter.toString(36)}`;
}

export const useVetoFeedback = create<VetoFeedbackStore>((set, get) => ({
  ...createInitialState(),

  hydrate: (rawScope, force = false) => {
    const scope = normalizeAccountScope(rawScope);
    const current = get();
    if (!force && current.hydrated && current.accountScope === scope) {
      return;
    }
    const bucket = loadScopeBucket(scope);
    set({
      accountScope: scope,
      hydrated: true,
      records: bucket.records,
      escalatedByTag: bucket.escalatedByTag,
      dismissedAtByTag: bucket.dismissedAtByTag,
    });
  },

  recordFeedback: (rawScope, input) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeRequiredBotId(input.botId);
    if (!isVetoReasonTag(input.reasonTag)) {
      throw new Error(`Invalid veto reasonTag: ${String(input.reasonTag)}`);
    }

    const createdAt = normalizeTimestamp(input.nowMs);
    const note = sanitizeOptionalNote(input.note);
    const targetTitle = sanitizeTargetTitle(input.targetTitle);
    const vetoActionId = sanitizeOptionalId(input.vetoActionId);
    const suggestionId = sanitizeOptionalId(input.suggestionId);

    const record: VetoFeedbackRecord = {
      id: nextFeedbackId(createdAt),
      accountScope: scope,
      botId,
      reasonTag: input.reasonTag,
      ...(note !== undefined ? { note } : {}),
      targetTitle,
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
      ...(suggestionId !== undefined ? { suggestionId } : {}),
      createdAt,
    };

    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const nextRecords = enforceFifoCap([...bucket.records, record]);
    const nextBucket: PersistedVetoFeedbackBucket = {
      ...bucket,
      records: nextRecords,
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: true,
        records: nextBucket.records,
        escalatedByTag: nextBucket.escalatedByTag,
        dismissedAtByTag: nextBucket.dismissedAtByTag,
      };
    });

    if (input.reasonTag === 'skip_only') {
      return {
        record,
        clusterCount: 0,
        reachedEscalationThreshold: false,
      };
    }

    const clusters = clusterRecurrentVetoReasons(nextRecords, {
      threshold: 1,
      escalatedByTag: nextBucket.escalatedByTag,
      dismissedAtByTag: nextBucket.dismissedAtByTag,
    });
    const matched = clusters.find((c) => c.reasonTag === input.reasonTag);
    const clusterCount = matched?.count ?? 0;
    const alreadyEscalated =
      hasOwn(nextBucket.escalatedByTag, input.reasonTag) &&
      nextBucket.escalatedByTag[input.reasonTag].length > 0;

    return {
      record,
      clusterCount,
      reachedEscalationThreshold:
        !alreadyEscalated && clusterCount >= RECURRENT_VETO_THRESHOLD,
    };
  },

  markClusterEscalated: (rawScope, reasonTag, rawRuleId) => {
    const scope = normalizeAccountScope(rawScope);
    if (!isActionableVetoReasonTag(reasonTag)) {
      throw new Error(`Cannot escalate non-actionable reasonTag: ${String(reasonTag)}`);
    }
    const ruleId = sanitizeOptionalId(rawRuleId);
    if (!ruleId) {
      throw new Error('ruleId must be a non-empty, secret-free identifier');
    }

    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const nextBucket: PersistedVetoFeedbackBucket = {
      ...bucket,
      escalatedByTag: {
        ...bucket.escalatedByTag,
        [reasonTag]: ruleId,
      },
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: true,
        records: nextBucket.records,
        escalatedByTag: nextBucket.escalatedByTag,
        dismissedAtByTag: nextBucket.dismissedAtByTag,
      };
    });
  },

  dismissCluster: (rawScope, reasonTag, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    if (!isActionableVetoReasonTag(reasonTag)) {
      throw new Error(`Cannot dismiss non-actionable reasonTag: ${String(reasonTag)}`);
    }
    const safeNow = normalizeTimestamp(nowMs);

    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const nextBucket: PersistedVetoFeedbackBucket = {
      ...bucket,
      dismissedAtByTag: {
        ...bucket.dismissedAtByTag,
        [reasonTag]: safeNow,
      },
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: true,
        records: nextBucket.records,
        escalatedByTag: nextBucket.escalatedByTag,
        dismissedAtByTag: nextBucket.dismissedAtByTag,
      };
    });
  },

  resetForScope: (rawScope) => {
    const scope = normalizeAccountScope(rawScope);
    deleteScopeBucket(scope);
    set((state) => {
      if (state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: false,
        records: [],
        escalatedByTag: {},
        dismissedAtByTag: {},
      };
    });
  },
}));
