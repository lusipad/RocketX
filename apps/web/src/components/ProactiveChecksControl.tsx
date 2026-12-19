import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Radar } from 'lucide-react';
import { useT, type MessageKey, type TranslateFn } from '../i18n';
import {
  DEFAULT_LOOK_AROUND_WINDOW,
  LOOK_AROUND_HOURS,
  LOOK_AROUND_INTERVAL_CHOICES,
  normalizeLookAroundSetting,
  type BotLookAroundSetting,
} from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { useBotLookAround } from '../stores/botLookAround';
import { useButlerCognition } from '../stores/butlerCognition';
import { DEFAULT_PROACTIVE_CHECKS, RADAR_INTERVAL_CHOICES, useProactiveChecks } from '../stores/proactiveChecks';

const PRESET_INTERVAL_MINUTES: Partial<Record<BotLookAroundSetting['every'], number>> = {
  'every-2h': 120,
  'every-4h': 240,
  mornings: 1440,
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatMinuteOfDay(minute: number): string {
  return `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
}

export function parseTimeInput(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute >= 0 && minute < 24 * 60 ? minute : null;
}

/** What the panel shows for Look Around, whether it uses a preset or a custom cadence. */
export function effectiveLookAroundCadence(setting: BotLookAroundSetting): {
  intervalMinutes: number | null;
  start: number;
  end: number;
} {
  if (setting.intervalMinutes !== undefined) {
    return {
      intervalMinutes: setting.intervalMinutes,
      start: setting.windowStartMinutes ?? DEFAULT_LOOK_AROUND_WINDOW.start,
      end: setting.windowEndMinutes ?? DEFAULT_LOOK_AROUND_WINDOW.end,
    };
  }
  const hours = LOOK_AROUND_HOURS[setting.every] ?? LOOK_AROUND_HOURS.mornings;
  const start = (hours[0] ?? 8) * 60;
  const lastHour = hours[hours.length - 1];
  const end = lastHour !== undefined && lastHour * 60 > start
    ? lastHour * 60
    : DEFAULT_LOOK_AROUND_WINDOW.end;
  return {
    intervalMinutes: PRESET_INTERVAL_MINUTES[setting.every] ?? null,
    start,
    end,
  };
}

function intervalLabel(minutes: number, t: TranslateFn): string {
  if (minutes >= 1440) return t('agent.proactive.interval.daily');
  if (minutes < 60) return t('agent.proactive.interval.minutes', { count: minutes });
  return t('agent.proactive.interval.hours', { count: minutes / 60 });
}

function Toggle({ checked, label, disabled, onChange }: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={label}
      disabled={disabled} onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50 ${
        checked ? 'bg-primary' : 'bg-ink-4/50'
      }`}>
      <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-4.5' : 'translate-x-0.5'
      }`} />
    </button>
  );
}

function CheckRow({ title, hint, checked, onChange, children }: {
  title: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="space-y-2 border-t border-line-soft pt-2.5 first:border-t-0 first:pt-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium text-ink">{title}</div>
          <p className="mt-0.5 text-xs leading-4 text-ink-3">{hint}</p>
        </div>
        <Toggle checked={checked} label={title} onChange={onChange} />
      </div>
      {checked && children}
    </div>
  );
}

const selectClass = 'h-7 rounded-lg border border-line bg-surface-2 px-2 text-xs text-ink outline-none transition focus:border-primary disabled:opacity-50';

export default function ProactiveChecksControl({ accountScope }: { accountScope: string }) {
  const t = useT();
  const scope = accountScope.trim() || 'local-user@local';
  const [open, setOpen] = useState(false);
  const [windowError, setWindowError] = useState(false);

  const settings = useProactiveChecks((s) => (s.accountScope === scope ? s.settings : null));
  const hydrateChecks = useProactiveChecks((s) => s.hydrate);
  const updateChecks = useProactiveChecks((s) => s.update);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const chiefLookState = useBotLookAround((s) => s.botStatesById[BUILTIN_BUTLER_BOT_ID]);
  const hydrateLook = useBotLookAround((s) => s.hydrate);
  const updateLook = useBotLookAround((s) => s.updateSetting);

  const ambientEnabled = useButlerCognition((s) => s.ambientEnabled);
  const dreamEnabled = useButlerCognition((s) => s.dreamEnabled);
  const setAmbientEnabled = useButlerCognition((s) => s.setAmbientEnabled);
  const setDreamEnabled = useButlerCognition((s) => s.setDreamEnabled);

  useEffect(() => {
    hydrateChecks(scope);
    hydrateLook(scope);
    useButlerCognition.getState().hydrate();
  }, [hydrateChecks, hydrateLook, scope]);

  const look = useMemo(
    () => normalizeLookAroundSetting(lookScope === scope ? chiefLookState?.setting : undefined),
    [chiefLookState?.setting, lookScope, scope],
  );
  const cadence = effectiveLookAroundCadence(look);
  const isDailyCadence = cadence.intervalMinutes !== null && cadence.intervalMinutes >= 1440;
  const enabled = settings?.enabled ?? DEFAULT_PROACTIVE_CHECKS.enabled;
  const radarOn = settings?.radar ?? DEFAULT_PROACTIVE_CHECKS.radar;
  const radarInterval = settings?.radarIntervalMinutes ?? DEFAULT_PROACTIVE_CHECKS.radarIntervalMinutes;

  const summary = !enabled
    ? t('agent.proactive.summaryOff')
    : look.on
      ? t('agent.proactive.summaryOn', {
          interval: cadence.intervalMinutes ? intervalLabel(cadence.intervalMinutes, t) : t(`agent.bots.lookAround.every.${look.every}` as MessageKey),
          window: isDailyCadence
            ? formatMinuteOfDay(cadence.start)
            : `${formatMinuteOfDay(cadence.start)}–${formatMinuteOfDay(cadence.end)}`,
        }) + (look.weekdaysOnly ? ` · ${t('agent.proactive.weekdaysShort')}` : '')
      : t('agent.proactive.summaryLookOff');

  const saveCadence = (patch: { intervalMinutes?: number; start?: number; end?: number }) => {
    const nextInterval = patch.intervalMinutes ?? cadence.intervalMinutes ?? 1440;
    const start = patch.start ?? cadence.start;
    let end = patch.end ?? cadence.end;
    if (nextInterval >= 1440 && end <= start) {
      end = Math.min(23 * 60 + 30, Math.max(DEFAULT_LOOK_AROUND_WINDOW.end, start + 60));
    }
    if (start >= end) {
      setWindowError(true);
      return;
    }
    setWindowError(false);
    updateLook(scope, BUILTIN_BUTLER_BOT_ID, {
      intervalMinutes: nextInterval,
      windowStartMinutes: start,
      windowEndMinutes: end,
    });
  };

  return (
    <section aria-label={t('agent.proactive.title')} data-testid="proactive-checks"
      data-enabled={enabled ? 'true' : 'false'}
      className={`mx-2.5 mb-1.5 shrink-0 rounded-xl text-xs transition-colors ${open ? 'bg-surface-4 ring-1 ring-line' : 'hover:bg-fill-hover'}`}>
      <div className="flex items-center gap-2 px-2.5 py-2">
        <button type="button" aria-expanded={open} aria-controls="proactive-checks-detail"
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${enabled ? 'bg-primary-light text-primary' : 'bg-fill-2 text-ink-3'}`}>
            <Radar size={13} aria-hidden="true" />
            <span aria-hidden="true" className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-surface-4 ${enabled ? 'bg-success' : 'bg-ink-4'}`} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ink">{t('agent.proactive.title')}</span>
            <span data-testid="proactive-checks-summary" title={summary} className="block text-xs leading-snug text-ink-3">{summary}</span>
          </span>
          <ChevronDown size={14} aria-hidden="true" className={`shrink-0 text-ink-3 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        <Toggle checked={enabled} label={t('agent.proactive.masterAria')}
          onChange={(next) => updateChecks(scope, { enabled: next })} />
      </div>

      {open && (
        <fieldset id="proactive-checks-detail" disabled={!enabled}
          className={`space-y-2.5 border-t border-line-soft px-2.5 py-2.5 ${enabled ? '' : 'opacity-55'}`}>
          {!enabled && <p className="text-xs text-ink-3">{t('agent.proactive.pausedHint')}</p>}

          <CheckRow title={t('agent.proactive.lookAround.title')} hint={t('agent.proactive.lookAround.hint')}
            checked={look.on} onChange={(next) => updateLook(scope, BUILTIN_BUTLER_BOT_ID, { on: next })}>
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5">
              <span className="text-xs text-ink-2">{t('agent.proactive.frequency')}</span>
              <select aria-label={t('agent.proactive.lookAround.frequencyAria')} className={selectClass}
                value={cadence.intervalMinutes ?? ''}
                onChange={(event) => event.target.value && saveCadence({ intervalMinutes: Number(event.target.value) })}>
                {cadence.intervalMinutes === null && (
                  <option value="">{t(`agent.bots.lookAround.every.${look.every}` as MessageKey)}</option>
                )}
                {LOOK_AROUND_INTERVAL_CHOICES.map((minutes) => (
                  <option key={minutes} value={minutes}>{intervalLabel(minutes, t)}</option>
                ))}
              </select>
              <span className="text-xs text-ink-2">{t('agent.proactive.window')}</span>
              <span className="flex items-center gap-1">
                <input type="time" step={1800} aria-label={t('agent.proactive.windowStartAria')} className={`${selectClass} w-[5.5rem]`}
                  value={formatMinuteOfDay(cadence.start)}
                  onChange={(event) => { const minute = parseTimeInput(event.target.value); if (minute !== null) saveCadence({ start: minute }); }} />
                {!isDailyCadence && (
                  <>
                    <span className="text-ink-3">–</span>
                    <input type="time" step={1800} aria-label={t('agent.proactive.windowEndAria')} className={`${selectClass} w-[5.5rem]`}
                      value={formatMinuteOfDay(cadence.end)}
                      onChange={(event) => { const minute = parseTimeInput(event.target.value); if (minute !== null) saveCadence({ end: minute }); }} />
                  </>
                )}
              </span>
            </div>
            {windowError && <p role="alert" className="text-xs text-danger">{t('agent.proactive.windowInvalid')}</p>}
            <label className="flex items-center gap-2 text-xs text-ink-2">
              <input type="checkbox" checked={look.weekdaysOnly}
                onChange={(event) => updateLook(scope, BUILTIN_BUTLER_BOT_ID, { weekdaysOnly: event.target.checked })} />
              {t('agent.bots.lookAround.weekdaysOnlyLabel')}
            </label>
          </CheckRow>

          <CheckRow title={t('agent.proactive.ambient.title')} hint={t('agent.proactive.ambient.hint')}
            checked={ambientEnabled} onChange={setAmbientEnabled} />

          <CheckRow title={t('agent.proactive.dream.title')} hint={t('agent.proactive.dream.hint')}
            checked={dreamEnabled} onChange={setDreamEnabled} />

          <CheckRow title={t('agent.proactive.radar.title')} hint={t('agent.proactive.radar.hint')}
            checked={radarOn} onChange={(next) => updateChecks(scope, { radar: next })}>
            <label className="flex items-center gap-2">
              <span className="text-xs text-ink-2">{t('agent.proactive.frequency')}</span>
              <select aria-label={t('agent.proactive.radar.frequencyAria')} className={selectClass}
                value={radarInterval}
                onChange={(event) => updateChecks(scope, { radarIntervalMinutes: Number(event.target.value) })}>
                {RADAR_INTERVAL_CHOICES.map((minutes) => (
                  <option key={minutes} value={minutes}>{intervalLabel(minutes, t)}</option>
                ))}
              </select>
            </label>
          </CheckRow>
        </fieldset>
      )}
    </section>
  );
}
