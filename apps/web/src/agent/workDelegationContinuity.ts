import { t } from '../i18n';
import type { NativeWorkCard } from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useChat } from '../stores/chat';
import { useWorkLedger } from '../stores/workLedger';
import {
  followupRecords,
  readRecord,
  recordKey,
  saveFollowup,
  type FollowupDeliveredReceipt,
  type FollowupQuestionResolution,
  type FollowupRecord,
} from './messageFollowupRecords';
import { readFollowupWorkEvidence, type FollowupWorkEvidence } from './messageFollowupEvidence';
import { createWorkAccountGuard } from './workAccountGuard';
import { evaluateCardCompletionGate } from './workCoordinator';
import { describeWorkCard } from './workflowReport';

export type DecisionChannel = 'room' | 'dm' | 'panel';

/**
 * Extracts 2-4 concise quick-pick options from a binary/choice question
 * (e.g., "先验桌面端还是移动端？" -> ["先验桌面端", "移动端"], or quoted options 「A」「B」)
 * so the user can answer in 1 click while keeping free-form text input available.
 */
export function extractDecisionQuickOptions(questionText: string): string[] {
  const clean = questionText.trim();
  if (!clean) return [];

  // 1) Explicit quoted options: 「...」 or “...”
  const quoted = [...clean.matchAll(/[「“"]([^」”"\n]{1,18})[」”"]/gu)]
    .map((m) => m[1].trim())
    .filter(Boolean);
  if (quoted.length >= 2 && quoted.length <= 4) {
    return [...new Set(quoted)];
  }

  // 2) Chinese "X 还是 Y" choice clause (strip leading polite prefixes like 请问/请指定/本次/这次/你想)
  const clause = clean
    .split(/[，,。；;：:\n]/u)
    .find((part) => part.includes('还是'));
  if (clause && !/为什么|怎么|如何/u.test(clause)) {
    const stripped = clause
      .replace(/[？?。！!]+$/gu, '')
      .replace(/^(?:请问|请指定|请确认|请问你|你想|您想|需要指定|本次|这次|本轮|现在|到底|究竟|是)\s*/gu, '')
      .trim();
    const parts = stripped
      .split(/\s*还是\s*/u)
      .map((p) => p.trim())
      .filter((p) => p.length >= 1 && p.length <= 16);
    if (parts.length >= 2 && parts.length <= 4) {
      const verbMatch = /^(先验|先测|先看|先跑|先查|先回|先发|验证|测试|选择|采用|使用)\s*(.+)$/u.exec(
        parts[0],
      );
      if (verbMatch && verbMatch[2].length >= 2 && !parts[1].startsWith(verbMatch[1])) {
        parts[0] = verbMatch[2].trim();
      }
      return [...new Set(parts)];
    }
  }

  // 3) English "X or Y?"
  const orMatch = /\b(?:choose|pick|prefer|verify|report)\s+([^?.,;]{2,20}?)\s+or\s+([^?.,;]{2,20}?)\??$/iu.exec(
    clean,
  );
  if (orMatch) {
    return [orMatch[1].trim(), orMatch[2].trim()];
  }

  return [];
}

export type AnswerFollowupDecisionResult =
  | { ok: true; record: FollowupRecord; resolution: FollowupQuestionResolution }
  | {
      ok: false;
      reason: 'account_switched' | 'not_found' | 'no_pending_question' | 'unauthorized_decider' | 'already_resolved' | 'empty_answer';
      resolution?: FollowupQuestionResolution;
    };

/**
 * Single-consumption decision handler across group room, Butler DM, and Work Panel.
 * - Rejects answers from anyone other than the designated decider.
 * - Rejects duplicate answers once the question is already resolved on any entry surface.
 */
export function answerFollowupDecision(input: {
  key: string;
  answer: string;
  actorId: string;
  channel: DecisionChannel;
}): AnswerFollowupDecisionResult {
  const guard = createWorkAccountGuard();
  if (!guard.isCurrent()) return { ok: false, reason: 'account_switched' };

  const cleanAnswer = input.answer.trim();
  if (!cleanAnswer) return { ok: false, reason: 'empty_answer' };

  const record = readRecord(input.key);
  if (!record || record.accountScope !== guard.scope) {
    return { ok: false, reason: 'not_found' };
  }
  if (!record.question) {
    return { ok: false, reason: 'no_pending_question' };
  }
  if (record.question.resolution) {
    return {
      ok: false,
      reason: 'already_resolved',
      resolution: record.question.resolution,
    };
  }

  const designatedDecider =
    record.question.deciderId?.trim() || useAuth.getState().user?._id?.trim() || '';
  if (designatedDecider && input.actorId.trim() !== designatedDecider) {
    return { ok: false, reason: 'unauthorized_decider' };
  }

  const resolution: FollowupQuestionResolution = {
    answer: cleanAnswer.slice(0, 400),
    answeredBy: input.actorId.trim(),
    channel: input.channel,
    answeredAt: Date.now(),
  };

  const updated: FollowupRecord = {
    ...record,
    status: 'following',
    question: {
      ...record.question,
      deciderId: designatedDecider || input.actorId.trim(),
      resolution,
    },
    updatedAt: Date.now(),
  };
  saveFollowup(updated);
  return { ok: true, record: updated, resolution };
}

export type FreezeDelegationResult =
  | { status: 'frozen'; record: FollowupRecord }
  | { status: 'already_delivered'; receipt: FollowupDeliveredReceipt }
  | { status: 'not_found' }
  | { status: 'account_switched' };

function findFollowupForCard(cardId: string, scope: string): FollowupRecord | null {
  const records = followupRecords().filter((r) => r.accountScope === scope);
  const direct = records.find((r) => r.linkedCardId === cardId);
  if (direct) return direct;
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((c) => c.id === cardId);
  if (!card) return null;
  if (card.rid && card.mid) {
    const byOrigin = records.find((r) => r.rid === card.rid && r.sourceId === card.mid);
    if (byOrigin) return byOrigin;
  }
  const msgLinks = ledger.links.filter((l) => l.todoId === cardId && l.kind === 'message' && l.rid);
  for (const link of msgLinks) {
    const matched = records.find((r) => r.rid === link.rid && r.sourceId === link.externalId);
    if (matched) return matched;
  }
  return null;
}

/**
 * Freezes an unsent delegated delivery immediately ("先别发给客户").
 * If the reply was already delivered, returns the actual delivery receipt instead of fabricating a stop.
 */
export async function freezeDelegatedDelivery(input: {
  key?: string;
  cardId?: string;
  reason: string;
  channel: DecisionChannel;
}): Promise<FreezeDelegationResult> {
  const guard = createWorkAccountGuard();
  if (!guard.isCurrent()) return { status: 'account_switched' };

  const record = input.key
    ? readRecord(input.key)
    : input.cardId
      ? findFollowupForCard(input.cardId, guard.scope)
      : null;

  if (!record || record.accountScope !== guard.scope) {
    return { status: 'not_found' };
  }

  if (record.status === 'done' && record.deliveredReceipt) {
    return { status: 'already_delivered', receipt: record.deliveredReceipt };
  }

  const frozenRecord: FollowupRecord = {
    ...record,
    pending: undefined,
    frozen: {
      at: Date.now(),
      reason: input.reason.trim() || '用户要求暂缓对外发送',
      channel: input.channel,
    },
    updatedAt: Date.now(),
  };
  saveFollowup(frozenRecord);

  const targetCardId = input.cardId ?? record.linkedCardId;
  if (targetCardId && guard.isCurrent()) {
    const card = useWorkLedger.getState().cards.find((c) => c.id === targetCardId);
    if (card && !card.done && card.state.waitState !== 'paused') {
      await useWorkLedger
        .getState()
        .pauseCardAutomation(targetCardId, frozenRecord.frozen!.reason)
        .catch(() => undefined);
    }
  }

  return { status: 'frozen', record: frozenRecord };
}

export function resumeDelegatedDelivery(key: string): FollowupRecord | null {
  const guard = createWorkAccountGuard();
  if (!guard.isCurrent()) return null;
  const record = readRecord(key);
  if (!record || record.accountScope !== guard.scope) return null;
  const resumed: FollowupRecord = {
    ...record,
    frozen: undefined,
    updatedAt: Date.now(),
  };
  saveFollowup(resumed);
  return resumed;
}

export interface DelegationStatusSummary {
  id: string;
  title: string;
  sourceLabel: string;
  detail: string;
  cardId: string | null;
  recordKey: string | null;
  origin: { rid?: string | null; sourceId?: string | null; rootId?: string | null };
  stage: string;
  waitState: string;
  frozen: boolean;
  deliveredReceipt: FollowupDeliveredReceipt | null;
  pendingQuestion: { id: string; text: string; deciderId?: string } | null;
  verifiedFacts: Array<{ id: string; label: string; url: string; passed: boolean; conflict?: boolean }>;
  missingCriteria: string[];
  canMarkDone: boolean;
  updatedAt: number;
}

export interface DelegationDisambiguationCandidate {
  id: string;
  title: string;
  sourceLabel: string;
  cardId: string | null;
  recordKey: string | null;
  stage: string;
  updatedAt: number;
}

export type ResolveDelegationQueryResult =
  | { kind: 'none' }
  | { kind: 'matched'; summary: DelegationStatusSummary }
  | { kind: 'disambiguate'; candidates: DelegationDisambiguationCandidate[] };

function findLinkedCardForFollowup(record: FollowupRecord, cards: readonly NativeWorkCard[]): NativeWorkCard | null {
  if (record.linkedCardId) {
    const direct = cards.find((c) => c.id === record.linkedCardId);
    if (direct) return direct;
  }
  const ledger = useWorkLedger.getState();
  const linkCardIds = new Set(
    ledger.links
      .filter((l) => l.kind === 'message' && l.rid === record.rid && l.externalId === record.sourceId)
      .map((l) => l.todoId),
  );
  return (
    cards.find(
      (c) =>
        (c.rid === record.rid && c.mid === record.sourceId) ||
        ((!c.rid || c.rid === record.rid) && linkCardIds.has(c.id)),
    ) ?? null
  );
}

function computeMissingCriteria(card: NativeWorkCard | null): { missing: string[]; canMarkDone: boolean } {
  if (!card) return { missing: [], canMarkDone: false };
  const evidences = useWorkLedger.getState().evidences;
  const gate = evaluateCardCompletionGate(card, evidences);
  if (gate.canMarkDone) return { missing: [], canMarkDone: true };
  const missing = card.state.acceptance.filter(
    (criterion) =>
      !gate.validEvidences.some(
        (ev) =>
          ev.criterionIds?.includes(criterion) &&
          (ev.kind !== 'manual_ack' || ev.acceptanceScope?.includes(criterion)),
      ),
  );
  return { missing, canMarkDone: false };
}

function followupDetail(record: FollowupRecord, card: NativeWorkCard | null): string {
  if (record.frozen) return t('agent.workPanel.awayDigest.frozen');
  if (record.question && !record.question.resolution) return record.question.text;
  if (record.deliveredReceipt) return record.deliveredReceipt.text.split('\n')[0].slice(0, 120);
  if (record.status === 'unavailable') return t('agent.workPanel.awayDigest.unavailable');
  if (record.status === 'needs_setup') return t('agent.workPanel.awayDigest.setup');
  return card
    ? describeWorkCard(card, useWorkLedger.getState().evidences)
    : t('agent.workPanel.awayDigest.waiting');
}

function roomSource(record: FollowupRecord, card: NativeWorkCard | null): string {
  const sub = useChat.getState().subscriptions[record.rid];
  return [t('agent.workPanel.awayDigest.room'), card?.state.projectKey || sub?.fname || sub?.name].filter(Boolean).join(' · ');
}

function summarizeVerifiedFacts(
  record: FollowupRecord | null,
  card: NativeWorkCard | null,
): Array<{ id: string; label: string; url: string; passed: boolean; conflict?: boolean }> {
  const out: Array<{ id: string; label: string; url: string; passed: boolean; conflict?: boolean }> = [];
  const seen = new Set<string>();
  if (record) {
    const sharedEv: FollowupWorkEvidence[] = readFollowupWorkEvidence(record);
    for (const item of sharedEv) {
      seen.add(item.id);
      out.push({
        id: item.id,
        label: item.label || item.id,
        url: item.url,
        passed: item.passed,
        ...(item.conflict ? { conflict: true } : {}),
      });
    }
  }
  if (card && out.length === 0) {
    const reqVer = card.state.requirementsVersion ?? 0;
    const contentVer = card.state.contentVersion ?? 0;
    for (const ev of useWorkLedger.getState().evidences) {
      if (
        ev.todoId !== card.id ||
        ev.stale ||
        ev.requirementsVersion !== reqVer ||
        ev.contentVersion !== contentVer ||
        ['agent_report', 'manual_note'].includes(ev.kind)
      ) {
        continue;
      }
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      out.push({
        id: ev.id,
        label: ev.title,
        url: ev.webUrl ?? '',
        passed: ev.passed,
      });
    }
  }
  return out;
}

const VAGUE_QUERY_RE = /^(?:刚才|上午|下午|今天|那条|那个|这件事|那件事|反馈|进展|怎么样|状态|什么情况|what happened|status|update|earlier|that one)[？?。!\s]*$/iu;

function extractQueryTerms(query: string): string[] {
  const clean = query
    .trim()
    .toLowerCase()
    .replace(/(?:刚才|上午|下午|今天|那条|那个|这件事|那件事|怎么样了|怎么样|进展如何|什么情况|进度|帮我查下|查一下|看看|请问|[？?。！!，,\s]+)/gu, ' ')
    .trim();
  if (!clean) return [];
  const terms = new Set<string>();
  for (const m of clean.matchAll(/[a-z0-9_#.-]{2,}/gu)) {
    terms.add(m[0]);
  }
  for (const m of clean.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    const chunk = m[0];
    if (chunk.length <= 3) {
      terms.add(chunk);
    } else {
      for (let i = 0; i <= chunk.length - 2; i += 1) {
        terms.add(chunk.slice(i, i + 2));
      }
    }
  }
  return [...terms];
}

/**
 * Resolves a DM/panel follow-up query ("上午那条反馈怎么样了？" / "刚才那件事") across
 * delegated group messages and work cards. Returns a single rich status summary or a
 * compact disambiguation list with title + source so the user chooses once.
 */
export function resolveDelegationQuery(
  query: string,
  accountScope = resolveButlerAccountScope(),
): ResolveDelegationQueryResult {
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return { kind: 'none' };

  const ledger = useWorkLedger.getState();
  const records = followupRecords().filter((r) => r.accountScope === guard.scope);
  const summaries: DelegationStatusSummary[] = [];
  const coveredCardIds = new Set<string>();

  for (const rec of records) {
    const key = recordKey(rec);
    const card = findLinkedCardForFollowup(rec, ledger.cards);
    if (card) coveredCardIds.add(card.id);
    const { missing, canMarkDone } = computeMissingCriteria(card);
    const pendingQuestion =
      rec.question && !rec.question.resolution
        ? { id: rec.question.id, text: rec.question.text, deciderId: rec.question.deciderId }
        : null;
    summaries.push({
      id: key,
      title: card?.title || rec.sourcePreview || t('agent.workPanel.awayDigest.topic'),
      sourceLabel: roomSource(rec, card),
      detail: followupDetail(rec, card),
      cardId: card?.id ?? null,
      recordKey: key,
      origin: { rid: rec.rid, sourceId: rec.sourceId, rootId: rec.rootId },
      stage: rec.frozen ? 'frozen' : card?.state.stage ?? rec.status,
      waitState: rec.frozen ? 'paused' : card?.state.waitState ?? 'none',
      frozen: Boolean(rec.frozen),
      deliveredReceipt: rec.deliveredReceipt ?? null,
      pendingQuestion,
      verifiedFacts: summarizeVerifiedFacts(rec, card),
      missingCriteria: missing,
      canMarkDone,
      updatedAt: Math.max(rec.updatedAt ?? 0, card?.updatedAt ?? 0),
    });
  }

  for (const card of ledger.cards) {
    if (coveredCardIds.has(card.id)) continue;
    if (card.state.waitState === 'canceled') continue;
    const { missing, canMarkDone } = computeMissingCriteria(card);
    summaries.push({
      id: `card:${card.id}`,
      title: card.title,
      sourceLabel: card.state.projectKey || card.adoProject || t('agent.workPanel.awayDigest.board'),
      detail: describeWorkCard(card, ledger.evidences, ledger.actions.some(a => a.todoId === card.id && a.state === 'awaiting_approval')),
      cardId: card.id,
      recordKey: null,
      origin: { rid: card.rid, sourceId: card.mid, rootId: card.mid },
      stage: card.state.stage,
      waitState: card.state.waitState,
      frozen: card.state.waitState === 'paused',
      deliveredReceipt: null,
      pendingQuestion: null,
      verifiedFacts: summarizeVerifiedFacts(null, card),
      missingCriteria: missing,
      canMarkDone,
      updatedAt: card.updatedAt || card.createdAt,
    });
  }

  if (summaries.length === 0) return { kind: 'none' };
  summaries.sort((a, b) => b.updatedAt - a.updatedAt);

  const trimmedQuery = query.trim();
  const terms = extractQueryTerms(trimmedQuery);
  const isVague = !trimmedQuery || VAGUE_QUERY_RE.test(trimmedQuery) || terms.length === 0;

  let matched = summaries;
  if (!isVague) {
    const scored = summaries
      .map((item) => {
        const hay = `${item.title} ${item.sourceLabel} ${item.origin.rid ?? ''} ${item.missingCriteria.join(' ')}`.toLowerCase();
        const hits = terms.filter((term) => hay.includes(term)).length;
        return { item, hits };
      })
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits || b.item.updatedAt - a.item.updatedAt);

    if (scored.length === 0) return { kind: 'none' };
    const topHits = scored[0].hits;
    matched = scored.filter((s) => s.hits === topHits).map((s) => s.item);
  }

  if (matched.length === 1) {
    return { kind: 'matched', summary: matched[0] };
  }

  return {
    kind: 'disambiguate',
    candidates: matched.slice(0, 6).map((item) => ({
      id: item.id,
      title: item.title,
      sourceLabel: item.sourceLabel,
      cardId: item.cardId,
      recordKey: item.recordKey,
      stage: item.stage,
      updatedAt: item.updatedAt,
    })),
  };
}

export interface AwayDigestEntry {
  id: string;
  title: string;
  sourceLabel: string;
  detail: string;
  cardId: string | null;
  recordKey: string | null;
  origin: { rid?: string | null; sourceId?: string | null; rootId?: string | null };
  updatedAt: number;
}

export interface ChangesSinceAwayDigest {
  sinceTs: number;
  needsDecision: AwayDigestEntry[];
  delivered: AwayDigestEntry[];
  waitingExternal: AwayDigestEntry[];
  totalChanged: number;
}

/**
 * Builds the "我离开后，有什么需要我？" summary strictly for changed/actionable
 * commitments, separated into: needsDecision, delivered, and waitingExternal.
 */
export function buildChangesSinceAwayDigest(
  sinceTs: number,
  accountScope = resolveButlerAccountScope(),
): ChangesSinceAwayDigest {
  const empty: ChangesSinceAwayDigest = {
    sinceTs,
    needsDecision: [],
    delivered: [],
    waitingExternal: [],
    totalChanged: 0,
  };
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return empty;

  const ledger = useWorkLedger.getState();
  const records = followupRecords().filter((r) => r.accountScope === guard.scope);
  const coveredCards = new Set<string>();

  const needsDecision: AwayDigestEntry[] = [];
  const delivered: AwayDigestEntry[] = [];
  const waitingExternal: AwayDigestEntry[] = [];

  for (const rec of records) {
    if (rec.status === 'unavailable') continue;
    const key = recordKey(rec);
    const card = findLinkedCardForFollowup(rec, ledger.cards);
    if (card) coveredCards.add(card.id);
    const title = card?.title || rec.sourcePreview || t('agent.workPanel.awayDigest.topic');
    const sourceLabel = roomSource(rec, card);
    const updatedAt = Math.max(rec.updatedAt ?? 0, card?.updatedAt ?? 0);
    const origin = { rid: rec.rid, sourceId: rec.sourceId, rootId: rec.rootId };

    if (rec.question && !rec.question.resolution && !rec.frozen) {
      needsDecision.push({
        id: key,
        title,
        sourceLabel,
        detail: rec.question.text,
        cardId: card?.id ?? null,
        recordKey: key,
        origin,
        updatedAt,
      });
      continue;
    }

    if (rec.status === 'done' && rec.deliveredReceipt && rec.deliveredReceipt.deliveredAt >= sinceTs) {
      delivered.push({
        id: key,
        title,
        sourceLabel,
        detail: rec.deliveredReceipt.text.split('\n')[0].slice(0, 120),
        cardId: card?.id ?? null,
        recordKey: key,
        origin,
        updatedAt: rec.deliveredReceipt.deliveredAt,
      });
      continue;
    }

    if (rec.status !== 'done' && updatedAt >= sinceTs) {
      waitingExternal.push({
        id: key,
        title,
        sourceLabel,
        detail: followupDetail(rec, card),
        cardId: card?.id ?? null,
        recordKey: key,
        origin,
        updatedAt,
      });
    }
  }

  for (const card of ledger.cards) {
    if (coveredCards.has(card.id) || card.state.waitState === 'canceled') continue;
    const updatedAt = card.updatedAt || card.createdAt;
    const sourceLabel = card.state.projectKey || card.adoProject || t('agent.workPanel.awayDigest.board');
    const origin = { rid: card.rid, sourceId: card.mid, rootId: card.mid };
    const pendingApproval = ledger.actions.some(
      (a) => a.todoId === card.id && a.state === 'awaiting_approval',
    );

    if (
      !card.done &&
      (pendingApproval || ['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState))
    ) {
      needsDecision.push({
        id: `card:${card.id}`,
        title: card.title,
        sourceLabel,
        detail: describeWorkCard(card, ledger.evidences, pendingApproval),
        cardId: card.id,
        recordKey: null,
        origin,
        updatedAt,
      });
      continue;
    }

    if (updatedAt < sinceTs) continue;

    if (card.done || card.state.stage === 'done') {
      delivered.push({
        id: `card:${card.id}`,
        title: card.title,
        sourceLabel,
        detail: describeWorkCard(card, ledger.evidences),
        cardId: card.id,
        recordKey: null,
        origin,
        updatedAt: card.doneAt ?? updatedAt,
      });
      continue;
    }

    if (card.state.waitState === 'waiting_external' || card.state.stage === 'verifying') {
      waitingExternal.push({
        id: `card:${card.id}`,
        title: card.title,
        sourceLabel,
        detail: describeWorkCard(card, ledger.evidences),
        cardId: card.id,
        recordKey: null,
        origin,
        updatedAt,
      });
    }
  }

  needsDecision.sort((a, b) => b.updatedAt - a.updatedAt);
  delivered.sort((a, b) => b.updatedAt - a.updatedAt);
  waitingExternal.sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    sinceTs,
    needsDecision,
    delivered,
    waitingExternal,
    totalChanged: needsDecision.length + delivered.length + waitingExternal.length,
  };
}
