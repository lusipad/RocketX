import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Bell,
  Blocks,
  BookOpen,
  Bot,
  CalendarClock,
  ChevronRight,
  Cpu,
  FolderMinus,
  FolderOpen,
  GitPullRequest,
  Inbox,
  Loader2,
  SquarePen,
  Pin,
  PinOff,
  SlidersHorizontal,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  MessagesSquare,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentSessionStatus } from '../agent/session';
import { openCodexNewThread, openCodexSurface } from '../agent/codexTransfer';
import { useI18n, type MessageKey, type TranslateFn } from '../i18n';
import { isAttentionUnread } from '../lib/agentAttention';
import { getServerBase, isTauriRuntime } from '../lib/client';
import { clusterRecurrentVetoReasons } from '../lib/ketchupFeed';
import { moveListFocus } from '../lib/listFocus';
import { pinyinMatch, usePinyinReady } from '../lib/pinyin';
import { openDesktopDialog } from '../platform/desktopDialog';
import {
  type HostedSessionItem,
  useHostedSessionItems,
} from '../lib/hostedSessions';
import {
  environmentIsBusy,
  findEnvironmentByPath,
  normalizeEnvironmentPath,
  useAgentEnvironments,
} from '../stores/agentEnvironments';
import { useAuth } from '../stores/auth';
import { useAcpAgents } from '../stores/acpAgents';
import { useAgentAttention } from '../stores/agentAttention';
import { useButlerCognition } from '../stores/butlerCognition';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useChat } from '../stores/chat';
import { isSystemCodexWorkspace, useCodexWorkspace } from '../stores/codexWorkspace';
import { useSharedAgent } from '../stores/sharedAgent';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useVetoFeedback } from '../stores/vetoFeedback';
import { useWorkLedger } from '../stores/workLedger';
import BotRosterStrip from './BotRosterStrip';
import ProactiveChecksControl from './ProactiveChecksControl';
import BotStudioDrawer from './BotStudioDrawer';
import ButlerProjectConfigDialog, { type ButlerProjectConfigPatch } from './ButlerProjectConfigDialog';
import ButlerQuotaQuickPill from './ButlerQuotaQuickPill';
import { ConfirmDialog } from './Dialog';
import ThreadDraftMark from './ThreadDraftMark';
import { roomAiThreadIds } from '../lib/roomAiThreads';
import { shortcutKeyOf } from '../lib/shortcutKey';
import { beginButlerNavigation, visitConversation, withThreadTransition } from './threadNavigation';
import { useKetchupCounts } from './KetchupConversationBanner';

const THREAD_PREVIEW_LIMIT = 5;
const RECENT_DONE_WINDOW_MS = 24 * 60 * 60 * 1_000;

type FoldedSignalBucket = 'needs_you' | 'working' | 'done';

const SIGNAL_PRIORITY: Record<FoldedSignalBucket, number> = {
  needs_you: 3,
  working: 2,
  done: 1,
};

function foldSignalBucket(
  current: FoldedSignalBucket | undefined,
  incoming: FoldedSignalBucket | null | undefined,
): FoldedSignalBucket | undefined {
  if (!incoming) return current;
  if (!current || SIGNAL_PRIORITY[incoming] > SIGNAL_PRIORITY[current]) {
    return incoming;
  }
  return current;
}

function signalDotClass(bucket: FoldedSignalBucket): string {
  if (bucket === 'needs_you') {
    return 'h-2 w-2 shrink-0 self-center rounded-full bg-amber-500 animate-pulse motion-reduce:animate-none';
  }
  if (bucket === 'working') {
    return 'h-2 w-2 shrink-0 self-center rounded-full bg-sky-500/80';
  }
  return 'h-2 w-2 shrink-0 self-center rounded-full bg-emerald-500';
}

function signalBucketTitle(bucket: FoldedSignalBucket, t: TranslateFn): string {
  if (bucket === 'needs_you') return t('agent.attention.bucketNeedsYou');
  if (bucket === 'working') return t('agent.attention.bucketWorking');
  return t('agent.attention.bucketDone');
}

const HOSTED_SESSION_STATUS_KEYS: Record<AgentSessionStatus, MessageKey> = {
  starting: 'butler.history.hosted.status.starting',
  ready: 'butler.history.hosted.status.ready',
  running: 'butler.history.hosted.status.running',
  'waiting-approval': 'butler.history.hosted.status.waitingApproval',
  interrupted: 'butler.history.hosted.status.interrupted',
  ended: 'butler.history.hosted.status.ended',
};

interface HostedSessionGroup {
  key: string;
  label: string;
  projectPath?: string;
  sessions: HostedSessionItem[];
  lastUpdated: number;
  activeCount: number;
}

function threadTitle(name: string | null, preview: string, t: TranslateFn): string {
  return name?.trim() || preview.trim() || t('butler.history.newChatFallback');
}

function workspaceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

function workspaceKey(path: string): string {
  return normalizeEnvironmentPath(path);
}

function ageLabel(timestamp: number, t: TranslateFn): string {
  const elapsed = Math.max(0, Date.now() - timestamp * 1_000);
  if (elapsed < 60_000) return t('butler.history.justNow');
  if (elapsed < 3_600_000) return t('butler.history.ageMinutes', { count: Math.floor(elapsed / 60_000) });
  if (elapsed < 86_400_000) return t('butler.history.ageHours', { count: Math.floor(elapsed / 3_600_000) });
  return t('butler.history.ageDays', { count: Math.floor(elapsed / 86_400_000) });
}

function savedPins(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

export default function ButlerConversationHistory({ onNavigate }: { onNavigate?: () => void }) {
  const { t, tp, locale } = useI18n();
  const userId = useAuth((state) => state.user?._id);
  const localMode = useAuth((state) => state.localMode);
  const botAccountScope = useAuth(() => resolveButlerAccountScope());
  const activeView = useUI((state) => state.butlerView);
  const aiRuntimeProvider = useUI((state) => state.aiRuntimeProvider);
  const setButlerView = useUI((state) => state.setButlerView);
  const selectedHostedSessionKey = useUI((state) => state.selectedHostedSessionKey);
  const setSelectedHostedSessionKey = useUI((state) => state.setSelectedHostedSessionKey);
  const setModule = useUI((state) => state.setModule);
  const setWorkbenchTab = useUI((state) => state.setWorkbenchTab);
  const hostedSessionsByKey = useSharedAgent((state) => state.sessions);
  const hostedRemoteCardsByKey = useSharedAgent((state) => state.remoteCards);
  const rooms = useChat((state) => state.rooms);
  const subscriptions = useChat((state) => state.subscriptions);
  const workspaceRoot = useCodexWorkspace((state) => state.workspaceRoot);
  const workspaceRoots = useCodexWorkspace((state) => state.workspaceRoots);
  const defaultWorkspaceRoot = useCodexWorkspace((state) => state.defaultWorkspaceRoot);
  const butlerWorkspaceRoot = useCodexWorkspace((state) => state.butlerWorkspaceRoot);
  const status = useCodexWorkspace((state) => state.status);
  const error = useCodexWorkspace((state) => state.error);
  const threads = useCodexWorkspace((state) => state.threads);
  const threadStates = useCodexWorkspace((state) => state.threadStates);
  const activeThreadId = useCodexWorkspace((state) => state.activeThreadId);
  const activeTurnId = useCodexWorkspace((state) => state.activeTurnId);
  const models = useCodexWorkspace((state) => state.models);
  const selectedModel = useCodexWorkspace((state) => state.selectedModel);
  const activeModel = models.find((model) => model.model === selectedModel || model.id === selectedModel);
  const workCards = useWorkLedger((state) => state.cards);
  const workSessions = useWorkLedger((state) => state.sessions);
  const activeCardCount = useMemo(
    () => workCards.filter((card) => !card.done).length,
    [workCards],
  );
  const acpAgents = useAcpAgents((state) => state.agents);
  const acpSessions = useAcpAgents((state) => state.sessions);
  const cognitionScope = useButlerCognition((state) => state.accountScope);
  const cognitionInsights = useButlerCognition((state) => state.insights);
  const vetoFeedbackScope = useVetoFeedback((state) => state.accountScope);
  const vetoFeedbackRecords = useVetoFeedback((state) => state.records);
  const vetoEscalatedByTag = useVetoFeedback((state) => state.escalatedByTag);
  const vetoDismissedAtByTag = useVetoFeedback((state) => state.dismissedAtByTag);
  const hydrateVetoFeedback = useVetoFeedback((state) => state.hydrate);
  const pendingInsightCount =
    cognitionScope === botAccountScope
      ? cognitionInsights.filter((i) => i.status === 'unread' && i.level !== 'silent_log').length
      : 0;
  const acpAttentionCount = Object.values(acpSessions).filter((s) => s.pendingPermissions.length > 0).length;
  const activeRecurrentClusterCount = useMemo(() => {
    if (vetoFeedbackScope !== botAccountScope) return 0;
    return clusterRecurrentVetoReasons(vetoFeedbackRecords, {
      escalatedByTag: vetoEscalatedByTag,
      dismissedAtByTag: vetoDismissedAtByTag,
    }).filter((cluster) => !cluster.escalatedRuleId).length;
  }, [
    botAccountScope,
    vetoDismissedAtByTag,
    vetoEscalatedByTag,
    vetoFeedbackRecords,
    vetoFeedbackScope,
  ]);
  const hydrate = useCodexWorkspace((state) => state.hydrate);
  const ensureDefaultWorkspace = useCodexWorkspace((state) => state.ensureDefaultWorkspace);
  const setWorkspaceRoot = useCodexWorkspace((state) => state.setWorkspaceRoot);
  const removeWorkspaceRoot = useCodexWorkspace((state) => state.removeWorkspaceRoot);
  const connect = useCodexWorkspace((state) => state.connect);
  const startThread = useCodexWorkspace((state) => state.startThread);
  const refreshFromCodex = useCodexWorkspace((state) => state.refreshFromCodex);
  const handoffToCodex = useCodexWorkspace((state) => state.handoffToCodex);
  const renameThread = useCodexWorkspace((state) => state.renameThread);
  const archiveThread = useCodexWorkspace((state) => state.archiveThread);
  const environments = useAgentEnvironments((state) => state.environments);
  const bindings = useAgentEnvironments((state) => state.bindings);
  const ensureEnvironment = useAgentEnvironments((state) => state.ensureEnvironment);
  const updateEnvironment = useAgentEnvironments((state) => state.updateEnvironment);
  const removeEnvironment = useAgentEnvironments((state) => state.removeEnvironment);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const projects = useRef<HTMLDivElement>(null);
  const toggleSearch = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pinKey = `rcx.thread-pins.v1.${botAccountScope}.${aiRuntimeProvider}`;
  const [saved, setSaved] = useState(() => ({ key: pinKey, ids: savedPins(pinKey) }));
  const pins = saved.key === pinKey ? saved.ids : savedPins(pinKey);
  function togglePin(id: string) {
    const ids = pins.includes(id) ? pins.filter(entry => entry !== id) : [id, ...pins];
    try { localStorage.setItem(pinKey, JSON.stringify(ids)); } catch { /* Keep pins available for the current session. */ }
    setSaved({ key: pinKey, ids });
    setMenuThreadId(null);
  }
  const [toolsOpen, setToolsOpen] = useState(false);
  const controls = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!toolsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!controls.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [toolsOpen]);
  const [creating, setCreating] = useState(false);
  const closeSearch = () => {
    setSearchOpen(false);
    setQuery('');
    toggleSearch.current?.focus();
  };
  const [openingCodex, setOpeningCodex] = useState(false);
  const liveAttentionSignals = useAgentAttention((state) => state.liveSignals);
  const attentionReadWatermarks = useAgentAttention((state) => state.readWatermarks);
  const attentionManualUnreadIds = useAgentAttention((state) => state.manualUnreadIds);
  const attentionDrawerOpen = useAgentAttention((state) => state.drawerOpen);
  const toggleAttentionDrawer = useAgentAttention((state) => state.toggleDrawer);
  const liveAttentionCount = useMemo(
    () => Object.values(liveAttentionSignals).filter((item) => item.bucket === 'needs_you').length,
    [liveAttentionSignals],
  );
  const needsYouBadgeCount = acpAttentionCount + liveAttentionCount;
  const { pendingCount: pendingKetchupCount } = useKetchupCounts(botAccountScope);

  const [menuThreadId, setMenuThreadId] = useState<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [workspaceToRemove, setWorkspaceToRemove] = useState<string | null>(null);
  const [workspaceToConfigure, setWorkspaceToConfigure] = useState<string | null>(null);
  const [botStudioOpen, setBotStudioOpen] = useState(false);
  const [botStudioTargetId, setBotStudioTargetId] = useState<string | undefined>(undefined);
  const availableAcpAgents = useMemo(
    () =>
      acpAgents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        preset: agent.preset,
        enabled: agent.enabled,
      })),
    [acpAgents],
  );
  const openBotStudio = (botId?: string) => {
    setBotStudioTargetId(botId);
    setBotStudioOpen(true);
  };
  const [collapsedWorkspace, setCollapsedWorkspace] = useState<string | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [moreFeaturesOpen, setMoreFeaturesOpen] = useState(() =>
    ['kanban', 'token-usage', 'assistant', 'acp-hub', 'routines', 'plugins'].includes(activeView),
  );
  const [hostedSectionExpandedOverride, setHostedSectionExpandedOverride] = useState<boolean | null>(null);
  const pinyinReady = usePinyinReady();
  const [expandedHostedGroups, setExpandedHostedGroups] = useState<Record<string, boolean>>({});
  const desktopRuntime = isTauriRuntime();
  const piRuntime = aiRuntimeProvider === 'pi';
  const nativeRuntime = piRuntime;
  const canQuickFind = nativeRuntime && desktopRuntime;
  const workspaceScope = userId ? `${getServerBase() || 'same-origin'}:${userId}` : 'local:workspace';
  useEffect(() => {
    if (!canQuickFind) return;
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
        || !(event.ctrlKey || event.metaKey) || shortcutKeyOf(event) !== 'p'
        || (event.target instanceof Element && event.target.closest('.xterm'))
        || !toggleSearch.current?.getClientRects().length) return;
      const modal = document.querySelector('[aria-modal="true"]');
      if ((modal && !modal.contains(toggleSearch.current)) || document.querySelector('[data-context-menu]')) return;
      event.preventDefault();
      if (searchInput.current) {
        searchInput.current.focus();
        searchInput.current.select();
      } else setSearchOpen(true);
    };
    document.addEventListener('keydown', find);
    return () => document.removeEventListener('keydown', find);
  }, [canQuickFind]);
  const hostedSessions = useHostedSessionItems(hostedSessionsByKey, hostedRemoteCardsByKey);
  const hostedSessionCount = hostedSessions.length;
  const hostedActiveSessionCount = hostedSessions.filter((session) => session.status !== 'ended').length;
  const hostedSectionExpandedDefault = hostedSessionCount === 0 || selectedHostedSessionKey !== null;
  const hostedSectionExpanded = hostedSectionExpandedOverride ?? hostedSectionExpandedDefault;

  useEffect(() => {
    if (!nativeRuntime) return;
    hydrate(workspaceScope);
  }, [hydrate, nativeRuntime, workspaceScope]);

  useEffect(() => {
    if (!nativeRuntime || !desktopRuntime || !workspaceRoot || status !== 'idle') return;
    void connect().catch(() => undefined);
  }, [connect, desktopRuntime, nativeRuntime, status, workspaceRoot]);

  useEffect(() => {
    setHistoryExpanded(false);
  }, [workspaceRoot]);

  useEffect(() => {
    hydrateVetoFeedback(botAccountScope);
  }, [botAccountScope, hydrateVetoFeedback]);

  useEffect(() => {
    if (['kanban', 'token-usage', 'assistant', 'acp-hub', 'routines', 'plugins'].includes(activeView)) {
      setMoreFeaturesOpen(true);
    }
  }, [activeView]);

  useEffect(() => {
    if (selectedHostedSessionKey) setHostedSectionExpandedOverride(null);
  }, [selectedHostedSessionKey]);

  useEffect(() => {
    if (!menuThreadId && !renamingThreadId) return;
    const menu = projects.current?.querySelector<HTMLElement>('[role="menu"]');
    const trigger = menu?.previousElementSibling;
    if (menu) {
      menu.querySelector('button')?.focus();
      menu.scrollIntoView({ block: 'nearest' });
    }
    const close = (event: KeyboardEvent | MouseEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        if (trigger instanceof HTMLElement) trigger.focus();
      }
      if (event instanceof MouseEvent && (event.target as HTMLElement).closest('.codex-native-thread-actions')) return;
      setMenuThreadId(null);
      if (event instanceof KeyboardEvent) setRenamingThreadId(null);
    };
    document.addEventListener('keydown', close, true);
    document.addEventListener('mousedown', close, true);
    return () => {
      document.removeEventListener('keydown', close, true);
      document.removeEventListener('mousedown', close, true);
    };
  }, [menuThreadId, renamingThreadId]);

  const hostedCodexThreadIds = useMemo(() => new Set(hostedSessions.flatMap((session) => (
    session.local?.codexThreadId ? [session.local.codexThreadId] : []
  ))), [hostedSessions]);
  // Read the persisted room index once per history refresh, never once per result.
  const listedThreads = useMemo(() => {
    const roomThreads = roomAiThreadIds();
    return threads.filter(thread => !roomThreads.has(thread.id));
  }, [threads]);
  const personalThreads = useMemo(
    () => listedThreads.filter(thread => !threadStates[thread.id]?.roomPrivate && !hostedCodexThreadIds.has(thread.id)),
    [hostedCodexThreadIds, listedThreads, threadStates],
  );
  const currentWorkspaceThreads = useMemo(
    () => personalThreads.filter((thread) => workspaceKey(thread.cwd) === workspaceKey(workspaceRoot)),
    [personalThreads, workspaceRoot],
  );
  const systemWorkspaceRoots = useMemo(() => workspaceRoots.filter((path) => isSystemCodexWorkspace(
    path,
    defaultWorkspaceRoot,
    butlerWorkspaceRoot,
  )), [butlerWorkspaceRoot, defaultWorkspaceRoot, workspaceRoots]);
  const hostingProjectPaths = useMemo(() => {
    const paths = environments.map((environment) => environment.path);
    if (
      workspaceRoot
      && !isSystemCodexWorkspace(workspaceRoot, defaultWorkspaceRoot, butlerWorkspaceRoot)
      && !findEnvironmentByPath(environments, workspaceRoot)
    ) paths.unshift(workspaceRoot);
    return [...new Set(paths)];
  }, [butlerWorkspaceRoot, defaultWorkspaceRoot, environments, workspaceRoot]);
  const threadCounts = useMemo(() => new Map([...systemWorkspaceRoots, ...hostingProjectPaths].map((path) => [
    path,
    personalThreads.filter((thread) => workspaceKey(thread.cwd) === workspaceKey(path)).length,
  ])), [hostingProjectPaths, personalThreads, systemWorkspaceRoots]);
  const foldedSignals = useMemo(() => {
    const byWorkspace = new Map<string, FoldedSignalBucket>();
    const byThread = new Map<string, FoldedSignalBucket>();
    const recentDoneCutoff = Date.now() - RECENT_DONE_WINDOW_MS;

    const foldWorkspace = (rawPath: string | null | undefined, bucket: FoldedSignalBucket | null) => {
      if (!rawPath || !bucket) return;
      const key = workspaceKey(rawPath);
      if (!key) return;
      const next = foldSignalBucket(byWorkspace.get(key), bucket);
      if (next) byWorkspace.set(key, next);
    };

    const foldThread = (threadId: string | null | undefined, bucket: FoldedSignalBucket | null) => {
      if (!threadId || !bucket) return;
      const next = foldSignalBucket(byThread.get(threadId), bucket);
      if (next) byThread.set(threadId, next);
    };

    const envKeyById = new Map<string, string>();
    const workspaceKeyByLabel = new Map<string, string>();
    for (const path of [...systemWorkspaceRoots, ...hostingProjectPaths]) {
      const key = workspaceKey(path);
      if (!key) continue;
      workspaceKeyByLabel.set(workspaceName(path).toLowerCase(), key);
    }
    for (const env of environments) {
      const key = workspaceKey(env.path);
      if (!key) continue;
      envKeyById.set(env.id, key);
      if (env.name?.trim()) {
        workspaceKeyByLabel.set(env.name.trim().toLowerCase(), key);
      }
    }

    const sessionsByCardId = new Map<string, typeof workSessions>();
    for (const session of workSessions) {
      if (!session.todoId) continue;
      const list = sessionsByCardId.get(session.todoId);
      if (list) list.push(session);
      else sessionsByCardId.set(session.todoId, [session]);
    }

    for (const signal of Object.values(liveAttentionSignals)) {
      let bucket: FoldedSignalBucket | null = null;
      if (signal.bucket === 'needs_you') {
        bucket = 'needs_you';
      } else if (signal.bucket === 'working') {
        bucket = 'working';
      } else if (signal.bucket === 'done') {
        const unread = isAttentionUnread({
          ...signal,
          manualUnread: Boolean(attentionManualUnreadIds[signal.id]),
          readAt: attentionReadWatermarks[signal.id] ?? null,
        });
        if (unread) bucket = 'done';
      }
      if (!bucket) continue;
      foldWorkspace(signal.workspaceRoot, bucket);
      foldThread(signal.targetId, bucket);
    }

    for (const card of workCards) {
      const linkedSessions = sessionsByCardId.get(card.id) ?? [];
      let bucket: FoldedSignalBucket | null = null;
      if (
        !card.done
        && card.state.stage !== 'done'
        && ['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState)
      ) {
        bucket = 'needs_you';
      } else if (
        !card.done
        && (
          card.state.stage === 'in_progress'
          || card.state.stage === 'verifying'
          || card.state.waitState === 'waiting_external'
        )
      ) {
        bucket = 'working';
      } else if (
        (card.done || card.state.stage === 'done')
        && (
          card.state.lastVerifiedAt != null
          || (card.updatedAt ?? card.createdAt ?? 0) >= recentDoneCutoff
        )
      ) {
        bucket = 'done';
      }
      if (!bucket) continue;

      for (const session of linkedSessions) {
        foldThread(session.nativeSessionId, bucket);
        foldWorkspace(session.workspaceRoot, bucket);
      }
      if (card.state.environmentId) {
        const envKey = envKeyById.get(card.state.environmentId);
        if (envKey) {
          const next = foldSignalBucket(byWorkspace.get(envKey), bucket);
          if (next) byWorkspace.set(envKey, next);
        }
      }
      if (card.state.projectKey?.trim()) {
        const matchedKey = workspaceKeyByLabel.get(card.state.projectKey.trim().toLowerCase());
        if (matchedKey) {
          const next = foldSignalBucket(byWorkspace.get(matchedKey), bucket);
          if (next) byWorkspace.set(matchedKey, next);
        }
      }
    }

    for (const session of Object.values(acpSessions)) {
      const acpBucket: FoldedSignalBucket | null = session.pendingPermissions.length > 0
        ? 'needs_you'
        : session.status === 'running'
          ? 'working'
          : null;
      foldWorkspace(session.workspaceRoot, acpBucket);
    }

    for (const thread of personalThreads) {
      const runtimeState = threadStates[thread.id];
      const threadWaiting = runtimeState?.status === 'waiting-input';
      const threadRunning = runtimeState
        ? ['connecting', 'running', 'waiting-input'].includes(runtimeState.status)
          || Boolean(runtimeState.activeTurnId)
        : thread.status.type === 'active' || (thread.id === activeThreadId && Boolean(activeTurnId));
      const runtimeBucket: FoldedSignalBucket | null = threadWaiting
        ? 'needs_you'
        : threadRunning
          ? 'working'
          : null;
      if (runtimeBucket) {
        foldThread(thread.id, runtimeBucket);
        foldWorkspace(thread.cwd, runtimeBucket);
      }
    }

    return { byWorkspace, byThread };
  }, [
    acpSessions,
    activeThreadId,
    activeTurnId,
    attentionManualUnreadIds,
    attentionReadWatermarks,
    environments,
    hostingProjectPaths,
    liveAttentionSignals,
    personalThreads,
    systemWorkspaceRoots,
    threadStates,
    workCards,
    workSessions,
  ]);
  const configuredEnvironment = workspaceToConfigure
    ? findEnvironmentByPath(environments, workspaceToConfigure)
    : undefined;
  const configuredEnvironmentBusy = configuredEnvironment
    ? environmentIsBusy(configuredEnvironment.id, bindings)
    : false;
  const projectEntries = useMemo(() => [
    ...systemWorkspaceRoots.map((path) => {
      const systemDefault = path === defaultWorkspaceRoot;
      const systemButler = path === butlerWorkspaceRoot;
      return {
        path,
        kind: systemDefault ? 'temporary' : systemButler ? 'butler' : 'hosting',
        label: systemDefault ? t('butler.workspace.tempSession') : systemButler ? t('butler.workspace.butlerSession') : workspaceName(path),
        tooltipPath: undefined,
        removable: false,
        configurable: false,
        busy: false,
      } as const;
    }),
    ...hostingProjectPaths.map((path) => {
      const environment = findEnvironmentByPath(environments, path);
      const label = environment?.name || workspaceName(path);
      return {
        path,
        kind: 'hosting' as const,
        label,
        tooltipPath: environment?.name && environment.name !== path ? path : undefined,
        removable: true,
        configurable: true,
        busy: environment ? environmentIsBusy(environment.id, bindings) : false,
      };
    }),
  ], [
    bindings,
    butlerWorkspaceRoot,
    defaultWorkspaceRoot,
    environments,
    hostingProjectPaths,
    systemWorkspaceRoots,
    t,
  ]);
  const visibleProjectEntries = projectEntries.filter((entry) => entry.kind === 'hosting'
    || (threadCounts.get(entry.path) ?? 0) > 0
    || (entry.path === workspaceRoot && Boolean(activeThreadId)));
  const firstHostingProjectIndex = visibleProjectEntries.findIndex((entry) => entry.kind === 'hosting');
  const projectNames = useMemo(() => new Map(projectEntries.map(entry => [workspaceKey(entry.path), entry.label])), [projectEntries]);
  const visibleThreads = useMemo(() => {
    const normalized = query.trim();
    if (!normalized) return currentWorkspaceThreads;
    return personalThreads.filter((thread) => pinyinMatch(normalized, thread.name ?? '', thread.preview, projectNames.get(workspaceKey(thread.cwd)) || workspaceName(thread.cwd)));
  }, [currentWorkspaceThreads, personalThreads, query, pinyinReady, projectNames]);
  const displayedThreads = useMemo(() => {
    if (query.trim() || historyExpanded || visibleThreads.length <= THREAD_PREVIEW_LIMIT) return visibleThreads;
    const recent = visibleThreads.slice(0, THREAD_PREVIEW_LIMIT);
    const active = visibleThreads.find((thread) => thread.id === activeThreadId);
    return active && !recent.some((thread) => thread.id === active.id) ? [...recent, active] : recent;
  }, [activeThreadId, historyExpanded, query, visibleThreads]);
  const hiddenThreadCount = Math.max(0, visibleThreads.length - displayedThreads.length);
  const hostedSessionGroups = useMemo(() => {
    const groups = new Map<string, HostedSessionGroup>();

    for (const session of hostedSessions) {
      const projectPath = session.projectPath?.trim();
      const normalizedProjectName = session.project.trim().toLocaleLowerCase(locale);
      const key = projectPath
        ? `path:${workspaceKey(projectPath)}`
        : `name:${normalizedProjectName || '__unassigned__'}`;
      const label = session.project.trim() || session.projectPath?.split(/[\\/]/).filter(Boolean).at(-1) || t('butler.history.unassignedProject');
      const group = groups.get(key);
      if (group) {
        group.sessions.push(session);
        group.lastUpdated = Math.max(group.lastUpdated, session.updatedAt);
        if (session.status !== 'ended') group.activeCount += 1;
        continue;
      }
      groups.set(key, {
        key,
        label,
        projectPath,
        sessions: [session],
        lastUpdated: session.updatedAt,
        activeCount: session.status === 'ended' ? 0 : 1,
      });
    }

    return [...groups.values()].sort((left, right) => (
      Number(right.activeCount > 0) - Number(left.activeCount > 0)
      || right.lastUpdated - left.lastUpdated
    ));
  }, [hostedSessions, locale, t]);
  const openThread = async (thread: (typeof threads)[number]) => {
    if (searchOpen) closeSearch();
    setCollapsedWorkspace(null);
    onNavigate?.();
    const project = projectEntries.find(entry => workspaceKey(entry.path) === workspaceKey(thread.cwd));
    try {
      await visitConversation(project?.path ?? thread.cwd, thread.id);
    } catch (reason) {
      toast.error(reason, t('butler.history.openThreadFailed'));
    }
  };
  const pinned = pins.flatMap(id => personalThreads.filter(thread => thread.id === id));
  const renderThreadHistory = (pinList = false) => (
    <nav
      aria-label={t(pinList ? 'nav.workspace.pinned' : 'butler.history.codexHistoryAria')}
      data-pins={pinList || undefined}
      data-results={!!query.trim() || undefined}
      className="codex-history-nav !min-h-0 !flex-none !overflow-visible !pt-0 !pb-1"
    >
      <ul>
        {(pinList ? pinned : displayedThreads).map((thread) => {
          const selected = thread.id === activeThreadId;
          const runtimeState = threadStates[thread.id];
          const running = runtimeState
            ? ['connecting', 'running', 'waiting-input'].includes(runtimeState.status)
              || Boolean(runtimeState.activeTurnId)
            : thread.status.type === 'active' || (selected && Boolean(activeTurnId));
          const waiting = runtimeState?.status === 'waiting-input';
          const directBucket = foldedSignals.byThread.get(thread.id);
          const signalBucket = directBucket
            ?? (selected ? foldedSignals.byWorkspace.get(workspaceKey(thread.cwd)) : undefined);
          const signalTitle = signalBucket
            ? (waiting ? t('butler.history.statusWaiting') : signalBucketTitle(signalBucket, t))
            : running
              ? t('butler.history.statusRunning')
              : undefined;
          const title = threadTitle(thread.name, thread.preview, t);
          return (
            <li key={thread.id} className="codex-native-thread-row">
              {renamingThreadId === (pinList ? 'p:' : 'r:') + thread.id ? (
                <form
                  className="codex-native-thread-rename"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void renameThread(thread.id, renameValue)
                      .then(() => { setRenamingThreadId(null); setMenuThreadId(null); })
                      .catch((reason) => toast.error(reason, t('butler.history.renameFailed')));
                  }}
                >
                  <input autoFocus aria-label={t('butler.history.threadNameAria')} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
                  <button type="submit" disabled={!renameValue.trim()}>{t('common.save')}</button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="codex-native-thread-main"
                    title={title}
                    onClick={() => void openThread(thread)}
                    aria-current={selected ? 'page' : undefined}
                  >
                    <span
                      className={signalBucket ? signalDotClass(signalBucket) : `butler-conversation-history-status ${running ? 'is-running' : ''}`}
                      data-attention-bucket={signalBucket}
                      title={signalTitle}
                    />
                    {pinList && <Pin size={15} strokeWidth={1.6} aria-hidden="true" />}
                    <span className="butler-conversation-history-title">
                      {title}
                      {query.trim() && <small className="rx-search-source" title={thread.cwd}>
                        {projectNames.get(workspaceKey(thread.cwd)) || workspaceName(thread.cwd)}
                      </small>}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5">
                      {signalBucket === 'needs_you' ? (
                        <span
                          className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-2xs font-medium text-amber-600 dark:text-amber-400"
                          title={t('agent.attention.bucketNeedsYou')}
                        >
                          {t('agent.attention.buttonLabel')}
                        </span>
                      ) : null}
                      <ThreadDraftMark threadId={thread.id} root={runtimeState?.workspaceRoot
                        || (workspaceKey(thread.cwd) === workspaceKey(workspaceRoot) ? workspaceRoot : thread.cwd)} />
                      <time dateTime={new Date(thread.updatedAt * 1_000).toISOString()}>{ageLabel(thread.updatedAt, t)}</time>
                    </span>
                  </button>
                  <div className="codex-native-thread-actions">
                    <button
                      type="button"
                      aria-label={t('butler.history.moreThreadActionsAria', { title })}
                      aria-expanded={menuThreadId === (pinList ? 'p:' : 'r:') + thread.id}
                      onClick={() => setMenuThreadId((current) => current === (pinList ? 'p:' : 'r:') + thread.id ? null : (pinList ? 'p:' : 'r:') + thread.id)}
                    >
                      <MoreHorizontal size={14} aria-hidden="true" />
                    </button>
                    {menuThreadId === (pinList ? 'p:' : 'r:') + thread.id ? (
                      <div role="menu"
                        onKeyDown={event => moveListFocus(event, 'button')}
                        onBlur={event => {
                          if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setMenuThreadId(null);
                        }}
                        aria-label={t('butler.history.threadActionsAria')}>
                        <button type="button" role="menuitem" onClick={() => togglePin(thread.id)}>
                          {pins.includes(thread.id) ? <PinOff size={13} /> : <Pin size={13} />}
                          {t(pins.includes(thread.id) ? 'nav.workspace.unpin' : 'nav.workspace.pin')}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setRenameValue(title);
                            setRenamingThreadId((pinList ? 'p:' : 'r:') + thread.id);
                            setMenuThreadId(null);
                          }}
                        >
                          <Pencil size={13} aria-hidden="true" />{t('butler.history.rename')}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void archiveThread(thread.id)
                            .then(() => setMenuThreadId(null))
                            .catch((reason) => toast.error(reason, t('butler.history.archiveFailed')))}
                        >
                          <Archive size={13} aria-hidden="true" />{t('butler.history.archive')}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {!pinList && !query.trim() && visibleThreads.length > THREAD_PREVIEW_LIMIT ? (
        <button
          type="button"
          className="codex-native-thread-expand"
          aria-expanded={historyExpanded}
          onClick={() => setHistoryExpanded((current) => !current)}
        >
          {historyExpanded
            ? t('butler.history.collapseOlder')
            : tp(hiddenThreadCount, 'butler.history.expandOlderOne', 'butler.history.expandOlderOther')}
        </button>
      ) : null}
      {!pinList && desktopRuntime && status === 'unavailable' ? <p className="butler-codex-task-empty">{error}</p> : null}
      {!pinList && (!desktopRuntime || status !== 'unavailable') && visibleThreads.length === 0 ? (
        <p className="butler-codex-task-empty">
          {query.trim() ? t('nav.search.noResults') : !desktopRuntime ? t('butler.history.emptyDesktopRequired') : t('butler.history.emptyThreads')}
        </p>
      ) : null}
    </nav>
  );

  const chooseWorkspace = async (): Promise<boolean> => {
    if (!isTauriRuntime()) throw new Error(t('butler.history.desktopOnlyWorkspace'));
    const current = beginButlerNavigation();
    const path = await openDesktopDialog({ directory: true, multiple: false, title: t('butler.chooseWorkspaceTitle') });
    if (typeof path !== 'string' || !current(workspaceRoot)) return false;
    ensureEnvironment({ path });
    await switchProject(path);
    return true;
  };

  const selectWorkspace = async (path: string): Promise<void> => {
    if (path === workspaceRoot) {
      setCollapsedWorkspace((current) => current === path ? null : path);
      return;
    }
    await switchProject(path);
  };

  const switchProject = async (path: string) => {
    setSelectedHostedSessionKey(null);
    const current = beginButlerNavigation();
    setCollapsedWorkspace(null);
    try {
      await setWorkspaceRoot(path);
      if (current(path)) await connect();
    } catch (reason) {
      if (current()) throw reason;
    }
  };

  const saveProjectConfig = (path: string, patch: ButlerProjectConfigPatch): void => {
    const environment = findEnvironmentByPath(useAgentEnvironments.getState().environments, path);
    if (environment) {
      updateEnvironment(environment.id, patch);
      return;
    }
    const created = ensureEnvironment({
      path,
      name: patch.name,
      adoProjects: patch.adoProjects,
      defaultBaseBranch: patch.defaultBaseBranch,
      branchPrefix: patch.branchPrefix,
    });
    if (!patch.enabled) updateEnvironment(created.id, { enabled: false });
  };

  const removeProject = async (path: string): Promise<void> => {
    const environment = findEnvironmentByPath(useAgentEnvironments.getState().environments, path);
    if (environment && environmentIsBusy(environment.id, useAgentEnvironments.getState().bindings)) {
      throw new Error(t('butler.history.projectBusyRemoveError'));
    }
    const runtimeState = useCodexWorkspace.getState();
    if (runtimeState.workspaceRoot === path) {
      const fallback = runtimeState.butlerWorkspaceRoot || await runtimeState.ensureDefaultWorkspace();
      if (fallback) {
        await setWorkspaceRoot(fallback);
        await connect();
      }
    }
    if (environment) removeEnvironment(environment.id);
    await removeWorkspaceRoot(path);
    setCollapsedWorkspace(null);
  };

  const createConversation = async (projectPath?: string): Promise<void> => {
    if (creating) return;
    setCreating(true);
    setSelectedHostedSessionKey(null);
    try {
      await withThreadTransition(async current => {
        if (!projectPath) await ensureDefaultWorkspace();
        if (!current()) return;
        const butlerRoot = useCodexWorkspace.getState().butlerWorkspaceRoot;
        const targetRoot = projectPath || butlerRoot;
        if (!targetRoot) throw new Error(t('butler.workspaceNotReady'));
        const available = () => !projectPath || !!findEnvironmentByPath(useAgentEnvironments.getState().environments, projectPath)?.enabled;
        if (!available()) return;
        if (useCodexWorkspace.getState().workspaceRoot !== targetRoot) {
          await setWorkspaceRoot(targetRoot);
          if (!current(targetRoot)) return;
          await connect();
        } else if (['idle', 'connecting', 'unavailable'].includes(useCodexWorkspace.getState().status)) {
          await connect();
        }
        if (!current(targetRoot) || !available()) return;
        await startThread();
        if (!current(targetRoot)) return;
        setCollapsedWorkspace(null);
        if (searchOpen) closeSearch();
        setButlerView('conversation');
        onNavigate?.();
      });
    } catch (reason) {
      toast.error(reason, t('butler.history.createThreadFailed'));
    } finally {
      setCreating(false);
    }
  };

  const openCodex = async (): Promise<void> => {
    setOpeningCodex(true);
    try {
      let result;
      if (activeView === 'routines') result = await openCodexSurface('scheduled');
      else if (activeView === 'plugins') result = await openCodexSurface('plugins');
      else if (activeThreadId) {
        result = await handoffToCodex();
        if (result === 'unavailable') await refreshFromCodex().catch(() => undefined);
      } else result = workspaceRoot ? await openCodexNewThread('', workspaceRoot) : 'unavailable';
      if (result === 'unavailable') throw new Error(t('butler.codexNoResponse'));
    } catch (reason) {
      toast.error(reason, t('butler.history.switchCodexFailed'));
    } finally {
      setOpeningCodex(false);
    }
  };

  const hostedSessionsNavigation = (
    <section
      className={`butler-hosted-sessions${nativeRuntime ? '' : ' is-standalone'}`}
      aria-label={t('butler.history.hosted.sectionAria')}
      hidden={(!userId && hostedSessionCount === 0) || undefined}
    >
      <button
        type="button"
        className="butler-hosted-section-toggle"
        aria-expanded={hostedSectionExpanded}
        aria-label={t('butler.history.hosted.sectionToggleAria', {
          activePart: hostedActiveSessionCount > 0
            ? t('butler.history.hosted.activePart', { count: hostedActiveSessionCount })
            : '',
          total: hostedSessionCount,
        })}
        onClick={() => setHostedSectionExpandedOverride((current) => !(current ?? hostedSectionExpandedDefault))}
      >
        <ChevronRight size={13} className={hostedSectionExpanded ? 'is-expanded' : undefined} aria-hidden="true" />
        <Bot size={14} aria-hidden="true" />
        <span>{t('butler.history.hosted.title')}</span>
        <small>
          {hostedActiveSessionCount > 0
            ? t('butler.history.hosted.activeCountBadge', { active: hostedActiveSessionCount, total: hostedSessionCount })
            : hostedSessionCount}
        </small>
      </button>
      {hostedSectionExpanded ? (
        <nav aria-label={t('butler.history.hosted.listAria')} className="butler-hosted-session-list">
          {hostedSessionGroups.length === 0 ? (
            <p className="butler-hosted-session-empty">{t('butler.history.hosted.empty')}</p>
          ) : hostedSessionGroups.map((group) => {
            const defaultExpanded = group.sessions.some((session) => session.key === selectedHostedSessionKey);
            const expanded = expandedHostedGroups[group.key] ?? defaultExpanded;
            const groupSummary = group.activeCount > 0
              ? t('butler.history.hosted.groupActiveSummary', { active: group.activeCount, total: group.sessions.length })
              : t('butler.history.hosted.groupEndedSummary', { total: group.sessions.length });
            return (
              <section
                key={group.key}
                className="butler-hosted-session-group"
                aria-label={t('butler.history.hosted.groupAria', { label: group.label })}
              >
                <button
                  type="button"
                  className="butler-hosted-session-group-toggle"
                  aria-expanded={expanded}
                  aria-label={t('butler.history.hosted.groupToggleAria', { label: group.label, summary: groupSummary })}
                  title={group.projectPath}
                  onClick={() => {
                    setExpandedHostedGroups((current) => ({
                      ...current,
                      [group.key]: !(current[group.key] ?? defaultExpanded),
                    }));
                  }}
                >
                  <ChevronRight size={13} className={expanded ? 'is-expanded' : undefined} aria-hidden="true" />
                  <FolderOpen size={14} aria-hidden="true" />
                  <span>{group.label}</span>
                  <small>{groupSummary}</small>
                </button>
                {expanded ? (
                  <ul className="butler-hosted-session-items">
                    {group.sessions.map((session) => {
                      const room = subscriptions[session.rid] ?? rooms[session.rid];
                      const name = session.roomNameSnapshot || room?.fname || room?.name || session.rid || t('butler.history.hosted.unknownRoom');
                      const selected = selectedHostedSessionKey === session.key
                        || (!selectedHostedSessionKey && session.key === hostedSessions[0]?.key);
                      const statusText = t(HOSTED_SESSION_STATUS_KEYS[session.status]);
                      return (
                        <li key={session.key}>
                          <button
                            type="button"
                            data-session-key={session.key}
                            aria-current={selected ? 'page' : undefined}
                            aria-label={t('butler.history.hosted.sessionAria', {
                              name,
                              backend: session.backend === 'deepseek' ? 'DeepSeek' : 'Codex',
                              status: statusText,
                              task: session.task,
                            })}
                            onClick={() => {
                              setButlerView('conversation');
                              setSelectedHostedSessionKey(session.key);
                              onNavigate?.();
                            }}
                            className="butler-hosted-session-row"
                          >
                            <span className={`butler-hosted-session-dot is-${session.status}`} aria-hidden="true" />
                            <span className="butler-hosted-session-row-main">
                              <span className="butler-hosted-session-room">{name}</span>
                              <span className="butler-hosted-session-task" title={session.task}>{session.task}</span>
                            </span>
                            <span className="butler-hosted-session-status">{statusText}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </nav>
      ) : null}
    </section>
  );

  const primaryNavigation = ([
    { view: 'ketchup', Icon: Inbox, label: 'butler.history.navKetchup', hint: 'butler.history.navKetchupTitle', count: pendingKetchupCount },
    { view: 'conversation', Icon: MessagesSquare, label: 'butler.history.navTeam', hint: 'butler.history.navTeamTitle', count: 0 },
    { view: 'harness', Icon: ShieldCheck, label: 'butler.history.navHarness', hint: 'butler.history.navHarnessTitle', count: activeRecurrentClusterCount },
  ] as const).map(({ view, Icon, label, hint, count }) => (
    <button key={view} type="button" aria-current={activeView === view ? 'page' : undefined}
      title={t(hint)} onClick={() => { setButlerView(view); onNavigate?.(); }}
      className={`w-full justify-between transition ${activeView === view ? 'font-medium text-ink' : 'text-ink-2 hover:bg-fill-hover hover:text-ink'}`}>
      <span className="flex items-center gap-2.5">
        <Icon size={16} className={activeView === view ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
        {t(label)}
      </span>
      {count > 0 && (
        <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-2xs font-semibold tabular-nums text-primary">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  ));

  const start = () => {
    if (desktopRuntime && nativeRuntime) { void createConversation(); return; }
    setButlerView('ketchup');
    onNavigate?.();
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('rocketx:focus-goal')));
  };
  const search = () => {
    if (!nativeRuntime) { onNavigate?.(); useUI.getState().setSwitcherOpen(true); return; }
    if (searchOpen) closeSearch();
    else setSearchOpen(true);
  };

  return (
    <aside className="butler-conversation-history work-first-navigation rx-projects" aria-label={t('butler.history.navAria')}>
      {onNavigate && <div className="butler-codex-product-switcher sticky top-0 z-10 flex h-[52px] min-h-[52px] items-center justify-between bg-surface-2">
        {!localMode && <button type="button" className="butler-codex-back-rocketx"
          aria-label={t('butler.history.backRocketXAria')} onClick={() => setModule('messages')}>
          <ArrowLeft size={16} aria-hidden="true" />
        </button>}
        <div className="butler-codex-product-title"><strong>{t('butler.history.brandTitle')}</strong></div>
      </div>}
      <header className="rx-project-actions">
        <button type="button" disabled={creating} aria-busy={creating} onClick={start}
          className="rx-compose-new" aria-label={t('butler.history.newConversation')}>
          {creating ? <Loader2 size={16} className="animate-spin" /> : <SquarePen size={16} />}
          <span>{t('nav.workspace.new')}</span>
        </button>
        <button ref={toggleSearch} type="button" onClick={search}
          aria-keyshortcuts={canQuickFind ? 'Control+P Meta+P' : undefined} aria-expanded={searchOpen}
          aria-label={t(searchOpen ? 'butler.history.closeSearchAria' : 'butler.history.openSearchAria')}
          title={t(searchOpen ? 'butler.history.closeSearchAria' : 'butler.history.openSearchAria')}>
          <Search size={16} /><span>{t('nav.workspace.search')}</span>
          {canQuickFind && <kbd aria-hidden="true" className="rx-shortcut">
            {typeof navigator !== 'undefined' && /Macintosh/.test(navigator.userAgent) ? '⌘ P' : 'Ctrl P'}
          </kbd>}
        </button>
        {searchOpen ? (
          <label className="butler-codex-task-search mb-1 mt-1">
            <Search size={14} aria-hidden="true" />
            <input
              autoFocus
              type="search"
              ref={searchInput}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  if (query) setQuery('');
                  else closeSearch();
                } else if (['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
                  event.preventDefault();
                  const rows = projects.current?.querySelectorAll<HTMLButtonElement>('.codex-native-thread-main');
                  if (!rows?.length) return;
                  if (event.key === 'Enter') rows[0].click();
                  else rows[event.key === 'ArrowDown' ? 0 : rows.length - 1].focus();
                }
              }}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('butler.history.openSearchAria')}
              placeholder={t('nav.workspace.findThread')}
            />
          </label>
        ) : null}
      </header>

      <nav className="butler-codex-surface-nav work-first-primary-nav" aria-label={t('butler.history.aiCollabAria')}>
        {primaryNavigation}

        {nativeRuntime ? <details className="work-first-more-features" open={moreFeaturesOpen} onToggle={(event) => setMoreFeaturesOpen(event.currentTarget.open)}>
          <summary><MoreHorizontal size={15} aria-hidden="true" /><span>{t('butler.history.moreFeatures')}</span><ChevronRight size={13} aria-hidden="true" /></summary>
          <div className="work-first-secondary-nav">
        <button
          type="button"
          aria-current={activeView === 'kanban' ? 'page' : undefined}
          className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs transition ${
            activeView === 'kanban'
              ? 'font-medium text-ink'
              : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
          onClick={() => {
            setButlerView('kanban');
            onNavigate?.();
          }}
        >
          <span className="flex items-center gap-2.5">
            <SquareKanban size={14} className={activeView === 'kanban' ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
            <span>{t('butler.history.myWork')}</span>
          </span>
          {activeCardCount > 0 ? (
            <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-ink-2">
              {activeCardCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          aria-current={activeView === 'token-usage' ? 'page' : undefined}
          className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs transition ${
            activeView === 'token-usage'
              ? 'font-medium text-ink'
              : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
          onClick={() => {
            setButlerView('token-usage');
            onNavigate?.();
          }}
          title={t('butler.history.navTokenUsageTitle')}
        >
          <span className="flex items-center gap-2.5">
            <BarChart3 size={14} className={activeView === 'token-usage' ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
            <span>{t('butler.history.navTokenUsage')}</span>
          </span>
        </button>

        <button
          type="button"
          aria-current={activeView === 'assistant' ? 'page' : undefined}
          className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs transition ${
            activeView === 'assistant'
              ? 'font-medium text-ink'
              : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
          onClick={() => {
            setButlerView('assistant');
            onNavigate?.();
          }}
          title={t('butler.history.navAssistantTitle')}
        >
          <span className="flex items-center gap-2.5">
            <Sparkles size={14} className={activeView === 'assistant' ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
            <span>{t('butler.history.navAssistant')}</span>
          </span>
          {pendingInsightCount > 0 ? (
            <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-ink-2">
              {pendingInsightCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          aria-current={activeView === 'acp-hub' ? 'page' : undefined}
          className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs transition ${
            activeView === 'acp-hub'
              ? 'font-medium text-ink'
              : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
          onClick={() => {
            setButlerView('acp-hub');
            onNavigate?.();
          }}
          title={t('butler.history.navAcpHubTitle')}
        >
          <span className="flex items-center gap-2.5">
            <Cpu size={14} className={activeView === 'acp-hub' ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
            <span>{t('butler.history.navAcpHub')}</span>
          </span>
          {acpAttentionCount > 0 ? (
            <span className="rounded-full bg-warning/20 px-1.5 py-0.5 text-2xs font-semibold tabular-nums text-warning">
              {acpAttentionCount}
            </span>
          ) : null}
        </button>

        <div className="my-1 h-px bg-line-soft" />

        <button
          type="button"
          aria-current={activeView === 'routines' ? 'page' : undefined}
          className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs transition ${
            activeView === 'routines'
              ? 'font-medium text-ink'
              : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
          onClick={() => { setButlerView('routines'); onNavigate?.(); }}
          title={t('butler.history.navRoutinesTitle')}
        >
          <span className="flex items-center gap-2.5">
            <CalendarClock size={14} className={activeView === 'routines' ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
            <span>{t('butler.history.navRoutines')}</span>
          </span>
        </button>

        <button
          type="button"
          aria-current={activeView === 'plugins' ? 'page' : undefined}
          className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs transition ${
            activeView === 'plugins'
              ? 'font-medium text-ink'
              : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
          }`}
          onClick={() => { setButlerView('plugins'); onNavigate?.(); }}
          title={t('butler.history.navPluginsTitle')}
        >
          <span className="flex items-center gap-2.5">
            <Blocks size={14} className={activeView === 'plugins' ? 'text-ink' : 'text-ink-3'} aria-hidden="true" />
            <span>{t('butler.history.navPlugins')}</span>
          </span>
        </button>

        <button
          type="button"
          className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
          onClick={() => {
            setWorkbenchTab('prs');
            setModule('workbench');
            onNavigate?.();
          }}
          title={t('butler.history.navPullRequests')}
        >
          <span className="flex items-center gap-2.5">
            <GitPullRequest size={14} className="text-ink-3" aria-hidden="true" />
            <span>{t('butler.history.navPullRequests')}</span>
          </span>
        </button>
        <button
          type="button"
          className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
          disabled={!desktopRuntime}
          onClick={() => void chooseWorkspace().catch((reason) => toast.error(reason, t('butler.history.addProjectFailed')))}
        >
          <FolderOpen size={14} className="text-ink-3" aria-hidden="true" />{t('butler.history.addProjectDir')}
        </button>
          </div>
        </details> : <>
          <div className="rx-section-label">{t('nav.workspace.workspace')}</div>
            <button
              type="button"
              aria-current={activeView === 'kanban' ? 'page' : undefined}
              onClick={() => { setButlerView('kanban'); onNavigate?.(); }}
              className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 transition ${
                activeView === 'kanban'
                  ? 'bg-surface-4 font-semibold text-ink shadow-raise ring-1 ring-line'
                  : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
              }`}
            >
              <span className="flex items-center gap-2"><SquareKanban size={13} />{t('butler.history.myWork')}</span>
            </button>
            <button
              type="button"
              aria-current={activeView === 'assistant' ? 'page' : undefined}
              onClick={() => { setButlerView('assistant'); onNavigate?.(); }}
              className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 transition ${
                activeView === 'assistant'
                  ? 'bg-surface-4 font-semibold text-ink shadow-raise ring-1 ring-line'
                  : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
              }`}
            >
              <span className="flex items-center gap-2"><Sparkles size={13} />{t('butler.history.personalAssistant')}</span>
            </button>
            <button
              type="button"
              aria-current={activeView === 'acp-hub' ? 'page' : undefined}
              onClick={() => { setButlerView('acp-hub'); onNavigate?.(); }}
              className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 transition ${
                activeView === 'acp-hub'
                  ? 'bg-surface-4 font-semibold text-ink shadow-raise ring-1 ring-line'
                  : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
              }`}
            >
              <span className="flex items-center gap-2"><Cpu size={13} />{t('butler.history.acpClient')}</span>
            </button>
          <button type="button" className="rx-setup-model" title={t('butler.history.onboardingNotice')}
            onClick={() => { setModule('settings','ai'); onNavigate?.(); }}>
            <span className="flex items-center gap-2.5"><Bot size={16} />{t('nav.workspace.configure')}</span>
          </button>
        </>}
      </nav>

      {hostedSessionCount > 0 ? hostedSessionsNavigation : null}

      <div ref={projects} className="butler-codex-project-list rx-project-directory"
        aria-label={t('butler.history.projectListAria')}
        onKeyDown={event => {
          if (event.target instanceof Element && event.target.matches('.codex-native-thread-main')) {
            if (event.key === 'Escape' && searchOpen) {
              event.preventDefault();
              event.stopPropagation();
              searchInput.current?.focus();
            } else moveListFocus(event, '.codex-native-thread-main');
          }
        }}>
        {!query.trim() && pinned.length > 0 && <>
          <div className="rx-section-label">{t('nav.workspace.pinned')}</div>
          {renderThreadHistory(true)}
        </>}
      {!query.trim() && visibleProjectEntries.length > 0 ? <div className="butler-codex-thread-heading">
        <span title={t('butler.history.recentConversationsAndProjects')}>{t('nav.workspace.projects')}</span>
        <button
          type="button"
          aria-label={t('butler.history.addHostedProject')}
          title={t('butler.history.addHostedProject')}
          disabled={!desktopRuntime}
          onClick={() => void chooseWorkspace().catch((reason) => toast.error(reason, t('butler.history.addProjectFailed')))}
        >
          <FolderPlus size={16} aria-hidden="true" />
        </button>
      </div> : null}

        {!nativeRuntime ? null : query.trim() ? renderThreadHistory() : visibleProjectEntries.map((entry, index) => {
          const active = entry.path === workspaceRoot;
          const expanded = active && collapsedWorkspace !== entry.path;
          const canCreateHere = desktopRuntime && entry.configurable && findEnvironmentByPath(environments, entry.path)?.enabled;
          const workspaceBucket = foldedSignals.byWorkspace.get(workspaceKey(entry.path));
          return (
            <Fragment key={entry.path}>
              {index === firstHostingProjectIndex ? (
                <div className="butler-codex-project-kind" aria-label={t('butler.history.workProjectsAria')}>{t('butler.history.personalProjects')}</div>
              ) : null}
              <section aria-label={t('butler.history.projectSectionAria', { label: entry.label })} data-workspace-kind={entry.kind}>
                <div className="butler-codex-workspace-row" data-actions={canCreateHere ? '3' : entry.configurable ? '2' : undefined}>
                  <button
                    type="button"
                    className="butler-codex-workspace-picker"
                    data-active={active || undefined}
                    aria-expanded={expanded}
                    onClick={() => void selectWorkspace(entry.path).catch((reason) => toast.error(reason, t('butler.history.switchProjectFailed')))}
                  >
                    <ChevronRight className={expanded ? 'is-expanded' : undefined} size={13} aria-hidden="true" />
                    {active && status === 'connecting'
                      ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      : <FolderOpen size={14} aria-hidden="true" />}
                    <span title={entry.tooltipPath}>{entry.kind === 'hosting' && !findEnvironmentByPath(environments, entry.path)?.enabled ? t('butler.history.projectDisabled', { label: entry.label }) : entry.label}</span>
                    <small className="inline-flex items-center gap-1.5">
                      {workspaceBucket ? (
                        <i
                          aria-hidden="true"
                          className={signalDotClass(workspaceBucket)}
                          data-attention-bucket={workspaceBucket}
                          title={signalBucketTitle(workspaceBucket, t)}
                        />
                      ) : null}
                      {threadCounts.get(entry.path) ?? 0}
                    </small>
                  </button>
                  {entry.configurable ? (
                    <div className="butler-codex-workspace-actions">
                      {canCreateHere && <button
                        type="button"
                        aria-label={t('nav.workspace.newInProject', { project: entry.label })}
                        title={t('nav.workspace.createHere')}
                        disabled={creating}
                        onClick={() => void createConversation(entry.path)}
                      >
                        <SquarePen size={14} aria-hidden="true" />
                      </button>}
                      <button
                        type="button"
                        aria-label={t('butler.history.projectConfigAria', { label: entry.label })}
                        title={t('butler.history.projectConfigTitle')}
                        onClick={() => {
                          setMenuThreadId(null);
                          setWorkspaceToConfigure(entry.path);
                        }}
                      >
                        <SlidersHorizontal size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={t('butler.history.removeProjectAria', { label: entry.label })}
                        title={t(entry.busy ? 'butler.history.removeProjectBusyTitle' : 'butler.history.removeProjectTitle')}
                        disabled={entry.busy}
                        onClick={() => {
                          setMenuThreadId(null);
                          setWorkspaceToRemove(entry.path);
                        }}
                      >
                        <FolderMinus size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>
                {expanded ? renderThreadHistory() : null}
              </section>
            </Fragment>
          );
        })}
      </div>

      <div className="rx-project-tools">
        <details ref={controls} open={toolsOpen} onToggle={e => setToolsOpen(e.currentTarget.open)}
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault(); event.stopPropagation(); setToolsOpen(false);
              controls.current?.querySelector('summary')?.focus();
            }
          }}>
          <summary title={t('nav.workspace.tools')}><SlidersHorizontal size={15} />{t('nav.workspace.tools')}</summary>
          <div className="rx-setup-pop">
            <BotRosterStrip accountScope={botAccountScope} onOpenStudio={openBotStudio} />
            {nativeRuntime && <ProactiveChecksControl accountScope={botAccountScope} />}
            <div className="space-y-1 px-1">
              {nativeRuntime && desktopRuntime ? (
                <ButlerQuotaQuickPill
                  className="w-full min-w-0"
                  placement="top"
                  onOpenTokenUsage={() => {
                    setButlerView('token-usage');
                    onNavigate?.();
                  }}
                  onOpenSettings={() => {
                    setModule('settings');
                    onNavigate?.();
                  }}
                />
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setModule('settings');
                  onNavigate?.();
                }}
                className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
                title={t('butler.history.settingsTitle')}
                aria-label={t('butler.history.settingsLabel')}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      status === 'ready' || status === 'running' || status === 'waiting-input'
                        ? 'bg-success'
                        : status === 'connecting'
                          ? 'bg-warning animate-pulse'
                          : 'bg-ink-4'
                    }`}
                  />
                  <span className="truncate font-medium text-ink">
                    {t('butler.history.settingsLabel')}
                    <span className="text-ink-3">
                      {' · '}{activeModel?.displayName || selectedModel || t('butler.history.configureModel')}
                    </span>
                  </span>
                </div>
                <Settings size={13} className="shrink-0 text-ink-3" />
              </button>
            </div>

          </div>
        </details>
        <button type="button" title={t('agent.attention.drawerTitle')} aria-label={t('agent.attention.drawerTitle')}
          onClick={() => toggleAttentionDrawer()} aria-expanded={attentionDrawerOpen}>
          <Bell size={15} aria-hidden="true" />
            {needsYouBadgeCount > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-2xs font-semibold tabular-nums text-white">
                {needsYouBadgeCount > 9 ? '9+' : needsYouBadgeCount}
              </span>
            ) : null}
        </button>
          <button
            type="button"
            data-testid="butler-open-guide-btn"
            aria-label={t('agent.guide.openBtnAria')}
            aria-current={activeView === 'guide' ? 'page' : undefined}
            title={t('agent.guide.openBtnTitle')}
            onClick={() => {
              setButlerView('guide');
              onNavigate?.();
            }}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
              activeView === 'guide'
                ? 'bg-fill-active text-primary'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <BookOpen size={14} aria-hidden="true" />
          </button>

        {desktopRuntime && !piRuntime && <button type="button" disabled={openingCodex}
          aria-label={t('butler.history.switchToCodexAria')} title={t('butler.history.switchToCodexAria')}
          onClick={() => void openCodex()}><ArrowUpRight size={15} /></button>}
      </div>
      {workspaceToRemove ? (
        <ConfirmDialog
          title={t('butler.history.removeProjectDialogTitle', { name: workspaceName(workspaceToRemove) })}
          message={t('butler.history.removeProjectDialogMessage', { path: workspaceToRemove })}
          confirmLabel={t('butler.history.removeProjectConfirm')}
          onConfirm={() => {
            const target = workspaceToRemove;
            void removeProject(target)
              .then(() => {
                setCollapsedWorkspace(null);
                toast.success(t('butler.history.removeProjectSuccess', { name: workspaceName(target) }));
              })
              .catch((reason) => toast.error(reason, t('butler.history.removeProjectFailed')));
          }}
          onClose={() => setWorkspaceToRemove(null)}
        />
      ) : null}
      {workspaceToConfigure ? (
        <ButlerProjectConfigDialog
          path={workspaceToConfigure}
          environment={configuredEnvironment}
          busy={configuredEnvironmentBusy}
          onClose={() => setWorkspaceToConfigure(null)}
          onSave={(patch) => {
            try {
              saveProjectConfig(workspaceToConfigure, patch);
              setWorkspaceToConfigure(null);
              toast.success(t('butler.history.projectConfigSaved'));
            } catch (reason) {
              toast.error(reason, t('butler.history.projectConfigSaveFailed'));
            }
          }}
        />
      ) : null}
      <BotStudioDrawer
        open={botStudioOpen}
        accountScope={botAccountScope}
        initialBotId={botStudioTargetId}
        availableAcpAgents={availableAcpAgents}
        onClose={() => setBotStudioOpen(false)}
      />
    </aside>
  );
}
