import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, CheckCircle2, ChevronDown, Clock, ExternalLink, History, Keyboard, Reply,
  Loader2, MessageSquareText, PanelLeft, Settings2, RefreshCw, RotateCcw, ShieldAlert, X, Zap,
} from 'lucide-react';
import { DEFAULT_PROACTIVE_QUIET_HOURS, runBotLookAround } from '../agent/botLookAroundRuntime';
import {
  approveDecisionItem, isKetchupWorkspaceScope, openDecisionOrigin, openRunningItemContext, prepareKetchupQuestion,
  requestShippedRollback, vetoDecisionItemWithReason,
} from '../agent/ketchupActions';
import { useAllFollowupRecords } from '../agent/messageFollowupRecords';
import { buildChangesSinceAwayDigest, extractDecisionQuickOptions } from '../agent/workDelegationContinuity';
import rocketFlight from '../assets/rocket-flight.svg';
import { useT, type MessageKey, type TranslateFn } from '../i18n';
import PartnerChooser from './PartnerChooser';
import PartnerAvatar from './PartnerAvatar';
import {
  computeLookAroundNextSlot, containsAnySecret, DEFAULT_BOT_LOOK_AROUND_SETTING,
  isSafeSuggestionLinkUrl, isWithinQuietHours, startOfLocalDayMs,
  type BotLookAroundBotState, type BotLookAroundRunRecord, type BotProactiveSuggestion,
} from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID, type BotProfileRecord } from '../lib/botProfiles';
import { formatVetoCountdown, type BotVetoActionRecord } from '../lib/botTrustLadder';
import {
  BOT_ACTION_MODES, buildKetchupFeed, canDeferKetchupItem, canReplyToDecision, closedKetchupCardIds, clusterRecurrentVetoReasons,
  ketchupDeferralKey, RECURRENT_VETO_THRESHOLD, VETO_REASON_TAGS,
  type DecisionCategory, type DecisionItem, type DecisionRecommendationCode, type DecisionRiskReasonCode,
  type KetchupAttentionInput, type KetchupCompletedCardInput, type KetchupRunningInput,
  type RunningPredicateItem, type ShippedOutcomeItem, type VetoReasonTag,
} from '../lib/ketchupFeed';
import { useAcpAgents } from '../stores/acpAgents';
import { useAgentAttention } from '../stores/agentAttention';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { useButlerCognition } from '../stores/butlerCognition';
import { useKetchupLater } from '../stores/ketchupLater';
import { useChiefIdentity } from './useChiefIdentity';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { DEFAULT_PROACTIVE_CHECKS, useProactiveChecks } from '../stores/proactiveChecks';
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
const PRIMARY_TONE = 'bg-fill-2 text-ink-2';
const GREEN_TONE = 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400';
const GHOST_SM = 'inline-flex min-h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink disabled:opacity-50';
const PRIMARY_ACTION = 'bg-(--action-bg) text-(color:--action-fg) hover:opacity-85 active:scale-[0.98]';
const SECTION_TOGGLE = 'flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-2 font-medium transition-colors hover:bg-fill-hover hover:text-ink [&::-webkit-details-marker]:hidden';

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
  if (node.closest('[role="dialog"], input, textarea, select, button, a, summary, [contenteditable]')) return true;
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
  if (canReplyToDecision(item)) return 'reply';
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
  if (action === 'reply') return ['agent.ketchup.rec.replyDecision', item.sourceKind === 'away_decision' ? 'agent.ketchup.risk.quickReply' : 'agent.ketchup.replyHint'];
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
  reply: 'agent.ketchup.btnReply',
};

function normalizeEpochMs(ts: number): number {
  return !Number.isFinite(ts) || ts <= 0 ? Date.now() : ts < 1e12 ? ts * 1000 : ts;
}


function errorToast(message: string | null | undefined, fallback: string): void {
  const safe = message && !containsAnySecret(message) ? message : fallback;
  toast.show({ kind: 'error', message: safe });
}

function DecisionCard({
  item, partner, isFocused, highlighted, isBusy, blocked, countdownNowMs, evidenceOpen, vetoOpen, confirmOpen, vetoNote, priorCounts, replyOpen, onReply,
  onFocus, onPrimary, onConfirm, onCancelConfirm, onQuickChoice, onToggleEvidence, onToggleVeto, onNoteChange, onVeto, onOpenOrigin, onDiscuss, onLater,
}: {
  item: DecisionItem; isFocused: boolean; highlighted: boolean; isBusy: boolean; blocked: boolean; countdownNowMs: number;
  partner: ReturnType<typeof useChiefIdentity> | null;
  evidenceOpen: boolean; vetoOpen: boolean; confirmOpen: boolean; vetoNote: string;
  priorCounts: Partial<Record<VetoReasonTag, number>>;
  onFocus: () => void; onPrimary: () => void; onConfirm: () => void; onCancelConfirm: () => void;
  onQuickChoice: (choice: string) => void; onToggleEvidence: () => void; onToggleVeto: () => void;
  onNoteChange: (note: string) => void; onVeto: (tag: VetoReasonTag) => void; onOpenOrigin: () => void;
  onDiscuss: () => void; onLater: () => void;
  replyOpen: boolean; onReply: (text: string) => void;
}) {
  const t = useT();
  const hasCountdown = item.vetoStatus === 'pending' && item.expiresAt !== undefined;
  const [reply, setReply] = useState('');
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
  const canSkip = canDeferKetchupItem(item) && item.sourceKind !== 'away_decision';
  const vetoDisabled = isVetoDisabledItem(item);
  const staticBadge = item.category === 'veto_countdown' ? null : CATEGORY_BADGES[item.category];
  const detailsLabel = t(evidenceOpen ? 'agent.ketchup.btnHideEvidence' : task ? 'agent.ketchup.btnRequest' : 'agent.ketchup.details');
  const impactInline = !replyOpen && (item.isIrreversible || action === 'repair' || action === 'permission'
    || action === 'run' || action === 'task' || Boolean(item.quickOptions?.length));
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (highlighted) cardRef.current?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  return (
    <article ref={cardRef} data-testid="ketchup-decision-card" data-decision-id={item.id} data-focused={isFocused}
      onClick={onFocus} onFocus={onFocus}
      className={`flex min-w-0 scroll-my-3 flex-col gap-2.5 rounded-2xl border bg-surface-4 px-4 py-3.5 transition-colors @min-[580px]/brief:px-5 ${highlighted
        ? 'border-ink-3 ring-1 ring-ink/5' : 'border-line hover:border-line-strong'}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
        {partner ? <PartnerAvatar {...partner} size={22} /> : <span aria-hidden="true">{item.botEmoji}</span>}
        <span className="max-w-[40%] truncate font-medium" title={t(BOT_ACTION_MODES[item.botTrustBadge].hint)}>{partner?.name ?? item.botName}</span>
        {countdown && !countdown.expired ? (
          <span className={`${PILL_BASE} tabular-nums ${item.isIrreversible ? ROSE_TONE : WARN_TONE}`}>
            <Clock size={12} aria-hidden="true" />
            {t(item.isIrreversible ? 'agent.ketchup.badgeReviewCountdown' : 'agent.ketchup.badgeCountdown', { countdown: countdown.label })}
          </span>
        ) : item.vetoStatus === 'ready_to_execute' || countdown?.expired || !staticBadge ? (
          <span className={`${PILL_BASE} ${WARN_TONE}`}>{t('agent.ketchup.badgeReady')}</span>
        ) : (
          <span className={`${PILL_BASE} ${staticBadge.tone}`}>{t(staticBadge.key)}</span>
        )}
        {item.isIrreversible && (hasCountdown || item.vetoStatus === 'ready_to_execute') && (
          <span className={`${PILL_BASE} ${ROSE_TONE}`}>{t('agent.ketchup.badgeIrreversible')}</span>
        )}
        <button type="button" aria-expanded={evidenceOpen} aria-keyshortcuts={isFocused ? 'D' : undefined} onClick={onToggleEvidence} className={`${GHOST_SM} -my-1 -mr-1 ml-auto`}>
          {detailsLabel}<ChevronDown size={13} aria-hidden="true" className={`transition-transform ${evidenceOpen ? 'rotate-180' : ''}`} />
        </button>
      </div>

      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        <h3 className="text-base font-semibold leading-snug text-ink">{item.title}</h3>
        {summary && <p className="text-sm leading-relaxed text-ink-2">{summary}</p>}
        {!summary && evidence && <p className="text-sm leading-relaxed text-ink-2">{evidence}</p>}
        {impactInline && <p className={`text-xs leading-relaxed ${item.isIrreversible ? 'font-medium text-rose-600 dark:text-rose-400' : 'text-ink-2'}`}>{t(impact)}</p>}
      </div>

      {blocked && <p role="status" className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-ink">{t('agent.ketchup.busySuggestion')}</p>}
      {replyOpen ? (
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          if (!isBusy && reply.trim()) onReply(reply.trim());
        }}>
          <textarea autoFocus rows={2} value={reply} disabled={isBusy} maxLength={400}
            onChange={event => setReply(event.target.value)} aria-label={t('agent.ketchup.yourAnswer')}
            placeholder={t('agent.ketchup.answerPlaceholder')}
            className="block w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/15" />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-ink-2 @max-[420px]/brief:w-full">{t(item.sourceKind === 'away_decision' ? 'agent.ketchup.risk.quickReply' : 'agent.ketchup.replyHint')}</span>
            <button type="button" className={GHOST_SM} disabled={isBusy} onClick={onPrimary}>{t('common.cancel')}</button>
            <button type="submit" disabled={!reply.trim() || isBusy} className={`h-8 rounded-lg px-3 text-xs font-medium transition disabled:opacity-50 ${PRIMARY_ACTION}`}>
              {t(item.sourceKind === 'away_decision' ? 'agent.ketchup.recordAnswer' : 'agent.ketchup.sendAnswer')}
            </button>
          </div>
        </form>
      ) : item.quickOptions?.length ? (
        <div className="flex flex-wrap gap-2">
          {item.quickOptions.map(choice => (
            <button key={choice} type="button" disabled={isBusy} onClick={() => onQuickChoice(choice)}
              className="min-h-8 max-w-full rounded-lg border border-line-strong px-3 py-1.5 text-left text-sm font-medium text-ink [overflow-wrap:anywhere] hover:bg-fill-hover disabled:opacity-50">
              {choice}
            </button>
          ))}
        </div>
      ) : null}

      {!replyOpen && <div className="flex flex-wrap items-center gap-1.5 @max-[420px]/brief:gap-1">
        <button type="button" disabled={isBusy} onClick={onPrimary} aria-keyshortcuts={isFocused ? 'Enter' : undefined}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition disabled:opacity-60 @max-[420px]/brief:px-2 ${item.quickOptions?.length
            ? 'border border-line text-ink-2 hover:bg-fill-hover' : PRIMARY_ACTION}`}>
          {isBusy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            : action === 'discuss' ? <MessageSquareText size={14} aria-hidden="true" />
            : action === 'reply' ? <Reply className="@max-[420px]/brief:hidden" size={14} aria-hidden="true" />
            : action === 'origin' || action === 'permission' || action === 'attention' ? <ArrowUpRight size={14} aria-hidden="true" />
            : <Zap size={14} aria-hidden="true" />}
          {t(PRIMARY_LABEL[action])}
        </button>
        {action !== 'discuss' && (
          <button type="button" disabled={isBusy} onClick={onDiscuss} title={t('agent.ketchup.risk.askOnly')}
            aria-label={t('agent.ketchup.btnExplain')} className={`${GHOST_SM} h-8`}>
            <MessageSquareText size={14} aria-hidden="true" />
            <span className="@max-[420px]/brief:sr-only">{t('agent.ketchup.btnExplain')}</span>
          </button>
        )}
        {canDeferKetchupItem(item) && (
          <button type="button" disabled={isBusy} onClick={onLater} aria-label={t('agent.ketchup.btnLater')} title={t('agent.ketchup.btnLater')} className={`${GHOST_SM} h-8`}>
            <Clock size={13} aria-hidden="true" className="@max-[420px]/brief:hidden" />
            <span className="@max-[420px]/brief:hidden">{t('agent.ketchup.btnLater')}</span>
            <span className="@min-[420px]/brief:hidden">{t('agent.ketchup.laterShort')}</span>
          </button>
        )}
        {canSkip && <button type="button" disabled={isBusy} onClick={() => onVeto('skip_only')} className={`${GHOST_SM} ml-auto h-8 @max-[420px]/brief:px-1`}
          aria-label={t('agent.ketchup.skipOnce')}>
          <span className="@max-[420px]/brief:hidden">{t('agent.ketchup.skipOnce')}</span>
          <span className="@min-[420px]/brief:hidden">{t('agent.ketchup.skipShort')}</span>
        </button>}
        {!vetoDisabled && !canSkip && (
          <button type="button" disabled={isBusy} aria-expanded={vetoOpen} aria-keyshortcuts={isFocused ? 'V' : undefined} onClick={onToggleVeto}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 text-xs font-medium text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-400">
            <X size={13} aria-hidden="true" />{t(item.sourceKind === 'veto' ? 'agent.ketchup.btnCancelPending' : 'agent.ketchup.btnVetoTeach')}
          </button>
        )}
      </div>}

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

      {evidenceOpen && (
        <div data-testid="ketchup-evidence-drawer" className="space-y-2 border-t border-line-soft pt-3 text-xs leading-relaxed text-ink-2 [overflow-wrap:anywhere]">
          <p className="font-medium text-ink">{t(recommendation)}</p>
          {!impactInline && !replyOpen && <p>{t(impact)}</p>}
          {summary && evidence && <p>{evidence}</p>}
          {item.evidenceDetail && item.evidenceDetail !== item.summary && item.evidenceDetail !== item.evidenceLine && (
            <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-2.5">{item.evidenceDetail}</pre>
          )}
          {task && (
            <details>
              <summary className="cursor-pointer font-medium">{t('agent.ketchup.originalTask')}</summary>
              <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-2.5">{task}</pre>
            </details>
          )}
          {(safeLink || hasOrigin || canSkip) && <div className="flex flex-wrap items-center gap-2">
            {safeLink && (
              <a href={safeLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                <ExternalLink size={12} aria-hidden="true" />{t('agent.ketchup.btnOpenLink')}
              </a>
            )}
            {hasOrigin && (
              <button type="button" onClick={onOpenOrigin} className={GHOST_SM}>
                {t('agent.ketchup.btnOpenOrigin')}<ArrowUpRight size={12} aria-hidden="true" />
              </button>
            )}
            {canSkip && <button type="button" disabled={isBusy} aria-expanded={vetoOpen} aria-keyshortcuts={isFocused ? 'V' : undefined} onClick={onToggleVeto}
              className="ml-auto rounded-md px-2 py-1 font-medium text-ink-2 hover:bg-fill-hover hover:text-ink">
              {t('agent.ketchup.btnFeedback')}
            </button>}
          </div>}
        </div>
      )}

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

function RunningRow({ item, chief, onInspect }: { item: RunningPredicateItem; chief: ReturnType<typeof useChiefIdentity>; onInspect: () => void }) {
  const t = useT();
  return (
    <button type="button" data-testid="ketchup-running-row" onClick={onInspect}
      className="group flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-fill-hover">
      {item.botId === BUILTIN_BUTLER_BOT_ID ? <PartnerAvatar {...chief} size={28} /> : <span aria-hidden="true">{item.botEmoji}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{item.title}</span>
        {item.predicateText && item.predicateText !== item.title &&
          <span className="mt-0.5 block truncate text-xs text-ink-2">{item.predicateText}</span>}
      </span>
      <span className="inline-flex items-center gap-1 text-xs text-ink-2">
        {t('agent.ketchup.btnInspectRun')}<ArrowUpRight size={14} aria-hidden="true" className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
      </span>
    </button>
  );
}

function ShippedCard({ item, chief, busy, onRollback, onView }: {
  chief: ReturnType<typeof useChiefIdentity>;
  item: ShippedOutcomeItem; busy: boolean; onRollback: () => void; onView: () => void;
}) {
  const t = useT();
  const handedOff = item.source === 'veto_executed' || item.source === 'ci_handoff';
  const passed = item.source === 'ci_passed';
  const receipt = item.vetoKind === 'external_reply' || item.vetoKind === 'git_push_pr'
    ? t('agent.ketchup.receiptExternal') : item.vetoKind === 'handover_workspace'
    ? t('agent.ketchup.receiptTransfer') : t('agent.ketchup.receiptTask');
  return (
    <article data-testid="ketchup-shipped-card" className="flex min-w-0 flex-col gap-2 border-b border-line-soft px-2 py-4 wrap-anywhere last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`${PILL_BASE} ${handedOff ? PRIMARY_TONE : GREEN_TONE}`}>
          {handedOff ? <ArrowUpRight size={12} aria-hidden="true" /> : <CheckCircle2 size={12} aria-hidden="true" />}
          <span>{t(handedOff ? 'agent.ketchup.badgeHandedOff' : passed ? 'agent.ketchup.ciPassed' : item.source === 'away_delivered' ? 'agent.ketchup.badgeDelivered' : 'agent.ketchup.badgeVerified')}</span>
        </span>
        <time className="text-xs tabular-nums text-ink-3">{formatClockTime(item.completedAt, Date.now(), t)}</time>
        {item.diffFiles !== undefined ? (
          <span className="font-mono text-xs text-ink-3 tabular-nums">
            {t('agent.ketchup.diffSummary', { files: item.diffFiles, added: item.diffAdded ?? 0, removed: item.diffRemoved ?? 0 })}
          </span>
        ) : null}
      </div>
      <div className="text-sm font-semibold leading-snug text-ink">
        {item.botId === BUILTIN_BUTLER_BOT_ID ? <span className="mr-1" title={chief.name}><PartnerAvatar {...chief} size={20} /></span>
          : item.botEmoji ? <span className="mr-1" aria-hidden="true">{item.botEmoji}</span> : null}
        {passed ? t('agent.ketchup.previousIssue', { title: item.title }) : item.title}
      </div>
      {handedOff ? (
        <div className="text-xs leading-relaxed text-ink-2">
          <p>{item.source === 'ci_handoff' ? t('agent.ketchup.awaitingCheck') : receipt}</p>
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
        <div className="flex flex-wrap items-center gap-1">
          {item.linkUrl && <a href={item.linkUrl} target="_blank" rel="noopener noreferrer" className={GHOST_SM}>
            {t('agent.ketchup.btnOpenLink')}<ExternalLink size={12} aria-hidden="true" />
          </a>}
          {item.cardId || item.rid || item.sessionKey ? (
            <button type="button" onClick={onView} className={GHOST_SM}>
              <span>{t(item.sessionKey ? 'agent.ketchup.btnConversation' : 'agent.ketchup.btnViewResult')}</span>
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
  const chief = useChiefIdentity(normalizedScope);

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
  const proactiveScope = useProactiveChecks((s) => s.accountScope);
  const proactiveSettings = useProactiveChecks((s) => s.settings);
  const hydrateProactive = useProactiveChecks((s) => s.hydrate);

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
  const [replyId, setReplyId] = useState<string | null>(null);
  const [evidenceIds, setEvidenceIds] = useState<Record<string, boolean>>({});
  const [openVetoId, setOpenVetoId] = useState<string | null>(null);
  const [vetoNotes, setVetoNotes] = useState<Record<string, string>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [blockedId, setBlockedId] = useState<string | null>(null);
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
    hydrateProactive(normalizedScope);
    hydrateFb(normalizedScope);
    lookSeqRef.current += 1;
    lookPendingRef.current = false;
    rollbackSeqRef.current += 1;
    rollbackBusyRef.current = false;
    setOpenVetoId(null);
    setConfirmId(null);
    setFocusedId(null);
    setReplyId(null);
    setEvidenceIds({});
    setVetoNotes({});
    setBanner(null);
    setBlockedId(null);
    setBusyRollbackId(null);
    setLookPending(false);
  }, [normalizedScope, hydrateBots, hydrateLook, hydrateProactive, hydrateFb]);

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
      const botId = visibleBots.find(bot => bot.engineKind === 'acp' && bot.activeAcpSessionKey === s.sessionKey)?.id;
      if (s.status === 'running' || s.status === 'connecting') {
        const step = s.status === 'connecting' ? t('agent.ketchup.connecting') : s.plan.find(p => p.status === 'in_progress')?.content;
        runningSessions.push({ id: `acp:${s.sessionKey}`, botId, title: s.title || s.agentName, predicateText: step, sessionKey: s.sessionKey, cardId: s.linkedTodoId, startedAt: s.updatedAt || s.createdAt, source: 'acp' });
      }
      for (const perm of s.pendingPermissions) {
        attentionItems.push({ id: `acp-perm:${s.sessionKey}:${perm.requestId}`, botId, sourceKind: 'acp_permission', bucket: 'needs_you', severity: 'high', title: perm.toolCall.title || s.title || s.agentName, summary: perm.reason, workspaceRoot: s.workspaceRoot, provider: s.agentName, targetView: 'acp-hub', targetId: s.sessionKey, requestId: perm.requestId, sessionKey: s.sessionKey, cardId: s.linkedTodoId, stateStartedAt: perm.createdAt, updatedAt: perm.createdAt });
      }
    }

    if (isKetchupWorkspaceScope(codexScope, normalizedScope)) {
      const seen = new Set<string>();
      const pushCodex = (tid: string, predicateText = '') => {
        const meta = codexThreads.find((th) => th.id === tid);
        const botId = codexThreadStates[tid]?.ownerBotId ?? visibleBots.find(bot => bot.activeChatThreadId === tid)?.id;
        runningSessions.push({ id: `codex:${tid}`, botId, title: meta?.name || meta?.preview || t('agent.ketchup.untitledTask'), predicateText, sessionKey: tid, startedAt: meta ? normalizeEpochMs(meta.updatedAt || meta.createdAt) : snapNow, source: 'codex' });
      };
      for (const [tid, ts] of Object.entries(codexThreadStates)) {
        if (ts.status !== 'running' && ts.status !== 'connecting') continue;
        seen.add(tid);
        const evt = ts.events.find((e) => e.status === 'running');
        pushCodex(tid, ts.status === 'connecting' ? t('agent.ketchup.connecting') : evt?.title);
      }
      if ((codexStatus === 'running' || codexStatus === 'connecting') && codexActiveId && !seen.has(codexActiveId)) pushCodex(codexActiveId);
    }

    const completedCards: KetchupCompletedCardInput[] = [];
    if (isCurrentAuthScope) {
      for (const card of workCards) {
        if (card.state.waitState === 'canceled') continue;
        if (!card.done && card.state.ownerKind !== 'human' && card.state.waitState === 'none' && (card.state.stage === 'in_progress' || card.state.stage === 'verifying')) {
          const step = card.state.stage === 'verifying' ? t('agent.ketchup.stage.verify')
            : card.state.nextStep ? t('agent.ketchup.nextStep', { step: card.state.nextStep }) : '';
          runningSessions.push({ id: `card:${card.id}`, title: card.title, predicateText: step, cardId: card.id, startedAt: card.updatedAt || card.createdAt, source: 'work_card' });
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
    codexActiveId, codexThreads, codexThreadStates, workCards, workEvidences, workActions, followups, t,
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

  const isBusy = (id: string) => busyIds.has(`${normalizedScope}\0${id}`);
  const runDecisionTask = useCallback(async (id: string, fn: (requestScope: string) => Promise<void>) => {
    const requestScope = scopeRef.current;
    const lockKey = `${requestScope}\0${id}`;
    if (busyIdsRef.current.has(lockKey)) return;
    busyIdsRef.current.add(lockKey);
    setBusyIds(new Set(busyIdsRef.current));
    try {
      await fn(requestScope);
    } catch {
      if (mountedRef.current && scopeRef.current === requestScope) {
        errorToast(undefined, t('agent.ketchup.toastActionFailed'));
      }
    } finally {
      busyIdsRef.current.delete(lockKey);
      if (mountedRef.current) setBusyIds(new Set(busyIdsRef.current));
    }
  }, [t]);

  const runApprove = useCallback((item: DecisionItem, opts?: { quickChoice?: string; replyText?: string; confirmIrreversible?: boolean }) =>
    runDecisionTask(item.id, async (requestScope) => {
      setBlockedId(null);
      const res = await approveDecisionItem({ accountScope: requestScope, item, ...opts });
      if (!mountedRef.current || scopeRef.current !== requestScope) return;
      if (res.ok) {
        setReplyId(p => p === item.id ? null : p);
        setConfirmId((p) => (p === item.id ? null : p));
        setOpenVetoId((p) => (p === item.id ? null : p));
        if (res.reason === 'seeded_composer_fallback') toast.info(t('agent.ketchup.toastDraft'));
        else if (item.sourceKind === 'veto') toast.success(t('agent.ketchup.toastApproved'));
        else if (item.sourceKind === 'away_decision' && (opts?.quickChoice || opts?.replyText)) toast.success(t('agent.ketchup.toastChosen'));
        else if (opts?.replyText) toast.success(t('agent.ketchup.toastAnswer'));
        else if (item.sourceKind === 'suggestion' || item.sourceKind === 'insight') toast.success(t('agent.ketchup.toastTask'));
      } else if (res.reason === 'irreversible_confirmation_required') {
        setConfirmId(item.id);
      } else if (res.reason === 'session_busy') {
        setBlockedId(item.id);
      } else if (res.reason === 'contains_secret') {
        toast.error(t('agent.ketchup.toastGoalSecret'));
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
    if (action === 'reply') {
      setOpenVetoId(null);
      setConfirmId(null);
      setReplyId(id => id === item.id ? null : item.id);
    }
    else if (action === 'discuss') void handleDiscuss(item);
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
      if (reasonTag === 'skip_only' && item.sourceKind !== 'veto') {
        toast.info(t('agent.ketchup.toastSkipped'));
        return;
      }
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


  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (hasOpenModal()) return;
      if (e.key === 'Escape') {
        if (replyId !== null) { e.preventDefault(); setReplyId(null); }
        else if (openVetoId !== null || confirmId !== null) { e.preventDefault(); setOpenVetoId(null); setConfirmId(null); }
        else if (activeDecisionId && evidenceIds[activeDecisionId]) { e.preventDefault(); handleToggleEvidence(activeDecisionId); }
        return;
      }
      if (isIgnoredKeyTarget(e.target) || isIgnoredKeyTarget(document.activeElement)) return;
      const list = feed.decisions;
      if (list.length === 0) return;
      const idx = activeDecisionId ? Math.max(0, list.findIndex((d) => d.id === activeDecisionId)) : 0;
      const cur = list[idx];
      const key = e.key.toLowerCase();
      if (key === 'j' || key === 'k') {
        e.preventDefault();
        setConfirmId(null);
        setOpenVetoId(null);
        setFocusedId(list[(idx + (key === 'j' ? 1 : -1) + list.length) % list.length].id);
      }
      else if (e.key === 'Enter' && cur && !openVetoId && !confirmId) { e.preventDefault(); handlePrimary(cur); }
      else if (key === 'v' && cur && !isVetoDisabledItem(cur)) { e.preventDefault(); handleToggleVeto(cur); }
      else if (key === 'd' && cur) { e.preventDefault(); handleToggleEvidence(cur.id); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [feed.decisions, activeDecisionId, openVetoId, confirmId, replyId, evidenceIds, handlePrimary, handleToggleVeto, handleToggleEvidence]);

  const isLooking = lookPending || Boolean(scopedRunning[effectiveBotId]);
  const proactiveEnabled = proactiveScope === normalizedScope ? proactiveSettings.enabled : DEFAULT_PROACTIVE_CHECKS.enabled;
  const activeLook = scopedStates[effectiveBotId];
  const lastLookAt = findLatestRunEnd(activeLook?.runs);
  const lastCheckFailed = lastLookAt !== undefined && activeLook?.runs.some(r => r.endedAt === lastLookAt && (r.outcome === 'error' || r.outcome === 'paused_failures'));
  const nextSlot = proactiveEnabled
    ? computeLookAroundNextSlot(activeLook?.setting ?? DEFAULT_BOT_LOOK_AROUND_SETTING, { armedAt: activeLook?.armedAt, runs: activeLook?.runs ?? [] }, snapshotNow)
    : undefined;
  const inQuietHours = proactiveEnabled && isWithinQuietHours(snapshotNow, DEFAULT_PROACTIVE_QUIET_HOURS);
  const heartbeat = isLooking ? t('agent.ketchup.statusRunning')
    : lastCheckFailed ? t('agent.ketchup.statusFailed')
    : !proactiveEnabled ? (lastLookAt !== undefined
        ? `${t('agent.ketchup.statusLastOnly', { last: formatClockTime(lastLookAt, snapshotNow, t) })} · ${t('agent.proactive.summaryOff')}`
        : t('agent.proactive.summaryOff'))
    : lastLookAt !== undefined && nextSlot !== undefined ? t('agent.ketchup.statusLastNext', { last: formatClockTime(lastLookAt, snapshotNow, t), next: formatClockTime(nextSlot, snapshotNow, t) })
    : lastLookAt !== undefined ? t('agent.ketchup.statusLastOnly', { last: formatClockTime(lastLookAt, snapshotNow, t) })
    : '';
  const showCheckFailure = lastCheckFailed && !isLooking;
  const incomplete = feed.decisions.length === 0 && showCheckFailure;
  const heroHeadline = incomplete
    ? t('agent.ketchup.incomplete')
    : feed.decisions.length === 0
    ? (feed.running.length > 0 ? t('agent.ketchup.heroClearWithRunning', { running: feed.running.length }) : t('agent.ketchup.heroClear'))
    : [
        feed.counts.calls && t('agent.ketchup.heroActive', { calls: feed.counts.calls }),
        feed.counts.suggestions && t('agent.ketchup.heroSuggestions', { count: feed.counts.suggestions }),
        feed.counts.vetos && t('agent.ketchup.heroCountdowns', { count: feed.counts.vetos }),
      ].filter(Boolean).join(' · ');

  const empty = !banner && !feed.decisions.length && !feed.updates.length
    && !feed.deferred.length && !feed.running.length && !feed.shipped.length;
  const status = [heartbeat, inQuietHours && t('agent.ketchup.statusQuietNote')].filter(Boolean).join(' · ');

  return (
    <section data-testid="ketchup-home-surface" aria-label={t('agent.ketchup.regionAria')} className={`launch-home @container/brief flex h-full min-h-0 flex-1 flex-col bg-surface-3 text-ink ${empty ? 'overflow-y-auto' : 'overflow-hidden'}`}>
      <header className="launch-header sticky top-0 z-10 flex h-[46px] shrink-0 items-center justify-between gap-2 border-b border-line bg-surface-4 px-4 max-lg:pl-14 max-sm:pr-2 lg:h-[60px] lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          {sidebarCollapsed ? (
            <button type="button" onClick={toggleSidebar} title={t('butler.sidebar.expandTitle')} aria-label={t('butler.sidebar.expandAria')} className="hidden size-8 shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink lg:flex">
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <span className="truncate text-sm font-semibold lg:text-base">{t(empty ? 'agent.ketchup.launch.new' : 'agent.ketchup.topTitle')}</span>
          {(!empty || isLooking || lastCheckFailed) && <span role="status" title={status} className={`truncate text-xs ${showCheckFailure ? 'text-warning' : 'text-ink-3'}`}>{status}</span>}
        </div>
        <div className="launch-actions flex shrink-0 items-center gap-1 lg:gap-2">
          <PartnerChooser scope={normalizedScope} />
          <button type="button" data-testid="ketchup-look-now-btn" title={[t('agent.ketchup.lookNowBtn'), status].filter(Boolean).join(' · ')} aria-busy={isLooking} disabled={isLooking} onClick={() => void handleLookNow()} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink disabled:opacity-60">
            <RefreshCw size={16} className={isLooking ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
            <span className="sr-only">{t('agent.ketchup.lookNowBtn')}</span>
          </button>
          <button type="button" title={t('butler.roomPanel.aiSettings')} aria-label={t('butler.roomPanel.aiSettings')}
            onClick={() => useUI.getState().setModule('settings', 'ai')}>
            <Settings2 size={17} aria-hidden="true" />
          </button>
          {feed.decisions.length > 0 && <button type="button" title={t('agent.ketchup.shortcutsHintTitle')} aria-label={t('agent.ketchup.shortcutsHintTitle')} onClick={() => toast.info(t('agent.ketchup.shortcutsHintTitle'))} className="hidden h-7 items-center gap-1 rounded-lg px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink lg:inline-flex">
            <Keyboard size={16} aria-hidden="true" />
          </button>}
        </div>
      </header>

      {/* Keep the editor mounted as updates arrive so an in-progress draft survives. */}
      <div className={`px-4 @min-[680px]/brief:px-7 ${empty ? 'launch-heading mt-auto shrink-0 text-center' : 'min-h-0 flex-1 overflow-y-auto py-7'}`}>
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5">
          {empty ? (
            <h1>
              {!showCheckFailure && <img src={rocketFlight} alt="" width={192} height={120} className="mx-auto mb-4 [@media(max-height:640px)]:hidden" />}
              {t('agent.ketchup.launch.title')}
            </h1>
          ) : (
            <div>
              <h1 className={`text-xl font-semibold tracking-tight text-balance @min-[480px]/brief:text-2xl ${incomplete ? 'text-warning' : ''}`}>{heroHeadline}</h1>
              {status && <p role="status" className={`mt-1 text-xs @min-[420px]/brief:hidden ${showCheckFailure ? 'text-warning' : 'text-ink-2'}`}>{status}</p>}
            </div>
          )}

          {banner ? (
            <div data-testid="ketchup-escalation-banner" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-rose-600 dark:text-rose-400">
                {t('agent.ketchup.toastEscalationReady', { reason: t(REASON_KEYS[banner.reasonTag]), count: banner.count })}
              </span>
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => useUI.getState().openButlerHarness()} className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition ${PRIMARY_ACTION}`}>
                  {t('agent.ketchup.goToHarnessBtn')}
                  <ArrowUpRight size={11} aria-hidden="true" />
                </button>
                <button type="button" aria-label={t('agent.ketchup.irreversibleCancelBtn')} onClick={() => setBanner(null)} className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition hover:bg-fill-hover hover:text-ink">
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          {feed.decisions.length > 0 && (
            <section aria-label={t('agent.ketchup.secCallsHeading')} className="flex flex-col gap-3">
                {feed.decisions.map((item) => (
                  <DecisionCard blocked={blockedId === item.id}
                    partner={item.botId === BUILTIN_BUTLER_BOT_ID ? chief : null}
                    key={normalizedScope + ketchupDeferralKey(item)} item={item} isFocused={item.id === activeDecisionId} highlighted={item.id === focusedId} isBusy={isBusy(item.id)}
                    replyOpen={item.id === replyId && canReplyToDecision(item)} onReply={replyText => void runApprove(item, { replyText })}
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
            </section>
          )}

          {feed.deferred.length > 0 && (
            <details className="group text-xs text-ink-2">
              <summary className={SECTION_TOGGLE}>
                <span>{t('agent.ketchup.sectionLater')} · {feed.deferred.length}</span>
                <ChevronDown size={15} aria-hidden="true" className="transition-transform group-open:rotate-180" />
              </summary>
              {feed.deferred.map(item => (
                <div key={item.id} className="flex items-center justify-between gap-2 border-b border-line-soft py-2">
                  <span className="min-w-0 break-words">{item.title}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-ink-3">{formatClockTime(deferredUntil!.get(ketchupDeferralKey(item))!, snapshotNow, t)}</span>
                  <button type="button" className={`${GHOST_SM} shrink-0`} onClick={() => useKetchupLater.getState().restore(normalizedScope, ketchupDeferralKey(item))}>
                    {t('agent.ketchup.btnReturn')}
                  </button>
                </div>
              ))}
            </details>
          )}

          {feed.updates.length > 0 && (
            <details data-testid="ketchup-updates" className="group text-xs text-ink-2">
              <summary className={SECTION_TOGGLE}>
                <span>{t('agent.ketchup.sectionUpdates')} · {feed.updates.length}</span>
                <ChevronDown size={15} aria-hidden="true" className="transition-transform group-open:rotate-180" />
              </summary>
              {feed.updates.map(item => (
                <article key={item.id} className="flex flex-col gap-1.5 border-b border-line-soft py-3">
                  <h3 className={`break-words font-medium ${item.riskLevel === 'high' ? 'text-warning' : 'text-ink'}`}>{item.title}</h3>
                  {item.summary !== item.title && <p className="break-words leading-relaxed">{item.summary}</p>}
                  <div className="flex flex-wrap items-center gap-1">
                    {item.quickOptions?.map(choice => (
                      <button key={choice} type="button" disabled={isBusy(item.id)} className={GHOST_SM}
                        onClick={() => void runApprove(item, { quickChoice: choice })}>{choice}</button>
                    ))}
                    <button type="button" disabled={isBusy(item.id)} className={GHOST_SM} onClick={() => void handleDiscuss(item)}>{t('agent.ketchup.btnExplain')}</button>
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
              <div className="flex flex-col gap-0.5">
                {feed.running.map((item) => (
                  <RunningRow key={item.id} item={item} chief={chief} onInspect={() => { void openRunningItemContext({ accountScope: normalizedScope, item }).catch(() => undefined); }} />
                ))}
              </div>
            </section>
          ) : null}

          {feed.shipped.length > 0 ? (
            <section aria-labelledby="ketchup-shipped-heading" className="flex flex-col gap-2.5">
              <h2 id="ketchup-shipped-heading" className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                <History size={14} className="text-ink-2" aria-hidden="true" />
                <span>{t('agent.ketchup.secShippedHeading')}</span>
                <span className="tabular-nums text-ink-3">{feed.shipped.length}</span>
              </h2>
              <div className="flex flex-col">
                {feed.shipped.map((item) => (
                  <ShippedCard key={item.id} item={item} chief={chief} busy={busyRollbackId === item.id} onRollback={() => void handleRollback(item)}
                    onView={() => void runDecisionTask(item.id, accountScope => openDecisionOrigin({ accountScope, item }))} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      <KetchupGoalBar key={normalizedScope} empty={empty} accountScope={normalizedScope} visibleBots={visibleBots}
        activeBotId={effectiveBotId} onSelectBot={selectBot} />
    </section>
  );
}

export default KetchupHomeSurface;
