import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Compass,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { runBotLookAround } from '../agent/botLookAroundRuntime';
import { useT, type MessageKey } from '../i18n';
import {
  AUTO_VETO_DELAY_CHOICES,
  computeLookAroundNextSlot,
  containsAnySecret,
  DEFAULT_BOT_LOOK_AROUND_SETTING,
  LOOK_AROUND_EVERY_CHOICES,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  validateLookAroundFocus,
  type BotLookAroundTrigger,
  type LookAroundEvery,
} from '../lib/botLookAround';
import { useBotLookAround } from '../stores/botLookAround';
import { toast } from '../stores/toast';
import { formatLookAroundTime, notifyLookAroundRunResult } from './BotUpNextStrip';

export interface BotLookAroundSettingsCardProps {
  accountScope: string;
  botId: string;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const RECENT_RUNS_LIMIT = 5;

const EVERY_LABEL_KEYS: Record<LookAroundEvery, MessageKey> = {
  'every-2h': 'agent.bots.lookAround.every.every-2h',
  'every-4h': 'agent.bots.lookAround.every.every-4h',
  'twice-daily': 'agent.bots.lookAround.every.twice-daily',
  mornings: 'agent.bots.lookAround.every.mornings',
};

const DELAY_CHOICE_KEYS: Record<(typeof AUTO_VETO_DELAY_CHOICES)[number], MessageKey> = {
  300: 'agent.bots.trust.delayPreset.300',
  900: 'agent.bots.trust.delayPreset.900',
  1800: 'agent.bots.trust.delayPreset.1800',
  3600: 'agent.bots.trust.delayPreset.3600',
};

const TRIGGER_LABEL_KEYS: Record<BotLookAroundTrigger, MessageKey> = {
  manual: 'agent.bots.lookAround.trigger.manual',
  schedule: 'agent.bots.lookAround.trigger.schedule',
  onboarding: 'agent.bots.lookAround.trigger.onboarding',
  radar: 'agent.bots.lookAround.trigger.radar',
};

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function BotLookAroundSettingsCard({
  accountScope,
  botId,
}: BotLookAroundSettingsCardProps) {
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
  const runningByBotId = useBotLookAround((s) => s.runningByBotId);
  const hydrate = useBotLookAround((s) => s.hydrate);
  const updateSetting = useBotLookAround((s) => s.updateSetting);

  useEffect(() => {
    hydrate(normalizedScope);
  }, [normalizedScope, hydrate]);

  const scopeMatches = lookScope === normalizedScope;
  const botState = scopeMatches && trimmedBotId ? botStatesById[trimmedBotId] : undefined;
  const setting = botState?.setting ?? DEFAULT_BOT_LOOK_AROUND_SETTING;
  const isRunning = scopeMatches && Boolean(trimmedBotId && runningByBotId[trimmedBotId]);
  const pausedByFailures = Boolean(botState?.pausedByFailures);

  const [focusDraft, setFocusDraft] = useState(setting.focus);
  const [focusDirty, setFocusDirty] = useState(false);
  const [focusError, setFocusError] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState(false);

  const syncedKeyRef = useRef(targetKey);
  useEffect(() => {
    if (syncedKeyRef.current !== targetKey) {
      syncedKeyRef.current = targetKey;
      setFocusDraft(setting.focus);
      setFocusDirty(false);
      setFocusError(null);
      setManualBusy(false);
      return;
    }
    if (!focusDirty) {
      setFocusDraft(setting.focus);
    }
  }, [targetKey, setting.focus, focusDirty]);

  const liveValidation = useMemo(() => validateLookAroundFocus(focusDraft), [focusDraft]);
  const hasSecret = useMemo(
    () => !liveValidation.ok && containsAnySecret(focusDraft),
    [liveValidation.ok, focusDraft],
  );
  const validationWarning = !liveValidation.ok
    ? hasSecret
      ? t('agent.bots.lookAround.focusSecretWarning')
      : t('agent.bots.lookAround.focusInvalidWarning')
    : focusError;

  const commitFocus = useCallback(
    (showToast: boolean) => {
      if (!trimmedBotId) return;
      const check = validateLookAroundFocus(focusDraft);
      if (!check.ok) {
        setFocusError(
          containsAnySecret(focusDraft)
            ? t('agent.bots.lookAround.focusSecretWarning')
            : t('agent.bots.lookAround.focusInvalidWarning'),
        );
        return;
      }
      setFocusError(null);
      const updated = updateSetting(accountScope, trimmedBotId, { focus: focusDraft });
      setFocusDraft(updated.focus);
      setFocusDirty(false);
      if (showToast) {
        toast.success(t('agent.bots.lookAround.focusSavedToast'));
      }
    },
    [accountScope, trimmedBotId, focusDraft, updateSetting, t],
  );

  const handleRunNow = useCallback(async () => {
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

  const nowMs = Date.now();
  const nextSlot = botState
    ? computeLookAroundNextSlot(setting, botState, nowMs)
    : undefined;
  const recentRuns = useMemo(
    () => [...(botState?.runs ?? [])].reverse().slice(0, RECENT_RUNS_LIMIT),
    [botState?.runs],
  );

  const busyLooking = isRunning || manualBusy;
  const focusChanged = focusDraft !== setting.focus;

  return (
    <section
      data-testid="bot-look-around-settings-card"
      className="space-y-3.5 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise"
    >
      {/* Header + Look Now */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Compass size={14} className="text-primary" aria-hidden="true" />
            <h4 className="text-xs font-semibold text-ink">
              {t('agent.bots.lookAround.title')}
            </h4>
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
            {t('agent.bots.lookAround.desc')}
          </p>
        </div>
        <button
          type="button"
          data-testid="bot-look-around-run-now"
          disabled={!trimmedBotId || busyLooking}
          onClick={() => void handleRunNow()}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw
            size={12}
            className={busyLooking ? 'animate-spin motion-reduce:animate-none' : undefined}
            aria-hidden="true"
          />
          <span>{t('agent.bots.upNext.lookNowBtn')}</span>
        </button>
      </div>

      {/* Paused by repeated failures warning */}
      {pausedByFailures ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {t('agent.bots.lookAround.pausedBanner', {
                count: botState?.consecutiveFailures ?? 3,
              })}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!trimmedBotId) return;
              updateSetting(accountScope, trimmedBotId, { on: true });
              toast.success(t('agent.bots.upNext.reEnabledToast'));
            }}
            className="inline-flex h-6 shrink-0 items-center rounded-md bg-warning px-2 text-xs font-medium text-white transition hover:opacity-90"
          >
            {t('agent.bots.upNext.reEnableBtn')}
          </button>
        </div>
      ) : null}

      {/* Main scheduled toggle */}
      <div className="flex items-center justify-between gap-3 border-t border-line-soft pt-3">
        <div className="min-w-0">
          <div className="text-xs font-medium text-ink">
            {t('agent.bots.lookAround.toggleLabel')}
          </div>
          <p className="mt-0.5 text-xs text-ink-3">
            {t('agent.bots.lookAround.toggleHint')}
          </p>
          {setting.on && nextSlot ? (
            <p className="mt-0.5 text-xs tabular-nums text-primary">
              {t('agent.bots.lookAround.nextSlotLine', {
                time: formatLookAroundTime(nextSlot, nowMs, t),
              })}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={setting.on}
          aria-label={t('agent.bots.lookAround.toggleLabel')}
          disabled={!trimmedBotId}
          onClick={() =>
            trimmedBotId && updateSetting(accountScope, trimmedBotId, { on: !setting.on })
          }
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50 ${
            setting.on ? 'bg-primary' : 'border border-line bg-fill-2'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
              setting.on ? 'translate-x-4.5' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>

      {/* Cadence & weekdays only */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-ink-2">
            {t('agent.bots.lookAround.everyLabel')}
          </span>
          <select
            value={setting.intervalMinutes !== undefined ? 'custom' : setting.every}
            disabled={!trimmedBotId}
            onChange={(event) => {
              if (!trimmedBotId || event.target.value === 'custom') return;
              updateSetting(accountScope, trimmedBotId, {
                every: event.target.value as LookAroundEvery,
              });
            }}
            className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary disabled:opacity-50"
          >
            {setting.intervalMinutes !== undefined && (
              <option value="custom">{t('agent.proactive.customCadence')}</option>
            )}
            {LOOK_AROUND_EVERY_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {t(EVERY_LABEL_KEYS[choice])}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-line-soft bg-surface-2/70 px-3 py-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-ink">
              {t('agent.bots.lookAround.weekdaysOnlyLabel')}
            </div>
            <p className="mt-0.5 text-xs text-ink-3">
              {t('agent.bots.lookAround.weekdaysOnlyHint')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={setting.weekdaysOnly}
            aria-label={t('agent.bots.lookAround.weekdaysOnlyLabel')}
            disabled={!trimmedBotId}
            onClick={() =>
              trimmedBotId &&
              updateSetting(accountScope, trimmedBotId, {
                weekdaysOnly: !setting.weekdaysOnly,
              })
            }
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50 ${
              setting.weekdaysOnly ? 'bg-primary' : 'border border-line bg-fill-2'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                setting.weekdaysOnly ? 'translate-x-4.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Focus notes textarea with secret guard */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`bot-look-around-focus-${trimmedBotId}`}
            className="text-xs font-medium text-ink-2"
          >
            {t('agent.bots.lookAround.focusLabel')}
          </label>
          <span className="text-xs tabular-nums text-ink-3">
            {t('agent.bots.lookAround.focusCounter', {
              count: focusDraft.length,
              max: LOOK_AROUND_FOCUS_MAX_LENGTH,
            })}
          </span>
        </div>
        <textarea
          id={`bot-look-around-focus-${trimmedBotId}`}
          rows={2}
          maxLength={LOOK_AROUND_FOCUS_MAX_LENGTH}
          value={focusDraft}
          disabled={!trimmedBotId}
          placeholder={t('agent.bots.lookAround.focusPlaceholder')}
          onChange={(event) => {
            setFocusDraft(event.target.value);
            setFocusDirty(true);
            setFocusError(null);
          }}
          onBlur={() => {
            if (focusDirty && focusChanged && liveValidation.ok) {
              commitFocus(false);
            } else if (focusDirty && !liveValidation.ok) {
              setFocusError(
                hasSecret
                  ? t('agent.bots.lookAround.focusSecretWarning')
                  : t('agent.bots.lookAround.focusInvalidWarning'),
              );
            }
          }}
          className={`w-full resize-none rounded-lg border bg-surface-2 px-2.5 py-2 text-xs leading-relaxed text-ink outline-none transition disabled:opacity-50 ${
            validationWarning
              ? 'border-danger/60 focus:border-danger'
              : 'border-line focus:border-primary'
          }`}
        />
        {validationWarning ? (
          <div
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-1.5 text-xs text-danger"
          >
            <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{validationWarning}</span>
          </div>
        ) : null}
        {focusChanged ? (
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!trimmedBotId || !liveValidation.ok}
              onClick={() => commitFocus(true)}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save size={11} aria-hidden="true" />
              <span>{t('agent.bots.lookAround.focusSaveBtn')}</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* Auto pre-triage & veto countdown */}
      <div className="space-y-2.5 border-t border-line-soft pt-3">
        <div className="flex items-center gap-1.5">
          <ShieldCheck size={13} className="text-warning" aria-hidden="true" />
          <span className="text-xs font-semibold text-ink">
            {t('agent.bots.lookAround.autoVetoTitle')}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-ink">
              {t('agent.bots.lookAround.autoVetoLabel')}
            </div>
            <p className="mt-0.5 text-xs text-ink-3">
              {t('agent.bots.lookAround.autoVetoHint')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={setting.autoVetoEnabled}
            aria-label={t('agent.bots.lookAround.autoVetoLabel')}
            disabled={!trimmedBotId}
            onClick={() =>
              trimmedBotId &&
              updateSetting(accountScope, trimmedBotId, {
                autoVetoEnabled: !setting.autoVetoEnabled,
              })
            }
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50 ${
              setting.autoVetoEnabled ? 'bg-primary' : 'border border-line bg-fill-2'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                setting.autoVetoEnabled ? 'translate-x-4.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-ink-2">
            {t('agent.bots.lookAround.autoVetoDelayLabel')}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {AUTO_VETO_DELAY_CHOICES.map((seconds) => {
              const selected = setting.autoVetoDelaySeconds === seconds;
              return (
                <button
                  key={seconds}
                  type="button"
                  aria-pressed={selected}
                  disabled={!trimmedBotId || !setting.autoVetoEnabled}
                  onClick={() =>
                    trimmedBotId &&
                    updateSetting(accountScope, trimmedBotId, {
                      autoVetoDelaySeconds: seconds,
                    })
                  }
                  className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-xs font-medium tabular-nums transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    selected
                      ? 'border-primary/50 bg-primary-light text-primary shadow-raise'
                      : 'border-line bg-surface-2 text-ink-2 hover:border-line-hover hover:text-ink'
                  }`}
                >
                  {t(DELAY_CHOICE_KEYS[seconds])}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Recent 5 runs timeline */}
      <div className="space-y-2 border-t border-line-soft pt-3">
        <div className="flex items-center gap-1.5">
          <Clock size={12} className="text-ink-3" aria-hidden="true" />
          <span className="text-xs font-semibold text-ink-2">
            {t('agent.bots.lookAround.recentRunsTitle')}
          </span>
        </div>

        {recentRuns.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line bg-surface-2/60 px-3 py-3 text-center text-xs text-ink-3">
            {t('agent.bots.lookAround.recentRunsEmpty')}
          </p>
        ) : (
          <ol className="space-y-1.5">
            {recentRuns.map((run) => {
              const ts = formatLookAroundTime(run.endedAt ?? run.startedAt, nowMs, t);
              const detailText = run.error ?? run.summaryLine ?? run.engineNote;
              return (
                <li
                  key={run.id}
                  className="rounded-xl border border-line-soft bg-surface-2/70 px-2.5 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs font-medium text-ink-2">
                        {t(TRIGGER_LABEL_KEYS[run.trigger])}
                      </span>
                      <span className="tabular-nums text-ink-3">{ts}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {!run.outcome ? (
                        <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-2xs font-medium text-primary">
                          {t('agent.bots.lookAround.outcome.running')}
                        </span>
                      ) : run.outcome === 'error' ? (
                        <span className="rounded-full bg-danger/10 px-1.5 py-0.5 text-2xs font-medium text-danger">
                          {t('agent.bots.lookAround.outcome.error')}
                        </span>
                      ) : run.outcome === 'paused_failures' ? (
                        <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
                          {t('agent.bots.lookAround.outcome.paused_failures')}
                        </span>
                      ) : (
                        <>
                          {run.suggestionCount > 0 ? (
                            <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-2xs font-medium tabular-nums text-primary">
                              {t('agent.bots.lookAround.outcome.foundSuggestions', {
                                count: run.suggestionCount,
                              })}
                            </span>
                          ) : null}
                          {run.vetoEnqueuedCount > 0 ? (
                            <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-warning">
                              {t('agent.bots.lookAround.outcome.enqueuedVetos', {
                                count: run.vetoEnqueuedCount,
                              })}
                            </span>
                          ) : null}
                          {run.suggestionCount === 0 && run.vetoEnqueuedCount === 0 ? (
                            <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-2xs font-medium text-success">
                              {t('agent.bots.lookAround.outcome.quiet')}
                            </span>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                  {detailText ? (
                    <p
                      title={detailText}
                      className={`mt-1 truncate text-xs ${
                        run.error ? 'text-danger' : 'text-ink-2'
                      }`}
                    >
                      {detailText}
                    </p>
                  ) : null}
                  {run.error && run.engineNote ? (
                    <p title={run.engineNote} className="mt-0.5 truncate text-xs text-ink-3">
                      {run.engineNote}
                    </p>
                  ) : !run.error && run.summaryLine && run.engineNote ? (
                    <p title={run.engineNote} className="mt-0.5 truncate text-xs text-ink-3">
                      {run.engineNote}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}

export default BotLookAroundSettingsCard;
