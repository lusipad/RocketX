import { useEffect } from 'react';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { useT } from '../i18n';
import { isDefaultBuiltinBotName } from '../lib/botProfiles';
import { useBotProfiles } from '../stores/botProfiles';

export interface BotRosterStripProps {
  accountScope: string;
  onOpenStudio: (botId?: string) => void;
  compact?: boolean;
}

const DEFAULT_AVATAR_COLOR = '#6366f1';
const DEFAULT_LOCAL_SCOPE = 'local-user@local';

export function BotRosterStrip({
  accountScope,
  onOpenStudio,
  compact = false,
}: BotRosterStripProps) {
  const t = useT();
  const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
  const storeAccountScope = useBotProfiles((s) => s.accountScope);
  const bots = useBotProfiles((s) => s.bots);
  const activeBotId = useBotProfiles((s) => s.activeBotId);
  const selectBot = useBotProfiles((s) => s.selectBot);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);

  const visibleBots = storeAccountScope === normalizedScope ? bots : [];

  useEffect(() => {
    void hydrateBots(accountScope).catch(() => undefined);
  }, [accountScope, hydrateBots]);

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
            const displayName =
              bot.isBuiltin && isDefaultBuiltinBotName(bot.name)
                ? t('agent.bots.templates.butlerChief.name')
                : bot.name;
            const pillTitle = bot.paused
              ? t('agent.bots.botPillPausedTitle', { name: displayName })
              : t('agent.bots.botPillTitle', { name: displayName });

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
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: dotColor }}
                    aria-hidden="true"
                  />
                  <span className="shrink-0 text-xs leading-none" aria-hidden="true">
                    {bot.avatarEmoji}
                  </span>
                  <span
                    className={`${compact ? 'max-w-[68px]' : 'max-w-[84px]'} truncate text-xs font-medium`}
                  >
                    {displayName}
                  </span>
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
