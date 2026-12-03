import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  BookmarkPlus,
  Bot,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Send,
} from 'lucide-react';
import { refreshMessageFollowups } from '../agent/messageFollowup';
import { recordKey, useAllFollowupRecords } from '../agent/messageFollowupRecords';
import { evaluateCardCompletionGate } from '../agent/workCoordinator';
import {
  answerFollowupDecision,
  extractDecisionQuickOptions,
  freezeDelegatedDelivery,
  resumeDelegatedDelivery,
} from '../agent/workDelegationContinuity';
import {
  applyWorkMethodChoice,
  proposeWorkMethodFromCorrection,
} from '../agent/workMethods';
import { useI18n } from '../i18n';
import type { NativeWorkCard } from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { useChat } from '../stores/chat';
import { useRoutines } from '../stores/routines';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

export interface WorkPortalContinuitySectionProps {
  card: NativeWorkCard;
  onClosePortal?: () => void;
}

export default function WorkPortalContinuitySection({
  card,
}: WorkPortalContinuitySectionProps) {
  const { t } = useI18n();
  const followupList = useAllFollowupRecords();
  const links = useWorkLedger((s) => s.links);
  const evidences = useWorkLedger((s) => s.evidences);
  const sessions = useWorkLedger((s) => s.sessions);
  const routines = useRoutines((s) => s.routines);
  const currentUserId = useAuth((s) => s.user?._id ?? '');

  const [answerDraft, setAnswerDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [dismissedMethodOnce, setDismissedMethodOnce] = useState(false);
  const [customMethodNote, setCustomMethodNote] = useState('');

  const linkedFollowup = useMemo(() => {
    const direct = followupList.find((r) => r.linkedCardId === card.id);
    if (direct) return direct;
    if (card.rid && card.mid) {
      const byOrigin = followupList.find((r) => r.rid === card.rid && r.sourceId === card.mid);
      if (byOrigin) return byOrigin;
    }
    const msgLinks = links.filter((l) => l.todoId === card.id && l.kind === 'message' && l.rid);
    for (const link of msgLinks) {
      const matched = followupList.find(
        (r) => r.rid === link.rid && r.sourceId === link.externalId,
      );
      if (matched) return matched;
    }
    return null;
  }, [followupList, links, card.id, card.rid, card.mid]);

  const savedMethod = useMemo(
    () => routines.find((r) => r.workTemplate?.sourceWorkId === card.id) ?? null,
    [routines, card.id],
  );

  const canProposeMethod = useMemo(() => {
    if (!card.done || card.state.acceptance.length === 0) return false;
    return evaluateCardCompletionGate(card, evidences).canMarkDone;
  }, [card, evidences]);

  const proposal = useMemo(() => {
    if (!canProposeMethod || savedMethod || dismissedMethodOnce) return null;
    return proposeWorkMethodFromCorrection({
      card,
      evidences,
      correctionNote: customMethodNote || null,
    });
  }, [canProposeMethod, savedMethod, dismissedMethodOnce, card, evidences, customMethodNote]);

  if (!linkedFollowup && !proposal && !savedMethod) return null;

  const openOriginThread = async () => {
    if (!linkedFollowup) return;
    useUI.getState().setModule('messages');
    await useChat.getState().openRoom(linkedFollowup.rid);
    if (useChat.getState().activeRid === linkedFollowup.rid) {
      await useChat.getState().openThread(linkedFollowup.rootId);
    }
  };

  const handlePanelAnswer = async (choice: string) => {
    if (!linkedFollowup || busy || !choice.trim()) return;
    setBusy(true);
    try {
      const key = recordKey(linkedFollowup);
      const res = answerFollowupDecision({
        key,
        answer: choice,
        actorId: currentUserId || 'local-user',
        channel: 'panel',
      });
      if (!res.ok) {
        if (res.reason === 'unauthorized_decider') {
          toast.error(t('agent.workPanel.inlineFollowup.onlyDeciderToast'));
        }
        return;
      }
      setAnswerDraft('');
      await refreshMessageFollowups();
      toast.success(t('agent.workPanel.awayDigest.answeredToast', { answer: choice }));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitPanelAnswer = (e: FormEvent) => {
    e.preventDefault();
    void handlePanelAnswer(answerDraft);
  };

  const handleToggleFreeze = async () => {
    if (!linkedFollowup || busy) return;
    setBusy(true);
    try {
      const key = recordKey(linkedFollowup);
      if (linkedFollowup.frozen) {
        resumeDelegatedDelivery(key);
        await refreshMessageFollowups();
        toast.success(t('agent.workPanel.inlineFollowup.resumedToast'));
      } else {
        const res = await freezeDelegatedDelivery({
          key,
          cardId: card.id,
          reason: t('agent.workPanel.inlineFollowup.userPausedReason'),
          channel: 'panel',
        });
        if (res.status === 'already_delivered') {
          toast.info(t('agent.workPanel.inlineFollowup.alreadyDeliveredToast'));
        } else if (res.status === 'frozen') {
          toast.info(t('agent.workPanel.inlineFollowup.frozenToast'));
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTrialMethod = () => {
    if (!proposal || busy) return;
    setBusy(true);
    try {
      const wsRoot =
        sessions.find((s) => s.todoId === card.id && s.workspaceRoot)?.workspaceRoot ??
        links.find(
          (l) => l.todoId === card.id && l.kind === 'kanban_card' && l.stateSnapshot === 'workspace',
        )?.repo ??
        '';
      applyWorkMethodChoice({
        scope: 'trial',
        workId: card.id,
        draft: proposal.draft,
        workspaceRoot: wsRoot,
      });
      toast.success(t('agent.methodReuse.savedSuccess'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const question = linkedFollowup?.question;
  const resolution = question?.resolution;
  const quickOptions =
    question && !resolution ? extractDecisionQuickOptions(question.text) : [];
  const canDecide =
    !question?.deciderId || Boolean(currentUserId && question.deciderId === currentUserId);

  return (
    <div className="space-y-2">
      {linkedFollowup && (
        <section
          data-testid="portal-room-delegation-strip"
          aria-label={t('agent.workPanel.portalContinuity.roomStripAria')}
          className="space-y-1.5 rounded-lg border border-line bg-surface-2/80 px-3 py-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Bot
                size={13}
                className={linkedFollowup.frozen ? 'text-warning' : 'text-primary'}
                aria-hidden="true"
              />
              <span className="font-medium text-ink">
                {linkedFollowup.frozen
                  ? t('agent.workPanel.inlineFollowup.statusFrozen')
                  : t(`chat.message.butlerFollowupStatus.${linkedFollowup.status}`)}
              </span>
              <span className="truncate text-ink-3">· {linkedFollowup.rid}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {linkedFollowup.status !== 'done' && linkedFollowup.status !== 'unavailable' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleToggleFreeze()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
                >
                  {linkedFollowup.frozen ? (
                    <PlayCircle size={11} aria-hidden="true" />
                  ) : (
                    <PauseCircle size={11} aria-hidden="true" />
                  )}
                  <span>
                    {linkedFollowup.frozen
                      ? t('agent.workPanel.inlineFollowup.resumeBtn')
                      : t('agent.workPanel.inlineFollowup.pauseBtn')}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void openOriginThread()}
                className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
              >
                <span>{t('agent.workPanel.awayDigest.openOriginBtn')}</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            </div>
          </div>

          {linkedFollowup.deliveredReceipt && (
            <p className="truncate text-xs text-emerald-600 dark:text-emerald-400">
              {linkedFollowup.deliveredReceipt.text.split('\n')[0]}
            </p>
          )}

          {question && (
            <div className="border-t border-line-soft pt-1.5">
              {resolution ? (
                <span className="inline-flex items-center gap-1 text-xs text-ink-3">
                  <CheckCircle2 size={12} className="text-emerald-500" aria-hidden="true" />
                  <span>
                    {t('agent.workPanel.inlineFollowup.resolvedLabel', {
                      answer: resolution.answer,
                    })}
                  </span>
                </span>
              ) : (
                <div className="space-y-1.5">
                  <p className="font-medium text-ink">{question.text}</p>
                  {canDecide && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {quickOptions.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={busy}
                          onClick={() => void handlePanelAnswer(opt)}
                          className="inline-flex h-6 items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-white disabled:opacity-50"
                        >
                          {opt}
                        </button>
                      ))}
                      <form
                        onSubmit={handleSubmitPanelAnswer}
                        className="flex min-w-[150px] flex-1 items-center gap-1"
                      >
                        <input
                          type="text"
                          value={answerDraft}
                          onChange={(e) => setAnswerDraft(e.target.value)}
                          placeholder={t('agent.workPanel.inlineFollowup.answerPlaceholder')}
                          aria-label={t('agent.workPanel.inlineFollowup.answerPlaceholder')}
                          className="h-6 min-w-0 flex-1 rounded border border-line bg-surface-3 px-2 text-xs text-ink outline-none focus:border-primary"
                        />
                        <button
                          type="submit"
                          disabled={busy || !answerDraft.trim()}
                          aria-label={t('common.confirm')}
                          className="inline-flex h-6 items-center justify-center rounded bg-primary px-2 text-white disabled:opacity-45"
                        >
                          <Send size={10} aria-hidden="true" />
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {savedMethod ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/6 px-3 py-1.5 text-xs text-ink-2">
          <CheckCircle2 size={12} className="shrink-0 text-emerald-500" aria-hidden="true" />
          <span className="truncate">
            {t('agent.workPanel.portalContinuity.savedMethodHint', { name: savedMethod.name })}
          </span>
        </div>
      ) : proposal ? (
        <section
          data-testid="portal-method-proposal-card"
          aria-label={t('agent.workPanel.portalContinuity.methodProposalAria')}
          className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <BookmarkPlus size={13} className="text-primary" aria-hidden="true" />
            <strong className="text-ink">
              {t('agent.workPanel.portalContinuity.methodProposalTitle')}
            </strong>
            {proposal.projectKey && (
              <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs text-ink-2">
                {proposal.projectKey}
              </span>
            )}
            {proposal.roomId && (
              <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs text-ink-2">
                {t('agent.methodReuse.roomBoundBadge')}
              </span>
            )}
            <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs text-ink-3">
              {t('agent.workPanel.portalContinuity.readAndReportScopeBadge')}
            </span>
          </div>
          <p className="leading-relaxed text-ink-2">{proposal.summarySentence}</p>
          <input
            type="text"
            value={customMethodNote}
            onChange={(e) => setCustomMethodNote(e.target.value)}
            placeholder={t('agent.workPanel.portalContinuity.editMethodNotePlaceholder')}
            aria-label={t('agent.workPanel.portalContinuity.editMethodNotePlaceholder')}
            className="h-7 w-full rounded border border-line bg-surface-3 px-2.5 text-xs text-ink outline-none focus:border-primary"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveTrialMethod}
              className="inline-flex h-7 items-center rounded-lg bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
            >
              {t('agent.methodReuse.tryNextBtn')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDismissedMethodOnce(true);
                toast.info(t('agent.methodReuse.toastOnlyOnce'));
              }}
              className="inline-flex h-7 items-center rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              {t('agent.methodReuse.onlyThisTimeBtn')}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
