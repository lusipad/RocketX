import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BellRing,
  ChevronDown,
  Focus,
  Check,
  FileUp,
  GitBranch,
  Inbox,
  Monitor,
  ListChecks,
  Loader2,
  MessageSquareText,
  Rocket,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useI18n, type PluralTranslateFn, type TranslateFn } from '../i18n';
import LanguageSelector from '../components/LanguageSelector';
import { applyWorkspaceConfigDefaults } from '../components/WorkspaceConfigImport';
import { autostartAvailable, updateAutostartEnabled } from '../lib/autostart';
import {
  applyDesktopDefaults,
  completeFirstRun,
  loadDesktopDefaultsRecord,
  saveAppliedDesktopDefaults,
  type DesktopDefaultsAppliedResult,
  type DesktopDefaultsEffectResult,
  type DesktopDefaultsStep,
} from '../lib/firstRun';
import { probeRocketChat } from '../lib/loginDiagnostic';
import { requestNotifyPermissionStatus } from '../lib/notify';
import { loadWorkspaceSource, parseWorkspaceConfig, type WorkspaceConfig } from '../lib/workspaceConfig';
import { fetchWorkspaceConfig } from '../lib/workspaceConfigSource';

type FirstRunStep = 'principles' | 'desktop' | 'setup';
type DesktopExitTarget = 'setup' | 'personal' | 'local';
type DesktopResults = {
  notifications: DesktopDefaultsEffectResult;
  autostart: DesktopDefaultsEffectResult;
};

function configSummary(config: WorkspaceConfig, t: TranslateFn, tp: PluralTranslateFn): { label: string; value: string }[] {
  const items: { label: string; value: string }[] = [];
  if (config.rocketChat) items.push({ label: 'Rocket.Chat', value: config.rocketChat.url });
  if (config.ado?.url) items.push({ label: 'Azure DevOps', value: config.ado.url });
  if (config.workItemTemplates) {
    items.push({
      label: t('auth.firstRun.summary.workItemTemplates'),
      value: 'url' in config.workItemTemplates
        ? config.workItemTemplates.url
        : tp(config.workItemTemplates.templates.length, 'auth.firstRun.summary.inlineTemplatesOne', 'auth.firstRun.summary.inlineTemplatesOther'),
    });
  }
  if (config.update) {
    const value = config.update.source === 'github' ? 'GitHub Release' : config.update.location || config.update.source;
    items.push({ label: t('auth.firstRun.summary.updateSource'), value });
  }
  return items;
}

function toAppliedResult(result: DesktopDefaultsEffectResult): DesktopDefaultsAppliedResult {
  if (
    result === 'enabled' ||
    result === 'skipped' ||
    result === 'denied' ||
    result === 'unavailable' ||
    result === 'failed'
  ) {
    return result;
  }
  return 'skipped';
}

function statusLabel(result: DesktopDefaultsEffectResult, t: TranslateFn): string {
  switch (result) {
    case 'pending':
      return t('auth.firstRun.status.pending');
    case 'enabled':
      return t('auth.firstRun.status.enabled');
    case 'skipped':
      return t('auth.firstRun.status.skipped');
    case 'denied':
      return t('auth.firstRun.status.denied');
    case 'unavailable':
      return t('auth.firstRun.status.unavailable');
    case 'failed':
      return t('auth.firstRun.status.failed');
    default:
      return t('auth.firstRun.status.idle');
  }
}

function statusTone(result: DesktopDefaultsEffectResult): string {
  switch (result) {
    case 'enabled':
      return 'bg-success/15 text-success';
    case 'denied':
    case 'failed':
      return 'bg-danger/10 text-danger';
    case 'unavailable':
    case 'skipped':
      return 'bg-fill-1 text-ink-2';
    case 'pending':
      return 'bg-primary-light text-primary';
    default:
      return 'bg-fill-1 text-ink-3';
  }
}

function canRetry(result: DesktopDefaultsEffectResult): boolean {
  return result === 'denied' || result === 'unavailable' || result === 'failed';
}

function SetupItem({ icon: Icon, title, detail }: { icon: typeof Rocket; title: string; detail: string }) {
  return (
    <div className="flex items-start gap-3">
      <Icon size={18} strokeWidth={1.65} className="size-9 shrink-0 rounded-xl bg-primary-light p-2 text-primary" aria-hidden="true" />
      <div className="min-w-0">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="mt-1 text-xs leading-relaxed text-ink-2">{detail}</p>
      </div>
    </div>
  );
}

export default function FirstRunPage({
  onContinue,
  onEnterLocal,
}: {
  onContinue: () => void;
  onEnterLocal?: () => void;
}) {
  const { t, tp } = useI18n();
  const existingSource = loadWorkspaceSource();
  const [desktopDefaultsRecord] = useState(() =>
    loadDesktopDefaultsRecord(typeof localStorage === 'undefined' ? undefined : localStorage),
  );
  const showDesktopStep = autostartAvailable && desktopDefaultsRecord?.status === 'fresh';
  const [step, setStep] = useState<FirstRunStep>('principles');
  const [url, setUrl] = useState(existingSource?.kind === 'url' ? existingSource.url : '');
  const [config, setConfig] = useState<WorkspaceConfig | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [desktopExitTarget, setDesktopExitTarget] = useState<DesktopExitTarget>('setup');
  const [notifyChecked, setNotifyChecked] = useState(true);
  const [autostartChecked, setAutostartChecked] = useState(true);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopApplied, setDesktopApplied] = useState(false);
  const [desktopSaveFailed, setDesktopSaveFailed] = useState(false);
  const [desktopResults, setDesktopResults] = useState<DesktopResults>({
    notifications: showDesktopStep ? desktopDefaultsRecord?.notifications ?? 'pending' : 'pending',
    autostart: showDesktopStep ? desktopDefaultsRecord?.autostart ?? 'pending' : 'pending',
  });
  const pageRef = useRef<HTMLElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const totalSteps = showDesktopStep ? 3 : 2;
  const currentStep = step === 'principles' ? 1 : step === 'desktop' ? 2 : totalSteps;
  const currentStepLabel = step === 'principles' ? t('auth.firstRun.step.principles') : step === 'desktop' ? t('auth.firstRun.step.desktop') : t('auth.firstRun.step.setup');

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0 });
    pageRef.current?.parentElement?.scrollTo({ top: 0, left: 0 });
    pageRef.current?.scrollTo({ top: 0 });
  }, [step]);

  const acceptText = (text: string, nextSourceUrl?: string) => {
    const parsed = parseWorkspaceConfig(text);
    if (!parsed.rocketChat?.url) {
      throw new Error(t('auth.firstRun.error.missingRocketChatUrl'));
    }
    setConfig(parsed);
    setSourceUrl(nextSourceUrl);
  };

  const loadUrl = async () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = await fetchWorkspaceConfig(url);
      if (!parsed.rocketChat?.url) throw new Error(t('auth.firstRun.error.missingRocketChatUrl'));
      setConfig(parsed);
      setSourceUrl(url.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.firstRun.error.loadConfigFailed'));
    } finally {
      setBusy(false);
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      acceptText(await file.text());
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.firstRun.error.readFileFailed'));
    } finally {
      setBusy(false);
    }
  };

  const continueLocal = () => {
    completeFirstRun(localStorage);
    if (onEnterLocal) onEnterLocal();
    else onContinue();
  };
  const continuePersonal = () => {
    completeFirstRun(localStorage);
    onContinue();
  };

  const openDesktopStep = (target: DesktopExitTarget) => {
    setDesktopExitTarget(target);
    if (!showDesktopStep) {
      if (target === 'setup') setStep('setup');
      else if (target === 'local') continueLocal();
      else continuePersonal();
      return;
    }
    setStep('desktop');
  };

  const persistDesktopResults = (result: { notifications: DesktopDefaultsAppliedResult; autostart: DesktopDefaultsAppliedResult }) => {
    const saved = saveAppliedDesktopDefaults(localStorage, result);
    setDesktopResults(result);
    setDesktopApplied(true);
    setDesktopSaveFailed(!saved);
  };

  const retryDesktopResultSave = () => {
    const saved = saveAppliedDesktopDefaults(localStorage, {
      notifications: toAppliedResult(desktopResults.notifications),
      autostart: toAppliedResult(desktopResults.autostart),
    });
    setDesktopSaveFailed(!saved);
  };

  const applyDesktopPreferences = async () => {
    if (!showDesktopStep || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopResults({
      notifications: notifyChecked ? 'pending' : 'skipped',
      autostart: autostartChecked ? 'pending' : 'skipped',
    });
    try {
      const result = await applyDesktopDefaults({
        releaseDesktop: autostartAvailable,
        notificationsChecked: notifyChecked,
        autostartChecked,
        requestNotifications: requestNotifyPermissionStatus,
        enableAutostart: () => updateAutostartEnabled(true),
        onProgress: (desktopStep, resultItem) => {
          setDesktopResults((current) => ({ ...current, [desktopStep]: resultItem }));
        },
      });
      persistDesktopResults(result);
    } finally {
      setDesktopBusy(false);
    }
  };

  const retryDesktopPreference = async (desktopStep: DesktopDefaultsStep) => {
    if (!showDesktopStep || desktopBusy) return;
    const current = desktopResults;
    setDesktopBusy(true);
    setDesktopResults((previous) => ({ ...previous, [desktopStep]: 'pending' }));
    try {
      const retried = await applyDesktopDefaults({
        releaseDesktop: autostartAvailable,
        notificationsChecked: desktopStep === 'notifications',
        autostartChecked: desktopStep === 'autostart',
        requestNotifications: requestNotifyPermissionStatus,
        enableAutostart: () => updateAutostartEnabled(true),
        onProgress: (stepName, resultItem) => {
          if (stepName === desktopStep) {
            setDesktopResults((previous) => ({ ...previous, [stepName]: resultItem }));
          }
        },
      });
      persistDesktopResults({
        notifications: desktopStep === 'notifications' ? retried.notifications : toAppliedResult(current.notifications),
        autostart: desktopStep === 'autostart' ? retried.autostart : toAppliedResult(current.autostart),
      });
    } finally {
      setDesktopBusy(false);
    }
  };

  const joinTeam = async () => {
    if (!config || busy) return;
    setBusy(true);
    setError(null);
    let phase: 'probe' | 'apply' = 'probe';
    try {
      await probeRocketChat(config.rocketChat!.url);
      phase = 'apply';
      await applyWorkspaceConfigDefaults(config, sourceUrl);
      completeFirstRun(localStorage);
      onContinue();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('common.unknownError');
      setError(phase === 'probe' ? t('auth.firstRun.error.probeFailed', { message }) : t('auth.firstRun.error.applyFailed', { message }));
    } finally {
      setBusy(false);
    }
  };

  const summary = config ? configSummary(config, t, tp) : [];

  return (
    <main ref={pageRef} className="rx-connect rx-setup flex h-full min-h-0 flex-col overflow-y-auto bg-surface-3 text-ink">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Rocket className="size-8 rounded-lg bg-(--action-bg) p-1.5 text-(color:--action-fg)" size={20} strokeWidth={1.65} aria-hidden="true" />
          RocketX
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-3 text-xs text-ink-2">
          <span role="status" className="tabular-nums">
            {currentStep} / {totalSteps}
            <span className="ml-2 hidden sm:inline">{currentStepLabel}</span>
          </span>
          <LanguageSelector variant="compact" />
        </div>
      </header>

      <div className="rx-setup-stage" key={step}>
        {step === 'principles' ? (
          <>
            <section>
              <h1>
                {t('auth.firstRun.principles.headlineLine1')}<br />{t('auth.firstRun.principles.headlineLine2')}
              </h1>
              <div className="mt-7 space-y-5">
                <SetupItem icon={Inbox} title={t('auth.firstRun.principles.pillar1Title')} detail={t('auth.firstRun.principles.pillar1Desc')} />
                <SetupItem icon={ListChecks} title={t('auth.firstRun.principles.pillar2Title')} detail={t('auth.firstRun.principles.pillar2Desc')} />
                <SetupItem icon={Focus} title={t('auth.firstRun.principles.pillar3Title')} detail={t('auth.firstRun.principles.pillar3Desc')} />
              </div>
            </section>
            <section>
              <h2>{t('auth.firstRun.principles.flowTitle')}</h2>
              <div className="mt-5 space-y-4">
                <SetupItem icon={Monitor} title={t('auth.firstRun.principles.boxWorkbenchTitle')} detail={t('auth.firstRun.principles.boxWorkbenchDesc')} />
                <SetupItem icon={Sparkles} title={t('auth.firstRun.principles.boxButlerTitle')} detail={t('auth.firstRun.principles.boxButlerDesc')} />
              </div>
              <details className="group mt-4 border-y border-line">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-3 text-xs text-ink-2 hover:text-ink">
                  {t('auth.firstRun.principles.flowEyebrow')}
                  <ChevronDown size={15} className="shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <ol className="list-decimal space-y-2 pb-4 pl-5 text-xs text-ink-2">
                  {[
                    [t('auth.firstRun.principles.gtd1Title'), t('auth.firstRun.principles.gtd1Desc')],
                    [t('auth.firstRun.principles.gtd2Title'), t('auth.firstRun.principles.gtd2Desc')],
                    [t('auth.firstRun.principles.gtd3Title'), t('auth.firstRun.principles.gtd3Desc')],
                    [t('auth.firstRun.principles.gtd4Title'), t('auth.firstRun.principles.gtd4Desc')],
                  ].map(([title, detail]) => (
                    <li key={title}><strong className="mr-2 font-medium text-ink">{title}</strong>{detail}</li>
                  ))}
                </ol>
              </details>
              <button onClick={() => openDesktopStep('setup')} className="rx-connect-action mt-5">
                {showDesktopStep ? t('auth.firstRun.principles.continueDesktop') : t('auth.firstRun.principles.continueSetup')}
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <div className="mt-2 flex flex-wrap justify-center">
                <button type="button" onClick={() => openDesktopStep('local')} className="rx-connect-link">
                  {t('auth.firstRun.useLocally')}
                </button>
                <button type="button" onClick={() => openDesktopStep('personal')} className="rx-connect-link">
                  {t('auth.firstRun.principles.manualLogin')}
                </button>
              </div>
            </section>
          </>
        ) : step === 'desktop' ? (
          <>
            <section>
              <h1>{t('auth.firstRun.desktop.headlineLine1')}<br />{t('auth.firstRun.desktop.headlineLine2')}</h1>
              <div className="mt-7 space-y-5">
                <SetupItem icon={BellRing} title={t('auth.firstRun.desktop.cardNotifyTitle')} detail={t('auth.firstRun.desktop.cardNotifyDesc')} />
                <SetupItem icon={Monitor} title={t('auth.firstRun.desktop.cardAutostartTitle')} detail={t('auth.firstRun.desktop.cardAutostartDesc')} />
              </div>
              <button disabled={desktopBusy} onClick={() => setStep('principles')} className="rx-connect-link mt-5 -ml-3">
                {t('auth.firstRun.backToPrinciples')}
              </button>
            </section>

            <section>
              <h2>{t('auth.firstRun.desktop.title')}</h2>
              <p className="mt-2 text-sm leading-relaxed text-ink-2">{t('auth.firstRun.desktop.subtitle')}</p>
              <div className="mt-4 divide-y divide-line border-y border-line">
                {([
                  {
                    name: 'notifications', checked: notifyChecked, update: setNotifyChecked,
                    title: t('auth.firstRun.desktop.enableNotify'), hint: t('auth.firstRun.desktop.enableNotifyDesc'),
                    retry: t('auth.firstRun.desktop.retryNotify'),
                  },
                  {
                    name: 'autostart', checked: autostartChecked, update: setAutostartChecked,
                    title: t('auth.firstRun.desktop.enableAutostart'), hint: t('auth.firstRun.desktop.enableAutostartDesc'),
                    retry: t('auth.firstRun.desktop.retryAutostart'),
                  },
                ] as const).map(({ name, checked, update, title, hint, retry }) => (
                  <div key={name} className="py-3">
                    <label className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={desktopApplied || desktopBusy}
                        onChange={(event) => update(event.target.checked)}
                        className="mt-1 size-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <strong className="text-sm font-medium">{title}</strong>
                          {(desktopApplied || desktopBusy) && (
                            <span role="status" className={`rounded-full px-2 py-0.5 text-xs ${statusTone(desktopResults[name])}`}>
                              {statusLabel(desktopResults[name], t)}
                            </span>
                          )}
                        </span>
                        <span className="mt-1 block text-xs text-ink-2">{hint}</span>
                      </span>
                    </label>
                    {desktopApplied && canRetry(desktopResults[name]) && (
                      <button
                        onClick={() => void retryDesktopPreference(name)}
                        disabled={desktopBusy}
                        className="ml-7 mt-2 text-xs font-medium text-primary hover:underline disabled:opacity-50"
                      >
                        {retry}
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <p className="mt-4 flex items-start gap-2 text-xs text-ink-2">
                <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                {desktopApplied ? t('auth.firstRun.desktop.reviewHint') : t('auth.firstRun.desktop.safetyNote')}
              </p>
              {desktopSaveFailed && (
                <div role="alert" className="mt-3 text-xs text-danger">
                  {t('auth.firstRun.desktop.saveFailed')}
                  <button onClick={retryDesktopResultSave} className="ml-1 font-medium underline">{t('auth.firstRun.desktop.retrySave')}</button>
                </div>
              )}
              {!desktopApplied ? (
                <button onClick={() => void applyDesktopPreferences()} disabled={desktopBusy} className="rx-connect-action mt-5">
                  {desktopBusy && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
                  {desktopBusy ? t('auth.firstRun.desktop.applying') : t('auth.firstRun.desktop.applyAndContinue')}
                </button>
              ) : (
                <button
                  onClick={() => {
                    if (desktopExitTarget === 'setup') setStep('setup');
                    else if (desktopExitTarget === 'local') continueLocal();
                    else continuePersonal();
                  }}
                  disabled={desktopBusy}
                  className="rx-connect-action mt-5"
                >
                  {desktopExitTarget === 'setup' ? t('auth.firstRun.desktop.nextSetup') : desktopExitTarget === 'local' ? t('auth.firstRun.desktop.nextLocal') : t('auth.firstRun.desktop.nextPersonal')}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              )}
            </section>
          </>
        ) : (
          <>
            <section>
              <h1>
                {t('auth.firstRun.setup.headlineLine1')}<br />{t('auth.firstRun.setup.headlineLine2')}<br />{t('auth.firstRun.setup.headlineLine3')}
              </h1>
              <div className="mt-7 space-y-5">
                <SetupItem icon={MessageSquareText} title={t('auth.firstRun.setup.roleMessagesTitle')} detail={t('auth.firstRun.setup.roleMessagesDesc')} />
                <SetupItem icon={ListChecks} title={t('auth.firstRun.setup.roleWorkbenchTitle')} detail={t('auth.firstRun.setup.roleWorkbenchDesc')} />
                <SetupItem icon={Sparkles} title={t('auth.firstRun.setup.roleButlerTitle')} detail={t('auth.firstRun.setup.roleButlerDesc')} />
              </div>
              <button
                disabled={busy}
                onClick={() => setStep(showDesktopStep ? 'desktop' : 'principles')}
                className="rx-connect-link mt-5 -ml-3"
              >
                {showDesktopStep ? t('auth.firstRun.setup.backToDesktop') : t('auth.firstRun.backToPrinciples')}
              </button>
            </section>
            <section>
              {!config ? (
                <>
                  <h2>{t('auth.firstRun.setup.joinTeamTitle')}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-ink-2">{t('auth.firstRun.setup.joinTeamDesc')}</p>
                  <form onSubmit={(event) => { event.preventDefault(); void loadUrl(); }}>
                    <label className="mt-5 block">
                      <span className="rx-connect-label">
                        <GitBranch size={14} className="mr-1 inline" aria-hidden="true" />
                        {t('auth.firstRun.setup.configUrlLabel')}
                      </span>
                      <input
                        value={url}
                        disabled={busy}
                        onChange={(event) => {
                          setUrl(event.target.value);
                          setError(null);
                        }}
                        placeholder="https://git.example.com/team/config/raw/rcx.workspace.json"
                        autoFocus
                        spellCheck={false}
                        autoCapitalize="none"
                        className="rx-connect-input"
                      />
                    </label>
                    {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
                    <button type="submit" disabled={!url.trim() || busy} className="rx-connect-action mt-4">
                      {busy ? t('auth.firstRun.setup.loadingConfig') : t('auth.firstRun.setup.loadConfig')}
                      {busy ? <Loader2 size={15} className="animate-spin" /> : <ArrowRight size={16} />}
                    </button>
                  </form>

                  <button disabled={busy} onClick={() => fileRef.current?.click()} className="rx-connect-link mt-2 w-full">
                    <FileUp size={15} aria-hidden="true" />
                    {t('auth.firstRun.setup.pickLocalFile')}
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(event) => {
                      void loadFile(event.target.files?.[0]);
                      event.target.value = '';
                    }}
                  />
                  <div className="mt-4 border-t border-line pt-4 text-center text-xs text-ink-2">
                    <p>{t('auth.firstRun.setup.noConfig')}</p>
                    <button type="button" disabled={busy} onClick={continuePersonal} className="rx-connect-link">{t('auth.firstRun.setup.manualConnect')}</button>
                    <button type="button" disabled={busy} onClick={continueLocal} className="rx-connect-link">{t('auth.firstRun.useLocally')}</button>
                  </div>
                </>
              ) : (
                <>
                  <h2>{t('auth.firstRun.setup.joinNamedWorkspace', { name: config.name || t('auth.workspace.defaultTitle') })}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-ink-2">{t('auth.firstRun.setup.applyHint')}</p>
                  <dl className="mt-4 divide-y divide-line border-y border-line">
                    {summary.map((item) => (
                      <div key={item.label} className="flex gap-3 py-3 text-xs">
                        <dt className="flex w-28 shrink-0 items-start gap-2 text-ink-2">
                          <Check size={14} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
                          {item.label}
                        </dt>
                        <dd className="min-w-0 flex-1 select-text">{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                  {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
                  <button onClick={() => void joinTeam()} disabled={busy} className="rx-connect-action mt-5">
                    {busy ? t('auth.firstRun.setup.verifyingRocketChat') : t('auth.firstRun.setup.confirmAndContinue')}
                    {busy ? <Loader2 size={15} className="animate-spin" /> : <ArrowRight size={16} />}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      setConfig(null);
                      setError(null);
                    }}
                    className="rx-connect-link mt-2 w-full"
                  >
                    {t('auth.firstRun.setup.changeUrl')}
                  </button>
                </>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
