import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  PanelLeft,
  BookUser,
  Blocks,
  Bot,
  Calendar,
  Hash,
  LayoutGrid,
  Keyboard,
  ListTodo,
  LogIn,
  LogOut,
  Menu,
  MessageCircle,
  MessageCirclePlus,
  MessagesSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rocket,
  Search,
  Settings,
  Smile,
  Sparkles,
  SquareKanban,
  Timer,
  Users,
  UsersRound,
  X,
  Zap,
} from 'lucide-react';
import WorkspaceHistory from './WorkspaceHistory';
import { moveListFocus } from '../lib/listFocus';
import { shortcutKeyOf } from '../lib/shortcutKey';
import { useI18n, type MessageKey } from '../i18n';
import { useAuth } from '../stores/auth';
import { useCommandUi } from '../stores/commandUi';
import { useChat } from '../stores/chat';
import { normalizeSuggestionTitleKey } from '../lib/botLookAround';
import { closedKetchupCardIds, ketchupDeferralKey } from '../lib/ketchupFeed';
import { countWorkAttention } from '../lib/workCardDigest';
import { hasAiParticipantDrag, hasButlerShareDrag } from '../lib/butlerChatBridge';
import { isOverdue, todayKey, useTodos } from '../stores/todos';
import { useCalendar, eventsForDate, isEventDone } from '../stores/calendar';
import { useUI } from '../stores/ui';
import { useFocus } from '../stores/focus';
import { useAcpAgents } from '../stores/acpAgents';
import { useWorkLedger } from '../stores/workLedger';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotTrust } from '../stores/botTrust';
import { useButlerCognition } from '../stores/butlerCognition';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useKetchupLater } from '../stores/ketchupLater';
import { countsTowardUnread, totalUnread } from '../lib/unread';
import { kernelRegistry, useKernelContributions } from '../kernel/registry';
import Avatar from './Avatar';
import UserCard from './UserCard';
import { ConfirmDialog } from './Dialog';
import FocusDialog, { formatRemaining, useNow } from './FocusDialog';
import { CreateGroupDialog, StartDMDialog } from './NewChatDialogs';
import CreateRoomDiscussionDialog from './CreateRoomDiscussionDialog';

const CORE_MODULE_ICONS: Record<string, typeof MessageCircle> = {
  messages: MessageCircle,
  todos: ListTodo,
  calendar: Calendar,
  contacts: BookUser,
  workbench: LayoutGrid,
  'work-panel': SquareKanban,
  team: Users,
  autopilots: Zap,
};

const CORE_MODULE_LABEL_KEYS: Record<string, MessageKey> = {
  messages: 'nav.module.messages',
  workbench: 'nav.module.workbench',
  'butler-view': 'nav.module.butlerView',
  'work-panel': 'nav.module.workPanel',
  team: 'nav.module.team',
  autopilots: 'nav.module.autopilots',
  todos: 'nav.module.todos',
  calendar: 'nav.module.calendar',
  downloads: 'nav.module.downloads',
  contacts: 'nav.module.contacts',
};

/** 4 个静谧主空间：工作 / 消息 / 团队 / 自动化；其余低频工具收纳至底部「更多」。 */
const PRIMARY_SPACE_IDS = new Set(['work-panel', 'messages', 'team', 'autopilots']);
const SECONDARY_TOOL_IDS = new Set(['todos', 'calendar', 'workbench', 'contacts', 'downloads', 'butler-view']);
const HIDDEN_MODULE_IDS = new Set<string>();
const KNOWN_CORE_MODULE_IDS = new Set([
  ...PRIMARY_SPACE_IDS,
  ...SECONDARY_TOOL_IDS,
]);

/** One ordering drives both the visible navigation and its keyboard shortcuts. */
export default function NavRail({ frame, onOpenShortcuts }: { frame?: 'assistant' | 'mobile' | 'messages'; onOpenShortcuts: () => void }) {
  const { t, tp } = useI18n();
  const user = useAuth((s) => s.user);
  const localMode = useAuth((s) => s.localMode);
  const needsReauth = useAuth((s) => s.needsReauth);
  const exitLocalMode = useAuth((s) => s.exitLocalMode);
  const offlineAuthPrompt = localMode || needsReauth;
  const logout = useAuth((s) => s.logout);
  const subscriptions = useChat((s) => s.subscriptions);
  const active = useUI((s) => s.module);
  const setModule = useUI((s) => s.setModule);
  const setSwitcherOpen = useUI((s) => s.setSwitcherOpen);
  const navRailCollapsed = useUI((s) => s.navRailCollapsed);
  const toggleNavRailCollapsed = useUI((s) => s.toggleNavRailCollapsed);
  const floatingChatOpen = useUI((s) => s.floatingChatOpen);
  const toggleFloatingChat = useUI((s) => s.toggleFloatingChat);
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);

  const registeredModules = useKernelContributions('nav.module');
  const resolveModuleLabel = (id: string, owner: string | undefined, fallback: string): string => {
    if (owner === 'core') {
      const labelKey = CORE_MODULE_LABEL_KEYS[id];
      if (labelKey) return t(labelKey);
    }
    return fallback;
  };
  const modules = [
    {
      key: 'messages',
      owner: 'core',
      label: t(CORE_MODULE_LABEL_KEYS.messages),
      icon: CORE_MODULE_ICONS.messages,
    },
    ...registeredModules.map((module) => {
      const owner = kernelRegistry.ownerOf('nav.module', module);
      return {
        key: module.id,
        owner,
        label: resolveModuleLabel(module.id, owner, module.label),
        icon: module.icon ?? CORE_MODULE_ICONS[module.id] ?? Blocks,
      };
    }),
  ];
  const visibleModules = modules.filter((module) => {
    if (HIDDEN_MODULE_IDS.has(module.key)) return false;
    if (localMode && (module.key === 'messages' || module.key === 'contacts')) return false;
    if (needsReauth && module.key === 'contacts') return false;
    return true;
  });
  const primaryOrder = ['work-panel', 'messages', 'team', 'autopilots'];
  const primarySpaces = visibleModules
    .filter((module) => PRIMARY_SPACE_IDS.has(module.key))
    .sort((a, b) => primaryOrder.indexOf(a.key) - primaryOrder.indexOf(b.key));
  const secondaryTools = visibleModules.filter((module) => SECONDARY_TOOL_IDS.has(module.key));
  const moduleSections = [
    {
      id: 'primary',
      ariaLabel: t('nav.section.primary'),
      modules: primarySpaces,
    },
    {
      id: 'core',
      ariaLabel: t('nav.section.otherTools'),
      modules: visibleModules.filter((module) => module.owner === 'core' && !KNOWN_CORE_MODULE_IDS.has(module.key)),
    },
    {
      id: 'apps',
      ariaLabel: t('nav.section.apps'),
      modules: visibleModules.filter((module) => module.owner !== 'core'),
    },
  ].filter((section) => section.modules.length > 0);
  const displaySections = moduleSections;
  const moduleOrder = [...displaySections.flatMap(section => section.modules.map(item => item.key)), 'settings'];
  const orderRef = useRef(moduleOrder);
  orderRef.current = moduleOrder;
  const shortcut = (key: string) => {
    const index = moduleOrder.indexOf(key);
    return index >= 0 && index < 9 ? `Alt+${index + 1}` : undefined;
  };

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented ||
          event.isComposing || document.querySelector('[aria-modal="true"], [data-context-menu]')) return;
      const key = shortcutKeyOf(event);
      const order = orderRef.current;
      const index = order.indexOf(useUI.getState().module);
      let target: string | undefined;
      if (key === 'arrowup' || key === 'arrowdown') {
        const step = key === 'arrowup' ? -1 : 1;
        target = order[Math.max(0, Math.min(order.length - 1, index + step))];
      } else if (/^[1-9]$/.test(key)) {
        target = order[Number(key) - 1];
      }
      if (target) {
        event.preventDefault();
        setPlusMenu(false);
        setModule(target);
      }
    };
    document.addEventListener('keydown', onShortcut);
    return () => document.removeEventListener('keydown', onShortcut);
  }, [setModule]);

  const [plusMenu, setPlusMenu] = useState(false);
  const [dialog, setDialog] = useState<'dm' | 'group' | 'team' | 'discussion' | 'ai-discussion' | null>(null);
  const [selfCard, setSelfCard] = useState(false);
  // 专注模式一级入口（daily-loop 规格 v1）
  const [focusDialog, setFocusDialog] = useState(false);
  const focusSession = useFocus((s) => s.session);
  const discussionsEnabled = useChat((s) => s.discussionsEnabled);
  const focusNow = useNow(!!focusSession);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const plusButtonRef = useRef<HTMLButtonElement>(null);
  const moreToolsButtonRef = useRef<HTMLButtonElement>(null);

  const closeCreateDialog = () => {
    setDialog(null);
    requestAnimationFrame(() => plusButtonRef.current?.focus());
  };

  useEffect(() => {
    if (!plusMenu) return;
    plusMenuRef.current?.querySelector('button')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      setPlusMenu(false);
      plusButtonRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [plusMenu]);

  const todos = useTodos((s) => s.todos);
  const { todoOpen, todoOverdue } = useMemo(() => {
    const today = todayKey();
    return {
      todoOpen: todos.filter((t) => !t.done).length,
      todoOverdue: todos.filter((t) => isOverdue(t, today)).length,
    };
  }, [todos]);

  const workCards = useWorkLedger((s) => s.cards);
  const workSessions = useWorkLedger((s) => s.sessions);
  const workActions = useWorkLedger((s) => s.actions);
  const workEvidences = useWorkLedger((s) => s.evidences);
  const acpSessions = useAcpAgents((s) => s.sessions);
  const butlerAccountScope = useAuth(() => resolveButlerAccountScope());
  const lookScope = useBotLookAround((s) => s.accountScope);
  const lookSuggestions = useBotLookAround((s) => s.suggestions);
  const hydrateLookAround = useBotLookAround((s) => s.hydrate);
  const trustScope = useBotTrust((s) => s.accountScope);
  const vetoActions = useBotTrust((s) => s.vetoActions);
  const cognitionScope = useButlerCognition((s) => s.accountScope);
  const cognitionInsights = useButlerCognition((s) => s.insights);
  const deferredUntil = useKetchupLater(s => s.byScope.get(butlerAccountScope));

  useEffect(() => {
    hydrateLookAround(butlerAccountScope);
  }, [butlerAccountScope, hydrateLookAround]);

  const { butlerProactiveCount, butlerPendingVetoCount } = useMemo(() => {
    const closed = closedKetchupCardIds(workCards);
    const hidden = (id: string, createdAt: number, cardId?: string) =>
      (cardId && closed.has(cardId)) || (deferredUntil?.get(ketchupDeferralKey({ id, createdAt })) ?? 0) > Date.now();
    const liveVetoIds = new Set<string>();
    const seenTitleKeys = new Set<string>();
    if (trustScope === butlerAccountScope) {
      for (const item of vetoActions) {
        if (
          item.accountScope === butlerAccountScope &&
          (item.status === 'pending' || item.status === 'ready_to_execute')
        ) {
          liveVetoIds.add(item.id);
          const titleKey = normalizeSuggestionTitleKey(item.title);
          if (titleKey) seenTitleKeys.add(titleKey);
        }
      }
    }
    const pendingOrReadyVetos = liveVetoIds.size;
    let unseenSuggestions = 0;
    if (lookScope === butlerAccountScope) {
      for (const item of lookSuggestions) {
        if (item.status !== 'open' || hidden('suggestion:' + item.id, item.createdAt, item.ref?.todoId)) continue;
        const titleKey = normalizeSuggestionTitleKey(item.title);
        if (titleKey) seenTitleKeys.add(titleKey);
        if (item.seenAt !== undefined) continue;
        if (item.vetoActionId && liveVetoIds.has(item.vetoActionId)) continue;
        unseenSuggestions += 1;
      }
    }
    let unreadNonSilentInsights = 0;
    if (cognitionScope === butlerAccountScope) {
      for (const item of cognitionInsights) {
        if (item.status !== 'unread' || item.level === 'silent_log' || item.kind !== 'decision') continue;
        if (hidden('insight:' + item.id, item.createdAt, item.ref?.todoId)) continue;
        if (
          (item.ref?.actionId && liveVetoIds.has(item.ref.actionId)) ||
          item.suggestedActions?.some((action) => action.actionId && liveVetoIds.has(action.actionId))
        ) {
          continue;
        }
        const titleKey = normalizeSuggestionTitleKey(item.title);
        if (titleKey && seenTitleKeys.has(titleKey)) continue;
        if (titleKey) seenTitleKeys.add(titleKey);
        unreadNonSilentInsights += 1;
      }
    }
    const seenPermissionRequestIds = new Set<string>();
    for (const session of Object.values(acpSessions)) {
      if (session.accountScope && session.accountScope !== butlerAccountScope) continue;
      for (const perm of session.pendingPermissions) {
        const reqKey = perm.requestId || `${session.sessionKey}:${perm.createdAt}`;
        if (seenPermissionRequestIds.has(reqKey)) continue;
        seenPermissionRequestIds.add(reqKey);
      }
    }
    const pendingAcpPermissions = seenPermissionRequestIds.size;
    return {
      butlerProactiveCount:
        unseenSuggestions + pendingOrReadyVetos + unreadNonSilentInsights + pendingAcpPermissions,
      butlerPendingVetoCount: pendingOrReadyVetos,
    };
  }, [
    acpSessions,
    butlerAccountScope,
    cognitionInsights,
    cognitionScope,
    deferredUntil,
    lookScope,
    lookSuggestions,
    trustScope,
    vetoActions,
    workCards,
  ]);
  const butlerProactiveTitle = butlerProactiveCount > 0
    ? butlerPendingVetoCount > 0
      ? t('nav.rail.butlerProactiveWithVeto', {
          count: butlerProactiveCount,
          vetos: butlerPendingVetoCount,
        })
      : t('nav.rail.butlerProactiveCount', { count: butlerProactiveCount })
    : '';
  const workAttentionCount = useMemo(() => countWorkAttention({
    cards: workCards, sessions: workSessions, actions: workActions, evidences: workEvidences,
  }, butlerAccountScope), [workActions, workCards, workSessions, workEvidences, butlerAccountScope]);

  const calendarEvents = useCalendar((s) => s.events);
  const todayEventCount = useMemo(() => {
    const today = todayKey();
    return (
      eventsForDate(calendarEvents, today).filter((e) => !isEventDone(e, today)).length +
      todos.filter((t) => !t.done && t.due === today).length
    );
  }, [calendarEvents, todos]);

  const { unreadTotal, hasAlert } = useMemo(
    () => ({
      unreadTotal: totalUnread(subscriptions),
      hasAlert: Object.values(subscriptions).some((s) => countsTowardUnread(s) && s.alert),
    }),
    [subscriptions],
  );

  const [localExpanded, setLocalExpanded] = useState(false);
  const panelOpen = useChat(s => s.rightPanel !== null);
  const [narrowRail, setNarrowRail] = useState(false);
  const [expandedHere, setExpandedHere] = useState(false);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const closeRail = () => {
    setExpandedHere(false);
    (launchButton.current ?? collapseButton.current)?.focus();
  };
  useEffect(() => {
    if (!moreToolsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        setMoreToolsOpen(false);
        moreToolsButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [moreToolsOpen]);

  useEffect(() => {
    if (!expandedHere || plusMenu || moreToolsOpen) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      closeRail();
    };
    document.addEventListener('keydown', dismiss, true);
    return () => document.removeEventListener('keydown', dismiss, true);
  }, [expandedHere, plusMenu]);
  useEffect(() => {
    if (!window.matchMedia) return;
    const narrow = window.matchMedia(active === 'messages' && panelOpen ? '(max-width: 1180px)' : '(max-width: 939px)');
    const resize = () => { setNarrowRail(narrow.matches); setExpandedHere(false); };
    resize();
    narrow.addEventListener('change', resize);
    return () => narrow.removeEventListener('change', resize);
  }, [panelOpen, active]);
  const messagesDragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (messagesDragTimerRef.current) clearTimeout(messagesDragTimerRef.current);
  }, []);
  const isCollapsed = frame ? !expandedHere : narrowRail ? !expandedHere : localMode ? !localExpanded : navRailCollapsed;
  const profileLabel = localMode ? t('nav.rail.localModeProfileTitle') : (user?.name || user?.username || t('nav.rail.profile'));
  const toggleCollapse = () => {
    if (narrowRail || frame) {
      setExpandedHere(v => !v);
    } else if (localMode) {
      setLocalExpanded((v) => !v);
    } else {
      toggleNavRailCollapsed();
    }
  };

  const launchButton = useRef<HTMLButtonElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (expandedHere && frame) menuPanel.current?.querySelector<HTMLElement>('[data-module][aria-current], [data-module]')?.focus();
  }, [expandedHere, frame]);
  useEffect(() => { setExpandedHere(false); }, [frame]);
  const plusMenuPopup = plusMenu ? (
    <>
      <div className="fixed inset-0 z-20" onClick={() => setPlusMenu(false)} />
      <div
        ref={plusMenuRef}
        role="menu"
        aria-label={t('nav.rail.newChatOrGroup')}
        onKeyDown={(e) => moveListFocus(e, 'button')}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setPlusMenu(false);
        }}
        className="rx-create-menu absolute top-full left-0 z-30 mt-1.5 w-56 rounded-xl border border-line bg-panel p-1 shadow-pop"
      >
        <button
          type="button"
          onClick={() => {
            setPlusMenu(false);
            setDialog('dm');
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink hover:bg-fill-hover"
        >
          <MessageCirclePlus size={14} className="text-ink-2" />
          {t('nav.plus.newChat')}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlusMenu(false);
            setDialog('group');
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink hover:bg-fill-hover"
        >
          <UsersRound size={14} className="text-ink-2" />
          {t('nav.plus.createGroup')}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlusMenu(false);
            setDialog('team');
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink hover:bg-fill-hover"
        >
          <Users size={14} className="text-ink-2" />
          {t('nav.plus.createTeam')}
        </button>
        {/* Rocket.Chat 允许不选消息直接开讨论；服务端关掉讨论后不给入口 */}
        {discussionsEnabled && (
          <button
            type="button"
            onClick={() => {
              setPlusMenu(false);
              setDialog('discussion');
            }}
            className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink hover:bg-fill-hover"
          >
            <MessagesSquare size={14} className="text-ink-2" />
            {t('nav.plus.createDiscussion')}
          </button>
        )}
        {discussionsEnabled && (
          <button
            type="button"
            onClick={() => {
              setPlusMenu(false);
              setDialog('ai-discussion');
            }}
            className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-primary hover:bg-primary-light/60"
          >
            <Bot size={14} className="text-primary" />
            {t('nav.plus.createAiDiscussion')}
          </button>
        )}
        <div className="my-1 h-px bg-line" />
        <button
          type="button"
          onClick={() => {
            setPlusMenu(false);
            useCommandUi.getState().open({ kind: 'join', prefill: '' });
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink hover:bg-fill-hover"
        >
          <Hash size={14} className="text-ink-2" />
          {t('nav.plus.joinChannel')}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlusMenu(false);
            useCommandUi.getState().open({ kind: 'status', prefill: '' });
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink hover:bg-fill-hover"
        >
          <Smile size={14} className="text-ink-2" />
          {t('nav.plus.setStatus')}
        </button>
      </div>
    </>
  ) : null;

  return (
    <nav
      aria-label={t('nav.rail.ariaLabel')}
      data-collapsed={isCollapsed}
      data-local={localMode || undefined}
      data-frame={frame}
      data-transient={(narrowRail || !!frame) && expandedHere || undefined}
      className={`rx-rail flex ${isCollapsed ? 'w-[52px] px-1.5' : 'w-[196px] px-2.5'} shrink-0 flex-col bg-surface-1 pb-2 text-ink transition-[width,padding] duration-150`}
    >
      {expandedHere && <div className="rx-rail-backdrop" aria-hidden="true" onClick={closeRail} />}
      <div className="workspace-chrome">
        {frame !== 'mobile' && <button type="button" ref={launchButton} className="workspace-switch"
          aria-expanded={expandedHere} title={t('nav.workspace.open')} onClick={toggleCollapse}>
          {frame === 'assistant' && <Rocket size={17} aria-hidden="true" />}
          RocketX <ChevronDown size={13} />
        </button>}
        {frame === 'assistant' && <button type="button" aria-label={t('butler.sidebar.collapseAria')}
          title={t('butler.sidebar.collapseTitle')} onClick={() => useUI.getState().toggleButlerSidebarCollapsed()}>
          <PanelLeft size={17} />
        </button>}
        {frame === 'mobile' && <button type="button" className="mobile-launch" ref={launchButton}
          aria-expanded={expandedHere} title={t(expandedHere ? 'nav.rail.collapse' : 'nav.rail.expand')} onClick={toggleCollapse}>
          {expandedHere ? <X size={18} /> : <Menu size={18} />}
        </button>}
        <WorkspaceHistory key={localMode ? 'local' : user?._id} />
      </div>
      <div className="rx-rail-commands" ref={menuPanel}
        onClick={event => {
          if (!expandedHere || !(event.target instanceof Element)) return;
          const button = event.target.closest('button');
          if (button && button !== plusButtonRef.current && button !== collapseButton.current && button !== moreToolsButtonRef.current) setExpandedHere(false);
        }}
        onBlur={event => {
          if (frame && expandedHere && !plusMenu && !moreToolsOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)
              && event.relatedTarget !== launchButton.current) setExpandedHere(false);
        }}>
      {/* 头像 + 发起会话 */}
      <div className={`rx-rail-profile flex h-[60px] shrink-0 items-center ${isCollapsed ? 'justify-center' : 'justify-between gap-1.5 px-0.5'} mb-0.5`}>
        <button
          onClick={() => (localMode ? setModule('settings') : setSelfCard(true))}
          title={profileLabel}
          aria-label={isCollapsed ? profileLabel : undefined}
          className={`flex min-w-0 items-center rounded-xl transition hover:bg-fill-hover ${isCollapsed ? 'h-9 w-9 justify-center' : 'flex-1 gap-2.5 p-1'}`}
        >
          <div className="relative shrink-0">
            {localMode ? (
              <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-(--action-bg) text-(color:--action-fg)">
                <Rocket size={18} strokeWidth={1.8} aria-hidden="true" />
              </div>
            ) : (
              <Avatar
                name={user?.name || user?.username || '?'}
                username={user?.username}
                size={32}
                status={user?.status === 'online' ? undefined : user?.status}
              />
            )}
            {localMode ? (
              <span className="absolute -bottom-0.5 -right-0.5 flex h-2.5 w-2.5 items-center justify-center rounded-full bg-surface-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title={t('nav.rail.localWorkspaceReady')} />
              </span>
            ) : null}
          </div>
          {!isCollapsed && (
            localMode ? (
              <span className="min-w-0 text-left">
                <strong className="block text-sm font-semibold leading-tight">RocketX</strong>
                <span className="block truncate text-xs text-ink-3">{t('nav.rail.localMode')}</span>
              </span>
            ) : (
              <span className="min-w-0 truncate text-left text-xs font-medium text-ink">
                {user?.name || user?.username || t('nav.rail.signedIn')}
              </span>
            )
          )}
        </button>
        {!localMode && !isCollapsed ? (
          <div className="relative shrink-0">
            <button
              ref={plusButtonRef}
              onClick={() => {
                setPlusMenu((v) => !v);
              }}
              title={t('nav.rail.newChatOrGroup')}
              aria-haspopup="menu"
              aria-expanded={plusMenu}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              <Plus size={16} />
            </button>
            {plusMenuPopup}
          </div>
        ) : null}
      </div>

      {!localMode && isCollapsed ? (
        <div className="rx-team-create relative mb-1 flex justify-center shrink-0">
          <button
            ref={plusButtonRef}
            onClick={() => {
              setPlusMenu((v) => !v);
            }}
            title={t('nav.rail.newChatOrGroup')}
            aria-haspopup="menu"
            aria-expanded={plusMenu}
            className="mx-auto flex h-9 w-9 items-center justify-center rounded-[10px] text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <Plus size={17} />
          </button>
          {plusMenuPopup}
        </div>
      ) : null}

      {/* 全局搜索与专注模式收进「更多」弹层，保持左侧 Icon Rail 极致安静（仍支持 Ctrl+K） */}

      {/* 模块列表 */}
      <div className="rx-rail-modules flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden"
        onKeyDown={event => moveListFocus(event, '[data-module]')}>
        {displaySections.map((section, sectionIndex) => (
          <section
            key={section.id}
            aria-label={section.ariaLabel}
            className={sectionIndex === 0 ? 'flex flex-col gap-0.5' : 'mt-2 flex flex-col gap-0.5 border-t border-line-soft pt-2'}
          >
            {section.modules.map(({ key, label, icon: Icon }) => {
              const isActive = key === active;
              const hasBadge = (key === 'messages' && (unreadTotal > 0 || hasAlert))
                || (key === 'calendar' && todayEventCount > 0)
                || (key === 'todos' && todoOpen > 0)
                || (key === 'work-panel' && workAttentionCount > 0)
                || (key === 'butler-view' && butlerProactiveCount > 0);
              const buttonTitle = key === 'butler-view' && butlerProactiveCount > 0
                ? `${label} · ${butlerProactiveTitle}`
                : label;

              return (
                <button
                  key={key}
                  type="button"
                  data-module={key}
                  aria-current={isActive ? 'page' : undefined}
                  aria-keyshortcuts={shortcut(key)}
                  onClick={() => { setExpandedHere(false); setModule(key); }}
                  onDragOver={(e) => {
                    if (key !== 'messages' || (!hasButlerShareDrag(e.dataTransfer) && !hasAiParticipantDrag(e.dataTransfer))) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (!messagesDragTimerRef.current && active !== 'messages') {
                      messagesDragTimerRef.current = setTimeout(() => {
                        messagesDragTimerRef.current = null;
                        setModule('messages');
                      }, 350);
                    }
                  }}
                  onDragLeave={() => {
                    if (key === 'messages' && messagesDragTimerRef.current) {
                      clearTimeout(messagesDragTimerRef.current);
                      messagesDragTimerRef.current = null;
                    }
                  }}
                  title={buttonTitle}
                  aria-label={isCollapsed || (key === 'butler-view' && butlerProactiveCount > 0) ? buttonTitle : undefined}
                  className={`rx-rail-module relative flex h-9 items-center rounded-[9px] transition-colors ${
                    isCollapsed ? 'mx-auto w-9 justify-center' : 'w-full gap-2.5 px-2.5 text-sm'
                  }`}
                >
                  <Icon size={18} strokeWidth={isActive ? 2 : 1.7} className="shrink-0" aria-hidden="true" />
                  {!isCollapsed && <span className="truncate">{label}</span>}
                  {isCollapsed ? (
                    <span aria-hidden="true" className="rx-rail-hint">
                      {label}{shortcut(key) && <kbd>{shortcut(key)}</kbd>}
                    </span>
                  ) : !hasBadge && shortcut(key) ? (
                    <kbd aria-hidden="true" className="rx-rail-key ml-auto font-sans text-2xs text-ink-3">{shortcut(key)}</kbd>
                  ) : null}

                  {/* 展开态：右侧完整 Badge */}
                  {!isCollapsed && key === 'messages' && (
                    unreadTotal > 0 ? (
                      <span className="ml-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-danger px-1.5 text-2xs font-medium text-white">
                        {unreadTotal > 99 ? '99+' : unreadTotal}
                      </span>
                    ) : hasAlert ? (
                      <span className="ml-auto h-2 w-2 rounded-full bg-danger" />
                    ) : null
                  )}
                  {!isCollapsed && key === 'calendar' && todayEventCount > 0 && (
                    <span className="ml-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-fill-active px-1.5 text-2xs font-medium text-ink-2">
                      {todayEventCount}
                    </span>
                  )}
                  {!isCollapsed && key === 'todos' && todoOpen > 0 && (
                    <span
                      className={`ml-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1.5 text-2xs font-medium ${
                        todoOverdue > 0 ? 'bg-danger text-white' : 'bg-fill-active text-ink-2'
                      }`}
                      title={
                        todoOverdue > 0
                          ? tp(todoOverdue, 'nav.rail.todosOverdueOne', 'nav.rail.todosOverdueOther')
                          : tp(todoOpen, 'nav.rail.todosOpenOne', 'nav.rail.todosOpenOther')
                      }
                    >
                      {todoOpen > 99 ? '99+' : todoOpen}
                    </span>
                  )}
                  {!isCollapsed && key === 'work-panel' && workAttentionCount > 0 && (
                    <span
                      className="ml-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-warning px-1.5 text-2xs font-medium text-white"
                      title={t('nav.rail.workAttentionCount', { count: workAttentionCount })}
                    >
                      {workAttentionCount > 99 ? '99+' : workAttentionCount}
                    </span>
                  )}

                  {!isCollapsed && key === 'butler-view' && butlerProactiveCount > 0 && (
                    <span
                      data-testid="nav-butler-proactive-badge"
                      className={`ml-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1.5 text-2xs font-medium tabular-nums ${
                        butlerPendingVetoCount > 0 ? 'bg-warning text-white' : 'bg-primary text-white'
                      }`}
                      title={butlerProactiveTitle}
                    >
                      {butlerProactiveCount > 99 ? '99+' : butlerProactiveCount}
                    </span>
                  )}

                  {/* 折叠态：右上角微型红点或角标 */}
                  {isCollapsed && hasBadge && (
                    <span
                      className={`absolute top-1.5 right-1.5 flex h-2 w-2 rounded-full ${
                        key === 'butler-view'
                          ? butlerPendingVetoCount > 0
                            ? 'bg-warning'
                            : 'bg-primary'
                          : 'bg-danger'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </section>
        ))}
      </div>

      {/* 底部功能栏 */}
      <div className="rx-rail-footer relative flex shrink-0 flex-col gap-0.5 border-t border-line-soft pt-2">
        {secondaryTools.length > 0 && (
          <div className="relative">
            <button
              ref={moreToolsButtonRef}
              type="button"
              data-rail-more-tools
              onClick={() => setMoreToolsOpen((v) => !v)}
              aria-expanded={moreToolsOpen}
              aria-label={t('nav.rail.moreToolsAria')}
              title={t('nav.rail.moreToolsTitle')}
              className={isCollapsed
                ? `mx-auto flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                    SECONDARY_TOOL_IDS.has(active) ? 'bg-fill-active text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                  }`
                : `flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors ${
                    SECONDARY_TOOL_IDS.has(active) ? 'bg-fill-active font-medium text-ink' : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
                  }`}
            >
              <MoreHorizontal size={isCollapsed ? 17 : 15} />
              {!isCollapsed ? <span>{t('nav.rail.more')}</span> : null}
            </button>
            {moreToolsOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setMoreToolsOpen(false)} />
                <div
                  role="menu"
                  aria-label={t('nav.rail.moreToolsAria')}
                  className="absolute bottom-full left-0 z-30 mb-1.5 w-48 rounded-xl border border-line bg-panel p-1 shadow-pop"
                >
                  <button
                    type="button"
                    data-rail-search
                    onClick={() => {
                      setMoreToolsOpen(false);
                      setSwitcherOpen(true);
                    }}
                    className="flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
                  >
                    <span className="flex items-center gap-2.5"><Search size={14} className="opacity-80" />{t('common.search')}</span>
                    <kbd className="font-sans text-2xs text-ink-4">Ctrl+K</kbd>
                  </button>
                  <button
                    type="button"
                    data-rail-focus
                    onClick={() => {
                      setMoreToolsOpen(false);
                      setFocusDialog(true);
                    }}
                    className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
                  >
                    <Timer size={14} className="opacity-80" />
                    <span className="truncate">
                      {focusSession ? t('nav.rail.focusing', { remaining: formatRemaining(focusSession.endsAt, focusNow) }) : t('nav.rail.focus')}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreToolsOpen(false);
                      onOpenShortcuts();
                    }}
                    className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-xs text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink"
                  >
                    <Keyboard size={14} className="opacity-80" />
                    <span>{t('nav.rail.shortcuts')}</span>
                  </button>
                  <div className="my-1 border-t border-line-soft" />
                  {secondaryTools.map(({ key, label, icon: Icon }) => {
                    const itemTitle = key === 'butler-view' && butlerProactiveCount > 0
                      ? `${label} · ${butlerProactiveTitle}`
                      : label;
                    return (
                      <button
                        key={key}
                        type="button"
                        data-module={key}
                        title={itemTitle}
                        aria-label={key === 'butler-view' && butlerProactiveCount > 0 ? itemTitle : undefined}
                        onClick={() => {
                          setMoreToolsOpen(false);
                          setExpandedHere(false);
                          setModule(key);
                        }}
                        className={`flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-xs transition-colors ${
                          active === key ? 'bg-fill-active font-medium text-ink' : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
                        }`}
                      >
                        <Icon size={14} className="shrink-0 opacity-80" />
                        <span className="truncate">{label}</span>
                        {key === 'butler-view' && butlerProactiveCount > 0 && (
                          <span
                            data-testid="nav-butler-proactive-badge"
                            className={`ml-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1.5 text-2xs font-medium tabular-nums ${
                              butlerPendingVetoCount > 0 ? 'bg-warning text-white' : 'bg-primary text-white'
                            }`}
                            title={butlerProactiveTitle}
                          >
                            {butlerProactiveCount > 99 ? '99+' : butlerProactiveCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  <div className="my-1 border-t border-line-soft" />
                  <button
                    type="button"
                    onClick={() => {
                      setMoreToolsOpen(false);
                      if (offlineAuthPrompt) void exitLocalMode();
                      else setConfirmLogout(true);
                    }}
                    className={`flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-xs transition-colors hover:bg-fill-hover ${
                      offlineAuthPrompt ? 'text-primary' : 'text-ink-2 hover:text-danger'
                    }`}
                  >
                    {offlineAuthPrompt ? <LogIn size={14} /> : <LogOut size={14} />}
                    <span>{offlineAuthPrompt ? t('nav.rail.connectRocketChat') : t('nav.rail.logout')}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {offlineAuthPrompt && (
          <button
            type="button"
            onClick={() => void exitLocalMode()}
            title={t('nav.rail.connectRocketChat')}
            aria-label={t('nav.rail.connectRocketChat')}
            className={isCollapsed
              ? 'mx-auto flex h-9 w-9 items-center justify-center rounded-xl text-primary transition-colors hover:bg-fill-hover'
              : 'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium text-primary transition-colors hover:bg-fill-hover'}
          >
            <LogIn size={isCollapsed ? 17 : 15} />
            {!isCollapsed || (frame === 'assistant' && localMode) ? <span>{t('nav.rail.connectRocketChat')}</span> : null}
          </button>
        )}
        <button
          type="button"
          onClick={toggleFloatingChat}
          title={t('nav.rail.floatingChatTitle')}
          aria-label={isCollapsed ? t('nav.rail.floatingChat') : undefined}
          className={isCollapsed
            ? `mx-auto flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                floatingChatOpen ? 'bg-fill-active text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
              }`
            : `flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors ${
                floatingChatOpen ? 'bg-fill-active font-medium text-ink' : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
              }`}
        >
          <Sparkles size={isCollapsed ? 17 : 15} />
          {!isCollapsed ? <span>{t('nav.rail.floatingChat')}</span> : null}
        </button>
        <button
          data-rail-settings
          onClick={() => setModule('settings')}
          aria-current={active === 'settings' ? 'page' : undefined}
          aria-keyshortcuts={shortcut('settings')}
          title={t('nav.rail.settings')}
          className={isCollapsed
            ? `mx-auto flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                active === 'settings'
                  ? 'bg-fill-active text-ink'
                  : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
              }`
            : `flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors ${
                active === 'settings'
                  ? 'bg-fill-active font-medium text-ink'
                  : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
              }`}
        >
          <Settings size={isCollapsed ? 17 : 15} />
          {!isCollapsed || (frame === 'assistant' && localMode) ? <span>{t('nav.rail.settings')}</span> : null}
        </button>

        {/* 展开/折叠切换按钮 */}
        <button
          type="button"
          ref={collapseButton}
          onClick={toggleCollapse}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? t('nav.rail.expand') : t('nav.rail.collapse')}
          aria-label={isCollapsed ? t('nav.rail.expand') : t('nav.rail.collapse')}
          className={isCollapsed
            ? 'mx-auto flex h-9 w-9 items-center justify-center rounded-xl text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink'
            : 'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink'}
        >
          {isCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={15} />}
          {!isCollapsed ? <span>{t('nav.rail.collapseShort')}</span> : null}
        </button>
      </div>

      </div>
      {confirmLogout && (
        <ConfirmDialog
          title={t('nav.rail.logout')}
          message={t('nav.rail.logoutConfirmMessage')}
          confirmLabel={t('nav.rail.logoutConfirmAction')}
          onConfirm={() => void logout()}
          onClose={() => setConfirmLogout(false)}
        />
      )}

      {dialog === 'dm' && <StartDMDialog onClose={closeCreateDialog} />}
      {(dialog === 'group' || dialog === 'team') && (
        <CreateGroupDialog kind={dialog} onClose={closeCreateDialog} />
      )}
      {dialog === 'discussion' && <CreateRoomDiscussionDialog onClose={closeCreateDialog} />}
      {dialog === 'ai-discussion' && <CreateRoomDiscussionDialog defaultAi onClose={closeCreateDialog} />}
      {focusDialog && <FocusDialog onClose={() => setFocusDialog(false)} />}
      {selfCard && user && (
        <UserCard
          user={{ username: user.username, name: user.name, status: user.status }}
          onClose={() => setSelfCard(false)}
        />
      )}
    </nav>
  );
}
