import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  PauseCircle,
  Sparkles,
} from 'lucide-react';
import { refreshMessageFollowups } from '../agent/messageFollowup';
import { useAllFollowupRecords } from '../agent/messageFollowupRecords';
import {
  answerFollowupDecision,
  buildChangesSinceAwayDigest,
  extractDecisionQuickOptions,
  freezeDelegatedDelivery,
  type AwayDigestEntry,
} from '../agent/workDelegationContinuity';
import { useI18n } from '../i18n';
import { useAuth } from '../stores/auth';
import { useChat } from '../stores/chat';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';

const DEFAULT_LOOKBACK_MS = 24 * 3_600_000;

export default function ButlerAwayDigestCard() {
  const { t } = useI18n();
  const followupList = useAllFollowupRecords();
  const cards = useWorkLedger((s) => s.cards);
  const evidences = useWorkLedger((s) => s.evidences);
  const actions = useWorkLedger((s) => s.actions);
  const currentUserId = useAuth((s) => s.user?._id ?? '');
  const [busyId, setBusyId] = useState<string | null>(null);

  const digest = useMemo(() => {
    void followupList;
    void cards;
    void evidences;
    void actions;
    return buildChangesSinceAwayDigest(Date.now() - DEFAULT_LOOKBACK_MS);
  }, [followupList, cards, evidences, actions]);

  if (digest.totalChanged === 0) return null;

  const openEntryOrigin = async (entry: AwayDigestEntry) => {
    if (entry.origin.rid) {
      useUI.getState().setModule('messages');
      await useChat.getState().openRoom(entry.origin.rid);
      if (entry.origin.rootId && useChat.getState().activeRid === entry.origin.rid) {
        await useChat.getState().openThread(entry.origin.rootId);
      }
      return;
    }
    if (entry.cardId) {
      useWorkPanelView.getState().setActiveSurface('my-work');
      useWorkPanelView.getState().setFocusWorkId(entry.cardId);
      useUI.getState().openWorkPanel(entry.cardId);
    }
  };

  const handleQuickAnswer = async (entry: AwayDigestEntry, choice: string) => {
    if (!entry.recordKey || busyId) return;
    setBusyId(entry.id);
    try {
      const res = answerFollowupDecision({
        key: entry.recordKey,
        answer: choice,
        actorId: currentUserId || 'local-user',
        channel: 'dm',
      });
      if (!res.ok) {
        if (res.reason === 'unauthorized_decider') {
          toast.error(t('agent.workPanel.inlineFollowup.onlyDeciderToast'));
        }
        return;
      }
      await refreshMessageFollowups();
      toast.success(t('agent.workPanel.awayDigest.answeredToast', { answer: choice }));
    } finally {
      setBusyId(null);
    }
  };

  const handleFreeze = async (entry: AwayDigestEntry) => {
    if (!entry.recordKey || busyId) return;
    setBusyId(entry.id);
    try {
      const res = await freezeDelegatedDelivery({
        key: entry.recordKey,
        cardId: entry.cardId ?? undefined,
        reason: t('agent.workPanel.inlineFollowup.userPausedReason'),
        channel: 'dm',
      });
      if (res.status === 'already_delivered') {
        toast.info(t('agent.workPanel.inlineFollowup.alreadyDeliveredToast'));
      } else if (res.status === 'frozen') {
        toast.info(t('agent.workPanel.inlineFollowup.frozenToast'));
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      data-testid="butler-away-digest-card"
      aria-label={t('agent.workPanel.awayDigest.regionAria')}
      className="mx-auto mb-4 w-full max-w-2xl space-y-2.5 rounded-xl border border-line bg-surface-2/90 p-3.5 text-left text-xs shadow-raise"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-ink">
          <Sparkles size={14} className="text-primary" aria-hidden="true" />
          <span>{t('agent.workPanel.awayDigest.heading')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {digest.needsDecision.length > 0 && (
            <span className="rounded-full bg-warning/15 px-2 py-0.5 font-medium text-warning">
              {t('agent.workPanel.awayDigest.badgeDecision', { count: digest.needsDecision.length })}
            </span>
          )}
          {digest.delivered.length > 0 && (
            <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
              {t('agent.workPanel.awayDigest.badgeDelivered', { count: digest.delivered.length })}
            </span>
          )}
          {digest.waitingExternal.length > 0 && (
            <span className="rounded-full bg-fill-2 px-2 py-0.5 font-medium text-ink-2">
              {t('agent.workPanel.awayDigest.badgeWaiting', { count: digest.waitingExternal.length })}
            </span>
          )}
        </div>
      </div>

      {digest.needsDecision.slice(0, 3).map((entry) => {
        const quickOpts = entry.recordKey ? extractDecisionQuickOptions(entry.detail) : [];
        const isBusy = busyId === entry.id;
        return (
          <div
            key={entry.id}
            className="space-y-1.5 rounded-lg border border-warning/30 bg-warning/6 px-3 py-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <AlertCircle size={12} className="shrink-0 text-warning" aria-hidden="true" />
                  <span className="truncate font-medium text-ink">{entry.title}</span>
                  <span className="shrink-0 text-xs text-ink-3">· {entry.sourceLabel}</span>
                </div>
                <p className="mt-0.5 text-ink-2">{entry.detail}</p>
              </div>
              <button
                type="button"
                onClick={() => void openEntryOrigin(entry)}
                className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-primary hover:underline"
              >
                <span>{t('agent.workPanel.awayDigest.openOriginBtn')}</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            </div>
            {(quickOpts.length > 0 || entry.recordKey) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {quickOpts.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleQuickAnswer(entry, opt)}
                    className="inline-flex h-6 items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-white disabled:opacity-50"
                  >
                    {opt}
                  </button>
                ))}
                {entry.recordKey && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleFreeze(entry)}
                    className="ml-auto inline-flex h-6 items-center gap-1 rounded px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
                  >
                    <PauseCircle size={11} aria-hidden="true" />
                    <span>{t('agent.workPanel.inlineFollowup.pauseBtn')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}

      {digest.delivered.slice(0, 2).map((entry) => (
        <div
          key={entry.id}
          className="flex items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-3/70 px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CheckCircle2 size={13} className="shrink-0 text-emerald-500" aria-hidden="true" />
            <span className="truncate font-medium text-ink">{entry.title}</span>
            <span className="truncate text-ink-3">· {entry.detail}</span>
          </div>
          <button
            type="button"
            onClick={() => void openEntryOrigin(entry)}
            className="inline-flex shrink-0 items-center gap-0.5 text-xs text-primary hover:underline"
          >
            <span>{t('agent.workPanel.awayDigest.openOriginBtn')}</span>
            <ArrowUpRight size={11} aria-hidden="true" />
          </button>
        </div>
      ))}

      {digest.waitingExternal.slice(0, 2).map((entry) => (
        <div
          key={entry.id}
          className="flex items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-3/50 px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Clock size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
            <span className="truncate font-medium text-ink-2">{entry.title}</span>
            <span className="truncate text-ink-3">· {entry.detail}</span>
          </div>
          <button
            type="button"
            onClick={() => void openEntryOrigin(entry)}
            className="inline-flex shrink-0 items-center gap-0.5 text-xs text-primary hover:underline"
          >
            <span>{t('agent.workPanel.awayDigest.openOriginBtn')}</span>
            <ArrowUpRight size={11} aria-hidden="true" />
          </button>
        </div>
      ))}
    </section>
  );
}
