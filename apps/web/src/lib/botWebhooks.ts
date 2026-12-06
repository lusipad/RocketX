/**
 * Strict DP1 pure module: Poteto Phase 4 authenticated local webhook validation,
 * endpoint URL builder, and `make-bot-ui` zero-secret responsive button-page +
 * local Node HTTP proxy scaffold generator.
 *
 * ZERO runtime imports from stores/, agent/, kernel/, lan/, platform/,
 * lib/client.ts, or direct Tauri runtime APIs.
 */

import { containsAnySecret } from './botLookAround';

export const WEBHOOK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const WEBHOOK_FIELD_RE = /^[a-zA-Z0-9_.-]{1,48}$/;

export const MAX_WEBHOOKS_PER_SCOPE = 32;
export const MAX_WEBHOOK_FIELDS = 16;
export const MAX_WEBHOOK_NAME_CHARS = 80;
export const MAX_WEBHOOK_PROMPT_CHARS = 2000;
export const DEFAULT_BOT_UI_PORT = 8787;

const MIN_BOT_UI_PORT = 1024;
const MAX_BOT_UI_PORT = 65535;
const MAX_WEBHOOK_SLUG_CHARS = 48;
const MAX_WEBHOOK_ID_CHARS = 128;
const MAX_ENDPOINT_URL_CHARS = 2048;
const MAX_SCAFFOLD_BUTTONS = 24;
const MAX_BUTTON_ID_CHARS = 48;
const MAX_BUTTON_LABEL_CHARS = 80;
const MAX_BUTTON_ACTION_CHARS = 64;
const MAX_BUTTON_DESCRIPTION_CHARS = 200;
const MAX_SECRET_DECODE_PASSES = 5;

const DEFAULT_WEBHOOK_SLUG = 'bot-trigger';
const DEFAULT_SCAFFOLD_NAME = 'Bot Trigger';
const PLACEHOLDER_ENDPOINT_URL = '<paste-webhook-url-from-rocketx>';
const PLACEHOLDER_WEBHOOK_KEY = '<paste-once-from-rocketx>';
const WEBHOOK_ROUTE_PREFIX = '/automations/webhook';

const WEBHOOK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const BUTTON_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/;
const ROCKETX_WEBHOOK_KEY_RE = /\brkx_wh_[A-Za-z0-9_-]{16,}\b/i;

const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const ALL_CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f-\u009f]/;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;
const ZERO_WIDTH_SEP_RE = /[\u00ad\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g;
const ZERO_WIDTH_SEP_TEST_RE = /[\u00ad\u200b-\u200f\u2028-\u202f\u2060\ufeff]/;
const LINE_SPLIT_RE = /[\r\n]+/g;
const WRAPPED_LINE_SPLIT_RE = /[ \t]*[\r\n]+[ \t]*/g;
const UNSAFE_ENV_URL_CHAR_RE = /[\s`$"'\\]/;

const RESERVED_WINDOWS_DEVICE_NAMES: ReadonlySet<string> = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

const FORBIDDEN_FIELD_NAMES: ReadonlySet<string> = new Set([
  '.',
  '..',
  '__proto__',
  'constructor',
  'prototype',
]);

export type WebhookCreateValidationReason =
  | 'empty_name'
  | 'invalid_slug'
  | 'invalid_field'
  | 'too_many_fields'
  | 'contains_secret'
  | 'too_long';

export interface WebhookCreateInputDraft {
  name: string;
  slug: string;
  promptTemplate: string;
  allowedFields: readonly string[];
}

export interface ValidatedWebhookCreateInput {
  name: string;
  slug: string;
  promptTemplate: string;
  allowedFields: string[];
}

export type WebhookCreateValidationResult =
  | { ok: true; value: ValidatedWebhookCreateInput }
  | { ok: false; reason: WebhookCreateValidationReason };

export type MakeBotUiButtonSpec = {
  id: string;
  label: string;
  action: string;
  description?: string;
  confirm?: boolean;
};

export type MakeBotUiScaffold = {
  serverMjs: string;
  indexHtml: string;
  envExample: string;
  readmeSteps: string;
};

export interface BuildMakeBotUiScaffoldInput {
  name: string;
  slug: string;
  endpointUrl: string;
  allowedFields: readonly string[];
  buttons?: readonly MakeBotUiButtonSpec[];
  port?: number;
}

function decodePercentEscapesSafe(value: string): string {
  if (!/%[0-9a-fA-F]{2}/.test(value)) return value;
  return value.replace(/(?:%[0-9a-fA-F]{2})+/g, (segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
}

function decodeJsonEscapesOnce(value: string): string {
  return value
    .replace(/\\\\(?=(?:u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]{1,6}\}|x[0-9a-fA-F]{2}))/g, '\\')
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (full, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : full;
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_full, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\x([0-9a-fA-F]{2})/g, (_full, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\[rn]/g, '\n')
    .replace(/\\\//g, '/');
}

function stripInvisibleChars(value: string): string {
  return value.replace(NON_WHITESPACE_CONTROL_RE, '').replace(ZERO_WIDTH_SEP_RE, '');
}

function matchesRocketxWebhookKeyVariants(candidate: string): boolean {
  if (ROCKETX_WEBHOOK_KEY_RE.test(candidate)) return true;
  const stripped = stripInvisibleChars(candidate);
  if (stripped !== candidate && ROCKETX_WEBHOOK_KEY_RE.test(stripped)) return true;
  const nfkc = stripInvisibleChars(stripped.normalize('NFKC'));
  if (nfkc !== stripped && ROCKETX_WEBHOOK_KEY_RE.test(nfkc)) return true;
  if (LINE_SPLIT_RE.test(nfkc)) {
    LINE_SPLIT_RE.lastIndex = 0;
    const collapsed = nfkc.replace(LINE_SPLIT_RE, '');
    if (ROCKETX_WEBHOOK_KEY_RE.test(collapsed)) return true;
    const tight = nfkc.replace(WRAPPED_LINE_SPLIT_RE, '');
    if (tight !== collapsed && ROCKETX_WEBHOOK_KEY_RE.test(tight)) return true;
  }
  return false;
}

function containsRocketxWebhookKey(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  let current = text;
  for (let pass = 0; pass <= MAX_SECRET_DECODE_PASSES; pass += 1) {
    if (matchesRocketxWebhookKeyVariants(current)) return true;
    const percentDecoded = decodePercentEscapesSafe(current);
    if (percentDecoded !== current && matchesRocketxWebhookKeyVariants(percentDecoded)) {
      return true;
    }
    const normalized = stripInvisibleChars(stripInvisibleChars(percentDecoded).normalize('NFKC'));
    const next = decodeJsonEscapesOnce(normalized);
    if (next === current) break;
    current = next;
  }
  return false;
}

function containsWebhookOrAnySecret(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  if (containsAnySecret(text)) return true;
  if (containsRocketxWebhookKey(text)) return true;
  // Also catch soft-hyphen (U+00AD) / C1 control obfuscation before `containsAnySecret`.
  const stripped = stripInvisibleChars(text);
  if (stripped !== text && containsAnySecret(stripped)) return true;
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

function sanitizeSingleLineUnbounded(value: string): string {
  return value
    .replace(WHITESPACE_CONTROL_RE, ' ')
    .replace(ALL_CONTROL_CHAR_RE, '')
    .replace(ZERO_WIDTH_SEP_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeSingleLine(value: string, maxLen: number): string {
  return sliceSafeUtf16(sanitizeSingleLineUnbounded(value), maxLen).trimEnd();
}

function sanitizeMultilineUnbounded(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .replace(ZERO_WIDTH_SEP_RE, '')
    .trim();
}

function clampBotUiPort(port: number | undefined): number {
  if (typeof port !== 'number' || !Number.isFinite(port)) {
    return DEFAULT_BOT_UI_PORT;
  }
  const floored = Math.floor(port);
  if (floored < MIN_BOT_UI_PORT) return MIN_BOT_UI_PORT;
  if (floored > MAX_BOT_UI_PORT) return MAX_BOT_UI_PORT;
  return floored;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeScaffoldEndpointUrl(raw: string): string {
  if (typeof raw !== 'string') return PLACEHOLDER_ENDPOINT_URL;
  if (ALL_CONTROL_CHAR_TEST_RE.test(raw) || ZERO_WIDTH_SEP_TEST_RE.test(raw)) {
    return PLACEHOLDER_ENDPOINT_URL;
  }
  if (containsWebhookOrAnySecret(raw)) return PLACEHOLDER_ENDPOINT_URL;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ENDPOINT_URL_CHARS) {
    return PLACEHOLDER_ENDPOINT_URL;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return PLACEHOLDER_ENDPOINT_URL;
    }
    if (!parsed.hostname) return PLACEHOLDER_ENDPOINT_URL;
    if (parsed.username !== '' || parsed.password !== '') {
      return PLACEHOLDER_ENDPOINT_URL;
    }
    if (parsed.search !== '' || parsed.hash !== '') {
      return PLACEHOLDER_ENDPOINT_URL;
    }
    const normalized = `${parsed.origin}${parsed.pathname}`;
    if (
      normalized.length > MAX_ENDPOINT_URL_CHARS ||
      ALL_CONTROL_CHAR_TEST_RE.test(normalized) ||
      UNSAFE_ENV_URL_CHAR_RE.test(normalized) ||
      containsWebhookOrAnySecret(normalized)
    ) {
      return PLACEHOLDER_ENDPOINT_URL;
    }
    return normalized;
  } catch {
    return PLACEHOLDER_ENDPOINT_URL;
  }
}

function buildDefaultButtons(): MakeBotUiButtonSpec[] {
  return [
    {
      id: 'run',
      label: 'Run now',
      action: 'run',
      description: 'Trigger this bot routine now.',
      confirm: false,
    },
    {
      id: 'status',
      label: 'Check status',
      action: 'status',
      description: 'Ask the bot for a quick status summary.',
      confirm: false,
    },
    {
      id: 'ping',
      label: 'Test connection (ping)',
      action: 'ping',
      description: 'Send a harmless probe without waking the bot.',
      confirm: false,
    },
  ];
}

function sanitizeScaffoldButtons(
  rawButtons?: readonly MakeBotUiButtonSpec[],
): MakeBotUiButtonSpec[] {
  if (!Array.isArray(rawButtons) || rawButtons.length === 0) {
    return buildDefaultButtons();
  }

  const out: MakeBotUiButtonSpec[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < rawButtons.length && out.length < MAX_SCAFFOLD_BUTTONS; i += 1) {
    const raw = rawButtons[i];
    if (!raw || typeof raw !== 'object') continue;

    const rawId = typeof raw.id === 'string' ? raw.id : '';
    const rawLabel = typeof raw.label === 'string' ? raw.label : '';
    const rawAction = typeof raw.action === 'string' ? raw.action : '';
    const rawDescription = typeof raw.description === 'string' ? raw.description : '';

    if (
      containsWebhookOrAnySecret(rawId) ||
      containsWebhookOrAnySecret(rawLabel) ||
      containsWebhookOrAnySecret(rawAction) ||
      containsWebhookOrAnySecret(rawDescription)
    ) {
      continue;
    }

    const label = sanitizeSingleLine(rawLabel, MAX_BUTTON_LABEL_CHARS);
    const action = sanitizeSingleLine(rawAction, MAX_BUTTON_ACTION_CHARS);
    if (!label || !action) continue;

    const description = rawDescription
      ? sanitizeSingleLine(rawDescription, MAX_BUTTON_DESCRIPTION_CHARS)
      : undefined;

    if (
      containsWebhookOrAnySecret(label) ||
      containsWebhookOrAnySecret(action) ||
      (description !== undefined && containsWebhookOrAnySecret(description))
    ) {
      continue;
    }

    const trimmedId = sanitizeSingleLine(rawId, MAX_BUTTON_ID_CHARS);
    let id = BUTTON_ID_RE.test(trimmedId) ? trimmedId : `btn-${out.length + 1}`;
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${sliceSafeUtf16(id, MAX_BUTTON_ID_CHARS - 4)}-${suffix}`)) {
        suffix += 1;
      }
      id = `${sliceSafeUtf16(id, MAX_BUTTON_ID_CHARS - 4)}-${suffix}`;
    }
    usedIds.add(id);

    out.push({
      id,
      label,
      action,
      ...(description ? { description } : {}),
      confirm: Boolean(raw.confirm),
    });
  }

  return out.length > 0 ? out : buildDefaultButtons();
}

function sanitizeAllowedFieldsList(rawFields: readonly string[]): string[] {
  if (!Array.isArray(rawFields)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < rawFields.length && out.length < MAX_WEBHOOK_FIELDS; i += 1) {
    const item = rawFields[i];
    if (typeof item !== 'string') continue;
    if (ALL_CONTROL_CHAR_TEST_RE.test(item) || ZERO_WIDTH_SEP_TEST_RE.test(item)) continue;
    const trimmed = item.trim();
    if (!isValidWebhookFieldName(trimmed)) continue;
    if (containsWebhookOrAnySecret(item) || containsWebhookOrAnySecret(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Validates a webhook slug against `WEBHOOK_SLUG_RE` (`^[a-z0-9][a-z0-9-]{0,47}$`)
 * and rejects Windows reserved device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`,
 * `lpt1`–`lpt9`).
 */
export function isValidWebhookSlug(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (raw.length === 0 || raw.length > MAX_WEBHOOK_SLUG_CHARS) return false;
  if (!WEBHOOK_SLUG_RE.test(raw)) return false;
  if (RESERVED_WINDOWS_DEVICE_NAMES.has(raw)) return false;
  return true;
}

/**
 * Validates a top-level webhook payload field name against `WEBHOOK_FIELD_RE`
 * (`^[a-zA-Z0-9_.-]{1,48}$`), rejecting dot-traversal and prototype-pollution keys.
 */
export function isValidWebhookFieldName(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (!WEBHOOK_FIELD_RE.test(raw)) return false;
  if (FORBIDDEN_FIELD_NAMES.has(raw)) return false;
  return true;
}

/**
 * Converts an arbitrary webhook display name into a valid lowercase kebab-case slug,
 * falling back to `'bot-trigger'` when the result is empty or a Windows reserved name.
 */
export function slugifyWebhookName(name: string): string {
  if (typeof name !== 'string') return DEFAULT_WEBHOOK_SLUG;
  const candidate = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(ALL_CONTROL_CHAR_RE, '')
    .replace(ZERO_WIDTH_SEP_RE, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, MAX_WEBHOOK_SLUG_CHARS)
    .replace(/-+$/g, '');

  if (!isValidWebhookSlug(candidate)) {
    return DEFAULT_WEBHOOK_SLUG;
  }
  return candidate;
}

/**
 * Splits a comma/whitespace/newline-separated string of allowed JSON field names,
 * deduplicates case-sensitively, keeps only valid secret-free fields, and caps at 16.
 */
export function parseAllowedFieldsInput(raw: string): string[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  const tokens = raw.split(/[,\s]+/);
  const seen = new Set<string>();
  const out: string[] = [];

  for (let i = 0; i < tokens.length && out.length < MAX_WEBHOOK_FIELDS; i += 1) {
    const token = tokens[i].trim();
    if (!token) continue;
    if (ALL_CONTROL_CHAR_TEST_RE.test(token) || ZERO_WIDTH_SEP_TEST_RE.test(token)) continue;
    if (!isValidWebhookFieldName(token)) continue;
    if (containsWebhookOrAnySecret(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }

  return out;
}

/**
 * Validates and sanitizes webhook creation inputs, running secret detection both
 * BEFORE and AFTER sanitization so stripped control/zero-width characters cannot
 * reassemble credentials.
 */
export function validateWebhookCreateInput(
  input: WebhookCreateInputDraft,
): WebhookCreateValidationResult {
  const rawName = typeof input?.name === 'string' ? input.name : '';
  const rawSlug = typeof input?.slug === 'string' ? input.slug : '';
  const rawPrompt = typeof input?.promptTemplate === 'string' ? input.promptTemplate : '';
  const rawFields = Array.isArray(input?.allowedFields) ? input.allowedFields : null;

  // 1. Secret scan BEFORE sanitization (and before any length cutoffs).
  if (
    containsWebhookOrAnySecret(rawName) ||
    containsWebhookOrAnySecret(rawSlug) ||
    containsWebhookOrAnySecret(rawPrompt)
  ) {
    return { ok: false, reason: 'contains_secret' };
  }

  if (rawFields) {
    for (let i = 0; i < rawFields.length; i += 1) {
      const item = rawFields[i];
      if (typeof item === 'string' && containsWebhookOrAnySecret(item)) {
        return { ok: false, reason: 'contains_secret' };
      }
    }
  }

  // 2. Sanitize without silently truncating excess user content.
  const sanitizedName = sanitizeSingleLineUnbounded(rawName);
  const sanitizedSlug = rawSlug.trim();
  const sanitizedPrompt = sanitizeMultilineUnbounded(rawPrompt);

  // 3. Secret scan AFTER sanitization.
  if (
    containsWebhookOrAnySecret(sanitizedName) ||
    containsWebhookOrAnySecret(sanitizedSlug) ||
    containsWebhookOrAnySecret(sanitizedPrompt)
  ) {
    return { ok: false, reason: 'contains_secret' };
  }

  // 4. Structural & length checks.
  if (sanitizedName.length === 0) {
    return { ok: false, reason: 'empty_name' };
  }
  if (
    sanitizedName.length > MAX_WEBHOOK_NAME_CHARS ||
    rawName.length > MAX_WEBHOOK_NAME_CHARS * 4
  ) {
    return { ok: false, reason: 'too_long' };
  }

  if (
    ALL_CONTROL_CHAR_TEST_RE.test(rawSlug) ||
    ZERO_WIDTH_SEP_TEST_RE.test(rawSlug) ||
    !isValidWebhookSlug(sanitizedSlug)
  ) {
    return { ok: false, reason: 'invalid_slug' };
  }

  if (
    sanitizedPrompt.length > MAX_WEBHOOK_PROMPT_CHARS ||
    rawPrompt.length > MAX_WEBHOOK_PROMPT_CHARS * 4
  ) {
    return { ok: false, reason: 'too_long' };
  }

  if (!rawFields) {
    return { ok: false, reason: 'invalid_field' };
  }
  if (rawFields.length > MAX_WEBHOOK_FIELDS) {
    return { ok: false, reason: 'too_many_fields' };
  }

  const seen = new Set<string>();
  const allowedFields: string[] = [];
  for (let i = 0; i < rawFields.length; i += 1) {
    const rawField = rawFields[i];
    if (typeof rawField !== 'string') {
      return { ok: false, reason: 'invalid_field' };
    }
    if (ALL_CONTROL_CHAR_TEST_RE.test(rawField) || ZERO_WIDTH_SEP_TEST_RE.test(rawField)) {
      return { ok: false, reason: 'invalid_field' };
    }
    const trimmedField = rawField.trim();
    if (containsWebhookOrAnySecret(trimmedField)) {
      return { ok: false, reason: 'contains_secret' };
    }
    if (!isValidWebhookFieldName(trimmedField)) {
      return { ok: false, reason: 'invalid_field' };
    }
    if (!seen.has(trimmedField)) {
      seen.add(trimmedField);
      allowedFields.push(trimmedField);
    }
  }

  // Guard against secrets split across adjacent allowed-field tokens.
  for (let i = 0; i < allowedFields.length; i += 1) {
    for (let win = 2; win <= 3 && i + win <= allowedFields.length; win += 1) {
      const slice = allowedFields.slice(i, i + win);
      if (containsWebhookOrAnySecret(slice.join(''))) {
        return { ok: false, reason: 'contains_secret' };
      }
    }
  }

  return {
    ok: true,
    value: {
      name: sanitizedName,
      slug: sanitizedSlug,
      promptTemplate: sanitizedPrompt,
      allowedFields,
    },
  };
}

/**
 * Builds the canonical authenticated webhook endpoint URL:
 * `<origin>[<basePath>]/automations/webhook/<webhookId>`.
 *
 * Returns `null` when `baseUrl` or `webhookId` is missing, malformed, uses a
 * non-HTTP(S) scheme, embeds credentials/query/hash, contains traversal/control
 * chars, or triggers secret detection.
 */
export function buildWebhookEndpointUrl(
  baseUrl: string | null | undefined,
  webhookId: string,
): string | null {
  if (typeof baseUrl !== 'string' || typeof webhookId !== 'string') {
    return null;
  }
  if (
    ALL_CONTROL_CHAR_TEST_RE.test(baseUrl) ||
    ZERO_WIDTH_SEP_TEST_RE.test(baseUrl) ||
    ALL_CONTROL_CHAR_TEST_RE.test(webhookId) ||
    ZERO_WIDTH_SEP_TEST_RE.test(webhookId)
  ) {
    return null;
  }
  if (containsWebhookOrAnySecret(baseUrl) || containsWebhookOrAnySecret(webhookId)) {
    return null;
  }

  const trimmedBase = baseUrl.trim();
  const trimmedId = webhookId.trim();
  if (
    !trimmedBase ||
    trimmedBase.length > MAX_ENDPOINT_URL_CHARS ||
    !trimmedId ||
    trimmedId.length > MAX_WEBHOOK_ID_CHARS
  ) {
    return null;
  }
  if (trimmedId.includes('..') || !WEBHOOK_ID_RE.test(trimmedId)) {
    return null;
  }

  try {
    const parsed = new URL(trimmedBase);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (parsed.search !== '' || parsed.hash !== '') return null;

    const basePath = parsed.pathname.replace(/\/+$/, '');
    const routePrefix = basePath.endsWith(WEBHOOK_ROUTE_PREFIX)
      ? basePath
      : `${basePath}${WEBHOOK_ROUTE_PREFIX}`;
    const url = `${parsed.origin}${routePrefix}/${encodeURIComponent(trimmedId)}`;

    if (
      url.length > MAX_ENDPOINT_URL_CHARS ||
      ALL_CONTROL_CHAR_TEST_RE.test(url) ||
      containsWebhookOrAnySecret(url)
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function renderIndexHtml(params: {
  name: string;
  slug: string;
  allowedFields: readonly string[];
  buttons: readonly MakeBotUiButtonSpec[];
}): string {
  const escapedTitle = escapeHtml(params.name);
  const escapedSlug = escapeHtml(params.slug);
  const showNoteField =
    params.allowedFields.length === 0 || params.allowedFields.includes('note');
  const buttonsJson = escapeInlineJson(params.buttons);
  const fieldsHint =
    params.allowedFields.length > 0
      ? `<p class="meta">Allowed fields: ${escapeHtml(params.allowedFields.join(', '))}</p>`
      : '';
  const noteMarkup = showNoteField
    ? [
        '      <label class="note-label" for="note-input">Optional note</label>',
        '      <input id="note-input" class="note-input" type="text" maxlength="500" autocomplete="off" placeholder="Add brief context (optional)" />',
      ].join('\n')
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="no-referrer" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:;" />
    <title>${escapedTitle}</title>
    <style>
      :root {
        color-scheme: light dark;
        --bg: #f6f7f9;
        --card: #ffffff;
        --fg: #111827;
        --muted: #4b5563;
        --border: #d1d5db;
        --accent: #2563eb;
        --accent-hover: #1d4ed8;
        --danger: #dc2626;
        --danger-hover: #b91c1c;
        --ok-bg: #ecfdf5;
        --ok-fg: #065f46;
        --err-bg: #fef2f2;
        --err-fg: #991b1b;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg: #0f172a;
          --card: #1e293b;
          --fg: #f8fafc;
          --muted: #94a3b8;
          --border: #334155;
          --accent: #3b82f6;
          --accent-hover: #2563eb;
          --danger: #ef4444;
          --danger-hover: #dc2626;
          --ok-bg: #064e3b;
          --ok-fg: #a7f3d0;
          --err-bg: #7f1d1d;
          --err-fg: #fecaca;
        }
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 20px 16px;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: var(--bg);
        color: var(--fg);
        display: flex;
        justify-content: center;
        min-height: 100vh;
      }
      main {
        width: 100%;
        max-width: 540px;
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 14px;
        padding: 20px;
        align-self: flex-start;
      }
      h1 {
        margin: 0 0 4px;
        font-size: 1.35rem;
        line-height: 1.3;
        word-break: break-word;
      }
      .slug, .meta {
        margin: 0 0 12px;
        font-size: 0.85rem;
        color: var(--muted);
        word-break: break-word;
      }
      .note-label {
        display: block;
        margin: 12px 0 6px;
        font-size: 0.9rem;
        font-weight: 600;
      }
      .note-input {
        width: 100%;
        padding: 12px;
        border: 1px solid var(--border);
        border-radius: 10px;
        background: var(--bg);
        color: var(--fg);
        font-size: 1rem;
        margin-bottom: 14px;
      }
      .actions {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .action-btn {
        width: 100%;
        min-height: 52px;
        padding: 12px 16px;
        border: 0;
        border-radius: 10px;
        background: var(--accent);
        color: #ffffff;
        font-size: 1rem;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .action-btn:hover:not(:disabled) { background: var(--accent-hover); }
      .action-btn.danger { background: var(--danger); }
      .action-btn.danger:hover:not(:disabled) { background: var(--danger-hover); }
      .action-btn:disabled { opacity: 0.6; cursor: wait; }
      .action-btn:focus-visible { outline: 3px solid var(--fg); outline-offset: 2px; }
      .action-desc {
        font-size: 0.82rem;
        font-weight: 400;
        opacity: 0.92;
      }
      .status {
        margin-top: 14px;
        padding: 10px 12px;
        border-radius: 8px;
        font-size: 0.9rem;
        display: none;
        word-break: break-word;
      }
      .status.ok { display: block; background: var(--ok-bg); color: var(--ok-fg); }
      .status.err { display: block; background: var(--err-bg); color: var(--err-fg); }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapedTitle}</h1>
      <p class="slug">/${escapedSlug}</p>
      ${fieldsHint}
${noteMarkup}
      <div id="actions" class="actions" role="group" aria-label="${escapedTitle}"></div>
      <div id="status" class="status" role="status" aria-live="polite"></div>
    </main>
    <script>
      (() => {
        const BUTTONS = ${buttonsJson};
        const actionsEl = document.getElementById('actions');
        const statusEl = document.getElementById('status');
        const noteEl = document.getElementById('note-input');
        let busy = false;

        function setStatus(kind, message) {
          statusEl.className = 'status ' + kind;
          statusEl.textContent = message;
        }

        function setBusy(next) {
          busy = next;
          const nodes = actionsEl.querySelectorAll('button');
          for (let i = 0; i < nodes.length; i += 1) {
            nodes[i].disabled = next;
          }
        }

        async function trigger(spec) {
          if (busy) return;
          if (spec.confirm) {
            const approved = window.confirm('Confirm "' + spec.label + '"?');
            if (!approved) return;
          }
          const payload = { action: spec.action };
          if (noteEl && typeof noteEl.value === 'string') {
            const trimmedNote = noteEl.value.trim();
            if (trimmedNote.length > 0) {
              payload.note = trimmedNote;
            }
          }
          setBusy(true);
          setStatus('ok', 'Sending "' + spec.label + '"...');
          try {
            const res = await fetch('/api/trigger', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data && data.ok) {
              const suffix = data.probed ? ' (probe ok)' : ' (queued)';
              setStatus('ok', 'Sent "' + spec.label + '"' + suffix + '.');
              if (noteEl && !data.probed) noteEl.value = '';
            } else {
              const errMsg = data && typeof data.error === 'string'
                ? data.error
                : 'Request failed (HTTP ' + res.status + ')';
              setStatus('err', errMsg);
            }
          } catch {
            setStatus('err', 'Could not reach local proxy /api/trigger.');
          } finally {
            setBusy(false);
          }
        }

        for (let i = 0; i < BUTTONS.length; i += 1) {
          const spec = BUTTONS[i];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = spec.confirm ? 'action-btn danger' : 'action-btn';
          btn.dataset.buttonId = spec.id;

          const titleSpan = document.createElement('span');
          titleSpan.textContent = spec.label;
          btn.appendChild(titleSpan);

          if (spec.description) {
            const descSpan = document.createElement('span');
            descSpan.className = 'action-desc';
            descSpan.textContent = spec.description;
            btn.appendChild(descSpan);
          }

          btn.addEventListener('click', () => {
            void trigger(spec);
          });
          actionsEl.appendChild(btn);
        }
      })();
    </script>
  </body>
</html>
`;
}

function renderServerMjs(port: number, slug: string): string {
  return `// Zero-dependency local proxy for RocketX webhook "${slug}".
// Reads ROCKETX_WEBHOOK_URL and ROCKETX_WEBHOOK_KEY strictly from process.env.
// Never sends or logs the sender key.

import { createServer } from 'node:http';
import { appendFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = join(__dirname, 'index.html');
const FAILED_LOG_PATH = join(__dirname, 'failed-events.jsonl');

const DEFAULT_PORT = ${port};
const MIN_PORT = ${MIN_BOT_UI_PORT};
const MAX_PORT = ${MAX_BOT_UI_PORT};
const MAX_BODY_BYTES = 32 * 1024;
const FORWARD_TIMEOUT_MS = 8000;
const BIND_HOST = '0.0.0.0';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function clampPort(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PORT;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_PORT;
  return Math.min(MAX_PORT, Math.max(MIN_PORT, parsed));
}

function validateWebhookUrl(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const trimmed = raw.trim();
  if (/[\\u0000-\\u001f\\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const WEBHOOK_URL = validateWebhookUrl(process.env.ROCKETX_WEBHOOK_URL);
const WEBHOOK_KEY = typeof process.env.ROCKETX_WEBHOOK_KEY === 'string'
  ? process.env.ROCKETX_WEBHOOK_KEY.trim()
  : '';
const PORT = clampPort(process.env.PORT);

if (
  !WEBHOOK_URL ||
  !WEBHOOK_KEY ||
  WEBHOOK_KEY === '${PLACEHOLDER_WEBHOOK_KEY}' ||
  /[\\u0000-\\u001f\\u007f]/.test(WEBHOOK_KEY)
) {
  console.error('Missing or invalid ROCKETX_WEBHOOK_URL or ROCKETX_WEBHOOK_KEY in environment.');
  process.exit(1);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        const err = new Error('payload_too_large');
        err.code = 'PAYLOAD_TOO_LARGE';
        req.pause();
        fail(err);
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total).toString('utf8'));
    });

    req.on('error', fail);
    req.on('aborted', () => fail(new Error('request_aborted')));
  });
}

function sanitizeJsonObject(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const clean = Object.create(null);
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_KEYS.has(key)) return null;
    clean[key] = parsed[key];
  }
  return clean;
}

async function appendFailedEvent(entry) {
  const record = {
    ts: new Date().toISOString(),
    status: entry.status,
    error: String(entry.error || 'forward_failed').slice(0, 160),
    payload: entry.payload,
  };
  try {
    await appendFile(FAILED_LOG_PATH, JSON.stringify(record) + '\\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    console.error('Failed to append event to failed-events.jsonl.');
  }
}

const server = createServer(async (req, res) => {
  const method = req.method || 'GET';
  const pathname = (req.url || '/').split('?')[0];

  if (pathname === '/health') {
    if (method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    if (method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }
    try {
      const html = await readFile(INDEX_PATH, 'utf8');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
      });
      res.end(html);
    } catch {
      sendJson(res, 500, { ok: false, error: 'index_unavailable' });
    }
    return;
  }

  if (pathname === '/api/trigger') {
    if (method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      sendJson(res, 415, { ok: false, error: 'content_type_must_be_json' });
      return;
    }

    let rawBody;
    try {
      rawBody = await readBoundedBody(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err && err.code === 'PAYLOAD_TOO_LARGE') {
        res.setHeader('Connection', 'close');
        sendJson(res, 413, { ok: false, error: 'payload_too_large' });
        res.once('finish', () => req.destroy());
        return;
      }
      sendJson(res, 400, { ok: false, error: 'body_read_failed' });
      return;
    }

    const payload = sanitizeJsonObject(rawBody);
    if (!payload) {
      sendJson(res, 400, { ok: false, error: 'body_must_be_json_object' });
      return;
    }

    const serialized = JSON.stringify(payload);

    // Forward once (1 try, no retry) with strict timeout; reject redirects so auth headers never leak.
    try {
      const upstream = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: \`Bearer \${WEBHOOK_KEY}\`,
          'X-Automation-Key': WEBHOOK_KEY,
        },
        body: serialized,
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
        redirect: 'error',
      });

      const upstreamData = await upstream.json().catch(() => null);
      if (!upstream.ok) {
        const reason = 'upstream_http_' + upstream.status;
        await appendFailedEvent({ status: upstream.status, error: reason, payload });
        sendJson(res, 502, { ok: false, error: reason });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        status: upstream.status,
        probed: Boolean(upstreamData && upstreamData.probed === true),
        queued: Boolean(upstreamData && upstreamData.queued === true),
      });
    } catch (err) {
      const isTimeout = Boolean(err && (err.name === 'TimeoutError' || err.name === 'AbortError'));
      const reason = isTimeout ? 'upstream_timeout' : 'upstream_unreachable';
      await appendFailedEvent({ status: null, error: reason, payload });
      sendJson(res, isTimeout ? 504 : 502, { ok: false, error: reason });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not_found' });
});

server.headersTimeout = 5000;
server.requestTimeout = 10000;

server.listen(PORT, BIND_HOST, () => {
  console.log(\`RocketX bot UI proxy listening on http://\${BIND_HOST}:\${PORT}\`);
});
`;
}

/**
 * Generates a self-contained `make-bot-ui` scaffold (`serverMjs`, `indexHtml`,
 * `envExample`, `readmeSteps`).
 *
 * Security guarantees:
 * - Zero sender key anywhere in `indexHtml`, `serverMjs`, `envExample`, or `readmeSteps`.
 * - Escapes HTML entities and inline `<script>` JSON (`<`, `>`, `&`, U+2028, U+2029).
 * - Rejects secret-bearing, credential-bearing, query-bearing, or non-HTTP(S) `endpointUrl`
 *   values in `envExample`, substituting a safe placeholder instead.
 */
export function buildMakeBotUiScaffold(
  input: BuildMakeBotUiScaffoldInput,
): MakeBotUiScaffold {
  const rawName = typeof input?.name === 'string' ? input.name : '';
  const cleanedName = containsWebhookOrAnySecret(rawName)
    ? DEFAULT_SCAFFOLD_NAME
    : sanitizeSingleLine(rawName, MAX_WEBHOOK_NAME_CHARS);
  const safeName =
    cleanedName && !containsWebhookOrAnySecret(cleanedName)
      ? cleanedName
      : DEFAULT_SCAFFOLD_NAME;

  const rawSlug = typeof input?.slug === 'string' ? input.slug.trim() : '';
  const safeSlug =
    isValidWebhookSlug(rawSlug) && !containsWebhookOrAnySecret(rawSlug)
      ? rawSlug
      : slugifyWebhookName(safeName);

  const safePort = clampBotUiPort(input?.port);
  const safeEndpointUrl = sanitizeScaffoldEndpointUrl(input?.endpointUrl ?? '');
  const safeAllowedFields = sanitizeAllowedFieldsList(input?.allowedFields ?? []);
  const safeButtons = sanitizeScaffoldButtons(input?.buttons);

  const indexHtml = renderIndexHtml({
    name: safeName,
    slug: safeSlug,
    allowedFields: safeAllowedFields,
    buttons: safeButtons,
  });

  const serverMjs = renderServerMjs(safePort, safeSlug);

  const envExample =
    `ROCKETX_WEBHOOK_URL=${safeEndpointUrl}\n` +
    `ROCKETX_WEBHOOK_KEY=${PLACEHOLDER_WEBHOOK_KEY}\n` +
    `PORT=${safePort}\n`;

  const readmeSteps = [
    `1. Save index.html and server.mjs together, copy .env.example to .env, and paste your one-time ROCKETX_WEBHOOK_KEY into .env (never commit .env).`,
    `2. Run with Node 20.6+: node --env-file=.env server.mjs (listens on 0.0.0.0:${safePort}; failed forwards append to failed-events.jsonl without keys).`,
    `3. Open http://127.0.0.1:${safePort} locally (or http://<lan-ip>:${safePort}) to trigger "${safeSlug}" via same-origin POST /api/trigger.`,
    `4. Optional Tailscale check: run \`tailscale status\` and \`tailscale ip -4\`, then open http://<tailscale-ip>:${safePort} from a peer device.`,
  ].join('\n');

  return {
    serverMjs,
    indexHtml,
    envExample,
    readmeSteps,
  };
}
