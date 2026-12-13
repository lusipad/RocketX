import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Clock,
  Inbox,
  MessageSquare,
  PanelLeft,
  Settings,
  ShieldCheck,
  Sparkles,
  ZapOff,
} from 'lucide-react';
import { useT } from '../i18n';
import {
  DEFAULT_LOOK_AROUND_WINDOW,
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
    intervalMinutes,
    windowStartMinutes: startMinute,
    windowEndMinutes: endMinute,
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
  'h-8 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary';

export function ButlerGuideSurface({ accountScope }: ButlerGuideSurfaceProps) {
  const t = useT();
  const authScope = useAuth(() => resolveButlerAccountScope());
  const scope = (accountScope ?? authScope).trim() || DEFAULT_LOCAL_SCOPE;
  const chief = useChiefIdentity(scope);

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
    currentLook.intervalMinutes !== undefined ? currentCadence.start : DEFAULT_LOW_FREQ_START_MINUTE,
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

  const finishAndGo = (target: 'ketchup' | 'conversation') => {
    applyButlerGuideSelection(scope, mode, {
      intervalMinutes: lowInterval,
      startMinute,
      weekdaysOnly,
      radarIntervalMinutes: radarInterval,
    });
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
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-2"
    >
      <header className="rcx-glass-header flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line bg-surface-3 px-5 max-lg:pl-32 max-sm:pr-2 max-sm:pl-14">
        <div className="flex min-w-0 items-center gap-2.5">
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={toggleSidebar}
              title={t('butler.sidebar.expandTitle')}
              aria-label={t('butler.sidebar.expandAria')}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <BookOpen size={15} className="shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate text-sm font-semibold text-ink">{t('agent.guide.topTitle')}</span>
        </div>
        <button
          type="button"
          data-testid="butler-guide-skip-btn"
          onClick={skipAndKeepCurrent}
          className="inline-flex h-7 shrink-0 items-center rounded-lg px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink"
        >
          {t('agent.guide.skipBtn')}
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-7 sm:py-8">
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-6">
          {/* Hero */}
          <div className="rounded-2xl border border-line bg-surface-4 p-5 shadow-raise sm:p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div className="shrink-0">
                <PartnerAvatar {...chief} size={56} />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg font-semibold tracking-tight text-ink sm:text-xl">
                    {t('agent.guide.heroTitle', { name: chief.name })}
                  </h1>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
                    <ZapOff size={11} aria-hidden="true" />
                    {t('agent.guide.zeroTokenBadge')}
                  </span>
                </div>
                <p className="text-sm leading-relaxed text-ink-2">
                  {t('agent.guide.heroSubtitle')}
                </p>
              </div>
            </div>

            {!engineReady && !aiRuntimeProbing ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3.5 py-2.5 text-xs">
                <span className="text-ink-2">{t('agent.guide.engineNotReadyHint')}</span>
                <button
                  type="button"
                  onClick={() => useUI.getState().setModule('settings', 'ai')}
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface-4 px-2.5 font-medium text-ink transition hover:bg-fill-hover"
                >
                  <Settings size={13} aria-hidden="true" />
                  {t('agent.guide.configureEngineBtn')}
                </button>
              </div>
            ) : null}
          </div>

          {/* Capabilities overview */}
          <section aria-labelledby="butler-guide-features-heading" className="space-y-3">
            <h2 id="butler-guide-features-heading" className="text-xs font-semibold text-ink-2">
              {t('agent.guide.featuresHeading')}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary-light text-primary">
                  <MessageSquare size={16} aria-hidden="true" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-ink">
                  {t('agent.guide.featureChatTitle')}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-3">
                  {t('agent.guide.featureChatDesc')}
                </p>
              </div>

              <div className="rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary-light text-primary">
                  <Inbox size={16} aria-hidden="true" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-ink">
                  {t('agent.guide.featureBriefingTitle')}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-3">
                  {t('agent.guide.featureBriefingDesc')}
                </p>
              </div>

              <div className="rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary-light text-primary">
                  <ShieldCheck size={16} aria-hidden="true" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-ink">
                  {t('agent.guide.featureGuardrailsTitle')}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-3">
                  {t('agent.guide.featureGuardrailsDesc')}
                </p>
              </div>
            </div>
          </section>

          {/* Proactive check & token budget selector */}
          <section
            aria-labelledby="butler-guide-proactive-heading"
            className="space-y-3 rounded-2xl border border-line bg-surface-4 p-5 shadow-raise"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Sparkles size={15} className="text-primary" aria-hidden="true" />
                <h2 id="butler-guide-proactive-heading" className="text-sm font-semibold text-ink">
                  {t('agent.guide.proactiveHeading')}
                </h2>
              </div>
              <p className="text-xs leading-relaxed text-ink-3">
                {t('agent.guide.proactiveDesc')}
              </p>
            </div>

            <div role="radiogroup" aria-labelledby="butler-guide-proactive-heading" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Option 1: Off (default) */}
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'off'}
                data-testid="butler-guide-mode-off"
                onClick={() => setMode('off')}
                className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition ${
                  mode === 'off'
                    ? 'border-primary bg-primary-light/55 ring-1 ring-primary/25'
                    : 'border-line bg-surface-2/70 hover:border-line-strong'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                    <ZapOff size={15} className={mode === 'off' ? 'text-primary' : 'text-ink-3'} aria-hidden="true" />
                    {t('agent.guide.modeOffTitle')}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
                    {t('agent.guide.modeOffBadge')}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-ink-2">
                  {t('agent.guide.modeOffDesc')}
                </p>
                <span className="mt-auto inline-flex items-center gap-1 pt-1 text-2xs font-medium text-ink-3">
                  {mode === 'off' ? <Check size={12} className="text-primary" aria-hidden="true" /> : null}
                  {t('agent.guide.modeOffCost')}
                </span>
              </button>

              {/* Option 2: Low-frequency */}
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'low'}
                data-testid="butler-guide-mode-low"
                onClick={() => setMode('low')}
                className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition ${
                  mode === 'low'
                    ? 'border-primary bg-primary-light/55 ring-1 ring-primary/25'
                    : 'border-line bg-surface-2/70 hover:border-line-strong'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                    <Clock size={15} className={mode === 'low' ? 'text-primary' : 'text-ink-3'} aria-hidden="true" />
                    {t('agent.guide.modeLowTitle')}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-semibold text-primary">
                    {t('agent.guide.modeLowBadge')}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-ink-2">
                  {t('agent.guide.modeLowDesc')}
                </p>
                <span className="mt-auto inline-flex items-center gap-1 pt-1 text-2xs font-medium text-ink-3">
                  {mode === 'low' ? <Check size={12} className="text-primary" aria-hidden="true" /> : null}
                  {t('agent.guide.modeLowCost')}
                </span>
              </button>
            </div>

            {mode === 'low' ? (
              <div
                data-testid="butler-guide-low-options"
                className="space-y-3 rounded-xl border border-line-soft bg-surface-2/80 p-3.5 text-xs"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-2xs font-medium text-ink-2">{t('agent.guide.lowCadenceLabel')}</span>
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
                    <span className="text-2xs font-medium text-ink-2">{t('agent.guide.lowTimeLabel')}</span>
                    <input
                      type="time"
                      step={1800}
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
                    <span className="text-2xs font-medium text-ink-2">{t('agent.guide.lowRadarLabel')}</span>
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

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <label className="inline-flex items-center gap-2 text-2xs text-ink-2">
                    <input
                      type="checkbox"
                      checked={weekdaysOnly}
                      onChange={(e) => setWeekdaysOnly(e.target.checked)}
                    />
                    {t('agent.bots.lookAround.weekdaysOnlyLabel')}
                  </label>
                  <span className="text-2xs text-ink-3">{t('agent.guide.lowExtraOffNote')}</span>
                </div>
              </div>
            ) : null}

            <p className="text-2xs leading-relaxed text-ink-3">
              {t('agent.guide.changeLaterNote')}
            </p>
          </section>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              data-testid="butler-guide-chat-btn"
              onClick={() => finishAndGo('conversation')}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-line bg-surface-4 px-4 text-xs font-medium text-ink transition hover:border-line-strong hover:bg-fill-hover"
            >
              <MessageSquare size={14} aria-hidden="true" />
              {t('agent.guide.startChatBtn')}
            </button>

            <button
              type="button"
              data-testid="butler-guide-start-btn"
              onClick={() => finishAndGo('ketchup')}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-5 text-xs font-semibold text-white shadow-raise transition hover:bg-primary-hover"
            >
              <span>{t(mode === 'off' ? 'agent.guide.confirmOffBtn' : 'agent.guide.confirmLowBtn')}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export default ButlerGuideSurface;
