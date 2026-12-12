import { t } from '../i18n';
import { containsAnySecret } from '../lib/botLookAround';
import { pendingDecisionFromTurn } from '../lib/workConversationQuestions';
import { acpLocalSessionMessages, type NativeWorkCard, type NativeWorkEvidence, type NativeWorkSessionRecord } from '../platform/desktopCommands';
import { useAcpAgents, type AcpManagedSessionState } from '../stores/acpAgents';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { captureWorkLedgerAccount, useWorkLedger } from '../stores/workLedger';
import { matchesAcpWorkSession } from './sessionAdapter';
import { evaluateCardCompletionGate } from './workCoordinator';

type ConversationSource =
  | { kind: 'live'; session: AcpManagedSessionState; record?: NativeWorkSessionRecord }
  | { kind: 'history'; record: NativeWorkSessionRecord; provider: string; messages: Awaited<ReturnType<typeof acpLocalSessionMessages>> }
  | { kind: 'ambiguous'; sessions: { sessionKey: string; title: string | null; runtime?: string }[] }
  | { kind: 'unavailable'; message: string };

/** Resolve the original conversation by binding, never by a similar title. */
export async function readBoundWorkConversation(
  todoId: string, accountScope: string, sessionKey: string | undefined, limit: number,
  readHistory = acpLocalSessionMessages,
): Promise<ConversationSource> {
  const assertAccount = captureWorkLedgerAccount();
  const missing = (): ConversationSource => ({ kind: 'unavailable', message: t('agent.hostTools.acpSessionMissing', { sessionKey: sessionKey || todoId }) });
  const state = useWorkLedger.getState();
  if (resolveButlerAccountScope() !== accountScope || !state.cards.some((card) => card.id === todoId)) return missing();
  const keyedRecord = sessionKey && state.sessions.find((s) => s.id === sessionKey);
  const live = Object.values(useAcpAgents.getState().sessions).filter((s) => s.linkedTodoId === todoId
    && (!s.accountScope || s.accountScope === accountScope) && (!sessionKey || s.sessionKey === sessionKey || keyedRecord));
  const records = state.sessions.filter((s) => s.todoId === todoId && (!s.accountScope || s.accountScope === accountScope)
    && (!sessionKey || s.id === sessionKey || (!keyedRecord && live.some((item) => matchesAcpWorkSession(s, item, accountScope)))));
  if (records.length === 0) {
    if (keyedRecord || !live.length) return missing();
    if (live.length > 1) return { kind: 'ambiguous', sessions: live.map((s) => ({ sessionKey: s.sessionKey, title: s.title ?? null })) };
    return { kind: 'live', session: live[0] };
  }
  const { parseWorkSessionProviderMeta, workSessionImportIdentity } = await import('./superAgentBridge');
  assertAccount();
  const distinct = new Map(records.map((s) => [workSessionImportIdentity(s, accountScope), s]));
  if (distinct.size > 1) return { kind: 'ambiguous', sessions: [...distinct.values()].map((s) => ({ sessionKey: s.id, title: s.title, runtime: s.runtime })) };
  const record = records[0];
  const identity = workSessionImportIdentity(record, accountScope);
  const bindingCurrent = () => {
    assertAccount();
    const current = useWorkLedger.getState();
    const related = current.sessions.filter((s) => s.todoId === todoId && (!s.accountScope || s.accountScope === accountScope));
    return resolveButlerAccountScope() === accountScope && current.cards.some((c) => c.id === todoId)
      && related.some((s) => s.id === record.id && workSessionImportIdentity(s, accountScope) === identity
        && s.lastTurnId === record.lastTurnId && s.lastEventSeq === record.lastEventSeq
        && parseWorkSessionProviderMeta(s).stepCount === parseWorkSessionProviderMeta(record).stepCount)
      && (sessionKey || related.every((s) => workSessionImportIdentity(s, accountScope) === identity));
  };
  if (!bindingCurrent()) return missing();
  const currentLive = () => Object.values(useAcpAgents.getState().sessions).find((s) => s.linkedTodoId === todoId
    && (!sessionKey || keyedRecord || s.sessionKey === sessionKey) && matchesAcpWorkSession(record, s, accountScope)
    && record.runtime === 'acp' && s.connectionReady && !['stopped', 'error', 'connecting'].includes(s.status)
    && (s.messages.length || s.pendingPermissions?.length));
  let managed = currentLive();
  if (managed) return { kind: 'live', record, session: managed };
  const { provider } = parseWorkSessionProviderMeta(record);
  if (!['antigravity', 'codex', 'claude', 'pi'].includes(provider)) {
    return { kind: 'unavailable', message: t('agent.hostTools.acpHistoryUnsupported', { provider }) };
  }
  const history = await readHistory({ provider, sessionId: record.nativeSessionId, sourceScope: record.sourceScope, limit });
  if (!bindingCurrent()) return missing();
  managed = currentLive();
  if (managed) return { kind: 'live', record, session: managed };
  return { kind: 'history', record, provider, messages: history.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim()).slice(-limit) };
}

export interface WorkPatrolFacts {
  decision: { sessionId: string; question: string; reason?: string } | null;
  acceptance: Array<{ criterion: string; status: 'passed' | 'failed' | 'missing'; evidenceId: string | null }>;
  historyStatus: 'read' | 'unavailable' | 'ambiguous';
}

export function acceptanceFacts(card: NativeWorkCard, evidences: NativeWorkEvidence[]): WorkPatrolFacts['acceptance'] {
  const passed = evaluateCardCompletionGate(card, evidences).validEvidences;
  const failed = evidences.filter((e) => e.todoId === card.id && !e.passed && !e.stale && ['test_run', 'ci_build', 'diff_check'].includes(e.kind)
    && e.requirementsVersion === (card.state.requirementsVersion ?? 0) && e.contentVersion === (card.state.contentVersion ?? 0));
  const ordered = [...passed, ...failed].sort((a, b) => b.verifiedAt - a.verifiedAt || Number(b.passed) - Number(a.passed));
  return card.state.acceptance.map((criterion) => {
    const latest = ordered.find((e) => e.criterionIds?.includes(criterion) && (e.kind !== 'manual_ack' || e.acceptanceScope?.includes(criterion)));
    return { criterion, status: latest ? latest.passed ? 'passed' : 'failed' : 'missing', evidenceId: latest?.id ?? null };
  });
}

export async function readWorkPatrolFacts(
  todoId: string, accountScope: string, readHistory = acpLocalSessionMessages,
): Promise<WorkPatrolFacts | null> {
  if (resolveButlerAccountScope() !== accountScope) return null;
  const assertAccount = captureWorkLedgerAccount();
  const initial = useWorkLedger.getState().cards.find((c) => c.id === todoId);
  if (!initial) return null;
  const source = await readBoundWorkConversation(todoId, accountScope, undefined, 1, readHistory)
    .catch(() => ({ kind: 'unavailable' } as const));
  try { assertAccount(); } catch { return null; }
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((c) => c.id === todoId);
  if (!card || resolveButlerAccountScope() !== accountScope || card.state.requirementsVersion !== initial.state.requirementsVersion
    || card.state.contentVersion !== initial.state.contentVersion) return null;
  const turn = source.kind === 'history' ? source.messages.at(-1) : source.kind === 'live' ? source.session.messages.at(-1) : undefined;
  const record = source.kind === 'history' || source.kind === 'live' ? source.record : undefined;
  const managed = source.kind === 'live' ? source.session : record?.runtime === 'acp'
    ? Object.values(useAcpAgents.getState().sessions).find((s) => s.connectionReady && s.linkedTodoId === todoId && matchesAcpWorkSession(record, s, accountScope)) : undefined;
  const permission = managed?.connectionReady && ['running', 'waiting_approval'].includes(managed.status)
    ? managed.pendingPermissions?.find((request) => request.sessionId === managed.acpSessionId && request.toolCall.title?.trim())
    : undefined;
  const active = managed?.connectionReady ? managed.status === 'running' : ledger.sessions.some((s) =>
    s.todoId === todoId && (!s.accountScope || s.accountScope === accountScope) && s.runtimeStatus === 'running');
  const inspectable = !card.done && card.state.stage !== 'done' && !['paused', 'canceled'].includes(card.state.waitState);
  let decision: WorkPatrolFacts['decision'] = null;
  if (inspectable && record) {
    const title = permission?.toolCall.title?.trim();
    if (title && !containsAnySecret(title)) {
      decision = { sessionId: record.id, question: t('agent.workPatrol.approveOriginalPermission', { operation: title.slice(0, 180) }) };
    } else if (!active && turn && !containsAnySecret(turn.text) && (['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState)
      || (card.state.waitState === 'none' && ['in_progress', 'verifying'].includes(card.state.stage)))) {
      const ask = pendingDecisionFromTurn(turn);
      if (ask) decision = { sessionId: record.id, ...ask };
    }
  }
  return {
    decision,
    acceptance: acceptanceFacts(card, ledger.evidences),
    historyStatus: turn || permission ? 'read' : source.kind === 'ambiguous' ? 'ambiguous' : 'unavailable',
  };
}
