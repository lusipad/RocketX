import { create } from 'zustand';
import { DEFAULT_BUTLER_VIEW, type ButlerWorkspaceView } from '../lib/butlerWorkspace';
import {
  AI_RUNTIME_PROVIDER_STORAGE_KEY,
  getAiRuntimeProvider,
  readAiRuntimeProvider,
  runtimeFeatures,
  type AiRuntimeProvider,
} from '../lib/runtimeMode';
import type { StartupFailure, StartupStage } from '../lib/startup';

export type ModuleKey = string;
export type ButlerTaskProvider = AiRuntimeProvider;
export type TeamSpaceTab = 'agents' | 'autopilots' | 'guardrails' | 'skills';
export type AutopilotsSpaceTab = 'autopilots' | 'guardrails' | 'webhooks';
export type WorkSpaceViewModeState = 'list' | 'kanban' | 'calendar' | 'inbox' | 'ado';

/** 内置模块顺序：3 个核心主空间（工作 / 消息 / 员工）+ 设置。 */
export const MODULE_ORDER: ModuleKey[] = [
  'work-panel',
  'messages',
  'team',
  'settings',
];

const ROUTABLE_MODULES = new Set<ModuleKey>([
  ...MODULE_ORDER,
  'butler-view',
  'workbench',
  'todos',
  'calendar',
  'downloads',
  'contacts',
]);

export const UI_MODULE_STORAGE_KEY = 'rcx-ui';
export const NAV_COLLAPSED_STORAGE_KEY = 'rcx-nav-collapsed';
export const BUTLER_TASK_PROVIDER_STORAGE_KEY = AI_RUNTIME_PROVIDER_STORAGE_KEY;
export const DEFAULT_WORK_ITEM_STATE_FILTER = '__default_hide_shelved__';

/** 工作台内部的子标签（提到全局状态，切走再回来才能停在原来那页） */
export type WorkbenchTab = 'overview' | 'workitems' | 'contributions' | 'prs' | 'builds' | `query:${string}`;

interface ModuleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): ModuleStorage | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage && typeof window.localStorage.getItem === 'function') {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      return localStorage;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readPersistedUIValue(storage: ModuleStorage | undefined = browserStorage()): unknown {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UI_MODULE_STORAGE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  } catch {
    return null;
  }
}

export function migratePersistedModule(value: unknown): ModuleKey {
  if (value === 'contributions') return 'workbench';
  if (value === 'autopilots') return 'team';
  return typeof value === 'string' && ROUTABLE_MODULES.has(value) ? value : 'messages';
}

function persistedModuleValue(parsed: unknown): unknown {
  const record = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
  const state = record?.state && typeof record.state === 'object'
    ? record.state as Record<string, unknown>
    : undefined;
  return record?.module ?? state?.module ?? parsed;
}

export function readPersistedModule(storage: ModuleStorage | undefined = browserStorage()): ModuleKey {
  if (!storage || typeof storage.getItem !== 'function') return 'messages';
  const rawCheck = storage.getItem(UI_MODULE_STORAGE_KEY);
  if (!rawCheck && storage?.getItem('rcx-local-mode') === '1' && runtimeFeatures().butler) {
    return 'work-panel';
  }
  if (!storage) return 'messages';
  try {
    const parsed = readPersistedUIValue(storage);
    const module = migratePersistedModule(persistedModuleValue(parsed));
    return !runtimeFeatures().butler && (module === 'butler-view' || module === 'work-panel' || module === 'team' || module === 'autopilots')
      ? 'messages'
      : module;
  } catch {
    return 'messages';
  }
}

export function readPersistedNavCollapsed(storage: ModuleStorage | undefined = browserStorage()): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(NAV_COLLAPSED_STORAGE_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function persistNavCollapsed(collapsed: boolean, storage: ModuleStorage | undefined = browserStorage()): void {
  try {
    storage?.setItem(NAV_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // 忽略受限
  }
}

export function readPersistedWorkbenchTab(
  storage: ModuleStorage | undefined = browserStorage(),
): WorkbenchTab {
  return persistedModuleValue(readPersistedUIValue(storage)) === 'contributions'
    ? 'contributions'
    : 'overview';
}

export function readPersistedButlerTaskProvider(
  storage: ModuleStorage | undefined = browserStorage(),
): ButlerTaskProvider {
  return readAiRuntimeProvider(storage);
}

export function readPersistedWorkItemStateFilter(
  storage: ModuleStorage | undefined = browserStorage(),
): string {
  if (!storage) return DEFAULT_WORK_ITEM_STATE_FILTER;
  try {
    const parsed = readPersistedUIValue(storage);
    const record = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
    const state = record?.state && typeof record.state === 'object'
      ? record.state as Record<string, unknown>
      : undefined;
    const value = record?.workItemStateFilter ?? state?.workItemStateFilter;
    return typeof value === 'string' && value ? value : DEFAULT_WORK_ITEM_STATE_FILTER;
  } catch {
    return DEFAULT_WORK_ITEM_STATE_FILTER;
  }
}

function persistUIState(patch: { module?: ModuleKey; workItemStateFilter?: string }): void {
  try {
    const storage = browserStorage();
    if (!storage) return;
    storage.setItem(UI_MODULE_STORAGE_KEY, JSON.stringify({
      module: patch.module ?? readPersistedModule(storage),
      workItemStateFilter: patch.workItemStateFilter ?? readPersistedWorkItemStateFilter(storage),
    }));
  } catch {
    // 浏览器禁用存储时保持内存态即可。
  }
}

let moduleValidator = (module: ModuleKey) => ROUTABLE_MODULES.has(module);

export function installModuleValidator(validator: (module: ModuleKey) => boolean): void {
  moduleValidator = validator;
}

/** 会话列表分组过滤（飞书「分组」栏） */
export type ConvFilter =
  | 'all'
  | 'unread'
  | 'mentions'
  | 'favorites'
  | 'dm'
  /** 多人聊天：没有名字、由参与者拼出来的直聊（RC 里 t 仍是 'd'） */
  | 'multi'
  | 'groups'
  | 'teams'
  | 'discussions'
  | 'hidden';

interface UIState {
  module: ModuleKey;
  initialSettingsSection?: 'ai' | 'desktop' | 'workbench' | 'advanced';
  convFilter: ConvFilter;
  /** 选中的自定义分组 id（非空时覆盖 convFilter） */
  activeFolder: string | null;
  /** 未读会话打开后暂留在列表，切到下一条时再移除，避免列表当场跳动。 */
  retainedUnreadRid: string | null;
  switcherOpen: boolean;
  switcherCommandCenter: boolean;
  /** 命令帮助「点击插入」或管家卡片「填入草稿」往输入框播种文本；nonce 保证重复操作也能触发 */
  composerSeed: { text: string; nonce: number; mode?: 'command' | 'append' } | null;
  /** 从聊天消息拖入或发送给群内驻场管家的预填上下文 */
  roomButlerDraftSeed: { rid: string; text: string; nonce: number } | null;
  /** Codex 工作区的一级视图。 */
  butlerView: ButlerWorkspaceView;
  /** 管家辅助与进化中心当前子标签 */
  assistantTab: 'briefing' | 'cognition' | 'skills' | 'memories' | 'archive';
  /** 从房间跳转时需要聚焦的同一条 AI 托管会话。 */
  selectedHostedSessionKey: string | null;
  /** 在 ACP 工作台预选或聚焦的本地 Agent ID。 */
  selectedAcpAgentId: string | null;
  /** 跳转到一级工作面板时待聚焦的工作卡片 ID。 */
  pendingWorkTargetId: string | null;
  /** 一级工作空间当前视图（列表 / 看板 / 日历 / 收件箱 / ADO 外部源） */
  workViewMode: WorkSpaceViewModeState;
  /** 一级工作空间当前打开的工作卡 ID */
  workSelectedId: string | null;
  /** 一级工作空间当前项目筛选 */
  workProjectFilter: string;
  /** 全局新建工作弹窗开关 */
  workCreateDialogOpen: boolean;
  /** 统一空间侧栏折叠态与宽度 */
  spaceSidebarCollapsed: boolean;
  spaceSidebarWidth: number;
  /** 团队空间当前子标签 */
  teamTab: TeamSpaceTab;
  /** 自动化空间当前子标签 */
  autopilotsTab: AutopilotsSpaceTab;
  /** 轻量悬浮 Chief 对话抽屉开关 */
  floatingChatOpen: boolean;
  /** 本次启动独占使用的 AI 运行时。 */
  aiRuntimeProvider: AiRuntimeProvider;
  /** 本地 AI 运行时是否仍在后台解压/探测中。 */
  aiRuntimeProbing: boolean;
  /** 工作台当前子标签（切模块后保持，不重置回概览） */
  workbenchTab: WorkbenchTab;
  /** 「我的工作项」的状态筛选（切页/切模块后保持，issue #17.1） */
  workItemStateFilter: string;
  /** 拉取请求页的子 tab（待我评审/我提的），同样切走保持 */
  prTab: 'review' | 'mine';
  /** 构建页「只看失败」开关，切走保持 */
  buildsFailedOnly: boolean;
  startupStage: StartupStage;
  startupError: StartupFailure | null;
  retryStartup: () => Promise<void>;
  setModule: (m: ModuleKey, initialSettingsSection?: 'ai' | 'desktop' | 'workbench' | 'advanced') => void;
  setConvFilter: (f: ConvFilter) => void;
  setActiveFolder: (id: string | null) => void;
  retainUnread: (rid: string | null) => void;
  setSwitcherOpen: (open: boolean) => void;
  openCommandCenter: () => void;
  seedComposer: (text: string, mode?: 'command' | 'append') => void;
  seedRoomButler: (rid: string, text: string) => void;
  openButlerKetchup: () => void;
  openButlerHarness: () => void;
  openButlerConversation: (focusSessionKey?: string) => void;
  openButlerAssistant: (tab?: 'briefing' | 'cognition' | 'skills' | 'memories' | 'archive') => void;
  openWorkPanel: (targetWorkId?: string | null) => void;
  consumePendingWorkTarget: () => string | null;
  setWorkViewMode: (mode: WorkSpaceViewModeState) => void;
  setWorkSelectedId: (id: string | null) => void;
  setWorkProjectFilter: (project: string) => void;
  setWorkCreateDialogOpen: (open: boolean) => void;
  toggleSpaceSidebarCollapsed: () => void;
  setSpaceSidebarWidth: (width: number) => void;
  setAssistantTab: (tab: 'briefing' | 'cognition' | 'skills' | 'memories' | 'archive') => void;
  openAcpHub: (agentId?: string | null) => void;
  setTeamTab: (tab: TeamSpaceTab) => void;
  openTeamSpace: (tab?: TeamSpaceTab) => void;
  setAutopilotsTab: (tab: AutopilotsSpaceTab) => void;
  openAutopilotsSpace: (tab?: AutopilotsSpaceTab) => void;
  setFloatingChatOpen: (open: boolean) => void;
  toggleFloatingChat: () => void;
  setButlerView: (view: ButlerWorkspaceView) => void;
  setSelectedHostedSessionKey: (sessionKey: string | null) => void;
  setSelectedAcpAgentId: (agentId: string | null) => void;
  setWorkbenchTab: (t: WorkbenchTab) => void;
  setWorkItemStateFilter: (s: string) => void;
  setPrTab: (t: 'review' | 'mine') => void;
  navRailCollapsed: boolean;
  setNavRailCollapsed: (collapsed: boolean) => void;
  toggleNavRailCollapsed: () => void;
  butlerSidebarCollapsed: boolean;
  setButlerSidebarCollapsed: (collapsed: boolean) => void;
  toggleButlerSidebarCollapsed: () => void;
  setBuildsFailedOnly: (v: boolean) => void;
}

export const useUI = create<UIState>((set) => ({
  module: readPersistedModule(),
  convFilter: 'all',
  activeFolder: null,
  retainedUnreadRid: null,
  switcherOpen: false,
  switcherCommandCenter: false,
  composerSeed: null,
  roomButlerDraftSeed: null,
  butlerView: DEFAULT_BUTLER_VIEW,
  assistantTab: 'briefing',
  selectedHostedSessionKey: null,
  selectedAcpAgentId: null,
  pendingWorkTargetId: null,
  workViewMode: 'list',
  workSelectedId: null,
  workProjectFilter: 'all',
  workCreateDialogOpen: false,
  spaceSidebarCollapsed: false,
  spaceSidebarWidth: 212,
  teamTab: 'agents',
  autopilotsTab: 'autopilots',
  floatingChatOpen: false,
  aiRuntimeProvider: getAiRuntimeProvider(),
  aiRuntimeProbing: false,
  workbenchTab: readPersistedWorkbenchTab(),
  workItemStateFilter: readPersistedWorkItemStateFilter(),
  prTab: 'review',
  buildsFailedOnly: false,
  startupStage: 'idle',
  startupError: null,
  retryStartup: async () => {},
  setModule: (m, initialSettingsSection) => {
    if (moduleValidator(m)) {
      persistUIState({ module: m });
      set((state) =>
        m === 'butler-view'
          ? {
              module: m,
              butlerView: DEFAULT_BUTLER_VIEW,
              selectedHostedSessionKey: null,
            }
          : m === 'work' && state.module === 'work'
            ? { module: m, workSelectedId: null, initialSettingsSection }
            : { module: m, initialSettingsSection },
      );
    }
  },
  setConvFilter: (f) =>
    set({
      convFilter: f,
      activeFolder: null,
      ...(f === 'unread' ? {} : { retainedUnreadRid: null }),
    }),
  setActiveFolder: (id) => set({ activeFolder: id, retainedUnreadRid: null }),
  retainUnread: (rid) => set({ retainedUnreadRid: rid }),
  setSwitcherOpen: (open) =>
    set({ switcherOpen: open, ...(open ? {} : { switcherCommandCenter: false }) }),
  openCommandCenter: () => set({ switcherOpen: true, switcherCommandCenter: true }),
  seedComposer: (text, mode = 'command') =>
    set((state) => ({ composerSeed: { text, nonce: (state.composerSeed?.nonce ?? 0) + 1, mode } })),
  seedRoomButler: (rid, text) =>
    set((state) => ({ roomButlerDraftSeed: { rid, text, nonce: (state.roomButlerDraftSeed?.nonce ?? 0) + 1 } })),
  openButlerKetchup: () => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'butler-view' });
    set({
      module: 'butler-view',
      butlerView: 'ketchup',
      selectedHostedSessionKey: null,
    });
  },
  openButlerHarness: () => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'team' });
    set({
      module: 'team',
      teamTab: 'guardrails',
      autopilotsTab: 'guardrails',
      selectedHostedSessionKey: null,
    });
  },
  openButlerConversation: (focusSessionKey?: string) => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'butler-view' });
    set({
      module: 'butler-view',
      butlerView: 'conversation',
      selectedHostedSessionKey: focusSessionKey ?? null,
    });
  },
  openButlerAssistant: (tab) => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'butler-view' });
    set((state) => ({
      module: 'butler-view',
      butlerView: 'assistant',
      assistantTab: tab ?? state.assistantTab,
      selectedHostedSessionKey: null,
    }));
  },
  openWorkPanel: (targetWorkId) => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'work-panel' });
    set({
      module: 'work-panel',
      pendingWorkTargetId: targetWorkId ?? null,
    });
  },
  consumePendingWorkTarget: () => {
    let target: string | null = null;
    set((state) => {
      target = state.pendingWorkTargetId;
      return state.pendingWorkTargetId ? { pendingWorkTargetId: null } : state;
    });
    return target;
  },
  setAssistantTab: (tab) => set({ assistantTab: tab }),
  openAcpHub: (agentId) => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'team' });
    set((state) => ({
      module: 'team',
      teamTab: 'agents',
      butlerView: 'acp-hub',
      selectedHostedSessionKey: null,
      selectedAcpAgentId: agentId === undefined ? state.selectedAcpAgentId : agentId,
    }));
  },
  setTeamTab: (teamTab) => set({ teamTab }),
  openTeamSpace: (tab) => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'team' });
    set((state) => ({ module: 'team', teamTab: tab ?? state.teamTab }));
  },
  setAutopilotsTab: (autopilotsTab) => set({ autopilotsTab }),
  openAutopilotsSpace: (tab) => {
    if (!runtimeFeatures().butler) return;
    if (tab === 'webhooks') {
      persistUIState({ module: 'settings' });
      set({ module: 'settings', initialSettingsSection: 'advanced' });
      return;
    }
    const nextTeamTab: TeamSpaceTab = tab === 'guardrails' ? 'guardrails' : 'autopilots';
    persistUIState({ module: 'team' });
    set((state) => ({
      module: 'team',
      teamTab: nextTeamTab,
      autopilotsTab: tab ?? state.autopilotsTab,
    }));
  },
  setFloatingChatOpen: (floatingChatOpen) => set({ floatingChatOpen }),
  toggleFloatingChat: () => set((state) => ({ floatingChatOpen: !state.floatingChatOpen })),
  setWorkViewMode: (workViewMode) => set({ workViewMode }),
  setWorkSelectedId: (workSelectedId) => set({ workSelectedId }),
  setWorkProjectFilter: (workProjectFilter) => set({ workProjectFilter }),
  setWorkCreateDialogOpen: (workCreateDialogOpen) => set({ workCreateDialogOpen }),
  toggleSpaceSidebarCollapsed: () =>
    set((state) => ({ spaceSidebarCollapsed: !state.spaceSidebarCollapsed })),
  setSpaceSidebarWidth: (width) =>
    set({ spaceSidebarWidth: Math.min(320, Math.max(176, Math.round(width))) }),
  setButlerView: (view) => {
    if (!runtimeFeatures().butler) return;
    persistUIState({ module: 'butler-view' });
    set({
      module: 'butler-view',
      butlerView: view,
      ...(view === 'hosting' ? {} : { selectedHostedSessionKey: null }),
    });
  },
  setSelectedHostedSessionKey: (sessionKey) => set({
    selectedHostedSessionKey: sessionKey,
  }),
  setSelectedAcpAgentId: (agentId) => set({ selectedAcpAgentId: agentId }),
  setWorkbenchTab: (t) => set({ workbenchTab: t }),
  setWorkItemStateFilter: (s) => {
    persistUIState({ workItemStateFilter: s });
    set({ workItemStateFilter: s });
  },
  setPrTab: (t) => set({ prTab: t }),
  navRailCollapsed: readPersistedNavCollapsed(),
  setNavRailCollapsed: (collapsed) => {
    persistNavCollapsed(collapsed);
    set({ navRailCollapsed: collapsed });
  },
  toggleNavRailCollapsed: () => set((state) => {
    const next = !state.navRailCollapsed;
    persistNavCollapsed(next);
    return { navRailCollapsed: next };
  }),
  butlerSidebarCollapsed: false,
  setButlerSidebarCollapsed: (collapsed) => set({ butlerSidebarCollapsed: collapsed }),
  toggleButlerSidebarCollapsed: () => set((state) => ({ butlerSidebarCollapsed: !state.butlerSidebarCollapsed })),
  setBuildsFailedOnly: (v) => set({ buildsFailedOnly: v }),
}));
