/**
 * Strict DP4 Zustand store: per-account-scope authenticated Bot webhook registry
 * & local server configuration bridge with deterministic non-plaintext local
 * fallback for web/test environments.
 *
 * DSM Rules (DP4):
 * - Imports ONLY from `zustand`, `../lib/*`, and `../platform/desktopCommands`.
 * - MUST NOT import from `stores/*`, `lib/client.ts`, `agent/`, `kernel/`,
 *   `lan/`, or direct Tauri SDKs.
 * - Every scope-owned action receives an explicit `accountScope: string`.
 * - NEVER persists `senderKeyOnce` to `localStorage` or store state.
 */

import { create } from 'zustand';
import { containsAnySecret } from '../lib/botLookAround';
import {
  buildWebhookEndpointUrl,
  isValidWebhookFieldName,
  isValidWebhookSlug,
  MAX_WEBHOOK_FIELDS,
  MAX_WEBHOOK_NAME_CHARS,
  MAX_WEBHOOK_PROMPT_CHARS,
  MAX_WEBHOOKS_PER_SCOPE,
  validateWebhookCreateInput,
} from '../lib/botWebhooks';
import { isTauri, isTauriRuntime } from '../lib/http';
import {
  configureButlerBotWebhookServer,
  createButlerBotWebhook,
  deleteButlerBotWebhook,
  getButlerBotWebhookServerStatus,
  listButlerBotWebhooks,
  probeButlerBotWebhook,
  rotateButlerBotWebhookKey,
  setButlerBotWebhookEnabled,
  type BotWebhookBindMode,
  type BotWebhookCreateResult,
  type BotWebhookProbeResult,
  type BotWebhookRecord,
  type BotWebhookRotateResult,
  type BotWebhookServerStatus,
} from '../platform/desktopCommands';

export type {
  BotWebhookBindMode,
  BotWebhookCreateResult,
  BotWebhookProbeResult,
  BotWebhookRecord,
  BotWebhookRotateResult,
  BotWebhookServerStatus,
};

export const BOT_WEBHOOKS_STORAGE_PREFIX = 'rcx-bot-webhooks-v1';

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_LOCAL_WEBHOOK_PORT = 48787;
const MIN_PREFERRED_PORT = 1024;
const MAX_PREFERRED_PORT = 65535;
const MAX_SCOPE_LENGTH = 256;
const MAX_ID_LENGTH = 128;
const MAX_ERROR_LENGTH = 300;
const MAX_MASKED_PREVIEW_LENGTH = 16;
const MAX_URL_LENGTH = 2048;
const REDACTED_TEXT = '[redacted]';

const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f-\u009f]/;
const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const ZERO_WIDTH_SEP_RE = /[\u00ad\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;
const ROCKETX_WEBHOOK_KEY_RE = /\brkx_wh_[A-Za-z0-9_-]{16,}\b/i;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export interface BotWebhooksState {
  accountScope: string;
  hydrated: boolean;
  serverStatus: BotWebhookServerStatus;
  webhooks: BotWebhookRecord[];
  loading: boolean;
  error: string | null;
}

export interface BotWebhooksActions {
  hydrate: (accountScope: string, force?: boolean) => void;
  refreshServerStatus: () => Promise<BotWebhookServerStatus>;
  configureServer: (input: {
    enabled: boolean;
    bindMode?: BotWebhookBindMode;
    preferredPort?: number | null;
  }) => Promise<BotWebhookServerStatus>;
  refreshWebhooks: (
    accountScope: string,
    botId?: string | null,
  ) => Promise<BotWebhookRecord[]>;
  createWebhook: (
    accountScope: string,
    input: {
      botId: string;
      name: string;
      slug: string;
      promptTemplate: string;
      allowedFields: string[];
    },
  ) => Promise<BotWebhookCreateResult>;
  setWebhookEnabled: (
    accountScope: string,
    id: string,
    enabled: boolean,
  ) => Promise<BotWebhookRecord>;
  rotateWebhookKey: (
    accountScope: string,
    id: string,
  ) => Promise<BotWebhookRotateResult>;
  deleteWebhook: (accountScope: string, id: string) => Promise<boolean>;
  probeWebhook: (accountScope: string, id: string) => Promise<BotWebhookProbeResult>;
  resetForScope: (accountScope: string) => void;
}

export type BotWebhooksStore = BotWebhooksState & BotWebhooksActions;

interface PersistedWebhookScopeBucket {
  webhooks: BotWebhookRecord[];
}

const memoryFallbackBuckets = new Map<string, PersistedWebhookScopeBucket>();
const scopeListSeq = new Map<string, number>();
const scopeResetSeq = new Map<string, number>();
const recordMutationSeq = new Map<string, number>();
const inFlightByScope = new Map<string, Set<number>>();
const serverInFlightTokens = new Set<number>();

let serverStatusReqSeq = 0;
let requestTokenCounter = 0;
let localWebhookCounter = 0;
let localKeyCounter = 0;

function createDefaultServerStatus(): BotWebhookServerStatus {
  return {
    running: false,
    bindMode: 'loopback',
    bindAddr: '127.0.0.1',
    port: null,
    baseUrl: null,
    activeWebhookCount: 0,
  };
}

let localServerStatus: BotWebhookServerStatus = createDefaultServerStatus();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDesktopTauriEnv(): boolean {
  return Boolean(isTauri || isTauriRuntime());
}

function containsAnyCredential(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  if (containsAnySecret(text) || ROCKETX_WEBHOOK_KEY_RE.test(text)) return true;
  const stripped = text.replace(NON_WHITESPACE_CONTROL_RE, '').replace(ZERO_WIDTH_SEP_RE, '');
  if (stripped !== text && (containsAnySecret(stripped) || ROCKETX_WEBHOOK_KEY_RE.test(stripped))) {
    return true;
  }
  const nfkc = stripped
    .normalize('NFKC')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .replace(ZERO_WIDTH_SEP_RE, '');
  if (ROCKETX_WEBHOOK_KEY_RE.test(nfkc)) return true;
  if (/[\r\n]/.test(nfkc) && ROCKETX_WEBHOOK_KEY_RE.test(nfkc.replace(/[\r\n]+/g, ''))) {
    return true;
  }
  return false;
}

function sliceSafeUtf16(value: string, maxLen: number): string {
  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 0;
  if (limit === 0) return '';
  if (value.length <= limit) return value;
  let end = limit;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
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

function sanitizeErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown_error';
  if (containsAnyCredential(raw)) return REDACTED_TEXT;
  const cleaned = sanitizeSingleLine(raw, MAX_ERROR_LENGTH);
  if (!cleaned) return 'unknown_error';
  if (containsAnyCredential(cleaned)) return REDACTED_TEXT;
  return cleaned;
}

function normalizeAccountScope(accountScope: string): string {
  const trimmed = typeof accountScope === 'string' ? accountScope.trim() : '';
  const scope = trimmed || DEFAULT_LOCAL_SCOPE;
  if (scope.length > MAX_SCOPE_LENGTH || CONTROL_CHAR_TEST_RE.test(scope)) {
    throw new Error('invalid_account_scope');
  }
  if (containsAnyCredential(scope)) {
    throw new Error('invalid_account_scope');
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

function normalizeIdentifier(raw: string, errorCode: string): string {
  if (typeof raw !== 'string') throw new Error(errorCode);
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_ID_LENGTH ||
    CONTROL_CHAR_TEST_RE.test(trimmed) ||
    trimmed.includes('..') ||
    FORBIDDEN_KEYS.has(trimmed) ||
    containsAnyCredential(raw) ||
    containsAnyCredential(trimmed)
  ) {
    throw new Error(errorCode);
  }
  return trimmed;
}

function tryNormalizeOptionalBotId(botId?: string | null): string | null {
  if (botId === undefined || botId === null) return null;
  if (typeof botId !== 'string') return null;
  const trimmed = botId.trim();
  if (!trimmed) return null;
  try {
    return normalizeIdentifier(trimmed, 'invalid_bot_id');
  } catch {
    return null;
  }
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function normalizeNullableTimestamp(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return null;
}

function normalizeNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function maskSenderKey(key: string): string {
  const suffix = key.length >= 4 ? key.slice(-4) : key;
  return `••••${suffix}`;
}

function sanitizeMaskedPreview(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (containsAnyCredential(raw)) return null;
  const cleaned = sanitizeSingleLine(raw, MAX_MASKED_PREVIEW_LENGTH);
  if (!cleaned || containsAnyCredential(cleaned)) return null;
  if (/^rkx_wh_/i.test(cleaned)) return null;
  return cleaned;
}

function sanitizeSafeBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_CHAR_TEST_RE.test(raw) || containsAnyCredential(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    const path = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${parsed.origin}${path}`;
    if (containsAnyCredential(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

function sanitizeServerStatus(
  raw: unknown,
  fallback: BotWebhookServerStatus = createDefaultServerStatus(),
): BotWebhookServerStatus {
  if (!isPlainRecord(raw)) return { ...fallback };
  const bindMode: BotWebhookBindMode = raw.bindMode === 'lan' ? 'lan' : 'loopback';
  const defaultAddr = bindMode === 'lan' ? '0.0.0.0' : '127.0.0.1';
  const rawAddr =
    typeof raw.bindAddr === 'string' && !containsAnyCredential(raw.bindAddr)
      ? sanitizeSingleLine(raw.bindAddr, 64)
      : '';
  const bindAddr = rawAddr || defaultAddr;
  const running = Boolean(raw.running);
  const rawPort = raw.port;
  const port =
    running &&
    typeof rawPort === 'number' &&
    Number.isInteger(rawPort) &&
    rawPort >= 1 &&
    rawPort <= MAX_PREFERRED_PORT
      ? rawPort
      : null;
  const baseUrl = running ? sanitizeSafeBaseUrl(raw.baseUrl) : null;
  const activeWebhookCount = normalizeNonNegativeInt(raw.activeWebhookCount, 0);
  return {
    running,
    bindMode,
    bindAddr,
    port,
    baseUrl,
    activeWebhookCount,
  };
}

/**
 * Allowlists exact `BotWebhookRecord` properties and drops any secret-bearing
 * or cross-scope entry so `senderKeyOnce` can never leak into state or storage.
 */
function sanitizeWebhookRecord(raw: unknown, expectedScope: string): BotWebhookRecord | null {
  if (!isPlainRecord(raw)) return null;

  const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
  const rawBotId = typeof raw.botId === 'string' ? raw.botId.trim() : '';
  const rawScope = typeof raw.accountScope === 'string' ? raw.accountScope.trim() : '';
  const rawName = typeof raw.name === 'string' ? raw.name : '';
  const rawSlug = typeof raw.slug === 'string' ? raw.slug.trim() : '';
  const rawPrompt = typeof raw.promptTemplate === 'string' ? raw.promptTemplate : '';

  if (rawScope && rawScope !== expectedScope) return null;
  if (
    !rawId ||
    rawId.length > MAX_ID_LENGTH ||
    CONTROL_CHAR_TEST_RE.test(rawId) ||
    rawId.includes('..') ||
    FORBIDDEN_KEYS.has(rawId)
  ) {
    return null;
  }
  if (
    !rawBotId ||
    rawBotId.length > MAX_ID_LENGTH ||
    CONTROL_CHAR_TEST_RE.test(rawBotId) ||
    rawBotId.includes('..') ||
    FORBIDDEN_KEYS.has(rawBotId)
  ) {
    return null;
  }
  if (!isValidWebhookSlug(rawSlug)) return null;

  if (
    containsAnyCredential(rawId) ||
    containsAnyCredential(rawBotId) ||
    containsAnyCredential(rawName) ||
    containsAnyCredential(rawSlug) ||
    containsAnyCredential(rawPrompt)
  ) {
    return null;
  }

  const name = sanitizeSingleLine(rawName, MAX_WEBHOOK_NAME_CHARS);
  const promptTemplate = sanitizeMultiline(rawPrompt, MAX_WEBHOOK_PROMPT_CHARS);
  if (!name || containsAnyCredential(name) || containsAnyCredential(promptTemplate)) {
    return null;
  }

  const maskedKeyPreview = sanitizeMaskedPreview(raw.maskedKeyPreview);
  if (!maskedKeyPreview) return null;

  const allowedFields: string[] = [];
  if (Array.isArray(raw.allowedFields)) {
    const seen = new Set<string>();
    for (let i = 0; i < raw.allowedFields.length && allowedFields.length < MAX_WEBHOOK_FIELDS; i += 1) {
      const f = raw.allowedFields[i];
      if (typeof f !== 'string') continue;
      if (CONTROL_CHAR_TEST_RE.test(f) || containsAnyCredential(f)) continue;
      const trimmed = f.trim();
      if (!isValidWebhookFieldName(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      allowedFields.push(trimmed);
    }
  }

  const now = Date.now();
  const createdAt = normalizeTimestamp(raw.createdAt, now);
  const updatedAt = normalizeTimestamp(raw.updatedAt, createdAt);

  return {
    id: rawId,
    accountScope: expectedScope,
    botId: rawBotId,
    name,
    slug: rawSlug,
    promptTemplate,
    allowedFields,
    maskedKeyPreview,
    enabled: Boolean(raw.enabled),
    createdAt,
    updatedAt,
    lastTriggeredAt: normalizeNullableTimestamp(raw.lastTriggeredAt),
    lastProbedAt: normalizeNullableTimestamp(raw.lastProbedAt),
    triggerCount: normalizeNonNegativeInt(raw.triggerCount, 0),
  };
}

function cloneRecord(record: BotWebhookRecord): BotWebhookRecord {
  return {
    ...record,
    allowedFields: record.allowedFields.slice(),
  };
}

function cloneRecords(records: readonly BotWebhookRecord[]): BotWebhookRecord[] {
  return records.map(cloneRecord);
}

function sortRecords(records: readonly BotWebhookRecord[]): BotWebhookRecord[] {
  return records
    .slice()
    .sort((a, b) => {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return a.id.localeCompare(b.id);
    })
    .slice(0, MAX_WEBHOOKS_PER_SCOPE);
}

function deduplicateAndSort(
  records: readonly BotWebhookRecord[],
): BotWebhookRecord[] {
  const byId = new Map<string, BotWebhookRecord>();
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!byId.has(rec.id)) {
      byId.set(rec.id, rec);
    }
  }
  return sortRecords([...byId.values()]);
}

function countEnabled(records: readonly BotWebhookRecord[]): number {
  let count = 0;
  for (let i = 0; i < records.length; i += 1) {
    if (records[i].enabled) count += 1;
  }
  return count;
}

function storageKeyForScope(scope: string): string {
  return `${BOT_WEBHOOKS_STORAGE_PREFIX}:${encodeURIComponent(scope)}`;
}

function createEmptyBucket(): PersistedWebhookScopeBucket {
  return { webhooks: [] };
}

function loadScopeBucket(scope: string): PersistedWebhookScopeBucket {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (isPlainRecord(parsed) && Array.isArray(parsed.webhooks)) {
          const clean: BotWebhookRecord[] = [];
          for (let i = 0; i < parsed.webhooks.length; i += 1) {
            const rec = sanitizeWebhookRecord(parsed.webhooks[i], scope);
            if (rec) clean.push(rec);
          }
          return { webhooks: deduplicateAndSort(clean) };
        }
        return createEmptyBucket();
      }
      return createEmptyBucket();
    }
  } catch {
    // Fall back to in-memory bucket when localStorage is unavailable or corrupt.
  }

  const existing = memoryFallbackBuckets.get(scope);
  if (existing) {
    return { webhooks: cloneRecords(existing.webhooks) };
  }
  const empty = createEmptyBucket();
  memoryFallbackBuckets.set(scope, createEmptyBucket());
  return empty;
}

function saveScopeBucket(scope: string, bucket: PersistedWebhookScopeBucket): void {
  const sanitized = deduplicateAndSort(
    bucket.webhooks
      .map((item) => sanitizeWebhookRecord(item, scope))
      .filter((item): item is BotWebhookRecord => item !== null),
  );
  const payload: PersistedWebhookScopeBucket = { webhooks: sanitized };
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(payload));
      memoryFallbackBuckets.delete(scope);
      return;
    }
  } catch {
    // Fall back to in-memory bucket when localStorage rejects writes.
  }
  memoryFallbackBuckets.set(scope, { webhooks: cloneRecords(sanitized) });
}

function deleteScopeBucket(scope: string): void {
  const key = storageKeyForScope(scope);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors and clear in-memory fallback regardless.
  }
  memoryFallbackBuckets.delete(scope);
}

function resolveBucketForScope(
  state: BotWebhooksState,
  scope: string,
): PersistedWebhookScopeBucket {
  if (state.hydrated && state.accountScope === scope) {
    return { webhooks: cloneRecords(state.webhooks) };
  }
  return loadScopeBucket(scope);
}

function bumpScopeListSeq(scope: string): number {
  const next = (scopeListSeq.get(scope) ?? 0) + 1;
  scopeListSeq.set(scope, next);
  return next;
}

function getScopeListSeq(scope: string): number {
  return scopeListSeq.get(scope) ?? 0;
}

function bumpScopeResetSeq(scope: string): number {
  const next = (scopeResetSeq.get(scope) ?? 0) + 1;
  scopeResetSeq.set(scope, next);
  return next;
}

function getScopeResetSeq(scope: string): number {
  return scopeResetSeq.get(scope) ?? 0;
}

function recordSeqKey(scope: string, id: string): string {
  return `${scope}\u0000${id}`;
}

function bumpRecordMutationSeq(scope: string, id: string): number {
  const key = recordSeqKey(scope, id);
  const next = (recordMutationSeq.get(key) ?? 0) + 1;
  recordMutationSeq.set(key, next);
  return next;
}

function getRecordMutationSeq(scope: string, id: string): number {
  return recordMutationSeq.get(recordSeqKey(scope, id)) ?? 0;
}

function bumpAllRecordSeqsForScope(scope: string): void {
  const prefix = `${scope}\u0000`;
  for (const [key, seq] of recordMutationSeq.entries()) {
    if (key.startsWith(prefix)) {
      recordMutationSeq.set(key, seq + 1);
    }
  }
}

function nextRequestToken(): number {
  requestTokenCounter += 1;
  return requestTokenCounter;
}

function beginScopeRequest(scope: string): number {
  const token = nextRequestToken();
  let setForScope = inFlightByScope.get(scope);
  if (!setForScope) {
    setForScope = new Set<number>();
    inFlightByScope.set(scope, setForScope);
  }
  setForScope.add(token);
  return token;
}

function endScopeRequest(scope: string, token: number): void {
  const setForScope = inFlightByScope.get(scope);
  if (!setForScope) return;
  setForScope.delete(token);
  if (setForScope.size === 0) {
    inFlightByScope.delete(scope);
  }
}

function isLoadingForScope(scope: string): boolean {
  if (serverInFlightTokens.size > 0) return true;
  const setForScope = inFlightByScope.get(scope);
  return Boolean(setForScope && setForScope.size > 0);
}

function nextLocalWebhookId(nowMs: number): string {
  localWebhookCounter += 1;
  return `wh_${nowMs.toString(36)}_${localWebhookCounter.toString(36)}`;
}

/**
 * Deterministic 256-bit hex generator for web/test preview mode ONLY.
 * The returned key is delivered once to the caller and NEVER written to
 * `localStorage` or Zustand store state.
 */
function mixSeedToHex64(seed: string): string {
  const state = new Uint32Array([
    0x6a09e667,
    0xbb67ae85,
    0x3c6ef372,
    0xa54ff53a,
    0x510e527f,
    0x9b05688c,
    0x1f83d9ab,
    0x5be0cd19,
  ]);
  for (let i = 0; i < seed.length; i += 1) {
    const code = seed.charCodeAt(i);
    const lane = i & 7;
    state[lane] = Math.imul(state[lane] ^ code, 0x01000193) >>> 0;
    const prev = state[(lane + 7) & 7];
    state[lane] = (state[lane] + ((prev << 13) | (prev >>> 19))) >>> 0;
  }
  for (let round = 0; round < 12; round += 1) {
    for (let lane = 0; lane < 8; lane += 1) {
      let x = (state[lane] + state[(lane + 3) & 7] + Math.imul(round + 1, 0x9e3779b9)) >>> 0;
      x ^= x >>> 16;
      x = Math.imul(x, 0x85ebca6b) >>> 0;
      x ^= x >>> 13;
      x = Math.imul(x, 0xc2b2ae35) >>> 0;
      x ^= x >>> 16;
      state[lane] = x >>> 0;
    }
  }
  let hex = '';
  for (let i = 0; i < 8; i += 1) {
    hex += state[i].toString(16).padStart(8, '0');
  }
  return hex;
}

function generateDeterministicLocalSenderKey(
  scope: string,
  id: string,
  slug: string,
  previousPreview: string | null,
): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    localKeyCounter += 1;
    const candidate = `rkx_wh_${mixSeedToHex64(
      `${scope}|${id}|${slug}|${localKeyCounter}|${attempt}`,
    )}`;
    if (!previousPreview || maskSenderKey(candidate) !== previousPreview) {
      return candidate;
    }
  }
  localKeyCounter += 1;
  return `rkx_wh_${mixSeedToHex64(`${scope}|${id}|${slug}|${localKeyCounter}|fallback`)}`;
}

function computeLocalServerStatus(activeCount: number): BotWebhookServerStatus {
  localServerStatus = {
    ...localServerStatus,
    activeWebhookCount: Math.max(0, Math.floor(activeCount)),
  };
  return { ...localServerStatus };
}

function createInitialState(rawScope = DEFAULT_LOCAL_SCOPE): BotWebhooksState {
  const scope = normalizeAccountScope(rawScope);
  return {
    accountScope: scope,
    hydrated: false,
    serverStatus: createDefaultServerStatus(),
    webhooks: [],
    loading: false,
    error: null,
  };
}

export const useBotWebhooks = create<BotWebhooksStore>((set, get) => ({
  ...createInitialState(),

  hydrate: (rawScope, force = false) => {
    const scope = normalizeAccountScope(rawScope);
    const current = get();
    if (!force && current.hydrated && current.accountScope === scope) {
      return;
    }
    const bucket = loadScopeBucket(scope);
    const nextServerStatus = isDesktopTauriEnv()
      ? current.serverStatus
      : computeLocalServerStatus(countEnabled(bucket.webhooks));
    set({
      accountScope: scope,
      hydrated: true,
      serverStatus: nextServerStatus,
      webhooks: bucket.webhooks,
      loading: isLoadingForScope(scope),
      error: null,
    });
  },

  refreshServerStatus: async () => {
    const seq = ++serverStatusReqSeq;

    if (!isDesktopTauriEnv()) {
      const state = get();
      const bucket = resolveBucketForScope(state, state.accountScope);
      const next = computeLocalServerStatus(countEnabled(bucket.webhooks));
      if (seq === serverStatusReqSeq) {
        set({ serverStatus: next, error: null });
      }
      return next;
    }

    const token = nextRequestToken();
    serverInFlightTokens.add(token);
    set((state) => ({ loading: isLoadingForScope(state.accountScope) }));

    try {
      const remote = await getButlerBotWebhookServerStatus();
      const sanitized = sanitizeServerStatus(remote, get().serverStatus);
      serverInFlightTokens.delete(token);
      if (seq !== serverStatusReqSeq) {
        set((state) => ({ loading: isLoadingForScope(state.accountScope) }));
        return sanitized;
      }
      set((state) => ({
        serverStatus: sanitized,
        loading: isLoadingForScope(state.accountScope),
        error: null,
      }));
      return { ...sanitized };
    } catch (err) {
      serverInFlightTokens.delete(token);
      const message = sanitizeErrorMessage(err);
      const fallback = { ...get().serverStatus };
      set((state) => ({
        loading: isLoadingForScope(state.accountScope),
        ...(seq === serverStatusReqSeq ? { error: message } : {}),
      }));
      return fallback;
    }
  },

  configureServer: async (input) => {
    const enabled = Boolean(input?.enabled);
    if (
      input?.bindMode !== undefined &&
      input.bindMode !== 'loopback' &&
      input.bindMode !== 'lan'
    ) {
      const errMsg = 'invalid_bind_mode';
      set({ error: errMsg });
      throw new Error(errMsg);
    }

    const preferredPort = input?.preferredPort ?? null;
    if (preferredPort !== null) {
      const validPort =
        typeof preferredPort === 'number' &&
        Number.isInteger(preferredPort) &&
        (preferredPort === 0 ||
          (preferredPort >= MIN_PREFERRED_PORT && preferredPort <= MAX_PREFERRED_PORT));
      if (!validPort) {
        const errMsg = 'invalid_port';
        set({ error: errMsg });
        throw new Error(errMsg);
      }
    }

    const seq = ++serverStatusReqSeq;

    if (!isDesktopTauriEnv()) {
      const state = get();
      const bucket = resolveBucketForScope(state, state.accountScope);
      const bindMode: BotWebhookBindMode =
        input.bindMode ?? localServerStatus.bindMode ?? 'loopback';
      const bindAddr = bindMode === 'lan' ? '0.0.0.0' : '127.0.0.1';
      const port = enabled
        ? preferredPort !== null && preferredPort >= MIN_PREFERRED_PORT
          ? preferredPort
          : localServerStatus.port ?? DEFAULT_LOCAL_WEBHOOK_PORT
        : null;
      const baseUrl = enabled && port !== null ? `http://${bindAddr}:${port}` : null;
      localServerStatus = {
        running: enabled,
        bindMode,
        bindAddr,
        port,
        baseUrl,
        activeWebhookCount: countEnabled(bucket.webhooks),
      };
      const snapshot = { ...localServerStatus };
      if (seq === serverStatusReqSeq) {
        set({ serverStatus: snapshot, error: null });
      }
      return snapshot;
    }

    const token = nextRequestToken();
    serverInFlightTokens.add(token);
    set((state) => ({ loading: isLoadingForScope(state.accountScope) }));

    try {
      const remote = await configureButlerBotWebhookServer({
        enabled,
        bindMode: input.bindMode ?? null,
        preferredPort,
      });
      const sanitized = sanitizeServerStatus(remote, get().serverStatus);
      serverInFlightTokens.delete(token);
      if (seq !== serverStatusReqSeq) {
        set((state) => ({ loading: isLoadingForScope(state.accountScope) }));
        return sanitized;
      }
      set((state) => ({
        serverStatus: sanitized,
        loading: isLoadingForScope(state.accountScope),
        error: null,
      }));
      return { ...sanitized };
    } catch (err) {
      serverInFlightTokens.delete(token);
      const message = sanitizeErrorMessage(err);
      set((state) => ({
        loading: isLoadingForScope(state.accountScope),
        ...(seq === serverStatusReqSeq ? { error: message } : {}),
      }));
      throw new Error(message);
    }
  },

  refreshWebhooks: async (rawScope, rawBotId = null) => {
    const scope = tryNormalizeAccountScope(rawScope);
    if (!scope) return [];

    const hasBotFilter =
      rawBotId !== undefined && rawBotId !== null && String(rawBotId).trim().length > 0;
    const botId = tryNormalizeOptionalBotId(rawBotId);
    if (hasBotFilter && !botId) {
      return [];
    }

    const listSeq = bumpScopeListSeq(scope);
    const resetSeq = getScopeResetSeq(scope);

    if (!isDesktopTauriEnv()) {
      const current = get();
      const bucket = resolveBucketForScope(current, scope);
      const activeCount = countEnabled(bucket.webhooks);
      if (!current.hydrated || current.accountScope === scope) {
        const nextStatus = computeLocalServerStatus(activeCount);
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            serverStatus: nextStatus,
            webhooks: cloneRecords(bucket.webhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      }
      const filtered = botId
        ? bucket.webhooks.filter((item) => item.botId === botId)
        : bucket.webhooks;
      return cloneRecords(filtered);
    }

    const token = beginScopeRequest(scope);
    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return { loading: isLoadingForScope(scope) };
    });

    try {
      const remoteRows = await listButlerBotWebhooks(scope, botId);
      const sanitized: BotWebhookRecord[] = [];
      if (Array.isArray(remoteRows)) {
        for (let i = 0; i < remoteRows.length; i += 1) {
          const rec = sanitizeWebhookRecord(remoteRows[i], scope);
          if (rec && (!botId || rec.botId === botId)) {
            sanitized.push(rec);
          }
        }
      }
      const cleanSlice = deduplicateAndSort(sanitized);

      endScopeRequest(scope, token);

      if (getScopeResetSeq(scope) !== resetSeq || getScopeListSeq(scope) !== listSeq) {
        set((state) =>
          state.accountScope === scope ? { loading: isLoadingForScope(scope) } : state,
        );
        return cloneRecords(cleanSlice);
      }

      const nextWebhooks = botId
        ? deduplicateAndSort([
            ...cleanSlice,
            ...resolveBucketForScope(get(), scope).webhooks.filter(
              (item) => item.botId !== botId,
            ),
          ])
        : cleanSlice;

      saveScopeBucket(scope, { webhooks: nextWebhooks });

      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          accountScope: scope,
          hydrated: true,
          webhooks: cloneRecords(nextWebhooks),
          loading: isLoadingForScope(scope),
          error: null,
        };
      });

      return cloneRecords(cleanSlice);
    } catch (err) {
      endScopeRequest(scope, token);
      const message = sanitizeErrorMessage(err);
      const isLatest =
        getScopeResetSeq(scope) === resetSeq && getScopeListSeq(scope) === listSeq;
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          loading: isLoadingForScope(scope),
          ...(isLatest ? { error: message } : {}),
        };
      });
      const cached = resolveBucketForScope(get(), scope).webhooks;
      const filtered = botId ? cached.filter((item) => item.botId === botId) : cached;
      return cloneRecords(filtered);
    }
  },

  createWebhook: async (rawScope, input) => {
    const scope = normalizeAccountScope(rawScope);
    const botId = normalizeIdentifier(input?.botId, 'invalid_bot_id');
    const validated = validateWebhookCreateInput({
      name: input?.name ?? '',
      slug: input?.slug ?? '',
      promptTemplate: input?.promptTemplate ?? '',
      allowedFields: input?.allowedFields ?? [],
    });
    if (!validated.ok) {
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return { error: validated.reason };
      });
      throw new Error(validated.reason);
    }

    bumpScopeListSeq(scope);
    const resetSeq = getScopeResetSeq(scope);

    if (!isDesktopTauriEnv()) {
      const bucket = resolveBucketForScope(get(), scope);
      if (bucket.webhooks.length >= MAX_WEBHOOKS_PER_SCOPE) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return { error: 'max_webhooks_reached' };
        });
        throw new Error('max_webhooks_reached');
      }
      if (bucket.webhooks.some((item) => item.slug === validated.value.slug)) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return { error: 'duplicate_slug' };
        });
        throw new Error('duplicate_slug');
      }

      const now = Date.now();
      const id = nextLocalWebhookId(now);
      const senderKeyOnce = generateDeterministicLocalSenderKey(
        scope,
        id,
        validated.value.slug,
        null,
      );
      const record: BotWebhookRecord = {
        id,
        accountScope: scope,
        botId,
        name: validated.value.name,
        slug: validated.value.slug,
        promptTemplate: validated.value.promptTemplate,
        allowedFields: validated.value.allowedFields.slice(),
        maskedKeyPreview: maskSenderKey(senderKeyOnce),
        enabled: true,
        createdAt: now,
        updatedAt: now,
        lastTriggeredAt: null,
        lastProbedAt: null,
        triggerCount: 0,
      };

      const nextWebhooks = deduplicateAndSort([record, ...bucket.webhooks]);
      saveScopeBucket(scope, { webhooks: nextWebhooks });

      const currentState = get();
      const isActiveScope = !currentState.hydrated || currentState.accountScope === scope;
      const endpointUrl = buildWebhookEndpointUrl(localServerStatus.baseUrl, record.id);

      if (isActiveScope) {
        const nextStatus = computeLocalServerStatus(countEnabled(nextWebhooks));
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            serverStatus: nextStatus,
            webhooks: cloneRecords(nextWebhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      }

      return {
        record: cloneRecord(record),
        senderKeyOnce,
        endpointUrl,
      };
    }

    const token = beginScopeRequest(scope);
    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return { loading: isLoadingForScope(scope) };
    });

    try {
      const remote = await createButlerBotWebhook({
        accountScope: scope,
        botId,
        name: validated.value.name,
        slug: validated.value.slug,
        promptTemplate: validated.value.promptTemplate,
        allowedFields: validated.value.allowedFields.slice(),
      });
      const record = sanitizeWebhookRecord(remote?.record, scope);
      const senderKeyOnce =
        typeof remote?.senderKeyOnce === 'string' ? remote.senderKeyOnce : '';
      if (!record || !senderKeyOnce) {
        throw new Error('invalid_webhook_create_response');
      }
      const endpointUrl =
        typeof remote.endpointUrl === 'string'
          ? sanitizeSafeBaseUrl(remote.endpointUrl)
          : null;

      endScopeRequest(scope, token);

      if (getScopeResetSeq(scope) === resetSeq) {
        bumpScopeListSeq(scope);
        const bucket = resolveBucketForScope(get(), scope);
        const nextWebhooks = deduplicateAndSort([
          record,
          ...bucket.webhooks.filter((item) => item.id !== record.id),
        ]);
        saveScopeBucket(scope, { webhooks: nextWebhooks });

        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            webhooks: cloneRecords(nextWebhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      } else {
        set((state) =>
          state.accountScope === scope ? { loading: isLoadingForScope(scope) } : state,
        );
      }

      return {
        record: cloneRecord(record),
        senderKeyOnce,
        endpointUrl,
      };
    } catch (err) {
      endScopeRequest(scope, token);
      const message = sanitizeErrorMessage(err);
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          loading: isLoadingForScope(scope),
          ...(getScopeResetSeq(scope) === resetSeq ? { error: message } : {}),
        };
      });
      throw new Error(message);
    }
  },

  setWebhookEnabled: async (rawScope, rawId, enabled) => {
    const scope = normalizeAccountScope(rawScope);
    const id = normalizeIdentifier(rawId, 'invalid_webhook_id');
    const nextEnabled = Boolean(enabled);

    bumpScopeListSeq(scope);
    const resetSeq = getScopeResetSeq(scope);
    const recSeq = bumpRecordMutationSeq(scope, id);

    if (!isDesktopTauriEnv()) {
      const bucket = resolveBucketForScope(get(), scope);
      const index = bucket.webhooks.findIndex((item) => item.id === id);
      if (index < 0) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return { error: 'webhook_not_found' };
        });
        throw new Error('webhook_not_found');
      }
      const updated: BotWebhookRecord = {
        ...bucket.webhooks[index],
        enabled: nextEnabled,
        updatedAt: Date.now(),
      };
      const nextWebhooks = bucket.webhooks.slice();
      nextWebhooks[index] = updated;
      saveScopeBucket(scope, { webhooks: nextWebhooks });

      const currentState = get();
      if (!currentState.hydrated || currentState.accountScope === scope) {
        const nextStatus = computeLocalServerStatus(countEnabled(nextWebhooks));
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            serverStatus: nextStatus,
            webhooks: cloneRecords(nextWebhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      }

      return cloneRecord(updated);
    }

    const token = beginScopeRequest(scope);
    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return { loading: isLoadingForScope(scope) };
    });

    try {
      const remote = await setButlerBotWebhookEnabled({
        accountScope: scope,
        id,
        enabled: nextEnabled,
      });
      const updated = sanitizeWebhookRecord(remote, scope);
      if (!updated) {
        throw new Error('invalid_webhook_record');
      }

      endScopeRequest(scope, token);

      if (
        getScopeResetSeq(scope) === resetSeq &&
        getRecordMutationSeq(scope, id) === recSeq
      ) {
        bumpScopeListSeq(scope);
        const bucket = resolveBucketForScope(get(), scope);
        const nextWebhooks = deduplicateAndSort([
          updated,
          ...bucket.webhooks.filter((item) => item.id !== updated.id),
        ]);
        saveScopeBucket(scope, { webhooks: nextWebhooks });
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            webhooks: cloneRecords(nextWebhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      } else {
        set((state) =>
          state.accountScope === scope ? { loading: isLoadingForScope(scope) } : state,
        );
      }

      return cloneRecord(updated);
    } catch (err) {
      endScopeRequest(scope, token);
      const message = sanitizeErrorMessage(err);
      const isLatest =
        getScopeResetSeq(scope) === resetSeq && getRecordMutationSeq(scope, id) === recSeq;
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          loading: isLoadingForScope(scope),
          ...(isLatest ? { error: message } : {}),
        };
      });
      throw new Error(message);
    }
  },

  rotateWebhookKey: async (rawScope, rawId) => {
    const scope = normalizeAccountScope(rawScope);
    const id = normalizeIdentifier(rawId, 'invalid_webhook_id');

    bumpScopeListSeq(scope);
    const resetSeq = getScopeResetSeq(scope);
    const recSeq = bumpRecordMutationSeq(scope, id);

    if (!isDesktopTauriEnv()) {
      const bucket = resolveBucketForScope(get(), scope);
      const index = bucket.webhooks.findIndex((item) => item.id === id);
      if (index < 0) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return { error: 'webhook_not_found' };
        });
        throw new Error('webhook_not_found');
      }
      const existing = bucket.webhooks[index];
      const senderKeyOnce = generateDeterministicLocalSenderKey(
        scope,
        existing.id,
        existing.slug,
        existing.maskedKeyPreview,
      );
      const updated: BotWebhookRecord = {
        ...existing,
        maskedKeyPreview: maskSenderKey(senderKeyOnce),
        updatedAt: Date.now(),
      };
      const nextWebhooks = bucket.webhooks.slice();
      nextWebhooks[index] = updated;
      saveScopeBucket(scope, { webhooks: nextWebhooks });

      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          accountScope: scope,
          hydrated: true,
          webhooks: cloneRecords(nextWebhooks),
          loading: isLoadingForScope(scope),
          error: null,
        };
      });

      return {
        record: cloneRecord(updated),
        senderKeyOnce,
      };
    }

    const token = beginScopeRequest(scope);
    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return { loading: isLoadingForScope(scope) };
    });

    try {
      const remote = await rotateButlerBotWebhookKey({ accountScope: scope, id });
      const updated = sanitizeWebhookRecord(remote?.record, scope);
      const senderKeyOnce =
        typeof remote?.senderKeyOnce === 'string' ? remote.senderKeyOnce : '';
      if (!updated || !senderKeyOnce) {
        throw new Error('invalid_webhook_rotate_response');
      }

      endScopeRequest(scope, token);

      if (
        getScopeResetSeq(scope) === resetSeq &&
        getRecordMutationSeq(scope, id) === recSeq
      ) {
        bumpScopeListSeq(scope);
        const bucket = resolveBucketForScope(get(), scope);
        const nextWebhooks = deduplicateAndSort([
          updated,
          ...bucket.webhooks.filter((item) => item.id !== updated.id),
        ]);
        saveScopeBucket(scope, { webhooks: nextWebhooks });
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            webhooks: cloneRecords(nextWebhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      } else {
        set((state) =>
          state.accountScope === scope ? { loading: isLoadingForScope(scope) } : state,
        );
      }

      return {
        record: cloneRecord(updated),
        senderKeyOnce,
      };
    } catch (err) {
      endScopeRequest(scope, token);
      const message = sanitizeErrorMessage(err);
      const isLatest =
        getScopeResetSeq(scope) === resetSeq && getRecordMutationSeq(scope, id) === recSeq;
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          loading: isLoadingForScope(scope),
          ...(isLatest ? { error: message } : {}),
        };
      });
      throw new Error(message);
    }
  },

  deleteWebhook: async (rawScope, rawId) => {
    const scope = normalizeAccountScope(rawScope);
    const id = normalizeIdentifier(rawId, 'invalid_webhook_id');

    bumpScopeListSeq(scope);
    const resetSeq = getScopeResetSeq(scope);
    const recSeq = bumpRecordMutationSeq(scope, id);

    if (!isDesktopTauriEnv()) {
      const bucket = resolveBucketForScope(get(), scope);
      const nextWebhooks = bucket.webhooks.filter((item) => item.id !== id);
      const deleted = nextWebhooks.length !== bucket.webhooks.length;
      if (deleted) {
        saveScopeBucket(scope, { webhooks: nextWebhooks });
        const currentState = get();
        if (!currentState.hydrated || currentState.accountScope === scope) {
          const nextStatus = computeLocalServerStatus(countEnabled(nextWebhooks));
          set((state) => {
            if (state.hydrated && state.accountScope !== scope) return state;
            return {
              accountScope: scope,
              hydrated: true,
              serverStatus: nextStatus,
              webhooks: cloneRecords(nextWebhooks),
              loading: isLoadingForScope(scope),
              error: null,
            };
          });
        }
      }
      return deleted;
    }

    const token = beginScopeRequest(scope);
    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return { loading: isLoadingForScope(scope) };
    });

    try {
      const deleted = Boolean(await deleteButlerBotWebhook({ accountScope: scope, id }));
      endScopeRequest(scope, token);

      if (
        deleted &&
        getScopeResetSeq(scope) === resetSeq &&
        getRecordMutationSeq(scope, id) === recSeq
      ) {
        bumpScopeListSeq(scope);
        const bucket = resolveBucketForScope(get(), scope);
        const nextWebhooks = bucket.webhooks.filter((item) => item.id !== id);
        saveScopeBucket(scope, { webhooks: nextWebhooks });
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return {
            accountScope: scope,
            hydrated: true,
            webhooks: cloneRecords(nextWebhooks),
            loading: isLoadingForScope(scope),
            error: null,
          };
        });
      } else {
        set((state) =>
          state.accountScope === scope ? { loading: isLoadingForScope(scope) } : state,
        );
      }

      return deleted;
    } catch (err) {
      endScopeRequest(scope, token);
      const message = sanitizeErrorMessage(err);
      const isLatest =
        getScopeResetSeq(scope) === resetSeq && getRecordMutationSeq(scope, id) === recSeq;
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          loading: isLoadingForScope(scope),
          ...(isLatest ? { error: message } : {}),
        };
      });
      throw new Error(message);
    }
  },

  probeWebhook: async (rawScope, rawId) => {
    const scope = normalizeAccountScope(rawScope);
    const id = normalizeIdentifier(rawId, 'invalid_webhook_id');

    const resetSeq = getScopeResetSeq(scope);
    const recSeq = bumpRecordMutationSeq(scope, id);

    if (!isDesktopTauriEnv()) {
      const bucket = resolveBucketForScope(get(), scope);
      const index = bucket.webhooks.findIndex((item) => item.id === id);
      if (index < 0) {
        set((state) => {
          if (state.hydrated && state.accountScope !== scope) return state;
          return { error: 'webhook_not_found' };
        });
        throw new Error('webhook_not_found');
      }
      const existing = bucket.webhooks[index];
      const probedAt = Date.now();
      if (!existing.enabled) {
        return {
          ok: false,
          probedAt,
          message: 'webhook_disabled',
        };
      }
      // Harmless probe updates `lastProbedAt` only; never increments `triggerCount`.
      const updated: BotWebhookRecord = {
        ...existing,
        lastProbedAt: probedAt,
        updatedAt: probedAt,
      };
      const nextWebhooks = bucket.webhooks.slice();
      nextWebhooks[index] = updated;
      saveScopeBucket(scope, { webhooks: nextWebhooks });
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          accountScope: scope,
          hydrated: true,
          webhooks: cloneRecords(nextWebhooks),
          loading: isLoadingForScope(scope),
          error: null,
        };
      });
      return {
        ok: true,
        probedAt,
        message: 'probe_ok_local',
      };
    }

    const token = beginScopeRequest(scope);
    set((state) => {
      if (state.hydrated && state.accountScope !== scope) return state;
      return { loading: isLoadingForScope(scope) };
    });

    try {
      const remote = await probeButlerBotWebhook({ accountScope: scope, id });
      const probedAt = normalizeTimestamp(remote?.probedAt, Date.now());
      const ok = Boolean(remote?.ok);
      const rawMessage = typeof remote?.message === 'string' ? remote.message : '';
      const message = containsAnyCredential(rawMessage)
        ? REDACTED_TEXT
        : sanitizeSingleLine(rawMessage, MAX_ERROR_LENGTH) || (ok ? 'ok' : 'probe_failed');

      endScopeRequest(scope, token);

      if (
        ok &&
        getScopeResetSeq(scope) === resetSeq &&
        getRecordMutationSeq(scope, id) === recSeq
      ) {
        const bucket = resolveBucketForScope(get(), scope);
        const index = bucket.webhooks.findIndex((item) => item.id === id);
        if (index >= 0) {
          bumpScopeListSeq(scope);
          const nextWebhooks = bucket.webhooks.slice();
          nextWebhooks[index] = {
            ...nextWebhooks[index],
            lastProbedAt: probedAt,
          };
          saveScopeBucket(scope, { webhooks: nextWebhooks });
          set((state) => {
            if (state.hydrated && state.accountScope !== scope) return state;
            return {
              accountScope: scope,
              hydrated: true,
              webhooks: cloneRecords(nextWebhooks),
              loading: isLoadingForScope(scope),
              error: null,
            };
          });
        } else {
          set((state) =>
            state.accountScope === scope
              ? { loading: isLoadingForScope(scope), error: null }
              : state,
          );
        }
      } else {
        set((state) =>
          state.accountScope === scope
            ? {
                loading: isLoadingForScope(scope),
                ...(getScopeResetSeq(scope) === resetSeq &&
                getRecordMutationSeq(scope, id) === recSeq
                  ? { error: ok ? null : message }
                  : {}),
              }
            : state,
        );
      }

      return { ok, probedAt, message };
    } catch (err) {
      endScopeRequest(scope, token);
      const message = sanitizeErrorMessage(err);
      const isLatest =
        getScopeResetSeq(scope) === resetSeq && getRecordMutationSeq(scope, id) === recSeq;
      set((state) => {
        if (state.hydrated && state.accountScope !== scope) return state;
        return {
          loading: isLoadingForScope(scope),
          ...(isLatest ? { error: message } : {}),
        };
      });
      throw new Error(message);
    }
  },

  resetForScope: (rawScope) => {
    const scope = normalizeAccountScope(rawScope);
    bumpScopeResetSeq(scope);
    bumpScopeListSeq(scope);
    bumpAllRecordSeqsForScope(scope);
    inFlightByScope.delete(scope);
    deleteScopeBucket(scope);

    set((state) => {
      if (state.accountScope !== scope) {
        return state;
      }
      return {
        accountScope: scope,
        hydrated: false,
        webhooks: [],
        loading: serverInFlightTokens.size > 0,
        error: null,
        ...(!isDesktopTauriEnv()
          ? { serverStatus: computeLocalServerStatus(0) }
          : {}),
      };
    });
  },
}));
