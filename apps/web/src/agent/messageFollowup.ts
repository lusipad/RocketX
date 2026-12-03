import { buildMessagePermalink, type RcMessage } from '@rcx/rc-client';
import { t } from '../i18n';
import { siteUrlSync } from '../lib/client';
import { stripQuotePrefix } from '../lib/messageText';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useChat } from '../stores/chat';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import { decideMessageFollowup, isFollowupModelConfigError } from './messageFollowupDecision';
import { readFollowupWorkEvidence, type FollowupWorkEvidence } from './messageFollowupEvidence';
import { MessageFollowupSourceGone, publishMessageFollowupReply, readMessageFollowupRoom } from './messageFollowupRoom';
import { followupRecords, hydrateFollowups, isFollowupStorageChange, readRecord, recordKey, saveFollowup, type FollowupRecord } from './messageFollowupRecords';
import { createWorkAccountGuard } from './workAccountGuard';

const defaults = { read: readMessageFollowupRoom, decide: decideMessageFollowup, publish: publishMessageFollowupReply };
let drivers = defaults;
export function setMessageFollowupDriversForTests(overrides: Partial<typeof defaults>) {
  const previous = drivers;
  drivers = { ...defaults, ...overrides };
  return () => { drivers = previous; };
}

function currentScope(): string | null {
  const auth = useAuth.getState();
  return auth.status === 'authed' && !auth.localMode && !auth.needsReauth && auth.user?._id
    ? resolveButlerAccountScope() : null;
}

const active = new Map<string, { controller: AbortController; promise: Promise<void>; again: boolean }>();
const decisionToasts = new Map<string, string>();
const finished = (r: FollowupRecord) => r.status === 'done' || r.status === 'unavailable';

async function lock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request(key, operation);
  return operation();
}

function isHumanMessage(message: RcMessage): boolean {
  return !message.t && !message.pending && !message.failed && !/^🤖(?:\s|$)/u.test(stripQuotePrefix(message.msg ?? ''));
}

function discussion(room: Awaited<ReturnType<typeof drivers.read>>): RcMessage[] {
  const byId = new Map<string, RcMessage>();
  for (const message of [room.root, ...room.replies, room.source]) {
    if (isHumanMessage(message)) byId.set(message._id, message);
  }
  return [...byId.values()];
}

async function fingerprint(messages: RcMessage[], evidence: FollowupWorkEvidence[], answeredQuestionId?: string, ownerDecisionChoice?: string): Promise<string> {
  // Reply counts and reactions change on our own posts. Only hash context the model reads.
  const content = messages.map(m => [m._id, m.u._id, m.u.name, m.u.username, m.msg, (m.files ?? (m.file ? [m.file] : [])).map(f => f.name)]);
  const snapshot = ownerDecisionChoice
    ? [content, evidence, answeredQuestionId ?? null, ownerDecisionChoice]
    : answeredQuestionId ? [content, evidence, answeredQuestionId] : [content, evidence];
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function dismissDecision(key: string) {
  const id = decisionToasts.get(key);
  if (id) toast.dismiss(id);
  decisionToasts.delete(key);
}

function askOwner(record: FollowupRecord, question: string) {
  const key = recordKey(record);
  dismissDecision(key);
  decisionToasts.set(key, toast.show({
    kind: 'info', message: t('butler.followup.needsDecision', { question }), duration: 0,
    action: { label: t('butler.followup.openThread'), onClick: async () => {
      if (currentScope() !== record.accountScope) return;
      useUI.getState().setModule('messages');
      await useChat.getState().openRoom(record.rid);
      if (currentScope() === record.accountScope && useChat.getState().activeRid === record.rid) {
        await useChat.getState().openThread(record.rootId);
      }
    } },
  }));
}

async function advance(key: string, signal: AbortSignal, retrySetup: boolean) {
  let record = readRecord(key);
  if (!record || finished(record) || record.frozen) return;
  if ((record.retryAt ?? 0) > Date.now() && !(retrySetup && record.status === 'needs_setup')) return;
  const { accountScope } = record;
  if (signal.aborted || currentScope() !== accountScope) return;
  const runtime = useUI.getState();
  if (runtime.aiRuntimeProvider === 'none') {
    if (!runtime.aiRuntimeProbing && record.status !== 'needs_setup') saveFollowup({ ...record, status: 'needs_setup' });
    return;
  }
  const valid = () => {
    if (signal.aborted || currentScope() !== accountScope || useUI.getState().aiRuntimeProvider === 'none') return false;
    const latestRec = readRecord(key);
    return !latestRec?.frozen;
  };
  if (!valid()) return;
  try {
    const room = await drivers.read(record);
    if (!valid()) return;
    const messages = discussion(room);
    const workEvidence = readFollowupWorkEvidence(record);
    const ownerId = useAuth.getState().user!._id;
    let question = record.question;
    const questionId = question?.id;
    const questionIndex = questionId ? room.replies.findIndex(m => m._id === questionId) : -1;
    const ownerReplies = room.replies.filter(m => m.u._id === ownerId && isHumanMessage(m));
    // Earlier versions stored only the question and the fingerprint of the discussion when it was asked.
    // Recover a single out-of-order answer only when removing it reproduces that exact snapshot.
    if (question && !question.priorOwnerReplyIds && questionIndex >= 0 && !record.pending && record.reviewed) {
      const latestOwner = ownerReplies.at(-1);
      if (latestOwner && latestOwner._id !== record.sourceId && room.replies.indexOf(latestOwner) < questionIndex
        && await fingerprint(messages.filter(m => m._id !== latestOwner._id), workEvidence) === record.reviewed) {
        if (!valid()) return;
        question = { ...question, priorOwnerReplyIds: ownerReplies.filter(m => m !== latestOwner).map(m => m._id) };
        record = { ...record, question };
        saveFollowup(record);
      }
    }
    const priorOwnerReplies = question?.priorOwnerReplyIds ? new Set(question.priorOwnerReplyIds) : null;
    const ownerReplyIds = priorOwnerReplies
      ? ownerReplies.filter(m => !priorOwnerReplies.has(m._id)).map(m => m._id)
      : questionIndex < 0 ? [] : room.replies.slice(questionIndex + 1)
        .filter(m => m.u._id === ownerId && isHumanMessage(m)).map(m => m._id);
    const designatedDecider = question?.deciderId || ownerId;
    const externalResolution =
      question?.resolution && question.resolution.answeredBy === designatedDecider
        ? question.resolution
        : undefined;
    const ownerDecisionChoice = externalResolution?.answer;
    const answeredQuestionId = (ownerReplyIds.length || ownerDecisionChoice) ? question?.id : undefined;
    const reviewed = await fingerprint(messages, workEvidence, answeredQuestionId, ownerDecisionChoice);
    if (!valid()) return;
    const pendingId = record.pending?.id;
    if (record.pending && record.pending.reviewed !== reviewed &&
        !room.replies.some(m => m._id === pendingId)) {
      // New facts arrived before a failed delivery could be retried.
      record = { ...record, pending: undefined };
      saveFollowup(record);
    }
    if (!record.pending) {
      if (question) {
        if ((priorOwnerReplies || questionIndex >= 0) && ownerReplyIds.length === 0 && !ownerDecisionChoice) {
          if (record.status !== 'decision') saveFollowup({ ...record, status: 'decision', attempts: 0, retryAt: 0 });
          return;
        }
        dismissDecision(key);
      }
      if (record.reviewed === reviewed) {
        if (record.status === 'retrying' || record.status === 'needs_setup') saveFollowup({ ...record, status: 'following', attempts: 0, retryAt: 0 });
        return;
      }
      const next = await drivers.decide({
        source: room.source,
        messages,
        workEvidence,
        previousQuestion: question?.text,
        ownerReplyIds,
        ownerDecisionChoice,
        ownerId,
      }, signal);
      if (!valid()) return;
      if (next.kind === 'wait' || (next.kind === 'decision' && next.text === record.question?.text)) {
        saveFollowup({ ...record, reviewed, status: 'following', attempts: 0, retryAt: 0 });
        return;
      }
      // Discard an answer to an outdated snapshot. The next pass will inspect the new replies.
      const latest = await fingerprint(discussion(await drivers.read(record)), readFollowupWorkEvidence(record), answeredQuestionId, ownerDecisionChoice);
      if (!valid()) return;
      if (latest !== reviewed) return 'changed';
      const links = [...new Set(next.evidenceIds)].map((id, i) => {
        const url = workEvidence.find(e => e.id === id)?.url ?? buildMessagePermalink(siteUrlSync(), room.room.t, room.room.name ?? '', id);
        return `[${t('butler.followup.evidence', { n: i + 1 })}](${url.replaceAll('(', '%28').replaceAll(')', '%29')})`;
      });
      const label = t(next.kind === 'decision' ? 'butler.followup.question' : 'butler.followup.conclusion');
      const body = next.text.replaceAll('@', '＠');
      const text = [`🤖 ${label} · ${body}`, links.join(' · ')].filter(Boolean).join('\n');
      // A quick answer can sort before this question in Rocket.Chat. Persist the observed IDs before publishing.
      record = { ...record, pending: { id: crypto.randomUUID(), text, reviewed,
        ...(next.kind === 'decision' ? { question: next.text, priorOwnerReplyIds: ownerReplies.map(m => m._id) } : {}) } };
      saveFollowup(record);
    }
    const pending = record.pending!;
    if (!valid()) return;
    await drivers.publish(record, pending.id, pending.text);
    if (!valid()) return;
    if (pending.question) {
      const nextQuestion = {
        id: pending.id,
        text: pending.question,
        priorOwnerReplyIds: pending.priorOwnerReplyIds,
        deciderId: ownerId,
      };
      saveFollowup({ ...record, status: 'decision', question: nextQuestion, reviewed: pending.reviewed, pending: undefined, retryAt: 0, attempts: 0, updatedAt: Date.now() });
      askOwner(record, nextQuestion.text);
    } else {
      saveFollowup({
        ...record,
        status: 'done',
        reviewed: undefined,
        question: undefined,
        pending: undefined,
        deliveredReceipt: {
          messageId: pending.id,
          rid: record.rid,
          rootId: record.rootId,
          deliveredAt: Date.now(),
          text: pending.text,
        },
        retryAt: 0,
        attempts: 0,
        updatedAt: Date.now(),
      });
    }
  } catch (error) {
    if (!valid()) return;
    if (error instanceof MessageFollowupSourceGone) {
      dismissDecision(key);
      saveFollowup({ ...record, status: 'unavailable', pending: undefined, question: undefined });
    } else if (isFollowupModelConfigError(error)) {
      saveFollowup({ ...record, status: 'needs_setup', retryAt: Date.now() + 60_000 });
    } else {
      const attempts = (record.attempts ?? 0) + 1;
      saveFollowup({ ...record, status: 'retrying', attempts, retryAt: Date.now() + Math.min(300_000, 5_000 * 2 ** Math.min(attempts - 1, 6)) });
    }
  }
}

function processRecord(record: FollowupRecord, retrySetup = false): Promise<void> {
  const key = recordKey(record);
  const existing = active.get(key);
  if (existing) {
    existing.again = true;
    return existing.promise;
  }
  const controller = new AbortController();
  const run = async () => {
    let changed: string | undefined;
    do {
      task.again = false;
      changed = await advance(key, controller.signal, retrySetup);
      retrySetup = false;
    } while (!controller.signal.aborted && (task.again || changed === 'changed'));
  };
  const task = { controller, again: false, promise: Promise.resolve() };
  task.promise = lock(key, run).finally(() => {
    if (active.get(key)?.controller === controller) active.delete(key);
  });
  active.set(key, task);
  return task.promise;
}

export async function startMessageFollowup(message: RcMessage): Promise<'started' | 'following' | 'done'> {
  const accountScope = currentScope();
  const chat = useChat.getState();
  const type = chat.subscriptions[message.rid]?.t ?? chat.rooms[message.rid]?.t;
  if (!accountScope || (type !== 'p' && type !== 'c') || !message._id || message.t || message.pending || message.failed || message.rocketxOffline || message.rocketxLanHash) {
    throw new Error(t('butler.followup.invalidSource'));
  }
  const source = { accountScope, rid: message.rid, sourceId: message._id, rootId: message.tmid || message._id };
  const key = recordKey(source);
  const existing = readRecord(key);
  if (existing?.status === 'done') return 'done';
  if (useUI.getState().aiRuntimeProvider === 'none') throw new Error(t('butler.handoff.aiDisabled'));
  if (existing && (existing.status === 'following' || existing.status === 'decision')) return 'following';
  return lock(key, async () => {
    if (accountScope !== currentScope()) throw new Error(t('nav.butlerAccount.switchedCanceled'));
    const prior = readRecord(key);
    if (prior?.status === 'done') return 'done' as const;
    const preview = (message.msg || '').trim().slice(0, 140) || undefined;
    const record: FollowupRecord = prior && prior.status !== 'unavailable'
      ? { ...prior, retryAt: 0, sourcePreview: prior.sourcePreview ?? preview, updatedAt: Date.now() }
      : { ...source, status: 'following', sourcePreview: preview, updatedAt: Date.now() };
    saveFollowup(record);
    void processRecord(record);
    return prior && prior.status !== 'unavailable' ? 'following' as const : 'started' as const;
  });
}

export async function refreshMessageFollowups(): Promise<void> {
  const scope = currentScope();
  for (const record of followupRecords()) {
    if (record.accountScope === scope && !finished(record)) await processRecord(record);
  }
}

/**
 * Explicitly binds a delegated group message to an existing work card on user confirmation
 * so verified ADO builds, GitHub checks, and versioned client retest records on that card
 * feed directly into the original thread delivery without leaking private work cards.
 */
export async function linkFollowupMessageToWorkCard(
  message: Pick<RcMessage, '_id' | 'rid' | 'msg'>,
  cardId: string,
): Promise<void> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const scope = currentScope();
  if (!scope || scope !== guard.scope || !message._id || !message.rid) {
    throw new Error(t('butler.followup.invalidSource'));
  }
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((item) => item.id === cardId);
  if (!card) throw new Error('工作卡片不存在，无法关联群消息。');
  if (card.rid && card.rid !== message.rid) {
    throw new Error('该工作卡片已绑定到其他群聊，不能跨群共享。');
  }

  if (card.state.visibility !== 'room_shared') {
    await ledger.updateCard(cardId, { visibility: 'room_shared' });
    guard.assertCurrent();
  }
  await useWorkLedger.getState().upsertLink({
    todoId: cardId,
    kind: 'message',
    externalId: message._id,
    project: card.state.projectKey,
    repo: null,
    rid: message.rid,
    headSha: null,
    title: (message.msg || card.title).slice(0, 120),
    webUrl: null,
    stateSnapshot: 'followup_bound',
  });

  const key = recordKey({ accountScope: scope, rid: message.rid, sourceId: message._id, rootId: message._id });
  const existingFollowup = readRecord(key);
  if (existingFollowup) {
    saveFollowup({ ...existingFollowup, linkedCardId: cardId, updatedAt: Date.now() });
  }
}

export function startMessageFollowupBridge(): () => void {
  hydrateFollowups(currentScope());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wake = () => {
    if (timer === undefined) timer = setTimeout(() => {
      timer = undefined;
      void refreshMessageFollowups();
    }, 250);
  };
  const unsubscribe = useChat.subscribe((now, prev) => {
    if ((now.connection === 'connected' && prev.connection !== 'connected') ||
        (now.messages !== prev.messages && followupRecords().some(r => !finished(r) && now.messages[r.rid] !== prev.messages[r.rid]))) wake();
  });
  const unsubscribeUi = useUI.subscribe((now, prev) => {
    if (now.aiRuntimeProvider !== 'none' && (now.aiRuntimeProvider !== prev.aiRuntimeProvider ||
        (prev.module === 'settings' && now.module !== 'settings'))) {
      for (const record of followupRecords()) {
        if (record.status === 'needs_setup') void processRecord(record, true);
      }
      wake();
    }
  });
  const unsubscribeLedger = useWorkLedger.subscribe((now, prev) => {
    if ((now.evidences !== prev.evidences || now.links !== prev.links || now.cards !== prev.cards) &&
        followupRecords().some(r => !finished(r))) wake();
  });
  const onStorage = (e: StorageEvent) => {
    if (isFollowupStorageChange(e.key)) hydrateFollowups(currentScope());
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('online', wake);
  const interval = window.setInterval(wake, 30_000);
  wake();
  return () => {
    clearTimeout(timer);
    clearInterval(interval);
    unsubscribe();
    unsubscribeUi();
    unsubscribeLedger();
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('online', wake);
    for (const task of active.values()) task.controller.abort();
    active.clear();
    for (const key of decisionToasts.keys()) dismissDecision(key);
    hydrateFollowups(null);
  };
}
