import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BUILTIN_BUTLER_BOT_ID, visibleButlerPrompt } from '../lib/botProfiles';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Cpu,
  FolderOpen,
  GitCompare,
  History,
  Loader2,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
} from 'lucide-react';
import {
  matchesDiscoveredWorkSession,
  promoteWorkSessionToCard,
  syncLiveSessionsIntoLedger,
} from '../agent/superAgentBridge';
import { buildWorkflowExecutionReport } from '../agent/workflowReport';
import { getServerBase, isTauriRuntime } from '../lib/client';
import { renderMarkdownDoc } from '../lib/markdown';
import { useStickToBottom } from '../lib/stickToBottom';
import {
  listWorkspaceFiles,
  type AcpAgentPreset,
  type DiscoveredLocalSession,
  type WorkCardAutonomyMode,
} from '../platform/desktopCommands';
import { openDesktopDialog } from '../platform/desktopDialog';
import {
  ACP_PRESET_TEMPLATES,
  type AcpManagedSessionState,
  useAcpAgents,
} from '../stores/acpAgents';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import { applyComposerReplacement, detectComposerTrigger, type ActiveComposerToken } from '../lib/composerCommands';
import AcpExecutorManagerDrawer, {
  basenameOfPath,
  formatSessionTime,
  providerDisplayLabel,
  resolveTransportKind,
} from './AcpExecutorManagerDrawer';
import AcpTaskDetailsDrawer from './AcpTaskDetailsDrawer';
import { ButlerComposerFilePopover } from './ButlerComposerPopovers';
import ButlerSplitStage from './ButlerSplitStage';
import ButlerTerminalDrawer, { type ButlerTerminalHandoffState, type PtyCommandSpec } from './ButlerTerminalDrawer';
import { findLeafByPaneKind, type PaneKind } from '../lib/splitLayout';
import { useSplitWorkbench } from '../stores/splitWorkbench';
import { ExternalContinuationBanner, ExternalOpenMenu } from './ExternalContinuationBar';
import ShareToRoomButton from './ShareToRoomButton';
import PullAiToChatButton from './PullAiToChatButton';
import WorkDiffDrawer from './WorkDiffDrawer';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useBotProfiles } from '../stores/botProfiles';
import { useChiefIdentity } from './useChiefIdentity';
import PartnerAvatar from './PartnerAvatar';
import { useAgentComposerDraft, useAgentComposerDrafts, type AgentComposerRequest } from '../stores/agentComposerDrafts';
import AgentComposerFeedback from './AgentComposerFeedback';
import LocalVoiceControls from './LocalVoiceControls';
import { t as rawT, useI18n } from '../i18n';

function statusBadgeMeta(
  status: AcpManagedSessionState['status'],
  tFn: typeof rawT = rawT,
): {
  label: string;
  dotClass: string;
  className: string;
} {
  switch (status) {
    case 'running':
      return {
        label: tFn('agent.acpSurface.status.running'),
        dotClass: 'bg-primary animate-pulse',
        className: 'border-primary/30 bg-primary/10 text-primary',
      };
    case 'waiting_approval':
      return {
        label: tFn('agent.acpSurface.status.waitingApproval'),
        dotClass: 'bg-amber-500 animate-pulse',
        className: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'ready':
      return {
        label: tFn('agent.acpSurface.status.ready'),
        dotClass: 'bg-emerald-500',
        className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'connecting':
      return {
        label: tFn('agent.acpSurface.status.connecting'),
        dotClass: 'bg-ink-3',
        className: 'border-line bg-surface-2 text-ink-2',
      };
    case 'error':
      return {
        label: tFn('agent.acpSurface.status.error'),
        dotClass: 'bg-rose-500',
        className: 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300',
      };
    case 'stopped':
    default:
      return {
        label: tFn('agent.acpSurface.status.stopped'),
        dotClass: 'bg-ink-4',
        className: 'border-line bg-surface-2 text-ink-3',
      };
  }
}

export default function AcpWorkspaceSurface() {
  const { t, locale } = useI18n();
  const agents = useAcpAgents((s) => s.agents);
  const discovered = useAcpAgents((s) => s.discovered);
  const localSessions = useAcpAgents((s) => s.localSessions);
  const sessionsMap = useAcpAgents((s) => s.sessions);
  const activeSessionKey = useAcpAgents((s) => s.activeSessionKey);
  const loading = useAcpAgents((s) => s.loading);
  const discoveringLocalSessions = useAcpAgents((s) => s.discoveringLocalSessions);
  const lastError = useAcpAgents((s) => s.lastError);
  const expiredPermissions = useAcpAgents((s) => s.expiredPermissions);

  const hydrate = useAcpAgents((s) => s.hydrate);
  const discoverLocalSessions = useAcpAgents((s) => s.discoverLocalSessions);
  const adoptAllDiscoveredAgents = useAcpAgents((s) => s.adoptAllDiscoveredAgents);
  const startSession = useAcpAgents((s) => s.startSession);
  const loadSession = useAcpAgents((s) => s.loadSession);
  const resumeLocalSession = useAcpAgents((s) => s.resumeLocalSession);
  const sendPrompt = useAcpAgents((s) => s.sendPrompt);
  const cancelTurn = useAcpAgents((s) => s.cancelTurn);
  const setMode = useAcpAgents((s) => s.setMode);
  const setModel = useAcpAgents((s) => s.setModel);
  const enqueuePrompt = useAcpAgents((s) => s.enqueuePrompt);
  const removeQueuedPrompt = useAcpAgents((s) => s.removeQueuedPrompt);
  const resolvePermission = useAcpAgents((s) => s.resolvePermission);
  const stopSession = useAcpAgents((s) => s.stopSession);
  const setActiveSession = useAcpAgents((s) => s.setActiveSession);

  const currentWorkspaceRoot = useCodexWorkspace((s) => s.workspaceRoot);
  const workspaceRoots = useCodexWorkspace((s) => s.workspaceRoots);
  const cards = useWorkLedger((s) => s.cards);
  const workSessions = useWorkLedger((s) => s.sessions);
  const workEvidences = useWorkLedger((s) => s.evidences);
  const workLinks = useWorkLedger((s) => s.links);

  const selectedAcpAgentId = useUI((s) => s.selectedAcpAgentId);
  const setSelectedAcpAgentId = useUI((s) => s.setSelectedAcpAgentId);
  const setButlerView = useUI((s) => s.setButlerView);
  const butlerSidebarCollapsed = useUI((s) => s.butlerSidebarCollapsed);
  const toggleButlerSidebarCollapsed = useUI((s) => s.toggleButlerSidebarCollapsed);

  const externalLocalSessions = useMemo(
    () => localSessions.filter((s) => s.provider !== 'pi'),
    [localSessions],
  );
  const [historyProviderFilter, setHistoryProviderFilter] = useState<
    'all' | 'antigravity' | 'codex' | 'claude'
  >('all');
  const [resumingLocalId, setResumingLocalId] = useState<string | null>(null);

  const filteredExternalSessions = useMemo(() => {
    if (historyProviderFilter === 'all') return externalLocalSessions;
    return externalLocalSessions.filter((s) => s.provider === historyProviderFilter);
  }, [externalLocalSessions, historyProviderFilter]);

  const sessions = useMemo(
    () =>
      Object.values(sessionsMap).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    [sessionsMap],
  );

  const activeSession = useMemo(
    () => (activeSessionKey ? sessionsMap[activeSessionKey] || null : null),
    [activeSessionKey, sessionsMap],
  );
  const botScope = useAuth(() => resolveButlerAccountScope());
  const chief = useChiefIdentity(botScope);
  const isChief = useBotProfiles(s => s.accountScope === botScope && !!activeSession
    && (!activeSession.accountScope || activeSession.accountScope === botScope)
    && s.bots.some(bot => bot.id === BUILTIN_BUTLER_BOT_ID && bot.engineKind === 'acp'
      && bot.activeAcpSessionKey === activeSession.sessionKey));

  const unadoptedCount = useMemo(
    () => discovered.filter((cand) => !cand.alreadyRegistered).length,
    [discovered],
  );

  const [auxiliaryPanel, setAuxiliaryPanel] = useState<'executors' | 'details' | 'diff' | null>(null);
  const [presetRequest, setPresetRequest] = useState<{ preset: AcpAgentPreset; seq: number } | null>(null);
  const auxiliaryPanelRef = useRef<HTMLElement>(null);
  const userId = useAuth((state) => state.user?._id ?? 'local-user');
  const composerTarget = {
    kind: 'acp' as const,
    scope: `${getServerBase() || 'same-origin'}:${userId}`,
    workspaceRoot: activeSession?.workspaceRoot ?? '',
    recipientId: activeSession?.sessionKey ?? null,
  };
  const { key: composerKey, draft } = useAgentComposerDraft(composerTarget);
  const { scrollRef: transcriptRef, onScroll: onTranscriptScroll, stickToBottom } = useStickToBottom([
    activeSession?.messages, activeSession?.streamingText, activeSession?.streamingThought,
    activeSession?.pendingPermissions,
  ], composerKey);
  const composerText = draft.text;
  const setComposerText = useCallback((value: string | ((previous: string) => string)) => {
    const store = useAgentComposerDrafts.getState();
    store.edit(composerKey, { text: typeof value === 'function' ? value(store.drafts[composerKey]?.text ?? '') : value });
  }, [composerKey]);
  const [injectMemory, setInjectMemory] = useState(true);
  const sending = Boolean(draft.pending);
  const connectionReady = Boolean(activeSession?.acpSessionId)
    && activeSession?.connectionReady !== false
    && activeSession?.status !== 'connecting'
    && activeSession?.status !== 'stopped';
  const [launching, setLaunching] = useState(false);
  const [adoptingAll, setAdoptingAll] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [thoughtExpanded, setThoughtExpanded] = useState(true);
  const [acpTerminalOpen, setAcpTerminalOpen] = useState(false);
  const [acpPtyCommandSpec, setAcpPtyCommandSpec] = useState<PtyCommandSpec | null>(null);
  const [acpExternalLocked, setAcpExternalLocked] = useState(false);
  const acpTerminalHandoffRef = useRef<ButlerTerminalHandoffState | null>(null);
  const splitDockMode = useSplitWorkbench((s) => s.activeDockMode);
  const setSplitDockMode = useSplitWorkbench((s) => s.setActiveDockMode);
  const splitKey = activeSession ? `acp:${activeSession.sessionKey}` : 'acp:__default__';
  const acpHasWs = Boolean(activeSession?.workspaceRoot?.trim()) && isTauriRuntime();
  const acpTerminalDocked = acpTerminalOpen && acpHasWs && splitDockMode === 'split';
  const acpDiffDocked = auxiliaryPanel === 'diff' && acpHasWs && splitDockMode === 'split';
  const acpSplitActive = acpTerminalDocked || acpDiffDocked;
  const closeAcpSplitKind = useCallback((kind: 'terminal' | 'diff') => {
    const existing = findLeafByPaneKind(useSplitWorkbench.getState().getLayout(splitKey), kind)?.tabs.find((tab) => tab.kind === kind);
    if (existing) useSplitWorkbench.getState().closePane(splitKey, existing.id);
  }, [splitKey]);
  const toggleAcpDock = useCallback((kind: 'terminal' | 'diff', nextMode: 'overlay' | 'split') => {
    if (acpTerminalOpen) acpTerminalHandoffRef.current = { tabs: [], activeTabId: null, handledCommandId: acpPtyCommandSpec?.id ?? null };
    if (nextMode === 'overlay') { setSplitDockMode('overlay'); return; }
    const store = useSplitWorkbench.getState();
    const termTab = { id: 'tab-terminal', kind: 'terminal' as const, title: t('agent.splitWorkbench.pane.terminal'), closable: true };
    const diffTab = { id: 'tab-diff', kind: 'diff' as const, title: t('agent.splitWorkbench.pane.diff'), closable: true };
    if (kind === 'diff') {
      if (acpTerminalOpen && acpHasWs) store.dockPane(splitKey, termTab);
      store.dockPane(splitKey, diffTab);
      if (!acpTerminalOpen || !acpHasWs) closeAcpSplitKind('terminal');
    } else {
      if (auxiliaryPanel === 'diff' && acpHasWs) store.dockPane(splitKey, diffTab);
      store.dockPane(splitKey, termTab);
      if (auxiliaryPanel !== 'diff' || !acpHasWs) closeAcpSplitKind('diff');
    }
  }, [acpHasWs, acpPtyCommandSpec?.id, acpTerminalOpen, auxiliaryPanel, closeAcpSplitKind, setSplitDockMode, splitKey, t]);
  const closeAcpTerminal = useCallback(() => { acpTerminalHandoffRef.current = null; setAcpTerminalOpen(false); closeAcpSplitKind('terminal'); }, [closeAcpSplitKind]);
  const closeAcpDiff = useCallback(() => { setAuxiliaryPanel((p) => (p === 'diff' ? null : p)); closeAcpSplitKind('diff'); }, [closeAcpSplitKind]);
  const handleCloseAcpSplitTab = useCallback((tabId: string, kind: PaneKind) => {
    useSplitWorkbench.getState().closePane(splitKey, tabId);
    if (kind === 'diff') setAuxiliaryPanel((p) => (p === 'diff' ? null : p));
    else if (kind === 'terminal') { acpTerminalHandoffRef.current = null; setAcpTerminalOpen(false); }
  }, [splitKey]);
  useEffect(() => {
    if (!acpSplitActive) return;
    const store = useSplitWorkbench.getState();
    if (acpTerminalDocked && !findLeafByPaneKind(store.getLayout(splitKey), 'terminal')) {
      store.dockPane(splitKey, { id: 'tab-terminal', kind: 'terminal', title: t('agent.splitWorkbench.pane.terminal'), closable: true });
    }
    if (acpDiffDocked && !findLeafByPaneKind(useSplitWorkbench.getState().getLayout(splitKey), 'diff')) {
      store.dockPane(splitKey, { id: 'tab-diff', kind: 'diff', title: t('agent.splitWorkbench.pane.diff'), closable: true });
    }
    if (!acpTerminalDocked) closeAcpSplitKind('terminal');
    if (!acpDiffDocked) closeAcpSplitKind('diff');
  }, [acpDiffDocked, acpSplitActive, acpTerminalDocked, closeAcpSplitKind, splitKey, t]);
  const acpTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [acpFileToken, setAcpFileToken] = useState<ActiveComposerToken | null>(null);
  const [acpFiles, setAcpFiles] = useState<string[]>([]);
  const [acpFilesLoading, setAcpFilesLoading] = useState(false);
  const [acpFileIdx, setAcpFileIdx] = useState(0);

  useEffect(() => {
    const wsRoot = activeSession?.workspaceRoot?.trim();
    if (!acpFileToken || !isTauriRuntime() || !wsRoot) {
      setAcpFiles([]);
      return;
    }
    let cancelled = false;
    setAcpFilesLoading(true);
    void listWorkspaceFiles(wsRoot, acpFileToken.query, 40)
      .then((list) => {
        if (!cancelled) {
          setAcpFiles(list);
          setAcpFileIdx(0);
        }
      })
      .catch(() => {
        if (!cancelled) setAcpFiles([]);
      })
      .finally(() => {
        if (!cancelled) setAcpFilesLoading(false);
      });
    return () => { cancelled = true; };
  }, [acpFileToken, activeSession?.workspaceRoot]);

  const applyAcpFileSelection = (filePath: string) => {
    if (!acpFileToken) return;
    const { nextText, nextCursor } = applyComposerReplacement(composerText, acpFileToken, `@${filePath}`);
    setComposerText(nextText);
    setAcpFileToken(null);
    requestAnimationFrame(() => {
      acpTextareaRef.current?.focus();
      acpTextareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  // Launch studio state
  const [launchAgentId, setLaunchAgentId] = useState<string>('');
  const [workspaceRoot, setWorkspaceRoot] = useState<string>(
    currentWorkspaceRoot || workspaceRoots[0] || '',
  );
  const [autonomyMode, setAutonomyMode] = useState<WorkCardAutonomyMode>('confirm');
  const [linkedTodoId, setLinkedTodoId] = useState<string>('');
  const [resumeSessionId, setResumeSessionId] = useState<string>('');
  const [showResumeInput, setShowResumeInput] = useState(false);

  useEffect(() => {
    if (!auxiliaryPanel || acpDiffDocked) return;
    const previousFocus = document.activeElement;
    const panel = auxiliaryPanelRef.current;
    panel?.querySelector<HTMLElement>('[data-panel-close]')?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setAuxiliaryPanel(null);
      } else if (event.key === 'Tab' && panel) {
        const controls = Array.from(panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]',
        )).filter((element) => element.getClientRects().length > 0);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [acpDiffDocked, auxiliaryPanel]);

  useEffect(() => {
    if (auxiliaryPanel === 'details' && !activeSession) setAuxiliaryPanel(null);
    if (auxiliaryPanel !== 'executors') setPresetRequest(null);
  }, [activeSession, auxiliaryPanel]);

  useEffect(() => {
    void hydrate();
    void discoverLocalSessions();
  }, [discoverLocalSessions, hydrate]);

  useEffect(() => {
    if (!workspaceRoot && (currentWorkspaceRoot || workspaceRoots[0])) {
      setWorkspaceRoot(currentWorkspaceRoot || workspaceRoots[0] || '');
    }
  }, [currentWorkspaceRoot, workspaceRoot, workspaceRoots]);

  useEffect(() => {
    if (selectedAcpAgentId && agents.some((a) => a.id === selectedAcpAgentId)) {
      setLaunchAgentId(selectedAcpAgentId);
      return;
    }
    if (!launchAgentId || !agents.some((a) => a.id === launchAgentId)) {
      const firstEnabled = agents.find((a) => a.enabled) || agents[0];
      if (firstEnabled) {
        setLaunchAgentId(firstEnabled.id);
      }
    }
  }, [agents, launchAgentId, selectedAcpAgentId]);

  const handleSelectAgent = useCallback((agentId: string) => {
    setLaunchAgentId(agentId);
    setSelectedAcpAgentId(agentId);
  }, [setSelectedAcpAgentId]);

  const applyPresetTemplate = useCallback((preset: AcpAgentPreset) => {
    setPresetRequest({ preset, seq: Date.now() });
    setAuxiliaryPanel('executors');
  }, []);

  const handleAdoptAll = useCallback(async () => {
    setAdoptingAll(true);
    setActionNotice(null);
    try {
      const added = await adoptAllDiscoveredAgents();
      if (added.length > 0) {
        setLaunchAgentId(added[0].id);
        setSelectedAcpAgentId(added[0].id);
        toast.success(t('agent.acpSurface.toast.adoptedAllCount', { count: added.length }));
      } else {
        toast.info(t('agent.acpSurface.toast.allAlreadyAdopted'));
      }
    } catch (err) {
      setActionNotice(
        t('agent.acpSurface.notice.batchAdoptFailed', { error: err instanceof Error ? err.message : String(err) }),
      );
    } finally {
      setAdoptingAll(false);
    }
  }, [adoptAllDiscoveredAgents, setSelectedAcpAgentId, t]);

  const handleResumeDiscoveredSession = useCallback(
    async (item: DiscoveredLocalSession, handoffConfirmed = false) => {
      setResumingLocalId(item.nativeSessionId);
      setActionNotice(null);
      try {
        await resumeLocalSession({
          provider: item.provider,
          preset: item.preset,
          nativeSessionId: item.nativeSessionId,
          title: item.title,
          workspaceRoot: item.workspaceRoot,
          sourcePath: item.sourcePath,
          sourceScope: item.sourceScope,
          executionProfileId: item.executionProfileId,
          handoffConfirmed,
        });
        setAuxiliaryPanel(null);
      } catch (err) {
        setActionNotice(
          t('agent.acpSurface.notice.resumeLocalFailed', { error: err instanceof Error ? err.message : String(err) }),
        );
      } finally {
        setResumingLocalId(null);
      }
    },
    [resumeLocalSession, t],
  );

  const handlePromoteDiscoveredSession = useCallback(async (item: DiscoveredLocalSession) => {
    setResumingLocalId(item.nativeSessionId);
    setActionNotice(null);
    try {
      await syncLiveSessionsIntoLedger({ autoPromoteRecent: false });
      const target = useWorkLedger
        .getState()
        .sessions.find((s) => matchesDiscoveredWorkSession(s, item));
      if (!target) {
        throw new Error(t('agent.acpSurface.error.cannotWriteLedger'));
      }
      const created = await promoteWorkSessionToCard(target);
      toast.success(t('agent.acpSurface.toast.promotedToBoard', { title: created.title }));
    } catch (err) {
      setActionNotice(
        t('agent.acpSurface.notice.promoteFailed', { error: err instanceof Error ? err.message : String(err) }),
      );
    } finally {
      setResumingLocalId(null);
    }
  }, [t]);

  const handlePickWorkspace = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const picked = await openDesktopDialog({
      directory: true,
      multiple: false,
      title: t('agent.acpSurface.pickWorkspaceTitle'),
    });
    if (typeof picked === 'string' && picked.trim()) {
      setWorkspaceRoot(picked.trim());
    }
  }, [t]);

  const handleLaunchSession = useCallback(async () => {
    const targetAgentId = launchAgentId || agents[0]?.id;
    const root = workspaceRoot.trim() || currentWorkspaceRoot || workspaceRoots[0] || '.';
    if (!targetAgentId) {
      setActionNotice(t('agent.acpSurface.notice.selectExecutorFirst'));
      return;
    }
    setLaunching(true);
    setActionNotice(null);
    try {
      const linkedCard = cards.find((c) => c.id === linkedTodoId);
      if (showResumeInput && resumeSessionId.trim()) {
        await loadSession({
          agentId: targetAgentId,
          sessionId: resumeSessionId.trim(),
          workspaceRoot: root,
          linkedTodoId: linkedTodoId || null,
          autonomyMode,
          title: linkedCard?.title || undefined,
        });
      } else {
        await startSession({
          agentId: targetAgentId,
          workspaceRoot: root,
          linkedTodoId: linkedTodoId || null,
          autonomyMode,
          title: linkedCard?.title || undefined,
        });
      }
      setAuxiliaryPanel(null);
    } catch (err) {
      setActionNotice(
        t('agent.acpSurface.notice.launchFailed', { error: err instanceof Error ? err.message : String(err) }),
      );
    } finally {
      setLaunching(false);
    }
  }, [
    agents,
    autonomyMode,
    cards,
    currentWorkspaceRoot,
    launchAgentId,
    linkedTodoId,
    loadSession,
    resumeSessionId,
    showResumeInput,
    startSession,
    t,
    workspaceRoot,
    workspaceRoots,
  ]);

  const dispatchRequest = async (request: AgentComposerRequest) => {
    let submitted = false;
    stickToBottom.current = true;
    try {
      if (`${getServerBase() || 'same-origin'}:${useAuth.getState().user?._id ?? 'local-user'}` !== request.target.scope) {
        throw new Error(t('agent.codexWorkspace.accountSwitchedSend'));
      }
      const session = useAcpAgents.getState().sessions[request.target.recipientId ?? ''];
      if (!session || !session.acpSessionId || session.connectionReady === false || session.workspaceRoot !== request.target.workspaceRoot || session.status === 'connecting' || session.status === 'stopped') {
        throw new Error(t('agent.codexWorkspace.sessionOrWorkspaceUnavailable'));
      }
      submitted = true;
      await sendPrompt(session.sessionKey, request.text, { ...request.options, privateChat: true });
      useAgentComposerDrafts.getState().finish(composerKey, request.id);
    } catch (err) {
      useAgentComposerDrafts.getState().finish(composerKey, request.id, err, submitted);
    }
  };

  const handleSendPrompt = async () => {
    if (!activeSession || !connectionReady || acpExternalLocked) return;
    const request = useAgentComposerDrafts.getState().begin(composerTarget, {
      injectMemory, steer: activeSession.status === 'running',
    });
    if (request) await dispatchRequest(request);
  };

  const retryRequest = (failed: AgentComposerRequest) => {
    const request = useAgentComposerDrafts.getState().begin(composerTarget, undefined, undefined, failed.id);
    if (request) void dispatchRequest(request);
  };

  const linkedCard = useMemo(
    () =>
      activeSession?.linkedTodoId
        ? cards.find((c) => c.id === activeSession.linkedTodoId) || null
        : null,
    [activeSession?.linkedTodoId, cards],
  );

  const workflowReport = useMemo(() => {
    if (!activeSession && !linkedCard) return null;
    const cardId = linkedCard?.id;
    return buildWorkflowExecutionReport({
      card: linkedCard || undefined,
      acpSession: activeSession || undefined,
      sessions: cardId ? workSessions.filter((s) => s.todoId === cardId) : [],
      evidences: cardId ? workEvidences.filter((e) => e.todoId === cardId) : [],
      links: cardId ? workLinks.filter((l) => l.todoId === cardId) : [],
    });
  }, [activeSession, linkedCard, workEvidences, workLinks, workSessions]);

  const activeStreamingDoc = useMemo(
    () => (activeSession?.streamingText ? renderMarkdownDoc(activeSession.streamingText) : null),
    [activeSession?.streamingText],
  );

  const renderAcpTerminal = (docked: boolean) => activeSession?.workspaceRoot?.trim() ? (
    <ButlerTerminalDrawer
      workspaceRoot={activeSession.workspaceRoot}
      open={acpTerminalOpen}
      docked={docked}
      handoffTabsRef={acpTerminalHandoffRef}
      onToggleDock={() => toggleAcpDock('terminal', docked ? 'overlay' : 'split')}
      initialCommand={acpPtyCommandSpec}
      onQuoteSelection={(selected) => {
        const block = '```\n' + selected + '\n```';
        setComposerText((prev) => (prev.trimEnd() ? `${prev.trimEnd()}\n\n${block}\n` : `${block}\n`));
        requestAnimationFrame(() => acpTextareaRef.current?.focus());
      }}
      onResumeInChat={(handoff) => {
        if (handoff.recentOutput.trim()) {
          const header = handoff.command
            ? `已从终端（${handoff.command}）切回 ACP 会话，以下是近期终端输出上下文：`
            : '已从内置终端切回 ACP 会话，以下是近期终端输出上下文：';
          const block = `${header}\n\`\`\`\n${handoff.recentOutput.trim()}\n\`\`\`\n`;
          setComposerText((prev) => (prev.trimEnd() ? `${prev.trimEnd()}\n\n${block}` : block));
        }
        requestAnimationFrame(() => acpTextareaRef.current?.focus());
      }}
      onClose={closeAcpTerminal}
    />
  ) : null;

  const renderAcpDiff = (docked: boolean) => activeSession?.workspaceRoot?.trim() ? (
    <WorkDiffDrawer
      workspaceRoot={activeSession.workspaceRoot}
      open
      docked={docked}
      onToggleDock={acpHasWs ? () => toggleAcpDock('diff', docked ? 'overlay' : 'split') : undefined}
      onClose={closeAcpDiff}
      onSendReviewToAgent={(promptText) => {
        setComposerText((prev) => (prev.trimEnd() ? `${prev.trimEnd()}\n\n${promptText}` : promptText));
        requestAnimationFrame(() => acpTextareaRef.current?.focus());
      }}
    />
  ) : null;

  return (
    <div className="rcx-acp-workspace flex h-full min-h-0 flex-col bg-surface-3 text-ink">
      <header className="rcx-acp-header rcx-glass-header flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-2.5">
        <div className="rcx-acp-heading flex min-w-0 items-center gap-2.5">
          {butlerSidebarCollapsed ? (
            <button
              type="button"
              onClick={toggleButlerSidebarCollapsed}
              title={t('agent.kanban.expandSidebarTitle')}
              aria-label={t('agent.kanban.expandSidebarAria')}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition hover:bg-fill-hover hover:text-ink active:scale-[0.96]"
            >
              <PanelLeft size={16} />
            </button>
          ) : null}
          <div className="min-w-0">
            <h1 className="break-words text-sm font-semibold leading-snug tracking-tight text-ink">
              {activeSession ? activeSession.title || activeSession.agentName : t('agent.acpSurface.header.fallbackTitle')}
            </h1>
            {activeSession ? (
              <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                <span className={`inline-flex items-center gap-1.5 ${statusBadgeMeta(activeSession.status, t).className} rounded-full border px-2 py-0.5 text-2xs font-medium`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${statusBadgeMeta(activeSession.status, t).dotClass}`} />
                  {statusBadgeMeta(activeSession.status, t).label}
                </span>
                {isChief && <span className="inline-flex items-center gap-1"><PartnerAvatar {...chief} size={20} />{chief.name}</span>}
                <span className="font-medium text-ink-2">{activeSession.agentName}</span>
                <span className="truncate font-mono text-xs text-ink-3">{activeSession.workspaceRoot}</span>
              </div>
            ) : (
              <p className="mt-0.5 text-xs text-ink-3">{t('agent.acpSurface.header.subtitle')}</p>
            )}
          </div>
        </div>

        <div className="rcx-acp-header-actions flex items-center gap-1.5">
          {sessions.length > 0 ? (
            <select
              aria-label={t('agent.acpSurface.header.switchSessionAria')}
              value={activeSessionKey || ''}
              onChange={(event) => setActiveSession(event.target.value || null)}
              className="h-8 min-w-0 max-w-44 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink shadow-raise outline-none transition hover:border-line-hover focus:border-primary"
            >
              <option value="" disabled>{t('agent.acpSurface.header.selectSessionOption', { count: sessions.length })}</option>
              {sessions.map((session) => (
                <option key={session.sessionKey} value={session.sessionKey}>
                  {session.title || session.agentName} · {session.pendingPermissions.length > 0 ? t('agent.acpSurface.header.pendingApprovalCount', { count: session.pendingPermissions.length }) : statusBadgeMeta(session.status, t).label}
                </option>
              ))}
            </select>
          ) : null}
          {activeSession ? (
            <button
              type="button"
              onClick={() => setActiveSession(null)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98]"
            >
              <Plus size={13} />
              <span>{t('agent.acpSurface.header.newSessionBtn')}</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-expanded={auxiliaryPanel === 'executors'}
            aria-controls="acp-executor-management"
            onClick={() => setAuxiliaryPanel('executors')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98]"
          >
            <Cpu size={13} />
            <span>{t('agent.acpSurface.header.manageExecutorsBtn')}</span>
          </button>
          {activeSession && activeSession.workspaceRoot?.trim() && isTauriRuntime() ? (
            <>
              <div className="inline-flex items-center rounded-lg border border-line bg-surface-2/85 p-0.5">
                <button
                  type="button"
                  aria-expanded={acpTerminalOpen}
                  onClick={() => setAcpTerminalOpen((p) => !p)}
                  title={t('agent.terminal.buttonTitle')}
                  className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition active:scale-[0.97] ${
                    acpTerminalOpen
                      ? 'bg-surface-4 font-medium text-ink shadow-raise'
                      : 'text-ink-3 hover:text-ink'
                  }`}
                >
                  <Terminal size={13} aria-hidden="true" />
                  <span>{t('agent.terminal.buttonLabel')}</span>
                </button>
                <button
                  type="button"
                  aria-expanded={auxiliaryPanel === 'diff'}
                  onClick={() => setAuxiliaryPanel((p) => (p === 'diff' ? null : 'diff'))}
                  title={t('agent.diff.buttonTitle')}
                  className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition active:scale-[0.97] ${
                    auxiliaryPanel === 'diff'
                      ? 'bg-surface-4 font-medium text-ink shadow-raise'
                      : 'text-ink-3 hover:text-ink'
                  }`}
                >
                  <GitCompare size={13} aria-hidden="true" />
                  <span>{t('agent.diff.buttonLabel')}</span>
                </button>
              </div>
              <ExternalOpenMenu
                workspaceRoot={activeSession.workspaceRoot}
                provider={activeSession.preset}
                sessionId={activeSession.acpSessionId ?? activeSession.nativeSessionId ?? null}
                onOpenInPty={() => {
                  const sid = activeSession.nativeSessionId ?? activeSession.acpSessionId;
                  const preset = (activeSession.preset ?? '').toLowerCase();
                  if (sid && (preset.includes('claude') || preset.includes('codex') || preset === 'pi')) {
                    const cliBin = preset.includes('claude') ? 'claude' : preset === 'pi' ? 'pi' : 'codex';
                    const cliArgs = preset.includes('claude')
                      ? ['--resume', sid]
                      : preset === 'pi'
                        ? ['--session', sid]
                        : ['resume', sid];
                    setAcpPtyCommandSpec({
                      id: `acp-pty-${Date.now()}`,
                      label: activeSession.agentName,
                      command: cliBin,
                      args: cliArgs,
                    });
                  }
                  setAcpTerminalOpen(true);
                }}
              />
            </>
          ) : null}
          {activeSession ? (
            <>
              <ShareToRoomButton
                payload={{
                  kind: 'acp_session',
                  sessionKey: activeSession.sessionKey,
                  agentId: activeSession.agentId,
                  agentName: activeSession.agentName,
                  title: activeSession.title,
                  status: activeSession.status,
                  summary:
                    [...activeSession.messages].reverse().find((m) => m.role === 'assistant')?.text.slice(0, 240)
                    || activeSession.plan.map((p) => p.content).slice(0, 3).join(' · ')
                    || activeSession.title,
                  pendingApproval:
                    activeSession.pendingPermissions[0]?.toolCall.title
                    || activeSession.pendingPermissions[0]?.reason,
                  workspaceRoot: activeSession.workspaceRoot,
                }}
                bindableTarget={{
                  targetKind: 'acp_session',
                  targetId: activeSession.sessionKey,
                  label: `${activeSession.agentName}: ${activeSession.title}`,
                }}
              />
              <PullAiToChatButton
                source="acp_agent"
                agentKind="acp"
                agentId={activeSession.agentId}
                agentName={activeSession.agentName}
                acpSessionKey={activeSession.sessionKey}
                workspaceRoot={activeSession.workspaceRoot}
                summary={
                  [...activeSession.messages].reverse().find((m) => m.role === 'assistant')?.text.slice(0, 240)
                  || activeSession.title
                }
              />
            </>
          ) : null}
          {activeSession ? (
            <button
              type="button"
              aria-expanded={auxiliaryPanel === 'details'}
              aria-controls="acp-task-details"
              onClick={() => setAuxiliaryPanel('details')}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98]"
            >
              <PanelRight size={13} />
              <span>{t('agent.acpSurface.header.taskDetailsBtn')}</span>
            </button>
          ) : null}
          {activeSession && (activeSession.status === 'running' || activeSession.status === 'waiting_approval') ? (
            <button
              type="button"
              onClick={() => void cancelTurn(activeSession.sessionKey)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-700 transition hover:bg-amber-500/20 active:scale-[0.98] dark:text-amber-300"
            >
              <Square size={11} />
              <span>{t('agent.acpSurface.header.interruptBtn')}</span>
            </button>
          ) : null}
          {activeSession && activeSession.status !== 'stopped' ? (
            <button
              type="button"
              onClick={() => void stopSession(activeSession.sessionKey)}
              className="inline-flex h-8 items-center rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98]"
            >
              {t('agent.acpSurface.header.stopBtn')}
            </button>
          ) : null}
        </div>
      </header>

      {loading ? <div role="status" className="border-b border-line px-5 py-2 text-xs text-ink-2">{t('agent.acpSurface.loadingBanner')}</div> : null}
      {expiredPermissions.some((item) => item.accountScope === resolveButlerAccountScope()) ? (
        <div role="status" className="border-b border-warning/30 bg-warning/10 px-5 py-2 text-xs text-ink">
          {t('agent.acpSurface.expiredPermissionsBanner', { count: expiredPermissions.filter((item) => item.accountScope === resolveButlerAccountScope()).length })}
        </div>
      ) : null}
      {lastError || actionNotice ? (
        <div role={lastError ? 'alert' : 'status'} className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-amber-500/10 px-5 py-2 text-xs text-ink">
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
            <span>{lastError ? t('agent.acpSurface.errorBannerSuffix', { error: lastError }) : actionNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => { if (lastError) { void hydrate(); void discoverLocalSessions(); } else setActionNotice(null); }}
            className="text-xs font-medium text-ink-3 hover:text-ink"
          >
            {lastError ? t('agent.acpSurface.reloadBtn') : t('common.close')}
          </button>
        </div>
      ) : null}

      <div className="rcx-acp-stage min-h-0 flex-1">
        {auxiliaryPanel === 'executors' ? (
          <AcpExecutorManagerDrawer
            panelRef={auxiliaryPanelRef}
            launchAgentId={launchAgentId}
            externalLocalSessions={externalLocalSessions}
            unadoptedCount={unadoptedCount}
            adoptingAll={adoptingAll}
            resumingLocalId={resumingLocalId}
            presetRequest={presetRequest}
            onSelectAgent={handleSelectAgent}
            onAdoptAll={handleAdoptAll}
            onResumeDiscoveredSession={handleResumeDiscoveredSession}
            onActionNotice={setActionNotice}
            onClose={() => {
              setPresetRequest(null);
              setAuxiliaryPanel(null);
            }}
          />
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-3">
          {!activeSession ? (
            <div className="flex-1 overflow-y-auto px-5 py-7 md:px-8">
              <div className="mx-auto max-w-[760px] space-y-5">
                {/* 居中高工艺启动台 */}
                <section className="rcx-machined-card rounded-2xl border border-line bg-surface-4 p-6 shadow-card">
                  <div className="flex items-start gap-3.5 border-b border-line-soft pb-4">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-strong bg-surface-2 text-ink shadow-raise">
                      <Bot size={18} />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold tracking-tight text-ink">
                        {t('agent.acpSurface.launchpad.title')}
                      </h2>
                      <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                        {t('agent.acpSurface.launchpad.desc')}
                      </p>
                    </div>
                  </div>

                  <div className="mt-5 space-y-4 text-xs">
                    {/* 1. 选择目标客户端 */}
                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <label className="font-semibold text-ink-2">{t('agent.acpSurface.launchpad.targetClientLabel')}</label>
                        {unadoptedCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => void handleAdoptAll()}
                            className="font-medium text-primary hover:underline"
                          >
                            {t('agent.acpSurface.launchpad.adoptAllBannerBtn', { count: unadoptedCount })}
                          </button>
                        ) : null}
                      </div>
                      {agents.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {agents.map((agent) => {
                            const selected = launchAgentId === agent.id;
                            const transportKind = resolveTransportKind(agent.preset, agent.args);
                            const transport = t(transportKind === 'bridge' ? 'agent.acpPreset.transport.bridge' : 'agent.acpPreset.transport.native');
                            return (
                              <button
                                key={agent.id}
                                type="button"
                                onClick={() => {
                                  setLaunchAgentId(agent.id);
                                  setSelectedAcpAgentId(agent.id);
                                }}
                                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition active:scale-[0.98] ${
                                  selected
                                    ? 'border-line-strong bg-surface-4 font-semibold text-ink shadow-raise ring-1 ring-line-strong'
                                    : 'border-line bg-surface-2/80 text-ink-2 hover:border-line-hover hover:bg-surface-hover hover:text-ink'
                                }`}
                              >
                                <span>{agent.name}</span>
                                <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs font-normal text-ink-3">
                                  {transport}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-ink-3">
                          {t('agent.acpSurface.launchpad.noExecutorsEmpty')}
                        </div>
                      )}
                    </div>

                    {/* 2. 工作区目录 */}
                    <div>
                      <label className="mb-1.5 block font-semibold text-ink-2">
                        {t('agent.acpSurface.launchpad.workspaceRootLabel')}
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          value={workspaceRoot}
                          onChange={(e) => setWorkspaceRoot(e.target.value)}
                          placeholder={t('agent.acpSurface.launchpad.workspacePlaceholder')}
                          className="h-9 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3 font-mono text-xs text-ink outline-none transition hover:border-line-hover focus:border-primary"
                        />
                        {isTauriRuntime() ? (
                          <button
                            type="button"
                            onClick={() => void handlePickWorkspace()}
                            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-line bg-surface-4 px-3 text-xs font-medium text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98]"
                          >
                            <FolderOpen size={14} />
                            <span>{t('agent.acpSurface.launchpad.browseDirBtn')}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {/* 3. 权限与自主策略分段控件 */}
                    <div>
                      <label className="mb-1.5 block font-semibold text-ink-2">
                        {t('agent.acpSurface.launchpad.autonomyLabel')}
                      </label>
                      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-line-soft bg-surface-2/90 p-1">
                        {(
                          [
                            { key: 'confirm' as const, labelKey: 'agent.acpSurface.launchpad.autonomyConfirmLabel' as const, hintKey: 'agent.acpSurface.launchpad.autonomyConfirmHint' as const },
                            { key: 'autonomous' as const, labelKey: 'agent.acpSurface.launchpad.autonomyAutoLabel' as const, hintKey: 'agent.acpSurface.launchpad.autonomyAutoHint' as const },
                            { key: 'readonly' as const, labelKey: 'agent.acpSurface.launchpad.autonomyReadonlyLabel' as const, hintKey: 'agent.acpSurface.launchpad.autonomyReadonlyHint' as const },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => setAutonomyMode(opt.key)}
                            className={`rounded-lg px-2.5 py-2 text-left transition active:scale-[0.985] ${
                              autonomyMode === opt.key
                                ? 'bg-surface-4 font-semibold text-ink shadow-raise ring-1 ring-line'
                                : 'text-ink-3 hover:bg-fill-hover/60 hover:text-ink'
                            }`}
                          >
                            <div className="text-xs font-medium">{t(opt.labelKey)}</div>
                            <div className="text-xs text-ink-3">{t(opt.hintKey)}</div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 4. 可选关联卡片 + 恢复会话 */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1.5 block font-semibold text-ink-2">
                          {t('agent.acpSurface.launchpad.linkedCardLabel')}
                        </span>
                        <select
                          value={linkedTodoId}
                          onChange={(e) => setLinkedTodoId(e.target.value)}
                          className="h-9 w-full rounded-xl border border-line bg-surface-2 px-3 text-xs text-ink outline-none transition hover:border-line-hover focus:border-primary"
                        >
                          <option value="">{t('agent.acpSurface.launchpad.noLinkedCardOption')}</option>
                          {cards.slice(0, 40).map((card) => (
                            <option key={card.id} value={card.id}>
                              {card.title}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div>
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="font-semibold text-ink-2">{t('agent.acpSurface.launchpad.sessionModeLabel')}</span>
                          <button
                            type="button"
                            onClick={() => setShowResumeInput((v) => !v)}
                            className="inline-flex items-center gap-1 text-ink-2 transition hover:text-ink hover:underline"
                          >
                            <History size={12} />
                            <span>{showResumeInput ? t('agent.acpSurface.launchpad.switchToNewSession') : t('agent.acpSurface.launchpad.resumeExistingSession')}</span>
                          </button>
                        </div>
                        {showResumeInput ? (
                          <input
                            value={resumeSessionId}
                            onChange={(e) => setResumeSessionId(e.target.value)}
                            placeholder={t('agent.acpSurface.launchpad.resumeIdPlaceholder')}
                            className="h-9 w-full rounded-xl border border-line bg-surface-2 px-3 font-mono text-xs text-ink outline-none transition hover:border-line-hover focus:border-primary"
                          />
                        ) : (
                          <div className="flex h-9 items-center rounded-xl border border-line-soft bg-surface-2/80 px-3 text-ink-2">
                            {t('agent.acpSurface.launchpad.cleanSessionHint')}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 启动按钮 */}
                    <div className="pt-1">
                      <button
                        type="button"
                        disabled={launching || !launchAgentId}
                        onClick={() => void handleLaunchSession()}
                        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 text-xs font-semibold text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.99] disabled:bg-fill-2 disabled:text-ink-3 disabled:shadow-none"
                      >
                        {launching ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <Play size={14} />
                        )}
                        <span>{showResumeInput ? t('agent.acpSurface.launchpad.loadAndResumeBtn') : t('agent.acpSurface.launchpad.startSessionBtn')}</span>
                      </button>
                    </div>
                  </div>
                </section>

                {/* 本机历史会话：Antigravity / Codex / Claude 跨工作区发现与一键恢复 / 转入看板 */}
                <section className="rcx-machined-card rounded-2xl border border-line bg-surface-4 p-5 shadow-raise">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                        <History size={14} className="text-ink-2" />
                        {t('agent.acpSurface.localHistory.heading', { count: externalLocalSessions.length })}
                      </span>
                      <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-line-soft bg-surface-2 p-0.5">
                        {(
                          [
                            { key: 'all', label: t('agent.acpSurface.launchpad.filterAll') },
                            { key: 'antigravity', label: 'Antigravity' },
                            { key: 'codex', label: 'Codex' },
                            { key: 'claude', label: 'Claude' },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.key}
                            type="button"
                            onClick={() => setHistoryProviderFilter(tab.key)}
                            className={`rounded-full px-2.5 py-0.5 text-2xs font-medium transition active:scale-[0.97] ${
                              historyProviderFilter === tab.key
                                ? 'bg-surface-4 text-ink shadow-raise ring-1 ring-line'
                                : 'text-ink-3 hover:text-ink'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setButlerView('kanban')}
                      className="text-xs font-medium text-ink-2 transition hover:text-ink hover:underline"
                    >
                      {t('agent.acpSurface.launchpad.goKanbanBtn')}
                    </button>
                  </div>

                  {filteredExternalSessions.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-line bg-surface-2/50 px-3 py-5 text-center text-xs text-ink-3">
                      {discoveringLocalSessions
                        ? t('agent.acpSurface.launchpad.scanningHistory')
                        : t('agent.acpSurface.launchpad.noMatchingHistory')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredExternalSessions.slice(0, 12).map((item) => {
                        const busy = resumingLocalId === item.nativeSessionId;
                        return (
                          <div
                            key={`${item.provider}:${item.nativeSessionId}`}
                            className="flex flex-col justify-between gap-2 rounded-xl border border-line bg-surface-3/85 p-3 transition hover:border-line-hover hover:bg-surface-4 hover:shadow-raise sm:flex-row sm:items-center"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
                                  {providerDisplayLabel(item.provider)}
                                </span>
                                {item.runtimeStatus === 'running' && (
                                  <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">
                                    {t('agent.acpSurface.status.running')}
                                  </span>
                                )}
                                <span className="truncate text-xs font-semibold text-ink">
                                  {item.title}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-ink-3">
                                <span className="font-mono">
                                  {basenameOfPath(item.workspaceRoot, t)}
                                </span>
                                {item.stepCount != null && <span>{t('agent.acpSurface.launchpad.stepsCount', { count: item.stepCount })}</span>}
                                <span>{formatSessionTime(item.updatedAt, locale)}</span>
                              </div>
                              {item.preview && (
                                <p className="line-clamp-1 text-xs text-ink-3">
                                  {item.preview}
                                </p>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleResumeDiscoveredSession(item)}
                                className="inline-flex h-7 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.97] disabled:opacity-50"
                              >
                                {busy ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <Play size={12} />
                                )}
                                <span>{t('agent.acpSurface.launchpad.resumeContinueBtn')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handlePromoteDiscoveredSession(item)}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.97] disabled:opacity-50"
                              >
                                <Plus size={12} />
                                <span>{t('agent.acpSurface.launchpad.promoteToBoardBtn')}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* 支持的全部 CLI 预设生态胶囊 */}
                <section className="rounded-2xl border border-line bg-surface-4/70 p-4">
                  <div className="mb-2.5 flex items-center justify-between text-xs">
                    <span className="font-semibold text-ink-2">{t('agent.acpSurface.launchpad.presetsTitle')}</span>
                    <span className="text-ink-3">{t('agent.acpSurface.launchpad.presetsHint')}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ACP_PRESET_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.preset}
                        type="button"
                        title={tpl.description}
                        onClick={() => applyPresetTemplate(tpl.preset)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-4 px-3 py-1 text-xs text-ink-2 shadow-raise transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98]"
                      >
                        <span className="font-medium text-ink">+ {tpl.name}</span>
                        {tpl.transportLabel ? (
                          <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs text-ink-3">
                            {tpl.transportLabel}
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex min-h-0 flex-1">
                <ButlerSplitStage
                  workspaceKey={splitKey}
                  dockMode={acpSplitActive ? 'split' : 'overlay'}
                  secondaryKind={acpDiffDocked && !acpTerminalDocked ? 'diff' : 'terminal'}
                  secondaryTitle={t(acpDiffDocked && !acpTerminalDocked ? 'agent.splitWorkbench.pane.diff' : 'agent.splitWorkbench.pane.terminal')}
                  onUndock={() => toggleAcpDock('terminal', 'overlay')}
                  onCloseSecondary={() => { if (acpTerminalDocked) closeAcpTerminal(); if (acpDiffDocked) closeAcpDiff(); }}
                  onCloseTab={handleCloseAcpSplitTab}
                  renderPane={(tab) => (
                    tab.kind === 'diff'
                      ? (acpDiffDocked ? renderAcpDiff(true) : null)
                      : tab.kind === 'terminal'
                        ? (acpTerminalDocked ? renderAcpTerminal(true) : null)
                        : null
                  )}
                  primary={
                <div className="rcx-acp-conversation flex min-h-0 min-w-0 flex-1 flex-col">
                  {/* 权限审批请求卡片队列 */}
                  {activeSession.pendingPermissions.length > 0 ? (
                    <div className="space-y-2 border-b border-amber-500/30 bg-amber-500/5 px-5 py-3">
                      {activeSession.pendingPermissions.map((req) => (
                        <div
                          key={req.requestId}
                          className="mx-auto max-w-[760px] rounded-2xl border border-amber-500/35 bg-surface-4 p-3.5 shadow-card"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
                                <ShieldAlert size={14} />
                                <span>
                                  {t('agent.acpSurface.permission.requestTitle', {
                                    title: req.toolCall.title || req.toolCall.kind || t('agent.acpSurface.permission.toolFallback'),
                                  })}
                                </span>
                              </div>
                              <p className="mt-1 text-xs text-ink-2">{req.reason}</p>
                              {req.toolCall.locations && req.toolCall.locations.length > 0 ? (
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                  {req.toolCall.locations.map((loc, idx) => (
                                    <span
                                      key={`${loc.path}-${idx}`}
                                      className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-ink-3"
                                    >
                                      {loc.path}
                                      {loc.line ? `:${loc.line}` : ''}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </div>

                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            {req.options.map((opt) => {
                              const isAllow =
                                opt.kind === 'allow_once' || opt.kind === 'allow_always';
                              return (
                                <button
                                  key={opt.optionId}
                                  type="button"
                                  onClick={() =>
                                    void resolvePermission(
                                      activeSession.sessionKey,
                                      req.requestId,
                                      opt.optionId,
                                    )
                                  }
                                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                                    isAllow
                                      ? 'bg-ink text-surface-1 shadow-raise hover:opacity-90'
                                      : 'border border-line bg-surface-2 text-ink-2 hover:bg-fill-hover'
                                  }`}
                                >
                                  {isAllow ? <ShieldCheck size={12} /> : null}
                                  {opt.name}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              onClick={() =>
                                void resolvePermission(
                                  activeSession.sessionKey,
                                  req.requestId,
                                  null,
                                )
                              }
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-700 transition hover:bg-rose-500/20 active:scale-[0.98] dark:text-rose-300"
                            >
                              {t('agent.acpSurface.permission.declineAndCancel')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {/* 消息滚动区 */}
                  <div ref={transcriptRef} onScroll={onTranscriptScroll} role="log" aria-label={t('agent.acpSurface.transcript.aria')} className="min-h-0 flex-1 overflow-y-auto px-6 py-7">
                    <div className="mx-auto max-w-[760px] space-y-6">
                      {activeSession.messages.length === 0 &&
                      !activeSession.streamingText &&
                      !activeSession.streamingThought ? (
                        <div className="rounded-2xl border border-dashed border-line bg-surface-4/50 p-6 text-center text-xs text-ink-3">
                          <div className="mb-1 text-sm font-semibold text-ink">
                            {t('agent.acpSurface.transcript.connectedReady', { name: activeSession.agentName })}
                          </div>
                          <div>
                            {t('agent.acpSurface.transcript.connectedHint')}
                          </div>
                        </div>
                      ) : null}

                      {activeSession.messages.map((msg) => (
                        msg.role === 'user' ? (
                          <div key={msg.id} className="flex flex-col items-end">
                            <div className="w-fit max-w-[78%] rounded-[14px_14px_4px_14px] border border-line bg-bubble-mine px-3.5 py-2.5 text-sm leading-relaxed text-ink shadow-raise whitespace-pre-wrap">
                              {msg.text}
                            </div>
                            <span className="mt-1 px-1 text-xs tabular-nums text-ink-3 opacity-75">
                              {formatSessionTime(msg.timestamp, locale)}
                            </span>
                          </div>
                        ) : (
                          <div key={msg.id} className="space-y-2">
                            <div className="flex items-center justify-between gap-2 text-xs text-ink-3">
                              <span className="inline-flex items-center gap-2 font-medium text-ink">
                                {isChief ? <PartnerAvatar {...chief} size={22} /> : <span className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-line bg-surface-4 text-ink-2">
                                  <Bot size={12} aria-hidden="true" />
                                </span>}
                                <span>{isChief ? chief.name : activeSession.agentName}</span>
                              </span>
                              <span className="tabular-nums">{formatSessionTime(msg.timestamp, locale)}</span>
                            </div>

                            {msg.thoughts ? (
                              <details className="rounded-xl border border-line bg-surface-2/70 px-3 py-2 text-xs text-ink-3">
                                <summary className="cursor-pointer font-medium text-ink-2">
                                  {t('agent.acpSurface.transcript.reasoningSummary')}
                                </summary>
                                <pre className="mt-1.5 whitespace-pre-wrap font-sans text-xs leading-relaxed text-ink-3">
                                  {msg.thoughts}
                                </pre>
                              </details>
                            ) : null}

                            <div className="prose prose-sm max-w-none text-sm leading-[1.7] text-ink dark:prose-invert">
                              {renderMarkdownDoc(msg.text || '')}
                            </div>
                          </div>
                        )
                      ))}

                      {activeSession.streamingThought ? (
                        <div className="rounded-xl border border-line bg-surface-2/80 p-3.5">
                          <button
                            type="button"
                            onClick={() => setThoughtExpanded((v) => !v)}
                            className="flex w-full items-center justify-between text-xs font-medium text-ink-2"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Sparkles size={13} className="text-ink-2" />
                              {t('agent.acpSurface.transcript.liveReasoning')}
                            </span>
                            {thoughtExpanded ? (
                              <ChevronDown size={14} />
                            ) : (
                              <ChevronRight size={14} />
                            )}
                          </button>
                          {thoughtExpanded ? (
                            <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-ink-3">
                              {activeSession.streamingThought}
                            </pre>
                          ) : null}
                        </div>
                      ) : null}

                      {activeSession.streamingText ? (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2 text-xs font-medium text-ink-2">
                            <Loader2 size={12} className="animate-spin text-ink-2" />
                            <span>{t('agent.acpSurface.transcript.generating', { name: activeSession.agentName })}</span>
                          </div>
                          <div className="prose prose-sm max-w-none text-sm leading-[1.7] text-ink dark:prose-invert">
                            {activeStreamingDoc}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* 底部悬浮 Composer Dock */}
                  {acpTerminalOpen && !acpTerminalDocked && acpHasWs ? renderAcpTerminal(false) : null}
                  <div className="rcx-acp-composer shrink-0 px-6 pb-[18px] pt-2.5">
                    {activeSession.workspaceRoot?.trim() && isTauriRuntime() ? (
                      <div className="mx-auto max-w-[760px]">
                        <ExternalContinuationBanner
                          workspaceRoot={activeSession.workspaceRoot}
                          provider={
                            (activeSession.preset ?? '').toLowerCase().includes('claude')
                              ? 'claude'
                              : (activeSession.preset ?? '').toLowerCase().includes('codex')
                                ? 'codex'
                                : (activeSession.preset ?? '')
                          }
                          sessionId={activeSession.nativeSessionId ?? activeSession.acpSessionId ?? null}
                          knownMessageIds={activeSession.messages.map((m) => m.id)}
                          onComposerLockChange={(locked) => setAcpExternalLocked(locked)}
                        />
                      </div>
                    ) : null}
                    <div
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        const dropped = Array.from(e.dataTransfer.files);
                        if (!dropped.length) return;
                        e.preventDefault();
                        const refs = dropped.map((f) => `@${f.name}`).join(' ');
                        setComposerText((prev) => (prev.trimEnd() ? `${prev.trimEnd()} ${refs} ` : `${refs} `));
                      }}
                      className="rcx-acp-composer-shell mx-auto max-w-[760px]"
                    >
                      <div className="px-[18px] pt-2.5 empty:hidden">
                        <AgentComposerFeedback draft={draft} onRetry={retryRequest} />
                        {activeSession.error && <p role="alert" className="mb-2 whitespace-pre-wrap break-words text-xs text-danger">{activeSession.error}</p>}
                        {!connectionReady && <p role="status" className="mb-2 text-xs text-ink-3">{t('agent.acpSurface.composer.disconnectedDraftHint')}</p>}
                        {activeSession.queuedPrompts && activeSession.queuedPrompts.length > 0 ? (
                          <div className="mb-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-xs">
                            <div className="mb-1 font-medium text-ink-2">
                              {t('agent.acpSurface.composer.queuedCount', { count: activeSession.queuedPrompts.length })}
                            </div>
                            <div className="space-y-1">
                              {activeSession.queuedPrompts.map((q) => (
                                <div key={q.id} className="flex items-center justify-between gap-2 text-ink-3">
                                  <span className="truncate">{visibleButlerPrompt(q.text)}</span>
                                  <button
                                    type="button"
                                    onClick={() => removeQueuedPrompt(activeSession.sessionKey, q.id)}
                                    className="shrink-0 text-primary hover:underline"
                                  >
                                    {t('agent.acpSurface.composer.removeQueued')}
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}
                        <LocalVoiceControls
                          targetKey={composerKey}
                          disabled={!draft.loaded || activeSession.status === 'stopped'}
                          replyText={[...activeSession.messages].reverse().find((message) => message.role === 'assistant')?.text ?? ''}
                          onTranscript={(text) => {
                            const current = useAgentComposerDrafts.getState().drafts[composerKey]?.text ?? '';
                            useAgentComposerDrafts.getState().edit(composerKey, { text: [current, text].filter(Boolean).join('\n') });
                          }}
                        />
                        <ButlerComposerFilePopover
                          open={acpFileToken?.kind === 'file'}
                          loading={acpFilesLoading}
                          files={acpFiles}
                          activeIndex={acpFileIdx}
                          onSelect={applyAcpFileSelection}
                        />
                        {activeSession.availableCommands.length > 0 ? (
                          <div className="mb-1.5 flex flex-wrap gap-1.5">
                            {activeSession.availableCommands.slice(0, 8).map((cmd) => (
                              <button
                                key={cmd.name}
                                type="button"
                                title={cmd.description}
                                onClick={() =>
                                  setComposerText((prev) =>
                                    prev ? `${prev} /${cmd.name} ` : `/${cmd.name} `,
                                  )
                                }
                                className="rounded-full border border-line bg-surface-2/80 px-2 py-0.5 font-mono text-2xs text-ink-2 transition hover:border-line-hover hover:text-ink"
                              >
                                /{cmd.name}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <textarea
                        ref={acpTextareaRef}
                        data-work-composer="acp"
                        data-work-session-id={activeSession.nativeSessionId ?? activeSession.acpSessionId ?? ''}
                        rows={2}
                        value={composerText}
                        onChange={(e) => {
                          const val = e.target.value;
                          const pos = e.target.selectionStart ?? val.length;
                          const tok = detectComposerTrigger(val, pos);
                          setAcpFileToken(tok?.kind === 'file' ? tok : null);
                          setComposerText(val);
                        }}
                        onKeyDown={(e) => {
                          if (acpFileToken?.kind === 'file') {
                            if (e.key === 'ArrowDown' && acpFiles.length > 0) {
                              e.preventDefault();
                              setAcpFileIdx((i) => (i + 1) % acpFiles.length);
                              return;
                            }
                            if (e.key === 'ArrowUp' && acpFiles.length > 0) {
                              e.preventDefault();
                              setAcpFileIdx((i) => (i - 1 + acpFiles.length) % acpFiles.length);
                              return;
                            }
                            if ((e.key === 'Enter' || e.key === 'Tab') && acpFiles[acpFileIdx]) {
                              e.preventDefault();
                              applyAcpFileSelection(acpFiles[acpFileIdx]);
                              return;
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setAcpFileToken(null);
                              return;
                            }
                          }
                          if (e.key === 'Escape' && (activeSession.status === 'running' || activeSession.status === 'waiting_approval')) {
                            e.preventDefault();
                            void cancelTurn(activeSession.sessionKey);
                            return;
                          }
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                            e.preventDefault();
                            void handleSendPrompt();
                          }
                        }}
                        placeholder={
                          !connectionReady ? t('agent.acpSurface.composer.placeholderDisconnected') : activeSession.status === 'running'
                            ? t('agent.acpSurface.composer.placeholderSteer')
                            : t('agent.acpSurface.composer.placeholderIdle')
                        }
                        className="block w-full resize-none bg-transparent px-[18px] pt-3 pb-2 text-sm leading-relaxed text-ink placeholder:text-ink-3 outline-none"
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className={`inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] border px-2 text-xs transition select-none ${
                            injectMemory
                              ? 'border-line bg-fill-1 text-ink-2'
                              : 'border-transparent text-ink-3 hover:bg-fill-hover hover:text-ink'
                          }`}>
                            <input
                              type="checkbox"
                              checked={injectMemory}
                              onChange={(e) => setInjectMemory(e.target.checked)}
                              className="sr-only"
                            />
                            <span className={`h-1.5 w-1.5 rounded-full transition ${injectMemory ? 'bg-primary' : 'bg-ink-4'}`} aria-hidden="true" />
                            <span>{t('agent.acpSurface.composer.recallMemory')}</span>
                          </label>
                          {activeSession.models && activeSession.models.availableModels.length > 0 ? (
                            <select
                              aria-label={t('agent.acpSurface.composer.modelAria')}
                              value={activeSession.models.currentModelId}
                              disabled={!connectionReady}
                              onChange={(e) => {
                                const modelId = e.target.value;
                                void setModel(activeSession.sessionKey, modelId)
                                  .then(() => toast.success(t('agent.acpSurface.composer.modelUpdated', { model: modelId })))
                                  .catch((err) => toast.error(err));
                              }}
                              className="h-[30px] rounded-[7px] border border-transparent bg-transparent px-2 text-xs text-ink-2 outline-none transition hover:bg-fill-hover hover:text-ink focus:border-line"
                            >
                              {activeSession.models.availableModels.map((m) => (
                                <option key={m.modelId} value={m.modelId}>{m.name || m.modelId}</option>
                              ))}
                            </select>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {activeSession.status === 'running' ? (
                            <button
                              type="button"
                              disabled={
                                !draft.loaded ||
                                !composerText.trim() ||
                                !connectionReady ||
                                acpExternalLocked
                              }
                              onClick={() => {
                                enqueuePrompt(activeSession.sessionKey, composerText, { injectMemory, privateChat: true });
                                setComposerText('');
                              }}
                              className="inline-flex h-[30px] items-center rounded-[8px] border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:bg-fill-hover hover:text-ink active:scale-[0.97] disabled:opacity-45"
                            >
                              {t('agent.acpSurface.composer.enqueueBtn')}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            disabled={
                              sending ||
                              !draft.loaded ||
                              !composerText.trim() ||
                              !connectionReady ||
                              acpExternalLocked
                            }
                            onClick={() => void handleSendPrompt()}
                            className="inline-flex h-[30px] items-center gap-1.5 rounded-[9px] bg-ink px-3.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.97] disabled:bg-fill-2 disabled:text-ink-3 disabled:shadow-none disabled:opacity-75"
                          >
                            {sending ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <Send size={13} />
                            )}
                            <span>
                              {activeSession.status === 'running' ? t('agent.acpSurface.composer.sendSteerBtn') : t('agent.acpSurface.composer.sendInstructionBtn')}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                  }
                />

                {auxiliaryPanel === 'diff' && !acpDiffDocked && activeSession.workspaceRoot?.trim() ? (
                  <>
                    <div className="rcx-acp-panel-backdrop" onClick={closeAcpDiff} aria-hidden="true" />
                    <div className="rcx-acp-panel flex min-h-0 flex-col">{renderAcpDiff(false)}</div>
                  </>
                ) : null}

                {auxiliaryPanel === 'details' ? (
                  <AcpTaskDetailsDrawer
                    panelRef={auxiliaryPanelRef}
                    activeSession={activeSession}
                    linkedCard={linkedCard}
                    workflowReport={workflowReport}
                    onSetMode={setMode}
                    onClose={() => setAuxiliaryPanel(null)}
                  />
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
