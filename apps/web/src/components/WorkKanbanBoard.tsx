import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { GitPullRequest, History, Inbox, LayoutList, PanelLeft, Plus, Search, SquareKanban } from 'lucide-react';
import { openOrResumeWorkSession, parseWorkSessionProviderMeta, promoteWorkSessionToCard } from '../agent/superAgentBridge';
import { manualTransitionWorkCard, reconcileAutoTrackedCardStages, runWorkPanelSyncCycle } from '../agent/workPanelTracker';
import { analyzeRemoteCandidateWithButler, formatRemoteRadarForButlerReview, importRemoteCandidateToWorkCard } from '../agent/workRemoteRadar';
import type { NativeWorkSessionRecord, WorkCardWaitState } from '../platform/desktopCommands';
import type { NativeWorkSnapshot } from '../platform/nativeWorkRuntime';
import { handoffToButlerTask } from '../lib/butlerTaskHandoff';
import { isTauriRuntime } from '../lib/http';
import { findWorkResultReply, pendingInvestigation, unresolvedWorkDelivery } from '../lib/nativeWorkResult';
import { analyzeWorkInspection, distillWorkCardDigest, extractConciseSentences, resolveQuickStatusFromCard, type WorkInspectionItem, type WorkPanelViewMode, type WorkQuickStatusKey } from '../lib/workCardDigest';
import { buildRemoteInspectionItems, buildRemoteRadarSummary, formatRemoteCardPulseText } from '../lib/workRemoteRadar';
import { workContextPathKey } from '../lib/workContext';
import { captureButlerAccountGeneration, captureButlerRuntimeAccountContext, subscribeButlerAccountSelection } from '../platform/butlerAccountReady';
import { openDesktopDialog } from '../platform/desktopDialog';
import { listenDesktopEvent } from '../platform/desktopEvents';
import { useI18n } from '../i18n';
import { compareLocaleText } from '../i18n/format';
import { useAcpAgents } from '../stores/acpAgents';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { absoluteWorkspace, beginWorkInvestigation, chooseStartProfile, eligibleCodexProfiles, isWorkStartPending, useNativeWorkStarts, workStartKey } from '../stores/nativeWorkStarts';
import { newWorkDraftKey, useNewWorkDraft, useNewWorkDrafts } from '../stores/newWorkDrafts';
import { toast, useToast } from '../stores/toast';
import { todayKey, useTodos } from '../stores/todos';
import { useUI } from '../stores/ui';
import { useWorkbench } from '../stores/workbench';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';
import { canAnswerWorkDecision } from './NativeWorkCardControls';
import WorkCardPortal from './WorkCardPortal';
import WorkContextSearch from './WorkContextSearch';
import WorkInspectionStrip from './WorkInspectionStrip';
import { AUTONOMY_MODE_LABELS, decisionHeadline, ISSUE_DESCRIPTION_KEYS, PENDING_DESCRIPTION_KEYS, SESSION_CONTROL_BADGES, shortWorkspaceName, WAIT_STATE_LABELS, WORK_GROUPS, WORK_KANBAN_STAGES, type WorkGroup } from './workKanbanConstants';
import WorkNewForm from './WorkNewForm';
import WorkPanelRow from './WorkPanelRow';
import WorkRemoteRadarDrawer from './WorkRemoteRadarDrawer';
import WorkSessionHistoryPreview from './WorkSessionHistoryPreview';
import WorkSessionImport from './WorkSessionImport';
import { areNativeWorkSnapshotsEqual, nativeObservationKey } from './workSnapshotEquality';

export { AUTONOMY_MODE_LABELS, SESSION_CONTROL_BADGES, WAIT_STATE_LABELS, WORK_KANBAN_STAGES };

type WorkEntry = { id: string; target?: 'evidence' | 'reply'; turnId?: string; sessionId?: string };

export default function WorkKanbanBoard({ initialWork, standalone = false, defaultViewMode = 'kanban' }: { initialWork?: WorkEntry | null; standalone?: boolean; defaultViewMode?: WorkPanelViewMode } = {}) {
  const { t, locale } = useI18n();
  const cards = useWorkLedger((state) => state.cards);
  const sessions = useWorkLedger((state) => state.sessions);
  const links = useWorkLedger((state) => state.links);
  const evidences = useWorkLedger((state) => state.evidences);
  const actions = useWorkLedger((state) => state.actions);
  const loading = useWorkLedger((state) => state.loading);
  const hydrated = useWorkLedger((state) => state.hydrated);
  const lastError = useWorkLedger((state) => state.lastError);
  const hydrate = useWorkLedger((state) => state.hydrate);
  const todos = useTodos((state) => state.todos);
  const butlerSidebarCollapsed = useUI((state) => state.butlerSidebarCollapsed);
  const toggleButlerSidebarCollapsed = useUI((state) => state.toggleButlerSidebarCollapsed);
  const setModule = useUI((state) => state.setModule);

  const explicitViewMode = useWorkPanelView((state) => state.viewMode);
  const viewMode: WorkPanelViewMode = explicitViewMode ?? defaultViewMode;
  const setViewMode = useWorkPanelView((state) => state.setViewMode);
  const manualOverrides = useWorkPanelView((state) => state.manualOverrides);
  const customSummaries = useWorkPanelView((state) => state.customSummaries);
  const gitBriefs = useWorkPanelView((state) => state.gitBriefs);
  const githubRadar = useWorkPanelView((state) => state.githubRadar);
  const dismissedInspectionIds = useWorkPanelView((state) => state.dismissedInspectionIds);
  const dismissInspection = useWorkPanelView((state) => state.dismissInspection);
  const trackerSyncing = useWorkPanelView((state) => state.syncing);
  const lastSyncedAt = useWorkPanelView((state) => state.lastSyncedAt);
  const adoConfig = useWorkbench((state) => state.config);
  const adoError = useWorkbench((state) => state.error);
  const adoLastRefresh = useWorkbench((state) => state.lastRefresh);
  const adoWorkItems = useWorkbench((state) => state.workItems);
  const adoPrs = useWorkbench((state) => state.prs);
  const adoBuilds = useWorkbench((state) => state.builds);

  const [waitFilter, setWaitFilter] = useState<'all' | 'attention' | WorkCardWaitState>('all');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [resultEntry, setResultEntry] = useState<WorkEntry | null>(null);
  const consumedEntry = useRef<WorkEntry | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [compactLayout, setCompactLayout] = useState(false);
  const [dropGroupKey, setDropGroupKey] = useState<string | null>(null);
  const [previewSession, setPreviewSession] = useState<NativeWorkSessionRecord | null>(null);
  const [actingSessionId, setActingSessionId] = useState<string | null>(null);
  const { key: draftKey, draft: newWorkDraft } = useNewWorkDraft();
  const { goal: newGoal, workspace: newWorkspace, open: newWorkOpen, error: createError } = newWorkDraft;
  const creating = Boolean(newWorkDraft.pending);
  const agents = useAcpAgents((state) => state.agents);
  const hydrateAgents = useAcpAgents((state) => state.hydrate);
  const openAcpHub = useUI((state) => state.openAcpHub);
  const startProfiles = useMemo(() => eligibleCodexProfiles(agents), [agents]);
  const startProfile = chooseStartProfile(startProfiles, newWorkspace, newWorkDraft.profileId);
  const hasInvestigator = isTauriRuntime() && startProfiles.length > 0;
  useEffect(() => { if (newWorkOpen) void hydrateAgents(); }, [newWorkOpen, hydrateAgents, draftKey]);
  const setNewWorkOpen = (open: boolean) => useNewWorkDrafts.getState().edit(draftKey, { open });
  const setNewGoal = (goal: string) => useNewWorkDrafts.getState().edit(draftKey, { goal });
  const setNewWorkspace = (workspace: string) => useNewWorkDrafts.getState().edit(draftKey, { workspace });
  const setCreateError = (error: string | null) => useNewWorkDrafts.getState().edit(draftKey, { error });
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [nativeSnapshots, setNativeSnapshots] = useState<Record<string, { snapshot: NativeWorkSnapshot; observationKey: string }>>({});
  const [nativeEventVersions, setNativeEventVersions] = useState<Record<string, number>>({});
  const newWorkMounted = useRef(false);
  const directoryRequest = useRef(0);
  const newWorkTarget = useRef(0);
  const [sessionSyncError, setSessionSyncError] = useState<string | null>(null);
  const [scanningSessions, setScanningSessions] = useState(true);
  const scanGeneration = useRef(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  const boardRoot = useRef<HTMLDivElement | null>(null);
  const setToastViewport = useToast((state) => state.setViewport);
  const boardContent = useRef<HTMLDivElement | null>(null);
  const groupsScroller = useRef<HTMLDivElement | null>(null);
  const searchContainer = useRef<HTMLDivElement | null>(null);
  const detailContainer = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const board = boardRoot.current;
    if (!board) return;
    const updateLayout = () => setCompactLayout(board.clientWidth <= 980);
    const observer = new ResizeObserver(updateLayout);
    observer.observe(board); updateLayout();
    return () => observer.disconnect();
  }, []);

  const updateNativeSnapshot = useCallback((sessionId: string, snapshot: NativeWorkSnapshot | null, observationKey?: string) => {
    if (!observationKey) return;
    setNativeSnapshots((previous) => {
      const before = previous[sessionId];
      if (!snapshot) {
        if (!before || before.observationKey !== observationKey) return previous;
        const next = { ...previous }; delete next[sessionId]; return next;
      }
      if (before?.observationKey === observationKey && areNativeWorkSnapshotsEqual(before.snapshot, snapshot)) return previous;
      return { ...previous, [sessionId]: { snapshot, observationKey } };
    });
  }, []);

  const selectedAccountScope = resolveButlerAccountScope();
  useEffect(() => { useWorkPanelView.getState().hydrateScope(selectedAccountScope); }, [selectedAccountScope]);

  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeButlerAccountSelection(() => {
      if (subscribing) return;
      directoryRequest.current += 1; newWorkTarget.current += 1;
      setNativeSnapshots({}); setNativeEventVersions({}); setSelectedCardId(null); setResultEntry(null);
      setChoosingDirectory(false);
      useWorkPanelView.getState().hydrateScope(resolveButlerAccountScope());
    });
    subscribing = false;
    return unsubscribe;
  }, []);

  useEffect(() => { newWorkMounted.current = true; return () => { newWorkMounted.current = false; directoryRequest.current += 1; }; }, []);
  useEffect(() => { directoryRequest.current += 1; newWorkTarget.current += 1; setChoosingDirectory(false); }, [draftKey]);

  const startTrials = useNativeWorkStarts((state) => state.trials);
  const workspaceChoices = useMemo(() => {
    const choices = new Map<string, string>();
    const candidates = [
      ...sessions.filter((session) => !session.accountScope || session.accountScope === selectedAccountScope).map((session) => session.workspaceRoot),
      ...links.filter((link) => link.kind === 'kanban_card' && link.stateSnapshot === 'workspace' && cards.some((card) => card.id === link.todoId)).map((link) => link.repo),
    ];
    for (const candidate of candidates) {
      const path = candidate?.trim();
      if (path && !choices.has(workContextPathKey(path))) choices.set(workContextPathKey(path), path);
    }
    return [...choices.values()];
  }, [sessions, links, cards, selectedAccountScope]);

  const showNewWork = (open: boolean) => { newWorkTarget.current += 1; directoryRequest.current += 1; setChoosingDirectory(false); setNewWorkOpen(open); };

  const chooseWorkDirectory = async () => {
    const request = ++directoryRequest.current;
    const target = newWorkTarget.current;
    const accountScope = resolveButlerAccountScope();
    const runtimeScope = useCodexWorkspace.getState().scope;
    const assertAccount = captureButlerAccountGeneration();
    const isCurrent = () => request === directoryRequest.current && target === newWorkTarget.current
      && accountScope === resolveButlerAccountScope() && runtimeScope === useCodexWorkspace.getState().scope;
    setChoosingDirectory(true);
    try {
      const directory = await openDesktopDialog({ directory: true, multiple: false, title: t('agent.kanban.pickWorkspaceTitle') });
      if (!isCurrent()) return;
      assertAccount();
      if (typeof directory === 'string' && directory.trim()) { setNewWorkspace(directory); setCreateError(null); }
    } catch (error) {
      if (isCurrent()) setCreateError(error instanceof Error ? error.message : String(error));
    } finally { if (request === directoryRequest.current) setChoosingDirectory(false); }
  };

  const selectWork = (id: string, target?: WorkEntry['target'], turnId?: string, sessionId?: string) => {
    if (!selectedCardId) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setResultEntry(target ? { id, target, turnId, sessionId } : null);
    setSelectedCardId(id);
  };

  useEffect(() => {
    if (!initialWork || initialWork === consumedEntry.current || !hydrated || !cards.some((card) => card.id === initialWork.id)) return;
    consumedEntry.current = initialWork;
    setResultEntry(initialWork);
    setSelectedCardId(initialWork.id);
  }, [initialWork, hydrated, cards]);

  const closeWork = () => {
    const closedId = selectedCardId;
    setSelectedCardId(null);
    requestAnimationFrame(() => {
      const target = returnFocus.current?.isConnected ? returnFocus.current
        : searchOpen ? searchContainer.current?.querySelector('input')
          : closedId ? boardRoot.current?.querySelector<HTMLButtonElement>(`button[data-work-id="${CSS.escape(closedId)}"]`) : null;
      target?.focus({ preventScroll: true });
    });
  };

  const refreshSessions = useCallback(async (autoPromote = false) => {
    const request = ++scanGeneration.current;
    setScanningSessions(true);
    setSessionSyncError(null);
    try {
      const { syncLiveSessionsIntoLedger } = await import('../agent/superAgentBridge');
      await syncLiveSessionsIntoLedger({ autoPromoteRecent: autoPromote, limit: 300 });
      await reconcileAutoTrackedCardStages(resolveButlerAccountScope());
    } catch (error) {
      if (request === scanGeneration.current) setSessionSyncError(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      if (request === scanGeneration.current) setScanningSessions(false);
    }
  }, []);

  useEffect(() => {
    let current = true;
    void hydrate().then(() => { if (current) return refreshSessions(false); }).catch((error) => {
      if (current) { setSessionSyncError(error instanceof Error ? error.message : String(error)); setScanningSessions(false); }
    });
    return () => { current = false; scanGeneration.current += 1; };
  }, [hydrate, refreshSessions]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let current = true;
    let epoch = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    let refreshingEpoch: number | null = null;
    type Update = { epoch: number; assertAccount: () => void };
    let deferred: Update | null = null;
    const schedule = (update: Update) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (!current || update.epoch !== epoch) return;
        if (refreshingEpoch === epoch) { deferred = update; return; }
        refreshingEpoch = epoch;
        void (async () => {
          try {
            update.assertAccount();
            await hydrate();
            update.assertAccount();
            await reconcileAutoTrackedCardStages(resolveButlerAccountScope());
          } catch { /* ignore obsolete account */ }
          finally {
            if (current && update.epoch === epoch) {
              refreshingEpoch = null;
              if (deferred) { const next = deferred; deferred = null; schedule(next); }
            }
          }
        })();
      }, 250);
    };
    const unsubscribeAccount = subscribeButlerAccountSelection(() => {
      epoch += 1; deferred = null; refreshingEpoch = null;
      if (timer) { clearTimeout(timer); timer = undefined; }
    });
    void listenDesktopEvent<{ accountScope: string; sessionId?: string }>('native-work-updated', ({ payload }) => {
      if (!current) return;
      try {
        const account = captureButlerRuntimeAccountContext();
        if (payload?.accountScope !== account.accountScope) return;
        const sessionId = payload.sessionId;
        if (sessionId && useWorkLedger.getState().sessions.some((session) => session.id === sessionId
          && (!session.accountScope || session.accountScope === account.accountScope))) {
          setNativeEventVersions((versions) => ({ ...versions, [sessionId]: (versions[sessionId] ?? 0) + 1 }));
          setNativeSnapshots((previous) => { if (!previous[sessionId]) return previous; const next = { ...previous }; delete next[sessionId]; return next; });
        }
        schedule({ epoch, assertAccount: captureButlerAccountGeneration() });
      } catch { /* ignore */ }
    }).then((stop) => {
      if (current) unlisten = stop; else void Promise.resolve(stop()).catch(() => {});
    }).catch((error) => {
      if (current) setSessionSyncError(t('agent.kanban.backgroundListenerFailed', { error: error instanceof Error ? error.message : String(error) }));
    });
    return () => {
      current = false; epoch += 1; deferred = null;
      if (timer) clearTimeout(timer);
      unsubscribeAccount();
      if (unlisten) void Promise.resolve(unlisten()).catch(() => {});
    };
  }, [hydrate, t]);

  useEffect(() => { if (searchOpen) searchContainer.current?.querySelector('input')?.focus(); }, [searchOpen]);
  useEffect(() => { if (selectedCardId && hydrated && !loading && !cards.some((card) => card.id === selectedCardId)) setSelectedCardId(null); }, [cards, hydrated, loading, selectedCardId]);

  useEffect(() => {
    const content = boardContent.current;
    const detail = detailContainer.current;
    if (!selectedCardId || !content || !detail || !boardRoot.current) return;
    detailContainer.current?.focus({ preventScroll: true });
    const blocked = new Map<HTMLElement, { inert: boolean; ariaHidden: string | null }>();
    const restore = () => {
      for (const [element, original] of blocked) {
        element.inert = original.inert;
        if (original.ariaHidden === null) element.removeAttribute('aria-hidden'); else element.setAttribute('aria-hidden', original.ariaHidden);
      }
      blocked.clear();
    };
    const block = (element: HTMLElement) => {
      blocked.set(element, { inert: element.inert, ariaHidden: element.getAttribute('aria-hidden') });
      element.inert = true; element.setAttribute('aria-hidden', 'true');
    };
    const updateOverlay = () => {
      restore();
      if ((boardRoot.current?.clientWidth ?? 0) <= 980) block(content);
      else {
        const overlay = detail.getBoundingClientRect();
        for (const element of content.querySelectorAll<HTMLElement>('*')) {
          if (element.closest('[inert]')) continue;
          const rect = element.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          const fullyCovered = rect.left >= overlay.left && rect.right <= overlay.right;
          const coveredControl = element.matches('button, input, textarea, select, summary, a[href], [tabindex]') && rect.left + rect.width / 2 >= overlay.left;
          if (fullyCovered || coveredControl) block(element);
        }
      }
      if (document.activeElement instanceof HTMLElement && content.contains(document.activeElement) && document.activeElement.closest('[inert]')) detail.focus({ preventScroll: true });
    };
    const observer = new ResizeObserver(updateOverlay);
    observer.observe(boardRoot.current); observer.observe(detail);
    const mutations = new MutationObserver(updateOverlay);
    mutations.observe(content, { childList: true, subtree: true });
    updateOverlay();
    return () => { observer.disconnect(); mutations.disconnect(); restore(); };
  }, [selectedCardId, searchOpen, poolOpen, remoteOpen, newWorkOpen]);

  const remoteRadar = useMemo(() => buildRemoteRadarSummary({
    adoConfigured: Boolean(adoConfig?.adoBase), adoAccount: adoConfig?.account ?? '', adoError, adoLastRefresh,
    adoWorkItems, adoPrs, adoBuilds, githubRadar, cards, links, sessions, gitBriefs, todayKey: todayKey(),
  }), [adoConfig, adoError, adoLastRefresh, adoWorkItems, adoPrs, adoBuilds, githubRadar, cards, links, sessions, gitBriefs]);

  const rows = useMemo(() => cards.map((card) => {
    const cardSessions = sessions.filter((session) => session.todoId === card.id).sort((a, b) => b.updatedAt - a.updatedAt);
    const pending = actions.filter((action) => action.todoId === card.id && action.state === 'awaiting_approval');
    const session = cardSessions[0];
    const startKey = workStartKey(selectedAccountScope, card.id);
    const startTrial = cardSessions.length === 0 ? startTrials[startKey] : undefined;
    const opening = Boolean(startTrial && isWorkStartPending(startKey));
    const startIssue = startTrial && !opening ? startTrial.notStarted ? t('agent.kanban.startNotStarted') : t('agent.kanban.startPendingReceipt') : null;
    let nativeProfile: string | null = null;
    try {
      const config = JSON.parse(session?.configSnapshotJson ?? '{}');
      const profile = config.executionProfileId ?? config.agentId;
      if (typeof profile === 'string' && profile.trim()) nativeProfile = profile;
    } catch { /* ignore */ }
    const observationKey = session ? nativeObservationKey(card, session, nativeEventVersions[session.id] ?? 0) : undefined;
    const entry = session && nativeSnapshots[session.id];
    const candidate = entry && entry.observationKey === observationKey ? entry.snapshot : null;
    const snapshot = candidate?.todoId === card.id && candidate.nativeThreadId === session.nativeSessionId
      && candidate.sourceScope === session.sourceScope && candidate.executionProfileId === nativeProfile ? candidate : null;
    const resultReply = findWorkResultReply(snapshot, card);
    const uncertain = session && unresolvedWorkDelivery(snapshot?.commands ?? actions, card.id, session.id);
    const stopped = (snapshot?.runtimeStatus ?? session?.runtimeStatus) === 'interrupted' || (!snapshot && session?.runtimeStatus === 'stopped');
    const latestEvidence = evidences.filter((evidence) => evidence.todoId === card.id && !evidence.stale
      && (evidence.requirementsVersion ?? 0) === (card.state.requirementsVersion ?? 0) && (evidence.contentVersion ?? 0) === (card.state.contentVersion ?? 0))
      .sort((a, b) => b.verifiedAt - a.verifiedAt)[0];
    const verifiedRecord = Boolean(latestEvidence && ['test_run', 'ci_build', 'diff_check', 'manual_ack'].includes(latestEvidence.kind));
    const observedIssue = cardSessions.find((item) => {
      if (['waiting_input', 'waiting_approval'].includes(item.runtimeStatus)) return true;
      if (item.runtimeStatus !== 'error') return false;
      const recovered = verifiedRecord && latestEvidence.passed && latestEvidence.verifiedAt > item.updatedAt
        && cardSessions.some((newer) => newer.updatedAt > item.updatedAt && ['idle', 'ended', 'running'].includes(newer.runtimeStatus));
      return !recovered;
    });
    const manualLock = manualOverrides[card.id];
    const remotePulse = remoteRadar.cardPulses[card.id];
    const remotePulseText = formatRemoteCardPulseText(remotePulse, {
      ciFailed: (ref, checks) => t('agent.workPanel.remote.cardDigestCiFailed', { ref, checks }),
      changesRequested: (ref) => t('agent.workPanel.remote.cardDigestChangesRequested', { ref }),
      reviewNeeded: (ref) => t('agent.workPanel.remote.cardDigestReviewNeeded', { ref }),
      overdue: (ref, date) => t('agent.workPanel.remote.cardDigestOverdue', { ref, date }),
      merged: (ref) => t('agent.workPanel.remote.cardDigestMerged', { ref }),
      closed: (ref) => t('agent.workPanel.remote.cardDigestClosed', { ref }),
      approved: (ref) => t('agent.workPanel.remote.cardDigestApproved', { ref }),
    });
    const remoteBlocked = Boolean(remotePulse?.attention && !manualLock && !card.done && card.state.stage !== 'done' && card.state.waitState !== 'paused');
    const attention = Boolean(uncertain || startIssue) || ['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState)
      || pending.length > 0 || Boolean(observedIssue) || remoteBlocked
      || Boolean(snapshot && (['waiting_input', 'waiting_approval'].includes(snapshot.runtimeStatus) || snapshot.error
        || snapshot.decisions.some((decision) => decision.state === 'pending' || decision.state === 'unknown')))
      || Boolean(verifiedRecord && !latestEvidence.passed);
    const liveRunning = snapshot ? snapshot.connectionStatus === 'connected' && snapshot.runtimeStatus === 'running' : cardSessions.some((item) => item.runtimeStatus === 'running');
    let group: WorkGroup = 'saved';
    if (attention) group = 'attention';
    else if (card.done || card.state.stage === 'done') group = 'history';
    else if (card.state.waitState === 'paused') group = 'stopped';
    else if (manualLock) {
      if (card.state.stage === 'in_progress') group = 'active';
      else if (card.state.stage === 'verifying') group = 'results';
      else group = 'saved';
    } else if (stopped && !snapshot?.admissionWait) group = 'stopped';
    else if (card.state.waitState !== 'canceled') {
      if (snapshot?.admissionWait) group = 'saved';
      else if (card.state.waitState === 'waiting_external' || liveRunning) group = 'active';
      else if (latestEvidence || remotePulse?.readyToClose || (snapshot?.runtimeStatus === 'idle' && resultReply)) group = 'results';
    }
    const boundRoot = links.find((link) => link.todoId === card.id && link.kind === 'kanban_card' && link.stateSnapshot === 'workspace')?.repo;
    const roots = [...new Set([...cardSessions.map((item) => item.workspaceRoot), boundRoot].filter((value): value is string => Boolean(value)))];
    const gitBrief = roots.map((r) => gitBriefs[workContextPathKey(r)]).find(Boolean) ?? null;
    const project = card.state.projectKey || card.adoProject || (roots.length === 1 ? shortWorkspaceName(roots[0], t) : roots.length > 1 ? t('agent.kanban.projectMultiple') : t('agent.kanban.projectPersonal'));
    const sessionMetas = cardSessions.map((s) => parseWorkSessionProviderMeta(s));
    const sessionSourceLabels = [...new Set(sessionMetas.map((m) => m.label))].join(' / ');
    const hasDisplaySource = Boolean(sessionSourceLabels || remotePulse?.sourceLabel || card.adoWorkItemId || card.source === 'message');
    const source = sessionSourceLabels || remotePulse?.sourceLabel || (card.adoWorkItemId ? 'ADO' : card.source === 'message' ? t('agent.kanban.sourceMessage') : t('agent.kanban.sourceManual'));
    const rawAssistantText = snapshot?.messages.filter((message) => message.role === 'assistant').at(-1)?.text;
    const sessionPreview = sessionMetas.map((m) => m.preview).find((preview) => preview?.trim() && preview.trim() !== card.title.trim() && preview.trim() !== card.state.goal?.trim());
    const updatedAt = Math.max(card.updatedAt || card.createdAt, ...cardSessions.map((s) => s.updatedAt));
    const decision = snapshot?.decisions.find((item) => canAnswerWorkDecision(snapshot, card, item));
    const pendingKey = pending.length ? PENDING_DESCRIPTION_KEYS[pending[0].actionKind] : undefined;
    const issueKey = observedIssue ? ISSUE_DESCRIPTION_KEYS[observedIssue.runtimeStatus] : undefined;
    const reason = startIssue || (uncertain ? t('agent.kanban.reasonUnverifiedDelivery') : null) || snapshot?.error
      || (snapshot?.decisions.some((item) => item.state === 'unknown') ? t('agent.kanban.reasonUnknownDecision') : null)
      || (decision ? decisionHeadline(decision, t) : null)
      || (snapshot?.decisions.some((item) => item.state === 'pending') ? t('agent.kanban.reasonPendingDecision') : null)
      || (card.state.waitState !== 'none' ? card.state.waitReason : null)
      || (pending.length ? (pendingKey ? t(pendingKey) : t('agent.kanban.reasonPendingActionFallback')) : null)
      || (issueKey ? t(issueKey) : null)
      || (remoteBlocked ? remotePulseText : null);

    const waiting = card.state.waitState !== 'none';
    const waitingLabel = t(WAIT_STATE_LABELS[card.state.waitState].labelKey);
    const isUnverifiedStatus = Boolean(
      !manualLock && !snapshot?.admissionWait && group !== 'active' && group !== 'history' && !waiting && !observedIssue && !pending.length && !remotePulse?.readyToClose
      && (snapshot?.runtimeStatus === 'unknown' || snapshot?.connectionStatus === 'unknown' || (!snapshot && (session?.runtimeStatus === 'unknown' || card.state.stage === 'in_progress'))),
    );
    const statusBadgeText = isUnverifiedStatus ? t('agent.kanban.status.unverifiedExecution') : null;
    const evidenceLabel = latestEvidence && (verifiedRecord
      ? t(latestEvidence.passed ? 'agent.kanban.evidence.verifiedPassed' : 'agent.kanban.evidence.verifiedFailed')
      : latestEvidence.kind === 'agent_report' ? t('agent.kanban.evidence.agentNote') : t('agent.kanban.evidence.recentRecord'));
    const pendingStart = pendingInvestigation(snapshot);
    const stoppedText = group === 'stopped' && card.state.waitState !== 'paused' ? t('agent.kanban.situation.stopped') : null;
    const fallbackText = group === 'history' ? t('agent.kanban.situation.noCurrentEvidence')
      : (!remoteBlocked && remotePulseText) ? remotePulseText
      : !session && roots.length ? t('agent.kanban.situation.boundWaitingExecutor') : null;
    const digest = distillWorkCardDigest({
      title: card.title, customSummary: customSummaries[card.id], blockerReason: reason,
      admissionMessage: snapshot?.admissionWait?.message, pendingStartText: pendingStart || (opening ? t('agent.kanban.situation.preparing') : stoppedText),
      latestEvidenceSummary: latestEvidence?.summary, latestEvidenceTitle: latestEvidence?.title,
      latestReplyText: group === 'results' ? resultReply?.text : rawAssistantText, sessionPreview, nextStep: card.state.nextStep,
      goal: card.state.goal?.trim() !== card.title.trim() ? card.state.goal : null, note: card.note,
      gitBrief, providerLabel: sessionMetas[0]?.label, stepCount: sessionMetas[0]?.stepCount, fallbackText: fallbackText || (waiting ? waitingLabel : null),
    });
    const provenance = group !== 'stopped' && !reason && !pendingStart && !snapshot?.admissionWait && !waiting && evidenceLabel;
    const quickStatus = resolveQuickStatusFromCard(card, {
      hasLiveRunning: liveRunning,
      hasAttention: attention,
      isStopped: group === 'stopped',
      group,
      isManualLocked: Boolean(manualLock),
    });

    return {
      card, cardSessions, session, nativeProfile, observationKey, snapshot, latestEvidence, verifiedRecord, observedIssue, pending,
      group, project, source, hasDisplaySource, digest, provenance, statusBadgeText, updatedAt, roots, gitBrief, decision, reason,
      resultReply, uncertain, opening, attention, liveRunning, quickStatus, isManualLocked: Boolean(manualLock),
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt || compareLocaleText(a.card.id, b.card.id, locale)), [
    cards, sessions, links, evidences, actions, nativeSnapshots, nativeEventVersions, startTrials, selectedAccountScope, manualOverrides, customSummaries, gitBriefs, remoteRadar, locale, t,
  ]);

  const effectiveLayout = compactLayout || viewMode === 'list' ? 'list' : 'kanban';
  const counts = {
    all: rows.length,
    attention: rows.filter((row) => row.group === 'attention').length,
    waiting_external: rows.filter((row) => row.card.state.waitState === 'waiting_external').length,
    paused: rows.filter((row) => row.card.state.waitState === 'paused').length,
  };
  const filteredRows = rows.filter((row) => waitFilter === 'all' || (waitFilter === 'attention' ? row.group === 'attention' : row.card.state.waitState === waitFilter));
  const visibleGroups = WORK_GROUPS.map((group) => ({ ...group, label: t(group.labelKey), rows: filteredRows.filter((row) => row.group === group.key) }))
    .filter((group) => group.rows.length > 0 || (effectiveLayout === 'kanban' && group.key !== 'stopped'));
  if (effectiveLayout === 'list') {
    const priority = ['attention', 'results', 'active', 'saved', 'stopped'];
    visibleGroups.sort((first, second) => priority.indexOf(first.key) - priority.indexOf(second.key));
  }
  const selectedCard = cards.find((card) => card.id === selectedCardId) ?? null;
  const activeCount = rows.filter((row) => row.group === 'active' && row.card.state.waitState !== 'waiting_external').length;
  const resultsCount = rows.filter((row) => row.group === 'results').length;
  const queuedCount = rows.filter((row) => row.snapshot?.admissionWait && row.snapshot.admissionWait.reason !== 'recovery_required').length;
  const featured = rows.find((row) => row.group === 'attention' && row.decision) ?? rows.find((row) => row.group === 'attention') ?? rows.find((row) => row.group === 'results');
  const rawFeatureText = featured && (featured.reason || featured.latestEvidence?.summary || featured.latestEvidence?.title || featured.resultReply?.text || featured.card.state.nextStep || featured.digest || featured.card.title);
  const featureText = rawFeatureText ? extractConciseSentences(rawFeatureText, { maxSentences: 2, maxChars: 120 }) || rawFeatureText : '';
  const viewResult = (row: (typeof rows)[number]) => selectWork(row.card.id, row.latestEvidence ? 'evidence' : 'reply', row.resultReply?.turnId ?? undefined, row.snapshot?.sessionId);
  const featureAction = featured?.uncertain ? t('agent.kanban.featureAction.verifyDelivery') : featured?.decision?.method === 'item/tool/requestUserInput' ? t('agent.kanban.featureAction.answerQuestion')
    : featured?.decision || featured?.pending.length ? t('agent.kanban.featureAction.viewRequest') : featured?.group === 'results' ? t('agent.kanban.featureAction.viewResult') : t('agent.kanban.featureAction.viewBlocker');
  const openFeatured = () => {
    if (!featured) return;
    if (featured.decision && !featured.uncertain) {
      const row = boardContent.current?.querySelector(`[data-card-id="${CSS.escape(featured.card.id)}"]`);
      const section = row?.querySelector<HTMLElement>(`[data-native-decision-id="${CSS.escape(featured.decision.id)}"]`);
      if (section) {
        section.scrollIntoView({ block: 'nearest' });
        const input = section.querySelector<HTMLElement>('select:not(:disabled), input:not(:disabled)');
        section.tabIndex = -1;
        (input ?? section).focus({ preventScroll: true });
        return;
      }
    }
    if (featured.group === 'results') viewResult(featured); else selectWork(featured.card.id);
  };

  const inspectionItems = useMemo(() => {
    const remoteItems = buildRemoteInspectionItems({
      summary: remoteRadar, cards, dismissedIds: dismissedInspectionIds, maxItems: 3,
      labels: {
        ciFailedTitle: (ref, title) => t('agent.workPanel.remote.inspectCiFailedTitle', { ref, title }),
        ciFailedDetail: (checks) => t('agent.workPanel.remote.inspectCiFailedDetail', { checks }),
        changesRequestedTitle: (ref, title) => t('agent.workPanel.remote.inspectChangesTitle', { ref, title }),
        changesRequestedDetail: (reviewer) => t('agent.workPanel.remote.inspectChangesDetail', { reviewer }),
        reviewNeededTitle: (ref, title) => t('agent.workPanel.remote.inspectReviewTitle', { ref, title }),
        reviewNeededDetail: (repo, hours) => t('agent.workPanel.remote.inspectReviewDetail', { repo, hours }),
        overdueTitle: (ref, title) => t('agent.workPanel.remote.inspectOverdueTitle', { ref, title }),
        overdueDetail: (date, project) => t('agent.workPanel.remote.inspectOverdueDetail', { date, project }),
        mergedReadyTitle: (title, ref) => t('agent.workPanel.remote.inspectMergedTitle', { title, ref }),
        mergedReadyDetail: (repo) => t('agent.workPanel.remote.inspectMergedDetail', { repo }),
        actionAiAnalyze: t('agent.workPanel.remote.aiFixCiBtn'),
        actionAiReviewDiff: t('agent.workPanel.remote.aiReviewDiffBtn'),
        actionImportWork: t('agent.workPanel.remote.importBtn'),
        actionMarkDone: t('agent.workPanel.inspect.readyToCloseAction'),
      },
    });
    const localItems = analyzeWorkInspection({
      cards, sessions, evidences, actions, todos, gitBriefs, dismissedIds: dismissedInspectionIds, todayKey: todayKey(),
      labels: {
        needsDecisionTitle: (title) => t('agent.workPanel.inspect.needsDecisionTitle', { title }),
        needsDecisionAction: t('agent.workPanel.inspect.needsDecisionAction'),
        uncommittedTitle: (repo, count) => t('agent.workPanel.inspect.uncommittedTitle', { repo, count }),
        uncommittedDetail: (branch) => t('agent.workPanel.inspect.uncommittedDetail', { branch }),
        uncommittedOpenCardAction: t('agent.workPanel.inspect.uncommittedOpenCardAction'),
        uncommittedAskButlerAction: t('agent.workPanel.inspect.uncommittedAskButlerAction'),
        stalledTitle: (title) => t('agent.workPanel.inspect.stalledTitle', { title }),
        stalledDetail: (hours) => t('agent.workPanel.inspect.stalledDetail', { hours }),
        stalledAction: t('agent.workPanel.inspect.stalledAction'),
        readyToCloseTitle: (title) => t('agent.workPanel.inspect.readyToCloseTitle', { title }),
        readyToCloseDetail: t('agent.workPanel.inspect.readyToCloseDetail'),
        readyToCloseAction: t('agent.workPanel.inspect.readyToCloseAction'),
        untrackedSessionTitle: (title) => t('agent.workPanel.inspect.untrackedSessionTitle', { title }),
        untrackedSessionDetail: (provider) => t('agent.workPanel.inspect.untrackedSessionDetail', { provider }),
        untrackedSessionAction: t('agent.workPanel.inspect.untrackedSessionAction'),
        overdueTodoTitle: (count) => t('agent.workPanel.inspect.overdueTodoTitle', { count }),
        overdueTodoDetail: (sample) => t('agent.workPanel.inspect.overdueTodoDetail', { sample }),
        overdueTodoAction: t('agent.workPanel.inspect.overdueTodoAction'),
      },
    });
    const sevRank = { high: 3, medium: 2, info: 1 } as const;
    return [...remoteItems, ...localItems].sort((a, b) => sevRank[b.severity] - sevRank[a.severity]).slice(0, 5);
  }, [remoteRadar, cards, sessions, evidences, actions, todos, gitBriefs, dismissedInspectionIds, t]);

  const handleRunInspectionAction = async (item: WorkInspectionItem) => {
    try {
      if (item.primaryAction === 'open_card' && item.cardId) selectWork(item.cardId);
      else if (item.primaryAction === 'mark_verifying' && item.cardId) {
        await manualTransitionWorkCard(item.cardId, 'verifying');
        toast.success(t('agent.workPanel.toastStatusUpdated', { status: t('agent.workPanel.status.verifying') }));
      } else if (item.primaryAction === 'mark_done' && item.cardId) {
        await manualTransitionWorkCard(item.cardId, 'done');
        toast.success(t('agent.workPanel.toastStatusUpdated', { status: t('agent.workPanel.status.done') }));
      } else if (item.primaryAction === 'promote_session' && item.sessionId) {
        const card = await promoteWorkSessionToCard(item.sessionId);
        selectWork(card.id);
        toast.success(t('agent.workPanel.toastSessionPromoted'));
      } else if (item.primaryAction === 'ask_butler_commit' && item.workspaceRoot) {
        await handoffToButlerTask(t('agent.workPanel.askButlerCommitPrompt', { path: item.workspaceRoot }), t('agent.workPanel.askButlerCommitTitle', { repo: shortWorkspaceName(item.workspaceRoot, t) }));
      } else if (item.primaryAction === 'ai_analyze_remote' && item.remoteKey) {
        const cand = remoteRadar.items.find((c) => c.key === item.remoteKey);
        if (cand) await analyzeRemoteCandidateWithButler(cand);
      } else if (item.primaryAction === 'import_remote' && item.remoteKey) {
        const cand = remoteRadar.items.find((c) => c.key === item.remoteKey);
        if (cand) { const card = await importRemoteCandidateToWorkCard(cand); selectWork(card.id); toast.success(t('agent.workPanel.remote.toastImported', { title: card.title })); }
      } else if (item.primaryAction === 'open_todos') setModule('todos');
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };

  const handleAskButlerReview = () => {
    const summaryLines = rows.filter((r) => r.group !== 'history').slice(0, 10).map((r) => `- [${r.group}] ${r.card.title} (${r.project})${r.digest ? `：${r.digest}` : ''}`);
    const dirtyLines = Object.values(gitBriefs).filter((g) => g.dirtyCount > 0).map((g) => `- ${shortWorkspaceName(g.workspaceRoot, t)} (${g.branch ?? 'HEAD'}): ${g.dirtyCount} uncommitted`);
    const remoteLines = formatRemoteRadarForButlerReview(remoteRadar);
    const prompt = [t('agent.workPanel.butlerInspectPromptIntro'), ...(summaryLines.length ? summaryLines : [t('agent.workPanel.butlerInspectNoActive')]), ...(dirtyLines.length ? ['', t('agent.workPanel.butlerInspectDirtyHeading'), ...dirtyLines] : []), ...(remoteLines.length ? ['', t('agent.workPanel.remote.butlerInspectHeading'), ...remoteLines] : [])].join('\n');
    void handoffToButlerTask(prompt, t('agent.workPanel.butlerInspectTaskTitle')).catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
  };

  const handleGroupDrop = (event: DragEvent<HTMLElement>, targetStatus: WorkQuickStatusKey | null) => {
    event.preventDefault(); setDropGroupKey(null);
    if (!targetStatus) return;
    const cardId = event.dataTransfer.getData('application/x-rcx-work-card-id');
    if (!cardId) return;
    void manualTransitionWorkCard(cardId, targetStatus).catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
  };

  const orphanActions = actions.filter((action) => action.state === 'awaiting_approval' && !cards.some((card) => card.id === action.todoId));

  const handleOpenSession = async (session: NativeWorkSessionRecord) => {
    if (session.controlMode === 'readonly') { setPreviewSession(session); return; }
    setActingSessionId(session.id);
    try { await openOrResumeWorkSession(session); }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { setActingSessionId(null); }
  };

  const createWork = async (start: boolean) => {
    if (draftKey !== newWorkDraftKey() || creating || !newGoal.trim() || !newWorkspace.trim()) return;
    if (!absoluteWorkspace(newWorkspace)) { setCreateError(t('agent.kanban.errorRequireAbsoluteDir')); return; }
    const accountScope = resolveButlerAccountScope();
    const runtimeScope = useCodexWorkspace.getState().scope;
    const assertAccount = captureButlerAccountGeneration();
    const profileId = start ? startProfile?.id : undefined;
    if (start && !profileId) { setCreateError(t('agent.kanban.errorSelectCodexProfile')); return; }
    const request = useNewWorkDrafts.getState().begin(draftKey);
    if (!request) return;
    const target = newWorkTarget.current;
    const assertCurrentAccount = () => {
      assertAccount();
      if (resolveButlerAccountScope() !== accountScope || useCodexWorkspace.getState().scope !== runtimeScope) {
        throw new Error(t('agent.kanban.errorAccountOrScopeSwitched'));
      }
    };
    try {
      const { goal, workspace } = request;
      const card = await useWorkLedger.getState().createCard({ requestId: request.id, title: goal.split('\n')[0].slice(0, 100), goal, stage: 'ready', priority: 3, projectKey: shortWorkspaceName(workspace, t) });
      assertCurrentAccount();
      await useWorkLedger.getState().upsertLink({ todoId: card.id, kind: 'kanban_card', externalId: card.id, project: card.state.projectKey, repo: workspace, rid: card.rid, headSha: null, title: t('agent.kanban.linkTitleWorkspace'), webUrl: null, stateSnapshot: 'workspace' });
      assertCurrentAccount();
      if (profileId) void beginWorkInvestigation(card, workspace, profileId).catch((error) => {
        if (draftKey === newWorkDraftKey() && newWorkMounted.current && target === newWorkTarget.current) toast.error(error instanceof Error ? error.message : String(error));
      });
      const unchanged = useNewWorkDrafts.getState().drafts[draftKey]?.revision === request.revision;
      useNewWorkDrafts.getState().finish(draftKey, request.id);
      if (!newWorkMounted.current || target !== newWorkTarget.current || !unchanged) return;
      selectWork(card.id);
      if (!profileId) toast.success(t('agent.kanban.toastWorkSaved'));
    } catch (error) { useNewWorkDrafts.getState().finish(draftKey, request.id, error instanceof Error ? error.message : String(error)); }
  };

  const renderRow = (row: (typeof rows)[number]) => (
    <WorkPanelRow
      key={row.card.id} card={row.card} session={row.session} nativeProfile={row.nativeProfile} observationKey={row.observationKey}
      group={row.group} project={row.project} source={row.source} hasDisplaySource={row.hasDisplaySource} digest={row.digest}
      customSummary={customSummaries[row.card.id]} provenance={row.provenance} statusBadgeText={row.statusBadgeText} updatedAt={row.updatedAt}
      roots={row.roots} gitBrief={row.gitBrief} quickStatus={row.quickStatus} hasAttention={row.attention} isLiveRunning={row.liveRunning}
      isManualLocked={row.isManualLocked} selected={selectedCardId === row.card.id} viewMode={effectiveLayout} actingSessionId={actingSessionId}
      onSelect={() => selectWork(row.card.id)} onViewResult={() => viewResult(row)} onOpenSession={(sess) => void handleOpenSession(sess)}
      onSnapshot={(snap, observed) => { if (row.session) updateNativeSnapshot(row.session.id, snap, observed); }}
    />
  );

  return (
    <div ref={boardRoot} className="work-first-board relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-3">
      <header className="rcx-glass-header flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line px-5 lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          {!standalone && butlerSidebarCollapsed ? <button type="button" onClick={toggleButlerSidebarCollapsed} title={t('agent.kanban.expandSidebarTitle')} aria-label={t('agent.kanban.expandSidebarAria')} className="rounded-lg p-1.5 text-ink-3 transition hover:bg-fill-hover hover:text-ink active:scale-[0.96]"><PanelLeft size={16} /></button> : null}
          <h1 className="text-base font-semibold text-ink">{t('agent.kanban.headerTitle')}</h1>
          <span className="rounded-full border border-line bg-surface-4 px-2 py-0.5 text-2xs font-medium tabular-nums text-ink-3 shadow-raise">{cards.length}</span>
        </div>
        {!poolOpen && !remoteOpen && !selectedCard && (
          <div className="work-board-entry-actions">
            <button type="button" aria-label={t('agent.workPanel.remote.entryBtnAria')} className="work-first-secondary-button" onClick={() => { setRemoteOpen(true); if (!remoteRadar.fetchedAt) void runWorkPanelSyncCycle({ forceRemote: true }); }}>
              <GitPullRequest size={14} />{t('agent.workPanel.remote.entryBtn')}
              {remoteRadar.actionableCount > 0 ? <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-2xs font-semibold tabular-nums text-primary">{remoteRadar.actionableCount}</span> : null}
            </button>
            <button type="button" className="work-first-secondary-button" onClick={() => setPoolOpen(true)}><History size={14} />{t('agent.kanban.addExistingSession')}</button>
            <button type="button" aria-expanded={newWorkOpen} className="work-first-primary-button" onClick={() => showNewWork(!newWorkOpen)}><Plus size={14} />{t('agent.kanban.newWorkBtn')}</button>
          </div>
        )}
      </header>
      <div ref={setToastViewport} className="max-h-[12%] shrink-0 overflow-y-auto" />
      {loading && !hydrated && <p role="status" className="shrink-0 px-5 py-2 text-sm text-ink-2 lg:px-6">{t('agent.kanban.readingRecords')}</p>}
      {lastError || sessionSyncError ? (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/30 bg-warning/10 px-5 py-2 text-xs text-ink lg:px-6">
          <span>{t('agent.kanban.cacheLoadNotice', { error: lastError || sessionSyncError || '' })}</span>
          <button type="button" aria-label={t('agent.kanban.retryReadAria')} className="shrink-0 text-primary hover:underline" onClick={() => { void hydrate(); if (sessionSyncError) void refreshSessions(false).catch(() => {}); }}>{t('common.retry')}</button>
        </div>
      ) : !hydrated && !loading ? (
        <div role="status" className="px-5 py-2 text-xs text-ink-2 lg:px-6">{t('agent.kanban.notReadYet')}<button type="button" onClick={() => void hydrate()} className="ml-2 text-primary">{t('agent.kanban.readRecordsBtn')}</button></div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={boardContent} data-detail-open={Boolean(selectedCard) || undefined} data-view-mode={effectiveLayout} className="work-first-board-content flex min-h-0 flex-1 flex-col">
          {poolOpen ? (
            <div className="min-h-0 flex-1 overflow-auto p-5">
              <WorkSessionImport scanning={scanningSessions} scanError={sessionSyncError} onRefresh={() => refreshSessions(false)} onSelectWork={(id) => { selectWork(id); setPoolOpen(false); }} onClose={() => setPoolOpen(false)} />
            </div>
          ) : remoteOpen ? (
            <div className="min-h-0 flex-1 overflow-auto p-5">
              <WorkRemoteRadarDrawer summary={remoteRadar} syncing={trackerSyncing} onRefresh={() => void runWorkPanelSyncCycle({ forceRemote: true })} onSelectWork={(id) => { selectWork(id); setRemoteOpen(false); }} onClose={() => setRemoteOpen(false)} />
            </div>
          ) : (
            <>
              {!newWorkOpen && (rows.length > 0 || inspectionItems.length > 0) && (
                <WorkInspectionStrip
                  activeCount={activeCount} queuedCount={queuedCount} attentionCount={counts.attention} resultsCount={resultsCount}
                  waitingExternalCount={counts.waiting_external} syncing={trackerSyncing || scanningSessions} lastSyncedAt={lastSyncedAt}
                  showFeatured={viewMode === 'kanban' || compactLayout || (waitFilter !== 'all' && waitFilter !== 'attention')}
                  visibleAttentionIds={new Set(filteredRows.filter((r) => r.group === 'attention').map((r) => r.card.id))}
                  visibleResultIds={new Set(filteredRows.filter((r) => r.group === 'results').map((r) => r.card.id))}
                  visibleCardIds={new Set(filteredRows.filter((r) => r.group !== 'history').map((r) => r.card.id))}
                  featured={featured ? { group: featured.group, cardTitle: featured.card.title, verifiedRecord: featured.verifiedRecord, text: featureText, actionLabel: featureAction, onOpen: openFeatured } : null}
                  inspectionItems={inspectionItems} onRunInspectionAction={(item) => void handleRunInspectionAction(item)}
                  onDismissInspection={dismissInspection} onSyncNow={() => void runWorkPanelSyncCycle({ forceGit: true, forceRemote: true })}
                  onAskButlerReview={handleAskButlerReview}
                />
              )}
              {newWorkOpen && (
                <WorkNewForm
                  goal={newGoal} workspace={newWorkspace} workspaceChoices={workspaceChoices} startProfiles={startProfiles}
                  startProfileId={startProfile?.id} hasInvestigator={hasInvestigator} creating={creating} choosingDirectory={choosingDirectory}
                  createError={createError} onChangeGoal={(val) => { newWorkTarget.current += 1; setNewGoal(val); }}
                  onChangeWorkspace={(val) => { newWorkTarget.current += 1; setNewWorkspace(val); }} onChooseDirectory={() => void chooseWorkDirectory()}
                  onChangeProfile={(profileId) => useNewWorkDrafts.getState().edit(draftKey, { profileId })} onOpenAcpHub={() => openAcpHub(null)}
                  onCreate={(start) => void createWork(start)} onClose={() => showNewWork(false)}
                />
              )}
              <div className="work-first-toolbar">
                <nav aria-label={t('agent.kanban.filterAria')} className="work-first-filter-track flex flex-wrap items-center gap-0.5">
                  {[
                    { key: 'all' as const, labelKey: 'agent.kanban.filter.all' as const, count: counts.all },
                    { key: 'attention' as const, labelKey: 'agent.kanban.filter.attention' as const, count: counts.attention },
                    { key: 'waiting_external' as const, labelKey: 'agent.kanban.filter.waitingExternal' as const, count: counts.waiting_external },
                    { key: 'paused' as const, labelKey: 'agent.kanban.filter.paused' as const, count: counts.paused },
                  ].map((item) => <button key={item.key} type="button" aria-pressed={waitFilter === item.key} onClick={() => setWaitFilter(item.key)} className="work-first-filter">{t(item.labelKey)}{item.count > 0 ? <span className="work-first-filter-count">{item.count}</span> : null}</button>)}
                </nav>
                <div className="flex items-center gap-1.5">
                  {!compactLayout && (
                    <div role="group" aria-label={t('agent.workPanel.viewModeAria')} className="work-view-switcher inline-flex items-center rounded-lg border border-line bg-surface-2 p-0.5">
                      <button type="button" aria-pressed={viewMode === 'list'} onClick={() => { setViewMode('list'); if (groupsScroller.current) groupsScroller.current.scrollTop = 0; }} className={`inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs transition ${viewMode === 'list' ? 'bg-surface-4 font-medium text-ink shadow-raise' : 'text-ink-3 hover:text-ink'}`}><LayoutList size={13} aria-hidden="true" /><span>{t('agent.workPanel.viewList')}</span></button>
                      <button type="button" aria-pressed={viewMode === 'kanban'} onClick={() => { setViewMode('kanban'); if (groupsScroller.current) groupsScroller.current.scrollTop = 0; }} className={`inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs transition ${viewMode === 'kanban' ? 'bg-surface-4 font-medium text-ink shadow-raise' : 'text-ink-3 hover:text-ink'}`}><SquareKanban size={13} aria-hidden="true" /><span>{t('agent.workPanel.viewKanban')}</span></button>
                    </div>
                  )}
                  <button type="button" onClick={() => setSearchOpen((value) => !value)} aria-expanded={searchOpen} aria-controls="work-first-search" className="work-first-view-button"><Search size={14} />{t('agent.kanban.searchBtn')}</button>
                </div>
              </div>
              <div ref={searchContainer} id="work-first-search" hidden={!searchOpen} className="px-5 pb-3 lg:px-6"><WorkContextSearch compact onSelectWork={selectWork} /></div>
              {orphanActions.length > 0 && <div role="status" className="px-5 pb-3 text-xs text-warning lg:px-6">{t('agent.kanban.orphanActionsNotice', { count: orphanActions.length })}<button type="button" className="ml-2 text-primary" onClick={() => void hydrate()}>{t('agent.kanban.rereadBtn')}</button></div>}
              <div ref={groupsScroller} className="work-first-groups min-h-0 flex-1 overflow-y-auto">
                <div role="region" aria-label={t('agent.kanban.boardAria')} className="work-control-columns" data-layout={effectiveLayout}>
                  {visibleGroups.map((group) => {
                    const groupRows = group.rows;
                    const canDrop = Boolean(group.dropTarget && effectiveLayout === 'kanban');
                    return (
                      <section key={group.key} aria-label={group.label} className="work-first-group" data-empty={!groupRows.length} data-stage={group.key}
                        data-drop-active={dropGroupKey === group.key || undefined}
                        onDragOver={canDrop ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropGroupKey !== group.key) setDropGroupKey(group.key); } : undefined}
                        onDragLeave={canDrop ? () => { if (dropGroupKey === group.key) setDropGroupKey(null); } : undefined}
                        onDrop={canDrop ? (e) => handleGroupDrop(e, group.dropTarget) : undefined}>
                        <div className="work-first-group-heading"><h2>{group.label}</h2><span>{groupRows.length}</span></div>
                        {groupRows.map(renderRow)}
                        {!groupRows.length && <p className="work-control-column-empty">{group.key === 'attention' ? t('agent.kanban.emptyAttention') : t('agent.kanban.emptyColumn')}</p>}
                      </section>
                    );
                  })}
                </div>
                {(filteredRows.some((row) => row.group === 'history') || effectiveLayout === 'kanban') && (
                  <details className="work-control-history" data-drop-active={dropGroupKey === 'history' || undefined}
                    onDragOver={effectiveLayout === 'kanban' ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropGroupKey !== 'history') setDropGroupKey('history'); } : undefined}
                    onDragLeave={effectiveLayout === 'kanban' ? () => { if (dropGroupKey === 'history') setDropGroupKey(null); } : undefined}
                    onDrop={effectiveLayout === 'kanban' ? (e) => handleGroupDrop(e, 'done') : undefined}>
                    <summary>{t('agent.kanban.historySummary', { count: filteredRows.filter((row) => row.group === 'history').length })}</summary>
                    <section aria-label={t('agent.kanban.historyAria')}>{filteredRows.filter((row) => row.group === 'history').map(renderRow)}</section>
                  </details>
                )}
                {filteredRows.length === 0 && hydrated && !loading && !lastError && !sessionSyncError && (
                  <div className="work-first-empty">
                    <Inbox size={28} className="text-ink-3" />
                    <h2 className="text-base font-medium text-ink">{cards.length ? t('agent.kanban.emptyFilteredTitle') : t('agent.kanban.emptyAllTitle')}</h2>
                    <p className="text-sm text-ink-3">{cards.length ? t('agent.kanban.emptyFilteredDesc') : t('agent.kanban.emptyAllDesc')}</p>
                    {cards.length > 0 && <button type="button" onClick={() => setWaitFilter('all')} className="text-sm text-primary">{t('agent.kanban.viewAllWork')}</button>}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        {selectedCard && (
          <div ref={detailContainer} tabIndex={-1} className="work-control-detail" onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); closeWork(); }
            if (event.key !== 'Tab' || (boardRoot.current?.clientWidth ?? 0) > 980) return;
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [tabindex="0"]')].filter((element) => element.getClientRects().length > 0);
            const first = controls[0]; const last = controls[controls.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }}>
            <WorkCardPortal key={selectedCard.id} card={selectedCard} layout="workspace"
              resultTarget={resultEntry?.id === selectedCard.id ? resultEntry.target : undefined}
              resultTurnId={resultEntry?.id === selectedCard.id ? resultEntry.turnId : undefined}
              resultSessionId={resultEntry?.id === selectedCard.id ? resultEntry.sessionId : undefined}
              resultRequest={resultEntry?.id === selectedCard.id ? resultEntry : undefined}
              onClose={closeWork} onSelectWork={selectWork} />
          </div>
        )}
      </div>
      {previewSession && <WorkSessionHistoryPreview session={previewSession} onClose={() => setPreviewSession(null)} />}
    </div>
  );
}
