import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Check, CheckCircle2, Clock, ExternalLink, FileSearch,
  Loader2, MessageSquareText, PanelLeft, RefreshCw, RotateCcw, ShieldAlert, Sparkles, X, Zap,
} from 'lucide-react';
import { DEFAULT_PROACTIVE_QUIET_HOURS, runBotLookAround } from '../agent/botLookAroundRuntime';
import {
  approveDecisionItem, isKetchupWorkspaceScope, openDecisionOrigin, openRunningItemContext, prepareKetchupQuestion,
  requestShippedRollback, vetoDecisionItemWithReason,
} from '../agent/ketchupActions';
import { useAllFollowupRecords } from '../agent/messageFollowupRecords';
import { buildChangesSinceAwayDigest, extractDecisionQuickOptions } from '../agent/workDelegationContinuity';
import { useT, type MessageKey, type TranslateFn } from '../i18n';
import PartnerChooser from './PartnerChooser';
import PartnerAvatar from './PartnerAvatar';
import {
  computeLookAroundNextSlot, containsAnySecret, DEFAULT_BOT_LOOK_AROUND_SETTING,
  isSafeSuggestionLinkUrl, isWithinQuietHours, startOfLocalDayMs,
  type BotLookAroundBotState, type BotLookAroundRunRecord, type BotProactiveSuggestion,
} from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID, isDefaultBuiltinBotName, type BotProfileRecord } from '../lib/botProfiles';
import { formatVetoCountdown, type BotVetoActionRecord } from '../lib/botTrustLadder';
import {
  buildKetchupFeed, canDeferKetchupItem, closedKetchupCardIds, clusterRecurrentVetoReasons,
  ketchupDeferralKey, RECURRENT_VETO_THRESHOLD, VETO_REASON_TAGS,
  type DecisionCategory, type DecisionItem, type DecisionRecommendationCode, type DecisionRiskReasonCode,
  type KetchupAttentionInput, type KetchupCompletedCardInput, type KetchupRunningInput,
  type PredicateStageId, type RunningPredicateItem, type ShippedOutcomeItem, type VetoReasonTag,
} from '../lib/ketchupFeed';
import { useAcpAgents, type AcpManagedSessionState } from '../stores/acpAgents';
import { useAgentAttention } from '../stores/agentAttention';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { useButlerCognition } from '../stores/butlerCognition';
import { useKetchupLater } from '../stores/ketchupLater';
import { useActivePartner } from '../stores/partners';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useChat } from '../stores/chat';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useVetoFeedback } from '../stores/vetoFeedback';
import { useWorkLedger } from '../stores/workLedger';
import { KetchupGoalBar } from './KetchupGoalBar';

export interface KetchupHomeSurfaceProps { accountScope?: string }

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DAY_MS = 24 * 3_600_000;
const EMPTY_BOTS: readonly BotProfileRecord[] = [];
const EMPTY_VETOS: readonly BotVetoActionRecord[] = [];
const EMPTY_SUGGESTIONS: readonly BotProactiveSuggestion[] = [];
const EMPTY_STATES: Record<string, BotLookAroundBotState> = {};
const EMPTY_RUNNING: Record<string, boolean> = {};

const PILL_BASE = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-semibold';
const ROSE_TONE = 'bg-rose-500/12 text-rose-600 dark:text-rose-400';
const WARN_TONE = 'bg-warning/15 text-warning';
const PRIMARY_TONE = 'bg-primary/12 text-primary';
const GREEN_TONE = 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400';
const KBD_CLS = 'inline-flex h-4 min-w-4 items-center justify-center rounded border border-line bg-surface-4 px-1 font-mono text-2xs text-ink-2';
const GHOST_SM = 'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink';

const REC_KEYS: Record<DecisionRecommendationCode, MessageKey> = {
  approve_execute: 'agent.ketchup.rec.approve_execute', run_now: 'agent.ketchup.rec.run_now',
  start_fix: 'agent.ketchup.rec.start_fix', review_draft: 'agent.ketchup.rec.review_draft',
  answer_decision: 'agent.ketchup.rec.answer_decision', open_origin: 'agent.ketchup.rec.open_origin',
};
const RISK_KEYS: Record<DecisionRiskReasonCode, MessageKey> = {
  external_push_or_reply: 'agent.ketchup.risk.external_push_or_reply', permission_approval: 'agent.ketchup.risk.permission_approval',
  worktree_auto_fix: 'agent.ketchup.risk.worktree_auto_fix', readonly_suggestion: 'agent.ketchup.risk.readonly_suggestion',
  followup_decision: 'agent.ketchup.risk.followup_decision', insight_review: 'agent.ketchup.risk.insight_review',
};
const REASON_KEYS: Record<VetoReasonTag, MessageKey> = {
  scope_too_wide: 'agent.ketchup.reason.scope_too_wide', no_red_repro: 'agent.ketchup.reason.no_red_repro',
  wrong_module: 'agent.ketchup.reason.wrong_module', false_positive: 'agent.ketchup.reason.false_positive',
  style_mismatch: 'agent.ketchup.reason.style_mismatch', skip_only: 'agent.ketchup.reason.skip_only',
};
const STAGE_KEYS: Record<PredicateStageId, MessageKey> = {
  repro: 'agent.ketchup.stage.repro', minimal_fix: 'agent.ketchup.stage.minimal_fix',
  review: 'agent.ketchup.stage.review', verify: 'agent.ketchup.stage.verify',
};
const CATEGORY_BADGES: Record<Exclude<DecisionCategory, 'veto_countdown'>, { key: MessageKey; tone: string }> = {
  irreversible_call: { key: 'agent.ketchup.badgeIrreversible', tone: ROSE_TONE },
  permission: { key: 'agent.ketchup.badgePermission', tone: ROSE_TONE },
  followup: { key: 'agent.ketchup.badgeFollowup', tone: PRIMARY_TONE },
  suggestion: { key: 'agent.ketchup.badgeSuggestion', tone: PRIMARY_TONE },
};

function formatClockTime(timestampMs: number, nowMs: number, t: TranslateFn): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const diffDays = Math.round((startOfLocalDayMs(timestampMs) - startOfLocalDayMs(nowMs)) / DAY_MS);
  if (diffDays === 0) return time;
  if (diffDays === -1) return t('agent.bots.upNext.yesterdayTime', { time });
  if (diffDays === 1) return t('agent.bots.upNext.tomorrowTime', { time });
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${time}`;
}

function findLatestRunEnd(runs?: readonly BotLookAroundRunRecord[]): number | undefined {
  let latest: number | undefined;
  for (const r of runs ?? []) {
    if (typeof r.endedAt === 'number' && Number.isFinite(r.endedAt) && (latest === undefined || r.endedAt > latest)) latest = r.endedAt;
  }
  return latest;
}

function isIgnoredKeyTarget(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  if (node.closest('[role="dialog"], input, textarea, select, button, a, [contenteditable]')) return true;
  return node instanceof HTMLElement && node.isContentEditable;
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"], [aria-modal="true"]'));
}

function isVetoDisabledItem(item: DecisionItem): boolean {
  return item.sourceKind === 'attention' || item.sourceKind === 'away_decision'
    || (item.sourceKind === 'veto' && item.vetoStatus === 'ready_to_execute');
}

function primaryAction(item: DecisionItem) {
  if (item.sourceKind === 'veto') return item.isIrreversible ? 'approve' : 'run';
  if (item.sourceKind === 'attention') return item.category === 'permission' ? 'permission' : 'attention';
  if (item.sourceKind === 'suggestion' && item.suggestionKind !== 'work_blocked' && item.askPrompt) {
    return item.recommendationCode === 'start_fix' ? 'repair' : 'task';
  }
  return item.cardId || item.sessionKey || item.rid ? 'origin' : 'discuss';
}

function decisionGuidance(item: DecisionItem, action: ReturnType<typeof primaryAction>): [MessageKey, MessageKey] {
  if (action === 'permission') return ['agent.ketchup.rec.inspectPermission', 'agent.ketchup.risk.permission_approval'];
  if (action === 'attention') return ['agent.ketchup.rec.inspectSource', 'agent.ketchup.risk.followup_decision'];
  if (item.quickOptions?.length) {
    return ['agent.ketchup.rec.choose', item.sourceKind === 'away_decision' ? 'agent.ketchup.risk.quickReply' : 'agent.ketchup.risk.quickTask'];
  }
  if (action === 'discuss') return ['agent.ketchup.rec.discuss', 'agent.ketchup.risk.askOnly'];
  if (action === 'origin') return ['agent.ketchup.rec.answer_decision', 'agent.ketchup.risk.followup_decision'];
  switch (item.vetoKind) {
    case 'git_push_pr': return ['agent.ketchup.rec.push', 'agent.ketchup.risk.external_push_or_reply'];
    case 'external_reply': return ['agent.ketchup.rec.external', 'agent.ketchup.risk.external_push_or_reply'];
    case 'handover_workspace': return ['agent.ketchup.rec.handover', 'agent.ketchup.risk.handover'];
    case 'rule_promotion': return ['agent.ketchup.rec.rule', 'agent.ketchup.risk.rule'];
  }
  const impact = action === 'run' ? 'agent.ketchup.risk.worktree_auto_fix' : 'agent.ketchup.risk.fix';
  switch (item.suggestionKind) {
    case 'ci_failed': return ['agent.ketchup.rec.start_fix', impact];
    case 'changes_requested': return ['agent.ketchup.rec.changes', impact];
    case 'room_followup': return ['agent.ketchup.rec.reply', 'agent.ketchup.risk.noSend'];
    case 'overdue': return ['agent.ketchup.rec.overdue', 'agent.ketchup.risk.readonly_suggestion'];
    case 'ready_to_close': return ['agent.ketchup.rec.ready', 'agent.ketchup.risk.readonly_suggestion'];
    case 'unowned_worktree': return ['agent.ketchup.rec.worktree', 'agent.ketchup.risk.readonly_suggestion'];
    default: return [REC_KEYS[item.recommendationCode], RISK_KEYS[item.riskReasonCode]];
  }
}

const PRIMARY_LABEL: Record<ReturnType<typeof primaryAction>, MessageKey> = {
  approve: 'agent.ketchup.btnApprove', run: 'agent.ketchup.btnRunNow',
  permission: 'agent.ketchup.btnPermission', attention: 'agent.ketchup.btnOpenOrigin',
  origin: 'agent.ketchup.btnOpenOrigin', discuss: 'agent.ketchup.btnExplain',
  repair: 'agent.ketchup.btnRepair', task: 'agent.ketchup.btnTask',
};

function normalizeEpochMs(ts: number): number {
  return !Number.isFinite(ts) || ts <= 0 ? Date.now() : ts < 1e12 ? ts * 1000 : ts;
}

function inferAcpStage(session: AcpManagedSessionState): PredicateStageId {
  if (session.plan.length === 0) return session.toolCalls.length > 2 ? 'minimal_fix' : 'repro';
  const done = session.plan.filter((e) => e.status === 'completed').length;
  const ratio = done / session.plan.length;
  return ratio >= 0.75 ? 'verify' : ratio >= 0.5 ? 'review' : done > 0 || session.toolCalls.length > 1 ? 'minimal_fix' : 'repro';
}

function errorToast(message: string | null | undefined, fallback: string): void {
  const safe = message && !containsAnySecret(message) ? message : fallback;
  toast.show({ kind: 'error', message: safe });
}

function DecisionCard({
  item, partner, isFocused, isBusy, countdownNowMs, evidenceOpen, vetoOpen, confirmOpen, vetoNote, priorCounts,
  onFocus, onPrimary, onConfirm, onCancelConfirm, onQuickChoice, onToggleEvidence, onToggleVeto, onNoteChange, onVeto, onOpenOrigin, onDiscuss, onLater,
}: {
  item: DecisionItem; isFocused: boolean; isBusy: boolean; countdownNowMs: number;
  partner: ReturnType<typeof useActivePartner>;
  evidenceOpen: boolean; vetoOpen: boolean; confirmOpen: boolean; vetoNote: string;
  priorCounts: Partial<Record<VetoReasonTag, number>>;
  onFocus: () => void; onPrimary: () => void; onConfirm: () => void; onCancelConfirm: () => void;
  onQuickChoice: (choice: string) => void; onToggleEvidence: () => void; onToggleVeto: () => void;
  onNoteChange: (note: string) => void; onVeto: (tag: VetoReasonTag) => void; onOpenOrigin: () => void;
  onDiscuss: () => void; onLater: () => void;
}) {
  const t = useT();
  const botLabel = item.botId === BUILTIN_BUTLER_BOT_ID && isDefaultBuiltinBotName(item.botName)
    ? t('agent.bots.templates.butlerChief.name') : item.botName;
  const hasCountdown = item.vetoStatus === 'pending' && item.expiresAt !== undefined;
  const countdown = hasCountdown ? formatVetoCountdown(item.expiresAt!, countdownNowMs) : null;
  const safeLink = isSafeSuggestionLinkUrl(item.linkUrl) ? item.linkUrl : undefined;
  const action = primaryAction(item);
  const hasOrigin = Boolean(item.sessionKey || item.cardId || item.rid)
    && action !== 'origin' && item.sourceKind !== 'attention';
  const [recommendation, impact] = decisionGuidance(item, action);
  const task = action === 'task' || action === 'repair' ? item.askPrompt : undefined;
  const evidence = item.evidenceLine === item.summary || item.evidenceLine === item.title ? '' : item.evidenceLine;
  const summary = item.summary === '[redacted]' ? t('agent.ketchup.sensitiveHidden')
    : item.summary && item.summary !== item.title ? item.summary
    : action === 'permission' ? t('agent.ketchup.missingPermission')
    : !evidence && !item.evidenceDetail ? t('agent.ketchup.missingEvidence') : '';
  const showDetails = Boolean(evidence || item.evidenceDetail || task);
  const vetoDisabled = isVetoDisabledItem(item);
  const staticBadge = item.category === 'veto_countdown' ? null : CATEGORY_BADGES[item.category];
  const cardTone = isFocused ? 'border-primary ring-1 ring-primary/20 shadow-card'
    : item.category === 'veto_countdown' ? 'border-warning/40 hover:border-warning/60 shadow-raise'
    : item.isIrreversible ? 'border-rose-500/35 hover:border-rose-500/55 shadow-raise'
    : 'border-line hover:border-line-hover shadow-raise';
  const riskDot = item.riskLevel === 'high' ? 'bg-rose-500' : item.riskLevel === 'medium' ? 'bg-warning' : 'bg-emerald-500';

  return (
    <article data-testid="ketchup-decision-card" data-decision-id={item.id} data-focused={isFocused ? 'true' : 'false'} onClick={onFocus} className={`flex flex-col gap-3 rounded-xl border bg-surface-4 p-4 transition ${cardTone}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
          {partner ? <PartnerAvatar avatar={partner.avatar} size={22} variant={partner.style} /> : <span aria-hidden="true">{item.botEmoji}</span>}
          <span className="max-w-full truncate font-medium text-ink">{partner?.name ?? botLabel}</span>
          <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-semibold text-ink-2">{t('agent.ketchup.trust', { level: item.botTrustBadge })}</span>
          {countdown && !countdown.expired ? (
            <span className={`${PILL_BASE} font-mono tabular-nums ${item.isIrreversible ? ROSE_TONE : WARN_TONE}`}>
              <Clock size={10} aria-hidden="true" />
              <span>{t('agent.ketchup.badgeCountdown', { countdown: countdown.label })}</span>
            </span>
          ) : item.vetoStatus === 'ready_to_execute' || countdown?.expired || !staticBadge ? (
            <span className={`${PILL_BASE} ${WARN_TONE}`}>{t('agent.ketchup.badgeReady')}</span>
          ) : (
            <span className={`${PILL_BASE} ${staticBadge.tone}`}>{t(staticBadge.key)}</span>
          )}
          {item.isIrreversible && (hasCountdown || item.vetoStatus === 'ready_to_execute') ? (
            <span className={`${PILL_BASE} ${ROSE_TONE}`}>{t('agent.ketchup.badgeIrreversible')}</span>
          ) : null}
        </div>
        {isFocused ? <span className="text-xs text-ink-3">{t('agent.ketchup.selectedHint')}</span> : null}
      </div>

      <div className="flex flex-col gap-1">
        <h3 className="break-words text-sm font-semibold leading-snug text-ink">{item.title}</h3>
        {summary ? <p className="break-words text-xs leading-relaxed text-ink-2">{summary}</p> : null}
        {safeLink ? (
          <a href={safeLink} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="mt-0.5 inline-flex w-fit items-center gap-1 text-xs font-medium text-primary hover:underline">
            <ExternalLink size={12} aria-hidden="true" />
            <span>{t('agent.ketchup.btnOpenLink')}</span>
          </a>
        ) : null}
      </div>

      <div className={`grid grid-cols-1 gap-2.5 rounded-lg border border-line-soft bg-surface-2 p-2.5 text-xs ${evidence ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <div className="min-w-0">
          <div className="mb-0.5 font-medium text-ink-3">{t('agent.ketchup.colRecommendation')}</div>
          <div className="font-medium text-ink">{t(recommendation)}</div>
        </div>
        {evidence ? (
          <div className="min-w-0">
            <div className="mb-0.5 font-medium text-ink-3">{t('agent.ketchup.colEvidence')}</div>
            <div className="line-clamp-2 break-words text-ink-2">{evidence}</div>
          </div>
        ) : null}
        <div className="min-w-0">
          <div className="mb-0.5 font-medium text-ink-3">{t('agent.ketchup.colRisk')}</div>
          <div className="flex items-start gap-1.5 text-ink">
            <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${riskDot}`} aria-hidden="true" />
            <span>{t(impact)}</span>
          </div>
        </div>
      </div>

      {item.quickOptions?.length ? (
        <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          {item.quickOptions.map((choice) => (
            <button key={choice} type="button" disabled={isBusy} onClick={() => onQuickChoice(choice)} className="inline-flex h-7 items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary/15 disabled:opacity-50">
              {choice}
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-0.5" onClick={(e) => e.stopPropagation()}>
        <button type="button" disabled={isBusy} onClick={onPrimary} className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-semibold text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60">
          {isBusy ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            : action === 'discuss' ? <MessageSquareText size={12} aria-hidden="true" />
            : action === 'origin' || action === 'permission' || action === 'attention' ? <ArrowUpRight size={12} aria-hidden="true" />
            : <Check size={12} aria-hidden="true" />}
          <span className="text-white">{t(PRIMARY_LABEL[action])}</span>
          <kbd className="hidden h-4 min-w-4 items-center justify-center rounded bg-white/20 px-1 font-mono text-2xs text-white sm:inline-flex">↵</kbd>
        </button>
        {action !== 'discuss' && (
          <button type="button" disabled={isBusy} onClick={onDiscuss} className={GHOST_SM}>{t('agent.ketchup.btnExplain')}</button>
        )}
        {canDeferKetchupItem(item) && (
          <button type="button" disabled={isBusy} onClick={onLater} className={GHOST_SM}>
            <Clock size={12} aria-hidden="true" />{t('agent.ketchup.btnLater')}
          </button>
        )}
        {!vetoDisabled && <button
          type="button"
          disabled={isBusy}
          aria-expanded={vetoOpen}
          onClick={onToggleVeto}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-rose-500/10 dark:text-rose-400"
        >
          <X size={12} aria-hidden="true" />
          <span>{t(item.sourceKind === 'veto' ? 'agent.ketchup.btnCancelPending' : 'agent.ketchup.btnVetoTeach')}</span>
          <kbd className="hidden h-4 min-w-4 items-center justify-center rounded border border-rose-500/25 bg-surface-4 px-1 font-mono text-2xs text-rose-600 dark:text-rose-400 sm:inline-flex">V</kbd>
        </button>}
        {showDetails && <button type="button" aria-expanded={evidenceOpen} onClick={onToggleEvidence} className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-surface-3 hover:text-ink">
          <FileSearch size={12} aria-hidden="true" />
          <span>{evidenceOpen ? t('agent.ketchup.btnHideEvidence') : t(task ? 'agent.ketchup.btnRequest' : 'agent.ketchup.btnShowEvidence')}</span>
          <kbd className="hidden h-4 min-w-4 items-center justify-center rounded border border-line bg-surface-4 px-1 font-mono text-2xs text-ink-3 sm:inline-flex">D</kbd>
        </button>}
        {hasOrigin ? (
          <button type="button" onClick={onOpenOrigin} className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-3 transition hover:bg-fill-hover hover:text-ink">
            <span>{t('agent.ketchup.btnOpenOrigin')}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {confirmOpen ? (
        <div data-testid="ketchup-irreversible-confirm" onClick={(e) => e.stopPropagation()} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-rose-600 dark:text-rose-400">
            <ShieldAlert size={14} className="shrink-0" aria-hidden="true" />
            <span>{t('agent.ketchup.irreversiblePrompt')}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={isBusy} onClick={onConfirm} className="inline-flex h-7 items-center rounded-md bg-rose-600 px-2.5 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-60">
              <span className="text-white">{t('agent.ketchup.irreversibleConfirmBtn')}</span>
            </button>
            <button type="button" disabled={isBusy} onClick={onCancelConfirm} className="inline-flex h-7 items-center rounded-md border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-surface-3 hover:text-ink">
              {t('agent.ketchup.irreversibleCancelBtn')}
            </button>
          </div>
        </div>
      ) : null}

      {showDetails && evidenceOpen ? (
        <div data-testid="ketchup-evidence-drawer" onClick={(e) => e.stopPropagation()} className="rounded-lg border border-line bg-surface-2 p-3 text-xs text-ink-2">
          <div className="font-semibold text-ink">{t(task ? 'agent.ketchup.taskHeading' : 'agent.ketchup.evidenceHeading')}</div>
          {task ? (
            <>
              <p className="mt-1.5">{t(action === 'repair' ? 'agent.ketchup.repairScope' : 'agent.ketchup.taskScope')}</p>
              <details className="mt-1.5">
                <summary className="cursor-pointer">{t('agent.ketchup.originalTask')}</summary>
                <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words">{task}</pre>
              </details>
            </>
          ) : (
            <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line-soft bg-surface-3 p-2.5 text-xs leading-relaxed text-ink-2">
              {item.evidenceDetail || evidence}
            </pre>
          )}
        </div>
      ) : null}

      {vetoOpen && !vetoDisabled ? (
        <div data-testid="ketchup-veto-teach" onClick={(e) => e.stopPropagation()} className="flex flex-col gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">
          <div className="text-xs font-semibold text-rose-600 dark:text-rose-400">{t(item.sourceKind === 'veto' ? 'agent.ketchup.cancelPrompt' : 'agent.ketchup.vetoPrompt')}</div>
          <input
            type="text" value={vetoNote} disabled={isBusy} maxLength={400}
            onChange={(e) => onNoteChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onToggleVeto(); } }}
            placeholder={t('agent.ketchup.vetoNotePlaceholder')} aria-label={t('agent.ketchup.vetoNotePlaceholder')}
            className="h-7 w-full rounded-md border border-line-strong bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-rose-500 focus:outline-none"
          />
          <div className="flex flex-wrap gap-1.5">
            {VETO_REASON_TAGS.map((tag) => {
              const prior = tag !== 'skip_only' ? (priorCounts[tag] ?? 0) : 0;
              const hot = prior > 0 && prior + 1 >= RECURRENT_VETO_THRESHOLD;
              return (
                <button
                  key={tag} type="button" disabled={isBusy} onClick={() => onVeto(tag)}
                  className={`inline-flex items-center gap-1 rounded-full border bg-surface-4 px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${
                    hot ? 'border-rose-500/50 text-rose-600 hover:bg-rose-500/15 dark:text-rose-400'
                      : 'border-line-strong text-ink-2 hover:border-rose-500/50 hover:text-rose-600 dark:hover:text-rose-400'
                  }`}
                >
                  <span>{t(tag === 'skip_only' && item.sourceKind === 'veto' ? 'agent.ketchup.skipVeto' : REASON_KEYS[tag])}</span>
                  {prior >= 1 ? (
                    <span className="rounded-full bg-rose-500/15 px-1.5 font-mono text-2xs font-semibold text-rose-600 dark:text-rose-400">
                      {t('agent.ketchup.vetoRepeatTag', { count: prior })}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </article>
  );
}

function RunningRow({ item, onInspect }: { item: RunningPredicateItem; onInspect: () => void }) {
  const t = useT();
  return (
    <div data-testid="ketchup-running-row" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-4 px-3.5 py-2.5 shadow-raise">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 truncate text-xs font-semibold text-ink">
          <span aria-hidden="true">{item.botEmoji}</span>
          <span className="truncate">{item.title}</span>
        </div>
        {item.predicateText ? (
          <div className="mt-0.5 truncate text-xs text-ink-3">
            <span>{`${t('agent.ketchup.predicateLabel')}: `}</span>
            <span className="font-mono text-ink-2">{item.predicateText}</span>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {item.stages.map((st) => (
          <span key={st.id} className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs ${st.state === 'done' ? GREEN_TONE : st.state === 'active' ? `${PRIMARY_TONE} font-semibold` : 'bg-surface-2 text-ink-3'}`}>
            <span>{t(STAGE_KEYS[st.id])}</span>
            {st.state === 'done' ? <Check size={11} aria-hidden="true" /> : null}
            {st.state === 'active' ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          </span>
        ))}
        <button type="button" onClick={onInspect} className={GHOST_SM}>
          <span>{t('agent.ketchup.btnInspectRun')}</span>
          <ArrowUpRight size={11} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ShippedCard({ item, busy, onRollback, onView }: {
  item: ShippedOutcomeItem; busy: boolean; onRollback: () => void; onView: () => void;
}) {
  const t = useT();
  const handedOff = item.source === 'veto_executed';
  const receipt = item.vetoKind === 'external_reply' || item.vetoKind === 'git_push_pr'
    ? t('agent.ketchup.receiptExternal') : item.vetoKind === 'handover_workspace'
    ? t('agent.ketchup.receiptTransfer') : t('agent.ketchup.receiptTask');
  return (
    <article data-testid="ketchup-shipped-card" className="flex flex-col gap-2 rounded-xl border border-line bg-surface-4 p-3.5 shadow-raise">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`${PILL_BASE} ${GREEN_TONE}`}>
          <CheckCircle2 size={11} aria-hidden="true" />
          <span>{t(handedOff ? 'agent.ketchup.badgeHandedOff' : item.source === 'away_delivered' ? 'agent.ketchup.badgeDelivered' : 'agent.ketchup.badgeVerified')}</span>
        </span>
        {item.diffFiles !== undefined ? (
          <span className="font-mono text-xs text-ink-3 tabular-nums">
            {t('agent.ketchup.diffSummary', { files: item.diffFiles, added: item.diffAdded ?? 0, removed: item.diffRemoved ?? 0 })}
          </span>
        ) : null}
      </div>
      <div className="text-sm font-semibold leading-snug text-ink">
        {item.botEmoji ? <span className="mr-1" aria-hidden="true">{item.botEmoji}</span> : null}
        {item.title}
      </div>
      {handedOff ? (
        <div className="text-xs leading-relaxed text-ink-2">
          <p>{receipt}</p>
          {item.summary && <details className="mt-1.5">
            <summary className="cursor-pointer">{t('agent.ketchup.originalReceipt')}</summary>
            <p className="break-words">{item.summary}</p>
          </details>}
        </div>
      ) : item.summary ? <p className="line-clamp-2 text-xs leading-relaxed text-ink-2">{item.summary}</p> : null}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
        {item.reviewerLabel ? (
          <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
            {t('agent.ketchup.reviewedBy', { reviewer: item.reviewerLabel })}
          </span>
        ) : <span />}
        <div className="flex items-center gap-1">
          {item.cardId || item.rid ? (
            <button type="button" onClick={onView} className={GHOST_SM}>
              <span>{t('agent.ketchup.btnViewResult')}</span>
              <ArrowUpRight size={11} aria-hidden="true" />
            </button>
          ) : null}
          {item.canRollback ? (
            <button type="button" disabled={busy} onClick={onRollback} className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-2 px-2 text-xs font-medium text-ink-2 transition hover:bg-surface-3 hover:text-ink disabled:opacity-50">
              {busy ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <RotateCcw size={11} aria-hidden="true" />}
              <span>{t('agent.ketchup.btnRollback')}</span>
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export function KetchupHomeSurface({ accountScope }: KetchupHomeSurfaceProps) {
  const t = useT();
  const authScope = useAuth(() => resolveButlerAccountScope());
  const normalizedScope = (accountScope ?? authScope).trim() || DEFAULT_LOCAL_SCOPE;
  const isCurrentAuthScope = normalizedScope === (authScope.trim() || DEFAULT_LOCAL_SCOPE);
  const partner = useActivePartner(normalizedScope);

  const sidebarCollapsed = useUI((s) => s.butlerSidebarCollapsed);
  const toggleSidebar = useUI((s) => s.toggleButlerSidebarCollapsed);

  const profileScope = useBotProfiles((s) => s.accountScope);
  const rawBots = useBotProfiles((s) => s.bots);
  const activeBotId = useBotProfiles((s) => s.activeBotId);
  const selectBot = useBotProfiles((s) => s.selectBot);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const rawSuggestions = useBotLookAround((s) => s.suggestions);
  const rawBotStates = useBotLookAround((s) => s.botStatesById);
  const rawRunning = useBotLookAround((s) => s.runningByBotId);
  const hydrateLook = useBotLookAround((s) => s.hydrate);
  const markSeen = useBotLookAround((s) => s.markSuggestionsSeen);

  const trustScope = useBotTrust((s) => s.accountScope);
  const rawVetos = useBotTrust((s) => s.vetoActions);
  const rawTrustStats = useBotTrust((s) => s.trustStatsByBotId);
  const rawOptimistic = useBotTrust((s) => s.optimisticModeByBotId);

  const fbScope = useVetoFeedback((s) => s.accountScope);
  const fbRecords = useVetoFeedback((s) => s.records);
  const fbEscalated = useVetoFeedback((s) => s.escalatedByTag);
  const fbDismissed = useVetoFeedback((s) => s.dismissedAtByTag);
  const hydrateFb = useVetoFeedback((s) => s.hydrate);

  const cognitionScope = useButlerCognition((s) => s.accountScope);
  const rawInsights = useButlerCognition((s) => s.insights);
  const deferredUntil = useKetchupLater(s => s.byScope.get(normalizedScope));
  const liveSignals = useAgentAttention((s) => s.liveSignals);
  const readWatermarks = useAgentAttention((s) => s.readWatermarks);
  const manualUnread = useAgentAttention((s) => s.manualUnreadIds);
  const acpSessions = useAcpAgents((s) => s.sessions);
  const codexScope = useCodexWorkspace((s) => s.scope);
  const codexStatus = useCodexWorkspace((s) => s.status);
  const codexActiveId = useCodexWorkspace((s) => s.activeThreadId);
  const codexThreads = useCodexWorkspace((s) => s.threads);
  const codexThreadStates = useCodexWorkspace((s) => s.threadStates);
  const workCards = useWorkLedger((s) => s.cards);
  const workEvidences = useWorkLedger((s) => s.evidences);
  const workActions = useWorkLedger((s) => s.actions);
  const followups = useAllFollowupRecords();

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [evidenceIds, setEvidenceIds] = useState<Record<string, boolean>>({});
  const [openVetoId, setOpenVetoId] = useState<string | null>(null);
  const [vetoNotes, setVetoNotes] = useState<Record<string, string>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyRollbackId, setBusyRollbackId] = useState<string | null>(null);
  const [lookPending, setLookPending] = useState(false);
  const [banner, setBanner] = useState<{ reasonTag: VetoReasonTag; count: number } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const seenSigRef = useRef('');
  const mountedRef = useRef(true);
  const scopeRef = useRef(normalizedScope);
  scopeRef.current = normalizedScope;
  const busyIdsRef = useRef<Set<string>>(new Set());
  const lookPendingRef = useRef(false);
  const lookSeqRef = useRef(0);
  const rollbackBusyRef = useRef(false);
  const rollbackSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    void hydrateBots(normalizedScope).catch(() => undefined);
    hydrateLook(normalizedScope);
    hydrateFb(normalizedScope);
    lookSeqRef.current += 1;
    lookPendingRef.current = false;
    rollbackSeqRef.current += 1;
    rollbackBusyRef.current = false;
    setOpenVetoId(null);
    setConfirmId(null);
    setBanner(null);
    setBusyId(null);
    setBusyRollbackId(null);
    setLookPending(false);
  }, [normalizedScope, hydrateBots, hydrateLook, hydrateFb]);

  const visibleBots = profileScope === normalizedScope ? rawBots : EMPTY_BOTS;
  const effectiveBotId = visibleBots.some((b) => b.id === activeBotId) ? activeBotId : (visibleBots[0]?.id ?? BUILTIN_BUTLER_BOT_ID);
  const lookOk = lookScope === normalizedScope;
  const scopedSuggestions = lookOk ? rawSuggestions : EMPTY_SUGGESTIONS;
  const scopedStates = lookOk ? rawBotStates : EMPTY_STATES;
  const scopedRunning = lookOk ? rawRunning : EMPTY_RUNNING;
  const trustOk = trustScope === normalizedScope;
  const scopedVetos = useMemo(() => (trustOk ? rawVetos.filter((v) => v.accountScope === normalizedScope) : EMPTY_VETOS), [trustOk, rawVetos, normalizedScope]);

  const priorCounts = useMemo(() => {
    if (fbScope !== normalizedScope || fbRecords.length === 0) return {};
    const out: Partial<Record<VetoReasonTag, number>> = {};
    for (const c of clusterRecurrentVetoReasons(fbRecords, { threshold: 1, escalatedByTag: fbEscalated, dismissedAtByTag: fbDismissed })) {
      out[c.reasonTag] = c.count;
    }
    return out;
  }, [fbScope, normalizedScope, fbRecords, fbEscalated, fbDismissed]);

  const { feed, snapshotNow } = useMemo(() => {
    void followups; void workEvidences; void workActions;
    const snapNow = Date.now();
    const cutoff = snapNow - DAY_MS;
    const digest = isCurrentAuthScope ? buildChangesSinceAwayDigest(cutoff, normalizedScope) : { needsDecision: [], delivered: [] };
    const attentionItems: KetchupAttentionInput[] = isCurrentAuthScope
      ? Object.values(liveSignals).map((sig) => ({ ...sig, manualUnread: Boolean(manualUnread[sig.id] ?? sig.manualUnread), readAt: readWatermarks[sig.id] ?? sig.readAt ?? null }))
      : [];
    const runningSessions: KetchupRunningInput[] = [];

    for (const s of Object.values(acpSessions)) {
      if (s.accountScope ? s.accountScope !== normalizedScope : !isCurrentAuthScope) continue;
      if (s.status === 'running' || s.status === 'connecting') {
        const plan = s.plan.find((p) => p.status === 'in_progress') ?? s.plan[0];
        runningSessions.push({ id: `acp:${s.sessionKey}`, title: s.title || s.agentName, predicateText: plan?.content ?? s.agentName, activeStage: inferAcpStage(s), sessionKey: s.sessionKey, cardId: s.linkedTodoId, startedAt: s.updatedAt || s.createdAt, source: 'acp' });
      }
      for (const perm of s.pendingPermissions) {
        attentionItems.push({ id: `acp-perm:${s.sessionKey}:${perm.requestId}`, sourceKind: 'acp_permission', bucket: 'needs_you', severity: 'high', title: perm.toolCall.title || s.title || s.agentName, summary: perm.reason, workspaceRoot: s.workspaceRoot, provider: s.agentName, targetView: 'acp-hub', targetId: s.sessionKey, requestId: perm.requestId, sessionKey: s.sessionKey, cardId: s.linkedTodoId, stateStartedAt: perm.createdAt, updatedAt: perm.createdAt });
      }
    }

    if (isKetchupWorkspaceScope(codexScope, normalizedScope)) {
      const seen = new Set<string>();
      const pushCodex = (tid: string, predicateText = '', stage: PredicateStageId = 'minimal_fix') => {
        const meta = codexThreads.find((th) => th.id === tid);
        runningSessions.push({ id: `codex:${tid}`, title: meta?.name || meta?.preview || tid, predicateText, activeStage: stage, sessionKey: tid, startedAt: meta ? normalizeEpochMs(meta.updatedAt || meta.createdAt) : snapNow, source: 'codex' });
      };
      for (const [tid, ts] of Object.entries(codexThreadStates)) {
        if (ts.status !== 'running' && ts.status !== 'connecting') continue;
        seen.add(tid);
        const evt = ts.events.find((e) => e.status === 'running');
        pushCodex(tid, evt?.title ?? '', evt?.type === 'autoReview' ? 'review' : 'minimal_fix');
      }
      if ((codexStatus === 'running' || codexStatus === 'connecting') && codexActiveId && !seen.has(codexActiveId)) pushCodex(codexActiveId);
    }

    const completedCards: KetchupCompletedCardInput[] = [];
    if (isCurrentAuthScope) {
      for (const card of workCards) {
        if (card.state.waitState === 'canceled') continue;
        if (!card.done && card.state.ownerKind !== 'human' && card.state.waitState === 'none' && (card.state.stage === 'in_progress' || card.state.stage === 'verifying')) {
          runningSessions.push({ id: `card:${card.id}`, title: card.title, predicateText: card.state.acceptance[0] ?? card.state.nextStep ?? card.state.goal ?? '', activeStage: card.state.stage === 'verifying' ? 'verify' : 'minimal_fix', cardId: card.id, startedAt: card.updatedAt || card.createdAt, source: 'work_card' });
        } else if (card.done || card.state.stage === 'done') {
          const completedAt = card.doneAt ?? card.updatedAt ?? card.createdAt;
          if (completedAt >= cutoff) completedCards.push({ id: card.id, title: card.title, summary: card.state.goal || card.note || '', completedAt, canRollback: card.state.ownerKind !== 'human', rid: card.rid, rootId: card.mid });
        }
      }
    }

    return {
      snapshotNow: snapNow,
      feed: buildKetchupFeed({
        nowMs: snapNow, bots: visibleBots,
        trustStatsByBotId: trustOk ? rawTrustStats : undefined,
        optimisticModeByBotId: trustOk ? rawOptimistic : undefined,
        vetoActions: scopedVetos, suggestions: scopedSuggestions,
        insights: cognitionScope === normalizedScope ? rawInsights.filter(ins => ins.status === 'unread') : [],
        closedCardIds: isCurrentAuthScope ? closedKetchupCardIds(workCards) : undefined,
        deferredUntil,
        awayNeedsDecision: digest.needsDecision.map((e) => ({ ...e, quickOptions: extractDecisionQuickOptions(e.detail) })),
        awayDelivered: digest.delivered, attentionItems, runningSessions, completedCards,
      }),
    };
  }, [
    isCurrentAuthScope, normalizedScope, visibleBots, trustOk, rawTrustStats, rawOptimistic, scopedVetos, scopedSuggestions,
    cognitionScope, rawInsights, deferredUntil, liveSignals, readWatermarks, manualUnread, acpSessions, codexScope, codexStatus,
    codexActiveId, codexThreads, codexThreadStates, workCards, workEvidences, workActions, followups,
  ]);

  const hasLiveCountdown = useMemo(() => feed.decisions.some((d) => (d.category === 'veto_countdown' || d.category === 'irreversible_call') && d.vetoStatus === 'pending' && d.expiresAt !== undefined), [feed.decisions]);

  useEffect(() => {
    if (!hasLiveCountdown) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLiveCountdown]);

  const unseenSig = useMemo(() => {
    if (feed.counts.unseen <= 0) return '';
    const ids = feed.decisions.filter((d) => !d.seen).map((d) => d.id).sort();
    return ids.length > 0 ? `${normalizedScope}::${ids.join('|')}` : '';
  }, [feed.counts.unseen, feed.decisions, normalizedScope]);

  useEffect(() => {
    if (!unseenSig || seenSigRef.current === unseenSig) return;
    seenSigRef.current = unseenSig;
    markSeen(normalizedScope);
  }, [unseenSig, normalizedScope, markSeen]);

  const activeDecisionId = focusedId && feed.decisions.some((d) => d.id === focusedId) ? focusedId : (feed.decisions[0]?.id ?? null);

  const runDecisionTask = useCallback(async (id: string, fn: (requestScope: string) => Promise<void>) => {
    const requestScope = scopeRef.current;
    const scopePrefix = `${requestScope}\0`;
    const lockKey = `${scopePrefix}${id}`;
    if (busyIdsRef.current.has(lockKey) || [...busyIdsRef.current].some((key) => key.startsWith(scopePrefix))) {
      return;
    }
    busyIdsRef.current.add(lockKey);
    setBusyId(id);
    try {
      await fn(requestScope);
    } catch {
      if (mountedRef.current && scopeRef.current === requestScope) {
        errorToast(undefined, t('agent.ketchup.toastActionFailed'));
      }
    } finally {
      busyIdsRef.current.delete(lockKey);
      if (mountedRef.current && scopeRef.current === requestScope) {
        setBusyId((cur) => (cur === id ? null : cur));
      }
    }
  }, [t]);

  const runApprove = useCallback((item: DecisionItem, opts?: { quickChoice?: string; confirmIrreversible?: boolean }) =>
    runDecisionTask(item.id, async (requestScope) => {
      const res = await approveDecisionItem({ accountScope: requestScope, item, ...opts });
      if (!mountedRef.current || scopeRef.current !== requestScope) return;
      if (res.ok) {
        setConfirmId((p) => (p === item.id ? null : p));
        setOpenVetoId((p) => (p === item.id ? null : p));
        if (res.reason === 'seeded_composer_fallback') toast.info(t('agent.ketchup.toastDraft'));
        else if (item.sourceKind === 'veto') toast.success(t('agent.ketchup.toastApproved'));
        else if (item.sourceKind === 'away_decision' && opts?.quickChoice) toast.success(t('agent.ketchup.toastChosen'));
        else if (item.sourceKind === 'suggestion' || item.sourceKind === 'insight') toast.success(t('agent.ketchup.toastTask'));
      } else if (res.reason === 'irreversible_confirmation_required') {
        setConfirmId(item.id);
      } else {
        errorToast(res.error, t('agent.ketchup.toastActionFailed'));
      }
    }), [runDecisionTask, t]);

  const handleDiscuss = useCallback((item: DecisionItem) => runDecisionTask(item.id, async requestScope => {
    const result = await prepareKetchupQuestion(requestScope, item);
    if (!result.ok && mountedRef.current && scopeRef.current === requestScope) errorToast(result.error, t('agent.ketchup.toastActionFailed'));
  }), [runDecisionTask, t]);

  const handlePrimary = useCallback((item: DecisionItem) => {
    if (item.isIrreversible) {
      setOpenVetoId((p) => (p === item.id ? null : p));
      setConfirmId((p) => (p === item.id ? null : item.id));
      return;
    }
    const action = primaryAction(item);
    if (action === 'discuss') void handleDiscuss(item);
    else if (action === 'origin') void runDecisionTask(item.id, accountScope => openDecisionOrigin({ accountScope, item }));
    else void runApprove(item);
  }, [runApprove, runDecisionTask, handleDiscuss]);

  const handleToggleVeto = useCallback((item: DecisionItem) => {
    if (isVetoDisabledItem(item)) return;
    setConfirmId((p) => (p === item.id ? null : p));
    setOpenVetoId((p) => (p === item.id ? null : item.id));
  }, []);

  const handleToggleEvidence = useCallback((id: string) => setEvidenceIds((p) => ({ ...p, [id]: !p[id] })), []);

  const handleVeto = useCallback((item: DecisionItem, reasonTag: VetoReasonTag) => {
    if (isVetoDisabledItem(item)) return Promise.resolve();
    return runDecisionTask(item.id, async (requestScope) => {
      const res = await vetoDecisionItemWithReason({
        accountScope: requestScope, item, reasonTag, note: (vetoNotes[item.id] ?? '').trim() || null,
      });
      if (!mountedRef.current || scopeRef.current !== requestScope) return;
      if (!res.ok) { errorToast(res.error, t('agent.ketchup.toastActionFailed')); return; }
      setOpenVetoId((p) => (p === item.id ? null : p));
      setVetoNotes((p) => { const next = { ...p }; delete next[item.id]; return next; });
      const reason = t(REASON_KEYS[reasonTag]);
      if (res.reachedEscalationThreshold) {
        const count = res.clusterCount ?? RECURRENT_VETO_THRESHOLD;
        setBanner({ reasonTag, count });
        toast.info(t('agent.ketchup.toastEscalationReady', { reason, count }), { label: t('agent.ketchup.goToHarnessBtn'), onClick: () => useUI.getState().openButlerHarness() });
      } else {
        toast.success(item.sourceKind === 'veto' ? t('agent.ketchup.toastCancelled') : t('agent.ketchup.toastVetoed', { reason }));
      }
    });
  }, [runDecisionTask, vetoNotes, t]);

  const handleLookNow = useCallback(async () => {
    if (lookPendingRef.current) return;
    const requestScope = scopeRef.current;
    const seq = ++lookSeqRef.current;
    lookPendingRef.current = true;
    setLookPending(true);
    try {
      const res = await runBotLookAround({ accountScope: requestScope, botId: effectiveBotId, trigger: 'manual' });
      if (!mountedRef.current || scopeRef.current !== requestScope) return;
      if (!res.ran || res.outcome === 'error') { errorToast(res.error, t('agent.ketchup.toastActionFailed')); return; }
      const count = res.suggestionsAdded + res.vetosEnqueued;
      if (count > 0) toast.success(t('agent.ketchup.toastLookFound', { count }));
      else toast.info(t('agent.ketchup.toastLookQuiet'));
    } catch {
      if (mountedRef.current && scopeRef.current === requestScope) errorToast(undefined, t('agent.ketchup.toastActionFailed'));
    } finally {
      if (lookSeqRef.current === seq) {
        lookPendingRef.current = false;
        if (mountedRef.current && scopeRef.current === requestScope) setLookPending(false);
      }
    }
  }, [effectiveBotId, t]);

  const handleRollback = useCallback(async (item: ShippedOutcomeItem) => {
    if (rollbackBusyRef.current) return;
    const requestScope = scopeRef.current;
    const seq = ++rollbackSeqRef.current;
    rollbackBusyRef.current = true;
    setBusyRollbackId(item.id);
    try {
      const res = await requestShippedRollback({ accountScope: requestScope, item, botId: item.botId ?? effectiveBotId });
      if (!mountedRef.current || scopeRef.current !== requestScope) return;
      if (res.ok && res.reason === 'seeded_composer_fallback') toast.info(t('agent.ketchup.toastDraft'));
      else if (res.ok) toast.success(t('agent.ketchup.toastRollbackQueued'));
      else errorToast(res.error, t('agent.ketchup.toastActionFailed'));
    } catch {
      if (mountedRef.current && scopeRef.current === requestScope) errorToast(undefined, t('agent.ketchup.toastActionFailed'));
    } finally {
      if (rollbackSeqRef.current === seq) {
        rollbackBusyRef.current = false;
        if (mountedRef.current && scopeRef.current === requestScope) setBusyRollbackId(null);
      }
    }
  }, [effectiveBotId, t]);

  const handleViewShipped = useCallback(async (item: ShippedOutcomeItem) => {
    const requestScope = scopeRef.current;
    const isScopeCurrent = () =>
      mountedRef.current
      && scopeRef.current === requestScope
      && (resolveButlerAccountScope().trim() || DEFAULT_LOCAL_SCOPE) === requestScope;
    if (!isScopeCurrent()) return;
    try {
      if (item.rid) {
        useUI.getState().setModule('messages');
        await useChat.getState().openRoom(item.rid);
        if (!isScopeCurrent()) return;
        if (item.rootId && useChat.getState().activeRid === item.rid) {
          await useChat.getState().openThread(item.rootId);
        }
      } else if (item.cardId) {
        useUI.getState().openWorkPanel(item.cardId);
      }
    } catch {
      // Ignore transient navigation failures so surface clicks stay safe.
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (hasOpenModal() || isIgnoredKeyTarget(e.target) || isIgnoredKeyTarget(document.activeElement)) return;
      if (e.key === 'Escape') {
        if (openVetoId !== null || confirmId !== null) { e.preventDefault(); setOpenVetoId(null); setConfirmId(null); }
        return;
      }
      const list = feed.decisions;
      if (list.length === 0) return;
      const idx = activeDecisionId ? Math.max(0, list.findIndex((d) => d.id === activeDecisionId)) : 0;
      const cur = list[idx];
      const key = e.key.toLowerCase();
      if (key === 'j') { e.preventDefault(); setFocusedId(list[(idx + 1) % list.length].id); }
      else if (key === 'k') { e.preventDefault(); setFocusedId(list[(idx - 1 + list.length) % list.length].id); }
      else if (e.key === 'Enter' && cur) { e.preventDefault(); handlePrimary(cur); }
      else if (key === 'v' && cur && !isVetoDisabledItem(cur)) { e.preventDefault(); handleToggleVeto(cur); }
      else if (key === 'd' && cur) { e.preventDefault(); handleToggleEvidence(cur.id); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [feed.decisions, activeDecisionId, openVetoId, confirmId, handlePrimary, handleToggleVeto, handleToggleEvidence]);

  const isLooking = lookPending || Object.values(scopedRunning).some(Boolean);
  const activeLook = scopedStates[effectiveBotId];
  const lastLookAt = findLatestRunEnd(activeLook?.runs) ?? Object.values(scopedStates).reduce<number | undefined>((acc, st) => {
    const end = findLatestRunEnd(st.runs);
    return end !== undefined && (acc === undefined || end > acc) ? end : acc;
  }, undefined);
  const nextSlot = computeLookAroundNextSlot(activeLook?.setting ?? DEFAULT_BOT_LOOK_AROUND_SETTING, { armedAt: activeLook?.armedAt, runs: activeLook?.runs ?? [] }, snapshotNow);
  const inQuietHours = isWithinQuietHours(snapshotNow, DEFAULT_PROACTIVE_QUIET_HOURS);
  const heartbeat = isLooking ? t('agent.ketchup.statusRunning')
    : lastLookAt !== undefined && nextSlot !== undefined ? t('agent.ketchup.statusLastNext', { last: formatClockTime(lastLookAt, snapshotNow, t), next: formatClockTime(nextSlot, snapshotNow, t) })
    : lastLookAt !== undefined ? t('agent.ketchup.statusLastOnly', { last: formatClockTime(lastLookAt, snapshotNow, t) })
    : t('agent.ketchup.statusReady');
  const heroHeadline = feed.decisions.length === 0
    ? (feed.running.length > 0 ? t('agent.ketchup.heroClearWithRunning', { running: feed.running.length }) : t('agent.ketchup.heroClear'))
    : [
        feed.counts.calls && t('agent.ketchup.heroActive', { calls: feed.counts.calls }),
        feed.counts.suggestions && t('agent.ketchup.heroSuggestions', { count: feed.counts.suggestions }),
        feed.counts.vetos && t('agent.ketchup.heroCountdowns', { count: feed.counts.vetos }),
      ].filter(Boolean).join(' · ');

  return (
    <section data-testid="ketchup-home-surface" aria-label={t('agent.ketchup.regionAria')} className="@container/brief flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-2">
      <header className="rcx-glass-header flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line bg-surface-3 px-5 max-lg:pl-32 max-sm:pr-2 max-sm:pl-14 @max-[420px]/brief:justify-end">
        <div className="flex min-w-0 items-center gap-2.5 @max-[420px]/brief:hidden">
          {sidebarCollapsed ? (
            <button type="button" onClick={toggleSidebar} title={t('butler.sidebar.expandTitle')} aria-label={t('butler.sidebar.expandAria')} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink">
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <Sparkles size={15} className="shrink-0 text-primary" aria-hidden="true" />
          <span className="shrink-0 text-sm font-semibold text-ink">{t('agent.ketchup.topTitle')}</span>
          <span className="hidden truncate text-xs text-ink-3 sm:inline">
            {heartbeat}
            {inQuietHours ? <span className="hidden md:inline">{` · ${t('agent.ketchup.statusQuietNote')}`}</span> : null}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <PartnerChooser scope={normalizedScope} />
          <button type="button" data-testid="ketchup-look-now-btn" title={t('agent.ketchup.lookNowBtn')} disabled={isLooking} onClick={() => void handleLookNow()} className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink transition hover:border-line-hover hover:bg-surface-2 disabled:opacity-60">
            <RefreshCw size={12} className={isLooking ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
            <span className="@max-[328px]/brief:sr-only">{t('agent.ketchup.lookNowBtn')}</span>
          </button>
          <button type="button" title={t('agent.ketchup.shortcutsHintTitle')} aria-label={t('agent.ketchup.shortcutsHintTitle')} onClick={() => toast.info(t('agent.ketchup.shortcutsHintTitle'))} className="hidden h-7 items-center gap-1 rounded-lg px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink lg:inline-flex">
            {(['J', 'K', '↵', 'V', 'D'] as const).map((k) => <kbd key={k} className={KBD_CLS}>{k}</kbd>)}
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-6 sm:px-7">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-xl font-semibold leading-snug tracking-tight text-ink">{heroHeadline}</h1>
            {feed.updates.length > 0 && <p className="text-xs text-ink-3">{t('agent.ketchup.heroSubline')}</p>}
          </div>

          {banner ? (
            <div data-testid="ketchup-escalation-banner" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-rose-600 dark:text-rose-400">
                {t('agent.ketchup.toastEscalationReady', { reason: t(REASON_KEYS[banner.reasonTag]), count: banner.count })}
              </span>
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => useUI.getState().openButlerHarness()} className="inline-flex h-6 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-semibold text-white transition hover:bg-primary-hover">
                  <span className="text-white">{t('agent.ketchup.goToHarnessBtn')}</span>
                  <ArrowUpRight size={11} aria-hidden="true" />
                </button>
                <button type="button" aria-label={t('agent.ketchup.irreversibleCancelBtn')} onClick={() => setBanner(null)} className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition hover:bg-fill-hover hover:text-ink">
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          <section aria-labelledby="ketchup-calls-heading" className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="ketchup-calls-heading" className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                <Clock size={13} className="text-warning" aria-hidden="true" />
                <span>{t('agent.ketchup.secCallsHeading')}</span>
                <span className={`${PILL_BASE} ${WARN_TONE} tabular-nums`}>{feed.decisions.length}</span>
              </h2>
              <span className="text-xs text-ink-3">{t('agent.ketchup.secCallsHint')}</span>
            </div>
            {feed.decisions.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface-4 px-5 py-7 text-center text-xs text-ink-3 shadow-raise">{t('agent.ketchup.emptyQueue')}</div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {feed.decisions.map((item) => (
                  <DecisionCard
                    partner={item.botId === BUILTIN_BUTLER_BOT_ID ? partner : null}
                    key={item.id} item={item} isFocused={item.id === activeDecisionId} isBusy={busyId === item.id}
                    countdownNowMs={nowMs} evidenceOpen={Boolean(evidenceIds[item.id])} vetoOpen={openVetoId === item.id}
                    confirmOpen={confirmId === item.id} vetoNote={vetoNotes[item.id] ?? ''} priorCounts={priorCounts}
                    onFocus={() => setFocusedId(item.id)} onPrimary={() => handlePrimary(item)}
                    onConfirm={() => void runApprove(item, { confirmIrreversible: true })} onCancelConfirm={() => setConfirmId(null)}
                    onQuickChoice={(choice) => {
                      if (item.isIrreversible) handlePrimary(item);
                      else void runApprove(item, { quickChoice: choice });
                    }}
                    onToggleEvidence={() => handleToggleEvidence(item.id)}
                    onToggleVeto={() => handleToggleVeto(item)}
                    onNoteChange={(note) => setVetoNotes((p) => ({ ...p, [item.id]: note }))}
                    onVeto={(tag) => void handleVeto(item, tag)}
                    onOpenOrigin={() => { void openDecisionOrigin({ accountScope: normalizedScope, item }).catch(() => undefined); }}
                    onDiscuss={() => void handleDiscuss(item)}
                    onLater={() => {
                      useKetchupLater.getState().defer(normalizedScope, item);
                      toast.info(t('agent.ketchup.toastLater'));
                    }}
                  />
                ))}
              </div>
            )}
          </section>

          {feed.deferred.length > 0 && (
            <details className="text-xs text-ink-2">
              <summary className="cursor-pointer font-semibold">{t('agent.ketchup.sectionLater')} · {feed.deferred.length}</summary>
              {feed.deferred.map(item => (
                <div key={item.id} className="flex items-center justify-between gap-2 border-b border-line-soft py-2">
                  <span className="min-w-0 break-words">{item.title}</span>
                  <button type="button" className={`${GHOST_SM} shrink-0`} onClick={() => useKetchupLater.getState().restore(normalizedScope, ketchupDeferralKey(item))}>
                    {t('agent.ketchup.btnReturn')}
                  </button>
                </div>
              ))}
            </details>
          )}

          {feed.updates.length > 0 && (
            <details data-testid="ketchup-updates" className="text-xs text-ink-2">
              <summary className="cursor-pointer font-semibold">{t('agent.ketchup.sectionUpdates')} · {feed.updates.length}</summary>
              {feed.updates.map(item => (
                <article key={item.id} className="flex flex-col gap-1.5 border-b border-line-soft py-3">
                  <h3 className={`break-words font-medium ${item.riskLevel === 'high' ? 'text-warning' : 'text-ink'}`}>{item.title}</h3>
                  {item.summary !== item.title && <p className="break-words leading-relaxed">{item.summary}</p>}
                  <div className="flex flex-wrap items-center gap-1">
                    {item.quickOptions?.map(choice => (
                      <button key={choice} type="button" disabled={busyId === item.id} className={GHOST_SM}
                        onClick={() => void runApprove(item, { quickChoice: choice })}>{choice}</button>
                    ))}
                    <button type="button" disabled={busyId === item.id} className={GHOST_SM} onClick={() => void handleDiscuss(item)}>{t('agent.ketchup.btnExplain')}</button>
                    {(item.rid || item.sessionKey || item.cardId || item.linkUrl) && (
                      <button type="button" className={GHOST_SM} onClick={() => void openDecisionOrigin({ accountScope: normalizedScope, item })}>
                        {t('agent.ketchup.btnOpenOrigin')}
                      </button>
                    )}
                    <button type="button" className={GHOST_SM} onClick={() => {
                      if (item.insightId && resolveButlerAccountScope() === normalizedScope) {
                        useButlerCognition.getState().markInsightFeedback(item.insightId, 'acknowledged');
                      }
                    }}>{t('agent.ketchup.btnRead')}</button>
                  </div>
                </article>
              ))}
            </details>
          )}

          {feed.running.length > 0 ? (
            <section aria-labelledby="ketchup-running-heading" className="flex flex-col gap-2.5">
              <h2 id="ketchup-running-heading" className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                <Zap size={13} className="text-primary" aria-hidden="true" />
                <span>{t('agent.ketchup.secRunningHeading')}</span>
                <span className={`${PILL_BASE} ${PRIMARY_TONE} tabular-nums`}>{feed.running.length}</span>
              </h2>
              <div className="flex flex-col gap-2">
                {feed.running.map((item) => (
                  <RunningRow key={item.id} item={item} onInspect={() => { void openRunningItemContext({ accountScope: normalizedScope, item }).catch(() => undefined); }} />
                ))}
              </div>
            </section>
          ) : null}

          {feed.shipped.length > 0 ? (
            <section aria-labelledby="ketchup-shipped-heading" className="flex flex-col gap-2.5">
              <h2 id="ketchup-shipped-heading" className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                <CheckCircle2 size={13} className="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span>{t('agent.ketchup.secShippedHeading')}</span>
                <span className={`${PILL_BASE} ${GREEN_TONE} tabular-nums`}>{feed.shipped.length}</span>
              </h2>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {feed.shipped.map((item) => (
                  <ShippedCard key={item.id} item={item} busy={busyRollbackId === item.id} onRollback={() => void handleRollback(item)} onView={() => { void handleViewShipped(item).catch(() => undefined); }} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      <KetchupGoalBar accountScope={normalizedScope} visibleBots={visibleBots} activeBotId={effectiveBotId} onSelectBot={selectBot} />
    </section>
  );
}

export default KetchupHomeSurface;
