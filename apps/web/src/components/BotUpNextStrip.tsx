import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  executeBotSuggestion,
  runBotLookAround,
} from '../agent/botLookAroundRuntime';
import { drainReadyVetoActions } from '../agent/botOrchestrationRuntime';
import { useT, type MessageKey, type TranslateFn } from '../i18n';
import {
  computeLookAroundNextSlot,
  DEFAULT_BOT_LOOK_AROUND_SETTING,
  isSafeSuggestionLinkUrl,
  startOfLocalDayMs,
  SUGGESTION_LIMITS,
  type BotLookAroundRunOutcome,
  type BotLookAroundRunRecord,
  type BotProactiveSuggestion,
  type BotSuggestionKind,
  type BotSuggestionSeverity,
} from '../lib/botLookAround';
import { formatVetoCountdown, type BotVetoActionRecord } from '../lib/botTrustLadder';
import {
  selectOpenSuggestions,
  selectUnseenSuggestionCount,
  useBotLookAround,
} from '../stores/botLookAround';
import { useBotTrust } from '../stores/botTrust';
import { toast } from '../stores/toast';

export interface BotUpNextStripProps {
  accountScope: string;
  botId: string;
  compact?: boolean;
  onDraftPrompt?: (prompt: string) => void;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DAY_MS = 24 * 60 * 60 * 1000;

const KIND_LABEL_KEYS: Record<BotSuggestionKind, MessageKey> = {
  ci_failed: 'agent.bots.upNext.kind.ci_failed',
  changes_requested: 'agent.bots.upNext.kind.changes_requested',
  review_needed: 'agent.bots.upNext.kind.review_needed',
  overdue: 'agent.bots.upNext.kind.overdue',
  unowned_worktree: 'agent.bots.upNext.kind.unowned_worktree',
  room_followup: 'agent.bots.upNext.kind.room_followup',
  work_blocked: 'agent.bots.upNext.kind.work_blocked',
  ready_to_close: 'agent.bots.upNext.kind.ready_to_close',
  next_step: 'agent.bots.upNext.kind.next_step',
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatLookAroundTime(
  timestampMs: number,
  nowMs: number,
  t: TranslateFn,
): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const todayStart = startOfLocalDayMs(nowMs);
  const targetStart = startOfLocalDayMs(timestampMs);
  const diffDays = Math.round((targetStart - todayStart) / DAY_MS);
  if (diffDays === 0) return hhmm;
  if (diffDays === -1) return t('agent.bots.upNext.yesterdayTime', { time: hhmm });
  if (diffDays === 1) return t('agent.bots.upNext.tomorrowTime', { time: hhmm });
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`;
}

export function notifyLookAroundRunResult(
  result: {
    ran: boolean;
    refused?: string;
    outcome?: BotLookAroundRunOutcome;
    suggestionsAdded: number;
    vetosEnqueued: number;
    summaryLine: string | null;
    error: string | null;
    engineNote: string | null;
    autoPaused: boolean;
  },
  t: TranslateFn,
): void {
  if (!result.ran) {
    if (result.error) {
      toast.error(t('agent.bots.upNext.toastFailed', { error: result.error }));
    } else if (result.refused) {
      toast.info(t('agent.bots.upNext.toastRefused', { reason: result.refused }));
    }
    return;
  }
  if (result.autoPaused) {
    toast.error(t('agent.bots.upNext.toastAutoPaused'));
    return;
  }
  if (result.outcome === 'error') {
    toast.error(
      t('agent.bots.upNext.toastFailed', {
        error: result.error ?? t('agent.bots.upNext.lastErrorBadge'),
      }),
    );
    return;
  }
  if (result.suggestionsAdded > 0 && result.vetosEnqueued > 0) {
    toast.success(
      t('agent.bots.upNext.toastFoundBoth', {
        suggestions: result.suggestionsAdded,
        vetos: result.vetosEnqueued,
      }),
    );
    return;
  }
  if (result.suggestionsAdded > 0) {
    toast.success(
      t('agent.bots.upNext.toastFoundSuggestions', { count: result.suggestionsAdded }),
    );
    return;
  }
  if (result.vetosEnqueued > 0) {
    toast.success(
      t('agent.bots.upNext.toastFoundVetos', { count: result.vetosEnqueued }),
    );
    return;
  }
  toast.info(t('agent.bots.upNext.toastQuiet'));
}

function findLatestCompletedRun(
  runs: readonly BotLookAroundRunRecord[],
): BotLookAroundRunRecord | undefined {
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    if (runs[i].endedAt !== undefined) {
      return runs[i];
    }
  }
  return undefined;
}

function severityCardClasses(severity: BotSuggestionSeverity, hasActiveVeto: boolean): string {
  if (hasActiveVeto) {
    return 'border-warning/40 bg-surface-4';
  }
  if (severity === 'high') {
    return 'border-warning/40 bg-surface-4';
  }
  if (severity === 'medium') {
    return 'border-primary/30 bg-surface-4';
  }
  return 'border-line bg-surface-4';
}

function severityBadgeClasses(severity: BotSuggestionSeverity, kind: BotSuggestionKind): string {
  if (severity === 'high') {
    if (kind === 'ci_failed' || kind === 'overdue' || kind === 'work_blocked') {
      return 'bg-danger/10 text-danger';
    }
    return 'bg-warning/15 text-warning';
  }
  if (severity === 'medium') {
    return 'bg-primary-light text-primary';
  }
  return 'bg-fill-2 text-ink-2';
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function BotUpNextStrip({
  accountScope,
  botId,
  compact = false,
  onDraftPrompt,
}: BotUpNextStripProps) {
  const t = useT();
  const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
  const trimmedBotId = botId.trim();
  const targetKey = `${normalizedScope}:${trimmedBotId}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const botStatesById = useBotLookAround((s) => s.botStatesById);
  const allSuggestions = useBotLookAround((s) => s.suggestions);
  const runningByBotId = useBotLookAround((s) => s.runningByBotId);
  const hydrateLookAround = useBotLookAround((s) => s.hydrate);
  const updateSetting = useBotLookAround((s) => s.updateSetting);
  const markSuggestionsSeen = useBotLookAround((s) => s.markSuggestionsSeen);
  const markSuggestionStatus = useBotLookAround((s) => s.markSuggestionStatus);

  const trustScope = useBotTrust((s) => s.accountScope);
  const rawVetoActions = useBotTrust((s) => s.vetoActions);
  const refreshVetoActions = useBotTrust((s) => s.refreshVetoActions);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const recordBotOutcome = useBotTrust((s) => s.recordBotOutcome);

  useEffect(() => {
    hydrateLookAround(normalizedScope);
  }, [normalizedScope, hydrateLookAround]);

  const scopeMatchesLook = lookScope === normalizedScope;
  const botState = scopeMatchesLook && trimmedBotId ? botStatesById[trimmedBotId] : undefined;
  const setting = botState?.setting ?? DEFAULT_BOT_LOOK_AROUND_SETTING;
  const runs = botState?.runs ?? [];
  const isRunning = scopeMatchesLook && Boolean(trimmedBotId && runningByBotId[trimmedBotId]);
  const lastRun = useMemo(() => findLatestCompletedRun(runs), [runs]);

  const openSuggestions = useMemo(
    () => (scopeMatchesLook && trimmedBotId ? selectOpenSuggestions(allSuggestions, trimmedBotId) : []),
    [scopeMatchesLook, trimmedBotId, allSuggestions],
  );
  const unseenCount = useMemo(
    () =>
      scopeMatchesLook && trimmedBotId
        ? selectUnseenSuggestionCount(allSuggestions, trimmedBotId)
        : 0,
    [scopeMatchesLook, trimmedBotId, allSuggestions],
  );

  const liveVetoById = useMemo(() => {
    const map = new Map<string, BotVetoActionRecord>();
    if (trustScope !== normalizedScope) return map;
    for (const item of rawVetoActions) {
      if (item.accountScope !== normalizedScope) continue;
      if (item.status === 'pending' || item.status === 'ready_to_execute') {
        map.set(item.id, item);
      }
    }
    return map;
  }, [trustScope, normalizedScope, rawVetoActions]);

  // Lazily hydrate veto queue once per scope if an open suggestion references a veto action.
  const hasLinkedVetoRef = useMemo(
    () => openSuggestions.some((item) => Boolean(item.vetoActionId)),
    [openSuggestions],
  );
  const vetoHydratedScopeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hasLinkedVetoRef) return;
    if (trustScope === normalizedScope && vetoHydratedScopeRef.current === normalizedScope) return;
    vetoHydratedScopeRef.current = normalizedScope;
    void refreshVetoActions(accountScope).catch(() => undefined);
  }, [hasLinkedVetoRef, trustScope, normalizedScope, accountScope, refreshVetoActions]);

  const [compactExpanded, setCompactExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);

  // Reset expand/busy state cleanly when switching bot or scope
  const lastKeyRef = useRef(targetKey);
  useEffect(() => {
    if (lastKeyRef.current === targetKey) return;
    lastKeyRef.current = targetKey;
    setCompactExpanded(false);
    setShowAll(false);
    setManualBusy(false);
    setBusySuggestionId(null);
  }, [targetKey]);

  const cardsVisible = openSuggestions.length > 0 && (!compact || compactExpanded);
  const visibleSuggestions = useMemo(
    () => (showAll ? openSuggestions : openSuggestions.slice(0, SUGGESTION_LIMITS.shown)),
    [openSuggestions, showAll],
  );
  const hiddenCount = Math.max(0, openSuggestions.length - visibleSuggestions.length);

  // Mark open suggestions seen only when cards are actually displayed and unseen > 0.
  useEffect(() => {
    if (!cardsVisible || unseenCount <= 0 || !trimmedBotId) return;
    markSuggestionsSeen(accountScope, trimmedBotId);
  }, [cardsVisible, unseenCount, accountScope, trimmedBotId, markSuggestionsSeen]);

  const topActiveVeto = useMemo(() => {
    for (const item of openSuggestions) {
      if (!item.vetoActionId) continue;
      const veto = liveVetoById.get(item.vetoActionId);
      if (veto) return veto;
    }
    return undefined;
  }, [openSuggestions, liveVetoById]);

  const hasVisiblePendingVeto = useMemo(() => {
    if (cardsVisible) {
      return visibleSuggestions.some((item) => {
        if (!item.vetoActionId) return false;
        return liveVetoById.get(item.vetoActionId)?.status === 'pending';
      });
    }
    return compact && topActiveVeto?.status === 'pending';
  }, [cardsVisible, visibleSuggestions, liveVetoById, compact, topActiveVeto]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasVisiblePendingVeto) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasVisiblePendingVeto]);

  const slotAnchorMs = hasVisiblePendingVeto ? nowMs : Date.now();
  const nextSlot = botState
    ? computeLookAroundNextSlot(setting, botState, slotAnchorMs)
    : undefined;

  const handleLookNow = useCallback(async () => {
    if (!trimmedBotId || isRunning || manualBusy) return;
    const expectedKey = targetKeyRef.current;
    setManualBusy(true);
    try {
      const result = await runBotLookAround({
        accountScope,
        botId: trimmedBotId,
        trigger: 'manual',
      });
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      notifyLookAroundRunResult(result, t);
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      toast.error(t('agent.bots.upNext.toastFailed', { error: errorMessageOf(error) }));
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setManualBusy(false);
      }
    }
  }, [accountScope, trimmedBotId, isRunning, manualBusy, t]);

  const handleReEnable = useCallback(() => {
    if (!trimmedBotId) return;
    updateSetting(accountScope, trimmedBotId, { on: true });
    toast.success(t('agent.bots.upNext.reEnabledToast'));
  }, [accountScope, trimmedBotId, updateSetting, t]);

  const handleExecuteSuggestion = useCallback(
    async (suggestion: BotProactiveSuggestion, mode: 'send_now' | 'draft') => {
      const expectedKey = targetKeyRef.current;
      setBusySuggestionId(suggestion.id);
      try {
        const res = await executeBotSuggestion({
          accountScope,
          suggestionId: suggestion.id,
          mode,
          ...(mode === 'draft'
            ? {
                onDraft: (ask: string) => {
                  onDraftPrompt?.(ask);
                },
              }
            : {}),
        });
        if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
        if (!res.ok) {
          toast.error(
            t('agent.bots.upNext.toastExecuteFailed', {
              error: res.error ?? res.reason ?? t('common.operationFailed'),
            }),
          );
          return;
        }
        if (mode === 'draft') {
          toast.info(t('agent.bots.upNext.toastDrafted'));
        } else {
          toast.success(t('agent.bots.upNext.toastStarted', { title: suggestion.title }));
        }
      } catch (error) {
        if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
        toast.error(
          t('agent.bots.upNext.toastExecuteFailed', { error: errorMessageOf(error) }),
        );
      } finally {
        if (mountedRef.current && targetKeyRef.current === expectedKey) {
          setBusySuggestionId(null);
        }
      }
    },
    [accountScope, onDraftPrompt, t],
  );

  const handleApproveVeto = useCallback(
    async (suggestion: BotProactiveSuggestion, veto: BotVetoActionRecord) => {
      const expectedKey = targetKeyRef.current;
      setBusySuggestionId(suggestion.id);
      try {
        if (veto.status === 'pending') {
          await approveVetoNow(accountScope, veto.id);
        }
        let drainedErrors: string[] = [];
        let refreshedActions: BotVetoActionRecord[] | undefined;
        try {
          const drained = await drainReadyVetoActions(accountScope);
          drainedErrors = drained.errors;
        } finally {
          refreshedActions = await refreshVetoActions(accountScope).catch(() => undefined);
        }
        const trustState = useBotTrust.getState();
        const latestActions =
          trustState.accountScope === normalizedScope
            ? trustState.vetoActions
            : (refreshedActions ?? []);
        const refreshedVeto = latestActions.find(
          (rec) => rec.id === veto.id && rec.accountScope === normalizedScope,
        );
        if (refreshedVeto?.status === 'executed') {
          markSuggestionStatus(accountScope, suggestion.id, 'started', {
            vetoActionId: veto.id,
          });
          if (mountedRef.current && targetKeyRef.current === expectedKey) {
            toast.success(
              t('agent.bots.upNext.toastVetoApproved', { title: suggestion.title }),
            );
          }
        } else if (refreshedVeto?.status === 'vetoed') {
          markSuggestionStatus(accountScope, suggestion.id, 'vetoed', {
            vetoActionId: veto.id,
          });
          if (mountedRef.current && targetKeyRef.current === expectedKey) {
            toast.info(
              t('agent.bots.upNext.toastVetoCancelled', { title: suggestion.title }),
            );
          }
        } else if (refreshedVeto?.status === 'failed' || drainedErrors.length > 0) {
          if (mountedRef.current && targetKeyRef.current === expectedKey) {
            toast.error(
              t('agent.bots.upNext.toastVetoActionFailed', {
                error:
                  refreshedVeto?.resolvedReason ??
                  drainedErrors[0] ??
                  t('common.operationFailed'),
              }),
            );
          }
        } else if (veto.status === 'pending' && refreshedVeto?.status === 'ready_to_execute') {
          if (mountedRef.current && targetKeyRef.current === expectedKey) {
            toast.info(
              t('agent.bots.upNext.toastVetoApproved', { title: suggestion.title }),
            );
          }
        }
      } catch (error) {
        if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
        toast.error(
          t('agent.bots.upNext.toastVetoActionFailed', { error: errorMessageOf(error) }),
        );
      } finally {
        if (mountedRef.current && targetKeyRef.current === expectedKey) {
          setBusySuggestionId(null);
        }
      }
    },
    [accountScope, normalizedScope, approveVetoNow, markSuggestionStatus, refreshVetoActions, t],
  );

  const handleCancelVeto = useCallback(
    async (suggestion: BotProactiveSuggestion, veto: BotVetoActionRecord) => {
      const expectedKey = targetKeyRef.current;
      setBusySuggestionId(suggestion.id);
      try {
        await cancelVeto(accountScope, veto.id, 'user_vetoed_in_up_next');
        markSuggestionStatus(accountScope, suggestion.id, 'vetoed', {
          vetoActionId: veto.id,
        });
        try {
          recordBotOutcome(accountScope, suggestion.botId, 'vetoed');
        } catch {
          // Non-fatal trust metric update failure
        }
        if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
        toast.success(
          t('agent.bots.upNext.toastVetoCancelled', { title: suggestion.title }),
        );
      } catch (error) {
        if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
        toast.error(
          t('agent.bots.upNext.toastVetoActionFailed', { error: errorMessageOf(error) }),
        );
      } finally {
        if (mountedRef.current && targetKeyRef.current === expectedKey) {
          setBusySuggestionId(null);
        }
      }
    },
    [accountScope, cancelVeto, markSuggestionStatus, recordBotOutcome, t],
  );

  const busyLooking = isRunning || manualBusy;
  const pausedByFailures = Boolean(botState?.pausedByFailures);
  const pulseDotClass = busyLooking
    ? 'bg-primary animate-pulse motion-reduce:animate-none'
    : pausedByFailures
      ? 'bg-warning'
      : lastRun?.outcome === 'error'
        ? 'bg-danger'
        : setting.on
          ? 'bg-success'
          : 'bg-ink-3/60';

  const nextSlotLabel = nextSlot ? formatLookAroundTime(nextSlot, slotAnchorMs, t) : '';
  const lastRunLabel = lastRun?.endedAt
    ? formatLookAroundTime(lastRun.endedAt, slotAnchorMs, t)
    : '';
  const topVetoCountdown =
    topActiveVeto?.status === 'pending'
      ? formatVetoCountdown(topActiveVeto.expiresAt, nowMs)
      : null;

  return (
    <section
      aria-label={t('agent.bots.upNext.regionAria')}
      data-testid="bot-up-next-strip"
      className="shrink-0 border-b border-line-soft bg-surface-2/55 px-4"
    >
      {/* Compact single-row heartbeat bar */}
      <div className="flex h-8 min-h-8 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${pulseDotClass}`}
            aria-hidden="true"
          />
          {busyLooking ? (
            <span className="truncate text-xs text-primary">
              {t('agent.bots.upNext.running')}
            </span>
          ) : pausedByFailures ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">
                <AlertTriangle size={10} aria-hidden="true" />
                {t('agent.bots.upNext.pausedByFailures')}
              </span>
              <button
                type="button"
                onClick={handleReEnable}
                className="shrink-0 text-xs font-medium text-primary hover:underline"
              >
                {t('agent.bots.upNext.reEnableBtn')}
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
              <span className="truncate">
                {lastRunLabel
                  ? `${t('agent.bots.upNext.lastRunAt', { time: lastRunLabel })}${
                      nextSlotLabel
                        ? ` · ${t('agent.bots.upNext.nextRunAt', { time: nextSlotLabel })}`
                        : ''
                    }`
                  : setting.on
                    ? `${t('agent.bots.upNext.autoOn')}${
                        nextSlotLabel
                          ? ` · ${t('agent.bots.upNext.nextRunAt', { time: nextSlotLabel })}`
                          : ''
                      }`
                    : t('agent.bots.upNext.autoOff')}
              </span>
              {lastRun?.outcome === 'error' ? (
                <span
                  title={lastRun.error ?? botState?.lastError ?? t('agent.bots.upNext.lastErrorBadge')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-danger/10 px-1.5 py-0.5 text-2xs font-medium text-danger"
                >
                  <AlertTriangle size={10} aria-hidden="true" />
                  {t('agent.bots.upNext.lastErrorBadge')}
                </span>
              ) : null}
            </div>
          )}

          {compact && !compactExpanded && topActiveVeto ? (
            <span className="hidden shrink-0 items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning sm:inline-flex">
              <Clock size={10} aria-hidden="true" />
              {topVetoCountdown && !topVetoCountdown.expired
                ? t('agent.bots.upNext.vetoCountdown', { remaining: topVetoCountdown.label })
                : t('agent.bots.upNext.vetoReady')}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {compact && openSuggestions.length > 0 ? (
            <button
              type="button"
              data-testid="bot-up-next-toggle"
              aria-expanded={compactExpanded}
              aria-label={t(
                compactExpanded
                  ? 'agent.bots.upNext.collapseAria'
                  : 'agent.bots.upNext.expandAria',
              )}
              onClick={() => setCompactExpanded((prev) => !prev)}
              className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-2xs font-medium transition ${
                topActiveVeto
                  ? 'bg-warning/15 text-warning hover:bg-warning/25'
                  : 'bg-primary-light text-primary hover:bg-primary/20'
              }`}
            >
              <span>{t('agent.bots.upNext.countPill', { count: openSuggestions.length })}</span>
              {compactExpanded ? (
                <ChevronUp size={11} aria-hidden="true" />
              ) : (
                <ChevronDown size={11} aria-hidden="true" />
              )}
            </button>
          ) : null}

          <button
            type="button"
            data-testid="bot-up-next-look-now"
            disabled={!trimmedBotId || busyLooking}
            title={t('agent.bots.upNext.lookNowTitle')}
            onClick={() => void handleLookNow()}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-3 px-2 text-xs text-ink-2 transition hover:border-line-hover hover:bg-surface-4 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              size={11}
              className={busyLooking ? 'animate-spin motion-reduce:animate-none' : undefined}
              aria-hidden="true"
            />
            <span>{t('agent.bots.upNext.lookNowBtn')}</span>
          </button>
        </div>
      </div>

      {/* Up Next suggestion cards */}
      {cardsVisible ? (
        <div
          className={`space-y-2 border-t border-line-soft py-2.5 ${
            compact ? 'max-h-60 overflow-y-auto' : 'max-h-[40vh] overflow-y-auto'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink-2">
              {t('agent.bots.upNext.heading')}
            </span>
            <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-ink-3">
              {openSuggestions.length}
            </span>
          </div>

          <div className="grid gap-2">
            {visibleSuggestions.map((suggestion) => {
              const linkedVeto = suggestion.vetoActionId
                ? liveVetoById.get(suggestion.vetoActionId)
                : undefined;
              const isBusy = busySuggestionId === suggestion.id;
              const isPendingVeto = linkedVeto?.status === 'pending';
              const vetoCountdown = isPendingVeto
                ? formatVetoCountdown(linkedVeto.expiresAt, nowMs)
                : null;
              const safeUrl = isSafeSuggestionLinkUrl(suggestion.linkUrl)
                ? suggestion.linkUrl?.trim()
                : undefined;

              return (
                <article
                  key={suggestion.id}
                  data-testid="bot-up-next-card"
                  className={`rounded-xl border p-2.5 shadow-raise transition ${severityCardClasses(
                    suggestion.severity,
                    Boolean(linkedVeto),
                  )}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium ${severityBadgeClasses(
                            suggestion.severity,
                            suggestion.kind,
                          )}`}
                        >
                          {t(KIND_LABEL_KEYS[suggestion.kind])}
                        </span>
                        <h3
                          title={suggestion.title}
                          className="min-w-0 truncate text-xs font-semibold text-ink"
                        >
                          {suggestion.title}
                        </h3>
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={t('agent.bots.upNext.openLinkAria', {
                              title: suggestion.title,
                            })}
                            title={safeUrl}
                            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-primary"
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                          </a>
                        ) : null}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-2">
                        {suggestion.why}
                      </p>
                    </div>

                    {linkedVeto ? (
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium tabular-nums ${
                          isPendingVeto
                            ? 'bg-warning/15 text-warning'
                            : 'bg-primary-light text-primary'
                        }`}
                      >
                        <Clock size={10} aria-hidden="true" />
                        {isPendingVeto && vetoCountdown && !vetoCountdown.expired
                          ? t('agent.bots.upNext.vetoCountdown', {
                              remaining: vetoCountdown.label,
                            })
                          : t('agent.bots.upNext.vetoReady')}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
                    {linkedVeto ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApproveVeto(suggestion, linkedVeto)}
                          className="inline-flex h-6 items-center gap-1 rounded-md bg-primary px-2 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2
                              size={11}
                              className="animate-spin motion-reduce:animate-none"
                              aria-hidden="true"
                            />
                          ) : (
                            <Play size={10} aria-hidden="true" />
                          )}
                          <span>{t('agent.bots.upNext.approveNowBtn')}</span>
                        </button>
                        {isPendingVeto ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCancelVeto(suggestion, linkedVeto)}
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-danger/35 bg-danger/10 px-2 text-xs font-medium text-danger transition hover:bg-danger/15 disabled:opacity-50"
                          >
                            <Ban size={10} aria-hidden="true" />
                            <span>{t('agent.bots.upNext.vetoBtn')}</span>
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleExecuteSuggestion(suggestion, 'send_now')}
                          className="inline-flex h-6 items-center gap-1 rounded-md bg-primary px-2 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2
                              size={11}
                              className="animate-spin motion-reduce:animate-none"
                              aria-hidden="true"
                            />
                          ) : (
                            <Play size={10} aria-hidden="true" />
                          )}
                          <span>{t('agent.bots.upNext.sendNowBtn')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleExecuteSuggestion(suggestion, 'draft')}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-2 px-2 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
                        >
                          <Pencil size={10} aria-hidden="true" />
                          <span>{t('agent.bots.upNext.draftBtn')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            markSuggestionStatus(accountScope, suggestion.id, 'dismissed')
                          }
                          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                        >
                          <X size={11} aria-hidden="true" />
                          <span>{t('agent.bots.upNext.dismissBtn')}</span>
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="text-xs font-medium text-primary hover:underline"
            >
              {t('agent.bots.upNext.showMore', { count: hiddenCount })}
            </button>
          ) : showAll && openSuggestions.length > SUGGESTION_LIMITS.shown ? (
            <button
              type="button"
              onClick={() => setShowAll(false)}
              className="text-xs text-ink-3 hover:text-ink hover:underline"
            >
              {t('agent.bots.upNext.showLess')}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export default BotUpNextStrip;
