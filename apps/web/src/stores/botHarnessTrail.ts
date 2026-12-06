/**
 * Strict DP4 Zustand store: per-account-scope Bot append-only `decisions.tsv`
 * decision log cache/bridge, cross-model `Attention` review reports, and
 * `/reflect` / `/automate-me` diff evolution proposals with dismissal memory.
 *
 * DSM Rules (DP4):
 * - Imports ONLY from `zustand`, `../lib/*`, and `../platform/desktopCommands`.
 * - MUST NOT import from `stores/*`, `lib/client.ts`, `agent/`, `kernel/`,
 *   `lan/`, or direct Tauri SDKs.
 * - Every action receives an explicit `accountScope: string`.
 */

import { create } from 'zustand';
import {
  DECISION_LOG_CELL_LIMITS,
  isBotTrailAttentionSeverity,
  isReflectProposalSource,
  isReflectProposalStatus,
  isReflectProposalTarget,
  MAX_DECISION_LOG_LOCAL_ENTRIES,
  MAX_TRAIL_ATTENTION_FLAGS,
  sanitizeTsvCell,
  validateDecisionLogInput,
  type BotDecisionLogEntry,
  type BotDecisionLogInput,
  type BotReflectProposal,
  type BotReflectProposalDraft,
  type BotTrailAttentionFlag,
  type BotTrailReviewReport,
} from '../lib/botHarnessTrail';
import { containsAnySecret } from '../lib/botLookAround';
import { isTauri, isTauriRuntime } from '../lib/http';
import {
  appendButlerBotDecisionLog,
  listButlerBotDecisionLog,
} from '../platform/desktopCommands';

export const BOT_HARNESS_TRAIL_STORAGE_PREFIX = 'rcx-bot-harness-trail-v1';
export const MAX_LOCAL_DECISION_ENTRIES_PER_BOT = MAX_DECISION_LOG_LOCAL_ENTRIES;
export const MAX_REVIEW_REPORTS_PER_BOT = 10;
export const MAX_REFLECT_PROPOSALS_PER_SCOPE = 60;
export const MAX_DISMISSED_PROPOSAL_KEYS_PER_SCOPE = 200;
export const DEFAULT_DECISION_LOG_LIST_LIMIT = 50;

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const REDACTED_TEXT = '[redacted]';
const MAX_SCOPE_LENGTH = 256;
const MAX_ID_LENGTH = 128;
const MAX_DEDUPE_KEY_LENGTH = 300;
const MAX_TITLE_LENGTH = 160;
const MAX_RATIONALE_LENGTH = 400;
const MAX_EXCERPT_LENGTH = 600;
const MAX_REVIEW_SUMMARY_LENGTH = 300;
const MAX_ERROR_LENGTH = 300;
const MAX_FLAG_SUMMARY_LENGTH = 320;
const MAX_FLAG_ROW_REF_LENGTH = 64;

const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;
const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const ZERO_WIDTH_SEP_RE = /[\u00ad\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;

const FORBIDDEN_MAP_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export interface BotHarnessTrailState {
  accountScope: string;
  hydrated: boolean;
  /** Monotonic mutation counter bumped on entry/review/proposal updates. */
  revision: number;
  /** Per-bot decision log rows (newest-first, bounded to 200/bot). */
  entriesByBotId: Record<string, BotDecisionLogEntry[]>;
  /** Per-bot cross-model Attention review reports (newest-first, bounded to 10/bot). */
  reviewReportsByBotId: Record<string, BotTrailReviewReport[]>;
  /** Scope-wide `/reflect` & `/automate-me` diff proposals (FIFO bounded to 60/scope). */
  proposals: BotReflectProposal[];
  /** Dismissed proposal dedupeKeys -> dismissedAt timestamp (FIFO bounded to 200/scope). */
  dismissedProposalKeys: Record<string, number>;
  /** Per-bot async loading indicators for `loadEntries`. */
  loadingByBotId: Record<string, boolean>;
  /** Last non-fatal error code/message for UI display. */
  error: string | null;
}

export interface BotHarnessTrailActions {
  hydrate: (accountScope: string, force?: boolean) => void;
  loadEntries: (
    accountScope: string,
    botId: string,
    limit?: number,
  ) => Promise<BotDecisionLogEntry[]>;
  appendEntry: (
    accountScope: string,
    botId: string,
    input: BotDecisionLogInput,
  ) => Promise<BotDecisionLogEntry | null>;
  recordReviewReport: (
    accountScope: string,
    botId: string,
    report: BotTrailReviewReport,
  ) => void;
  upsertProposals: (
    accountScope: string,
    drafts: ReadonlyArray<BotReflectProposalDraft>,
    nowMs?: number,
  ) => BotReflectProposal[];
  resolveProposal: (
    accountScope: string,
    proposalId: string,
    status: 'accepted' | 'dismissed',
    nowMs?: number,
  ) => BotReflectProposal | null;
  resetForScope: (accountScope: string) => void;
}

export type BotHarnessTrailStore = BotHarnessTrailState & BotHarnessTrailActions;

interface PersistedTrailScopeBucket {
  entriesByBotId: Record<string, BotDecisionLogEntry[]>;
  reviewReportsByBotId: Record<string, BotTrailReviewReport[]>;
  proposals: BotReflectProposal[];
  dismissedProposalKeys: Record<string, number>;
}

const memoryFallbackBuckets = new Map<string, PersistedTrailScopeBucket>();
const botLoadGeneration = new Map<string, number>();
let localIdCounter = 0;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafeMapKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_MAP_KEYS.has(key);
}

function isDesktopTauriEnv(): boolean {
  return Boolean(isTauri || isTauriRuntime());
}

function normalizeAccountScope(accountScope: string): string {
  const trimmed = typeof accountScope === 'string' ? accountScope.trim() : '';
  const scope = trimmed || DEFAULT_LOCAL_SCOPE;
  if (scope.length > MAX_SCOPE_LENGTH || CONTROL_CHAR_TEST_RE.test(scope)) {
    throw new Error('accountScope must be 1..=256 characters with no control characters');
  }
  return scope;
}

function tryNormalizeAccountScope(accountScope: string): string | null {
  try {
    return normalizeAccountScope(accountScope);
  } catch {
    return null;
  }
}

function tryNormalizeBotId(botId: string): string | null {
  if (typeof botId !== 'string') return null;
  const trimmed = botId.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || CONTROL_CHAR_TEST_RE.test(trimmed)) {
    return null;
  }
  if (!isSafeMapKey(trimmed)) return null;
  if (containsAnySecret(botId) || containsAnySecret(trimmed)) return null;
  return trimmed;
}

function normalizeTimestamp(value?: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return Date.now();
}

function clampListLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return DEFAULT_DECISION_LOG_LIST_LIMIT;
  }
  return Math.min(MAX_LOCAL_DECISION_ENTRIES_PER_BOT, Math.max(1, Math.floor(limit)));
}

function sliceSafeUtf16(value: string, maxLen: number): string {
  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 0;
  if (limit === 0) return '';
  if (value.length <= limit) return value;
  let end = limit;
  if (end > 0) {
    const lastCode = value.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return value.slice(0, end);
}

function sanitizeSingleLine(value: string, maxLen: number): string {
  const cleaned = value
    .replace(WHITESPACE_CONTROL_RE, ' ')
    .replace(ALL_CONTROL_CHAR_RE, '')
    .replace(ZERO_WIDTH_SEP_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return sliceSafeUtf16(cleaned, maxLen).trimEnd();
}

function sanitizeMultiline(value: string, maxLen: number): string {
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .replace(ZERO_WIDTH_SEP_RE, '')
    .trim();
  return sliceSafeUtf16(cleaned, maxLen).trimEnd();
}

function sanitizeAndRedact(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  if (containsAnySecret(value)) return REDACTED_TEXT;
  const cleaned = sanitizeSingleLine(value, maxLen);
  if (!cleaned) return '';
  if (containsAnySecret(cleaned)) return REDACTED_TEXT;
  return cleaned;
}

function sanitizeSecretFreeSingleLine(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  if (containsAnySecret(value)) return null;
  const cleaned = sanitizeSingleLine(value, maxLen);
  if (!cleaned || containsAnySecret(cleaned)) return null;
  return cleaned;
}

function sanitizeSecretFreeMultiline(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  if (containsAnySecret(value)) return null;
  const cleaned = sanitizeMultiline(value, maxLen);
  if (!cleaned || containsAnySecret(cleaned)) return null;
  return cleaned;
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown_error';
  return sanitizeAndRedact(raw, MAX_ERROR_LENGTH) || 'unknown_error';
}

function sanitizeDecisionEntry(raw: unknown): BotDecisionLogEntry | null {
  if (!isPlainRecord(raw)) return null;
  const cleanCell = (val: unknown, maxLen: number): string => {
    if (typeof val !== 'string') return '';
    if (containsAnySecret(val)) return REDACTED_TEXT;
    const cleaned = sanitizeTsvCell(val, maxLen);
    if (!cleaned) return '';
    if (containsAnySecret(cleaned)) return REDACTED_TEXT;
    return cleaned;
  };

  const ts = cleanCell(raw.ts, DECISION_LOG_CELL_LIMITS.ts);
  const phase = cleanCell(raw.phase, DECISION_LOG_CELL_LIMITS.phase);
  const decision = cleanCell(raw.decision, DECISION_LOG_CELL_LIMITS.decision);
  if (!ts || !phase || !decision) return null;

  return {
    ts,
    phase,
    decision,
    why: cleanCell(raw.why, DECISION_LOG_CELL_LIMITS.why),
    evidence: cleanCell(raw.evidence, DECISION_LOG_CELL_LIMITS.evidence),
    result: cleanCell(raw.result, DECISION_LOG_CELL_LIMITS.result),
  };
}

function sanitizeAttentionFlag(raw: unknown): BotTrailAttentionFlag | null {
  if (!isPlainRecord(raw)) return null;
  if (!isBotTrailAttentionSeverity(raw.severity)) return null;
  const summary = sanitizeAndRedact(raw.summary, MAX_FLAG_SUMMARY_LENGTH);
  if (!summary) return null;
  const rowRef =
    typeof raw.rowRef === 'string'
      ? sanitizeAndRedact(raw.rowRef, MAX_FLAG_ROW_REF_LENGTH) || undefined
      : undefined;
  return {
    severity: raw.severity,
    ...(rowRef !== undefined ? { rowRef } : {}),
    summary,
  };
}

function sanitizeReviewReport(raw: unknown, forcedBotId?: string): BotTrailReviewReport | null {
  if (!isPlainRecord(raw)) return null;
  const botId = forcedBotId ?? tryNormalizeBotId(typeof raw.botId === 'string' ? raw.botId : '');
  if (!botId) return null;

  const reviewedAt = normalizeTimestamp(
    typeof raw.reviewedAt === 'number' ? raw.reviewedAt : undefined,
  );
  const id =
    sanitizeSecretFreeSingleLine(raw.id, MAX_ID_LENGTH) ??
    nextLocalId('trail-rev', reviewedAt);
  const reviewedBy = sanitizeAndRedact(raw.reviewedBy, 80) || 'reviewer';
  const vendor = sanitizeAndRedact(raw.vendor, 32) || 'other';
  const heterogeneous = Boolean(raw.heterogeneous);
  const rowCount =
    typeof raw.rowCount === 'number' && Number.isFinite(raw.rowCount) && raw.rowCount >= 0
      ? Math.floor(raw.rowCount)
      : 0;

  const flags: BotTrailAttentionFlag[] = [];
  if (Array.isArray(raw.flags)) {
    for (let i = 0; i < raw.flags.length; i += 1) {
      if (flags.length >= MAX_TRAIL_ATTENTION_FLAGS) break;
      const flag = sanitizeAttentionFlag(raw.flags[i]);
      if (flag) flags.push(flag);
    }
  }

  const summary =
    typeof raw.summary === 'string'
      ? sanitizeAndRedact(raw.summary, MAX_REVIEW_SUMMARY_LENGTH) || undefined
      : undefined;
  const error =
    typeof raw.error === 'string'
      ? sanitizeAndRedact(raw.error, MAX_ERROR_LENGTH) || undefined
      : undefined;
  const noFlags = flags.length === 0 && Boolean(raw.noFlags);

  return {
    id,
    botId,
    reviewedBy,
    vendor,
    heterogeneous,
    reviewedAt,
    rowCount,
    flags,
    noFlags,
    ...(summary !== undefined ? { summary } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

function sanitizePersistedProposal(raw: unknown): BotReflectProposal | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isReflectProposalSource(raw.source) ||
    !isReflectProposalTarget(raw.targetKind) ||
    !isReflectProposalStatus(raw.status)
  ) {
    return null;
  }

  const id = sanitizeSecretFreeSingleLine(raw.id, MAX_ID_LENGTH);
  const botId = tryNormalizeBotId(typeof raw.botId === 'string' ? raw.botId : '');
  const dedupeKey = sanitizeSecretFreeSingleLine(raw.dedupeKey, MAX_DEDUPE_KEY_LENGTH);
  const title = sanitizeSecretFreeSingleLine(raw.title, MAX_TITLE_LENGTH);
  const rationale = sanitizeSecretFreeSingleLine(raw.rationale, MAX_RATIONALE_LENGTH) ?? '';
  const beforeExcerpt =
    sanitizeSecretFreeMultiline(raw.beforeExcerpt, MAX_EXCERPT_LENGTH) ?? '';
  const afterExcerpt = sanitizeSecretFreeMultiline(raw.afterExcerpt, MAX_EXCERPT_LENGTH);

  if (!id || !botId || !dedupeKey || !isSafeMapKey(dedupeKey) || !title || !afterExcerpt) {
    return null;
  }
  if (typeof raw.rationale === 'string' && raw.rationale.trim() && !rationale) {
    return null;
  }
  if (typeof raw.beforeExcerpt === 'string' && raw.beforeExcerpt.trim() && !beforeExcerpt) {
    return null;
  }

  let reasonTag: string | undefined;
  if (raw.reasonTag !== undefined && raw.reasonTag !== null) {
    const cleanTag = sanitizeSecretFreeSingleLine(raw.reasonTag, 64);
    if (!cleanTag) return null;
    reasonTag = cleanTag;
  }

  const evidenceCount =
    typeof raw.evidenceCount === 'number' &&
    Number.isFinite(raw.evidenceCount) &&
    raw.evidenceCount >= 0
      ? Math.floor(raw.evidenceCount)
      : 0;
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? Math.floor(raw.createdAt)
      : 0;
  const resolvedAt =
    typeof raw.resolvedAt === 'number' && Number.isFinite(raw.resolvedAt) && raw.resolvedAt >= 0
      ? Math.floor(raw.resolvedAt)
      : undefined;

  return {
    id,
    dedupeKey,
    botId,
    source: raw.source,
    targetKind: raw.targetKind,
    title,
    rationale,
    evidenceCount,
    beforeExcerpt,
    afterExcerpt,
    status: raw.status,
    createdAt,
    ...(resolvedAt !== undefined ? { resolvedAt } : {}),
    ...(reasonTag !== undefined ? { reasonTag } : {}),
  };
}

function enforceProposalCap(proposals: BotReflectProposal[]): BotReflectProposal[] {
  if (proposals.length <= MAX_REFLECT_PROPOSALS_PER_SCOPE) return proposals;
  return proposals.slice(proposals.length - MAX_REFLECT_PROPOSALS_PER_SCOPE);
}

function enforceDismissedKeysCap(keys: Record<string, number>): Record<string, number> {
  const entries = Object.entries(keys).filter(
    ([key, ts]) =>
      isSafeMapKey(key) &&
      key.length <= MAX_DEDUPE_KEY_LENGTH &&
      !CONTROL_CHAR_TEST_RE.test(key) &&
      !containsAnySecret(key) &&
      typeof ts === 'number' &&
      Number.isFinite(ts) &&
      ts >= 0,
  );
  if (entries.length <= MAX_DISMISSED_PROPOSAL_KEYS_PER_SCOPE) {
    const clean: Record<string, number> = {};
    for (const [key, ts] of entries) {
      clean[key] = Math.floor(ts);
    }
    return clean;
  }
  entries.sort((a, b) => a[1] - b[1]);
  const kept = entries.slice(entries.length - MAX_DISMISSED_PROPOSAL_KEYS_PER_SCOPE);
  const out: Record<string, number> = {};
  for (const [key, ts] of kept) {
    out[key] = Math.floor(ts);
  }
  return out;
}

function sanitizePersistedEntriesMap(raw: unknown): Record<string, BotDecisionLogEntry[]> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, BotDecisionLogEntry[]> = {};
  for (const key of Object.keys(raw)) {
    const botId = tryNormalizeBotId(key);
    if (!botId) continue;
    const list = raw[key];
    if (!Array.isArray(list)) continue;
    const cleaned: BotDecisionLogEntry[] = [];
    for (let i = 0; i < list.length; i += 1) {
      if (cleaned.length >= MAX_LOCAL_DECISION_ENTRIES_PER_BOT) break;
      const entry = sanitizeDecisionEntry(list[i]);
      if (entry) cleaned.push(entry);
    }
    if (cleaned.length > 0) {
      out[botId] = cleaned;
    }
  }
  return out;
}

function sanitizePersistedReviewsMap(raw: unknown): Record<string, BotTrailReviewReport[]> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, BotTrailReviewReport[]> = {};
  for (const key of Object.keys(raw)) {
    const botId = tryNormalizeBotId(key);
    if (!botId) continue;
    const list = raw[key];
    if (!Array.isArray(list)) continue;
    const cleaned: BotTrailReviewReport[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      if (cleaned.length >= MAX_REVIEW_REPORTS_PER_BOT) break;
      const report = sanitizeReviewReport(list[i], botId);
      if (report && !seenIds.has(report.id)) {
        seenIds.add(report.id);
        cleaned.push(report);
      }
    }
    if (cleaned.length > 0) {
      out[botId] = cleaned;
    }
  }
  return out;
}

function sanitizePersistedProposals(raw: unknown): BotReflectProposal[] {
  if (!Array.isArray(raw)) return [];
  const out: BotReflectProposal[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const item = sanitizePersistedProposal(raw[i]);
    if (item && !seenIds.has(item.id)) {
      seenIds.add(item.id);
      out.push(item);
    }
  }
  return enforceProposalCap(out);
}

function sanitizePersistedDismissedKeys(raw: unknown): Record<string, number> {
  if (!isPlainRecord(raw)) return {};
  const candidate: Record<string, number> = {};
  for (const key of Object.keys(raw)) {
    if (!isSafeMapKey(key)) continue;
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      candidate[key] = Math.floor(val);
    }
  }
  return enforceDismissedKeysCap(candidate);
}

function createEmptyBucket(): PersistedTrailScopeBucket {
  return {
    entriesByBotId: {},
    reviewReportsByBotId: {},
    proposals: [],
    dismissedProposalKeys: {},
  };
}

function cloneReport(report: BotTrailReviewReport): BotTrailReviewReport {
  return {
    ...report,
    flags: report.flags.map((flag) => ({ ...flag })),
  };
}

function cloneBucket(bucket: PersistedTrailScopeBucket): PersistedTrailScopeBucket {
  const entriesByBotId: Record<string, BotDecisionLogEntry[]> = {};
  for (const botId of Object.keys(bucket.entriesByBotId)) {
    entriesByBotId[botId] = bucket.entriesByBotId[botId].map((e) => ({ ...e }));
  }
  const reviewReportsByBotId: Record<string, BotTrailReviewReport[]> = {};
  for (const botId of Object.keys(bucket.reviewReportsByBotId)) {
    reviewReportsByBotId[botId] = bucket.reviewReportsByBotId[botId].map(cloneReport);
  }
  return {
    entriesByBotId,
    reviewReportsByBotId,
    proposals: bucket.proposals.map((p) => ({ ...p })),
    dismissedProposalKeys: { ...bucket.dismissedProposalKeys },
  };
}

function storageKeyForScope(scope: string): string {
  return `${BOT_HARNESS_TRAIL_STORAGE_PREFIX}:${scope}`;
}

function loadScopeBucket(scope: string): PersistedTrailScopeBucket {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedTrailScopeBucket>;
        return {
          entriesByBotId: sanitizePersistedEntriesMap(parsed.entriesByBotId),
          reviewReportsByBotId: sanitizePersistedReviewsMap(parsed.reviewReportsByBotId),
          proposals: sanitizePersistedProposals(parsed.proposals),
          dismissedProposalKeys: sanitizePersistedDismissedKeys(parsed.dismissedProposalKeys),
        };
      }
      const fallback = memoryFallbackBuckets.get(scope);
      return fallback ? cloneBucket(fallback) : createEmptyBucket();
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

function saveScopeBucket(scope: string, bucket: PersistedTrailScopeBucket): void {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(bucket));
      memoryFallbackBuckets.delete(scope);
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
  state: BotHarnessTrailState,
  scope: string,
): PersistedTrailScopeBucket {
  if (state.hydrated && state.accountScope === scope) {
    return {
      entriesByBotId: state.entriesByBotId,
      reviewReportsByBotId: state.reviewReportsByBotId,
      proposals: state.proposals,
      dismissedProposalKeys: state.dismissedProposalKeys,
    };
  }
  return loadScopeBucket(scope);
}

function nextLocalId(prefix: string, nowMs: number): string {
  localIdCounter += 1;
  return `${prefix}-${nowMs.toString(36)}-${localIdCounter.toString(36)}`;
}

function loadGenKey(scope: string, botId: string): string {
  return `${scope}\u0000${botId}`;
}

function bumpBotLoadGeneration(scope: string, botId: string): number {
  const key = loadGenKey(scope, botId);
  const next = (botLoadGeneration.get(key) ?? 0) + 1;
  botLoadGeneration.set(key, next);
  return next;
}

function bumpAllLoadGenerationsForScope(scope: string): void {
  const prefix = `${scope}\u0000`;
  for (const [key, gen] of botLoadGeneration.entries()) {
    if (key.startsWith(prefix)) {
      botLoadGeneration.set(key, gen + 1);
    }
  }
}

function createInitialState(rawScope = DEFAULT_LOCAL_SCOPE): BotHarnessTrailState {
  const scope = normalizeAccountScope(rawScope);
  return {
    accountScope: scope,
    hydrated: false,
    revision: 0,
    entriesByBotId: {},
    reviewReportsByBotId: {},
    proposals: [],
    dismissedProposalKeys: {},
    loadingByBotId: {},
    error: null,
  };
}

export const useBotHarnessTrail = create<BotHarnessTrailStore>((set, get) => ({
  ...createInitialState(),

  hydrate: (rawScope, force = false) => {
    const scope = normalizeAccountScope(rawScope);
    const current = get();
    if (!force && current.hydrated && current.accountScope === scope) {
      return;
    }
    const bucket = loadScopeBucket(scope);
    set((state) => ({
      accountScope: scope,
      hydrated: true,
      revision: state.revision + 1,
      entriesByBotId: bucket.entriesByBotId,
      reviewReportsByBotId: bucket.reviewReportsByBotId,
      proposals: bucket.proposals,
      dismissedProposalKeys: bucket.dismissedProposalKeys,
      loadingByBotId: {},
      error: null,
    }));
  },

  loadEntries: async (rawScope, rawBotId, limit) => {
    const scope = tryNormalizeAccountScope(rawScope);
    const botId = tryNormalizeBotId(rawBotId);
    if (!scope || !botId) {
      return [];
    }

    const clampedLimit = clampListLimit(limit);
    const gen = bumpBotLoadGeneration(scope, botId);

    if (!isDesktopTauriEnv()) {
      const current = get();
      const bucket = resolveBucketForScope(current, scope);
      const list = hasOwn(bucket.entriesByBotId, botId) ? bucket.entriesByBotId[botId] : [];
      if (!current.hydrated) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) {
            return state;
          }
          return {
            accountScope: scope,
            hydrated: true,
            revision: state.revision + 1,
            entriesByBotId: bucket.entriesByBotId,
            reviewReportsByBotId: bucket.reviewReportsByBotId,
            proposals: bucket.proposals,
            dismissedProposalKeys: bucket.dismissedProposalKeys,
            error: null,
          };
        });
      }
      return list.slice(0, clampedLimit).map((entry) => ({ ...entry }));
    }

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return {
        loadingByBotId: { ...state.loadingByBotId, [botId]: true },
      };
    });

    try {
      const remoteRows = await listButlerBotDecisionLog(scope, botId, clampedLimit);
      const sanitized: BotDecisionLogEntry[] = [];
      if (Array.isArray(remoteRows)) {
        for (let i = 0; i < remoteRows.length; i += 1) {
          if (sanitized.length >= MAX_LOCAL_DECISION_ENTRIES_PER_BOT) break;
          const entry = sanitizeDecisionEntry(remoteRows[i]);
          if (entry) sanitized.push(entry);
        }
      }

      if (botLoadGeneration.get(loadGenKey(scope, botId)) !== gen) {
        return sanitized.slice(0, clampedLimit).map((entry) => ({ ...entry }));
      }

      const freshBucket = resolveBucketForScope(get(), scope);
      const nextBucket: PersistedTrailScopeBucket = {
        ...freshBucket,
        entriesByBotId: {
          ...freshBucket.entriesByBotId,
          [botId]: sanitized,
        },
      };
      saveScopeBucket(scope, nextBucket);

      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          accountScope: scope,
          hydrated: true,
          revision: state.revision + 1,
          entriesByBotId: nextBucket.entriesByBotId,
          reviewReportsByBotId: nextBucket.reviewReportsByBotId,
          proposals: nextBucket.proposals,
          dismissedProposalKeys: nextBucket.dismissedProposalKeys,
          loadingByBotId: { ...state.loadingByBotId, [botId]: false },
          error: null,
        };
      });

      return sanitized.slice(0, clampedLimit).map((entry) => ({ ...entry }));
    } catch (err) {
      const cachedBucket = resolveBucketForScope(get(), scope);
      const cached = hasOwn(cachedBucket.entriesByBotId, botId)
        ? cachedBucket.entriesByBotId[botId]
        : [];

      if (botLoadGeneration.get(loadGenKey(scope, botId)) === gen) {
        const message = sanitizeErrorMessage(err);
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            loadingByBotId: { ...state.loadingByBotId, [botId]: false },
            error: message,
          };
        });
      }

      return cached.slice(0, clampedLimit).map((entry) => ({ ...entry }));
    }
  },

  appendEntry: async (rawScope, rawBotId, input) => {
    try {
      const scope = tryNormalizeAccountScope(rawScope);
      const botId = tryNormalizeBotId(rawBotId);
      if (!scope || !botId) {
        return null;
      }

      const validated = validateDecisionLogInput(input);
      if (!validated.ok) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return { error: validated.reason };
        });
        return null;
      }

      bumpBotLoadGeneration(scope, botId);

      let entry: BotDecisionLogEntry = validated.entry;
      if (isDesktopTauriEnv()) {
        const remote = await appendButlerBotDecisionLog({
          accountScope: scope,
          botId,
          phase: validated.entry.phase,
          decision: validated.entry.decision,
          why: validated.entry.why,
          evidence: validated.entry.evidence,
          result: validated.entry.result,
          ts: validated.entry.ts,
        });
        const sanitizedRemote = sanitizeDecisionEntry(remote);
        entry = sanitizedRemote ?? validated.entry;
      }

      const bucket = resolveBucketForScope(get(), scope);
      const existing = hasOwn(bucket.entriesByBotId, botId) ? bucket.entriesByBotId[botId] : [];
      const nextEntries = [entry, ...existing].slice(0, MAX_LOCAL_DECISION_ENTRIES_PER_BOT);
      const nextBucket: PersistedTrailScopeBucket = {
        ...bucket,
        entriesByBotId: {
          ...bucket.entriesByBotId,
          [botId]: nextEntries,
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
          revision: state.revision + 1,
          entriesByBotId: nextBucket.entriesByBotId,
          reviewReportsByBotId: nextBucket.reviewReportsByBotId,
          proposals: nextBucket.proposals,
          dismissedProposalKeys: nextBucket.dismissedProposalKeys,
          error: null,
        };
      });

      return { ...entry };
    } catch (err) {
      const scope = tryNormalizeAccountScope(rawScope);
      const message = sanitizeErrorMessage(err);
      set((state) => {
        if (scope && state.hydrated && state.accountScope !== scope) return state;
        return { error: message };
      });
      return null;
    }
  },

  recordReviewReport: (rawScope, rawBotId, report) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = tryNormalizeBotId(rawBotId);
    if (!botId) return;

    const sanitized = sanitizeReviewReport(report, botId);
    if (!sanitized) return;

    const bucket = resolveBucketForScope(get(), scope);
    const existing = hasOwn(bucket.reviewReportsByBotId, botId)
      ? bucket.reviewReportsByBotId[botId]
      : [];
    const filtered = existing.filter((item) => item.id !== sanitized.id);
    const nextReports = [sanitized, ...filtered].slice(0, MAX_REVIEW_REPORTS_PER_BOT);

    const nextBucket: PersistedTrailScopeBucket = {
      ...bucket,
      reviewReportsByBotId: {
        ...bucket.reviewReportsByBotId,
        [botId]: nextReports,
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
        revision: state.revision + 1,
        entriesByBotId: nextBucket.entriesByBotId,
        reviewReportsByBotId: nextBucket.reviewReportsByBotId,
        proposals: nextBucket.proposals,
        dismissedProposalKeys: nextBucket.dismissedProposalKeys,
        error: null,
      };
    });
  },

  upsertProposals: (rawScope, drafts, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    if (!Array.isArray(drafts) || drafts.length === 0) {
      return [];
    }

    const createdAt = normalizeTimestamp(nowMs);
    const bucket = resolveBucketForScope(get(), scope);
    const activeKeys = new Set<string>();
    for (let i = 0; i < bucket.proposals.length; i += 1) {
      const existing = bucket.proposals[i];
      if (existing.status === 'pending' || existing.status === 'accepted') {
        activeKeys.add(existing.dedupeKey);
      }
    }

    const inserted: BotReflectProposal[] = [];
    for (let i = 0; i < drafts.length; i += 1) {
      const draft = drafts[i];
      if (!isPlainRecord(draft)) continue;
      if (
        !isReflectProposalSource(draft.source) ||
        !isReflectProposalTarget(draft.targetKind)
      ) {
        continue;
      }

      const botId = tryNormalizeBotId(typeof draft.botId === 'string' ? draft.botId : '');
      const dedupeKey = sanitizeSecretFreeSingleLine(draft.dedupeKey, MAX_DEDUPE_KEY_LENGTH);
      const title = sanitizeSecretFreeSingleLine(draft.title, MAX_TITLE_LENGTH);
      const afterExcerpt = sanitizeSecretFreeMultiline(draft.afterExcerpt, MAX_EXCERPT_LENGTH);
      if (!botId || !dedupeKey || !isSafeMapKey(dedupeKey) || !title || !afterExcerpt) {
        continue;
      }

      let rationale = '';
      if (typeof draft.rationale === 'string' && draft.rationale.trim().length > 0) {
        const cleanRationale = sanitizeSecretFreeSingleLine(
          draft.rationale,
          MAX_RATIONALE_LENGTH,
        );
        if (!cleanRationale) continue;
        rationale = cleanRationale;
      }

      let beforeExcerpt = '';
      if (typeof draft.beforeExcerpt === 'string' && draft.beforeExcerpt.trim().length > 0) {
        const cleanBefore = sanitizeSecretFreeMultiline(
          draft.beforeExcerpt,
          MAX_EXCERPT_LENGTH,
        );
        if (!cleanBefore) continue;
        beforeExcerpt = cleanBefore;
      }

      let reasonTag: string | undefined;
      if (draft.reasonTag !== undefined && draft.reasonTag !== null) {
        const cleanTag = sanitizeSecretFreeSingleLine(draft.reasonTag, 64);
        if (!cleanTag) continue;
        reasonTag = cleanTag;
      }

      if (hasOwn(bucket.dismissedProposalKeys, dedupeKey) || activeKeys.has(dedupeKey)) {
        continue;
      }

      const evidenceCount =
        typeof draft.evidenceCount === 'number' &&
        Number.isFinite(draft.evidenceCount) &&
        draft.evidenceCount >= 0
          ? Math.floor(draft.evidenceCount)
          : 0;

      const proposal: BotReflectProposal = {
        id: nextLocalId('rp', createdAt),
        dedupeKey,
        botId,
        source: draft.source,
        targetKind: draft.targetKind,
        title,
        rationale,
        evidenceCount,
        beforeExcerpt,
        afterExcerpt,
        status: 'pending',
        createdAt,
        ...(reasonTag !== undefined ? { reasonTag } : {}),
      };

      activeKeys.add(dedupeKey);
      inserted.push(proposal);
    }

    if (inserted.length === 0) {
      return [];
    }

    const nextProposals = enforceProposalCap([...bucket.proposals, ...inserted]);
    const retainedIds = new Set(nextProposals.map((item) => item.id));
    const retainedInserted = inserted
      .filter((item) => retainedIds.has(item.id))
      .map((item) => ({ ...item }));

    const nextBucket: PersistedTrailScopeBucket = {
      ...bucket,
      proposals: nextProposals,
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: true,
        revision: state.revision + 1,
        entriesByBotId: nextBucket.entriesByBotId,
        reviewReportsByBotId: nextBucket.reviewReportsByBotId,
        proposals: nextBucket.proposals,
        dismissedProposalKeys: nextBucket.dismissedProposalKeys,
        error: null,
      };
    });

    return retainedInserted;
  },

  resolveProposal: (rawScope, rawProposalId, status, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    if (status !== 'accepted' && status !== 'dismissed') {
      return null;
    }
    const proposalId = sanitizeSecretFreeSingleLine(rawProposalId, MAX_ID_LENGTH);
    if (!proposalId) {
      return null;
    }

    const resolvedAt = normalizeTimestamp(nowMs);
    const bucket = resolveBucketForScope(get(), scope);
    const index = bucket.proposals.findIndex((item) => item.id === proposalId);
    if (index < 0) {
      return null;
    }

    const target = bucket.proposals[index];
    const updated: BotReflectProposal = {
      ...target,
      status,
      resolvedAt,
    };

    const nextProposals = bucket.proposals.slice();
    nextProposals[index] = updated;

    let nextDismissed = bucket.dismissedProposalKeys;
    if (
      status === 'dismissed' &&
      isSafeMapKey(target.dedupeKey) &&
      !containsAnySecret(target.dedupeKey)
    ) {
      nextDismissed = enforceDismissedKeysCap({
        ...bucket.dismissedProposalKeys,
        [target.dedupeKey]: resolvedAt,
      });
    }

    const nextBucket: PersistedTrailScopeBucket = {
      ...bucket,
      proposals: nextProposals,
      dismissedProposalKeys: nextDismissed,
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: true,
        revision: state.revision + 1,
        entriesByBotId: nextBucket.entriesByBotId,
        reviewReportsByBotId: nextBucket.reviewReportsByBotId,
        proposals: nextBucket.proposals,
        dismissedProposalKeys: nextBucket.dismissedProposalKeys,
        error: null,
      };
    });

    return { ...updated };
  },

  resetForScope: (rawScope) => {
    const scope = normalizeAccountScope(rawScope);
    bumpAllLoadGenerationsForScope(scope);
    deleteScopeBucket(scope);
    set((state) => {
      if (state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: false,
        revision: state.revision + 1,
        entriesByBotId: {},
        reviewReportsByBotId: {},
        proposals: [],
        dismissedProposalKeys: {},
        loadingByBotId: {},
        error: null,
      };
    });
  },
}));
