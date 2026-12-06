/**
 * Strict DP1 pure module: Poteto Phase 2 structured chat cards extraction,
 * secret-hardened schema validation, `make-bot-ui` secret-request shorthand
 * parsing, and safe interactive card reply formatters.
 *
 * ZERO runtime imports from stores/, agent/, kernel/, lan/, platform/,
 * lib/client.ts, or direct Tauri runtime APIs.
 */

import { containsAnySecret, isSafeSuggestionLinkUrl } from './botLookAround';

export const BOT_SECRET_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_STRUCTURED_CARDS_PER_MESSAGE = 6;

const MAX_FENCE_BODY_CHARS = 65_536;
const MAX_OBJECT_SCAN_DEPTH = 12;
const MAX_ARRAY_SCAN_ITEMS = 500;

const MAX_CARD_ID_CHARS = 96;
const MAX_OPTION_ID_CHARS = 80;
const MAX_VETO_ACTION_ID_CHARS = 96;
const MAX_TITLE_CHARS = 160;
const MAX_QUESTION_CHARS = 600;
const MAX_GOAL_CHARS = 600;
const MAX_SUMMARY_CHARS = 600;
const MAX_OPTION_LABEL_CHARS = 140;
const MAX_OPTION_DETAIL_CHARS = 240;
const MAX_PREDICATE_CHARS = 400;
const MAX_BLAST_RADIUS_CHARS = 400;
const MAX_BUTTON_LABEL_CHARS = 64;
const MAX_SECRET_LABEL_CHARS = 160;
const MAX_SECRET_HINT_CHARS = 240;
const MAX_RISK_LINE_CHARS = 240;
const MAX_REVIEWER_LABEL_CHARS = 80;
const MAX_LIST_ITEM_CHARS = 240;
const MAX_TRAIL_PHASE_CHARS = 80;
const MAX_TRAIL_DECISION_CHARS = 240;
const MAX_TRAIL_EVIDENCE_CHARS = 320;
const MAX_TRAIL_RESULT_CHARS = 160;

const MAX_INTERVIEW_OPTIONS = 8;
const MAX_NON_GOALS = 6;
const MAX_ATTENTION_FLAGS = 6;
const MAX_TRAIL_ROWS = 10;

const MAX_REPLY_NOTE_CHARS = 1000;
const MAX_REPLY_TEXT_CHARS = 2000;

const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const ALL_CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;

const SAFE_MASKED_PREVIEW_RE = /^[•*●]{3,16}([A-Za-z0-9]{0,4})$/;
const SHORTHAND_FIELD_LINE_RE = /^(?:type|secret\.[a-z][a-z0-9_-]*)\s*:/i;

const VALID_DELIVERY_VERDICTS: ReadonlySet<string> = new Set<BotDeliveryVerdict>([
  'verified',
  'partial',
  'blocked',
]);

const ALLOWED_SHORTHAND_KEYS: ReadonlySet<string> = new Set([
  'type',
  'id',
  'secret.id',
  'secret.label',
  'secret.connector',
  'secret.field',
  'secret.hint',
]);

export interface BotInterviewOption {
  id: string;
  label: string;
  detail?: string;
  recommended?: boolean;
}

export interface BotInterviewCard {
  kind: 'interview';
  id: string;
  title?: string;
  question: string;
  multiSelect: boolean;
  options: Array<{
    id: string;
    label: string;
    detail?: string;
    recommended?: boolean;
  }>;
}

export interface BotConfirmCard {
  kind: 'confirm';
  id: string;
  title?: string;
  goal: string;
  predicate: string;
  blastRadius?: string;
  nonGoals: string[];
  confirmLabel?: string;
  editLabel?: string;
}

export interface BotSecretRequestCard {
  kind: 'secret_request';
  id: string;
  label: string;
  connector: string;
  field: string;
  hint?: string;
}

export interface BotInlineVetoCard {
  kind: 'veto';
  id: string;
  vetoActionId: string;
  title: string;
  summary?: string;
  riskLine?: string;
  expiresAt?: number;
  isIrreversible?: boolean;
}

export type BotDeliveryVerdict = 'verified' | 'partial' | 'blocked';

export interface BotDeliveryTrailRow {
  phase: string;
  decision: string;
  evidence: string;
  result: string;
}

export interface BotDeliveryCard {
  kind: 'delivery';
  id: string;
  title: string;
  summary: string;
  verdict: BotDeliveryVerdict;
  diffFiles?: number;
  diffAdded?: number;
  diffRemoved?: number;
  reviewerLabel?: string;
  attentionFlags: string[];
  linkUrl?: string;
  canRollback: boolean;
  trailRows: Array<{
    phase: string;
    decision: string;
    evidence: string;
    result: string;
  }>;
}

export type BotStructuredCard =
  | BotInterviewCard
  | BotConfirmCard
  | BotSecretRequestCard
  | BotInlineVetoCard
  | BotDeliveryCard;

export interface ExtractedStructuredCardsResult {
  proseText: string;
  cards: BotStructuredCard[];
  rejectedSecretCount: number;
  rejectedInvalidCount: number;
}

export type StructuredCardReplyResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'empty' | 'contains_secret' | 'too_long' };

type ParseCardOutcome =
  | { status: 'ok'; card: BotStructuredCard }
  | { status: 'secret' }
  | { status: 'invalid' };

interface OutputChunk {
  kind: 'prose' | 'verbatim';
  text: string;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readOwn(rec: Record<string, unknown>, key: string): unknown {
  return hasOwn(rec, key) ? rec[key] : undefined;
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

function sanitizeMultilineUnbounded(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .trim();
}

function safeNonNegativeInt(value: unknown): number | undefined {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER
  ) {
    return undefined;
  }
  return Math.floor(value);
}

function objectContainsAnySecret(value: unknown, depth: number = MAX_OBJECT_SCAN_DEPTH): boolean {
  if (typeof value === 'string') {
    return containsAnySecret(value);
  }
  if (depth <= 0 || !value || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    const limit = Math.min(value.length, MAX_ARRAY_SCAN_ITEMS);
    for (let i = 0; i < limit; i += 1) {
      if (objectContainsAnySecret(value[i], depth - 1)) {
        return true;
      }
    }
    return false;
  }
  const keys = Object.keys(value as Record<string, unknown>);
  const limit = Math.min(keys.length, MAX_ARRAY_SCAN_ITEMS);
  for (let i = 0; i < limit; i += 1) {
    const key = keys[i];
    if (containsAnySecret(key)) {
      return true;
    }
    if (objectContainsAnySecret((value as Record<string, unknown>)[key], depth - 1)) {
      return true;
    }
  }
  return false;
}

function resolveCardId(
  rawId: unknown,
  kind: BotStructuredCard['kind'],
  fallbackIndex: number,
): string {
  if (typeof rawId === 'string') {
    const cleaned = sanitizeSingleLine(rawId, MAX_CARD_ID_CHARS);
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  return `card-${kind}-${fallbackIndex}`;
}

function readOptionalSingleLine(
  rec: Record<string, unknown>,
  key: string,
  maxLength: number,
): string | undefined {
  const raw = readOwn(rec, key);
  if (typeof raw !== 'string') return undefined;
  const cleaned = sanitizeSingleLine(raw, maxLength);
  return cleaned.length > 0 ? cleaned : undefined;
}

function readOptionalMultiline(
  rec: Record<string, unknown>,
  key: string,
  maxLength: number,
): string | undefined {
  const raw = readOwn(rec, key);
  if (typeof raw !== 'string') return undefined;
  const cleaned = sanitizeMultiline(raw, maxLength);
  return cleaned.length > 0 ? cleaned : undefined;
}

function readBoundedStringList(
  raw: unknown,
  maxItems: number,
  maxItemChars: number,
): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (let i = 0; i < raw.length && out.length < maxItems; i += 1) {
    const entry = raw[i];
    if (typeof entry !== 'string') continue;
    const cleaned = sanitizeSingleLine(entry, maxItemChars);
    if (cleaned.length > 0) {
      out.push(cleaned);
    }
  }
  return out;
}

const RESERVED_WINDOWS_CONNECTOR_SLUGS: ReadonlySet<string> = new Set([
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

/**
 * Validates that `value` is a strict secret identifier slug matching
 * `/^[a-z0-9][a-z0-9_-]{0,63}$/` (no whitespace, uppercase, or path chars).
 */
export function isValidSecretSlug(value: unknown): value is string {
  return typeof value === 'string' && BOT_SECRET_SLUG_RE.test(value);
}

/**
 * Validates a secret `connector` slug (stored as `.secrets/<connector>.json`),
 * additionally rejecting Windows reserved device names (`con`, `prn`, `aux`,
 * `nul`, `com1`–`com9`, `lpt1`–`lpt9`) to match Rust `bot_registry.rs`.
 */
export function isValidSecretConnectorSlug(value: unknown): value is string {
  return isValidSecretSlug(value) && !RESERVED_WINDOWS_CONNECTOR_SLUGS.has(value);
}

function cardContainsSecretAfterSanitize(card: BotStructuredCard): boolean {
  if (containsAnySecret(card.id)) return true;
  switch (card.kind) {
    case 'interview':
      if (card.title !== undefined && containsAnySecret(card.title)) return true;
      if (containsAnySecret(card.question)) return true;
      for (const opt of card.options) {
        if (containsAnySecret(opt.id) || containsAnySecret(opt.label)) return true;
        if (opt.detail !== undefined && containsAnySecret(opt.detail)) return true;
      }
      return false;
    case 'confirm':
      if (card.title !== undefined && containsAnySecret(card.title)) return true;
      if (containsAnySecret(card.goal) || containsAnySecret(card.predicate)) return true;
      if (card.blastRadius !== undefined && containsAnySecret(card.blastRadius)) return true;
      if (card.confirmLabel !== undefined && containsAnySecret(card.confirmLabel)) return true;
      if (card.editLabel !== undefined && containsAnySecret(card.editLabel)) return true;
      return card.nonGoals.some((item) => containsAnySecret(item));
    case 'secret_request':
      if (
        containsAnySecret(card.label) ||
        containsAnySecret(card.connector) ||
        containsAnySecret(card.field)
      ) {
        return true;
      }
      return card.hint !== undefined && containsAnySecret(card.hint);
    case 'veto':
      if (containsAnySecret(card.vetoActionId) || containsAnySecret(card.title)) return true;
      if (card.summary !== undefined && containsAnySecret(card.summary)) return true;
      return card.riskLine !== undefined && containsAnySecret(card.riskLine);
    case 'delivery':
      if (containsAnySecret(card.title) || containsAnySecret(card.summary)) return true;
      if (card.reviewerLabel !== undefined && containsAnySecret(card.reviewerLabel)) return true;
      if (card.linkUrl !== undefined && containsAnySecret(card.linkUrl)) return true;
      if (card.attentionFlags.some((flag) => containsAnySecret(flag))) return true;
      for (const row of card.trailRows) {
        if (
          containsAnySecret(row.phase) ||
          containsAnySecret(row.decision) ||
          containsAnySecret(row.evidence) ||
          containsAnySecret(row.result)
        ) {
          return true;
        }
      }
      return false;
  }
}

function finalizeCard(card: BotStructuredCard): ParseCardOutcome {
  if (cardContainsSecretAfterSanitize(card)) {
    return { status: 'secret' };
  }
  return { status: 'ok', card };
}

function parseInterviewCard(
  rec: Record<string, unknown>,
  fallbackIndex: number,
): ParseCardOutcome {
  const question = readOptionalMultiline(rec, 'question', MAX_QUESTION_CHARS);
  if (!question) return { status: 'invalid' };

  const rawOptions = readOwn(rec, 'options');
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
    return { status: 'invalid' };
  }

  const options: BotInterviewCard['options'] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < rawOptions.length && options.length < MAX_INTERVIEW_OPTIONS; i += 1) {
    const rawOpt = rawOptions[i];
    if (!isPlainRecord(rawOpt)) continue;
    const label = readOptionalSingleLine(rawOpt, 'label', MAX_OPTION_LABEL_CHARS);
    if (!label) continue;

    const rawOptId = readOptionalSingleLine(rawOpt, 'id', MAX_OPTION_ID_CHARS);
    const baseId = rawOptId ?? `opt-${options.length + 1}`;
    let uniqueId = baseId;
    let suffix = 2;
    while (usedIds.has(uniqueId)) {
      const tag = `-${suffix}`;
      uniqueId = `${baseId.slice(0, Math.max(1, MAX_OPTION_ID_CHARS - tag.length))}${tag}`;
      suffix += 1;
    }
    usedIds.add(uniqueId);

    const detail = readOptionalSingleLine(rawOpt, 'detail', MAX_OPTION_DETAIL_CHARS);
    const rawRecommended = readOwn(rawOpt, 'recommended');
    const recommended = typeof rawRecommended === 'boolean' ? rawRecommended : undefined;

    options.push({
      id: uniqueId,
      label,
      ...(detail !== undefined ? { detail } : {}),
      ...(recommended !== undefined ? { recommended } : {}),
    });
  }

  if (options.length === 0) {
    return { status: 'invalid' };
  }

  const title = readOptionalSingleLine(rec, 'title', MAX_TITLE_CHARS);
  const multiSelect = readOwn(rec, 'multiSelect') === true;

  return finalizeCard({
    kind: 'interview',
    id: resolveCardId(readOwn(rec, 'id'), 'interview', fallbackIndex),
    ...(title !== undefined ? { title } : {}),
    question,
    multiSelect,
    options,
  });
}

function parseConfirmCard(
  rec: Record<string, unknown>,
  fallbackIndex: number,
): ParseCardOutcome {
  const goal = readOptionalMultiline(rec, 'goal', MAX_GOAL_CHARS);
  const predicate = readOptionalMultiline(rec, 'predicate', MAX_PREDICATE_CHARS);
  if (!goal || !predicate) {
    return { status: 'invalid' };
  }

  const title = readOptionalSingleLine(rec, 'title', MAX_TITLE_CHARS);
  const blastRadius = readOptionalMultiline(rec, 'blastRadius', MAX_BLAST_RADIUS_CHARS);
  const nonGoals = readBoundedStringList(
    readOwn(rec, 'nonGoals'),
    MAX_NON_GOALS,
    MAX_LIST_ITEM_CHARS,
  );
  const confirmLabel = readOptionalSingleLine(rec, 'confirmLabel', MAX_BUTTON_LABEL_CHARS);
  const editLabel = readOptionalSingleLine(rec, 'editLabel', MAX_BUTTON_LABEL_CHARS);

  return finalizeCard({
    kind: 'confirm',
    id: resolveCardId(readOwn(rec, 'id'), 'confirm', fallbackIndex),
    ...(title !== undefined ? { title } : {}),
    goal,
    predicate,
    ...(blastRadius !== undefined ? { blastRadius } : {}),
    nonGoals,
    ...(confirmLabel !== undefined ? { confirmLabel } : {}),
    ...(editLabel !== undefined ? { editLabel } : {}),
  });
}

function parseSecretRequestCard(
  rec: Record<string, unknown>,
  fallbackIndex: number,
): ParseCardOutcome {
  const label = readOptionalSingleLine(rec, 'label', MAX_SECRET_LABEL_CHARS);
  const rawConnector = readOwn(rec, 'connector');
  const rawField = readOwn(rec, 'field');
  if (!label || !isValidSecretConnectorSlug(rawConnector) || !isValidSecretSlug(rawField)) {
    return { status: 'invalid' };
  }

  const hint = readOptionalSingleLine(rec, 'hint', MAX_SECRET_HINT_CHARS);

  return finalizeCard({
    kind: 'secret_request',
    id: resolveCardId(readOwn(rec, 'id'), 'secret_request', fallbackIndex),
    label,
    connector: rawConnector,
    field: rawField,
    ...(hint !== undefined ? { hint } : {}),
  });
}

function parseInlineVetoCard(
  rec: Record<string, unknown>,
  fallbackIndex: number,
): ParseCardOutcome {
  const vetoActionId = readOptionalSingleLine(rec, 'vetoActionId', MAX_VETO_ACTION_ID_CHARS);
  const title = readOptionalSingleLine(rec, 'title', MAX_TITLE_CHARS);
  if (!vetoActionId || !title) {
    return { status: 'invalid' };
  }

  const summary = readOptionalMultiline(rec, 'summary', MAX_SUMMARY_CHARS);
  const riskLine = readOptionalSingleLine(rec, 'riskLine', MAX_RISK_LINE_CHARS);
  const expiresAt = safeNonNegativeInt(readOwn(rec, 'expiresAt'));
  const rawIrreversible = readOwn(rec, 'isIrreversible');
  const isIrreversible = typeof rawIrreversible === 'boolean' ? rawIrreversible : undefined;

  return finalizeCard({
    kind: 'veto',
    id: resolveCardId(readOwn(rec, 'id'), 'veto', fallbackIndex),
    vetoActionId,
    title,
    ...(summary !== undefined ? { summary } : {}),
    ...(riskLine !== undefined ? { riskLine } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(isIrreversible !== undefined ? { isIrreversible } : {}),
  });
}

function parseDeliveryCard(
  rec: Record<string, unknown>,
  fallbackIndex: number,
): ParseCardOutcome {
  const title = readOptionalSingleLine(rec, 'title', MAX_TITLE_CHARS);
  const summary = readOptionalMultiline(rec, 'summary', MAX_SUMMARY_CHARS);
  const rawVerdict = readOwn(rec, 'verdict');
  if (!title || !summary || typeof rawVerdict !== 'string' || !VALID_DELIVERY_VERDICTS.has(rawVerdict)) {
    return { status: 'invalid' };
  }

  const diffFiles = safeNonNegativeInt(readOwn(rec, 'diffFiles'));
  const diffAdded = safeNonNegativeInt(readOwn(rec, 'diffAdded'));
  const diffRemoved = safeNonNegativeInt(readOwn(rec, 'diffRemoved'));
  const reviewerLabel = readOptionalSingleLine(rec, 'reviewerLabel', MAX_REVIEWER_LABEL_CHARS);
  const attentionFlags = readBoundedStringList(
    readOwn(rec, 'attentionFlags'),
    MAX_ATTENTION_FLAGS,
    MAX_LIST_ITEM_CHARS,
  );

  const rawLink = readOwn(rec, 'linkUrl');
  const linkUrl =
    typeof rawLink === 'string' && isSafeSuggestionLinkUrl(rawLink) ? rawLink.trim() : undefined;

  const canRollback = readOwn(rec, 'canRollback') === true;

  const trailRows: BotDeliveryCard['trailRows'] = [];
  const rawTrail = readOwn(rec, 'trailRows');
  if (Array.isArray(rawTrail)) {
    for (let i = 0; i < rawTrail.length && trailRows.length < MAX_TRAIL_ROWS; i += 1) {
      const entry = rawTrail[i];
      if (!isPlainRecord(entry)) continue;
      const phase = readOptionalSingleLine(entry, 'phase', MAX_TRAIL_PHASE_CHARS) ?? '';
      const decision = readOptionalSingleLine(entry, 'decision', MAX_TRAIL_DECISION_CHARS) ?? '';
      const evidence = readOptionalSingleLine(entry, 'evidence', MAX_TRAIL_EVIDENCE_CHARS) ?? '';
      const result = readOptionalSingleLine(entry, 'result', MAX_TRAIL_RESULT_CHARS) ?? '';
      if (!phase && !decision && !evidence && !result) continue;
      trailRows.push({ phase, decision, evidence, result });
    }
  }

  return finalizeCard({
    kind: 'delivery',
    id: resolveCardId(readOwn(rec, 'id'), 'delivery', fallbackIndex),
    title,
    summary,
    verdict: rawVerdict as BotDeliveryVerdict,
    ...(diffFiles !== undefined ? { diffFiles } : {}),
    ...(diffAdded !== undefined ? { diffAdded } : {}),
    ...(diffRemoved !== undefined ? { diffRemoved } : {}),
    ...(reviewerLabel !== undefined ? { reviewerLabel } : {}),
    attentionFlags,
    ...(linkUrl !== undefined ? { linkUrl } : {}),
    canRollback,
    trailRows,
  });
}

function parseJsonCardBlock(rawBody: string, fallbackIndex: number): ParseCardOutcome {
  // Scan raw fence body BEFORE JSON.parse / truncation so Unicode escapes,
  // line-split secrets, or secrets inside extra keys are caught immediately.
  if (containsAnySecret(rawBody)) {
    return { status: 'secret' };
  }

  const trimmed = rawBody.trim();
  if (!trimmed || trimmed.length > MAX_FENCE_BODY_CHARS) {
    return { status: 'invalid' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { status: 'invalid' };
  }

  if (!isPlainRecord(parsed)) {
    return { status: 'invalid' };
  }

  // Re-scan every decoded JSON key & string value BEFORE field sanitization.
  if (objectContainsAnySecret(parsed)) {
    return { status: 'secret' };
  }

  const kind = readOwn(parsed, 'kind');
  switch (kind) {
    case 'interview':
      return parseInterviewCard(parsed, fallbackIndex);
    case 'confirm':
      return parseConfirmCard(parsed, fallbackIndex);
    case 'secret_request':
      return parseSecretRequestCard(parsed, fallbackIndex);
    case 'veto':
      return parseInlineVetoCard(parsed, fallbackIndex);
    case 'delivery':
      return parseDeliveryCard(parsed, fallbackIndex);
    default:
      return { status: 'invalid' };
  }
}

function isSendToUserShorthandCandidate(rawBody: string, infoLower: string): boolean {
  const lines = rawBody
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  if (infoLower === 'make-bot-ui') return true;
  if (lines[0] !== 'SendToUser') return false;
  for (let i = 1; i < lines.length; i += 1) {
    if (SHORTHAND_FIELD_LINE_RE.test(lines[i])) {
      return true;
    }
  }
  return false;
}

function parseSendToUserShorthand(rawBody: string, fallbackIndex: number): ParseCardOutcome {
  if (containsAnySecret(rawBody)) {
    return { status: 'secret' };
  }
  if (rawBody.length > MAX_FENCE_BODY_CHARS) {
    return { status: 'invalid' };
  }

  const lines = rawBody
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2 || lines[0] !== 'SendToUser') {
    return { status: 'invalid' };
  }

  const fields = new Map<string, string>();
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      return { status: 'invalid' };
    }
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();
    if (!ALLOWED_SHORTHAND_KEYS.has(key) || fields.has(key)) {
      return { status: 'invalid' };
    }
    if (containsAnySecret(value)) {
      return { status: 'secret' };
    }
    fields.set(key, value);
  }

  const typeValue = (fields.get('type') ?? '').toLowerCase();
  if (typeValue !== 'secret-request' && typeValue !== 'secret_request') {
    return { status: 'invalid' };
  }

  const explicitId = fields.get('id') ?? fields.get('secret.id');
  const rawRecord: Record<string, unknown> = {
    kind: 'secret_request',
    ...(explicitId !== undefined ? { id: explicitId } : {}),
    label: fields.get('secret.label'),
    connector: fields.get('secret.connector'),
    field: fields.get('secret.field'),
    ...(fields.has('secret.hint') ? { hint: fields.get('secret.hint') } : {}),
  };

  return parseSecretRequestCard(rawRecord, fallbackIndex);
}

function appendChunk(chunks: OutputChunk[], kind: OutputChunk['kind'], text: string): void {
  if (!text) return;
  const last = chunks[chunks.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    chunks.push({ kind, text });
  }
}

function stitchProseChunks(chunks: OutputChunk[]): string {
  if (chunks.length === 0) return '';

  const normalized = chunks.map((chunk) =>
    chunk.kind === 'prose'
      ? { kind: chunk.kind, text: chunk.text.replace(/(?:\r?\n){3,}/g, '\n\n') }
      : chunk,
  );

  // Trim leading blank lines created by a removed card at the start of the message.
  if (normalized[0]?.kind === 'prose') {
    normalized[0].text = normalized[0].text.replace(/^(?:[ \t]*\r?\n)+/, '');
  }
  // Trim trailing blank lines created by a removed card at the end of the message.
  const last = normalized[normalized.length - 1];
  if (last?.kind === 'prose') {
    last.text = last.text.replace(/(?:\r?\n[ \t]*)+$/, '');
  }

  const joined = normalized.map((chunk) => chunk.text).join('');
  return joined.trim().length === 0 ? '' : joined;
}

/**
 * Extracts strictly validated CLOSED `rocketx-card` JSON fences and
 * `make-bot-ui` (`SendToUser` / `type: secret-request`) shorthand fences from
 * a Bot message.
 *
 * - Leaves unclosed streaming fences untouched in `proseText` so streaming
 *   markdown never flickers or breaks.
 * - Never touches normal code fences (`ts`, `json`, `markdown`, etc.), nor
 *   nested fences inside longer outer fences, nor blockquoted fences.
 * - Rejects and strips secret-bearing cards (`rejectedSecretCount += 1`).
 * - Caps accepted cards at `MAX_STRUCTURED_CARDS_PER_MESSAGE` (6).
 */
export function extractStructuredCardsFromMessage(
  rawText: string,
): ExtractedStructuredCardsResult {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return {
      proseText: '',
      cards: [],
      rejectedSecretCount: 0,
      rejectedInvalidCount: 0,
    };
  }

  const lineParts = rawText.match(/[^\r\n]*(?:\r?\n|$)/g) ?? [];
  const chunks: OutputChunk[] = [];
  const cards: BotStructuredCard[] = [];
  let rejectedSecretCount = 0;
  let rejectedInvalidCount = 0;
  let removedAnyFence = false;

  type FenceState =
    | { mode: 'none' }
    | { mode: 'normal'; char: string; len: number }
    | {
        mode: 'candidate';
        kind: 'rocketx-card' | 'shorthand';
        infoLower: string;
        len: number;
        openPart: string;
        bodyParts: string[];
      };

  let state: FenceState = { mode: 'none' };

  const recordOutcome = (outcome: ParseCardOutcome) => {
    if (outcome.status === 'secret') {
      rejectedSecretCount += 1;
      return;
    }
    if (outcome.status === 'invalid') {
      rejectedInvalidCount += 1;
      return;
    }
    if (cards.length < MAX_STRUCTURED_CARDS_PER_MESSAGE) {
      cards.push(outcome.card);
    }
  };

  for (const part of lineParts) {
    if (part.length === 0) continue;
    const newlineMatch = part.match(/\r?\n$/);
    const newline = newlineMatch ? newlineMatch[0] : '';
    const line = newline ? part.slice(0, -newline.length) : part;

    if (state.mode === 'normal') {
      appendChunk(chunks, 'verbatim', part);
      const trimmedEnd = line.replace(/[ \t]+$/, '');
      const closeMatch = trimmedEnd.match(/^ {0,3}(`{3,}|~{3,})$/);
      if (closeMatch && closeMatch[1][0] === state.char && closeMatch[1].length >= state.len) {
        state = { mode: 'none' };
      }
      continue;
    }

    if (state.mode === 'candidate') {
      const trimmedEnd = line.replace(/[ \t]+$/, '');
      const closeMatch = trimmedEnd.match(/^ {0,3}(`{3,})$/);
      if (closeMatch && closeMatch[1].length >= state.len) {
        const rawBody = state.bodyParts.join('');
        if (state.kind === 'rocketx-card') {
          removedAnyFence = true;
          recordOutcome(parseJsonCardBlock(rawBody, cards.length));
        } else if (isSendToUserShorthandCandidate(rawBody, state.infoLower)) {
          removedAnyFence = true;
          recordOutcome(parseSendToUserShorthand(rawBody, cards.length));
        } else {
          appendChunk(chunks, 'verbatim', `${state.openPart}${rawBody}${part}`);
        }
        state = { mode: 'none' };
      } else {
        state.bodyParts.push(part);
      }
      continue;
    }

    // Outside any fence: check CommonMark opening fence (` ``` ` or `~~~`).
    const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (openMatch) {
      const fenceRun = openMatch[1];
      const fenceChar = fenceRun[0];
      const rest = openMatch[2];
      // CommonMark: backtick fence info strings cannot contain backticks (inline code).
      if (fenceChar === '~' || !rest.includes('`')) {
        const infoLower = rest.trim().toLowerCase();
        if (fenceChar === '`' && infoLower === 'rocketx-card') {
          state = {
            mode: 'candidate',
            kind: 'rocketx-card',
            infoLower,
            len: fenceRun.length,
            openPart: part,
            bodyParts: [],
          };
          continue;
        }
        if (fenceChar === '`' && (infoLower === '' || infoLower === 'make-bot-ui')) {
          state = {
            mode: 'candidate',
            kind: 'shorthand',
            infoLower,
            len: fenceRun.length,
            openPart: part,
            bodyParts: [],
          };
          continue;
        }
        state = { mode: 'normal', char: fenceChar, len: fenceRun.length };
        appendChunk(chunks, 'verbatim', part);
        continue;
      }
    }

    appendChunk(chunks, 'prose', part);
  }

  // Unclosed streaming candidate fence: preserve verbatim in proseText without rejecting.
  if (state.mode === 'candidate') {
    appendChunk(chunks, 'verbatim', `${state.openPart}${state.bodyParts.join('')}`);
  }

  return {
    proseText: removedAnyFence ? stitchProseChunks(chunks) : rawText,
    cards,
    rejectedSecretCount,
    rejectedInvalidCount,
  };
}

/**
 * Formats an owner's answer to a `BotInterviewCard` as a sanitized,
 * secret-checked reply string ready to send back to the Bot.
 */
export function formatInterviewAnswerReply(
  card: BotInterviewCard,
  selectedIds: readonly string[],
  customNote?: string | null,
): StructuredCardReplyResult {
  const rawNote = typeof customNote === 'string' ? customNote : '';
  if (
    containsAnySecret(rawNote) ||
    (typeof card?.title === 'string' && containsAnySecret(card.title)) ||
    (typeof card?.question === 'string' && containsAnySecret(card.question))
  ) {
    return { ok: false, reason: 'contains_secret' };
  }

  const sanitizedNote = sanitizeMultilineUnbounded(rawNote);
  if (containsAnySecret(sanitizedNote)) {
    return { ok: false, reason: 'contains_secret' };
  }
  if (sanitizedNote.length > MAX_REPLY_NOTE_CHARS) {
    return { ok: false, reason: 'too_long' };
  }

  const optionById = new Map<string, BotInterviewOption>();
  if (Array.isArray(card?.options)) {
    for (const opt of card.options) {
      if (opt && typeof opt.id === 'string' && typeof opt.label === 'string') {
        optionById.set(opt.id, opt);
      }
    }
  }

  const matchedOptions: BotInterviewOption[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(selectedIds)) {
    for (const rawId of selectedIds) {
      if (typeof rawId !== 'string') continue;
      if (containsAnySecret(rawId)) {
        return { ok: false, reason: 'contains_secret' };
      }
      if (seenIds.has(rawId)) continue;
      const opt = optionById.get(rawId);
      if (!opt) continue;
      if (containsAnySecret(opt.id) || containsAnySecret(opt.label)) {
        return { ok: false, reason: 'contains_secret' };
      }
      seenIds.add(rawId);
      matchedOptions.push(opt);
      if (!card.multiSelect) {
        break;
      }
    }
  }

  if (matchedOptions.length === 0 && sanitizedNote.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const rawHeader =
    typeof card?.title === 'string' && card.title.trim().length > 0
      ? card.title
      : typeof card?.question === 'string'
        ? card.question
        : '';
  const header = sanitizeSingleLine(rawHeader, 120);

  const lines: string[] = [];
  if (header) {
    lines.push(`回复问题「${header}」`);
  }
  if (matchedOptions.length > 0) {
    const labels = matchedOptions
      .map((opt) => {
        const safeLabel = sanitizeSingleLine(opt.label, MAX_OPTION_LABEL_CHARS);
        const safeId = sanitizeSingleLine(opt.id, MAX_OPTION_ID_CHARS);
        return `${safeLabel} (${safeId})`;
      })
      .join('；');
    lines.push(`已选择：${labels}`);
  }
  if (sanitizedNote.length > 0) {
    lines.push(`补充说明：${sanitizedNote}`);
  }

  const text = lines.join('\n').trim();
  if (!text) {
    return { ok: false, reason: 'empty' };
  }
  if (containsAnySecret(text)) {
    return { ok: false, reason: 'contains_secret' };
  }
  if (text.length > MAX_REPLY_TEXT_CHARS) {
    return { ok: false, reason: 'too_long' };
  }

  return { ok: true, text };
}

/**
 * Formats an owner's `approve` or `edit` decision on a `BotConfirmCard` as a
 * sanitized, secret-checked reply string. `edit` requires a non-empty note.
 */
export function formatConfirmDecisionReply(
  card: BotConfirmCard,
  decision: 'approve' | 'edit',
  note?: string | null,
): StructuredCardReplyResult {
  if (decision !== 'approve' && decision !== 'edit') {
    return { ok: false, reason: 'empty' };
  }

  const rawNote = typeof note === 'string' ? note : '';
  if (
    containsAnySecret(rawNote) ||
    (typeof card?.title === 'string' && containsAnySecret(card.title)) ||
    (typeof card?.goal === 'string' && containsAnySecret(card.goal)) ||
    (typeof card?.predicate === 'string' && containsAnySecret(card.predicate))
  ) {
    return { ok: false, reason: 'contains_secret' };
  }

  const sanitizedNote = sanitizeMultilineUnbounded(rawNote);
  if (containsAnySecret(sanitizedNote)) {
    return { ok: false, reason: 'contains_secret' };
  }
  if (sanitizedNote.length > MAX_REPLY_NOTE_CHARS) {
    return { ok: false, reason: 'too_long' };
  }

  const rawHeader =
    typeof card?.title === 'string' && card.title.trim().length > 0
      ? card.title
      : typeof card?.goal === 'string'
        ? card.goal
        : '';
  const header = sanitizeSingleLine(rawHeader, 160);

  if (decision === 'edit' && sanitizedNote.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (decision === 'approve' && !header && sanitizedNote.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const lines: string[] = [];
  if (decision === 'approve') {
    lines.push(header ? `已确认执行「${header}」。` : '已确认执行。');
    const predicate =
      typeof card?.predicate === 'string' ? sanitizeSingleLine(card.predicate, 240) : '';
    if (predicate) {
      lines.push(`验收标准：${predicate}`);
    }
    if (sanitizedNote.length > 0) {
      lines.push(`补充说明：${sanitizedNote}`);
    }
  } else {
    lines.push(
      header
        ? `暂不执行「${header}」，请按以下修改后重新确认：`
        : '暂不执行，请按以下修改后重新确认：',
    );
    lines.push(sanitizedNote);
  }

  const text = lines.join('\n').trim();
  if (!text) {
    return { ok: false, reason: 'empty' };
  }
  if (containsAnySecret(text)) {
    return { ok: false, reason: 'contains_secret' };
  }
  if (text.length > MAX_REPLY_TEXT_CHARS) {
    return { ok: false, reason: 'too_long' };
  }

  return { ok: true, text };
}

function sanitizeMaskedPreview(maskedPreview: string): string {
  if (typeof maskedPreview !== 'string') return '••••';
  if (ALL_CONTROL_CHAR_TEST_RE.test(maskedPreview)) return '••••';
  if (containsAnySecret(maskedPreview)) return '••••';
  const trimmed = maskedPreview.trim();
  const match = trimmed.match(SAFE_MASKED_PREVIEW_RE);
  if (!match) {
    // Reject anything resembling plaintext or exposing prefixes / >4 trailing chars.
    return '••••';
  }
  return `••••${match[1]}`;
}

/**
 * Formats a secret-stored acknowledgment strictly containing ONLY `connector`,
 * `field`, and a sanitized mask (e.g. `••••1234`). Never includes `label`,
 * `hint`, or raw plaintext, and refuses invalid slugs or secret-matching output.
 */
export function formatSecretStoredAckReply(
  card: BotSecretRequestCard,
  maskedPreview: string,
): string {
  if (!card || !isValidSecretConnectorSlug(card.connector) || !isValidSecretSlug(card.field)) {
    throw new Error('Invalid secret request connector or field slug');
  }
  if (containsAnySecret(card.connector) || containsAnySecret(card.field)) {
    throw new Error('Secret request slug must not contain a credential pattern');
  }

  const safeMask = sanitizeMaskedPreview(maskedPreview);
  const out = `已保存凭证 ${card.connector}.${card.field}（${safeMask}）`;
  if (containsAnySecret(out)) {
    throw new Error('Refusing to emit secret-bearing acknowledgment');
  }
  return out;
}
