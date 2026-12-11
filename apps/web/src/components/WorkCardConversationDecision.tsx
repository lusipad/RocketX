import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useI18n } from '../i18n';
import { questionsFromTurn, type ConversationTurn } from '../lib/workConversationQuestions';
import { acpLocalSessionMessages, type NativeWorkSessionRecord } from '../platform/desktopCommands';
import { resolveButlerAccountScope } from '../stores/butlerMemory';

export default function WorkCardConversationDecision({ session, provider, label, accountScope, permission, waitReason, lastLiveTurn, busy, onOpen }: {
  session: NativeWorkSessionRecord; provider: string; label: string; accountScope: string;
  permission?: string; waitReason?: string; lastLiveTurn?: ConversationTurn; busy: boolean; onOpen: () => void;
}) {
  const { t } = useI18n();
  const [historyQuestions, setHistoryQuestions] = useState('');
  useEffect(() => {
    let current = true;
    setHistoryQuestions('');
    if (!permission && !lastLiveTurn && provider === 'antigravity' && (!session.accountScope || session.accountScope === accountScope)) {
      void acpLocalSessionMessages({ provider, sessionId: session.nativeSessionId, sourceScope: session.sourceScope, limit: 1 })
        .then((messages) => { if (current && resolveButlerAccountScope() === accountScope) setHistoryQuestions(questionsFromTurn(messages.at(-1))); })
        .catch(() => { if (current) setHistoryQuestions(''); });
    }
    return () => { current = false; };
  }, [accountScope, provider, session.accountScope, session.nativeSessionId, session.sourceScope, lastLiveTurn, permission]);
  const questions = !permission && (lastLiveTurn ? questionsFromTurn(lastLiveTurn) : historyQuestions);
  const heading = t(questions ? 'agent.portal.conversationDecisionHeading' : 'agent.portal.externalApprovalHeading');
  return <section aria-label={heading} className="rounded-xl border border-warning/30 bg-warning/5 p-4">
    <h4 className="font-semibold text-warning">{heading}</h4>
    <p className="mt-1 whitespace-pre-wrap break-words text-ink">{permission || questions || waitReason || t('agent.portal.externalApprovalMissing')}</p>
    {session.controlMode === 'readonly' && <p className="mt-1 text-xs text-ink-3">{t('agent.portal.readonlyWithReasonNote')}</p>}
    <button type="button" disabled={busy} onClick={onOpen}
      className="mt-3 inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-primary px-3 py-1 text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50">
      {busy ? t('agent.portal.openingBtn') : session.controlMode === 'readonly' ? t('agent.portal.viewConversationBtn')
        : t(questions ? 'agent.portal.conversationDecisionOpen' : 'agent.portal.externalApprovalOpen', { label })}
      <ArrowUpRight size={14} />
    </button>
  </section>;
}
