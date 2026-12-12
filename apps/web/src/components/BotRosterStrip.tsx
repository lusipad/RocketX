import { useEffect, useMemo } from 'react';
import { Loader2, Plus, SlidersHorizontal } from 'lucide-react';
import { useT, type MessageKey, type TranslateFn } from '../i18n';
import { startOfLocalDayMs, type BotLookAroundRunRecord } from '../lib/botLookAround';
import { isDefaultBuiltinBotName } from '../lib/botProfiles';
import {
  deriveBotTrustTier,
  trustTierToBadgeCode,
  type BotTrustBadgeCode,
} from '../lib/ketchupFeed';
import { selectOpenSuggestions, useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { useActivePartner } from '../stores/partners';
import PartnerAvatar from './PartnerAvatar';

export interface BotRosterStripProps {
  accountScope: string;
  onOpenStudio: (botId?: string) => void;
  compact?: boolean;
}

const DEFAULT_AVATAR_COLOR = '#6366f1';
const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DAY_MS = 24 * 60 * 60 * 1000;

const TIER_LABEL_KEY: Record<BotTrustBadgeCode, MessageKey> = {
  L1: 'agent.harness.botTier.L1',
  L2: 'agent.harness.botTier.L2',
  L3: 'agent.harness.botTier.L3',
  L4: 'agent.harness.botTier.L4',
};

function tierPillClass(code: BotTrustBadgeCode): string {
  switch (code) {
    case 'L4':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'L3':
      return 'bg-primary-light text-primary';
    case 'L2':
      return 'bg-warning/15 text-warning';
    case 'L1':
      return 'bg-fill-2 text-ink-3';
  }
}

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
  const partner = useActivePartner(normalizedScope);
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

  const trustScope = useBotTrust((s) => s.accountScope);
  const vetoActions = useBotTrust((s) => s.vetoActions);
  const trustStatsByBotId = useBotTrust((s) => s.trustStatsByBotId);
  const optimisticModeByBotId = useBotTrust((s) => s.optimisticModeByBotId);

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
        sugCounts[item.botId] = (sugCounts[item.botId] ?? 0) + 1;
      }
    }
    return { openSuggestionCountByBot: sugCounts, pendingVetoCountByBot: vetoCounts };
  }, [lookMatchesScope, lookSuggestions, trustMatchesScope, vetoActions, normalizedScope]);

  useEffect(() => {
    void hydrateBots(accountScope).catch(() => undefined);
    hydrateLookAround(normalizedScope);
  }, [accountScope, normalizedScope, hydrateBots, hydrateLookAround]);

  return (
    <section
      aria-label={t('agent.bots.rosterAria')}
      className={
        compact
          ? 'px-2 py-1.5'
          : 'border-b border-line-soft bg-surface-2/60 px-2.5 py-2'
      }
    >
      {!compact ? (
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="truncate text-xs font-medium text-ink-3">
            {t('agent.bots.rosterHeading')}
          </span>
          <button
            type="button"
            onClick={() => onOpenStudio(activeBotId)}
            aria-label={t('agent.bots.openStudioAria')}
            title={t('agent.bots.openStudioAria')}
            className="inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
          >
            <SlidersHorizontal size={11} aria-hidden="true" />
            <span>{t('agent.bots.openStudioBtn')}</span>
          </button>
        </div>
      ) : null}

      <div className="flex items-center gap-1.5">
        <div
          role="list"
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none]"
        >
          {visibleBots.map((bot) => {
            const isActive = bot.id === activeBotId;
            const dotColor = bot.avatarColor?.trim() || DEFAULT_AVATAR_COLOR;
            const chiefPartner = bot.isBuiltin ? partner : null;
            const displayName = chiefPartner?.name ?? (
              bot.isBuiltin && isDefaultBuiltinBotName(bot.name)
                ? t('agent.bots.templates.butlerChief.name')
                : bot.name);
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
            const tierTitlePart = t(TIER_LABEL_KEY[tierCode]);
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
            const pillTitle = `${baseTitle} · ${tierTitlePart}${statsSuffix}${lookSuffix}`;

            return (
              <div
                key={bot.id}
                role="listitem"
                className={`group flex shrink-0 items-center rounded-full border transition ${
                  isActive
                    ? 'border-primary/45 bg-surface-4 text-ink shadow-raise ring-1 ring-primary/15'
                    : 'border-line bg-surface-3/85 text-ink-2 hover:border-line-hover hover:bg-surface-4 hover:text-ink'
                } ${bot.paused && !isActive ? 'opacity-75' : ''}`}
              >
                <button
                  type="button"
                  aria-pressed={isActive}
                  title={pillTitle}
                  onClick={() => selectBot(bot.id)}
                  onDoubleClick={() => onOpenStudio(bot.id)}
                  className={`flex items-center gap-1.5 rounded-l-full py-1 pl-2 pr-1 text-left transition active:scale-[0.98] ${
                    compact ? 'h-7' : 'h-7'
                  }`}
                >
                  {isLooking ? (
                    <Loader2
                      size={10}
                      className="shrink-0 animate-spin text-primary motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="shrink-0 text-xs leading-none" aria-hidden="true">
                    {chiefPartner ? <PartnerAvatar avatar={chiefPartner.avatar} size={19} variant={chiefPartner.style} /> : bot.avatarEmoji}
                  </span>
                  <span
                    className={`${compact ? 'max-w-[68px]' : 'max-w-[84px]'} truncate text-xs font-medium`}
                  >
                    {displayName}
                  </span>
                  <span
                    data-testid="bot-roster-tier-badge"
                    aria-label={tierTitlePart}
                    className={`shrink-0 rounded-full px-1 py-0.5 text-2xs font-semibold leading-none tabular-nums ${tierPillClass(tierCode)}`}
                  >
                    {tierCode}
                  </span>
                  {badgeCount > 0 ? (
                    <span
                      data-testid="bot-roster-proactive-badge"
                      aria-label={t('agent.bots.upNext.rosterBadgeAria', { count: badgeCount })}
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium tabular-nums ${
                        pendingVetoCount > 0
                          ? 'bg-warning/15 text-warning'
                          : 'bg-primary-light text-primary'
                      }`}
                    >
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  ) : null}
                  {bot.paused ? (
                    <span className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
                      {t('agent.bots.pausedBadge')}
                    </span>
                  ) : null}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenStudio(bot.id)}
                  aria-label={t('agent.bots.configureBotAria', { name: displayName })}
                  title={t('agent.bots.configureBotAria', { name: displayName })}
                  className={`mr-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition ${
                    isActive
                      ? 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                      : 'text-ink-4 opacity-70 hover:bg-fill-hover hover:text-ink hover:opacity-100'
                  }`}
                >
                  <SlidersHorizontal size={10} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => onOpenStudio(activeBotId)}
          aria-label={t('agent.bots.createBotAria')}
          title={t('agent.bots.openStudioAria')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface-4 text-ink-2 shadow-raise transition hover:border-primary/40 hover:text-primary active:scale-[0.97]"
        >
          <Plus size={13} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

export default BotRosterStrip;
