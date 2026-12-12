import { useMemo } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { useAllFollowupRecords } from '../agent/messageFollowupRecords';
import { buildChangesSinceAwayDigest } from '../agent/workDelegationContinuity';
import { useT } from '../i18n';
import { buildKetchupFeed, closedKetchupCardIds, type KetchupAttentionInput } from '../lib/ketchupFeed';
import { useAcpAgents } from '../stores/acpAgents';
import { useAgentAttention } from '../stores/agentAttention';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { useButlerCognition } from '../stores/butlerCognition';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useKetchupLater } from '../stores/ketchupLater';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const AWAY_LOOKBACK_MS = 24 * 60 * 60 * 1_000;

export interface KetchupConversationBannerProps {
  accountScope: string;
}

export function useKetchupCounts(accountScope: string) {
  const authScope = useAuth(() => resolveButlerAccountScope());
  const normalizedAuthScope = authScope.trim() || DEFAULT_LOCAL_SCOPE;
  const normalizedScope = accountScope.trim() || normalizedAuthScope;
  const isCurrentAuthScope = normalizedScope === normalizedAuthScope;

  const botProfilesScope = useBotProfiles((state) => state.accountScope);
  const botProfiles = useBotProfiles((state) => state.bots);
  const botTrustScope = useBotTrust((state) => state.accountScope);
  const botVetoActions = useBotTrust((state) => state.vetoActions);
  const lookAroundScope = useBotLookAround((state) => state.accountScope);
  const lookAroundSuggestions = useBotLookAround((state) => state.suggestions);
  const cognitionScope = useButlerCognition((state) => state.accountScope);
  const cognitionInsights = useButlerCognition((state) => state.insights);
  const acpSessions = useAcpAgents((state) => state.sessions);
  const liveAttentionSignals = useAgentAttention((state) => state.liveSignals);
  const attentionReadWatermarks = useAgentAttention((state) => state.readWatermarks);
  const attentionManualUnreadIds = useAgentAttention((state) => state.manualUnreadIds);
  const workCards = useWorkLedger((state) => state.cards);
  const workEvidences = useWorkLedger((state) => state.evidences);
  const workActions = useWorkLedger((state) => state.actions);
  const followupRecords = useAllFollowupRecords();
  const deferredUntil = useKetchupLater(s => s.byScope.get(normalizedScope));

  return useMemo(() => {
    void followupRecords;
    void workEvidences;
    void workActions;

    const roundedNowMs = Math.floor(Date.now() / 60_000) * 60_000;
    const cutoff = roundedNowMs - AWAY_LOOKBACK_MS;

    const scopedBots = botProfilesScope === normalizedScope ? botProfiles : [];
    const scopedVetos =
      botTrustScope === normalizedScope
        ? botVetoActions.filter(
            (item) =>
              item.accountScope === normalizedScope &&
              (item.status === 'pending' || item.status === 'ready_to_execute'),
          )
        : [];
    const scopedSuggestions =
      lookAroundScope === normalizedScope
        ? lookAroundSuggestions.filter((item) => item.status === 'open')
        : [];
    const scopedInsights =
      cognitionScope === normalizedScope
        ? cognitionInsights.filter((item) => item.status === 'unread' && item.level !== 'silent_log')
        : [];
    const digest = isCurrentAuthScope
      ? buildChangesSinceAwayDigest(cutoff, normalizedScope)
      : { needsDecision: [] };

    const attentionItems: KetchupAttentionInput[] = isCurrentAuthScope
      ? Object.values(liveAttentionSignals).map((sig) => ({
          ...sig,
          manualUnread: Boolean(attentionManualUnreadIds[sig.id] ?? sig.manualUnread),
          readAt: attentionReadWatermarks[sig.id] ?? sig.readAt ?? null,
        }))
      : [];

    for (const session of Object.values(acpSessions)) {
      if (session.accountScope ? session.accountScope !== normalizedScope : !isCurrentAuthScope) {
        continue;
      }
      for (const perm of session.pendingPermissions) {
        attentionItems.push({
          id: `acp-perm:${session.sessionKey}:${perm.requestId}`,
          sourceKind: 'acp_permission',
          bucket: 'needs_you',
          severity: 'high',
          title: perm.toolCall.title || session.title || session.agentName,
          summary: perm.reason,
          workspaceRoot: session.workspaceRoot,
          provider: session.agentName,
          targetView: 'acp-hub',
          targetId: session.sessionKey,
          requestId: perm.requestId,
          sessionKey: session.sessionKey,
          cardId: session.linkedTodoId,
          stateStartedAt: perm.createdAt,
          updatedAt: perm.createdAt,
        });
      }
    }

    const feed = buildKetchupFeed({
      nowMs: roundedNowMs,
      bots: scopedBots,
      vetoActions: scopedVetos,
      suggestions: scopedSuggestions,
      insights: scopedInsights,
      awayNeedsDecision: digest.needsDecision,
      attentionItems,
      closedCardIds: isCurrentAuthScope ? closedKetchupCardIds(workCards) : undefined,
      deferredUntil,
    });

    return {
      pendingCount: feed.counts.total,
      vetoCount: feed.counts.vetos,
    };
  }, [
    acpSessions,
    attentionManualUnreadIds,
    attentionReadWatermarks,
    botProfiles,
    botProfilesScope,
    botTrustScope,
    botVetoActions,
    cognitionInsights,
    cognitionScope,
    deferredUntil,
    followupRecords,
    isCurrentAuthScope,
    liveAttentionSignals,
    lookAroundScope,
    lookAroundSuggestions,
    normalizedScope,
    workActions,
    workCards,
    workEvidences,
  ]);
}

export function KetchupConversationBanner({ accountScope }: KetchupConversationBannerProps) {
  const t = useT();
  const { pendingCount, vetoCount } = useKetchupCounts(accountScope);
  if (pendingCount === 0) return null;

  const summaryText =
    vetoCount > 0
      ? t('agent.ketchup.conversationPill.withVeto', { count: pendingCount, vetos: vetoCount })
      : t('agent.ketchup.conversationPill.summary', { count: pendingCount });

  return (
    <div
      data-testid="ketchup-conversation-banner"
      role="region"
      aria-label={t('agent.ketchup.regionAria')}
      className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface-2/70 px-4 py-1.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2 text-ink-2">
        {vetoCount > 0 ? (
          <span
            className="h-2 w-2 shrink-0 rounded-full bg-amber-500 animate-pulse motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <Sparkles size={13} className="shrink-0 text-primary" aria-hidden="true" />
        )}
        <span className="truncate font-medium text-ink">{summaryText}</span>
      </div>
      <button
        type="button"
        data-testid="ketchup-conversation-banner-open"
        onClick={() => useUI.getState().openButlerKetchup()}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-surface-3 px-2 py-0.5 text-xs font-medium text-ink transition-colors hover:border-line-hover hover:bg-surface-4"
      >
        <span>{t('agent.ketchup.conversationPill.openBtn')}</span>
        <ArrowRight size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

export default KetchupConversationBanner;
