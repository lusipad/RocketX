import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  CheckCheck,
  Loader2,
  MessageCircleQuestion,
  SendHorizontal,
  Zap,
} from 'lucide-react';
import { dispatchPotetoGoal } from '../agent/ketchupActions';
import { useT, type MessageKey, type TranslateFn } from '../i18n';
import { containsAnySecret } from '../lib/botLookAround';
import {
  BUILTIN_BUTLER_BOT_ID,
  isDefaultBuiltinBotName,
  type BotProfileRecord,
} from '../lib/botProfiles';
import {
  GOAL_LAUNCH_MODES,
  POTETO_GOAL_MAX_CHARS,
  POTETO_PREDICATE_MAX_CHARS,
  type GoalLaunchMode,
} from '../lib/ketchupFeed';
import { toast } from '../stores/toast';

export interface KetchupGoalBarProps {
  accountScope: string;
  visibleBots: readonly BotProfileRecord[];
  activeBotId: string;
  onSelectBot?: (botId: string) => void;
}

const MODE_LABEL_KEYS: Record<GoalLaunchMode, MessageKey> = {
  autonomous: 'agent.ketchup.mode.autonomous',
  interview: 'agent.ketchup.mode.interview',
  confirm: 'agent.ketchup.mode.confirm',
};

function ModeIcon({ mode }: { mode: GoalLaunchMode }) {
  if (mode === 'autonomous') return <Zap size={12} aria-hidden="true" />;
  if (mode === 'interview') return <MessageCircleQuestion size={12} aria-hidden="true" />;
  return <CheckCheck size={12} aria-hidden="true" />;
}

function localizedBotName(bot: BotProfileRecord, t: TranslateFn): string {
  return bot.isBuiltin && isDefaultBuiltinBotName(bot.name)
    ? t('agent.bots.templates.butlerChief.name')
    : bot.name;
}

function isImeComposing(event: KeyboardEvent<HTMLInputElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function KetchupGoalBar({
  accountScope,
  visibleBots,
  activeBotId,
  onSelectBot,
}: KetchupGoalBarProps) {
  const t = useT();
  const [goal, setGoal] = useState('');
  const [predicate, setPredicate] = useState('');
  const [mode, setMode] = useState<GoalLaunchMode>('autonomous');
  const [localBotId, setLocalBotId] = useState(activeBotId);
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  const scopeRef = useRef(accountScope);
  scopeRef.current = accountScope;
  const submittingRef = useRef(false);
  const submitSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    submitSeqRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
  }, [accountScope]);

  useEffect(() => {
    setLocalBotId(activeBotId);
  }, [activeBotId]);

  const effectiveBotId = visibleBots.some((bot) => bot.id === localBotId)
    ? localBotId
    : visibleBots.some((bot) => bot.id === activeBotId)
      ? activeBotId
      : (visibleBots[0]?.id ?? BUILTIN_BUTLER_BOT_ID);

  const handleBotChange = (nextBotId: string) => {
    setLocalBotId(nextBotId);
    onSelectBot?.(nextBotId);
  };

  const handleSubmit = async () => {
    if (submittingRef.current || submitting) return;
    if (!goal.trim()) {
      toast.info(t('agent.ketchup.toastGoalEmpty'));
      return;
    }

    const requestScope = scopeRef.current;
    const seq = ++submitSeqRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await dispatchPotetoGoal({
        accountScope: requestScope,
        botId: effectiveBotId,
        goal,
        predicate: predicate.trim() || null,
        mode,
      });
      if (!mountedRef.current || scopeRef.current !== requestScope) return;

      if (result.ok) {
        setGoal('');
        setPredicate('');
        toast.success(t('agent.ketchup.toastGoalSent'));
        return;
      }

      if (result.reason === 'contains_secret') {
        toast.show({ kind: 'error', message: t('agent.ketchup.toastGoalSecret') });
      } else if (result.reason === 'empty_goal') {
        toast.info(t('agent.ketchup.toastGoalEmpty'));
      } else {
        const safeError =
          result.error && !containsAnySecret(result.error)
            ? result.error
            : t('agent.ketchup.toastActionFailed');
        toast.show({ kind: 'error', message: safeError });
      }
    } catch {
      if (mountedRef.current && scopeRef.current === requestScope) {
        toast.show({ kind: 'error', message: t('agent.ketchup.toastActionFailed') });
      }
    } finally {
      if (submitSeqRef.current === seq) {
        submittingRef.current = false;
        if (mountedRef.current && scopeRef.current === requestScope) {
          setSubmitting(false);
        }
      }
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
    event.preventDefault();
    void handleSubmit();
  };

  return (
    <div
      data-testid="ketchup-goal-bar"
      className="sticky bottom-0 z-10 shrink-0 bg-gradient-to-t from-surface-2 via-surface-2/95 to-transparent px-4 pb-4 pt-3 sm:px-7"
    >
      <div className="mx-auto flex w-full max-w-[860px] flex-col gap-2 rounded-2xl border border-line-strong bg-surface-4 p-2.5 shadow-card transition focus-within:border-primary/60 focus-within:ring-1 focus-within:ring-primary/20">
        <div className="flex flex-wrap items-center gap-2 px-1">
          <input
            type="text"
            data-testid="ketchup-goal-input"
            value={goal}
            maxLength={POTETO_GOAL_MAX_CHARS}
            disabled={submitting}
            onChange={(event) => setGoal(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t('agent.ketchup.goalPlaceholder')}
            aria-label={t('agent.ketchup.goalPlaceholder')}
            className="min-w-0 flex-[1_1_128px] bg-transparent py-1 text-sm text-ink placeholder:text-ink-3 focus:outline-none disabled:opacity-60"
          />
          <button
            type="button"
            data-testid="ketchup-goal-submit"
            disabled={submitting}
            onClick={() => void handleSubmit()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white transition hover:bg-primary-hover active:bg-primary-active disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <SendHorizontal size={13} aria-hidden="true" />
            )}
            <span className="text-white">{t('agent.ketchup.goalSubmitBtn')}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="radiogroup"
              aria-label={t('agent.ketchup.goalSubmitBtn')}
              className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-line bg-surface-2 p-0.5"
            >
              {GOAL_LAUNCH_MODES.map((itemMode) => {
                const active = mode === itemMode;
                return (
                  <button
                    key={itemMode}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={submitting}
                    onClick={() => setMode(itemMode)}
                    className={`inline-flex min-h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs transition ${
                      active
                        ? 'bg-primary font-semibold text-white shadow-raise'
                        : 'font-medium text-ink-2 hover:bg-surface-3 hover:text-ink'
                    }`}
                  >
                    <ModeIcon mode={itemMode} />
                    <span className={active ? 'text-white' : undefined}>
                      {t(MODE_LABEL_KEYS[itemMode])}
                    </span>
                  </button>
                );
              })}
            </div>

            {visibleBots.length > 1 ? (
              <select
                value={effectiveBotId}
                disabled={submitting}
                aria-label={t('agent.ketchup.goalBotAria')}
                onChange={(event) => handleBotChange(event.target.value)}
                className="h-7 max-w-[160px] truncate rounded-lg border border-line bg-surface-2 px-2 text-xs text-ink-2 transition hover:border-line-hover focus:border-primary focus:outline-none"
              >
                {visibleBots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {`${bot.avatarEmoji || '🤖'} ${localizedBotName(bot, t)}`}
                  </option>
                ))}
              </select>
            ) : null}
          </div>

          <input
            type="text"
            data-testid="ketchup-predicate-input"
            value={predicate}
            maxLength={POTETO_PREDICATE_MAX_CHARS}
            disabled={submitting}
            onChange={(event) => setPredicate(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t('agent.ketchup.predicatePlaceholder')}
            aria-label={t('agent.ketchup.predicatePlaceholder')}
            className="h-7 min-w-0 flex-[1_1_180px] rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 placeholder:text-ink-3 transition focus:border-primary/60 focus:text-ink focus:outline-none sm:max-w-[260px]"
          />
        </div>
      </div>
    </div>
  );
}

export default KetchupGoalBar;
