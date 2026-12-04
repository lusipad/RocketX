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

import type { BotProfileRecord } from './botProfiles';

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
