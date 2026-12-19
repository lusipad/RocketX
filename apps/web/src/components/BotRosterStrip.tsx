import { useEffect, useMemo } from 'react';
import { Loader2, Settings } from 'lucide-react';
import { useT, type TranslateFn } from '../i18n';
import { startOfLocalDayMs, type BotLookAroundRunRecord } from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import {
  BOT_ACTION_MODES,
  deriveBotTrustTier,
  ketchupDeferralKey,
  trustTierToBadgeCode,
} from '../lib/ketchupFeed';
import { selectOpenSuggestions, useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { useKetchupLater } from '../stores/ketchupLater';
import { DEFAULT_PROACTIVE_CHECKS, useProactiveChecks } from '../stores/proactiveChecks';
import { useChiefIdentity } from './useChiefIdentity';
import PartnerAvatar from './PartnerAvatar';

export interface BotRosterStripProps {
  accountScope: string;
  onOpenStudio: (botId?: string) => void;
  compact?: boolean;
}

const DEFAULT_AVATAR_COLOR = '#6366f1';
const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function findLastLookEndedAt(runs?: readonly BotLookAroundRunRecord[]): number | undefined {
  if (!runs || runs.length === 0) return undefined;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    if (runs[i].endedAt !== undefined) return runs[i].endedAt;
  }
  return undefined;
}

function formatRosterLookTime(timestampMs: number, nowMs: number, t: TranslateFn): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const diffDays = Math.round((startOfLocalDayMs(timestampMs) - startOfLocalDayMs(nowMs)) / DAY_MS);
  if (diffDays === 0) return hhmm;
  if (diffDays === -1) return t('agent.bots.upNext.yesterdayTime', { time: hhmm });
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`;
}

export function BotRosterStrip({
  accountScope,
  onOpenStudio,
  compact = false,
}: BotRosterStripProps) {
  const t = useT();
  const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
  const chief = useChiefIdentity(normalizedScope);
  const storeAccountScope = useBotProfiles((s) => s.accountScope);
  const bots = useBotProfiles((s) => s.bots);
  const activeBotId = useBotProfiles((s) => s.activeBotId);
  const selectBot = useBotProfiles((s) => s.selectBot);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const lookSuggestions = useBotLookAround((s) => s.suggestions);
  const botStatesById = useBotLookAround((s) => s.botStatesById);
  const runningByBotId = useBotLookAround((s) => s.runningByBotId);
  const hydrateLookAround = useBotLookAround((s) => s.hydrate);
  const deferredUntil = useKetchupLater(s => s.byScope.get(normalizedScope));

  const trustScope = useBotTrust((s) => s.accountScope);
  const vetoActions = useBotTrust((s) => s.vetoActions);
  const trustStatsByBotId = useBotTrust((s) => s.trustStatsByBotId);
  const optimisticModeByBotId = useBotTrust((s) => s.optimisticModeByBotId);
  const proactiveOn = useProactiveChecks((s) => (
    s.accountScope === normalizedScope ? s.settings.enabled : DEFAULT_PROACTIVE_CHECKS.enabled
  ));
  const hydrateProactive = useProactiveChecks((s) => s.hydrate);
  useEffect(() => { hydrateProactive(normalizedScope); }, [hydrateProactive, normalizedScope]);

  const visibleBots = storeAccountScope === normalizedScope ? bots : [];
  const lookMatchesScope = lookScope === normalizedScope;
  const trustMatchesScope = trustScope === normalizedScope;

  const { openSuggestionCountByBot, pendingVetoCountByBot } = useMemo(() => {
    const liveVetoIds = new Set<string>();
    const vetoCounts: Record<string, number> = {};
    if (trustMatchesScope) {
      for (const item of vetoActions) {
        if (item.accountScope !== normalizedScope) continue;
        if (item.status !== 'pending' && item.status !== 'ready_to_execute') continue;
        liveVetoIds.add(item.id);
        vetoCounts[item.botId] = (vetoCounts[item.botId] ?? 0) + 1;
      }
    }
    const sugCounts: Record<string, number> = {};
    if (lookMatchesScope) {
      for (const item of selectOpenSuggestions(lookSuggestions)) {
        if (item.vetoActionId && liveVetoIds.has(item.vetoActionId)) continue;
        const key = ketchupDeferralKey({ id: 'suggestion:' + item.id, createdAt: item.createdAt });
        if (!item.vetoActionId && (deferredUntil?.get(key) ?? 0) > Date.now()) continue;
        sugCounts[item.botId] = (sugCounts[item.botId] ?? 0) + 1;
      }
    }
    return { openSuggestionCountByBot: sugCounts, pendingVetoCountByBot: vetoCounts };
  }, [lookMatchesScope, lookSuggestions, trustMatchesScope, vetoActions, normalizedScope, deferredUntil]);

  useEffect(() => {
    void hydrateBots(accountScope).catch(() => undefined);
    hydrateLookAround(normalizedScope);
  }, [accountScope, normalizedScope, hydrateBots, hydrateLookAround]);

  const multiple = visibleBots.length > 1;
  return (
    <section aria-label={t('agent.bots.rosterAria')} className={compact ? 'px-2 py-1.5' : 'shrink-0 px-2.5 py-1.5'}>
      {visibleBots.length === 0 && (
        <button type="button" onClick={() => onOpenStudio()} className="flex w-full items-center gap-2 rounded-lg p-2 text-xs text-ink-2 hover:bg-fill-hover">
          <Settings size={15} aria-hidden="true" />{t('agent.bots.openStudioAria')}
        </button>
      )}
      <div role="list" className="flex max-h-44 flex-col gap-1 overflow-y-auto">
          {visibleBots.map((bot) => {
            const isActive = bot.id === activeBotId;
            const dotColor = bot.avatarColor?.trim() || DEFAULT_AVATAR_COLOR;
            const isChief = bot.id === BUILTIN_BUTLER_BOT_ID;
            const displayName = isChief ? chief.name : bot.name;
            const isLooking = lookMatchesScope && Boolean(runningByBotId[bot.id]);
            const openCount = openSuggestionCountByBot[bot.id] ?? 0;
            const pendingVetoCount = pendingVetoCountByBot[bot.id] ?? 0;
            const badgeCount = openCount + pendingVetoCount;
            const lastLookAt = lookMatchesScope
              ? findLastLookEndedAt(botStatesById[bot.id]?.runs)
              : undefined;
            const optimisticMode = trustMatchesScope
              ? Boolean(optimisticModeByBotId[bot.id])
              : false;
            const tierCode = trustTierToBadgeCode(
              deriveBotTrustTier(bot.permissionMode, optimisticMode),
            );
            const trustStats = trustMatchesScope ? trustStatsByBotId[bot.id] : undefined;
            const mode = BOT_ACTION_MODES[tierCode];
            const statsSuffix =
              trustStats && (trustStats.deliveries > 0 || trustStats.vetoes > 0)
                ? ` · ${t('agent.harness.botStatsLine', {
                    accepted: trustStats.deliveries,
                    vetoed: trustStats.vetoes,
                  })}`
                : '';
            const baseTitle = bot.paused
              ? t('agent.bots.botPillPausedTitle', { name: displayName })
              : t('agent.bots.botPillTitle', { name: displayName });
            const lookSuffix = isLooking
              ? t('agent.bots.upNext.rosterRunningSuffix')
              : lastLookAt !== undefined
                ? t('agent.bots.upNext.rosterLastLookSuffix', {
                    time: formatRosterLookTime(lastLookAt, Date.now(), t),
                  })
                : '';
            const pillTitle = `${baseTitle} · ${t(mode.hint)}${statsSuffix}${lookSuffix}${proactiveOn ? '' : ` · ${t('agent.proactive.avatarOffTitle')}`}`;

            const settingsLabel = t('agent.bots.configureBotAria', { name: displayName });
            return (
              <div key={bot.id} role="listitem"
                className={`flex min-w-0 shrink-0 items-center rounded-xl ${multiple && isActive ? 'bg-surface-4 shadow-raise' : 'hover:bg-fill-hover'}`}>
                <button type="button" title={pillTitle} aria-label={multiple ? undefined : settingsLabel}
                  aria-pressed={multiple ? isActive : undefined}
                  onClick={() => multiple ? selectBot(bot.id) : onOpenStudio(bot.id)}
                  onDoubleClick={multiple ? () => onOpenStudio(bot.id) : undefined}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-2 text-left">
                  <span className={`relative flex shrink-0 items-center justify-center text-lg transition ${proactiveOn ? '' : 'opacity-60 grayscale'}`}
                    aria-hidden="true" data-proactive={proactiveOn ? 'on' : 'off'}>
                    {isChief ? <PartnerAvatar {...chief} size={36} /> : (
                      <span className="flex h-9 w-9 items-center justify-center rounded-full" style={{ backgroundColor: `color-mix(in srgb, ${dotColor} 12%, transparent)` }}>
                        {bot.avatarEmoji}
                      </span>
                    )}
                    {isLooking && <Loader2 size={14} className="absolute -bottom-0.5 -right-0.5 animate-spin rounded-full bg-surface text-primary motion-reduce:animate-none" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">{displayName}</span>
                    <span data-testid="bot-roster-tier-badge" className={`block truncate text-xs ${bot.paused || tierCode === 'L4' ? 'text-warning' : 'text-ink-3'}`}>
                      {bot.paused ? t('agent.bots.pausedBadge') : t(mode.label)}
                    </span>
                  </span>
                  {multiple && badgeCount > 0 && (
                    <span data-testid="bot-roster-proactive-badge" aria-label={t('agent.bots.upNext.rosterBadgeAria', { count: badgeCount })}
                      className="shrink-0 rounded-full bg-primary-light px-1.5 py-0.5 text-2xs font-semibold tabular-nums text-primary">
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  )}
                  {!multiple && <Settings size={16} aria-hidden="true" className="shrink-0 text-ink-3" />}
                </button>
                {multiple && (
                  <button type="button" aria-label={settingsLabel} title={settingsLabel} onClick={() => onOpenStudio(bot.id)}
                    className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-fill-hover hover:text-ink">
                    <Settings size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
      </div>
    </section>
  );
}

export default BotRosterStrip;
