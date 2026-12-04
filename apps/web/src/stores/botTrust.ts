/**
 * Strict DP4 Zustand store: Background Bot Wakeup Daemon status, Durable Veto
 * Window Queue state, Dynamic Trust Ladder metrics, and per-Bot optimistic veto
 * preferences.
 *
 * DSM Rules (DP4):
 * - MAY import from `lib/*`, `platform/desktopCommands.ts`, and `zustand`.
 * - MUST NOT import from `stores/auth`, `stores/chat`, `stores/workbench`,
 *   `stores/workLedger`, `stores/acpAgents`, `stores/codexWorkspace`,
 *   `lib/client.ts`, `agent/`, `kernel/`, `lan/`, or direct Tauri SDKs.
 * - `accountScope` is always passed explicitly into every store action.
 */

import { create } from 'zustand';
import { detectBotSecretPattern } from '../lib/botProfiles';
import {
  applyBotTrustOutcome,
  createEmptyBotTrustStats,
  DEFAULT_VETO_DELAY_SECONDS,
  isValidVetoDelaySeconds,
  isVetoActionKind,
  isVetoActionStatus,
  MAX_VETO_DELAY_SECONDS,
  MIN_VETO_DELAY_SECONDS,
  type BotDaemonStatus,
  type BotTrustOutcome,
  type BotTrustStats,
  type BotVetoActionRecord,
  type BotVetoEnqueueInput,
  type VetoActionStatus,
} from '../lib/botTrustLadder';
import { isTauri, isTauriRuntime } from '../lib/http';
import {
  approveButlerBotVetoNow,
  cancelButlerBotVeto,
  enqueueButlerBotVeto,
  getButlerBotDaemonStatus,
  listButlerBotVetos,
  markButlerBotVetoOutcome,
  setButlerBotDaemonEnabled,
} from '../platform/desktopCommands';

const STORAGE_PREFIX = 'rcx-bot-trust-v1';
const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MAX_PAYLOAD_JSON_BYTES = 64 * 1024;
const MAX_EVIDENCE_JSON_BYTES = 32 * 1024;
const MAX_REASON_CHARS = 1000;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const MULTILINE_CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export type BotVetoEnqueuePayload = Omit<BotVetoEnqueueInput, 'accountScope'> & {
  accountScope?: string;
};

export interface BotVetoPreferencePatch {
  delaySeconds?: number;
  optimisticMode?: boolean;
}

export interface BotTrustState {
  accountScope: string;
  daemonStatus: BotDaemonStatus | null;
  vetoActions: BotVetoActionRecord[];
  trustStatsByBotId: Record<string, BotTrustStats>;
  vetoDelayByBotId: Record<string, number>;
  optimisticModeByBotId: Record<string, boolean>;
  loading: boolean;
  error: string | null;
}

export interface BotTrustActions {
  refreshDaemonStatus: (accountScope: string) => Promise<BotDaemonStatus>;
  setDaemonEnabled: (accountScope: string, enabled: boolean) => Promise<BotDaemonStatus>;
  refreshVetoActions: (
    accountScope: string,
    status?: VetoActionStatus | null,
    limit?: number | null,
  ) => Promise<BotVetoActionRecord[]>;
  enqueueVeto: (
    accountScope: string,
    input: BotVetoEnqueuePayload,
  ) => Promise<BotVetoActionRecord>;
  cancelVeto: (
    accountScope: string,
    id: string,
    reason?: string | null,
  ) => Promise<BotVetoActionRecord>;
  approveVetoNow: (accountScope: string, id: string) => Promise<BotVetoActionRecord>;
  markVetoOutcome: (
    accountScope: string,
    id: string,
    executed: boolean,
    reason?: string | null,
  ) => Promise<BotVetoActionRecord>;
  recordBotOutcome: (
    accountScope: string,
    botId: string,
    outcome: BotTrustOutcome,
    nowMs?: number,
  ) => BotTrustStats;
  setBotVetoPreference: (
    accountScope: string,
    botId: string,
    pref: BotVetoPreferencePatch,
  ) => void;
  resetForScope: (accountScope: string) => void;
}

export type BotTrustStore = BotTrustState & BotTrustActions;

interface PersistedTrustScopeBucket {
  daemonEnabled: boolean;
  lastTickAt: number | null;
  vetoActions: BotVetoActionRecord[];
  trustStatsByBotId: Record<string, BotTrustStats>;
  vetoDelayByBotId: Record<string, number>;
  optimisticModeByBotId: Record<string, boolean>;
}

const memoryFallbackBuckets = new Map<string, PersistedTrustScopeBucket>();
let hydratedMetaScope: string | null = null;
let daemonRequestSeq = 0;
let vetoListRequestSeq = 0;
let localIdCounter = 0;

function useDesktopBackend(): boolean {
  return isTauri || isTauriRuntime();
}

function normalizeAccountScope(accountScope: string): string {
  const trimmed = typeof accountScope === 'string' ? accountScope.trim() : '';
  return trimmed || DEFAULT_LOCAL_SCOPE;
}

function assertValidScope(scope: string): void {
  if (scope.length === 0 || scope.length > 256 || CONTROL_CHAR_RE.test(scope)) {
    throw new Error('accountScope must be 1..=256 characters with no control characters');
  }
}

function storageKeyForScope(scope: string): string {
  return `${STORAGE_PREFIX}:${scope}`;
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function createEmptyBucket(): PersistedTrustScopeBucket {
  return {
    daemonEnabled: true,
    lastTickAt: null,
    vetoActions: [],
    trustStatsByBotId: {},
    vetoDelayByBotId: {},
    optimisticModeByBotId: {},
  };
}

function sanitizeStatsMap(raw: unknown): Record<string, BotTrustStats> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, BotTrustStats> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const rec = value as Partial<BotTrustStats>;
    out[key] = {
      botId: typeof rec.botId === 'string' && rec.botId.trim() ? rec.botId.trim() : key,
      deliveries: typeof rec.deliveries === 'number' && Number.isFinite(rec.deliveries) ? Math.max(0, Math.floor(rec.deliveries)) : 0,
      passedEvidence: typeof rec.passedEvidence === 'number' && Number.isFinite(rec.passedEvidence) ? Math.max(0, Math.floor(rec.passedEvidence)) : 0,
      vetoes: typeof rec.vetoes === 'number' && Number.isFinite(rec.vetoes) ? Math.max(0, Math.floor(rec.vetoes)) : 0,
      reverts: typeof rec.reverts === 'number' && Number.isFinite(rec.reverts) ? Math.max(0, Math.floor(rec.reverts)) : 0,
      failures: typeof rec.failures === 'number' && Number.isFinite(rec.failures) ? Math.max(0, Math.floor(rec.failures)) : 0,
      consecutiveClean: typeof rec.consecutiveClean === 'number' && Number.isFinite(rec.consecutiveClean) ? Math.max(0, Math.floor(rec.consecutiveClean)) : 0,
      lastUpdatedAt: typeof rec.lastUpdatedAt === 'number' && Number.isFinite(rec.lastUpdatedAt) ? Math.floor(rec.lastUpdatedAt) : 0,
    };
  }
  return out;
}

function sanitizeDelayMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !isValidVetoDelaySeconds(value)) continue;
    out[key] = value;
  }
  return out;
}

function sanitizeOptimisticMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || typeof value !== 'boolean') continue;
    out[key] = value;
  }
  return out;
}

function sanitizeVetoRecords(scope: string, raw: unknown): BotVetoActionRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: BotVetoActionRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Partial<BotVetoActionRecord>;
    if (
      typeof rec.id !== 'string' ||
      rec.accountScope !== scope ||
      typeof rec.botId !== 'string' ||
      !isVetoActionKind(rec.kind) ||
      typeof rec.title !== 'string' ||
      typeof rec.summary !== 'string' ||
      typeof rec.payloadJson !== 'string' ||
      !isVetoActionStatus(rec.status) ||
      typeof rec.delaySeconds !== 'number' ||
      typeof rec.createdAt !== 'number' ||
      typeof rec.expiresAt !== 'number' ||
      typeof rec.updatedAt !== 'number'
    ) {
      continue;
    }
    out.push({
      id: rec.id,
      accountScope: rec.accountScope,
      botId: rec.botId,
      kind: rec.kind,
      title: rec.title,
      summary: rec.summary,
      payloadJson: rec.payloadJson,
      evidenceJson: typeof rec.evidenceJson === 'string' ? rec.evidenceJson : null,
      delaySeconds: rec.delaySeconds,
      status: rec.status,
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      resolvedAt: typeof rec.resolvedAt === 'number' ? rec.resolvedAt : null,
      resolvedReason: typeof rec.resolvedReason === 'string' ? rec.resolvedReason : null,
      updatedAt: rec.updatedAt,
    });
  }
  return out;
}

function loadScopeBucket(scope: string): PersistedTrustScopeBucket {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedTrustScopeBucket>;
        return {
          daemonEnabled: typeof parsed.daemonEnabled === 'boolean' ? parsed.daemonEnabled : true,
          lastTickAt: typeof parsed.lastTickAt === 'number' && Number.isFinite(parsed.lastTickAt) ? parsed.lastTickAt : null,
          vetoActions: sanitizeVetoRecords(scope, parsed.vetoActions),
          trustStatsByBotId: sanitizeStatsMap(parsed.trustStatsByBotId),
          vetoDelayByBotId: sanitizeDelayMap(parsed.vetoDelayByBotId),
          optimisticModeByBotId: sanitizeOptimisticMap(parsed.optimisticModeByBotId),
        };
      }
      const empty = createEmptyBucket();
      return empty;
    }
  } catch {
    // Fall back to in-memory scope map when localStorage is unavailable or corrupt.
  }

  const existing = memoryFallbackBuckets.get(scope);
  if (existing) {
    return {
      daemonEnabled: existing.daemonEnabled,
      lastTickAt: existing.lastTickAt,
      vetoActions: existing.vetoActions.map((r) => ({ ...r })),
      trustStatsByBotId: { ...existing.trustStatsByBotId },
      vetoDelayByBotId: { ...existing.vetoDelayByBotId },
      optimisticModeByBotId: { ...existing.optimisticModeByBotId },
    };
  }
  const empty = createEmptyBucket();
  memoryFallbackBuckets.set(scope, empty);
  return empty;
}

function saveScopeBucket(scope: string, bucket: PersistedTrustScopeBucket): void {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(bucket));
      return;
    }
  } catch {
    // Fall back to in-memory scope map when localStorage rejects writes.
  }
  memoryFallbackBuckets.set(scope, {
    daemonEnabled: bucket.daemonEnabled,
    lastTickAt: bucket.lastTickAt,
    vetoActions: bucket.vetoActions.map((r) => ({ ...r })),
    trustStatsByBotId: { ...bucket.trustStatsByBotId },
    vetoDelayByBotId: { ...bucket.vetoDelayByBotId },
    optimisticModeByBotId: { ...bucket.optimisticModeByBotId },
  });
}

function sortVetoActions(records: readonly BotVetoActionRecord[]): BotVetoActionRecord[] {
  return [...records].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return b.id.localeCompare(a.id);
  });
}

function promoteExpiredInBucket(
  bucket: PersistedTrustScopeBucket,
  nowMs: number,
): { bucket: PersistedTrustScopeBucket; changed: boolean } {
  let changed = false;
  const nextActions = bucket.vetoActions.map((record) => {
    if (record.status === 'pending' && record.expiresAt <= nowMs) {
      changed = true;
      return {
        ...record,
        status: 'ready_to_execute' as const,
        updatedAt: nowMs,
      };
    }
    return record;
  });
  if (!changed) {
    return { bucket, changed: false };
  }
  return {
    bucket: {
      ...bucket,
      lastTickAt: nowMs,
      vetoActions: nextActions,
    },
    changed: true,
  };
}

function buildLocalDaemonStatus(bucket: PersistedTrustScopeBucket, nowMs: number): BotDaemonStatus {
  let pendingVetoCount = 0;
  let readyVetoCount = 0;
  for (const record of bucket.vetoActions) {
    if (record.status === 'pending') pendingVetoCount += 1;
    else if (record.status === 'ready_to_execute') readyVetoCount += 1;
  }
  return {
    running: false,
    enabled: bucket.daemonEnabled,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    lastTickAt: bucket.lastTickAt ?? nowMs,
    pendingMailboxCount: 0,
    pendingVetoCount,
    readyVetoCount,
    lastError: null,
  };
}

function assertNoSecretPattern(value: string, fieldName: string): void {
  const secret = detectBotSecretPattern(value);
  if (secret.matched) {
    throw new Error(`${fieldName} rejected: detected secret pattern (${secret.label})`);
  }
}

function assertNoSecretInJsonValue(parsed: unknown, fieldName: string): void {
  const stack: unknown[] = [parsed];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      assertNoSecretPattern(current, fieldName);
    } else if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
    } else if (current && typeof current === 'object') {
      for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
        assertNoSecretPattern(key, fieldName);
        stack.push(value);
      }
    }
  }
}

function validateLocalOptionalReason(reason: string | null | undefined): string | null {
  if (typeof reason !== 'string') return null;
  if (MULTILINE_CONTROL_CHAR_RE.test(reason)) {
    throw new Error('reason must not contain control characters');
  }
  const trimmed = reason.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_REASON_CHARS) {
    throw new Error(`reason must be <= ${MAX_REASON_CHARS} characters`);
  }
  assertNoSecretPattern(trimmed, 'reason');
  return trimmed;
}

function validateAndBuildLocalVetoRecord(
  scope: string,
  input: BotVetoEnqueuePayload,
  nowMs: number,
): BotVetoActionRecord {
  assertValidScope(scope);

  const botId = typeof input.botId === 'string' ? input.botId.trim() : '';
  if (botId.length === 0 || botId.length > 128 || CONTROL_CHAR_RE.test(botId)) {
    throw new Error('botId must be 1..=128 characters with no control characters');
  }

  if (!isVetoActionKind(input.kind)) {
    throw new Error(`Invalid veto action kind: "${String(input.kind)}"`);
  }

  if (typeof input.title !== 'string' || CONTROL_CHAR_RE.test(input.title)) {
    throw new Error('title must be 1..=200 characters with no control characters');
  }
  const title = input.title.trim();
  if (title.length === 0 || title.length > 200) {
    throw new Error('title must be 1..=200 characters with no control characters');
  }
  assertNoSecretPattern(title, 'title');

  if (typeof input.summary !== 'string' || MULTILINE_CONTROL_CHAR_RE.test(input.summary)) {
    throw new Error('summary must be 1..=2000 characters with no invalid control characters');
  }
  const summary = input.summary.trim();
  if (summary.length === 0 || summary.length > 2000) {
    throw new Error('summary must be 1..=2000 characters with no invalid control characters');
  }
  assertNoSecretPattern(summary, 'summary');

  if (typeof input.payloadJson !== 'string' || !input.payloadJson.trim()) {
    throw new Error('payloadJson must be valid JSON');
  }
  if (utf8ByteLength(input.payloadJson) > MAX_PAYLOAD_JSON_BYTES) {
    throw new Error('payloadJson exceeds 64 KiB limit');
  }
  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(input.payloadJson);
  } catch {
    throw new Error('payloadJson must be valid JSON');
  }
  assertNoSecretPattern(input.payloadJson, 'payloadJson');
  assertNoSecretInJsonValue(parsedPayload, 'payloadJson');

  let evidenceJson: string | null = null;
  if (input.evidenceJson !== undefined && input.evidenceJson !== null) {
    if (typeof input.evidenceJson !== 'string') {
      throw new Error('evidenceJson must be a JSON string or null');
    }
    if (utf8ByteLength(input.evidenceJson) > MAX_EVIDENCE_JSON_BYTES) {
      throw new Error('evidenceJson exceeds 32 KiB limit');
    }
    let parsedEvidence: unknown;
    try {
      parsedEvidence = JSON.parse(input.evidenceJson);
    } catch {
      throw new Error('evidenceJson must be valid JSON');
    }
    assertNoSecretPattern(input.evidenceJson, 'evidenceJson');
    assertNoSecretInJsonValue(parsedEvidence, 'evidenceJson');
    evidenceJson = input.evidenceJson;
  }

  const delaySeconds =
    input.delaySeconds === undefined ? DEFAULT_VETO_DELAY_SECONDS : input.delaySeconds;
  if (!isValidVetoDelaySeconds(delaySeconds)) {
    throw new Error(
      `delaySeconds must be an integer between ${MIN_VETO_DELAY_SECONDS} and ${MAX_VETO_DELAY_SECONDS}`,
    );
  }

  localIdCounter += 1;
  const id = `veto-${nowMs.toString(36)}-${localIdCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  return {
    id,
    accountScope: scope,
    botId,
    kind: input.kind,
    title,
    summary,
    payloadJson: input.payloadJson,
    evidenceJson,
    delaySeconds,
    status: 'pending',
    createdAt: nowMs,
    expiresAt: nowMs + delaySeconds * 1000,
    resolvedAt: null,
    resolvedReason: null,
    updatedAt: nowMs,
  };
}

function transitionLocalVetoCas(
  scope: string,
  id: string,
  expectedStatus: VetoActionStatus,
  updater: (record: BotVetoActionRecord, nowMs: number) => BotVetoActionRecord,
): { updated: BotVetoActionRecord; bucket: PersistedTrustScopeBucket } {
  const nowMs = Date.now();
  const promoted = promoteExpiredInBucket(loadScopeBucket(scope), nowMs);
  const bucket = promoted.bucket;
  const trimmedId = id.trim();
  const index = bucket.vetoActions.findIndex(
    (rec) => rec.id === trimmedId && rec.accountScope === scope,
  );

  if (index < 0) {
    if (promoted.changed) saveScopeBucket(scope, bucket);
    throw new Error(`Veto action not found for accountScope: "${trimmedId}"`);
  }

  const current = bucket.vetoActions[index];
  if (current.status !== expectedStatus) {
    if (promoted.changed) saveScopeBucket(scope, bucket);
    throw new Error(
      `Invalid veto status transition for "${trimmedId}": expected "${expectedStatus}", actual "${current.status}"`,
    );
  }

  const updated = updater(current, nowMs);
  const nextActions = [...bucket.vetoActions];
  nextActions[index] = updated;
  const nextBucket: PersistedTrustScopeBucket = {
    ...bucket,
    vetoActions: nextActions,
  };
  saveScopeBucket(scope, nextBucket);
  return { updated, bucket: nextBucket };
}

function resolveListLimit(limit?: number | null): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_LIST_LIMIT;
  return Math.min(MAX_LIST_LIMIT, Math.max(1, Math.floor(limit)));
}

function upsertVetoAction(
  existing: readonly BotVetoActionRecord[],
  record: BotVetoActionRecord,
): BotVetoActionRecord[] {
  const filtered = existing.filter((item) => item.id !== record.id);
  return sortVetoActions([...filtered, record]);
}

function recomputeCountsOnStatus(
  status: BotDaemonStatus | null,
  records: readonly BotVetoActionRecord[],
): BotDaemonStatus | null {
  if (!status) return null;
  let pendingVetoCount = 0;
  let readyVetoCount = 0;
  for (const rec of records) {
    if (rec.status === 'pending') pendingVetoCount += 1;
    else if (rec.status === 'ready_to_execute') readyVetoCount += 1;
  }
  return {
    ...status,
    pendingVetoCount,
    readyVetoCount,
  };
}

function createInitialState(accountScope: string = DEFAULT_LOCAL_SCOPE): BotTrustState {
  return {
    accountScope: normalizeAccountScope(accountScope),
    daemonStatus: null,
    vetoActions: [],
    trustStatsByBotId: {},
    vetoDelayByBotId: {},
    optimisticModeByBotId: {},
    loading: false,
    error: null,
  };
}

function buildScopeHydrationPatch(
  scope: string,
  scopeChanged: boolean,
  preloadedBucket?: PersistedTrustScopeBucket,
): Partial<BotTrustState> {
  if (!scopeChanged && hydratedMetaScope === scope) {
    return {};
  }
  const bucket = preloadedBucket ?? loadScopeBucket(scope);
  hydratedMetaScope = scope;
  return {
    ...(scopeChanged
      ? {
          accountScope: scope,
          daemonStatus: null,
          vetoActions: [],
        }
      : {}),
    trustStatsByBotId: bucket.trustStatsByBotId,
    vetoDelayByBotId: bucket.vetoDelayByBotId,
    optimisticModeByBotId: bucket.optimisticModeByBotId,
  };
}

export const useBotTrust = create<BotTrustStore>((set, get) => ({
  ...createInitialState(),

  refreshDaemonStatus: async (rawScope) => {
    const scope = normalizeAccountScope(rawScope);
    const seq = (daemonRequestSeq += 1);
    const scopeChanged = get().accountScope !== scope;
    if (scopeChanged) {
      vetoListRequestSeq += 1;
    }
    set({
      ...buildScopeHydrationPatch(scope, scopeChanged),
      loading: true,
      error: null,
    });

    try {
      let status: BotDaemonStatus;
      if (useDesktopBackend()) {
        status = await getButlerBotDaemonStatus(scope);
      } else {
        const nowMs = Date.now();
        const promoted = promoteExpiredInBucket(loadScopeBucket(scope), nowMs);
        if (promoted.changed) {
          saveScopeBucket(scope, promoted.bucket);
        }
        status = buildLocalDaemonStatus(promoted.bucket, nowMs);
      }

      if (seq !== daemonRequestSeq || get().accountScope !== scope) {
        return status;
      }

      set({
        daemonStatus: status,
        loading: false,
        error: null,
      });
      return status;
    } catch (error) {
      if (seq === daemonRequestSeq && get().accountScope === scope) {
        set({ loading: false, error: formatError(error) });
      }
      throw error;
    }
  },

  setDaemonEnabled: async (rawScope, enabled) => {
    const scope = normalizeAccountScope(rawScope);
    const seq = (daemonRequestSeq += 1);
    const scopeChanged = get().accountScope !== scope;
    const priorSameScopeStatus = !scopeChanged ? get().daemonStatus : null;
    if (scopeChanged) {
      vetoListRequestSeq += 1;
    }
    set({
      ...buildScopeHydrationPatch(scope, scopeChanged),
      loading: true,
      error: null,
    });

    try {
      let status: BotDaemonStatus;
      if (useDesktopBackend()) {
        const toggled = await setButlerBotDaemonEnabled(Boolean(enabled));
        if (seq !== daemonRequestSeq || get().accountScope !== scope) {
          return toggled;
        }
        try {
          status = await getButlerBotDaemonStatus(scope);
        } catch {
          const currentState = get();
          if (priorSameScopeStatus !== null) {
            status = {
              ...toggled,
              pendingVetoCount: priorSameScopeStatus.pendingVetoCount,
              readyVetoCount: priorSameScopeStatus.readyVetoCount,
            };
          } else if (currentState.accountScope === scope) {
            status = recomputeCountsOnStatus(toggled, currentState.vetoActions) ?? toggled;
          } else {
            status = toggled;
          }
        }
      } else {
        const nowMs = Date.now();
        const promoted = promoteExpiredInBucket(loadScopeBucket(scope), nowMs);
        const nextBucket: PersistedTrustScopeBucket = {
          ...promoted.bucket,
          daemonEnabled: Boolean(enabled),
          lastTickAt: nowMs,
        };
        saveScopeBucket(scope, nextBucket);
        status = buildLocalDaemonStatus(nextBucket, nowMs);
      }

      if (seq !== daemonRequestSeq || get().accountScope !== scope) {
        return status;
      }

      set({
        daemonStatus: status,
        loading: false,
        error: null,
      });
      return status;
    } catch (error) {
      if (seq === daemonRequestSeq && get().accountScope === scope) {
        set({ loading: false, error: formatError(error) });
      }
      throw error;
    }
  },

  refreshVetoActions: async (rawScope, status = null, limit = null) => {
    const scope = normalizeAccountScope(rawScope);
    const seq = (vetoListRequestSeq += 1);
    const scopeChanged = get().accountScope !== scope;
    if (scopeChanged) {
      daemonRequestSeq += 1;
    }
    const metaBucket = loadScopeBucket(scope);
    set({
      ...buildScopeHydrationPatch(scope, scopeChanged, metaBucket),
      loading: true,
      error: null,
    });

    try {
      let actions: BotVetoActionRecord[];
      if (useDesktopBackend()) {
        actions = sortVetoActions(await listButlerBotVetos(scope, status, limit));
      } else {
        const nowMs = Date.now();
        const promoted = promoteExpiredInBucket(metaBucket, nowMs);
        if (promoted.changed) {
          saveScopeBucket(scope, promoted.bucket);
        }
        const safeLimit = resolveListLimit(limit);
        const filtered = status
          ? promoted.bucket.vetoActions.filter((rec) => rec.status === status)
          : promoted.bucket.vetoActions;
        actions = sortVetoActions(filtered).slice(0, safeLimit);
      }

      if (seq !== vetoListRequestSeq || get().accountScope !== scope) {
        return actions;
      }

      set((state) => ({
        accountScope: scope,
        vetoActions: actions,
        daemonStatus: status ? state.daemonStatus : recomputeCountsOnStatus(state.daemonStatus, actions),
        loading: false,
        error: null,
      }));
      return actions;
    } catch (error) {
      if (seq === vetoListRequestSeq && get().accountScope === scope) {
        set({ loading: false, error: formatError(error) });
      }
      throw error;
    }
  },

  enqueueVeto: async (rawScope, input) => {
    const scope = normalizeAccountScope(rawScope);
    if (get().accountScope === scope) {
      set({ error: null });
    }

    try {
      let created: BotVetoActionRecord;
      if (useDesktopBackend()) {
        created = await enqueueButlerBotVeto({
          ...input,
          accountScope: scope,
        });
      } else {
        const nowMs = Date.now();
        const record = validateAndBuildLocalVetoRecord(scope, input, nowMs);
        const promoted = promoteExpiredInBucket(loadScopeBucket(scope), nowMs);
        const nextBucket: PersistedTrustScopeBucket = {
          ...promoted.bucket,
          vetoActions: sortVetoActions([...promoted.bucket.vetoActions, record]),
        };
        saveScopeBucket(scope, nextBucket);
        created = record;
      }

      set((state) => {
        if (state.accountScope !== scope) {
          return {};
        }
        const nextActions = upsertVetoAction(state.vetoActions, created);
        return {
          vetoActions: nextActions,
          daemonStatus: recomputeCountsOnStatus(state.daemonStatus, nextActions),
          error: null,
        };
      });
      return created;
    } catch (error) {
      if (get().accountScope === scope) {
        set({ error: formatError(error) });
      }
      throw error;
    }
  },

  cancelVeto: async (rawScope, id, reason = null) => {
    const scope = normalizeAccountScope(rawScope);
    if (get().accountScope === scope) {
      set({ error: null });
    }

    try {
      let updated: BotVetoActionRecord;
      if (useDesktopBackend()) {
        updated = await cancelButlerBotVeto(scope, id, reason);
      } else {
        const trimmedReason = validateLocalOptionalReason(reason);
        const result = transitionLocalVetoCas(scope, id, 'pending', (record, nowMs) => ({
          ...record,
          status: 'vetoed',
          resolvedAt: nowMs,
          resolvedReason: trimmedReason,
          updatedAt: nowMs,
        }));
        updated = result.updated;
      }

      set((state) => {
        if (state.accountScope !== scope) {
          return {};
        }
        const nextActions = upsertVetoAction(state.vetoActions, updated);
        return {
          vetoActions: nextActions,
          daemonStatus: recomputeCountsOnStatus(state.daemonStatus, nextActions),
          error: null,
        };
      });
      return updated;
    } catch (error) {
      if (get().accountScope === scope) {
        set({ error: formatError(error) });
      }
      throw error;
    }
  },

  approveVetoNow: async (rawScope, id) => {
    const scope = normalizeAccountScope(rawScope);
    if (get().accountScope === scope) {
      set({ error: null });
    }

    try {
      let updated: BotVetoActionRecord;
      if (useDesktopBackend()) {
        updated = await approveButlerBotVetoNow(scope, id);
      } else {
        const result = transitionLocalVetoCas(scope, id, 'pending', (record, nowMs) => ({
          ...record,
          status: 'ready_to_execute',
          updatedAt: nowMs,
        }));
        updated = result.updated;
      }

      set((state) => {
        if (state.accountScope !== scope) {
          return {};
        }
        const nextActions = upsertVetoAction(state.vetoActions, updated);
        return {
          vetoActions: nextActions,
          daemonStatus: recomputeCountsOnStatus(state.daemonStatus, nextActions),
          error: null,
        };
      });
      return updated;
    } catch (error) {
      if (get().accountScope === scope) {
        set({ error: formatError(error) });
      }
      throw error;
    }
  },

  markVetoOutcome: async (rawScope, id, executed, reason = null) => {
    const scope = normalizeAccountScope(rawScope);
    if (get().accountScope === scope) {
      set({ error: null });
    }

    try {
      let updated: BotVetoActionRecord;
      if (useDesktopBackend()) {
        updated = await markButlerBotVetoOutcome(scope, id, Boolean(executed), reason);
      } else {
        const trimmedReason = validateLocalOptionalReason(reason);
        const nextStatus: VetoActionStatus = executed ? 'executed' : 'failed';
        const result = transitionLocalVetoCas(
          scope,
          id,
          'ready_to_execute',
          (record, nowMs) => ({
            ...record,
            status: nextStatus,
            resolvedAt: nowMs,
            resolvedReason: trimmedReason,
            updatedAt: nowMs,
          }),
        );
        updated = result.updated;
      }

      set((state) => {
        if (state.accountScope !== scope) {
          return {};
        }
        const nextActions = upsertVetoAction(state.vetoActions, updated);
        return {
          vetoActions: nextActions,
          daemonStatus: recomputeCountsOnStatus(state.daemonStatus, nextActions),
          error: null,
        };
      });
      return updated;
    } catch (error) {
      if (get().accountScope === scope) {
        set({ error: formatError(error) });
      }
      throw error;
    }
  },

  recordBotOutcome: (rawScope, botId, outcome, nowMs = Date.now()) => {
    const scope = normalizeAccountScope(rawScope);
    const trimmedBotId = botId.trim();
    if (!trimmedBotId) {
      throw new Error('botId must not be empty');
    }

    const bucket = loadScopeBucket(scope);
    const existing =
      bucket.trustStatsByBotId[trimmedBotId] ?? createEmptyBotTrustStats(trimmedBotId, nowMs);
    const nextStats = applyBotTrustOutcome(existing, outcome, nowMs);
    const nextStatsMap: Record<string, BotTrustStats> = {
      ...bucket.trustStatsByBotId,
      [trimmedBotId]: nextStats,
    };

    saveScopeBucket(scope, {
      ...bucket,
      trustStatsByBotId: nextStatsMap,
    });

    set((state) => {
      if (state.accountScope !== scope) {
        return {};
      }
      const needsSiblingMeta = hydratedMetaScope !== scope;
      hydratedMetaScope = scope;
      return {
        trustStatsByBotId: nextStatsMap,
        ...(needsSiblingMeta
          ? {
              vetoDelayByBotId: bucket.vetoDelayByBotId,
              optimisticModeByBotId: bucket.optimisticModeByBotId,
            }
          : {}),
        error: null,
      };
    });

    return nextStats;
  },

  setBotVetoPreference: (rawScope, botId, pref) => {
    const scope = normalizeAccountScope(rawScope);
    const trimmedBotId = botId.trim();
    if (!trimmedBotId) {
      throw new Error('botId must not be empty');
    }

    if (pref.delaySeconds !== undefined && !isValidVetoDelaySeconds(pref.delaySeconds)) {
      throw new Error(
        `delaySeconds must be an integer between ${MIN_VETO_DELAY_SECONDS} and ${MAX_VETO_DELAY_SECONDS}`,
      );
    }

    const bucket = loadScopeBucket(scope);
    const nextDelays: Record<string, number> = { ...bucket.vetoDelayByBotId };
    const nextOptimistic: Record<string, boolean> = { ...bucket.optimisticModeByBotId };

    if (pref.delaySeconds !== undefined) {
      nextDelays[trimmedBotId] = pref.delaySeconds;
    }
    if (pref.optimisticMode !== undefined) {
      nextOptimistic[trimmedBotId] = Boolean(pref.optimisticMode);
    }

    saveScopeBucket(scope, {
      ...bucket,
      vetoDelayByBotId: nextDelays,
      optimisticModeByBotId: nextOptimistic,
    });

    set((state) => {
      if (state.accountScope !== scope) {
        return {};
      }
      const needsSiblingMeta = hydratedMetaScope !== scope;
      hydratedMetaScope = scope;
      return {
        ...(needsSiblingMeta
          ? {
              trustStatsByBotId: bucket.trustStatsByBotId,
            }
          : {}),
        vetoDelayByBotId: nextDelays,
        optimisticModeByBotId: nextOptimistic,
        error: null,
      };
    });
  },

  resetForScope: (rawScope) => {
    hydratedMetaScope = null;
    daemonRequestSeq += 1;
    vetoListRequestSeq += 1;
    set(createInitialState(rawScope));
  },
}));
