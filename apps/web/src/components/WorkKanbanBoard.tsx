import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ChevronRight, History, Inbox, ListChecks, PanelLeft, Plus } from 'lucide-react';
import { openOrResumeWorkSession, parseWorkSessionProviderMeta } from '../agent/superAgentBridge';
import { manualTransitionWorkCard, reconcileAutoTrackedCardStages, runWorkPanelSyncCycle } from '../agent/workPanelTracker';
import { runWorkIntelligencePipeline } from '../agent/workIntelligenceRuntime';
import { formatRemoteRadarForButlerReview } from '../agent/workRemoteRadar';
import type { NativeWorkSessionRecord } from '../platform/desktopCommands';
import type { NativeWorkSnapshot } from '../platform/nativeWorkRuntime';
import { handoffToButlerTask } from '../lib/butlerTaskHandoff';
import { isTauriRuntime } from '../lib/http';
import { findWorkResultReply, pendingInvestigation, unresolvedWorkDelivery } from '../lib/nativeWorkResult';
import { distillWorkCardDigest, extractConciseSentences, resolveQuickStatusFromCard, workCardSignals, type WorkPanelViewMode, type WorkQuickStatusKey } from '../lib/workCardDigest';
import { buildCardEntityFootprint, buildTriageInboxItems, remoteWorkIncidentKey } from '../lib/workIntelligence';
import { buildRemoteRadarSummary, formatRemoteCardPulseText } from '../lib/workRemoteRadar';
import { workContextPathKey } from '../lib/workContext';
import { captureButlerAccountGeneration, captureButlerRuntimeAccountContext, subscribeButlerAccountSelection } from '../platform/butlerAccountReady';
import { openDesktopDialog } from '../platform/desktopDialog';
import { listenDesktopEvent } from '../platform/desktopEvents';
import { useI18n } from '../i18n';
import { compareLocaleText } from '../i18n/format';
import { useAcpAgents } from '../stores/acpAgents';
import { resolveButlerAccountScope, useButlerMemory } from '../stores/butlerMemory';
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
import WorkCardDelegateBar from './WorkCardDelegateBar';
import WorkCardPortal from './WorkCardPortal';
import WorkBoardToolbar, { type WorkFilter } from './WorkBoardToolbar';
import { useWorkBoardFilter } from './useWorkBoardFilter';
import WorkInspectionStrip from './WorkInspectionStrip';
import { AUTONOMY_MODE_LABELS, decisionHeadline, ISSUE_DESCRIPTION_KEYS, PENDING_DESCRIPTION_KEYS, SESSION_CONTROL_BADGES, shortWorkspaceName, WAIT_STATE_LABELS, WORK_GROUPS, WORK_KANBAN_STAGES, type WorkGroup } from './workKanbanConstants';
import WorkNewForm from './WorkNewForm';
import { moveWorkControlFocus, moveWorkItemFocus } from './workNavigation';
import WorkPanelRow from './WorkPanelRow';
import WorkSessionHistoryPreview from './WorkSessionHistoryPreview';
import WorkSessionImport from './WorkSessionImport';
import WorkTriageView from './WorkTriageView';
import { areNativeWorkSnapshotsEqual, nativeObservationKey } from './workSnapshotEquality';

export { AUTONOMY_MODE_LABELS, SESSION_CONTROL_BADGES, WAIT_STATE_LABELS, WORK_KANBAN_STAGES };

type WorkEntry = { id: string; target?: 'evidence' | 'reply'; turnId?: string; sessionId?: string };

export default function WorkKanbanBoard({ initialWork, standalone = false, defaultViewMode = 'kanban', externalProjectFilter }: { initialWork?: WorkEntry | null; standalone?: boolean; defaultViewMode?: WorkPanelViewMode; externalProjectFilter?: string } = {}) {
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

  const tabId = useId();
  const collapsedGroups = useWorkPanelView((state) => state.collapsedGroups);
  const toggleGroup = useWorkPanelView((state) => state.toggleGroupCollapsed);
  const activeSurface = useWorkPanelView((state) => state.activeSurface);
  const setActiveSurface = useWorkPanelView((state) => state.setActiveSurface);
  const explicitViewMode = useWorkPanelView((state) => state.viewMode);
  const viewMode: WorkPanelViewMode = explicitViewMode ?? defaultViewMode;
  const setViewMode = useWorkPanelView((state) => state.setViewMode);
  const manualOverrides = useWorkPanelView((state) => state.manualOverrides);
  const customSummaries = useWorkPanelView((state) => state.customSummaries);
  const gitBriefs = useWorkPanelView((state) => state.gitBriefs);
  const githubRadar = useWorkPanelView((state) => state.githubRadar);
  const episodicMemory = useWorkPanelView((state) => state.episodicMemory);
  const triageAnnotations = useWorkPanelView((state) => state.triageAnnotations);
  const preparedBriefs = useWorkPanelView((state) => state.preparedBriefs);
  const cardCompletionNotes = useWorkPanelView((state) => state.cardCompletionNotes);
  const triageRunning = useWorkPanelView((state) => state.triageRunning);
  const preInvestigatingCount = useWorkPanelView((state) => state.preInvestigatingCount);
  const trackerSyncing = useWorkPanelView((state) => state.syncing);
  const focusWorkId = useWorkPanelView((state) => state.focusWorkId);
  const adoConfig = useWorkbench((state) => state.config);
  const adoError = useWorkbench((state) => state.error);
  const adoLastRefresh = useWorkbench((state) => state.lastRefresh);
  const adoWorkItems = useWorkbench((state) => state.workItems);
  const adoPrs = useWorkbench((state) => state.prs);
  const adoBuilds = useWorkbench((state) => state.builds);
  const butlerMemories = useButlerMemory((state) => state.memories);
  const memoryPaused = useButlerMemory((state) => state.memoryPaused);

  const [projectFilter, setProjectFilter] = useState(externalProjectFilter ?? '');
  useEffect(() => { if (externalProjectFilter !== undefined) setProjectFilter(externalProjectFilter); }, [externalProjectFilter]);
  const [waitFilter, setWaitFilter] = useState<WorkFilter>('all');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [resultEntry, setResultEntry] = useState<WorkEntry | null>(null);
  const consumedEntry = useRef<WorkEntry | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);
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
  const newWorkTrigger = useRef<HTMLButtonElement>(null);
  const importTrigger = useRef<HTMLButtonElement>(null);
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
      setNativeSnapshots({}); setNativeEventVersions({}); setSelectedCardId(null); setMultiSelectedIds([]); setResultEntry(null);
      setProjectFilter(''); setWaitFilter('all'); setSearchOpen(false);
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

  const showNewWork = (open: boolean, restoreFocus = true) => {
    newWorkTarget.current += 1;
    directoryRequest.current += 1;
    setChoosingDirectory(false);
    if (open) { setActiveSurface('my-work'); setSearchOpen(false); }
    setNewWorkOpen(open);
    if (!open && restoreFocus) requestAnimationFrame(() => newWorkTrigger.current?.focus({ preventScroll: true }));
  };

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

  useEffect(() => {
    if (!focusWorkId || !hydrated) return;
    if (cards.some((card) => card.id === focusWorkId)) {
      setActiveSurface('my-work');
      setSelectedCardId(focusWorkId);
    }
    useWorkPanelView.getState().setFocusWorkId(null);
  }, [focusWorkId, hydrated, cards, setActiveSurface]);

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
  }, [selectedCardId, searchOpen, poolOpen, activeSurface, newWorkOpen]);

  const remoteRadar = useMemo(() => buildRemoteRadarSummary({
    adoConfigured: Boolean(adoConfig?.adoBase), adoAccount: adoConfig?.account ?? '', adoError, adoLastRefresh,
    adoWorkItems, adoPrs, adoBuilds, githubRadar, cards, links, sessions, gitBriefs, todayKey: todayKey(),
  }), [adoConfig, adoError, adoLastRefresh, adoWorkItems, adoPrs, adoBuilds, githubRadar, cards, links, sessions, gitBriefs]);

  const triageItems = useMemo(() => buildTriageInboxItems({
    remoteSummary: remoteRadar, cards, links, sessions, todos, gitBriefs, episodicMemory,
    aiAnnotations: triageAnnotations, longTermMemories: memoryPaused ? [] : butlerMemories, accountScope: selectedAccountScope,
  }), [remoteRadar, cards, links, sessions, todos, gitBriefs, episodicMemory, triageAnnotations, butlerMemories, memoryPaused, selectedAccountScope, locale]);

  const boardCards = useMemo(
    () => cards.filter((c) => c.state.waitState !== 'canceled'),
    [cards],
  );

  const openCommittedCards = useMemo(
    () => boardCards.filter((c) => !c.done && c.state.stage !== 'done'),
    [boardCards],
  );

  const actionableTriageCount = useMemo(
    () => triageItems.filter((item) => item.recommendation !== 'ignore_resolved').length,
    [triageItems],
  );

  const rows = useMemo(() => boardCards.map((card) => {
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
    const { latestEvidence, verifiedRecord, observedIssue } = workCardSignals(card, cardSessions, evidences);
    const manualLock = manualOverrides[card.id];
    const remotePulse = remoteRadar.cardPulses[card.id];
    const brief = preparedBriefs[card.id];
    const remotePulseText = formatRemoteCardPulseText(remotePulse, {
      ciFailed: (ref, checks) => {
        const item = remotePulse.primaryItem;
        if (brief && !brief.dismissedAt && !brief.dispatchedAt && brief.webUrl === item.webUrl
          && brief.incidentKey === remoteWorkIncidentKey(card.id, item)
          && item.failedCheckNames.every((name) => brief.failedChecks?.includes(name))) {
          return brief.headline;
        }
        return t('agent.workPanel.remote.cardDigestCiFailed', { ref, checks });
      },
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
    const cardLinks = links.filter((link) => link.todoId === card.id);
    const boundRoot = cardLinks.find((link) => link.kind === 'kanban_card' && link.stateSnapshot === 'workspace')?.repo;
    const roots = [...new Set([...cardSessions.map((item) => item.workspaceRoot), boundRoot].filter((value): value is string => Boolean(value)))];
    const gitBrief = roots.map((r) => gitBriefs[workContextPathKey(r)]).find(Boolean) ?? null;
    const completionNote = cardCompletionNotes[card.id] ?? null;
    const entityFootprint = buildCardEntityFootprint({
      card, cardSessions, cardLinks, remotePulse, gitBrief, completionNote,
    });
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
      !manualLock && !snapshot?.admissionWait && group !== 'active' && group !== 'history' && !waiting && !observedIssue && !pending.length && !remotePulse
      && (snapshot?.runtimeStatus === 'unknown' || snapshot?.connectionStatus === 'unknown' || (!snapshot && (session?.runtimeStatus === 'unknown' || card.state.stage === 'in_progress'))),
    );
    const statusBadgeText = isUnverifiedStatus ? t('agent.kanban.status.unverifiedExecution') : null;
    const evidenceLabel = latestEvidence && (verifiedRecord
      ? t(latestEvidence.passed ? 'agent.kanban.evidence.verifiedPassed' : 'agent.kanban.evidence.verifiedFailed')
      : latestEvidence.kind === 'agent_report' ? t('agent.kanban.evidence.agentNote') : t('agent.kanban.evidence.recentRecord'));
    const pendingStart = pendingInvestigation(snapshot);
    const stoppedText = group === 'stopped' && card.state.waitState !== 'paused' ? t('agent.kanban.situation.stopped') : null;
    const fallbackText = group === 'history' ? t('agent.kanban.situation.noCurrentEvidence')
      : (group === 'results' && completionNote) ? completionNote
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
    const provenance = group !== 'stopped' && !reason && !pendingStart && !snapshot?.admissionWait && !waiting
      && (evidenceLabel || (group === 'results' ? completionNote : null));
    const manualReview = manualLock && card.state.stage === 'verifying' && card.state.waitState === 'none';
    const reviewBeforeDone = !card.done && (attention || (liveRunning && !manualReview));
    const quickStatus = resolveQuickStatusFromCard(card, {
      hasLiveRunning: liveRunning && !manualReview,
      hasAttention: attention,
      isStopped: group === 'stopped',
      group,
      isManualLocked: Boolean(manualLock),
    });

    return {
      card, cardSessions, session, nativeProfile, observationKey, snapshot, latestEvidence, verifiedRecord, observedIssue, pending,
      group, project, source, hasDisplaySource, digest, provenance, statusBadgeText, updatedAt, roots, gitBrief, entityFootprint, decision, reason,
      resultReply, uncertain, opening, attention, liveRunning, quickStatus, reviewBeforeDone, isManualLocked: Boolean(manualLock),
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt || compareLocaleText(a.card.id, b.card.id, locale)), [
    boardCards, sessions, links, evidences, actions, nativeSnapshots, nativeEventVersions, startTrials, selectedAccountScope, manualOverrides, customSummaries, cardCompletionNotes, gitBriefs, remoteRadar, preparedBriefs, locale, t,
  ]);

  const effectiveLayout = compactLayout || viewMode === 'list' ? 'list' : 'kanban';
  const { project, projects, scoped, workIds, counts, filteredRows } = useWorkBoardFilter(rows, projectFilter, waitFilter);
  const chooseProject = (name: string) => {
    setProjectFilter(name);
    if (groupsScroller.current) groupsScroller.current.scrollTop = 0;
  };
  const clearFilters = () => {
    setWaitFilter('all'); chooseProject('');
    requestAnimationFrame(() => boardContent.current?.querySelector<HTMLButtonElement>('.work-first-filter[aria-pressed="true"]')?.focus());
  };
  const visibleGroups = WORK_GROUPS.map((group) => ({ ...group, label: t(group.labelKey), rows: filteredRows.filter((row) => row.group === group.key) }))
    .filter((group) => group.rows.length > 0 || (waitFilter === 'all' && effectiveLayout === 'kanban' && group.key !== 'stopped'));
  if (effectiveLayout === 'list') {
    const priority = ['attention', 'results', 'active', 'saved', 'stopped'];
    visibleGroups.sort((first, second) => priority.indexOf(first.key) - priority.indexOf(second.key));
  }
  const selectedCard = cards.find((card) => card.id === selectedCardId) ?? null;
  const activeCount = scoped.filter((row) => row.group === 'active' && row.card.state.waitState !== 'waiting_external').length;
  const queuedCount = scoped.filter((row) => row.snapshot?.admissionWait && row.snapshot.admissionWait.reason !== 'recovery_required').length;
  const featured = filteredRows.find(row => row.group === 'attention' && row.decision)
    ?? filteredRows.find(row => row.group === 'attention') ?? filteredRows.find(row => row.group === 'results');
  const rawFeatureText = featured && (featured.reason || featured.latestEvidence?.summary || featured.latestEvidence?.title || featured.resultReply?.text || featured.card.state.nextStep || featured.digest || featured.card.title);
  const featureText = rawFeatureText ? extractConciseSentences(rawFeatureText, { maxSentences: 2, maxChars: 120 }) || rawFeatureText : '';
  const viewResult = (row: (typeof rows)[number]) => selectWork(row.card.id,
    row.latestEvidence ? 'evidence' : row.resultReply ? 'reply' : undefined, row.resultReply?.turnId ?? undefined, row.snapshot?.sessionId);
  const featureAction = featured?.uncertain ? t('agent.kanban.featureAction.verifyDelivery') : featured?.decision?.method === 'item/tool/requestUserInput' ? t('agent.kanban.featureAction.answerQuestion')
    : featured?.decision || featured?.pending.length ? t('agent.kanban.featureAction.viewRequest') : featured?.group === 'results' ? t('agent.kanban.featureAction.viewResult') : t('agent.kanban.featureAction.viewBlocker');
  const openFeatured = () => {
    if (!featured) return;
    if (featured.decision && !featured.uncertain) {
      const row = boardContent.current?.querySelector(`[data-card-id="${CSS.escape(featured.card.id)}"]`);
      const section = row?.querySelector<HTMLElement>(`[data-native-decision-id="${CSS.escape(featured.decision.id)}"]`);
      if (section?.getClientRects().length) {
        section.scrollIntoView({ block: 'nearest' });
        const input = section.querySelector<HTMLElement>('select:not(:disabled), input:not(:disabled)');
        section.tabIndex = -1;
        (input ?? section).focus({ preventScroll: true });
        return;
      }
    }
    if (featured.group === 'results') viewResult(featured); else selectWork(featured.card.id);
  };

  useEffect(() => {
    const timer = setTimeout(() => { void runWorkIntelligencePipeline(); }, 500);
    return () => clearTimeout(timer);
  }, [remoteRadar, cards.length, sessions.length, gitBriefs]);

  const handleAskButlerReview = () => {
    const summaryLines = rows.flatMap((r) => r.group === 'history' ? [] : [
      `- [${t(`agent.kanban.group.${r.group}`)}] ${r.card.title} (${r.project})${r.digest ? ` · ${r.digest}` : ''}`,
    ]).slice(0, 10);
    const dirtyLines = Object.values(gitBriefs).filter((g) => g.dirtyCount > 0 && !g.isWorktree).map((g) =>
      `- ${shortWorkspaceName(g.workspaceRoot, t)} (${g.branch ?? 'HEAD'}) · ${t('agent.workPanel.dirtyFilesChip', { count: g.dirtyCount })}`);
    const remoteLines = formatRemoteRadarForButlerReview(remoteRadar);
    const prompt = [t('agent.workPanel.butlerInspectPromptIntro'), ...(summaryLines.length ? summaryLines : [t('agent.workPanel.butlerInspectNoActive')]), ...(dirtyLines.length ? ['', t('agent.workPanel.butlerInspectDirtyHeading'), ...dirtyLines] : []), ...(remoteLines.length ? ['', t('agent.workPanel.remote.butlerInspectHeading'), ...remoteLines] : [])].join('\n');
    void handoffToButlerTask(prompt, t('agent.workPanel.butlerInspectTaskTitle')).catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
  };

  const handleGroupDrop = (event: DragEvent<HTMLElement>, targetStatus: WorkQuickStatusKey | null) => {
    event.preventDefault(); setDropGroupKey(null);
    if (!targetStatus) return;
    const cardId = event.dataTransfer.getData('application/x-rcx-work-card-id');
    const row = filteredRows.find(item => item.card.id === cardId);
    if (!row) return;
    if (targetStatus === 'done' && row.reviewBeforeDone) {
      selectWork(cardId);
      toast.info(t('agent.workPanel.row.reviewFirst'));
      return;
    }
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

  const toggleMultiSelect = useCallback((cardId: string) => {
    setMultiSelectedIds((prev) => (prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId]));
  }, []);

  const selectedDelegateRefs = useMemo(() => {
    if (multiSelectedIds.length === 0) return [];
    const byId = new Map(rows.map((r) => [r.card.id, r]));
    return multiSelectedIds
      .map((id) => byId.get(id))
      .filter((row): row is (typeof rows)[number] => Boolean(row && !row.card.done))
      .map((row) => ({
        id: row.card.id,
        title: row.card.title,
        project: row.project,
        stage: row.card.state.stage,
        priority: row.card.priority,
        waitState: row.card.state.waitState,
        due: row.card.due,
        remoteSummary: row.digest || null,
      }));
  }, [multiSelectedIds, rows]);

  const renderRow = (row: (typeof rows)[number]) => (
    <WorkPanelRow
      key={row.card.id} card={row.card} session={row.session} nativeProfile={row.nativeProfile} observationKey={row.observationKey}
      group={row.group} project={row.project} source={row.source} hasDisplaySource={row.hasDisplaySource} digest={row.digest}
      customSummary={customSummaries[row.card.id]} provenance={row.provenance} statusBadgeText={row.statusBadgeText} updatedAt={row.updatedAt}
      roots={row.roots} gitBrief={row.gitBrief} entityFootprint={row.entityFootprint} preparedBrief={preparedBriefs[row.card.id]}
      quickStatus={row.quickStatus} hasAttention={row.attention} isLiveRunning={row.liveRunning} reviewBeforeDone={row.reviewBeforeDone}
      isManualLocked={row.isManualLocked} selected={selectedCardId === row.card.id}
      multiSelected={multiSelectedIds.includes(row.card.id)} onToggleMultiSelect={() => toggleMultiSelect(row.card.id)}
      viewMode={effectiveLayout} actingSessionId={actingSessionId}
      onSelect={() => selectWork(row.card.id)} onViewResult={() => viewResult(row)} onOpenSession={(sess) => void handleOpenSession(sess)}
      onSnapshot={(snap, observed) => { if (row.session) updateNativeSnapshot(row.session.id, snap, observed); }}
    />
  );

  const empty = !rows.length && waitFilter === 'all' && hydrated && !loading && !lastError && !sessionSyncError;
  const startHere = empty && activeSurface === 'my-work' && !newWorkOpen && !searchOpen;
  const entryActions = !poolOpen && !selectedCard && (
    <div className="work-board-entry-actions">
      <button type="button" ref={importTrigger} className="work-first-secondary-button" title={t('agent.kanban.addExistingSession')}
        aria-label={t('agent.kanban.addExistingSession')} onClick={() => setPoolOpen(true)}>
        <History size={15} aria-hidden="true" /><span>{t('agent.kanban.addExistingSession')}</span>
      </button>
      <button type="button" ref={newWorkTrigger} aria-expanded={activeSurface === 'my-work' && newWorkOpen}
        className="work-first-primary-button" aria-label={t('agent.kanban.newWorkBtn')}
        title={t(activeSurface === 'my-work' && newWorkOpen ? 'agent.kanban.closeNewFormAria' : 'agent.kanban.newWorkBtn')}
        onClick={() => showNewWork(activeSurface !== 'my-work' || !newWorkOpen)}>
        <Plus size={15} aria-hidden="true" /><span>{t('agent.kanban.newWorkBtn')}</span>
      </button>
    </div>
  );

  return (
    <div ref={boardRoot} className="work-first-board relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-3">
      <header className="rcx-glass-header flex h-[52px] min-h-[52px] shrink-0 items-center justify-between border-b border-line">
        <div className="flex h-full min-w-0 items-center gap-2.5">
          {!standalone && butlerSidebarCollapsed ? <button type="button" onClick={toggleButlerSidebarCollapsed} title={t('agent.kanban.expandSidebarTitle')} aria-label={t('agent.kanban.expandSidebarAria')} className="rounded-lg p-1.5 text-ink-3 transition hover:bg-fill-hover hover:text-ink active:scale-[0.96]"><PanelLeft size={16} /></button> : null}
          <h1 className="sr-only">{t('agent.kanban.headerTitle')}</h1>
          <div role="tablist" aria-label={t('agent.workPanel.surfaceTabsAria')} className="work-surface-tabs" onKeyDown={moveWorkControlFocus}>
            <button
              type="button"
              role="tab" id={`${tabId}-my-work`} aria-controls={tabId}
              tabIndex={activeSurface === 'my-work' ? 0 : -1}
              aria-selected={activeSurface === 'my-work'}
              onClick={() => { setActiveSurface('my-work'); setPoolOpen(false); }}
            >
              <span>{t('agent.kanban.headerTitle')}</span>
            </button>
            <button
              type="button"
              role="tab" id={`${tabId}-triage`} aria-controls={tabId}
              tabIndex={activeSurface === 'triage' ? 0 : -1}
              aria-selected={activeSurface === 'triage'}
              onClick={() => {
                setActiveSurface('triage');
                setPoolOpen(false);
                if (!remoteRadar.fetchedAt) void runWorkPanelSyncCycle({ forceRemote: true });
              }}
            >
              <span>{t('agent.workPanel.triage.tabLabel')}</span>
              {actionableTriageCount > 0 ? (
                <span className="rounded-full bg-fill-2 px-1.5 text-2xs font-medium tabular-nums text-ink-2">
                  {actionableTriageCount}
                </span>
              ) : null}
            </button>
          </div>
        </div>
        {!startHere && entryActions}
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
        <div ref={boardContent} role="tabpanel" id={tabId} aria-labelledby={`${tabId}-${activeSurface}`} data-detail-open={Boolean(selectedCard) || undefined} data-view-mode={effectiveLayout} className="work-first-board-content flex min-h-0 flex-1 flex-col">
          {poolOpen ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-auto px-3 py-4 sm:px-6">
              <WorkSessionImport scanning={scanningSessions} scanError={sessionSyncError} onRefresh={() => refreshSessions(false)} onSelectWork={(id) => { selectWork(id); setPoolOpen(false); setActiveSurface('my-work'); }} onClose={() => { setPoolOpen(false); requestAnimationFrame(() => importTrigger.current?.focus()); }} />
            </div>
          ) : activeSurface === 'triage' ? (
            <WorkTriageView
              items={triageItems} openCards={openCommittedCards} remoteSummary={remoteRadar}
              syncing={trackerSyncing || scanningSessions} triageRunning={triageRunning}
              onRefresh={() => void runWorkPanelSyncCycle({ forceGit: true, forceRemote: true })}
              onSelectCard={(id) => { setActiveSurface('my-work'); selectWork(id); }}
              onPreviewSession={(sess) => setPreviewSession(sess)}
            />
          ) : (
            <>
              {!newWorkOpen && rows.length > 0 && (
                <WorkInspectionStrip
                  activeCount={activeCount} queuedCount={queuedCount} attentionCount={counts.attention} resultsCount={counts.results}
                  waitingExternalCount={counts.waiting_external} syncing={trackerSyncing || scanningSessions} preInvestigatingCount={preInvestigatingCount}
                  showFeatured={waitFilter === 'all' && (viewMode === 'kanban' || compactLayout || !!featured?.decision)}
                  featured={featured ? { group: featured.group, cardTitle: featured.card.title, verifiedRecord: featured.verifiedRecord, text: featureText, actionLabel: featureAction, onOpen: openFeatured } : null}
                  onSyncNow={() => void runWorkPanelSyncCycle({ forceGit: true, forceRemote: true })}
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
              <WorkBoardToolbar
                key={selectedAccountScope} project={project} projects={projects} workIds={workIds} onProject={chooseProject}
                counts={counts} filter={waitFilter} compact={compactLayout} layout={viewMode}
                onFilter={(filter) => { setWaitFilter(filter); if (groupsScroller.current) groupsScroller.current.scrollTop = 0; }}
                onLayout={(layout) => { setViewMode(layout); if (groupsScroller.current) groupsScroller.current.scrollTop = 0; }}
                searchOpen={searchOpen} searchContainer={searchContainer} onSelectWork={selectWork}
                setSearchOpen={open => { if (open && newWorkOpen) showNewWork(false, false); setSearchOpen(open); }}
              />
              {orphanActions.length > 0 && <div role="status" className="px-5 pb-3 text-xs text-warning lg:px-6">{t('agent.kanban.orphanActionsNotice', { count: orphanActions.length })}<button type="button" className="ml-2 text-primary" onClick={() => void hydrate()}>{t('agent.kanban.rereadBtn')}</button></div>}
              <div ref={groupsScroller} onKeyDown={moveWorkItemFocus} className="work-first-groups min-h-0 flex-1 overflow-y-auto" data-empty={empty || undefined}>
                <div role="region" aria-label={t('agent.kanban.boardAria')} className="work-control-columns" data-layout={effectiveLayout} data-filtered={waitFilter !== 'all' || undefined}>
                  {visibleGroups.map((group) => {
                    const groupRows = group.rows;
                    const canDrop = Boolean(group.dropTarget && effectiveLayout === 'kanban');
                    const collapsible = effectiveLayout === 'list' && waitFilter === 'all' && !project;
                    const collapsed = collapsible && !!collapsedGroups[group.key];
                    return (
                      <section key={group.key} aria-label={group.label} className="work-first-group" data-empty={!groupRows.length} data-stage={group.key} data-collapsed={collapsed || undefined}
                        data-drop-active={dropGroupKey === group.key || undefined}
                        onDragOver={canDrop ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropGroupKey !== group.key) setDropGroupKey(group.key); } : undefined}
                        onDragLeave={canDrop ? (e) => { if (dropGroupKey === group.key && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropGroupKey(null); } : undefined}
                        onDrop={canDrop ? (e) => handleGroupDrop(e, group.dropTarget) : undefined}>
                        <div className="work-first-group-heading">
                          <h2>{collapsible ? (
                            <button type="button" aria-expanded={!collapsed} onClick={() => toggleGroup(group.key)}>
                              <ChevronRight size={14} aria-hidden="true" />{group.label}
                            </button>
                          ) : group.label}</h2>
                          <span>{groupRows.length}</span>
                        </div>
                        {groupRows.map(renderRow)}
                        {!groupRows.length && <p className="work-control-column-empty">{group.key === 'attention' ? t('agent.kanban.emptyAttention') : t('agent.kanban.emptyColumn')}</p>}
                      </section>
                    );
                  })}
                </div>
                {(filteredRows.some((row) => row.group === 'history') || (effectiveLayout === 'kanban' && waitFilter === 'all')) && (
                  <details className="work-control-history" open={!!project && filteredRows.length > 0 && filteredRows.every(row => row.group === 'history')}
                    data-drop-active={dropGroupKey === 'history' || undefined}
                    onDragOver={effectiveLayout === 'kanban' ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropGroupKey !== 'history') setDropGroupKey('history'); } : undefined}
                    onDragLeave={effectiveLayout === 'kanban' ? () => { if (dropGroupKey === 'history') setDropGroupKey(null); } : undefined}
                    onDrop={effectiveLayout === 'kanban' ? (e) => handleGroupDrop(e, 'done') : undefined}>
                    <summary><ChevronRight size={14} aria-hidden="true" />{t('agent.kanban.historySummary', { count: filteredRows.filter((row) => row.group === 'history').length })}</summary>
                    <section aria-label={t('agent.kanban.historyAria')}>{filteredRows.filter((row) => row.group === 'history').map(renderRow)}</section>
                  </details>
                )}
                {filteredRows.length === 0 && !newWorkOpen && !searchOpen && hydrated && !loading && !lastError && !sessionSyncError && (
                  <div className="work-first-empty">
                    {empty ? <span className="work-empty-sheet"><ListChecks size={26} aria-hidden="true" /></span> : <Inbox size={28} className="text-ink-3" aria-hidden="true" />}
                    <h2 className="text-base font-medium text-ink">{empty ? t('agent.kanban.emptyAllTitle') : t('agent.kanban.emptyFilteredTitle')}</h2>
                    <p className="text-sm text-ink-3">{empty ? t('agent.kanban.emptyAllDesc') : t('agent.kanban.emptyFilteredDesc')}</p>
                    {empty ? entryActions : <button type="button" onClick={clearFilters} className="work-first-secondary-button">{t('agent.kanban.viewAllWork')}</button>}
                  </div>
                )}
              </div>
              {!selectedCard && selectedDelegateRefs.length > 0 && (
                <WorkCardDelegateBar
                  selectedRefs={selectedDelegateRefs}
                  onRemoveRef={(id) => setMultiSelectedIds((prev) => prev.filter((item) => item !== id))}
                  onClearSelection={() => setMultiSelectedIds([])}
                />
              )}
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
