import { useMemo, useState } from 'react';
import { AlertCircle, Bot, CheckCircle2, ExternalLink, Play, Sparkles, X, Zap } from 'lucide-react';
import { evaluateCardCompletionGate } from '../agent/workCoordinator';
import {
  dispatchPreparedWorkBrief,
  evaluateAndAutoDispatchPreparedBrief,
  type AutoDispatchIneligibleReason,
} from '../agent/workIntelligenceRuntime';
import { manualTransitionWorkCard } from '../agent/workPanelTracker';
import { useI18n, type MessageKey } from '../i18n';
import type { NativeWorkCard } from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';
import WorkPortalContinuitySection from './WorkPortalContinuitySection';

const INELIGIBLE_REASON_KEYS: Record<AutoDispatchIneligibleReason, MessageKey> = {
  account_switched: 'nav.butlerAccount.switchedCanceled',
  no_card: 'agent.workPanel.draft.autoBlockedGeneric',
  card_done: 'agent.workPanel.draft.autoBlockedGeneric',
  not_autonomous: 'agent.workPanel.draft.autoBlockedGeneric',
  no_brief: 'agent.workPanel.draft.autoBlockedGeneric',
  already_dispatched: 'agent.workPanel.draft.autoBlockedAlreadyRunning',
  paused_or_locked: 'agent.workPanel.draft.autoBlockedPausedOrLocked',
  already_running: 'agent.workPanel.draft.autoBlockedAlreadyRunning',
  review_needed: 'agent.workPanel.draft.autoBlockedReviewNeeded',
  budget_exhausted: 'agent.workPanel.draft.autoBlockedBudgetExhausted',
  consecutive_failures: 'agent.workPanel.draft.autoBlockedConsecutiveFailures',
  not_desktop: 'agent.workPanel.draft.autoBlockedNeedDesktop',
  no_workspace: 'agent.workPanel.draft.autoBlockedNeedWorkspace',
  native_host_work: 'agent.workPanel.draft.autoBlockedNativeHost',
  worker_unavailable: 'agent.workPanel.draft.autoBlockedWorkerUnavailable',
};

export interface WorkPreparedDraftBannerProps {
  card: NativeWorkCard;
}

export default function WorkPreparedDraftBanner({ card }: WorkPreparedDraftBannerProps) {
  const { t } = useI18n();
  const brief = useWorkPanelView((state) => state.preparedBriefs[card.id]);
  const completionNote = useWorkPanelView((state) => state.cardCompletionNotes[card.id]);
  const dismissPreparedBrief = useWorkPanelView((state) => state.dismissPreparedBrief);
  const evidences = useWorkLedger((state) => state.evidences);
  const [dispatching, setDispatching] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [togglingAutonomy, setTogglingAutonomy] = useState(false);

  const missingCriteria = useMemo(() => {
    if (card.done || card.state.acceptance.length === 0) return [];
    const gate = evaluateCardCompletionGate(card, evidences);
    if (gate.canMarkDone) return [];
    return card.state.acceptance.filter(
      (criterion) =>
        !gate.validEvidences.some(
          (ev) =>
            ev.criterionIds?.includes(criterion) &&
            (ev.kind !== 'manual_ack' || ev.acceptanceScope?.includes(criterion)),
        ),
    );
  }, [card, evidences]);

  const activeBrief =
    brief &&
    !brief.dismissedAt &&
    !card.done &&
    !(card.state.stage === 'verifying' && (brief.dispatchedAt || brief.anomaly === 'kickoff'))
      ? brief
      : null;
  const showCompletionBasis =
    Boolean(completionNote) && !card.done && card.state.stage === 'verifying';
  const showAcceptanceGap =
    !card.done && missingCriteria.length > 0 && (showCompletionBasis || card.state.stage === 'verifying');
  const isAutonomous = card.state.autonomyMode === 'autonomous';
  const showDoneMethodCheck = card.done && card.state.acceptance.length > 0;
  const hasLinkedMessage = useWorkLedger((state) =>
    Boolean(
      (card.rid && card.mid) ||
        state.links.some((l) => l.todoId === card.id && l.kind === 'message'),
    ),
  );

  if (
    !activeBrief &&
    !showCompletionBasis &&
    !showAcceptanceGap &&
    !showDoneMethodCheck &&
    !hasLinkedMessage
  ) {
    return null;
  }

  const handleDispatch = async () => {
    if (!activeBrief || dispatching) return;
    setDispatching(true);
    try {
      const res = await dispatchPreparedWorkBrief(card, activeBrief);
      toast.success(
        res.branch
          ? t('agent.workPanel.draft.toastWorktreeStarted', { branch: res.branch })
          : t('agent.workPanel.draft.toastDispatched'),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setDispatching(false);
    }
  };

  const handleToggleAutonomy = async () => {
    if (togglingAutonomy) return;
    setTogglingAutonomy(true);
    try {
      const nextMode: 'confirm' | 'autonomous' = isAutonomous ? 'confirm' : 'autonomous';
      const patch =
        nextMode === 'autonomous' && (card.state.requirementsVersion ?? 0) === 0
          ? {
              enroll: true,
              autonomyMode: nextMode,
              goal: card.state.goal?.trim() || card.title,
              acceptance:
                card.state.acceptance.length > 0
                  ? card.state.acceptance
                  : [t('agent.superAgent.defaultAcceptance')],
            }
          : { autonomyMode: nextMode };
      await useWorkLedger.getState().updateCard(card.id, patch);

      if (nextMode === 'autonomous' && activeBrief && !activeBrief.dispatchedAt) {
        const evalRes = await evaluateAndAutoDispatchPreparedBrief(card.id);
        if (evalRes.status === 'dispatched') {
          toast.success(evalRes.result.branch
            ? t('agent.workPanel.draft.toastAutoEnabledAndStarted', { branch: evalRes.result.branch })
            : t('agent.workPanel.draft.toastAutoEnabledInSession'));
        } else {
          toast.info(
            t('agent.workPanel.draft.toastAutoEnabledPending', {
              reason: t(INELIGIBLE_REASON_KEYS[evalRes.reason]),
            }),
          );
        }
      } else {
        toast.success(t('agent.portal.toastUpdatedAutonomy'));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setTogglingAutonomy(false);
    }
  };

  const handleConfirmDone = async () => {
    if (completing) return;
    setCompleting(true);
    try {
      await manualTransitionWorkCard(card.id, 'done');
      toast.success(
        t('agent.workPanel.toastStatusUpdated', {
          status: t('agent.workPanel.status.done'),
        }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div className="shrink-0 space-y-2 border-b border-line bg-surface-3/70 px-4 py-3 text-xs">
      <WorkPortalContinuitySection card={card} />
      {(showCompletionBasis || showAcceptanceGap) && (
        <section
          aria-label={t('agent.workPanel.lifecycle.bannerAria')}
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
            missingCriteria.length > 0
              ? 'border-warning/35 bg-warning/8'
              : 'border-emerald-500/30 bg-emerald-500/8'
          }`}
        >
          <div className="min-w-0 flex-1 space-y-1 text-ink">
            {showCompletionBasis && completionNote && (
              <div className="flex min-w-0 items-center gap-2">
                <CheckCircle2 size={14} className="shrink-0 text-emerald-500" aria-hidden="true" />
                <span className="truncate font-medium">{completionNote}</span>
              </div>
            )}
            {showAcceptanceGap && (
              <div
                data-testid="acceptance-gap-notice"
                className="flex min-w-0 items-center gap-2 text-xs text-ink-2"
              >
                <AlertCircle size={13} className="shrink-0 text-warning" aria-hidden="true" />
                <span className="truncate">
                  {t('agent.workPanel.lifecycle.missingAcceptancePrefix', {
                    criteria: missingCriteria.join(t('agent.common.listSep')),
                  })}
                </span>
              </div>
            )}
          </div>
          {showCompletionBasis && (
            <button
              type="button"
              disabled={completing}
              onClick={() => void handleConfirmDone()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50"
            >
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>{t('agent.workPanel.lifecycle.confirmDoneBtn')}</span>
            </button>
          )}
        </section>
      )}

      {activeBrief && (
        <section
          aria-label={t('agent.workPanel.draft.bannerAria')}
          className="space-y-2 rounded-lg border border-primary/30 bg-primary/6 p-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-2xs font-semibold text-primary">
                  <Sparkles size={11} aria-hidden="true" />
                  {activeBrief.dispatchedAt
                    ? t('agent.workPanel.draft.dispatchedPill')
                    : activeBrief.anomaly === 'kickoff'
                      ? t('agent.workPanel.draft.kickoffPill')
                      : t('agent.workPanel.draft.badge')}
                </span>
                <span className="font-medium text-ink-2">{activeBrief.sourceRef}</span>
                {activeBrief.recalledMemoryTitles && activeBrief.recalledMemoryTitles.length > 0 && (
                  <span
                    data-testid="recalled-memory-pill"
                    title={activeBrief.recalledMemoryTitles.join(' · ')}
                    className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2"
                  >
                    {t('agent.workPanel.memory.recalledCountBadge', {
                      count: activeBrief.recalledMemoryTitles.length,
                    })}
                  </span>
                )}
                {activeBrief.webUrl && (
                  <a
                    href={activeBrief.webUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-primary hover:underline"
                  >
                    <span>{t('agent.workPanel.draft.openRemoteLink')}</span>
                    <ExternalLink size={11} aria-hidden="true" />
                  </a>
                )}
              </div>
              <h4 className="mt-1 font-semibold text-ink">{activeBrief.headline}</h4>
              {activeBrief.rootCause !== activeBrief.headline && (
                <p className="mt-0.5 leading-relaxed text-ink-2">{activeBrief.rootCause}</p>
              )}
            </div>
            <button
              type="button"
              aria-label={t('agent.workPanel.draft.dismissAria')}
              onClick={() => dismissPreparedBrief(card.id)}
              className="shrink-0 rounded p-1 text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          {activeBrief.draftPlan.length > 0 && (
            <ul className="list-inside list-disc space-y-0.5 text-ink-2">
              {activeBrief.draftPlan.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ul>
          )}

          {activeBrief.failedChecks?.length ? (
            <details className="text-ink-2">
              <summary className="cursor-pointer">{t('agent.workPanel.draft.showChecks')}</summary>
              <ul className="list-inside list-disc break-words">
                {activeBrief.failedChecks.map((name, index) => <li key={index}>{name}</li>)}
              </ul>
            </details>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {activeBrief.dispatchedAt ? (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-sky-500/12 px-2.5 text-xs font-medium text-sky-600 dark:text-sky-400">
                <Bot size={12} aria-hidden="true" />
                <span>{t('agent.workPanel.draft.executingHint')}</span>
              </span>
            ) : (
              <button
                type="button"
                disabled={dispatching}
                onClick={() => void handleDispatch()}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
              >
                <Play size={11} aria-hidden="true" />
                <span>{t('agent.workPanel.draft.executeBtn')}</span>
              </button>
            )}

            <button
              type="button"
              disabled={togglingAutonomy}
              aria-pressed={isAutonomous}
              onClick={() => void handleToggleAutonomy()}
              title={t('agent.workPanel.draft.autoFollowTitle')}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition disabled:opacity-50 ${
                isAutonomous
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-line bg-surface-3 text-ink-2 hover:bg-fill-hover hover:text-ink'
              }`}
            >
              <Zap size={11} aria-hidden="true" />
              <span>
                {isAutonomous
                  ? t('agent.workPanel.draft.autoFollowOn', {
                      used: card.state.autoTurnsUsed ?? 0,
                      max: card.state.maxAutoTurns ?? 3,
                    })
                  : t('agent.workPanel.draft.autoFollowOff')}
              </span>
            </button>

            {!activeBrief.dispatchedAt && (
              <span className="text-ink-3">{t('agent.workPanel.draft.readOnlyHint')}</span>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
