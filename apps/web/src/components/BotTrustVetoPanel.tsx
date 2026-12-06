import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  GitPullRequest,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  drainReadyVetoActions,
  planAndStartNarrowPrPipeline,
  promoteRecurrentCorrectionToWorker,
} from '../agent/botOrchestrationRuntime';
import { useT, type MessageKey } from '../i18n';
import type { BotPermissionMode, BotProfileRecord } from '../lib/botProfiles';
import {
  BOT_TRUST_TIERS,
  createEmptyBotTrustStats,
  DEFAULT_VETO_DELAY_SECONDS,
  detectRecurrentCorrections,
  evaluateBotTrustRecommendation,
  formatVetoCountdown,
  VETO_DELAY_PRESETS,
  type BotTrustTier,
  type BotVetoActionRecord,
  type HardRuleTargetKind,
  type RecurrentCorrectionCandidate,
  type VetoActionKind,
  type VetoActionStatus,
  type VetoDelayPreset,
} from '../lib/botTrustLadder';
import {
  DEFAULT_NARROW_PR_BUDGET,
  type NarrowPrPipelinePlan,
  type NarrowPrStageId,
} from '../lib/narrowPrPipeline';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotTrust } from '../stores/botTrust';
import { toast } from '../stores/toast';
import BotLookAroundSettingsCard from './BotLookAroundSettingsCard';

export interface BotTrustVetoPanelProps {
  accountScope: string;
  bot: BotProfileRecord;
  memoryContent: string;
  active?: boolean;
  availableAcpAgents?: Array<{ id: string; name: string; preset?: string; enabled: boolean }>;
  onApplyPermissionMode?: (mode: BotPermissionMode) => Promise<void> | void;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const RECENT_HISTORY_LIMIT = 5;

const TIER_LABEL_KEYS: Record<BotTrustTier, MessageKey> = {
  readonly: 'agent.bots.trust.tier.readonly',
  confirm: 'agent.bots.trust.tier.confirm',
  optimistic_veto: 'agent.bots.trust.tier.optimistic_veto',
  autonomous: 'agent.bots.trust.tier.autonomous',
};

const DELAY_PRESET_KEYS: Record<VetoDelayPreset, MessageKey> = {
  300: 'agent.bots.trust.delayPreset.300',
  900: 'agent.bots.trust.delayPreset.900',
  1800: 'agent.bots.trust.delayPreset.1800',
  3600: 'agent.bots.trust.delayPreset.3600',
  14400: 'agent.bots.trust.delayPreset.14400',
};

const ACTION_KIND_KEYS: Record<VetoActionKind, MessageKey> = {
  delegate_worker: 'agent.bots.trust.kind.delegate_worker',
  git_push_pr: 'agent.bots.trust.kind.git_push_pr',
  external_reply: 'agent.bots.trust.kind.external_reply',
  handover_workspace: 'agent.bots.trust.kind.handover_workspace',
  rule_promotion: 'agent.bots.trust.kind.rule_promotion',
};

const ACTION_STATUS_KEYS: Record<VetoActionStatus, MessageKey> = {
  pending: 'agent.bots.trust.status.pending',
  ready_to_execute: 'agent.bots.trust.status.ready_to_execute',
  executed: 'agent.bots.trust.status.executed',
  vetoed: 'agent.bots.trust.status.vetoed',
  failed: 'agent.bots.trust.status.failed',
};

const HARD_RULE_TARGET_KEYS: Record<HardRuleTargetKind, MessageKey> = {
  regression_test: 'agent.bots.trust.target.regression_test',
  lint_rule: 'agent.bots.trust.target.lint_rule',
  arch_ratchet: 'agent.bots.trust.target.arch_ratchet',
};

const NARROW_PR_STAGE_KEYS: Record<NarrowPrStageId, MessageKey> = {
  repro_red_test: 'agent.bots.trust.narrowPrStage.repro_red_test',
  minimal_patch: 'agent.bots.trust.narrowPrStage.minimal_patch',
  heterogeneous_review: 'agent.bots.trust.narrowPrStage.heterogeneous_review',
  evidence_gate_veto: 'agent.bots.trust.narrowPrStage.evidence_gate_veto',
};

const REASON_CODE_KEYS: Record<string, MessageKey> = {
  high_revert_count: 'agent.bots.trust.reason.high_revert_count',
  high_revert_rate: 'agent.bots.trust.reason.high_revert_rate',
  high_veto_rate: 'agent.bots.trust.reason.high_veto_rate',
  eligible_readonly_to_confirm: 'agent.bots.trust.reason.eligible_readonly_to_confirm',
  eligible_confirm_to_optimistic_veto: 'agent.bots.trust.reason.eligible_confirm_to_optimistic_veto',
  eligible_optimistic_veto_to_autonomous: 'agent.bots.trust.reason.eligible_optimistic_veto_to_autonomous',
};

function normalizeScope(accountScope: string): string {
  return accountScope.trim() || DEFAULT_LOCAL_SCOPE;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatPercent(ratio: number): string {
  const safe = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return `${Math.round(safe * 100)}%`;
}

function deriveCurrentTier(permissionMode: BotPermissionMode, optimisticMode: boolean): BotTrustTier {
  if (permissionMode === 'readonly') return 'readonly';
  if (permissionMode === 'autonomous') return 'autonomous';
  return optimisticMode ? 'optimistic_veto' : 'confirm';
}

function parsePositiveBudgetInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
}

function syncLinkedLookAroundSuggestions(
  accountScope: string,
  normalizedScope: string,
  vetoId: string,
  nextStatus: 'started' | 'vetoed',
): void {
  try {
    const initial = useBotLookAround.getState();
    if (!initial.hydrated) {
      initial.hydrate(normalizedScope);
    }
    const current = useBotLookAround.getState();
    if (current.accountScope !== normalizedScope) return;
    for (const suggestion of current.suggestions) {
      if (suggestion.status === 'open' && suggestion.vetoActionId === vetoId) {
        current.markSuggestionStatus(accountScope, suggestion.id, nextStatus, {
          vetoActionId: vetoId,
        });
      }
    }
  } catch {
    // Non-fatal suggestion status sync failure
  }
}

function syncSettledVetoSuggestionById(
  accountScope: string,
  normalizedScope: string,
  vetoId: string,
  refreshedFallback?: readonly BotVetoActionRecord[],
): void {
  const trustState = useBotTrust.getState();
  const latestActions =
    trustState.accountScope === normalizedScope
      ? trustState.vetoActions
      : (refreshedFallback ?? []);
  const settled = latestActions.find(
    (rec) => rec.id === vetoId && rec.accountScope === normalizedScope,
  );
  if (settled?.status === 'executed') {
    syncLinkedLookAroundSuggestions(accountScope, normalizedScope, vetoId, 'started');
  } else if (settled?.status === 'vetoed') {
    syncLinkedLookAroundSuggestions(accountScope, normalizedScope, vetoId, 'vetoed');
  }
}

export function BotTrustVetoPanel({
  accountScope,
  bot,
  memoryContent,
  active = true,
  availableAcpAgents = [],
  onApplyPermissionMode,
}: BotTrustVetoPanelProps) {
  const t = useT();
  const normalizedScope = normalizeScope(accountScope);
  const targetKey = `${normalizedScope}:${bot.id}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const storeScope = useBotTrust((s) => s.accountScope);
  const rawDaemonStatus = useBotTrust((s) => s.daemonStatus);
  const rawVetoActions = useBotTrust((s) => s.vetoActions);
  const rawTrustStatsByBotId = useBotTrust((s) => s.trustStatsByBotId);
  const rawVetoDelayByBotId = useBotTrust((s) => s.vetoDelayByBotId);
  const rawOptimisticModeByBotId = useBotTrust((s) => s.optimisticModeByBotId);
  const refreshDaemonStatus = useBotTrust((s) => s.refreshDaemonStatus);
  const setDaemonEnabled = useBotTrust((s) => s.setDaemonEnabled);
  const refreshVetoActions = useBotTrust((s) => s.refreshVetoActions);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);
  const recordBotOutcome = useBotTrust((s) => s.recordBotOutcome);
  const setBotVetoPreference = useBotTrust((s) => s.setBotVetoPreference);

  const scopeMatches = storeScope === normalizedScope;
  const daemonStatus = scopeMatches ? rawDaemonStatus : null;
  const vetoActions = useMemo(
    () => (scopeMatches ? rawVetoActions.filter((item) => item.accountScope === normalizedScope) : []),
    [scopeMatches, rawVetoActions, normalizedScope],
  );

  const optimisticMode = scopeMatches ? Boolean(rawOptimisticModeByBotId[bot.id]) : false;
  const currentDelaySeconds = scopeMatches
    ? (rawVetoDelayByBotId[bot.id] ?? DEFAULT_VETO_DELAY_SECONDS)
    : DEFAULT_VETO_DELAY_SECONDS;
  const botStats = useMemo(
    () =>
      scopeMatches && rawTrustStatsByBotId[bot.id]
        ? rawTrustStatsByBotId[bot.id]
        : createEmptyBotTrustStats(bot.id, 0),
    [scopeMatches, rawTrustStatsByBotId, bot.id],
  );

  const currentTier = deriveCurrentTier(bot.permissionMode, optimisticMode);
  const recommendation = useMemo(
    () => evaluateBotTrustRecommendation(currentTier, botStats),
    [currentTier, botStats],
  );

  // Guard / refresh / tier action states
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [togglingDaemon, setTogglingDaemon] = useState(false);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [applyingTier, setApplyingTier] = useState(false);
  const [tierError, setTierError] = useState<string | null>(null);

  // Veto queue states
  const [showAllBots, setShowAllBots] = useState(false);
  const [busyVetoId, setBusyVetoId] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);

  // Escalator states
  const defaultWorkspace = bot.linkedWorkspaces[0] ?? '';
  const [escalatorWorkspace, setEscalatorWorkspace] = useState(defaultWorkspace);
  const [upgradingCandidateId, setUpgradingCandidateId] = useState<string | null>(null);
  const [escalatorNotice, setEscalatorNotice] = useState<string | null>(null);
  const [escalatorError, setEscalatorError] = useState<string | null>(null);

  // Collapsible pstack Narrow PR Planner states
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [prGoal, setPrGoal] = useState('');
  const [prWorkspace, setPrWorkspace] = useState(defaultWorkspace);
  const [prMaxFiles, setPrMaxFiles] = useState(String(DEFAULT_NARROW_PR_BUDGET.maxFiles));
  const [prMaxLines, setPrMaxLines] = useState(String(DEFAULT_NARROW_PR_BUDGET.maxChangedLines));
  const [plannerBusyMode, setPlannerBusyMode] = useState<'preview' | 'launch' | null>(null);
  const [plannedResult, setPlannedResult] = useState<NarrowPrPipelinePlan | null>(null);
  const [plannerNotice, setPlannerNotice] = useState<string | null>(null);
  const [plannerError, setPlannerError] = useState<string | null>(null);

  // Sync per-bot form defaults & clear cross-bot notices when switching bot or scope
  const lastTargetKeyRef = useRef<string>(targetKey);
  useEffect(() => {
    if (lastTargetKeyRef.current === targetKey) return;
    lastTargetKeyRef.current = targetKey;
    setManualRefreshing(false);
    setTogglingDaemon(false);
    setGuardError(null);
    setApplyingTier(false);
    setTierError(null);
    setBusyVetoId(null);
    setQueueError(null);
    setEscalatorWorkspace(defaultWorkspace);
    setUpgradingCandidateId(null);
    setEscalatorNotice(null);
    setEscalatorError(null);
    setPrTitle('');
    setPrGoal('');
    setPrWorkspace(defaultWorkspace);
    setPrMaxFiles(String(DEFAULT_NARROW_PR_BUDGET.maxFiles));
    setPrMaxLines(String(DEFAULT_NARROW_PR_BUDGET.maxChangedLines));
    setPlannerBusyMode(null);
    setPlannedResult(null);
    setPlannerNotice(null);
    setPlannerError(null);
  }, [targetKey, defaultWorkspace]);

  // Hydrate guard status & veto queue when tab is active or scope changes while active
  useEffect(() => {
    if (!active) return;
    void refreshDaemonStatus(accountScope).catch(() => undefined);
    void refreshVetoActions(accountScope).catch(() => undefined);
  }, [active, accountScope, refreshDaemonStatus, refreshVetoActions]);

  const scopedQueueItems = useMemo(
    () => (showAllBots ? vetoActions : vetoActions.filter((item) => item.botId === bot.id)),
    [showAllBots, vetoActions, bot.id],
  );

  const activeQueueItems = useMemo(
    () =>
      scopedQueueItems.filter(
        (item) => item.status === 'pending' || item.status === 'ready_to_execute',
      ),
    [scopedQueueItems],
  );

  const recentHistoryItems = useMemo(
    () =>
      scopedQueueItems
        .filter((item) => item.status !== 'pending' && item.status !== 'ready_to_execute')
        .slice(0, RECENT_HISTORY_LIMIT),
    [scopedQueueItems],
  );

  // Run 1s countdown tick interval ONLY when tab is active and at least one pending veto exists
  const hasPendingItem = useMemo(
    () => activeQueueItems.some((item) => item.status === 'pending'),
    [activeQueueItems],
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !hasPendingItem) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active, hasPendingItem]);

  const recurrentCandidates = useMemo(
    () => detectRecurrentCorrections(memoryContent, 2),
    [memoryContent],
  );

  const totalPendingCount =
    daemonStatus?.pendingVetoCount ??
    vetoActions.filter((item) => item.status === 'pending').length;
  const totalReadyCount =
    daemonStatus?.readyVetoCount ??
    vetoActions.filter((item) => item.status === 'ready_to_execute').length;
  const totalMailboxPendingCount = daemonStatus?.pendingMailboxCount ?? 0;
  const daemonEnabled = daemonStatus ? daemonStatus.enabled : true;
  const daemonRunning = Boolean(daemonStatus?.running);

  const handleRefresh = useCallback(async () => {
    const expectedKey = targetKeyRef.current;
    setManualRefreshing(true);
    setGuardError(null);
    try {
      await Promise.all([
        refreshDaemonStatus(accountScope),
        refreshVetoActions(accountScope),
      ]);
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      setGuardError(t('agent.bots.trust.guardToggleFailed', { error: errorMessageOf(error) }));
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setManualRefreshing(false);
      }
    }
  }, [accountScope, refreshDaemonStatus, refreshVetoActions, t]);

  const handleToggleDaemon = async () => {
    const expectedKey = targetKey;
    const nextEnabled = !daemonEnabled;
    setTogglingDaemon(true);
    setGuardError(null);
    try {
      await setDaemonEnabled(accountScope, nextEnabled);
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      toast.success(
        nextEnabled
          ? t('agent.bots.trust.guardEnabledToast')
          : t('agent.bots.trust.guardPausedToast'),
      );
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.guardToggleFailed', { error: errorMessageOf(error) });
      setGuardError(msg);
      toast.error(msg);
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setTogglingDaemon(false);
      }
    }
  };

  const handleApplyRecommendation = async () => {
    if (recommendation.direction === 'hold') return;
    const expectedKey = targetKey;
    const nextTier = recommendation.suggestedTier;
    const tierLabel = t(TIER_LABEL_KEYS[nextTier]);
    setApplyingTier(true);
    setTierError(null);
    try {
      if (nextTier === 'readonly') {
        await onApplyPermissionMode?.('readonly');
        setBotVetoPreference(accountScope, bot.id, { optimisticMode: false });
      } else if (nextTier === 'confirm') {
        if (bot.permissionMode !== 'confirm') {
          await onApplyPermissionMode?.('confirm');
        }
        setBotVetoPreference(accountScope, bot.id, { optimisticMode: false });
      } else if (nextTier === 'optimistic_veto') {
        if (bot.permissionMode !== 'confirm') {
          await onApplyPermissionMode?.('confirm');
        }
        setBotVetoPreference(accountScope, bot.id, { optimisticMode: true });
      } else if (nextTier === 'autonomous') {
        await onApplyPermissionMode?.('autonomous');
        setBotVetoPreference(accountScope, bot.id, { optimisticMode: false });
      }
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      toast.success(t('agent.bots.trust.recommendAppliedToast', { tier: tierLabel }));
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.recommendApplyFailed', { error: errorMessageOf(error) });
      setTierError(msg);
      toast.error(msg);
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setApplyingTier(false);
      }
    }
  };

  const handleCancelVeto = async (item: BotVetoActionRecord) => {
    const expectedKey = targetKey;
    setBusyVetoId(item.id);
    setQueueError(null);
    try {
      await cancelVeto(accountScope, item.id, 'user_vetoed_in_studio');
      syncLinkedLookAroundSuggestions(accountScope, normalizedScope, item.id, 'vetoed');
      try {
        recordBotOutcome(accountScope, item.botId, 'vetoed');
      } catch {
        // Non-fatal metric update failure
      }
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      toast.success(t('agent.bots.trust.queueVetoedToast', { title: item.title }));
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.queueActionFailed', { error: errorMessageOf(error) });
      setQueueError(msg);
      toast.error(msg);
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setBusyVetoId(null);
      }
    }
  };

  const handleApproveNow = async (item: BotVetoActionRecord) => {
    const expectedKey = targetKey;
    setBusyVetoId(item.id);
    setQueueError(null);
    try {
      await approveVetoNow(accountScope, item.id);
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        toast.success(t('agent.bots.trust.queueApprovedToast', { title: item.title }));
      }
      let refreshedActions: BotVetoActionRecord[] | undefined;
      try {
        await drainReadyVetoActions(accountScope);
      } finally {
        refreshedActions = await refreshVetoActions(accountScope).catch(() => undefined);
        syncSettledVetoSuggestionById(accountScope, normalizedScope, item.id, refreshedActions);
        await refreshDaemonStatus(accountScope).catch(() => undefined);
      }
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.queueActionFailed', { error: errorMessageOf(error) });
      setQueueError(msg);
      toast.error(msg);
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setBusyVetoId(null);
      }
    }
  };

  const handleExecuteReady = async (item: BotVetoActionRecord) => {
    const expectedKey = targetKey;
    setBusyVetoId(item.id);
    setQueueError(null);
    try {
      const result = await drainReadyVetoActions(accountScope);
      const refreshedActions = await refreshVetoActions(accountScope).catch(() => undefined);
      syncSettledVetoSuggestionById(accountScope, normalizedScope, item.id, refreshedActions);
      await refreshDaemonStatus(accountScope).catch(() => undefined);
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      if (result.errors.length > 0 && result.executedCount === 0) {
        const msg = t('agent.bots.trust.queueActionFailed', { error: result.errors[0] });
        setQueueError(msg);
        toast.error(msg);
      } else {
        toast.success(
          t('agent.bots.trust.queueDrainedToast', {
            executed: result.executedCount,
            failed: result.failedCount,
          }),
        );
      }
    } catch (error) {
      if (!mountedRef.current || targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.queueActionFailed', { error: errorMessageOf(error) });
      setQueueError(msg);
      toast.error(msg);
    } finally {
      if (mountedRef.current && targetKeyRef.current === expectedKey) {
        setBusyVetoId(null);
      }
    }
  };

  const handleUpgradeCandidate = async (candidate: RecurrentCorrectionCandidate) => {
    const expectedKey = targetKey;
    const trimmedWorkspace = escalatorWorkspace.trim();
    if (!trimmedWorkspace) {
      setEscalatorNotice(null);
      setEscalatorError(t('agent.bots.trust.escalatorWorkspaceRequired'));
      return;
    }

    setUpgradingCandidateId(candidate.id);
    setEscalatorNotice(null);
    setEscalatorError(null);
    try {
      const res = await promoteRecurrentCorrectionToWorker({
        accountScope,
        botId: bot.id,
        candidate,
        workspaceRoot: trimmedWorkspace,
        useVetoWindow: optimisticMode,
        delaySeconds: currentDelaySeconds,
      });
      if (targetKeyRef.current !== expectedKey) return;
      const notice =
        res.mode === 'veto_queued'
          ? t('agent.bots.trust.escalatorQueuedNotice', { refId: res.refId })
          : t('agent.bots.trust.escalatorDispatchedNotice', { refId: res.refId });
      setEscalatorNotice(notice);
      toast.success(notice);
      if (res.mode === 'veto_queued') {
        void refreshVetoActions(accountScope).catch(() => undefined);
        void refreshDaemonStatus(accountScope).catch(() => undefined);
      }
    } catch (error) {
      if (targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.escalatorFailed', { error: errorMessageOf(error) });
      setEscalatorError(msg);
      toast.error(msg);
    } finally {
      if (targetKeyRef.current === expectedKey) {
        setUpgradingCandidateId(null);
      }
    }
  };

  const handleRunNarrowPrPlanner = async (startStageOne: boolean) => {
    const expectedKey = targetKey;
    const trimmedTitle = prTitle.trim();
    const trimmedGoal = prGoal.trim();
    const trimmedWorkspace = prWorkspace.trim();
    if (!trimmedTitle || !trimmedGoal || !trimmedWorkspace) {
      setPlannerNotice(null);
      setPlannerError(t('agent.bots.trust.narrowPrValidationRequired'));
      return;
    }

    const maxFiles = parsePositiveBudgetInt(prMaxFiles, DEFAULT_NARROW_PR_BUDGET.maxFiles);
    const maxChangedLines = parsePositiveBudgetInt(
      prMaxLines,
      DEFAULT_NARROW_PR_BUDGET.maxChangedLines,
    );

    setPlannerBusyMode(startStageOne ? 'launch' : 'preview');
    setPlannerNotice(null);
    setPlannerError(null);
    try {
      const res = await planAndStartNarrowPrPipeline({
        accountScope,
        botId: bot.id,
        title: trimmedTitle,
        goal: trimmedGoal,
        workspaceRoot: trimmedWorkspace,
        coderAgentId:
          bot.engineKind === 'acp' && bot.engineAgentId ? bot.engineAgentId : undefined,
        availableAgents: availableAcpAgents,
        maxFiles,
        maxChangedLines,
        startStageOne,
        useVetoWindow: optimisticMode,
        delaySeconds: currentDelaySeconds,
      });
      if (targetKeyRef.current !== expectedKey) return;
      setPlannedResult(res.plan);

      let notice: string;
      if (res.mode === 'veto_queued' && res.refId) {
        notice = t('agent.bots.trust.narrowPrQueuedNotice', { refId: res.refId });
        void refreshVetoActions(accountScope).catch(() => undefined);
        void refreshDaemonStatus(accountScope).catch(() => undefined);
      } else if (res.mode === 'dispatched' && res.refId) {
        notice = t('agent.bots.trust.narrowPrDispatchedNotice', { refId: res.refId });
      } else {
        notice = t('agent.bots.trust.narrowPrPlannedNotice', {
          maxFiles: res.plan.budget.maxFiles,
          maxLines: res.plan.budget.maxChangedLines,
        });
      }
      setPlannerNotice(notice);
      if (startStageOne) {
        toast.success(notice);
      }
    } catch (error) {
      if (targetKeyRef.current !== expectedKey) return;
      const msg = t('agent.bots.trust.narrowPrFailed', { error: errorMessageOf(error) });
      setPlannerError(msg);
      toast.error(msg);
    } finally {
      if (targetKeyRef.current === expectedKey) {
        setPlannerBusyMode(null);
      }
    }
  };

  const guardStatusLabel = !daemonEnabled
    ? t('agent.bots.trust.guardStatusPaused')
    : daemonRunning
      ? t('agent.bots.trust.guardStatusActive')
      : t('agent.bots.trust.guardStatusEnabledIdle');

  const guardDotClass = !daemonEnabled
    ? 'bg-ink-3'
    : daemonRunning
      ? 'bg-success'
      : 'bg-primary';

  const recommendationReasonKey =
    REASON_CODE_KEYS[recommendation.reasonCode] ?? 'agent.bots.trust.reason.fallback';

  return (
    <div className="space-y-4">
      {/* 0. Scheduled Proactive Look Around & Auto-Veto Config */}
      <BotLookAroundSettingsCard accountScope={accountScope} botId={bot.id} />

      {/* 1. Background Guard Status Bar */}
      <section className="rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${guardDotClass}`}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-xs font-semibold text-ink">
                  {t('agent.bots.trust.guardTitle')}
                </h4>
                <span
                  className={`rounded-full px-2 py-0.5 text-2xs font-medium ${
                    daemonEnabled
                      ? daemonRunning
                        ? 'bg-success/15 text-success'
                        : 'bg-primary-light text-primary'
                      : 'bg-fill-2 text-ink-3'
                  }`}
                >
                  {guardStatusLabel}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={manualRefreshing}
              aria-label={t('agent.bots.trust.guardRefreshAria')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-line bg-surface-2 text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
            >
              <RefreshCw
                size={12}
                className={manualRefreshing ? 'animate-spin' : undefined}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={daemonEnabled}
              aria-label={t('agent.bots.trust.guardToggleAria')}
              disabled={togglingDaemon}
              onClick={() => void handleToggleDaemon()}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition active:scale-[0.98] disabled:opacity-50 ${
                daemonEnabled
                  ? 'border-line bg-surface-2 text-ink-2 hover:border-warning/40 hover:text-warning'
                  : 'border-primary/40 bg-primary text-white hover:bg-primary-hover'
              }`}
            >
              {togglingDaemon ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : null}
              <span>
                {daemonEnabled
                  ? t('agent.bots.trust.guardToggleOn')
                  : t('agent.bots.trust.guardToggleOff')}
              </span>
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-3 py-2">
            <div className="text-xs text-ink-3">{t('agent.bots.trust.guardMailboxPending')}</div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">
              {totalMailboxPendingCount}
            </div>
          </div>
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-3 py-2">
            <div className="text-xs text-ink-3">{t('agent.bots.trust.guardVetoPending')}</div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-warning">
              {totalPendingCount}
            </div>
          </div>
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-3 py-2">
            <div className="text-xs text-ink-3">{t('agent.bots.trust.guardVetoReady')}</div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-primary">
              {totalReadyCount}
            </div>
          </div>
        </div>

        {daemonStatus?.lastError ? (
          <div
            role="alert"
            className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-2 text-xs text-warning"
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {t('agent.bots.trust.guardLastError', { error: daemonStatus.lastError })}
            </span>
          </div>
        ) : null}

        {guardError ? (
          <div
            role="alert"
            className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger"
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{guardError}</span>
          </div>
        ) : null}
      </section>

      {/* 2. Trust Ladder & Optimistic Veto Config */}
      <section className="space-y-3.5 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
        <div>
          <div className="flex items-center gap-1.5">
            <ShieldCheck size={14} className="text-primary" aria-hidden="true" />
            <h4 className="text-xs font-semibold text-ink">{t('agent.bots.trust.ladderTitle')}</h4>
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
            {t('agent.bots.trust.ladderDesc')}
          </p>
        </div>

        {/* 4-step tier pill bar */}
        <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {BOT_TRUST_TIERS.map((tier, index) => {
            const currentIndex = BOT_TRUST_TIERS.indexOf(currentTier);
            const isCurrent = tier === currentTier;
            const isPassed = index < currentIndex;
            const label = t(TIER_LABEL_KEYS[tier]);
            return (
              <li
                key={tier}
                aria-current={isCurrent ? 'step' : undefined}
                aria-label={t('agent.bots.trust.tierStepAria', { step: index + 1, label })}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition ${
                  isCurrent
                    ? 'border-primary/50 bg-primary-light text-primary shadow-raise'
                    : isPassed
                      ? 'border-line bg-surface-2 text-ink'
                      : 'border-line-soft bg-surface-2/50 text-ink-3'
                }`}
              >
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-2xs font-semibold tabular-nums ${
                    isCurrent
                      ? 'bg-primary text-white'
                      : isPassed
                        ? 'bg-success/20 text-success'
                        : 'bg-fill-2 text-ink-3'
                  }`}
                >
                  {index + 1}
                </span>
                <span className="truncate">{label}</span>
              </li>
            );
          })}
        </ol>

        {/* Stats grid */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-2.5 py-2">
            <div className="truncate text-xs text-ink-3">
              {t('agent.bots.trust.statDeliveries')}
            </div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">
              {botStats.deliveries}
            </div>
          </div>
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-2.5 py-2">
            <div className="truncate text-xs text-ink-3">
              {t('agent.bots.trust.statPassRate')}
            </div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-success">
              {formatPercent(recommendation.passRate)}
            </div>
          </div>
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-2.5 py-2">
            <div className="truncate text-xs text-ink-3">
              {t('agent.bots.trust.statVetoRate')}
            </div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-warning">
              {formatPercent(recommendation.vetoRate)}
            </div>
          </div>
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-2.5 py-2">
            <div className="truncate text-xs text-ink-3">
              {t('agent.bots.trust.statRevertRate')}
            </div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-danger">
              {formatPercent(recommendation.revertRate)}
            </div>
          </div>
          <div className="rounded-xl border border-line-soft bg-surface-2/70 px-2.5 py-2">
            <div className="truncate text-xs text-ink-3">
              {t('agent.bots.trust.statConsecutiveClean')}
            </div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">
              {botStats.consecutiveClean}
            </div>
          </div>
        </div>

        {/* Dynamic Recommendation Banner */}
        {recommendation.direction !== 'hold' ? (
          <div
            className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 ${
              recommendation.direction === 'upgrade'
                ? 'border-success/35 bg-success/10'
                : 'border-warning/40 bg-warning/10'
            }`}
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {recommendation.direction === 'upgrade' ? (
                <ArrowUpRight size={15} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
              ) : (
                <ArrowDownRight
                  size={15}
                  className="mt-0.5 shrink-0 text-warning"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <div
                  className={`text-xs font-semibold ${
                    recommendation.direction === 'upgrade' ? 'text-success' : 'text-warning'
                  }`}
                >
                  {recommendation.direction === 'upgrade'
                    ? t('agent.bots.trust.recommendUpgradeTitle', {
                        tier: t(TIER_LABEL_KEYS[recommendation.suggestedTier]),
                      })
                    : t('agent.bots.trust.recommendDowngradeTitle', {
                        tier: t(TIER_LABEL_KEYS[recommendation.suggestedTier]),
                      })}
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-ink-2">
                  {t(recommendationReasonKey)}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={applyingTier}
              onClick={() => void handleApplyRecommendation()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
            >
              {applyingTier ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : null}
              <span>
                {applyingTier
                  ? t('agent.bots.trust.recommendApplyingBtn')
                  : t('agent.bots.trust.recommendApplyBtn')}
              </span>
            </button>
          </div>
        ) : null}

        {tierError ? (
          <div
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger"
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{tierError}</span>
          </div>
        ) : null}

        {/* Optimistic Veto Toggle & Delay Presets */}
        <div className="space-y-3 border-t border-line-soft pt-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-ink">
                {t('agent.bots.trust.optimisticToggleLabel')}
              </div>
              <p className="mt-0.5 text-xs text-ink-3">
                {t('agent.bots.trust.optimisticToggleHint')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={optimisticMode}
              aria-label={t('agent.bots.trust.optimisticToggleLabel')}
              onClick={() =>
                setBotVetoPreference(accountScope, bot.id, { optimisticMode: !optimisticMode })
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                optimisticMode ? 'bg-primary' : 'bg-fill-2 border border-line'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                  optimisticMode ? 'translate-x-4.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-2">
              {t('agent.bots.trust.delayLabel')}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {VETO_DELAY_PRESETS.map((preset) => {
                const selected = currentDelaySeconds === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      setBotVetoPreference(accountScope, bot.id, { delaySeconds: preset })
                    }
                    className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-xs font-medium tabular-nums transition ${
                      selected
                        ? 'border-primary/50 bg-primary-light text-primary shadow-raise'
                        : 'border-line bg-surface-2 text-ink-2 hover:border-line-hover hover:text-ink'
                    }`}
                  >
                    {t(DELAY_PRESET_KEYS[preset])}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 3. Active Veto Countdown Queue */}
      <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Clock size={14} className="text-warning" aria-hidden="true" />
            <h4 className="text-xs font-semibold text-ink">{t('agent.bots.trust.queueTitle')}</h4>
            {activeQueueItems.length > 0 ? (
              <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning">
                {activeQueueItems.length}
              </span>
            ) : null}
          </div>

          <div className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
            <button
              type="button"
              aria-pressed={!showAllBots}
              onClick={() => setShowAllBots(false)}
              className={`h-6 rounded-md px-2 text-xs font-medium transition ${
                !showAllBots ? 'bg-ink text-surface-1 shadow-raise' : 'text-ink-2 hover:text-ink'
              }`}
            >
              {t('agent.bots.trust.queueFilterCurrent')}
            </button>
            <button
              type="button"
              aria-pressed={showAllBots}
              onClick={() => setShowAllBots(true)}
              className={`h-6 rounded-md px-2 text-xs font-medium transition ${
                showAllBots ? 'bg-ink text-surface-1 shadow-raise' : 'text-ink-2 hover:text-ink'
              }`}
            >
              {t('agent.bots.trust.queueFilterAll')}
            </button>
          </div>
        </div>

        {queueError ? (
          <div
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger"
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{queueError}</span>
          </div>
        ) : null}

        {activeQueueItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface-2/60 px-4 py-5 text-center text-xs text-ink-3">
            {t('agent.bots.trust.queueEmpty')}
          </div>
        ) : (
          <div className="space-y-2">
            {activeQueueItems.map((item) => {
              const isPending = item.status === 'pending';
              const isBusy = busyVetoId === item.id;
              const countdown = isPending ? formatVetoCountdown(item.expiresAt, nowMs) : null;
              return (
                <article
                  key={item.id}
                  className="rounded-xl border border-warning/35 bg-surface-2/85 p-3 shadow-raise"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                          {t(ACTION_KIND_KEYS[item.kind])}
                        </span>
                        <span className="truncate text-xs font-semibold text-ink">
                          {item.title}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-2">
                        {item.summary}
                      </p>
                      {showAllBots && item.botId !== bot.id ? (
                        <div className="mt-1 font-mono text-xs text-ink-3">
                          {t('agent.bots.trust.botLabel', { botId: item.botId })}
                        </div>
                      ) : null}
                    </div>

                    <div className="shrink-0">
                      {isPending && countdown ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning">
                          <Clock size={10} aria-hidden="true" />
                          {countdown.expired
                            ? t('agent.bots.trust.queueExpiredLabel')
                            : t('agent.bots.trust.queueCountdownLabel', {
                                remaining: countdown.label,
                              })}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                          {t('agent.bots.trust.queueReadyBadge')}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
                    {isPending ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleCancelVeto(item)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-danger/35 bg-danger/10 px-2.5 text-xs font-medium text-danger transition hover:bg-danger/20 active:scale-[0.98] disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <Ban size={11} aria-hidden="true" />
                          )}
                          <span>{t('agent.bots.trust.queueVetoBtn')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApproveNow(item)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <Play size={11} aria-hidden="true" />
                          )}
                          <span>{t('agent.bots.trust.queueRunNowBtn')}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleExecuteReady(item)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Play size={11} aria-hidden="true" />
                        )}
                        <span>{t('agent.bots.trust.queueExecuteReadyBtn')}</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {recentHistoryItems.length > 0 ? (
          <div className="space-y-1.5 border-t border-line-soft pt-3">
            <div className="text-xs font-medium text-ink-3">
              {t('agent.bots.trust.queueRecentTitle')}
            </div>
            <div className="space-y-1">
              {recentHistoryItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-2/50 px-2.5 py-1.5 text-xs"
                >
                  <span className="min-w-0 truncate text-ink-2">{item.title}</span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium ${
                      item.status === 'executed'
                        ? 'bg-success/15 text-success'
                        : item.status === 'vetoed'
                          ? 'bg-warning/15 text-warning'
                          : 'bg-danger/15 text-danger'
                    }`}
                  >
                    {t(ACTION_STATUS_KEYS[item.status])}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      {/* 4A. Recurrent Mistake Escalator */}
      <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <Wrench size={14} className="text-primary" aria-hidden="true" />
              <h4 className="text-xs font-semibold text-ink">
                {t('agent.bots.trust.escalatorTitle')}
              </h4>
              {recurrentCandidates.length > 0 ? (
                <span className="rounded-full bg-primary-light px-2 py-0.5 text-2xs font-medium tabular-nums text-primary">
                  {recurrentCandidates.length}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
              {t('agent.bots.trust.escalatorDesc')}
            </p>
          </div>
        </div>

        <label className="block text-xs font-medium text-ink-2">
          <span>{t('agent.bots.trust.escalatorWorkspaceLabel')}</span>
          <input
            type="text"
            value={escalatorWorkspace}
            onChange={(event) => {
              setEscalatorError(null);
              setEscalatorWorkspace(event.target.value);
            }}
            placeholder={t('agent.bots.trust.escalatorWorkspacePlaceholder')}
            className="mt-1 h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
          />
        </label>

        {escalatorError ? (
          <div
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger"
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{escalatorError}</span>
          </div>
        ) : null}

        {escalatorNotice ? (
          <div
            role="status"
            className="flex items-start gap-1.5 rounded-lg border border-success/35 bg-success/10 px-2.5 py-2 text-xs text-success"
          >
            <CheckCircle2 size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{escalatorNotice}</span>
          </div>
        ) : null}

        {recurrentCandidates.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface-2/60 px-4 py-4 text-center text-xs text-ink-3">
            {t('agent.bots.trust.escalatorEmpty')}
          </div>
        ) : (
          <div className="space-y-2">
            {recurrentCandidates.map((candidate) => {
              const isUpgrading = upgradingCandidateId === candidate.id;
              return (
                <article
                  key={candidate.id}
                  className="rounded-xl border border-line bg-surface-2/80 p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold tabular-nums text-warning">
                          {t('agent.bots.trust.escalatorCountBadge', { count: candidate.count })}
                        </span>
                        <span className="rounded-full bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                          {t(HARD_RULE_TARGET_KEYS[candidate.suggestedTarget])}
                        </span>
                        {candidate.latestDate ? (
                          <span className="text-xs text-ink-3 tabular-nums">
                            {t('agent.bots.trust.escalatorLatestDate', {
                              date: candidate.latestDate,
                            })}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs font-medium leading-relaxed text-ink">
                        {candidate.topic}
                      </p>
                      {candidate.sampleLines.length > 0 ? (
                        <div className="space-y-0.5 rounded-lg bg-surface-3/70 px-2 py-1.5 font-mono text-xs text-ink-3">
                          {candidate.sampleLines.slice(0, 2).map((line, idx) => (
                            <div key={`${candidate.id}-${idx}`} className="truncate">
                              {line}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      disabled={upgradingCandidateId !== null}
                      onClick={() => void handleUpgradeCandidate(candidate)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                    >
                      {isUpgrading ? (
                        <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles size={11} aria-hidden="true" />
                      )}
                      <span>
                        {isUpgrading
                          ? t('agent.bots.trust.escalatorUpgradingBtn')
                          : t('agent.bots.trust.escalatorUpgradeBtn')}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* 4B. Compact Collapsible pstack Narrow PR Planner */}
      <section className="rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
        <button
          type="button"
          aria-expanded={plannerOpen}
          onClick={() => setPlannerOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <GitPullRequest size={14} className="text-primary" aria-hidden="true" />
              <h4 className="text-xs font-semibold text-ink">
                {t('agent.bots.trust.narrowPrTitle')}
              </h4>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
              {t('agent.bots.trust.narrowPrDesc')}
            </p>
          </div>
          <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2">
            {plannerOpen ? (
              <>
                <ChevronDown size={13} aria-hidden="true" />
                <span>{t('agent.bots.trust.narrowPrToggleCollapse')}</span>
              </>
            ) : (
              <>
                <ChevronRight size={13} aria-hidden="true" />
                <span>{t('agent.bots.trust.narrowPrToggleExpand')}</span>
              </>
            )}
          </span>
        </button>

        {plannerOpen ? (
          <div className="mt-3.5 space-y-3 border-t border-line-soft pt-3.5">
            {plannerError ? (
              <div
                role="alert"
                className="flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger"
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{plannerError}</span>
              </div>
            ) : null}

            {plannerNotice ? (
              <div
                role="status"
                className="flex items-start gap-1.5 rounded-lg border border-success/35 bg-success/10 px-2.5 py-2 text-xs text-success"
              >
                <CheckCircle2 size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{plannerNotice}</span>
              </div>
            ) : null}

            <label className="block text-xs font-medium text-ink-2">
              <span>{t('agent.bots.trust.narrowPrFieldTitle')}</span>
              <input
                type="text"
                value={prTitle}
                onChange={(event) => {
                  setPlannerError(null);
                  setPrTitle(event.target.value);
                }}
                placeholder={t('agent.bots.trust.narrowPrFieldTitlePlaceholder')}
                className="mt-1 h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
              />
            </label>

            <label className="block text-xs font-medium text-ink-2">
              <span>{t('agent.bots.trust.narrowPrFieldGoal')}</span>
              <textarea
                rows={2}
                value={prGoal}
                onChange={(event) => {
                  setPlannerError(null);
                  setPrGoal(event.target.value);
                }}
                placeholder={t('agent.bots.trust.narrowPrFieldGoalPlaceholder')}
                className="mt-1 w-full resize-y rounded-lg border border-line bg-surface-2 p-2.5 text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
              />
            </label>

            <div className="grid gap-2.5 sm:grid-cols-4">
              <label className="block text-xs font-medium text-ink-2 sm:col-span-2">
                <span>{t('agent.bots.trust.narrowPrFieldWorkspace')}</span>
                <input
                  type="text"
                  value={prWorkspace}
                  onChange={(event) => {
                    setPlannerError(null);
                    setPrWorkspace(event.target.value);
                  }}
                  placeholder={t('agent.bots.trust.narrowPrFieldWorkspacePlaceholder')}
                  className="mt-1 h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
                />
              </label>

              <label className="block text-xs font-medium text-ink-2">
                <span>{t('agent.bots.trust.narrowPrFieldMaxFiles')}</span>
                <input
                  type="number"
                  min={1}
                  value={prMaxFiles}
                  onChange={(event) => setPrMaxFiles(event.target.value)}
                  className="mt-1 h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs tabular-nums text-ink outline-none transition focus:border-primary"
                />
              </label>

              <label className="block text-xs font-medium text-ink-2">
                <span>{t('agent.bots.trust.narrowPrFieldMaxLines')}</span>
                <input
                  type="number"
                  min={1}
                  value={prMaxLines}
                  onChange={(event) => setPrMaxLines(event.target.value)}
                  className="mt-1 h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs tabular-nums text-ink outline-none transition focus:border-primary"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={plannerBusyMode !== null}
                onClick={() => void handleRunNarrowPrPlanner(false)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink active:scale-[0.98] disabled:opacity-50"
              >
                {plannerBusyMode === 'preview' ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : null}
                <span>
                  {plannerBusyMode === 'preview'
                    ? t('agent.bots.trust.narrowPrPreviewingBtn')
                    : t('agent.bots.trust.narrowPrPreviewBtn')}
                </span>
              </button>
              <button
                type="button"
                disabled={plannerBusyMode !== null}
                onClick={() => void handleRunNarrowPrPlanner(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:opacity-50"
              >
                {plannerBusyMode === 'launch' ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Play size={12} aria-hidden="true" />
                )}
                <span>
                  {plannerBusyMode === 'launch'
                    ? t('agent.bots.trust.narrowPrLaunchingBtn')
                    : t('agent.bots.trust.narrowPrLaunchBtn')}
                </span>
              </button>
            </div>

            {plannedResult ? (
              <div className="space-y-2.5 rounded-xl border border-line bg-surface-2/80 p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium ${
                      plannedResult.reviewer.heterogeneous
                        ? 'bg-success/15 text-success'
                        : 'bg-warning/15 text-warning'
                    }`}
                  >
                    {plannedResult.reviewer.heterogeneous ? (
                      <ShieldCheck size={11} aria-hidden="true" />
                    ) : (
                      <ShieldAlert size={11} aria-hidden="true" />
                    )}
                    {plannedResult.reviewer.heterogeneous
                      ? t('agent.bots.trust.narrowPrReviewerHetero', {
                          reviewer:
                            plannedResult.reviewer.reviewerName ||
                            plannedResult.reviewer.reviewerAgentId,
                        })
                      : t('agent.bots.trust.narrowPrReviewerFallback', {
                          reviewer:
                            plannedResult.reviewer.reviewerName ||
                            plannedResult.reviewer.reviewerAgentId,
                        })}
                  </span>

                  <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium tabular-nums text-ink-2">
                    {t('agent.bots.trust.narrowPrBudgetBadge', {
                      maxFiles: plannedResult.budget.maxFiles,
                      maxLines: plannedResult.budget.maxChangedLines,
                    })}
                  </span>
                </div>

                <ol className="grid gap-1.5 sm:grid-cols-2">
                  {plannedResult.stages.map((stage) => (
                    <li
                      key={stage.id}
                      className="rounded-lg border border-line-soft bg-surface-4/90 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary-light text-2xs font-semibold tabular-nums text-primary">
                            {stage.order}
                          </span>
                          <span className="truncate text-xs font-semibold text-ink">
                            {t(NARROW_PR_STAGE_KEYS[stage.id])}
                          </span>
                        </div>
                        {stage.readOnly ? (
                          <span className="shrink-0 rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs text-ink-3">
                            {t('agent.bots.trust.narrowPrReadOnlyBadge')}
                          </span>
                        ) : null}
                      </div>
                      {stage.assignedAgentId ? (
                        <div className="mt-1 truncate font-mono text-xs text-ink-3">
                          {t('agent.bots.trust.narrowPrStageAgent', {
                            agent: stage.assignedAgentId,
                          })}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

export default BotTrustVetoPanel;
