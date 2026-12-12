/**
 * Strict DP4 Zustand store: per-account-scope Bot proactive "Look Around"
 * settings, arming timestamps, run history, failure auto-pause counters,
 * proactive suggestion queue, dismissal registries, and triaged radar keys.
 *
 * DSM Rules (DP4):
 * - Imports ONLY from `zustand` and `../lib/*`.
 * - MUST NOT import from `stores/*`, `lib/client.ts`, `agent/`, `kernel/`,
 *   `lan/`, or direct Tauri SDKs.
 * - Every action receives an explicit `accountScope: string`.
 */

import { create } from 'zustand';
import {
  containsAnySecret,
  DEFAULT_BOT_LOOK_AROUND_SETTING,
  isBotSuggestionKind,
  isBotSuggestionSeverity,
  isBotSuggestionSource,
  isBotSuggestionStatus,
  isSafeSuggestionLinkUrl,
  LOOK_FAILURES_TO_PAUSE,
  normalizeLookAroundSetting,
  normalizeSuggestionTitleKey,
  patchLookAroundSetting,
  SUGGESTION_LIMITS,
  type BotLookAroundBotState,
  type BotLookAroundRunOutcome,
  type BotLookAroundRunRecord,
  type BotLookAroundSetting,
  type BotLookAroundTrigger,
  type BotProactiveSuggestion,
  type BotSuggestionDraft,
  type BotSuggestionRef,
  type BotSuggestionStatus,
} from '../lib/botLookAround';

const STORAGE_PREFIX = 'rcx-bot-look-around-v1';
const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const MAX_RUNS_PER_BOT = 50;
const MAX_DEDUPE_KEY_LENGTH = 300;
const MAX_SUMMARY_LINE_LENGTH = 200;
const MAX_ERROR_LENGTH = 500;
const MAX_ENGINE_NOTE_LENGTH = 300;
const MAX_WORKSPACE_ROOT_LENGTH = 512;

const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;
const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;

const FORBIDDEN_MAP_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const VALID_TRIGGERS: ReadonlySet<string> = new Set<BotLookAroundTrigger>([
  'schedule',
  'manual',
  'onboarding',
  'radar',
]);

const VALID_OUTCOMES: ReadonlySet<string> = new Set<BotLookAroundRunOutcome>([
  'suggestions',
  'quiet',
  'error',
  'paused_failures',
]);

export interface BotLookAroundState {
  accountScope: string;
  hydrated: boolean;
  botStatesById: Record<string, BotLookAroundBotState>;
  suggestions: BotProactiveSuggestion[];
  dismissedKeys: Record<string, number>;
  dismissedTitleKeys: Record<string, number>;
  triagedRadarKeys: Record<string, number>;
  runningByBotId: Record<string, boolean>;
}

export interface BotLookAroundActions {
  hydrate: (accountScope: string, force?: boolean) => void;
  getBotState: (botId: string) => BotLookAroundBotState;
  updateSetting: (
    accountScope: string,
    botId: string,
    patch: Partial<Omit<BotLookAroundSetting, 'since'>>,
    nowMs?: number,
  ) => BotLookAroundSetting;
  armBot: (accountScope: string, botId: string, nowMs?: number) => number;
  beginLookRun: (
    accountScope: string,
    botId: string,
    input: {
      trigger: BotLookAroundTrigger;
      engineKind: string;
      slotAt?: number;
      nowMs?: number;
    },
  ) => BotLookAroundRunRecord;
  finishLookRun: (
    accountScope: string,
    botId: string,
    runId: string,
    input: {
      outcome: BotLookAroundRunOutcome;
      suggestionCount?: number;
      vetoEnqueuedCount?: number;
      summaryLine?: string | null;
      error?: string | null;
      engineNote?: string | null;
      countAsFailure?: boolean;
      nowMs?: number;
    },
  ) => { autoPaused: boolean; consecutiveFailures: number };
  upsertSuggestions: (
    accountScope: string,
    botId: string,
    drafts: readonly BotSuggestionDraft[],
    nowMs?: number,
  ) => BotProactiveSuggestion[];
  markSuggestionsSeen: (accountScope: string, botId?: string, nowMs?: number) => void;
  markSuggestionStatus: (
    accountScope: string,
    suggestionId: string,
    status: Exclude<BotSuggestionStatus, 'open'>,
    options?: { vetoActionId?: string; sessionKey?: string; ciPassedAt?: number; nowMs?: number },
  ) => BotProactiveSuggestion | null;
  attachVetoToSuggestion: (
    accountScope: string,
    suggestionId: string,
    vetoActionId: string,
    nowMs?: number,
  ) => void;
  recordTriagedRadarKey: (accountScope: string, key: string, nowMs?: number) => void;
  hasTriagedRadarKey: (accountScope: string, key: string) => boolean;
  resetForScope: (accountScope: string) => void;
}

export type BotLookAroundStore = BotLookAroundState & BotLookAroundActions;

interface PersistedLookAroundBucket {
  botStatesById: Record<string, BotLookAroundBotState>;
  suggestions: BotProactiveSuggestion[];
  dismissedKeys: Record<string, number>;
  dismissedTitleKeys: Record<string, number>;
  triagedRadarKeys: Record<string, number>;
}

const memoryFallbackBuckets = new Map<string, PersistedLookAroundBucket>();
let localIdCounter = 0;

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isSafeMapKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_MAP_KEYS.has(key);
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
  if (!trimmed || trimmed.length > 128 || CONTROL_CHAR_TEST_RE.test(trimmed)) {
    throw new Error('botId must be a non-empty string with no control characters');
  }
  if (!isSafeMapKey(trimmed)) {
    throw new Error('botId uses a reserved key name');
  }
  return trimmed;
}

function normalizeTimestamp(value?: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return Date.now();
}

function normalizeNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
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

function storageKeyForScope(scope: string): string {
  return `${STORAGE_PREFIX}:${scope}`;
}

function createDefaultBotState(botId: string): BotLookAroundBotState {
  return {
    botId,
    setting: { ...DEFAULT_BOT_LOOK_AROUND_SETTING },
    consecutiveFailures: 0,
    pausedByFailures: false,
    runs: [],
  };
}

function createEmptyBucket(): PersistedLookAroundBucket {
  return {
    botStatesById: {},
    suggestions: [],
    dismissedKeys: {},
    dismissedTitleKeys: {},
    triagedRadarKeys: {},
  };
}

function createInitialState(rawScope = DEFAULT_LOCAL_SCOPE): BotLookAroundState {
  const scope = normalizeAccountScope(rawScope);
  return {
    accountScope: scope,
    hydrated: false,
    botStatesById: {},
    suggestions: [],
    dismissedKeys: {},
    dismissedTitleKeys: {},
    triagedRadarKeys: {},
    runningByBotId: {},
  };
}

function cloneRef(ref?: BotSuggestionRef): BotSuggestionRef | undefined {
  return ref ? { ...ref } : undefined;
}

function cloneSuggestion(suggestion: BotProactiveSuggestion): BotProactiveSuggestion {
  return {
    ...suggestion,
    ...(suggestion.ref ? { ref: cloneRef(suggestion.ref) } : {}),
  };
}

function cloneBotState(state: BotLookAroundBotState): BotLookAroundBotState {
  return {
    ...state,
    setting: { ...state.setting },
    runs: state.runs.map((run) => ({ ...run })),
  };
}

function cloneBucket(bucket: PersistedLookAroundBucket): PersistedLookAroundBucket {
  const botStatesById: Record<string, BotLookAroundBotState> = {};
  for (const [key, value] of Object.entries(bucket.botStatesById)) {
    if (isSafeMapKey(key)) {
      botStatesById[key] = cloneBotState(value);
    }
  }
  return {
    botStatesById,
    suggestions: bucket.suggestions.map(cloneSuggestion),
    dismissedKeys: { ...bucket.dismissedKeys },
    dismissedTitleKeys: { ...bucket.dismissedTitleKeys },
    triagedRadarKeys: { ...bucket.triagedRadarKeys },
  };
}

/**
 * Inserts/updates a timestamp entry and enforces bounded FIFO eviction
 * (dropping lowest timestamps first, and earliest-inserted keys on ties).
 */
function upsertTimestampMap(
  current: Record<string, number>,
  key: string,
  timestamp: number,
  maxEntries: number,
): Record<string, number> {
  if (!isSafeMapKey(key)) {
    return current;
  }
  const next: Record<string, number> = {};
  for (const [existingKey, existingTs] of Object.entries(current)) {
    if (existingKey === key || !isSafeMapKey(existingKey)) continue;
    next[existingKey] = existingTs;
  }
  next[key] = timestamp;
  return trimTimestampMap(next, maxEntries);
}

function trimTimestampMap(
  map: Record<string, number>,
  maxEntries: number,
): Record<string, number> {
  const entries = Object.entries(map).filter(
    ([key, ts]) => isSafeMapKey(key) && typeof ts === 'number' && Number.isFinite(ts),
  );
  if (entries.length <= maxEntries) {
    const copy: Record<string, number> = {};
    for (let i = 0; i < entries.length; i += 1) {
      copy[entries[i][0]] = Math.floor(entries[i][1]);
    }
    return copy;
  }
  entries.sort((a, b) => a[1] - b[1]);
  const kept = entries.slice(entries.length - maxEntries);
  const out: Record<string, number> = {};
  for (let i = 0; i < kept.length; i += 1) {
    out[kept[i][0]] = Math.floor(kept[i][1]);
  }
  return out;
}

function sanitizeTimestampMap(raw: unknown, maxEntries: number): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const candidate: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeMapKey(key) || key.length > MAX_DEDUPE_KEY_LENGTH) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
    candidate[key] = Math.floor(value);
  }
  return trimTimestampMap(candidate, maxEntries);
}

function sanitizeRef(raw: unknown): BotSuggestionRef | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const ref: BotSuggestionRef = {};
  let hasField = false;

  const assignString = (
    field: 'rid' | 'mid' | 'todoId' | 'sessionKey' | 'provider' | 'externalId' | 'repo' | 'headSha',
    maxLen: number,
  ) => {
    const val = obj[field];
    if (typeof val !== 'string') return;
    if (containsAnySecret(val)) return;
    const clean = sanitizeSingleLine(val, maxLen);
    if (!clean || containsAnySecret(clean)) return;
    if (field === 'sessionKey' && (clean !== val || !isSafeMapKey(clean))) return;
    ref[field] = clean;
    hasField = true;
  };

  assignString('rid', 128);
  assignString('mid', 128);
  assignString('todoId', 128);
  assignString('sessionKey', 256);
  assignString('provider', 64);
  assignString('externalId', 256);
  assignString('repo', 200);
  assignString('headSha', 80);
  if (Array.isArray(obj.ciChecks) && obj.ciChecks.length > 0 && obj.ciChecks.length <= 64
    && obj.ciChecks.every((key) => typeof key === 'string' && key.length <= 512 && !containsAnySecret(key))) {
    ref.ciChecks = [...obj.ciChecks];
  }
  if (typeof obj.ciObservedAt === 'number' && Number.isFinite(obj.ciObservedAt)) {
    ref.ciObservedAt = obj.ciObservedAt;
  }

  if (
    typeof obj.prNumber === 'number' &&
    Number.isFinite(obj.prNumber) &&
    Number.isInteger(obj.prNumber) &&
    obj.prNumber >= 0
  ) {
    ref.prNumber = obj.prNumber;
    hasField = true;
  }

  return hasField ? ref : undefined;
}

function sanitizeRunRecord(fallbackBotId: string, raw: unknown): BotLookAroundRunRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Partial<BotLookAroundRunRecord>;
  if (
    typeof rec.id !== 'string' ||
    !rec.id.trim() ||
    typeof rec.startedAt !== 'number' ||
    !Number.isFinite(rec.startedAt)
  ) {
    return null;
  }
  const trigger: BotLookAroundTrigger =
    typeof rec.trigger === 'string' && VALID_TRIGGERS.has(rec.trigger)
      ? (rec.trigger as BotLookAroundTrigger)
      : 'manual';
  const outcome: BotLookAroundRunOutcome | undefined =
    typeof rec.outcome === 'string' && VALID_OUTCOMES.has(rec.outcome)
      ? (rec.outcome as BotLookAroundRunOutcome)
      : undefined;

  const summaryLine = sanitizeOptionalNote(rec.summaryLine, MAX_SUMMARY_LINE_LENGTH);
  const error = sanitizeOptionalError(rec.error);
  const engineNote = sanitizeOptionalNote(rec.engineNote, MAX_ENGINE_NOTE_LENGTH);

  return {
    id: sanitizeSingleLine(rec.id, 128),
    botId:
      typeof rec.botId === 'string' && rec.botId.trim()
        ? sanitizeSingleLine(rec.botId, 128)
        : fallbackBotId,
    trigger,
    ...(typeof rec.slotAt === 'number' && Number.isFinite(rec.slotAt)
      ? { slotAt: Math.floor(rec.slotAt) }
      : {}),
    startedAt: Math.floor(rec.startedAt),
    ...(typeof rec.endedAt === 'number' && Number.isFinite(rec.endedAt)
      ? { endedAt: Math.floor(rec.endedAt) }
      : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    engineKind:
      typeof rec.engineKind === 'string' && rec.engineKind.trim()
        ? sanitizeSingleLine(rec.engineKind, 64)
        : 'unknown',
    suggestionCount: normalizeNonNegativeInt(rec.suggestionCount, 0),
    vetoEnqueuedCount: normalizeNonNegativeInt(rec.vetoEnqueuedCount, 0),
    ...(summaryLine !== undefined ? { summaryLine } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(engineNote !== undefined ? { engineNote } : {}),
  };
}

function sanitizeBotStatesMap(raw: unknown): Record<string, BotLookAroundBotState> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, BotLookAroundBotState> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeMapKey(key) || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rec = value as Partial<BotLookAroundBotState>;
    const botId =
      typeof rec.botId === 'string' && rec.botId.trim() && isSafeMapKey(rec.botId.trim())
        ? rec.botId.trim()
        : key;
    const runs: BotLookAroundRunRecord[] = [];
    if (Array.isArray(rec.runs)) {
      for (let i = 0; i < rec.runs.length; i += 1) {
        const sanitized = sanitizeRunRecord(botId, rec.runs[i]);
        if (sanitized) runs.push(sanitized);
      }
    }
    const lastError = sanitizeOptionalError(rec.lastError);

    out[key] = {
      botId,
      setting: normalizeLookAroundSetting(rec.setting),
      ...(typeof rec.armedAt === 'number' && Number.isFinite(rec.armedAt) && rec.armedAt >= 0
        ? { armedAt: Math.floor(rec.armedAt) }
        : {}),
      consecutiveFailures: normalizeNonNegativeInt(rec.consecutiveFailures, 0),
      pausedByFailures: typeof rec.pausedByFailures === 'boolean' ? rec.pausedByFailures : false,
      ...(lastError !== undefined ? { lastError } : {}),
      runs: runs.slice(-MAX_RUNS_PER_BOT),
    };
  }
  return out;
}

function capAndSortSuggestions(
  suggestions: readonly BotProactiveSuggestion[],
): BotProactiveSuggestion[] {
  const open: BotProactiveSuggestion[] = [];
  const resolved: BotProactiveSuggestion[] = [];
  for (let i = 0; i < suggestions.length; i += 1) {
    const item = suggestions[i];
    if (item.status === 'open') {
      open.push(item);
    } else {
      resolved.push(item);
    }
  }
  open.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  resolved.sort(
    (a, b) =>
      (b.resolvedAt ?? b.updatedAt) - (a.resolvedAt ?? a.updatedAt) ||
      b.updatedAt - a.updatedAt ||
      b.id.localeCompare(a.id),
  );
  return [...open, ...resolved].slice(0, SUGGESTION_LIMITS.maxStored);
}

function sanitizeSuggestions(raw: unknown): BotProactiveSuggestion[] {
  if (!Array.isArray(raw)) return [];
  const out: BotProactiveSuggestion[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Partial<BotProactiveSuggestion>;
    if (
      typeof rec.id !== 'string' ||
      !rec.id.trim() ||
      typeof rec.botId !== 'string' ||
      !rec.botId.trim() ||
      typeof rec.dedupeKey !== 'string' ||
      !rec.dedupeKey.trim() ||
      !isBotSuggestionSource(rec.source) ||
      !isBotSuggestionKind(rec.kind) ||
      !isBotSuggestionSeverity(rec.severity) ||
      typeof rec.title !== 'string' ||
      typeof rec.why !== 'string' ||
      typeof rec.ask !== 'string' ||
      !isBotSuggestionStatus(rec.status) ||
      typeof rec.createdAt !== 'number' ||
      !Number.isFinite(rec.createdAt) ||
      typeof rec.updatedAt !== 'number' ||
      !Number.isFinite(rec.updatedAt)
    ) {
      continue;
    }

    if (
      containsAnySecret(rec.title) ||
      containsAnySecret(rec.why) ||
      containsAnySecret(rec.ask) ||
      containsAnySecret(rec.dedupeKey) ||
      (typeof rec.linkUrl === 'string' && containsAnySecret(rec.linkUrl)) ||
      (typeof rec.workspaceRoot === 'string' && containsAnySecret(rec.workspaceRoot))
    ) {
      continue;
    }

    const title = sanitizeSingleLine(rec.title, SUGGESTION_LIMITS.title);
    const why = sanitizeSingleLine(rec.why, SUGGESTION_LIMITS.why);
    const ask = sanitizeMultiline(rec.ask, SUGGESTION_LIMITS.ask);
    const dedupeKey = sanitizeSingleLine(rec.dedupeKey, MAX_DEDUPE_KEY_LENGTH);
    if (!title || !why || !ask || !dedupeKey) continue;

    const linkUrl =
      typeof rec.linkUrl === 'string' && isSafeSuggestionLinkUrl(rec.linkUrl)
        ? rec.linkUrl.trim()
        : undefined;
    const workspaceRoot =
      typeof rec.workspaceRoot === 'string'
        ? sanitizeSingleLine(rec.workspaceRoot, MAX_WORKSPACE_ROOT_LENGTH) || undefined
        : undefined;
    if (
      containsAnySecret(title) ||
      containsAnySecret(why) ||
      containsAnySecret(ask) ||
      containsAnySecret(dedupeKey) ||
      (linkUrl !== undefined && containsAnySecret(linkUrl)) ||
      (workspaceRoot !== undefined && containsAnySecret(workspaceRoot))
    ) {
      continue;
    }
    const ref = sanitizeRef(rec.ref);
    const passedAt = rec.ref?.ciPassedAt;
    if (ref && rec.kind === 'ci_failed' && rec.status === 'started'
      && typeof passedAt === 'number' && Number.isFinite(passedAt)
      && passedAt > Math.max(ref.ciObservedAt ?? rec.createdAt, rec.resolvedAt ?? 0)) {
      ref.ciPassedAt = passedAt;
    }
    const vetoActionId = sanitizeOptionalNote(rec.vetoActionId, 128);

    out.push({
      id: sanitizeSingleLine(rec.id, 128),
      botId: sanitizeSingleLine(rec.botId, 128),
      dedupeKey,
      normalizedTitleKey: normalizeSuggestionTitleKey(title),
      source: rec.source,
      kind: rec.kind,
      severity: rec.severity,
      title,
      why,
      ask,
      ...(linkUrl !== undefined ? { linkUrl } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      ...(ref !== undefined ? { ref } : {}),
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
      createdAt: Math.floor(rec.createdAt),
      updatedAt: Math.floor(rec.updatedAt),
      status: rec.status,
      ...(typeof rec.seenAt === 'number' && Number.isFinite(rec.seenAt)
        ? { seenAt: Math.floor(rec.seenAt) }
        : {}),
      ...(typeof rec.resolvedAt === 'number' && Number.isFinite(rec.resolvedAt)
        ? { resolvedAt: Math.floor(rec.resolvedAt) }
        : {}),
    });
  }
  return capAndSortSuggestions(out);
}

function loadScopeBucket(scope: string): PersistedLookAroundBucket {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedLookAroundBucket>;
        return {
          botStatesById: sanitizeBotStatesMap(parsed.botStatesById),
          suggestions: sanitizeSuggestions(parsed.suggestions),
          dismissedKeys: sanitizeTimestampMap(
            parsed.dismissedKeys,
            SUGGESTION_LIMITS.maxDismissedKeys,
          ),
          dismissedTitleKeys: sanitizeTimestampMap(
            parsed.dismissedTitleKeys,
            SUGGESTION_LIMITS.maxDismissedKeys,
          ),
          triagedRadarKeys: sanitizeTimestampMap(
            parsed.triagedRadarKeys,
            SUGGESTION_LIMITS.maxTriagedKeys,
          ),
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

function saveScopeBucket(scope: string, bucket: PersistedLookAroundBucket): void {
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

function resolveBucketForScope(
  state: BotLookAroundState,
  scope: string,
): PersistedLookAroundBucket {
  if (state.hydrated && state.accountScope === scope) {
    return {
      botStatesById: state.botStatesById,
      suggestions: state.suggestions,
      dismissedKeys: state.dismissedKeys,
      dismissedTitleKeys: state.dismissedTitleKeys,
      triagedRadarKeys: state.triagedRadarKeys,
    };
  }
  return loadScopeBucket(scope);
}

function nextId(prefix: string, nowMs: number): string {
  localIdCounter += 1;
  return `${prefix}-${nowMs.toString(36)}-${localIdCounter.toString(36)}`;
}

function sanitizeOptionalNote(value: string | null | undefined, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (containsAnySecret(value)) return undefined;
  const cleaned = sanitizeSingleLine(value, maxLength);
  if (!cleaned || containsAnySecret(cleaned)) return undefined;
  return cleaned;
}

function sanitizeOptionalError(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (containsAnySecret(value)) return '[redacted secret]';
  const cleaned = sanitizeSingleLine(value, MAX_ERROR_LENGTH);
  if (!cleaned) return undefined;
  if (containsAnySecret(cleaned)) return '[redacted secret]';
  return cleaned;
}

export const useBotLookAround = create<BotLookAroundStore>((set, get) => ({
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
      botStatesById: bucket.botStatesById,
      suggestions: bucket.suggestions,
      dismissedKeys: bucket.dismissedKeys,
      dismissedTitleKeys: bucket.dismissedTitleKeys,
      triagedRadarKeys: bucket.triagedRadarKeys,
      runningByBotId: current.accountScope === scope ? current.runningByBotId : {},
    });
  },

  getBotState: (botId) => {
    const trimmed = typeof botId === 'string' ? botId.trim() : '';
    if (!trimmed || !isSafeMapKey(trimmed)) {
      return createDefaultBotState(trimmed || 'unknown');
    }
    const existing = get().botStatesById[trimmed];
    return existing ?? createDefaultBotState(trimmed);
  },

  updateSetting: (rawScope, rawBotId, patch, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeRequiredBotId(rawBotId);
    const safeNow = normalizeTimestamp(nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const prevBot = bucket.botStatesById[botId] ?? createDefaultBotState(botId);

    const nextSetting = patchLookAroundSetting(prevBot.setting, patch, safeNow);
    const reEnabled = patch.on === true && (!prevBot.setting.on || prevBot.pausedByFailures);

    const nextBot: BotLookAroundBotState = {
      ...prevBot,
      setting: nextSetting,
      consecutiveFailures: reEnabled ? 0 : prevBot.consecutiveFailures,
      pausedByFailures: reEnabled ? false : prevBot.pausedByFailures,
    };
    if (reEnabled) {
      delete nextBot.lastError;
    }

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      botStatesById: {
        ...bucket.botStatesById,
        [botId]: nextBot,
      },
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });

    return nextSetting;
  },

  armBot: (rawScope, rawBotId, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeRequiredBotId(rawBotId);
    const safeNow = normalizeTimestamp(nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const prevBot = bucket.botStatesById[botId] ?? createDefaultBotState(botId);

    if (prevBot.armedAt !== undefined) {
      if (!current.hydrated && current.accountScope === scope) {
        set({ accountScope: scope, hydrated: true, ...bucket });
      }
      return prevBot.armedAt;
    }

    const nextBot: BotLookAroundBotState = {
      ...prevBot,
      armedAt: safeNow,
    };
    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      botStatesById: {
        ...bucket.botStatesById,
        [botId]: nextBot,
      },
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });

    return safeNow;
  },

  beginLookRun: (rawScope, rawBotId, input) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeRequiredBotId(rawBotId);
    const safeNow = normalizeTimestamp(input.nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const prevBot = bucket.botStatesById[botId] ?? createDefaultBotState(botId);

    const trigger: BotLookAroundTrigger = VALID_TRIGGERS.has(input.trigger)
      ? input.trigger
      : 'manual';
    const record: BotLookAroundRunRecord = {
      id: nextId('look', safeNow),
      botId,
      trigger,
      ...(typeof input.slotAt === 'number' && Number.isFinite(input.slotAt)
        ? { slotAt: Math.floor(input.slotAt) }
        : {}),
      startedAt: safeNow,
      engineKind: sanitizeSingleLine(input.engineKind || '', 64) || 'unknown',
      suggestionCount: 0,
      vetoEnqueuedCount: 0,
    };

    const nextBot: BotLookAroundBotState = {
      ...prevBot,
      runs: [...prevBot.runs, record].slice(-MAX_RUNS_PER_BOT),
    };
    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      botStatesById: {
        ...bucket.botStatesById,
        [botId]: nextBot,
      },
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
        runningByBotId: {
          ...(state.accountScope === scope ? state.runningByBotId : {}),
          [botId]: true,
        },
      };
    });

    return record;
  },

  finishLookRun: (rawScope, rawBotId, rawRunId, input) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeRequiredBotId(rawBotId);
    const runId = typeof rawRunId === 'string' ? rawRunId.trim() : '';
    const safeNow = normalizeTimestamp(input.nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const prevBot = bucket.botStatesById[botId] ?? createDefaultBotState(botId);

    const summaryLine = sanitizeOptionalNote(input.summaryLine, MAX_SUMMARY_LINE_LENGTH);
    const error = sanitizeOptionalError(input.error);
    const engineNote = sanitizeOptionalNote(input.engineNote, MAX_ENGINE_NOTE_LENGTH);
    const suggestionCount = normalizeNonNegativeInt(input.suggestionCount, 0);
    const vetoEnqueuedCount = normalizeNonNegativeInt(input.vetoEnqueuedCount, 0);

    let consecutiveFailures = prevBot.consecutiveFailures;
    let pausedByFailures = prevBot.pausedByFailures;
    let nextSetting = prevBot.setting;
    let lastError = prevBot.lastError;
    let finalOutcome: BotLookAroundRunOutcome = VALID_OUTCOMES.has(input.outcome)
      ? input.outcome
      : 'error';
    let autoPaused = false;

    if (input.countAsFailure === true) {
      consecutiveFailures += 1;
      lastError = error ?? prevBot.lastError ?? 'Look-around run failed';
      if (consecutiveFailures >= LOOK_FAILURES_TO_PAUSE) {
        nextSetting = { ...prevBot.setting, on: false };
        pausedByFailures = true;
        finalOutcome = 'paused_failures';
        autoPaused = true;
      }
    } else if (finalOutcome === 'suggestions' || finalOutcome === 'quiet') {
      consecutiveFailures = 0;
      pausedByFailures = false;
      lastError = undefined;
    } else if (finalOutcome === 'paused_failures') {
      consecutiveFailures = Math.max(consecutiveFailures, LOOK_FAILURES_TO_PAUSE);
      nextSetting = { ...prevBot.setting, on: false };
      pausedByFailures = true;
      autoPaused = true;
      if (error !== undefined) {
        lastError = error;
      }
    } else if (error !== undefined) {
      lastError = error;
    }

    const runs = prevBot.runs.map((run) => {
      if (run.id !== runId) return run;
      const updatedRun: BotLookAroundRunRecord = {
        ...run,
        endedAt: safeNow,
        outcome: finalOutcome,
        suggestionCount,
        vetoEnqueuedCount,
      };
      if (summaryLine !== undefined) updatedRun.summaryLine = summaryLine;
      if (error !== undefined) updatedRun.error = error;
      if (engineNote !== undefined) updatedRun.engineNote = engineNote;
      return updatedRun;
    });

    const nextBot: BotLookAroundBotState = {
      botId: prevBot.botId,
      setting: nextSetting,
      ...(prevBot.armedAt !== undefined ? { armedAt: prevBot.armedAt } : {}),
      consecutiveFailures,
      pausedByFailures,
      ...(lastError !== undefined ? { lastError } : {}),
      runs,
    };

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      botStatesById: {
        ...bucket.botStatesById,
        [botId]: nextBot,
      },
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      const nextRunning = {
        ...(state.accountScope === scope ? state.runningByBotId : {}),
        [botId]: false,
      };
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
        runningByBotId: nextRunning,
      };
    });

    return { autoPaused, consecutiveFailures };
  },

  upsertSuggestions: (rawScope, rawBotId, drafts, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeRequiredBotId(rawBotId);
    const safeNow = normalizeTimestamp(nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);

    const working = [...bucket.suggestions];
    const upserted: BotProactiveSuggestion[] = [];

    for (let i = 0; i < drafts.length; i += 1) {
      const draft = drafts[i];
      if (!draft || typeof draft !== 'object') continue;
      if (
        typeof draft.dedupeKey !== 'string' ||
        typeof draft.title !== 'string' ||
        typeof draft.why !== 'string' ||
        typeof draft.ask !== 'string'
      ) {
        continue;
      }

      if (
        containsAnySecret(draft.title) ||
        containsAnySecret(draft.why) ||
        containsAnySecret(draft.ask) ||
        containsAnySecret(draft.dedupeKey) ||
        (typeof draft.linkUrl === 'string' && containsAnySecret(draft.linkUrl)) ||
        (typeof draft.workspaceRoot === 'string' && containsAnySecret(draft.workspaceRoot))
      ) {
        continue;
      }

      const dedupeKey = sanitizeSingleLine(draft.dedupeKey, MAX_DEDUPE_KEY_LENGTH);
      const title = sanitizeSingleLine(draft.title, SUGGESTION_LIMITS.title);
      const why = sanitizeSingleLine(draft.why, SUGGESTION_LIMITS.why);
      const ask = sanitizeMultiline(draft.ask, SUGGESTION_LIMITS.ask);
      if (!dedupeKey || !title || !why || !ask) continue;

      const safeLinkUrl =
        typeof draft.linkUrl === 'string' && isSafeSuggestionLinkUrl(draft.linkUrl)
          ? draft.linkUrl.trim()
          : undefined;
      const safeWorkspaceRoot =
        typeof draft.workspaceRoot === 'string'
          ? sanitizeSingleLine(draft.workspaceRoot, MAX_WORKSPACE_ROOT_LENGTH) || undefined
          : undefined;

      // Re-check after sanitization so stripped control/whitespace characters cannot reassemble a secret.
      if (
        containsAnySecret(dedupeKey) ||
        containsAnySecret(title) ||
        containsAnySecret(why) ||
        containsAnySecret(ask) ||
        (safeLinkUrl !== undefined && containsAnySecret(safeLinkUrl)) ||
        (safeWorkspaceRoot !== undefined && containsAnySecret(safeWorkspaceRoot))
      ) {
        continue;
      }

      const normalizedTitleKey = normalizeSuggestionTitleKey(title);
      if (
        hasOwn(bucket.dismissedKeys, dedupeKey) ||
        (normalizedTitleKey.length > 0 && hasOwn(bucket.dismissedTitleKeys, normalizedTitleKey))
      ) {
        continue;
      }

      const source = isBotSuggestionSource(draft.source) ? draft.source : 'look_around';
      const kind = isBotSuggestionKind(draft.kind) ? draft.kind : 'next_step';
      const severity = isBotSuggestionSeverity(draft.severity) ? draft.severity : 'info';
      const safeRef = sanitizeRef(draft.ref);
      const safeVetoActionId = sanitizeOptionalNote(draft.vetoActionId, 128);

      const existingIdx = working.findIndex(
        (item) => item.status === 'open' && item.botId === botId && item.dedupeKey === dedupeKey,
      );

      if (existingIdx < 0) {
        const alreadyHandled = working.some(
          (item) =>
            item.botId === botId &&
            item.dedupeKey === dedupeKey &&
            (item.status === 'started' || item.status === 'vetoed' || item.status === 'skipped'),
        );
        if (alreadyHandled) {
          continue;
        }
      }

      if (existingIdx >= 0) {
        const existing = working[existingIdx];
        const nextLinkUrl = draft.linkUrl !== undefined ? safeLinkUrl : existing.linkUrl;
        const nextWorkspaceRoot = safeWorkspaceRoot ?? existing.workspaceRoot;
        const nextRef = safeRef ?? existing.ref;
        const nextVetoActionId = safeVetoActionId ?? existing.vetoActionId;

        const merged: BotProactiveSuggestion = {
          id: existing.id,
          botId: existing.botId,
          dedupeKey: existing.dedupeKey,
          normalizedTitleKey,
          source,
          kind,
          severity,
          title,
          why,
          ask,
          ...(nextLinkUrl !== undefined ? { linkUrl: nextLinkUrl } : {}),
          ...(nextWorkspaceRoot !== undefined ? { workspaceRoot: nextWorkspaceRoot } : {}),
          ...(nextRef !== undefined ? { ref: nextRef } : {}),
          ...(nextVetoActionId !== undefined ? { vetoActionId: nextVetoActionId } : {}),
          createdAt: existing.createdAt,
          updatedAt: safeNow,
          status: 'open',
          ...(existing.seenAt !== undefined ? { seenAt: existing.seenAt } : {}),
        };
        working[existingIdx] = merged;
        const upsertedIdx = upserted.findIndex((item) => item.id === merged.id);
        if (upsertedIdx >= 0) {
          upserted[upsertedIdx] = merged;
        } else {
          upserted.push(merged);
        }
      } else {
        const created: BotProactiveSuggestion = {
          id: nextId('sug', safeNow),
          botId,
          dedupeKey,
          normalizedTitleKey,
          source,
          kind,
          severity,
          title,
          why,
          ask,
          ...(safeLinkUrl !== undefined ? { linkUrl: safeLinkUrl } : {}),
          ...(safeWorkspaceRoot !== undefined ? { workspaceRoot: safeWorkspaceRoot } : {}),
          ...(safeRef !== undefined ? { ref: safeRef } : {}),
          ...(safeVetoActionId !== undefined ? { vetoActionId: safeVetoActionId } : {}),
          createdAt: safeNow,
          updatedAt: safeNow,
          status: 'open',
          ...(typeof draft.seenAt === 'number' && Number.isFinite(draft.seenAt)
            ? { seenAt: Math.floor(draft.seenAt) }
            : {}),
        };
        working.push(created);
        upserted.push(created);
      }
    }

    if (upserted.length === 0) {
      return [];
    }

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      suggestions: capAndSortSuggestions(working),
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });

    return upserted;
  },

  markSuggestionsSeen: (rawScope, rawBotId, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    const botIdFilter = typeof rawBotId === 'string' && rawBotId.trim() ? rawBotId.trim() : null;
    const safeNow = normalizeTimestamp(nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);

    let changed = false;
    const nextSuggestions = bucket.suggestions.map((item) => {
      if (item.status !== 'open' || item.seenAt !== undefined) return item;
      if (botIdFilter !== null && item.botId !== botIdFilter) return item;
      changed = true;
      return { ...item, seenAt: safeNow };
    });

    if (!changed) return;

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      suggestions: nextSuggestions,
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });
  },

  markSuggestionStatus: (rawScope, rawSuggestionId, status, options) => {
    const scope = normalizeAccountScope(rawScope);
    const suggestionId = typeof rawSuggestionId === 'string' ? rawSuggestionId.trim() : '';
    const rawStatus: unknown = status;
    if (!suggestionId || !isBotSuggestionStatus(rawStatus) || rawStatus === 'open') {
      return null;
    }

    const safeNow = normalizeTimestamp(options?.nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const existing = bucket.suggestions.find((item) => item.id === suggestionId);
    if (!existing || (status === 'skipped' && (existing.status !== 'open' || existing.vetoActionId))) {
      return null;
    }

    const vetoActionId = sanitizeOptionalNote(options?.vetoActionId, 128) ?? existing.vetoActionId;
    const isCiStart = existing.kind === 'ci_failed' && status === 'started';
    const sessionKey = isCiStart && options?.sessionKey
      ? sanitizeRef({ sessionKey: options.sessionKey })?.sessionKey : undefined;
    const ciPassedAt = options?.ciPassedAt;
    if (ciPassedAt !== undefined && (!isCiStart || existing.status !== 'started' || existing.ref?.ciPassedAt
      || !Number.isFinite(ciPassedAt) || ciPassedAt <= Math.max(existing.ref?.ciObservedAt ?? existing.createdAt, existing.resolvedAt ?? 0))) {
      return null;
    }

    const updated: BotProactiveSuggestion = {
      ...existing,
      status,
      updatedAt: safeNow,
      resolvedAt: isCiStart && existing.status === 'started' ? existing.resolvedAt : safeNow,
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
    };
    if (sessionKey) updated.ref = { ...updated.ref, sessionKey };
    if (ciPassedAt !== undefined) updated.ref = { ...updated.ref, ciPassedAt };

    let nextDismissedKeys = bucket.dismissedKeys;
    let nextDismissedTitleKeys = bucket.dismissedTitleKeys;
    if (status === 'dismissed' || status === 'vetoed') {
      nextDismissedKeys = upsertTimestampMap(
        bucket.dismissedKeys,
        existing.dedupeKey,
        safeNow,
        SUGGESTION_LIMITS.maxDismissedKeys,
      );
      // CI titles are human-readable and omit the SHA. Dismissing this run must not suppress a new one.
      if (status === 'dismissed' && existing.kind !== 'ci_failed' && existing.normalizedTitleKey.length > 0) {
        nextDismissedTitleKeys = upsertTimestampMap(
          bucket.dismissedTitleKeys,
          existing.normalizedTitleKey,
          safeNow,
          SUGGESTION_LIMITS.maxDismissedKeys,
        );
      }
    }

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      suggestions: capAndSortSuggestions(
        bucket.suggestions.map((item) => (item.id === suggestionId ? updated : item)),
      ),
      dismissedKeys: nextDismissedKeys,
      dismissedTitleKeys: nextDismissedTitleKeys,
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });

    return updated;
  },

  attachVetoToSuggestion: (rawScope, rawSuggestionId, rawVetoActionId, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    const suggestionId = typeof rawSuggestionId === 'string' ? rawSuggestionId.trim() : '';
    if (
      !suggestionId ||
      typeof rawVetoActionId !== 'string' ||
      containsAnySecret(rawVetoActionId)
    ) {
      return;
    }
    const vetoActionId = sanitizeOptionalNote(rawVetoActionId, 128);
    if (!vetoActionId) return;

    const safeNow = normalizeTimestamp(nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    let found = false;
    const updatedList = bucket.suggestions.map((item) => {
      if (item.id !== suggestionId) return item;
      found = true;
      return {
        ...item,
        vetoActionId,
        updatedAt: safeNow,
      };
    });
    if (!found) return;

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      suggestions: capAndSortSuggestions(updatedList),
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });
  },

  recordTriagedRadarKey: (rawScope, rawKey, nowMs) => {
    const scope = normalizeAccountScope(rawScope);
    if (typeof rawKey !== 'string') return;
    const key = sanitizeSingleLine(rawKey, MAX_DEDUPE_KEY_LENGTH);
    if (!key || !isSafeMapKey(key)) return;

    const safeNow = normalizeTimestamp(nowMs);
    const current = get();
    const bucket = resolveBucketForScope(current, scope);
    const nextTriaged = upsertTimestampMap(
      bucket.triagedRadarKeys,
      key,
      safeNow,
      SUGGESTION_LIMITS.maxTriagedKeys,
    );

    const nextBucket: PersistedLookAroundBucket = {
      ...bucket,
      triagedRadarKeys: nextTriaged,
    };
    saveScopeBucket(scope, nextBucket);

    set((state) => {
      if (state.hydrated && state.accountScope !== scope) {
        return {};
      }
      return {
        accountScope: scope,
        hydrated: true,
        ...nextBucket,
      };
    });
  },

  hasTriagedRadarKey: (rawScope, rawKey) => {
    const scope = normalizeAccountScope(rawScope);
    if (typeof rawKey !== 'string') return false;
    const key = sanitizeSingleLine(rawKey, MAX_DEDUPE_KEY_LENGTH);
    if (!key || !isSafeMapKey(key)) return false;
    const bucket = resolveBucketForScope(get(), scope);
    return hasOwn(bucket.triagedRadarKeys, key);
  },

  resetForScope: (rawScope) => {
    set(createInitialState(rawScope));
  },
}));

/** Returns open suggestions (optionally scoped to `botId`), newest first. */
export function selectOpenSuggestions(
  suggestions: readonly BotProactiveSuggestion[],
  botId?: string,
): BotProactiveSuggestion[] {
  const filterId = typeof botId === 'string' && botId.trim() ? botId.trim() : null;
  const open: BotProactiveSuggestion[] = [];
  for (let i = 0; i < suggestions.length; i += 1) {
    const item = suggestions[i];
    if (item.status !== 'open') continue;
    if (filterId !== null && item.botId !== filterId) continue;
    open.push(item);
  }
  open.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  return open;
}

/** Counts open suggestions without a `seenAt` timestamp (optionally scoped to `botId`). */
export function selectUnseenSuggestionCount(
  suggestions: readonly BotProactiveSuggestion[],
  botId?: string,
): number {
  const filterId = typeof botId === 'string' && botId.trim() ? botId.trim() : null;
  let count = 0;
  for (let i = 0; i < suggestions.length; i += 1) {
    const item = suggestions[i];
    if (item.status !== 'open' || item.seenAt !== undefined) continue;
    if (filterId !== null && item.botId !== filterId) continue;
    count += 1;
  }
  return count;
}

/** Collects deduplicated suggestion titles per status bucket for prompt history. */
export function selectSuggestionHistoryForBot(
  suggestions: readonly BotProactiveSuggestion[],
  botId: string,
): { open: string[]; started: string[]; dismissed: string[] } {
  const targetId = typeof botId === 'string' ? botId.trim() : '';
  const open: string[] = [];
  const started: string[] = [];
  const dismissed: string[] = [];
  if (!targetId) {
    return { open, started, dismissed };
  }

  const seenOpen = new Set<string>();
  const seenStarted = new Set<string>();
  const seenDismissed = new Set<string>();

  for (let i = 0; i < suggestions.length; i += 1) {
    const item = suggestions[i];
    if (item.botId !== targetId) continue;
    const dedupe = item.normalizedTitleKey || item.title.toLowerCase();
    if (item.status === 'open' && !seenOpen.has(dedupe)) {
      seenOpen.add(dedupe);
      open.push(item.title);
    } else if (item.status === 'started' && !seenStarted.has(dedupe)) {
      seenStarted.add(dedupe);
      started.push(item.title);
    } else if (item.status === 'dismissed' && !seenDismissed.has(dedupe)) {
      seenDismissed.add(dedupe);
      dismissed.push(item.title);
    }
  }

  return { open, started, dismissed };
}
