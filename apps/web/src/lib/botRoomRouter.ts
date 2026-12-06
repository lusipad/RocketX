/**
 * Strict DP1 pure module: Rocket.Chat `@Bot` / bound-room message router for
 * mobile & web remote Bot commanding.
 *
 * Strips markdown fenced code blocks, inline code spans, and `> ` blockquote
 * lines BEFORE scanning for `@<slug>`, `@<name>`, or `bot:<slug>` so quoted or
 * forwarded mentions never falsely wake a Bot.
 *
 * ZERO imports from stores/, agent/, kernel/, lan/, platform/, lib/client.ts,
 * or Tauri runtime APIs.
 */

import { containsAnySecret, isSafeSuggestionLinkUrl } from './botLookAround';
import type { BotProfileRecord } from './botProfiles';
import type { VetoReasonTag } from './ketchupFeed';

export type BotRoomRouteMatchKind = 'explicit_mention' | 'room_binding';

export type BotRoomRouteMissReason =
  | 'self_message'
  | 'empty'
  | 'paused'
  | 'no_match'
  | 'ambiguous';

export interface ResolveRoomBotRouteInput {
  roomId: string;
  text: string;
  senderUserId?: string | null;
  currentBotUserIds?: ReadonlySet<string> | readonly string[] | null;
  bots: readonly BotProfileRecord[];
  isBotSelfMessage?: boolean;
}

export type ResolveRoomBotRouteResult =
  | {
      matched: true;
      bot: BotProfileRecord;
      matchKind: BotRoomRouteMatchKind;
      cleanedPrompt: string;
      matchedToken: string;
    }
  | {
      matched: false;
      reason: BotRoomRouteMissReason;
      candidates?: string[];
    };

interface TextSegment {
  text: string;
  routable: boolean;
}

interface MentionPatternEntry {
  bot: BotProfileRecord;
  tokenLower: string;
  kind: 'at' | 'bot_prefix';
  endsWithAsciiWord: boolean;
}

interface MentionHit {
  segmentIndex: number;
  start: number;
  end: number;
  rawToken: string;
  bots: BotProfileRecord[];
}

const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_-]/;
const EMAIL_LOCAL_PREV_RE = /[A-Za-z0-9._%+-]/;
const BOT_PREFIX_PREV_RE = /[A-Za-z0-9_./:-]/;
const DOMAIN_NEXT_RE = /[A-Za-z0-9]/;

function isSenderInBotUserIds(
  senderUserId: string | null | undefined,
  currentBotUserIds: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean {
  if (typeof senderUserId !== 'string' || !currentBotUserIds) return false;
  const trimmed = senderUserId.trim();
  if (!trimmed) return false;

  if (Array.isArray(currentBotUserIds)) {
    return currentBotUserIds.some((id) => typeof id === 'string' && id.trim() === trimmed);
  }
  const set = currentBotUserIds as ReadonlySet<string>;
  if (set.has(trimmed)) return true;
  for (const id of set) {
    if (typeof id === 'string' && id.trim() === trimmed) return true;
  }
  return false;
}

/**
 * Splits a single non-fenced, non-blockquote line into routable prose segments
 * and non-routable inline code spans (supporting multi-backtick spans).
 */
function splitInlineCodeSegments(line: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;
  let plainStart = 0;

  while (cursor < line.length) {
    if (line[cursor] !== '`') {
      cursor += 1;
      continue;
    }

    let openEnd = cursor;
    while (openEnd < line.length && line[openEnd] === '`') {
      openEnd += 1;
    }
    const tickLen = openEnd - cursor;

    // Search forward for an exact-length matching closing backtick run.
    let search = openEnd;
    let closeStart = -1;
    let closeEnd = -1;
    while (search < line.length) {
      if (line[search] !== '`') {
        search += 1;
        continue;
      }
      let runEnd = search;
      while (runEnd < line.length && line[runEnd] === '`') {
        runEnd += 1;
      }
      if (runEnd - search === tickLen) {
        closeStart = search;
        closeEnd = runEnd;
        break;
      }
      search = runEnd;
    }

    if (closeStart < 0) {
      // Unmatched backtick run: keep as plain routable text.
      cursor = openEnd;
      continue;
    }

    if (cursor > plainStart) {
      segments.push({ text: line.slice(plainStart, cursor), routable: true });
    }
    segments.push({ text: line.slice(cursor, closeEnd), routable: false });
    cursor = closeEnd;
    plainStart = closeEnd;
  }

  if (plainStart < line.length) {
    segments.push({ text: line.slice(plainStart), routable: true });
  }

  return segments;
}

/**
 * Segments raw markdown text into routable plain-text spans and non-routable
 * spans (fenced code blocks, blockquote lines, inline code spans) while
 * preserving exact characters and line breaks for prompt cleanup.
 */
function segmentMarkdownForRouting(rawText: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const lineParts = rawText.match(/[^\r\n]*(?:\r?\n|$)/g) ?? [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const part of lineParts) {
    if (part.length === 0) continue;
    const newlineMatch = part.match(/\r?\n$/);
    const newline = newlineMatch ? newlineMatch[0] : '';
    const line = newline ? part.slice(0, -newline.length) : part;

    if (inFence) {
      segments.push({ text: part, routable: false });
      const trimmedEnd = line.replace(/\s+$/, '');
      const closeMatch = trimmedEnd.match(/^ {0,3}(`{3,}|~{3,})$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        inFence = false;
      }
      continue;
    }

    // Ignore blockquote lines (`> ...`, including up to 3 leading spaces per CommonMark).
    if (/^ {0,3}>/.test(line)) {
      segments.push({ text: part, routable: false });
      continue;
    }

    // Enter fenced code block (` ``` ` or `~~~`).
    const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      const char = openMatch[1][0];
      const rest = line.slice(openMatch[0].length);
      // CommonMark: backtick info strings cannot contain backticks (that's inline code).
      if (char === '~' || !rest.includes('`')) {
        inFence = true;
        fenceChar = char;
        fenceLen = openMatch[1].length;
        segments.push({ text: part, routable: false });
        continue;
      }
    }

    segments.push(...splitInlineCodeSegments(line));
    if (newline) {
      segments.push({ text: newline, routable: true });
    }
  }

  return segments;
}

/**
 * Strips markdown fenced code blocks, inline code spans, and `^> ` blockquote
 * lines so quoted or code-example mentions cannot wake a Bot.
 */
export function stripNonRoutableMarkdown(rawText: string): string {
  if (typeof rawText !== 'string' || !rawText) return '';
  return segmentMarkdownForRouting(rawText)
    .map((seg) => (seg.routable ? seg.text : ' '))
    .join('');
}

function buildMentionIndex(bots: readonly BotProfileRecord[]): MentionPatternEntry[] {
  const entries: MentionPatternEntry[] = [];
  const seen = new Set<string>();

  const pushEntry = (bot: BotProfileRecord, token: string, kind: 'at' | 'bot_prefix') => {
    const trimmed = token.trim();
    if (!trimmed) return;
    const tokenLower = trimmed.toLowerCase();
    const dedupKey = `${bot.id}\u0000${kind}\u0000${tokenLower}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    const lastChar = trimmed[trimmed.length - 1] ?? '';
    entries.push({
      bot,
      tokenLower,
      kind,
      endsWithAsciiWord: ASCII_WORD_CHAR_RE.test(lastChar),
    });
  };

  for (const bot of bots) {
    if (!bot || typeof bot.id !== 'string') continue;
    const slug = typeof bot.slug === 'string' ? bot.slug.trim() : '';
    const name = typeof bot.name === 'string' ? bot.name.trim() : '';
    if (slug) {
      pushEntry(bot, `@${slug}`, 'at');
      pushEntry(bot, `bot:${slug}`, 'bot_prefix');
    }
    if (name) {
      pushEntry(bot, `@${name}`, 'at');
    }
  }

  // Sort longest token first so `@pr-reviewer-2` wins over `@pr-reviewer`
  // and `@Chief Butler` wins over `@Chief`.
  entries.sort((a, b) => b.tokenLower.length - a.tokenLower.length);
  return entries;
}

function isValidLeadingBoundary(text: string, index: number, kind: 'at' | 'bot_prefix'): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  if (kind === 'at') {
    return !EMAIL_LOCAL_PREV_RE.test(prev);
  }
  return !BOT_PREFIX_PREV_RE.test(prev);
}

function isValidTrailingBoundary(
  text: string,
  endIndex: number,
  endsWithAsciiWord: boolean,
): boolean {
  if (endIndex >= text.length) return true;
  const next = text[endIndex];
  if (endsWithAsciiWord) {
    if (ASCII_WORD_CHAR_RE.test(next)) return false;
    // Reject domain-like continuations such as `@butler.com` while allowing `@butler. check this`.
    if (next === '.' && endIndex + 1 < text.length && DOMAIN_NEXT_RE.test(text[endIndex + 1])) {
      return false;
    }
  }
  return true;
}

function scanExplicitMentions(
  segments: readonly TextSegment[],
  entries: readonly MentionPatternEntry[],
): MentionHit[] {
  if (entries.length === 0) return [];
  const hits: MentionHit[] = [];

  for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
    const seg = segments[segIdx];
    if (!seg.routable || !seg.text) continue;

    const lower = seg.text.toLowerCase();
    let cursor = 0;

    while (cursor < lower.length) {
      const ch = lower[cursor];
      if (ch !== '@' && ch !== 'b') {
        cursor += 1;
        continue;
      }

      let bestLen = 0;
      const matchedBots: BotProfileRecord[] = [];
      const matchedBotIds = new Set<string>();

      for (const entry of entries) {
        const len = entry.tokenLower.length;
        if (bestLen > 0 && len < bestLen) {
          break;
        }
        if (cursor + len > lower.length) continue;
        if (lower.slice(cursor, cursor + len) !== entry.tokenLower) continue;
        if (!isValidLeadingBoundary(seg.text, cursor, entry.kind)) continue;
        if (!isValidTrailingBoundary(seg.text, cursor + len, entry.endsWithAsciiWord)) continue;

        bestLen = len;
        if (!matchedBotIds.has(entry.bot.id)) {
          matchedBotIds.add(entry.bot.id);
          matchedBots.push(entry.bot);
        }
      }

      if (bestLen > 0 && matchedBots.length > 0) {
        hits.push({
          segmentIndex: segIdx,
          start: cursor,
          end: cursor + bestLen,
          rawToken: seg.text.slice(cursor, cursor + bestLen),
          bots: matchedBots,
        });
        cursor += bestLen;
      } else {
        cursor += 1;
      }
    }
  }

  return hits;
}

function buildCleanedPrompt(
  segments: readonly TextSegment[],
  hits: readonly MentionHit[],
): string {
  const hitsBySegment = new Map<number, MentionHit[]>();
  for (const hit of hits) {
    const list = hitsBySegment.get(hit.segmentIndex);
    if (list) list.push(hit);
    else hitsBySegment.set(hit.segmentIndex, [hit]);
  }

  const rebuilt = segments
    .map((seg, idx) => {
      const segHits = hitsBySegment.get(idx);
      if (!segHits || segHits.length === 0) return seg.text;

      let out = '';
      let cursor = 0;
      for (const hit of segHits) {
        out += seg.text.slice(cursor, hit.start);
        let nextCursor = hit.end;

        // If the mention starts a line or utterance, also trim immediate address punctuation (`:`, `：`, `,`, `，`).
        const prefixBeforeHit = out.trim();
        if (prefixBeforeHit.length === 0) {
          const punctMatch = seg.text.slice(nextCursor).match(/^\s*(?:[:：,，—]|-(?=\s|$))\s*/);
          if (punctMatch) {
            nextCursor += punctMatch[0].length;
          } else {
            const wsMatch = seg.text.slice(nextCursor).match(/^[ \t]+/);
            if (wsMatch) nextCursor += wsMatch[0].length;
          }
        } else if (
          out.length > 0 &&
          !/\s$/.test(out) &&
          nextCursor < seg.text.length &&
          !/^[\s:：,，.。!?！？;；)\]}）】」]/.test(seg.text[nextCursor])
        ) {
          out += ' ';
        }

        cursor = nextCursor;
      }
      out += seg.text.slice(cursor);
      const prevSeg = idx > 0 ? segments[idx - 1] : null;
      const nextSeg = idx + 1 < segments.length ? segments[idx + 1] : null;
      const atLineStart = !prevSeg || /\n$/.test(prevSeg.text);
      const atLineEnd = !nextSeg || /^\r?\n/.test(nextSeg.text);
      let normalized = out.replace(/[ \t]{2,}/g, ' ');
      if (atLineStart) {
        normalized = normalized.replace(/^[ \t]+/, '');
      }
      if (atLineEnd) {
        normalized = normalized.replace(/[ \t]+$/, '');
      }
      return normalized;
    })
    .join('');

  return rebuilt.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Deterministically routes an incoming Rocket.Chat room message to a target Bot
 * via explicit `@<slug>` / `@<name>` / `bot:<slug>` mention or room binding.
 */
export function resolveRoomBotRoute(
  input: ResolveRoomBotRouteInput,
): ResolveRoomBotRouteResult {
  if (
    input.isBotSelfMessage === true ||
    isSenderInBotUserIds(input.senderUserId, input.currentBotUserIds)
  ) {
    return { matched: false, reason: 'self_message' };
  }

  if (typeof input.text !== 'string' || input.text.trim().length === 0) {
    return { matched: false, reason: 'empty' };
  }

  const bots = Array.isArray(input.bots) ? input.bots : [];
  if (bots.length === 0) {
    return { matched: false, reason: 'no_match' };
  }

  const segments = segmentMarkdownForRouting(input.text);
  const routableText = segments
    .filter((seg) => seg.routable)
    .map((seg) => seg.text)
    .join('')
    .trim();

  // Messages consisting solely of quoted lines and/or code blocks must never falsely wake a Bot.
  if (routableText.length === 0) {
    return { matched: false, reason: 'no_match' };
  }

  const mentionIndex = buildMentionIndex(bots);
  const hits = scanExplicitMentions(segments, mentionIndex);

  if (hits.length > 0) {
    const uniqueBots: BotProfileRecord[] = [];
    const seenIds = new Set<string>();
    for (const hit of hits) {
      for (const bot of hit.bots) {
        if (!seenIds.has(bot.id)) {
          seenIds.add(bot.id);
          uniqueBots.push(bot);
        }
      }
    }

    if (uniqueBots.length > 1) {
      return {
        matched: false,
        reason: 'ambiguous',
        candidates: uniqueBots.map((bot) => bot.id),
      };
    }

    const targetBot = uniqueBots[0];
    if (targetBot.paused) {
      return {
        matched: false,
        reason: 'paused',
        candidates: [targetBot.id],
      };
    }

    const cleanedPrompt = buildCleanedPrompt(segments, hits);
    if (!cleanedPrompt) {
      return { matched: false, reason: 'empty' };
    }

    return {
      matched: true,
      bot: targetBot,
      matchKind: 'explicit_mention',
      cleanedPrompt,
      matchedToken: hits[0].rawToken,
    };
  }

  // Fallback: bound room matching.
  const roomId = typeof input.roomId === 'string' ? input.roomId.trim() : '';
  if (!roomId) {
    return { matched: false, reason: 'no_match' };
  }

  const boundBots = bots.filter(
    (bot) => Array.isArray(bot.roomBindings) && bot.roomBindings.includes(roomId),
  );
  if (boundBots.length === 0) {
    return { matched: false, reason: 'no_match' };
  }

  const activeBound = boundBots.filter((bot) => !bot.paused);
  if (activeBound.length === 0) {
    return {
      matched: false,
      reason: 'paused',
      candidates: boundBots.map((bot) => bot.id),
    };
  }

  if (activeBound.length > 1) {
    return {
      matched: false,
      reason: 'ambiguous',
      candidates: activeBound.map((bot) => bot.id),
    };
  }

  return {
    matched: true,
    bot: activeBound[0],
    matchKind: 'room_binding',
    cleanedPrompt: input.text.trim(),
    matchedToken: `room:${roomId}`,
  };
}

// ---------------------------------------------------------------------------
// Poteto Phase 2: Mobile / IM Remote Short-Command Contracts & Room Formatters
// ---------------------------------------------------------------------------

export type MobileRemoteCommand =
  | { kind: 'ketchup' }
  | { kind: 'approve_veto'; vetoId?: string }
  | { kind: 'veto_action'; vetoId?: string; reason: string; reasonTag: VetoReasonTag }
  | { kind: 'babysit_pr'; prNumber: number; repo?: string };

export interface AuthorizedRemoteOperatorInput {
  senderUserId?: string | null;
  selfUserId?: string | null;
  allowedOperatorIds?: readonly string[] | null;
}

export interface RoomKetchupDigestItem {
  id: string;
  title: string;
  isVeto?: boolean;
  isCountdown?: boolean;
  countdownLabel?: string;
  isIrreversible?: boolean;
  riskHint?: string;
}

export interface RoomKetchupDigestInput {
  calls: number;
  vetos: number;
  running: number;
  shipped: number;
  topItems: ReadonlyArray<RoomKetchupDigestItem>;
}

export interface RoomDeliveryCardInput {
  botName: string;
  title: string;
  summary: string;
  diffFiles?: number;
  diffAdded?: number;
  diffRemoved?: number;
  reviewerLabel?: string;
  vetoId?: string;
  countdownLabel?: string;
  linkUrl?: string;
}

const REDACTED_TEXT = '[redacted]';
const MAX_REMOTE_VETO_REASON_CHARS = 200;
const MAX_DIGEST_ITEMS = 10;
const MAX_DIGEST_TITLE_CHARS = 160;
const MAX_DIGEST_LABEL_CHARS = 48;
const MAX_DIGEST_RISK_CHARS = 200;
const MAX_DIGEST_ID_CHARS = 64;
const MAX_DELIVERY_BOT_NAME_CHARS = 80;
const MAX_DELIVERY_TITLE_CHARS = 160;
const MAX_DELIVERY_SUMMARY_CHARS = 600;
const MAX_DELIVERY_REVIEWER_CHARS = 80;
const MIN_PR_NUMBER = 1;
const MAX_PR_NUMBER = 999_999;

const REMOTE_ALL_CONTROL_RE = /[\u0000-\u001f\u007f]/g;
const REMOTE_NON_WS_CONTROL_TEST_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const REMOTE_NON_WS_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const REMOTE_WS_CONTROL_RE = /[\r\n\t]+/g;
const REMOTE_LINE_BREAK_RE = /[\r\n]/;
const REMOTE_MULTI_SENTENCE_RE = /(?:[。!?！？][ \t]*\S|\.[ \t]+\S)/;

const REMOTE_KETCHUP_RE = /^(?:\/?ketchup|简报|早报)$/i;
const REMOTE_APPROVE_RE =
  /^(?:ok|approve|lgtm|批准|立刻修|立刻执行)(?:(?:[ \t]+(#?)|[ \t]*(#))([A-Za-z0-9_-]{4,65}))?$/i;
const REMOTE_APPROVE_VETO_PREFIX_RE = /^veto-[A-Za-z0-9_-]{4,60}$/i;
const REMOTE_VETO_HEAD_RE = /^(?:veto|否决|叫停)(?:$|[:：][ \t]*|[ \t]+|(?=#))/i;
const REMOTE_VETO_PREFIX_ID_RE = /^veto-[a-zA-Z0-9_-]{1,64}$/i;
const REMOTE_HASH_ID_RE = /^#([a-zA-Z0-9_-]{3,64})$/;
const REMOTE_REPO_SLUG_RE = /^[A-Za-z0-9._-]{1,80}\/[A-Za-z0-9._-]{1,80}$/;

const REMOTE_BABYSIT_WITH_REPO_RE =
  /^(?:babysit|盯住|盯)[ \t]+([A-Za-z0-9._-]{1,80}\/[A-Za-z0-9._-]{1,80})(?:[ \t]+pr(?:[ \t]*#|[ \t]+)|[ \t]+#)([1-9]\d{0,5})$/i;
const REMOTE_BABYSIT_EN_RE =
  /^babysit(?:[ \t]+pr(?:[ \t]*#|[ \t]+)|[ \t]+#?|[ \t]*#)([1-9]\d{0,5})$/i;
const REMOTE_BABYSIT_ZH_HOLD_RE =
  /^盯住(?:[ \t]*pr(?:[ \t]*#|[ \t]+)|[ \t]*#|[ \t]+)([1-9]\d{0,5})$/i;
const REMOTE_BABYSIT_ZH_SHORT_RE =
  /^盯(?:[ \t]*pr(?:[ \t]*#|[ \t]+)|[ \t]*#)([1-9]\d{0,5})$/i;

const VETO_REASON_RULES: ReadonlyArray<{ tag: VetoReasonTag; pattern: RegExp }> = [
  {
    tag: 'scope_too_wide',
    pattern:
      /(?:范围|太大|过大|越界|改动太多|太广|\bscope\b|\btoo\s+(?:wide|broad)\b|\bout\s+of\s+scope\b|\bunrelated\b)/i,
  },
  {
    tag: 'no_red_repro',
    pattern:
      /(?:复现|红灯|缺少测试|无测试|\brepro(?:duce|duction)?\b|\bred\b|\bfailing\s+test\b|\bmissing\s+test\b)/i,
  },
  {
    tag: 'wrong_module',
    pattern:
      /(?:改错|模块|错文件|文件不对|放错|\bwrong\s+(?:file|module|place|layer)\b|\bmodule\b)/i,
  },
  {
    tag: 'false_positive',
    pattern:
      /(?:误报|假阳性|不是\s*bug|不是问题|无需修|不用修|\bfalse\s+positive\b|\bnot\s+a\s+bug\b|\bwontfix\b)/i,
  },
  {
    tag: 'style_mismatch',
    pattern:
      /(?:风格|格式|命名|排版|代码规范|\bstyle\b|\bformat(?:ting)?\b|\blint\b|\bnaming\b|\bconvention\b)/i,
  },
];

function sanitizeRemoteSingleLine(value: string, maxLength: number): string {
  return value
    .replace(REMOTE_WS_CONTROL_RE, ' ')
    .replace(REMOTE_ALL_CONTROL_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function sanitizeRemoteMultiline(value: string, maxLength: number): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(REMOTE_NON_WS_CONTROL_RE, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeAndRedactSingleLine(
  value: string | null | undefined,
  maxLength: number,
): string {
  if (typeof value !== 'string') return '';
  if (containsAnySecret(value)) return REDACTED_TEXT;
  const cleaned = sanitizeRemoteSingleLine(value, maxLength);
  if (!cleaned) return '';
  return containsAnySecret(cleaned) ? REDACTED_TEXT : cleaned;
}

function sanitizeAndRedactMultiline(
  value: string | null | undefined,
  maxLength: number,
): string {
  if (typeof value !== 'string') return '';
  if (containsAnySecret(value)) return REDACTED_TEXT;
  const cleaned = sanitizeRemoteMultiline(value, maxLength);
  if (!cleaned) return '';
  return containsAnySecret(cleaned) ? REDACTED_TEXT : cleaned;
}

function sanitizeSafeCommandId(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (containsAnySecret(value)) return undefined;
  const cleaned = sanitizeRemoteSingleLine(value, MAX_DIGEST_ID_CHARS).replace(/`/g, '');
  if (!cleaned || /\s/.test(cleaned) || containsAnySecret(cleaned)) {
    return undefined;
  }
  return cleaned;
}

function clampNonNegativeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.floor(value);
}

function readOptionalNonNegativeInt(value: unknown): number | undefined {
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

function isSafeRepoSlug(repo: string): boolean {
  if (!REMOTE_REPO_SLUG_RE.test(repo)) return false;
  if (repo.includes('..') || containsAnySecret(repo)) return false;
  const slashIdx = repo.indexOf('/');
  const owner = repo.slice(0, slashIdx);
  const name = repo.slice(slashIdx + 1);
  return owner !== '.' && owner !== '..' && name !== '.' && name !== '..';
}

function parseBoundedPrNumber(digits: string): number | null {
  const num = Number.parseInt(digits, 10);
  if (!Number.isInteger(num) || num < MIN_PR_NUMBER || num > MAX_PR_NUMBER) {
    return null;
  }
  return num;
}

function isValidApproveVetoIdToken(token: string, hasHashPrefix: boolean): boolean {
  if (containsAnySecret(token)) return false;
  const lower = token.toLowerCase();
  if (lower === 'veto') return false;
  if (lower.startsWith('veto-')) {
    if (hasHashPrefix && token.length > 64) return false;
    return REMOTE_APPROVE_VETO_PREFIX_RE.test(token);
  }
  if (token.length < 4 || token.length > 64) return false;
  if (hasHashPrefix) return true;
  return /[0-9]/.test(token);
}

function formatRemoteReplyHintToken(safeId: string): string | undefined {
  const bare = safeId.startsWith('#') ? safeId.slice(1) : safeId;
  if (!bare || containsAnySecret(bare)) return undefined;
  const lower = bare.toLowerCase();
  if (lower === 'veto' || lower === 'veto-') return undefined;
  if (lower.startsWith('veto-')) {
    return REMOTE_VETO_PREFIX_ID_RE.test(bare) ? bare : undefined;
  }
  return /^[A-Za-z0-9_-]{3,64}$/.test(bare) ? `#${bare}` : undefined;
}

function canUseForApproveHint(hintToken: string): boolean {
  const hasHash = hintToken.startsWith('#');
  const bare = hasHash ? hintToken.slice(1) : hintToken;
  return isValidApproveVetoIdToken(bare, hasHash);
}

function pickSafeMarkdownLinkUrl(rawUrl: string | null | undefined): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || containsAnySecret(rawUrl) || containsAnySecret(trimmed)) {
    return undefined;
  }
  if (!isSafeSuggestionLinkUrl(trimmed)) {
    return undefined;
  }
  let normalized: string;
  try {
    normalized = new URL(trimmed).toString();
  } catch {
    return undefined;
  }
  if (containsAnySecret(normalized)) {
    return undefined;
  }
  return normalized
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/"/g, '%22')
    .replace(/\s/g, '%20');
}

/**
 * Infers a structured `VetoReasonTag` from a free-text veto reason using
 * boundary-safe keyword matching (defaulting to `'skip_only'`).
 */
export function inferVetoReasonTagFromText(reason: string): VetoReasonTag {
  if (typeof reason !== 'string') return 'skip_only';
  const normalized = reason.normalize('NFKC').trim();
  if (!normalized || normalized === REDACTED_TEXT) {
    return 'skip_only';
  }
  for (const rule of VETO_REASON_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.tag;
    }
  }
  return 'skip_only';
}

/**
 * Parses a concise single-line IM / mobile remote short-command from an already
 * mention-stripped `cleanedPrompt`. Rejects multi-line or multi-sentence prose.
 */
export function parseMobileRemoteCommand(
  cleanedPrompt: string,
): MobileRemoteCommand | null {
  if (typeof cleanedPrompt !== 'string') return null;
  const trimmed = cleanedPrompt.trim();
  if (!trimmed || REMOTE_LINE_BREAK_RE.test(trimmed)) {
    return null;
  }

  // `veto` allows sanitizing embedded control chars inside its reason text.
  const vetoHead = trimmed.match(REMOTE_VETO_HEAD_RE);
  if (vetoHead) {
    const rest = trimmed.slice(vetoHead[0].length).trim();
    if (!rest) {
      return { kind: 'veto_action', reason: '', reasonTag: 'skip_only' };
    }

    const wsIdx = rest.search(/[ \t]+/);
    const firstToken = wsIdx >= 0 ? rest.slice(0, wsIdx) : rest;
    const afterFirst = wsIdx >= 0 ? rest.slice(wsIdx).trim() : '';

    let vetoId: string | undefined;
    let rawReason = rest;

    if (!containsAnySecret(firstToken)) {
      const hashMatch = firstToken.match(REMOTE_HASH_ID_RE);
      if (hashMatch && !containsAnySecret(hashMatch[1])) {
        vetoId = hashMatch[1];
        rawReason = afterFirst;
      } else if (REMOTE_VETO_PREFIX_ID_RE.test(firstToken)) {
        vetoId = firstToken;
        rawReason = afterFirst;
      }
    }

    if (rawReason && REMOTE_MULTI_SENTENCE_RE.test(rawReason)) {
      return null;
    }

    let reason = '';
    if (rawReason.length > 0) {
      if (containsAnySecret(rawReason)) {
        reason = REDACTED_TEXT;
      } else {
        const cleaned = sanitizeRemoteSingleLine(rawReason, MAX_REMOTE_VETO_REASON_CHARS);
        reason = containsAnySecret(cleaned) ? REDACTED_TEXT : cleaned;
      }
    }

    const reasonTag: VetoReasonTag =
      reason === REDACTED_TEXT ? 'skip_only' : inferVetoReasonTagFromText(reason);

    return {
      kind: 'veto_action',
      ...(vetoId !== undefined ? { vetoId } : {}),
      reason,
      reasonTag,
    };
  }

  // All remaining strict short commands forbid non-whitespace control characters.
  if (REMOTE_NON_WS_CONTROL_TEST_RE.test(trimmed)) {
    return null;
  }

  if (REMOTE_KETCHUP_RE.test(trimmed)) {
    return { kind: 'ketchup' };
  }

  const approveMatch = trimmed.match(REMOTE_APPROVE_RE);
  if (approveMatch) {
    const hasHashPrefix = approveMatch[1] === '#' || approveMatch[2] === '#';
    const vetoId = approveMatch[3];
    if (vetoId !== undefined && !isValidApproveVetoIdToken(vetoId, hasHashPrefix)) {
      return null;
    }
    return {
      kind: 'approve_veto',
      ...(vetoId !== undefined ? { vetoId } : {}),
    };
  }

  const babysitRepoMatch = trimmed.match(REMOTE_BABYSIT_WITH_REPO_RE);
  if (babysitRepoMatch) {
    const repo = babysitRepoMatch[1];
    const prNumber = parseBoundedPrNumber(babysitRepoMatch[2]);
    if (!isSafeRepoSlug(repo) || prNumber === null) {
      return null;
    }
    return { kind: 'babysit_pr', prNumber, repo };
  }

  const babysitSimpleMatch =
    trimmed.match(REMOTE_BABYSIT_EN_RE) ??
    trimmed.match(REMOTE_BABYSIT_ZH_HOLD_RE) ??
    trimmed.match(REMOTE_BABYSIT_ZH_SHORT_RE);
  if (babysitSimpleMatch) {
    const prNumber = parseBoundedPrNumber(babysitSimpleMatch[1]);
    if (prNumber === null) {
      return null;
    }
    return { kind: 'babysit_pr', prNumber };
  }

  return null;
}

/**
 * Fail-closed authorization gate for mobile / IM remote Bot commands.
 * Returns `true` ONLY when non-empty `senderUserId` exactly matches non-empty
 * `selfUserId` or an entry in `allowedOperatorIds` (trimmed).
 */
export function isAuthorizedRemoteOperator(
  input: AuthorizedRemoteOperatorInput,
): boolean {
  if (!input || typeof input.senderUserId !== 'string') {
    return false;
  }
  const sender = input.senderUserId.trim();
  if (!sender) {
    return false;
  }

  if (typeof input.selfUserId === 'string') {
    const self = input.selfUserId.trim();
    if (self && sender === self) {
      return true;
    }
  }

  if (Array.isArray(input.allowedOperatorIds)) {
    for (const candidate of input.allowedOperatorIds) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed && trimmed === sender) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Formats a concise plain-words Chinese Markdown Ketchup digest for Rocket.Chat
 * rooms with `ok <id>` / `veto <id> <原因>` reply hints and secret redaction.
 */
export function formatRoomKetchupDigestMarkdown(
  input: RoomKetchupDigestInput,
): string {
  const calls = clampNonNegativeCount(input?.calls);
  const vetos = clampNonNegativeCount(input?.vetos);
  const running = clampNonNegativeCount(input?.running);
  const shipped = clampNonNegativeCount(input?.shipped);
  const rawItems = Array.isArray(input?.topItems) ? input.topItems : [];

  const header = `**今日简报** · 待拍板 ${calls} · 倒计时 ${vetos} · 进行中 ${running} · 已完成 ${shipped}`;
  if (rawItems.length === 0) {
    return `${header}\n\n当前没有需要立刻处理的事项。`;
  }

  const lines: string[] = [header, ''];
  const items = rawItems.slice(0, MAX_DIGEST_ITEMS);
  let hasAnyVetoItem = false;
  let hasAnyReversibleVeto = false;
  let firstApproveAndVetoToken: string | undefined;
  let firstVetoOnlyToken: string | undefined;

  for (const item of items) {
    if (!item) continue;
    const safeId = sanitizeSafeCommandId(item.id);
    const isVetoItem =
      item.isVeto === true ||
      (item.isVeto !== false &&
        (item.isCountdown === true ||
          (safeId !== undefined && REMOTE_VETO_PREFIX_ID_RE.test(safeId))));
    if (isVetoItem) {
      hasAnyVetoItem = true;
      if (!item.isIrreversible) {
        hasAnyReversibleVeto = true;
      }
      const hintToken = safeId ? formatRemoteReplyHintToken(safeId) : undefined;
      if (hintToken) {
        if (
          !item.isIrreversible &&
          !firstApproveAndVetoToken &&
          canUseForApproveHint(hintToken)
        ) {
          firstApproveAndVetoToken = hintToken;
        }
        if (!firstVetoOnlyToken) {
          firstVetoOnlyToken = hintToken;
        }
      }
    }
    const safeTitle =
      sanitizeAndRedactSingleLine(item.title, MAX_DIGEST_TITLE_CHARS) || '未命名事项';
    const safeCountdown = sanitizeAndRedactSingleLine(
      item.countdownLabel,
      MAX_DIGEST_LABEL_CHARS,
    );
    const safeRisk = sanitizeAndRedactSingleLine(item.riskHint, MAX_DIGEST_RISK_CHARS);

    let badge = '待确认';
    if (item.isIrreversible) {
      badge =
        item.isCountdown && safeCountdown ? `需拍板 · ${safeCountdown}` : '需拍板';
    } else if (item.isCountdown) {
      badge = safeCountdown ? `倒计时 ${safeCountdown}` : '倒计时';
    }

    const idPart = safeId ? ` (\`${safeId}\`)` : '';
    const riskPart = safeRisk ? ` — ${safeRisk}` : '';
    lines.push(`- [${badge}] **${safeTitle}**${idPart}${riskPart}`);
  }

  let replyHintLine: string | undefined;
  if (firstApproveAndVetoToken) {
    replyHintLine = `快捷回复：\`ok <id>\` 批准执行，\`veto <id> <原因>\` 叫停（例如：\`ok ${firstApproveAndVetoToken}\` 或 \`veto ${firstApproveAndVetoToken} 范围太大\`）。`;
  } else if (firstVetoOnlyToken) {
    replyHintLine = hasAnyReversibleVeto
      ? `快捷回复：\`ok <id>\` 批准执行，\`veto <id> <原因>\` 叫停（例如：\`veto ${firstVetoOnlyToken} 范围太大\`）。`
      : `快捷回复：\`veto <id> <原因>\` 叫停（例如：\`veto ${firstVetoOnlyToken} 范围太大\`；不可逆动作需在桌面端批准）。`;
  } else if (hasAnyVetoItem) {
    replyHintLine = hasAnyReversibleVeto
      ? '快捷回复：`ok <id>` 批准执行，`veto <id> <原因>` 叫停。'
      : '快捷回复：`veto <id> <原因>` 叫停（不可逆动作需在桌面端批准）。';
  }

  if (replyHintLine) {
    lines.push('');
    lines.push(replyHintLine);
  }

  const out = lines.join('\n');
  if (containsAnySecret(out)) {
    return hasAnyVetoItem
      ? `${header}\n\n${REDACTED_TEXT}\n\n${hasAnyReversibleVeto ? '快捷回复：`ok <id>` 批准执行，`veto <id> <原因>` 叫停。' : '快捷回复：`veto <id> <原因>` 叫停（不可逆动作需在桌面端批准）。'}`
      : `${header}\n\n${REDACTED_TEXT}`;
  }
  return out;
}

/**
 * Formats a concise secret-redacted Chinese Markdown delivery card for posting
 * into a bound Rocket.Chat room, keeping only validated safe `http(s):` links.
 */
export function formatRoomDeliveryCardMarkdown(
  input: RoomDeliveryCardInput,
): string {
  const safeBotName =
    sanitizeAndRedactSingleLine(input?.botName, MAX_DELIVERY_BOT_NAME_CHARS) || 'Bot';
  const safeTitle =
    sanitizeAndRedactSingleLine(input?.title, MAX_DELIVERY_TITLE_CHARS) || '任务交付';
  const safeSummary = sanitizeAndRedactMultiline(
    input?.summary,
    MAX_DELIVERY_SUMMARY_CHARS,
  );
  const safeReviewer = sanitizeAndRedactSingleLine(
    input?.reviewerLabel,
    MAX_DELIVERY_REVIEWER_CHARS,
  );
  const safeVetoId = sanitizeSafeCommandId(input?.vetoId);
  const safeCountdown = sanitizeAndRedactSingleLine(
    input?.countdownLabel,
    MAX_DIGEST_LABEL_CHARS,
  );
  const safeLink = pickSafeMarkdownLinkUrl(input?.linkUrl);

  const diffFiles = readOptionalNonNegativeInt(input?.diffFiles);
  const diffAdded = readOptionalNonNegativeInt(input?.diffAdded);
  const diffRemoved = readOptionalNonNegativeInt(input?.diffRemoved);

  const lines: string[] = [`**${safeBotName} · 交付更新**：${safeTitle}`];
  if (safeSummary) {
    lines.push(safeSummary);
  }

  const metaParts: string[] = [];
  const diffTokens: string[] = [];
  if (diffFiles !== undefined) diffTokens.push(`${diffFiles} 个文件`);
  if (diffAdded !== undefined) diffTokens.push(`+${diffAdded}`);
  if (diffRemoved !== undefined) diffTokens.push(`-${diffRemoved}`);
  if (diffTokens.length > 0) {
    metaParts.push(`变更：${diffTokens.join(' ')}`);
  }
  if (safeReviewer) {
    metaParts.push(`复核：${safeReviewer}`);
  }
  if (metaParts.length > 0) {
    lines.push(metaParts.join(' · '));
  }

  const vetoHintToken = safeVetoId ? formatRemoteReplyHintToken(safeVetoId) : undefined;
  if (vetoHintToken) {
    const countdownPart = safeCountdown ? `（${safeCountdown}）` : '';
    lines.push(
      canUseForApproveHint(vetoHintToken)
        ? `倒计时${countdownPart}：回复 \`ok ${vetoHintToken}\` 立即执行，或 \`veto ${vetoHintToken} <原因>\` 叫停。`
        : `倒计时${countdownPart}：回复 \`veto ${vetoHintToken} <原因>\` 叫停。`,
    );
  } else if (safeCountdown) {
    lines.push(`倒计时：${safeCountdown}`);
  }

  if (safeLink) {
    lines.push(`详情：[查看链接](${safeLink})`);
  }

  const out = lines.join('\n');
  return containsAnySecret(out)
    ? `**${safeBotName} · 交付更新**：${REDACTED_TEXT}`
    : out;
}
