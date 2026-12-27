import { ArrowLeft, Bot, PanelLeft, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import '../agent/acpButlerWiring';
import '../agent/codexHostTools';
import { agentBackend } from '../agent/session';
import AcpWorkspaceSurface from '../components/AcpWorkspaceSurface';
import AppCloseSurvivalBridge from '../components/AppCloseSurvivalBridge';
import BotWakeupBridge from '../components/BotWakeupBridge';
import ButlerAssistantCenter from '../components/ButlerAssistantCenter';
import ButlerConversation from '../components/ButlerConversation';
import ChiefQuickActionBar from '../components/ChiefQuickActionBar';
import ButlerConversationBrief, { type ConversationWorkTarget } from '../components/ButlerConversationBrief';
import ButlerConversationHistory from '../components/ButlerConversationHistory';
import { beginButlerNavigation } from '../components/threadNavigation';
import ButlerGuideSurface from '../components/ButlerGuideSurface';
import ButlerPluginsPage from '../components/ButlerPluginsPage';
import ButlerRoutines from '../components/ButlerRoutines';
import ButlerTokenUsagePanel from '../components/ButlerTokenUsagePanel';
import HarnessSurface from '../components/HarnessSurface';
import KetchupConversationBanner from '../components/KetchupConversationBanner';
import KetchupHomeSurface from '../components/KetchupHomeSurface';
import NeedsYouDrawer, { useGlobalAttentionBridge } from '../components/NeedsYouDrawer';
import WorkKanbanBoard from '../components/WorkKanbanBoard';
import { useT } from '../i18n';
import { getAiRuntimeStartupResolution } from '../lib/aiRuntimeBootstrap';
import { useSharedAgent } from '../stores/sharedAgent';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useUI } from '../stores/ui';
import { useAuth } from '../stores/auth';
import { isButlerGuideCompleted, useButlerGuide } from '../stores/butlerGuide';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { subscribeButlerAccountSelection } from '../platform/butlerAccountReady';

function ManagedSurface({ children }: { children: ReactNode }) {
  const t = useT();
  const activeView = useUI((state) => state.butlerView);
  const butlerSidebarCollapsed = useUI((state) => state.butlerSidebarCollapsed);
  const toggleButlerSidebarCollapsed = useUI((state) => state.toggleButlerSidebarCollapsed);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  const closeNavigation = useCallback((): void => {
    setNavigationOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!navigationOpen) return;
    requestAnimationFrame(() => closeRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeNavigation();
      } else if (event.key === 'Tab') {
        const visible = [...(drawerRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary, a[href]') ?? [])].filter(el => el.getClientRects().length);
        if (event.shiftKey && document.activeElement === visible[0]) { event.preventDefault(); visible.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === visible.at(-1)) { event.preventDefault(); visible[0]?.focus(); }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [closeNavigation, navigationOpen]);

  return (
    <div className={`butler-surface-layout${activeView === 'acp-hub' ? ' is-executor-workspace' : ''}${activeView === 'kanban' ? ' is-work-board' : ''}${butlerSidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      {!butlerSidebarCollapsed ? <ButlerConversationHistory /> : null}
      <div className="butler-managed-surface">
        {butlerSidebarCollapsed && (activeView === 'routines' || activeView === 'plugins') ? (
            <button
              type="button"
              onClick={toggleButlerSidebarCollapsed}
              title={t('butler.sidebar.expandTitle')}
              aria-label={t('butler.sidebar.expandAria')}
              className="hidden lg:flex absolute left-3 top-2.5 z-20 h-7 w-7 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
            >
              <PanelLeft size={16} />
            </button>
          ) : null}
          <div className={activeView === 'kanban' ? 'butler-board-switcher' : undefined}>
          {activeView === 'kanban' && <button type="button" onClick={() => useUI.getState().setButlerView('conversation')} className="butler-board-return">
            <ArrowLeft size={15} aria-hidden="true" />{t('butler.page.backToButler')}
          </button>}
          <button
            ref={triggerRef}
            type="button"
            aria-label={t('butler.page.openTaskListAria')}
            aria-expanded={navigationOpen}
            onClick={() => setNavigationOpen(true)}
            className="butler-surface-mobile-nav"
          >
            <PanelLeft size={16} aria-hidden="true" />
            <span className={activeView === 'ketchup' ? 'max-sm:sr-only' : undefined}>{t('butler.page.taskList')}</span>
          </button>
          </div>
          {children}
        </div>
        {navigationOpen ? (
          <div className="butler-conversation-mobile-drawer">
            <button
              type="button"
              tabIndex={-1}
              aria-label={t('butler.page.closeTaskListAria')}
              className="butler-conversation-mobile-backdrop"
              onClick={closeNavigation}
            />
            <div ref={drawerRef} role="dialog" aria-modal="true" aria-label={t('butler.page.taskList')} className="butler-conversation-mobile-panel">
              <button
                ref={closeRef}
                type="button"
                aria-label={t('butler.page.closeTaskListAria')}
                className="butler-conversation-mobile-close"
                onClick={closeNavigation}
              >
                <X size={17} aria-hidden="true" />
              </button>
            <div className="h-full">
              <ButlerConversationHistory onNavigate={closeNavigation} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AiProbingSurface() {
  const t = useT();
  return (
    <section className="flex h-full items-center justify-center bg-surface" aria-label={t('butler.page.generalChatAria')}>
      <div className="max-w-sm rounded-xl border border-line bg-surface-3 p-6 text-center">
        <div className="text-sm font-medium text-ink">{t('butler.page.probingTitle')}</div>
        <p className="mt-2 text-xs leading-5 text-ink-3">{t('butler.page.probingDetail')}</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => useUI.getState().setButlerView('kanban')}
            className="h-8 rounded-md border border-line bg-surface-2 px-3 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
          >
            {t('butler.page.openBoard')}
          </button>
        </div>
      </div>
    </section>
  );
}

function AiDisabledSurface() {
  const t = useT();
  const startupResolution = getAiRuntimeStartupResolution();
  const unavailableSelection = startupResolution.source === 'explicit-unavailable'
    ? startupResolution.configured
    : undefined;
  return (
    <section className="flex min-h-0 flex-1 overflow-y-auto bg-surface-3 px-5 py-12" aria-label={t('butler.page.generalChatAria')}>
      <div className="m-auto max-w-sm text-center">
        <Bot size={36} strokeWidth={1.5} className="mx-auto mb-4 text-ink-2" aria-hidden="true" />
        <h2 className="text-lg font-semibold text-ink">
          {unavailableSelection ? t('butler.page.engineUnavailableTitle') : t('butler.page.engineDisabledTitle')}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">
          {unavailableSelection
            ? `${t('butler.page.engineUnavailableDetail')}${startupResolution.reason ? ` ${startupResolution.reason}` : ''}`
            : t('butler.page.engineDisabledDetail')}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <button type="button" onClick={() => useUI.getState().setModule('settings')}
            className="h-9 rounded-lg bg-(--action-bg) px-4 text-sm font-medium text-(color:--action-fg) transition hover:bg-(--action-hover)">
            {t('butler.page.configureInSettings')}
          </button>
          <button type="button" onClick={() => useUI.getState().setButlerView('kanban')}
            className="h-9 rounded-lg border border-line px-4 text-sm text-ink-2 transition hover:bg-fill-hover hover:text-ink">
            {t('butler.page.openBoard')}
          </button>
        </div>
      </div>
    </section>
  );
}

/** 固定展示单一原生会话面；provider 只决定具体执行引擎。 */
export default function ButlerPage() {
  const t = useT();
  useGlobalAttentionBridge();
  const activeView = useUI((state) => state.butlerView);
  const scope = useAuth(() => resolveButlerAccountScope());
  const guideScope = useButlerGuide((state) => state.accountScope);
  const guideCompletedState = useButlerGuide((state) => state.record.completed);
  const hydrateGuide = useButlerGuide((state) => state.hydrate);
  const autoOpenedGuideScopeRef = useRef<string | null>(null);
  const guideCompleted = guideScope === scope ? guideCompletedState : isButlerGuideCompleted(scope);
  const localMode = useAuth((state) => state.localMode);
  const shouldAutoOpenGuide = !localMode && activeView === 'ketchup' && !guideCompleted && autoOpenedGuideScopeRef.current !== scope;
  useEffect(() => {
    hydrateGuide(scope);
  }, [hydrateGuide, scope]);
  useEffect(() => {
    if (!shouldAutoOpenGuide) return;
    autoOpenedGuideScopeRef.current = scope;
    useUI.getState().setButlerView('guide');
  }, [scope, shouldAutoOpenGuide]);
  const [initialWork, setInitialWork] = useState<(ConversationWorkTarget & { scope: string }) | null>(null);
  useEffect(() => { if (activeView !== 'kanban') setInitialWork(null); }, [activeView]);
  useEffect(() => subscribeButlerAccountSelection(() => setInitialWork(null)), []);
  const workBrief = <ButlerConversationBrief onOpen={work => {
    if (scope !== resolveButlerAccountScope()) return;
    setInitialWork({ ...work, scope });
    useUI.getState().setButlerView('kanban');
  }} />;
  const aiRuntimeProvider = useUI((state) => state.aiRuntimeProvider);
  const aiRuntimeProbing = useUI((state) => state.aiRuntimeProbing);
  const selectedHostedSessionKey = useUI((state) => state.selectedHostedSessionKey);
  const hostedSessionsByKey = useSharedAgent((state) => state.sessions);
  const setWorkspaceRoot = useCodexWorkspace((state) => state.setWorkspaceRoot);
  const connect = useCodexWorkspace((state) => state.connect);
  const resumeThread = useCodexWorkspace((state) => state.resumeThread);
  const piRuntime = aiRuntimeProvider === 'pi';
  const nativeButlerRuntime = piRuntime;
  const hosted = selectedHostedSessionKey ? hostedSessionsByKey[selectedHostedSessionKey] : undefined;
  const hostedRoot = hosted?.workspaceRoots[0];
  const hostedThread = hosted && agentBackend(hosted) === 'codex' ? hosted.codexThreadId : undefined;

  useEffect(() => {
    if (!nativeButlerRuntime || activeView !== 'conversation' || !selectedHostedSessionKey) return;
    if (!hostedRoot || !hostedThread || useUI.getState().selectedHostedSessionKey !== selectedHostedSessionKey) return;
    const current = beginButlerNavigation();
    let cancelled = false;
    void (async () => {
      await setWorkspaceRoot(hostedRoot);
      if (cancelled || !current(hostedRoot)) return;
      await connect({ refreshThreads: false });
      if (cancelled || !current(hostedRoot)) return;
      await resumeThread(hostedThread, { workspaceRoot: hostedRoot, background: false });
    })().catch(() => {
      if (!cancelled && current()) useUI.getState().setSelectedHostedSessionKey(null);
    });
    return () => { cancelled = true; };
  }, [scope, activeView, nativeButlerRuntime, connect, hostedRoot, hostedThread, resumeThread, selectedHostedSessionKey, setWorkspaceRoot]);

  return (
    <div className="butler-workspace">
      <main className="butler-workspace-stage min-h-0 min-w-0 flex-1 overflow-hidden">
        {activeView === 'kanban' ? (
          <ManagedSurface><WorkKanbanBoard defaultViewMode="list" initialWork={initialWork?.scope === scope ? initialWork : null} /></ManagedSurface>
        ) : activeView === 'guide' || shouldAutoOpenGuide ? (
          <ManagedSurface><ButlerGuideSurface accountScope={scope} /></ManagedSurface>
        ) : activeView === 'ketchup' ? (
          <ManagedSurface><KetchupHomeSurface accountScope={scope} /></ManagedSurface>
        ) : activeView === 'harness' ? (
          <ManagedSurface><HarnessSurface accountScope={scope} /></ManagedSurface>
        ) : activeView === 'token-usage' ? (
          <ManagedSurface><ButlerTokenUsagePanel /></ManagedSurface>
        ) : activeView === 'assistant' ? (
          <ManagedSurface><ButlerAssistantCenter /></ManagedSurface>
        ) : activeView === 'acp-hub' ? (
          <ManagedSurface><AcpWorkspaceSurface /></ManagedSurface>
        ) : piRuntime && activeView === 'routines' ? (
          <ManagedSurface><ButlerRoutines /></ManagedSurface>
        ) : piRuntime && activeView === 'plugins' ? (
          <ManagedSurface><ButlerPluginsPage /></ManagedSurface>
        ) : aiRuntimeProbing ? (
          <ManagedSurface>{workBrief}<AiProbingSurface /></ManagedSurface>
        ) : aiRuntimeProvider === 'none' ? (
          <ManagedSurface>
            {workBrief}
            <KetchupConversationBanner accountScope={scope} />
            <AiDisabledSurface />
          </ManagedSurface>
        ) : (
          <section aria-label={t('butler.page.tasksAria')} className="butler-task-surface">
            <div className="butler-task-content flex min-h-0 flex-col">
              <ChiefQuickActionBar onTrigger={(prompt) => void useCodexWorkspace.getState().send(prompt)} />
              <div className="min-h-0 flex-1 overflow-hidden">
                <ButlerConversation embedded workBrief={workBrief} />
              </div>
            </div>
          </section>
        )}
      </main>
      <NeedsYouDrawer />
      <AppCloseSurvivalBridge />
      <BotWakeupBridge accountScope={scope} />
    </div>
  );
}
