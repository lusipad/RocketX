import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Clock,
  Inbox,
  MessageSquare,
  PanelLeft,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { useT } from '../i18n';
import {
  DEFAULT_LOOK_AROUND_WINDOW,
  lookAroundSchedule,
  normalizeLookAroundSetting,
} from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useButlerCognition } from '../stores/butlerCognition';
import {
  useButlerGuide,
  type ButlerGuideProactiveMode,
} from '../stores/butlerGuide';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { usePartnerShelf } from '../stores/partners';
import {
  DEFAULT_PROACTIVE_CHECKS,
  DEFAULT_RADAR_INTERVAL_MINUTES,
  useProactiveChecks,
} from '../stores/proactiveChecks';
import { useUI } from '../stores/ui';
import PartnerAvatar from './PartnerAvatar';
import {
  effectiveLookAroundCadence,
  formatMinuteOfDay,
  parseTimeInput,
} from './ProactiveChecksControl';
import { useChiefIdentity } from './useChiefIdentity';

export interface ButlerGuideSurfaceProps {
  accountScope?: string;
}

export interface ButlerGuideLowFreqOptions {
  intervalMinutes?: 240 | 1440;
  startMinute?: number;
  weekdaysOnly?: boolean;
  radarIntervalMinutes?: 15 | 30 | 60;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_LOW_FREQ_START_MINUTE = 9 * 60;

// Keep the preview and the saved time window identical, including late starts.
function guideCadence(options: ButlerGuideLowFreqOptions) {
  const intervalMinutes = options.intervalMinutes === 240 ? 240 : 1440;
  const startMinute =
    typeof options.startMinute === 'number' && Number.isInteger(options.startMinute)
      && options.startMinute >= 0 && options.startMinute < 23 * 60
      ? options.startMinute
      : DEFAULT_LOW_FREQ_START_MINUTE;
  const endMinute = Math.min(
    23 * 60 + 30,
    Math.max(DEFAULT_LOOK_AROUND_WINDOW.end, startMinute + 60),
  );
  return { intervalMinutes, windowStartMinutes: startMinute, windowEndMinutes: endMinute };
}

/**
 * Applies the user's chosen proactive check preset from the Butler guide page
 * and persists guide completion for the account scope.
 */
export function applyButlerGuideSelection(
  accountScope: string,
  mode: ButlerGuideProactiveMode,
  options: ButlerGuideLowFreqOptions = {},
): void {
  const scope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
  if (mode === 'off') {
    useProactiveChecks.getState().update(scope, { enabled: false });
    useButlerGuide.getState().complete(scope, 'off');
    return;
  }

  const cadence = guideCadence(options);
  const weekdaysOnly = options.weekdaysOnly ?? true;
  const radarIntervalMinutes = options.radarIntervalMinutes ?? DEFAULT_RADAR_INTERVAL_MINUTES;

  useProactiveChecks.getState().update(scope, {
    enabled: true,
    radar: true,
    radarIntervalMinutes,
  });
  useBotLookAround.getState().hydrate(scope);
  useBotLookAround.getState().updateSetting(scope, BUILTIN_BUTLER_BOT_ID, {
    on: true,
    ...cadence,
    weekdaysOnly,
    autoVetoEnabled: false,
  });
  // Keep high-cost event-driven background awareness & daily tidy-up opt-in only.
  const cognition = useButlerCognition.getState();
  cognition.hydrate();
  if (cognition.accountScope === scope) {
    cognition.setAmbientEnabled(false);
    cognition.setDreamEnabled(false);
  }
  useButlerGuide.getState().complete(scope, 'low');
}

const selectClass =
  'h-9 min-w-0 rounded-lg border border-line-strong bg-surface-4 px-2.5 text-xs text-ink transition-colors hover:border-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

function GuideMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" fill="none" className="group size-16 text-ink">
      <g transform="rotate(-7 31 34)" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M38 14H22C12 14 7 19 7 29v9c0 8 4 13 12 14v6l10-6h9c10 0 15-5 15-15v-7" />
        <g className="transition-transform duration-200 group-hover:translate-x-0.5">
          <path d="M22 30v6m15-6v6" strokeWidth="5" />
        </g>
      </g>
      <path
        className="origin-[51px_13px] fill-primary transition-transform duration-300 group-hover:rotate-45"
        d="M51 1c1.6 8 4 10.4 12 12-8 1.6-10.4 4-12 12-1.6-8-4-10.4-12-12C47 11.4 49.4 9 51 1Z"
      />
    </svg>
  );
}

const features = [
  { icon: MessageSquare, title: 'agent.guide.featureChatTitle', description: 'agent.guide.featureChatDesc' },
  { icon: Inbox, title: 'agent.guide.featureBriefingTitle', description: 'agent.guide.featureBriefingDesc' },
  { icon: ShieldCheck, title: 'agent.guide.featureGuardrailsTitle', description: 'agent.guide.featureGuardrailsDesc' },
] as const;

const modes = [
  { value: 'off', title: 'agent.guide.modeOffTitle', description: 'agent.guide.modeOffDesc' },
  { value: 'low', title: 'agent.guide.modeLowTitle', description: 'agent.guide.modeLowDesc' },
] as const;

export function ButlerGuideSurface({ accountScope }: ButlerGuideSurfaceProps) {
  const t = useT();
  const authScope = useAuth(() => resolveButlerAccountScope());
  const scope = (accountScope ?? authScope).trim() || DEFAULT_LOCAL_SCOPE;
  const chief = useChiefIdentity(scope);
  const { selected } = usePartnerShelf(scope);
  const showGuideMark = !selected && chief.avatar === 'robot' && chief.variant === 'clay';

  const sidebarCollapsed = useUI((s) => s.butlerSidebarCollapsed);
  const toggleSidebar = useUI((s) => s.toggleButlerSidebarCollapsed);
  const aiRuntimeProvider = useUI((s) => s.aiRuntimeProvider);
  const aiRuntimeProbing = useUI((s) => s.aiRuntimeProbing);

  const proactiveScope = useProactiveChecks((s) => s.accountScope);
  const proactiveSettings = useProactiveChecks((s) => s.settings);
  const hydrateProactive = useProactiveChecks((s) => s.hydrate);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const chiefLookState = useBotLookAround((s) => s.botStatesById[BUILTIN_BUTLER_BOT_ID]);
  const hydrateLook = useBotLookAround((s) => s.hydrate);
  const hydrateGuide = useButlerGuide((s) => s.hydrate);

  useEffect(() => {
    hydrateProactive(scope);
    hydrateLook(scope);
    hydrateGuide(scope);
  }, [hydrateGuide, hydrateLook, hydrateProactive, scope]);

  const currentEnabled =
    proactiveScope === scope ? proactiveSettings.enabled : DEFAULT_PROACTIVE_CHECKS.enabled;
  const currentLook = normalizeLookAroundSetting(
    lookScope === scope ? chiefLookState?.setting : undefined,
  );
  const currentCadence = effectiveLookAroundCadence(currentLook);

  const [mode, setMode] = useState<ButlerGuideProactiveMode>(() => (currentEnabled ? 'low' : 'off'));
  const [lowInterval, setLowInterval] = useState<240 | 1440>(() =>
    currentCadence.intervalMinutes === 240 ? 240 : 1440,
  );
  const [startMinute, setStartMinute] = useState<number>(() =>
    currentLook.intervalMinutes !== undefined && currentCadence.start < 23 * 60
      ? currentCadence.start
      : DEFAULT_LOW_FREQ_START_MINUTE,
  );
  const [weekdaysOnly, setWeekdaysOnly] = useState<boolean>(() => currentLook.weekdaysOnly);
  const [radarInterval, setRadarInterval] = useState<15 | 30 | 60>(() => {
    const val = proactiveScope === scope
      ? proactiveSettings.radarIntervalMinutes
      : DEFAULT_RADAR_INTERVAL_MINUTES;
    return val === 15 || val === 60 ? val : 30;
  });

  useEffect(() => {
    setMode(currentEnabled ? 'low' : 'off');
  }, [currentEnabled, scope]);

  const options = { intervalMinutes: lowInterval, startMinute, weekdaysOnly, radarIntervalMinutes: radarInterval };
  const schedule = lookAroundSchedule({ ...currentLook, ...guideCadence(options), weekdaysOnly });
  const finishAndGo = (target: 'ketchup' | 'conversation') => {
    applyButlerGuideSelection(scope, mode, options);
    useUI.getState().setButlerView(target);
  };

  const skipAndKeepCurrent = () => {
    // Skip never turns proactive checks on; if never configured, it remains OFF.
    useButlerGuide.getState().complete(scope, currentEnabled ? 'low' : 'off');
    useUI.getState().setButlerView('ketchup');
  };

  const engineReady = aiRuntimeProvider === 'pi';

  return (
    <section
      data-testid="butler-guide-surface"
      aria-label={t('agent.guide.regionAria')}
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-(image:--rx-welcome) text-ink"
    >
      <header className="flex min-h-[52px] items-center gap-2 border-b border-line bg-surface-4 px-5 max-lg:pl-32 max-sm:pr-2 lg:min-h-[60px] lg:px-6">
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={toggleSidebar}
            title={t('butler.sidebar.expandTitle')}
            aria-label={t('butler.sidebar.expandAria')}
            className="hidden size-8 shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink lg:flex"
          >
            <PanelLeft size={16} aria-hidden="true" />
          </button>
        ) : null}
        <span className="truncate text-base font-semibold max-sm:sr-only">{t('agent.guide.topTitle')}</span>
        <button
          type="button"
          data-testid="butler-guide-skip-btn"
          onClick={skipAndKeepCurrent}
          className="ml-auto h-8 shrink-0 rounded-lg px-3 text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
        >
          {t('agent.guide.skipBtn')}
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-[clamp(1.5rem,calc(30dvh-10rem),11rem)] pb-10">
        <div className="@container mx-auto max-w-[536px]">
          <div className="flex flex-col items-center text-center">
            {showGuideMark ? <GuideMark /> : <PartnerAvatar {...chief} size={64} />}
            <h1 className="mt-4 max-w-full text-2xl font-semibold tracking-tight text-balance wrap-anywhere @sm:text-3xl">
              {t('agent.guide.heroTitle', { name: chief.name })}
            </h1>
            <p className="mt-2 text-sm text-balance text-ink-2">{t('agent.guide.heroSubtitle')}</p>
            <details className="group mt-1.5 w-full">
              <summary className="mx-auto flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 rounded-lg px-2.5 text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink [&::-webkit-details-marker]:hidden">
                {t('agent.guide.featuresHeading')}
                <ChevronDown size={14} className="transition-transform group-open:rotate-180" aria-hidden="true" />
              </summary>
              <ul className="mt-2 space-y-3 rounded-xl bg-surface-2 p-4 text-left text-xs">
                {features.map(({ icon: Icon, title, description }) => (
                  <li key={title} className="flex gap-3">
                    <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-2" />
                    <div>
                      <h2 className="font-medium">{t(title)}</h2>
                      <p className="text-ink-2">{t(description)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          </div>

          {!engineReady && !aiRuntimeProbing ? (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs text-ink-2">
              <span>{t('agent.guide.engineNotReadyHint')}</span>
              <button
                type="button"
                onClick={() => useUI.getState().setModule('settings', 'ai')}
                className="inline-flex min-h-7 items-center gap-1.5 rounded-lg px-2 font-medium text-ink underline decoration-ink-4 underline-offset-4 transition hover:bg-fill-hover hover:decoration-ink"
              >
                <Settings size={14} aria-hidden="true" />
                {t('agent.guide.configureEngineBtn')}
              </button>
            </div>
          ) : null}

          <fieldset className="mt-7 min-w-0">
            <legend className="mb-2 text-sm font-medium">{t('agent.guide.proactiveHeading')}</legend>
            <div className="divide-y divide-line rounded-2xl border border-(--rx-field-border) bg-surface-4 shadow-card">
              {modes.map(({ value, title, description }) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-start gap-3 px-4 py-3.5 transition-colors first:rounded-t-2xl last:rounded-b-2xl hover:bg-fill-hover has-checked:bg-primary-light has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary"
                >
                  <input
                    type="radio"
                    name="butler-guide-mode"
                    value={value}
                    checked={mode === value}
                    aria-checked={mode === value}
                    data-testid={`butler-guide-mode-${value}`}
                    onChange={() => setMode(value)}
                    className="mt-1 size-4 shrink-0 cursor-pointer accent-primary focus-visible:outline-none"
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
                      {t(title)}
                      {value === 'off' && (
                        <span className="rounded-full bg-fill-active px-2 text-2xs font-normal text-ink-2">
                          {t('agent.guide.modeOffBadge')}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs text-ink-2">{t(description)}</span>
                  </span>
                </label>
              ))}
            </div>

            {mode === 'low' ? (
              <div data-testid="butler-guide-low-options" className="mt-4 space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-3 @md:grid-cols-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-2">{t('agent.guide.lowCadenceLabel')}</span>
                    <select
                      aria-label={t('agent.guide.lowCadenceLabel')}
                      value={lowInterval}
                      onChange={(e) => setLowInterval(Number(e.target.value) === 240 ? 240 : 1440)}
                      className={selectClass}
                    >
                      <option value={1440}>{t('agent.proactive.interval.daily')}</option>
                      <option value={240}>{t('agent.proactive.interval.hours', { count: 4 })}</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-2">{t('agent.guide.lowTimeLabel')}</span>
                    <input
                      type="time"
                      step={1800}
                      max="22:59"
                      aria-label={t('agent.guide.lowTimeLabel')}
                      value={formatMinuteOfDay(startMinute)}
                      onChange={(e) => {
                        const parsed = parseTimeInput(e.target.value);
                        if (parsed !== null && parsed < 23 * 60) setStartMinute(parsed);
                      }}
                      className={selectClass}
                    />
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-2">{t('agent.guide.lowRadarLabel')}</span>
                    <select
                      aria-label={t('agent.guide.lowRadarLabel')}
                      value={radarInterval}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setRadarInterval(next === 15 || next === 60 ? next : 30);
                      }}
                      className={selectClass}
                    >
                      <option value={15}>{t('agent.proactive.interval.minutes', { count: 15 })}</option>
                      <option value={30}>{t('agent.proactive.interval.minutes', { count: 30 })}</option>
                      <option value={60}>{t('agent.proactive.interval.minutes', { count: 60 })}</option>
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex min-h-7 cursor-pointer items-center gap-2 text-ink-2">
                    <input
                      type="checkbox"
                      className="size-4 cursor-pointer accent-primary"
                      checked={weekdaysOnly}
                      onChange={(e) => setWeekdaysOnly(e.target.checked)}
                    />
                    {t('agent.bots.lookAround.weekdaysOnlyLabel')}
                  </label>
                  <output className="inline-flex items-center gap-1.5 text-ink-2 tabular-nums">
                    <Clock size={14} aria-hidden="true" />
                    {t(weekdaysOnly ? 'agent.guide.weekdayPreview' : 'agent.guide.dailyPreview', {
                      times: schedule.slotMinutes.map(formatMinuteOfDay).join(' · '),
                    })}
                  </output>
                </div>
                <p className="text-ink-3">{t('agent.guide.lowExtraOffNote')}</p>
              </div>
            ) : null}
          </fieldset>

          <div className="mt-7 flex flex-col items-stretch justify-center gap-2 @sm:flex-row">
            <button
              type="button"
              data-testid="butler-guide-chat-btn"
              onClick={() => finishAndGo('conversation')}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-line-strong bg-surface-4 px-4 text-sm font-medium transition-colors hover:bg-surface-hover active:bg-fill-active"
            >
              <MessageSquare size={16} aria-hidden="true" />
              {t('agent.guide.startChatBtn')}
            </button>
            <button
              type="button"
              data-testid="butler-guide-start-btn"
              onClick={() => finishAndGo('ketchup')}
              className="group inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-(--action-bg) px-5 text-sm font-medium text-(color:--action-fg) transition hover:opacity-90 active:scale-[0.98]"
            >
              {t(mode === 'off' ? 'agent.guide.confirmOffBtn' : 'agent.guide.confirmLowBtn')}
              <ArrowRight size={16} aria-hidden="true" className="transition-transform group-hover:translate-x-0.5" />
            </button>
          </div>
          <p className="mt-4 text-center text-xs text-balance text-ink-3">{t('agent.guide.changeLaterNote')}</p>
        </div>
      </div>
    </section>
  );
}

export default ButlerGuideSurface;
