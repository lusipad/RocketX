import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Bookmark,
  FolderKanban,
  Inbox,
  List,
  Plus,
  Square,
  SquareKanban,
  Tag,
  Trash2,
  UserCheck,
} from 'lucide-react';
import '../agent/acpButlerWiring';
import '../agent/codexHostTools';
import { cancelWorkCardRun } from '../agent/workRunExecutor';
import { evaluateAndDispatchDueWakeups } from '../agent/workWakeupScheduler';
import AppCloseSurvivalBridge from '../components/AppCloseSurvivalBridge';
import BotWakeupBridge from '../components/BotWakeupBridge';
import NeedsYouDrawer, { useGlobalAttentionBridge } from '../components/NeedsYouDrawer';
import SpaceSidebarShell from '../components/SpaceSidebarShell';
import WorkSpaceBoard, { type WorkSpaceViewMode } from '../components/WorkSpaceBoard';
import CreateWorkDialog from '../components/work/CreateWorkDialog';
import LabelManagerDialog from '../components/work/LabelManagerDialog';
import WorkProjectDetail from '../components/work/WorkProjectDetail';
import { countWorkAttention } from '../lib/workCardDigest';
import { subscribeButlerAccountSelection } from '../platform/butlerAccountReady';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotTrust } from '../stores/botTrust';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { classifyNotificationTab, useWorkInbox } from '../stores/workInbox';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkProjects } from '../stores/workProjects';
import { useWorkViews } from '../stores/workViews';
import { useWorkWakeups } from '../stores/workWakeups';
import DocsPage from './DocsPage';

const STUCK_THRESHOLD_MS = 10 * 60 * 1000;

function formatElapsedCompact(startedAt: number, now: number): string {
  const sec = Math.max(1, Math.floor((now - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h`;
}

type ActiveCanvasMode = 'board' | 'my_issues' | 'project_detail' | 'docs';

/**
 * 一级「工作」空间：统一 SpaceSidebarShell + paper-in-shell 画布。
 * 整合收件箱 / 我的工作 / 全部工作 / 看板 / 知识文档 / 实时运行队列 / 一等项目实体 / 自定义视图 / 标签管理。
 */
export default function WorkPanelPage() {
  useGlobalAttentionBridge();
  const scope = useAuth(() => resolveButlerAccountScope());
  const pendingWorkTargetId = useUI((state) => state.pendingWorkTargetId);
  const consumePendingWorkTarget = useUI((state) => state.consumePendingWorkTarget);

  const subView = useUI((s) => s.workViewMode);
  const setSubView = useUI((s) => s.setWorkViewMode);
  const selectedWorkId = useUI((s) => s.workSelectedId);
  const setSelectedWorkId = useUI((s) => s.setWorkSelectedId);
  const selectedProject = useUI((s) => s.workProjectFilter);
  const setSelectedProject = useUI((s) => s.setWorkProjectFilter);
  const creatingWork = useUI((s) => s.workCreateDialogOpen);
  const setCreatingWork = useUI((s) => s.setWorkCreateDialogOpen);

  const cards = useWorkLedger((state) => state.cards);
  const runs = useWorkLedger((state) => state.runs);
  const sessions = useWorkLedger((state) => state.sessions);
  const actions = useWorkLedger((state) => state.actions);
  const evidences = useWorkLedger((state) => state.evidences);
  const hydrate = useWorkLedger((state) => state.hydrate);
  const vetoActions = useBotTrust((state) => state.vetoActions);
  const lookScope = useBotLookAround((state) => state.accountScope);
  const lookSuggestions = useBotLookAround((state) => state.suggestions);
  const hydrateLookAround = useBotLookAround((state) => state.hydrate);
  const notifications = useWorkInbox((state) => state.notifications);
  const hydrateInbox = useWorkInbox((state) => state.hydrate);
  const projects = useWorkProjects((state) => state.projects);
  const hydrateProjects = useWorkProjects((state) => state.hydrate);
  const ensureProjectsFromCards = useWorkProjects((state) => state.ensureFromCards);
  const upsertProject = useWorkProjects((state) => state.upsertProject);
  const customViews = useWorkViews((state) => state.views);
  const hydrateViews = useWorkViews((state) => state.hydrate);
  const upsertView = useWorkViews((state) => state.upsertView);
  const deleteView = useWorkViews((state) => state.deleteView);
  const hydrateWakeups = useWorkWakeups((state) => state.hydrate);

  const [canvasMode, setCanvasMode] = useState<ActiveCanvasMode>('board');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [labelManagerOpen, setLabelManagerOpen] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [addingView, setAddingView] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    void hydrate();
    void hydrateInbox();
    hydrateLookAround(scope);
    void hydrateProjects();
    void hydrateViews();
    void hydrateWakeups();
  }, [hydrate, hydrateInbox, hydrateLookAround, hydrateProjects, hydrateViews, hydrateWakeups, scope]);

  // Auto-migrate historical `projectKey` strings into first-class Project entities
  useEffect(() => {
    if (cards.length > 0) {
      void ensureProjectsFromCards(cards);
    }
  }, [cards, ensureProjectsFromCards]);

  // Periodic background Wakeup evaluation (zero-token pure condition checks)
  useEffect(() => {
    const timer = window.setInterval(() => {
      void evaluateAndDispatchDueWakeups(Date.now()).catch(() => undefined);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => subscribeButlerAccountSelection(() => setSelectedWorkId(null)), [setSelectedWorkId]);

  useEffect(() => {
    if (!pendingWorkTargetId) return;
    const consumed = consumePendingWorkTarget();
    if (consumed) {
      setCanvasMode('board');
      setSubView('list');
      setSelectedWorkId(consumed);
    }
  }, [pendingWorkTargetId, consumePendingWorkTarget, setSubView, setSelectedWorkId]);

  // Global `C` shortcut inside Work Space to open CreateWorkDialog
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target
        && (target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT'
          || target.isContentEditable)
      ) {
        return;
      }
      if (e.key.toLowerCase() === 'c' && !creatingWork && canvasMode !== 'docs') {
        e.preventDefault();
        setCreatingWork(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [creatingWork, canvasMode, setCreatingWork]);

  const attentionCount = useMemo(() => {
    const liveNotifs = notifications.filter((n) => classifyNotificationTab(n, nowTick) === 'live').length;
    const pendingVetos = vetoActions.filter((v) => v.status === 'pending' || v.status === 'ready_to_execute').length;
    const openSuggestions = lookScope === scope
      ? lookSuggestions.filter((item) => item.status === 'open').length
      : 0;
    if (liveNotifs > 0) return liveNotifs + pendingVetos + openSuggestions;
    return countWorkAttention({ cards, sessions, actions, evidences }, scope) + pendingVetos + openSuggestions;
  }, [notifications, cards, sessions, actions, evidences, scope, vetoActions, lookScope, lookSuggestions, nowTick]);

  const workingEntries = useMemo(() => {
    const activeRunByCard = new Map<string, (typeof runs)[number]>();
    for (const run of runs) {
      if (run.status === 'running' || run.status === 'queued' || run.status === 'verifying') {
        activeRunByCard.set(run.todoId, run);
      }
    }
    const activeSessionByCard = new Map<string, (typeof sessions)[number]>();
    for (const sess of sessions) {
      if (sess.todoId && sess.runtimeStatus === 'running') {
        activeSessionByCard.set(sess.todoId, sess);
      }
    }

    return cards
      .filter((card) => {
        if (card.done || card.state.stage === 'done' || card.state.waitState === 'canceled') return false;
        return card.state.stage === 'in_progress' || activeRunByCard.has(card.id) || activeSessionByCard.has(card.id);
      })
      .map((card) => {
        const run = activeRunByCard.get(card.id) ?? null;
        const sess = activeSessionByCard.get(card.id) ?? null;
        const lastBeat = run?.heartbeatAt ?? run?.updatedAt ?? run?.startedAt ?? card.updatedAt ?? card.createdAt;
        const isStuck = Boolean(run && run.status === 'running' && nowTick - lastBeat > STUCK_THRESHOLD_MS);
        const stateKind: 'running' | 'queued' | 'verifying' | 'stuck' | 'active' = isStuck
          ? 'stuck'
          : run?.status === 'queued'
            ? 'queued'
            : run?.status === 'verifying'
              ? 'verifying'
              : run || sess
                ? 'running'
                : 'active';
        return {
          card,
          run,
          stateKind,
          agentName: run?.agentName ?? (sess ? sess.runtime : null),
          startedAt: run?.startedAt ?? null,
        };
      });
  }, [cards, runs, sessions, nowTick]);

  useEffect(() => {
    if (!workingEntries.some((e) => e.run)) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [workingEntries]);

  const openCardsCount = useMemo(
    () => cards.filter((c) => !c.done && c.state.stage !== 'done' && c.state.waitState !== 'canceled').length,
    [cards],
  );

  const myIssuesCount = useMemo(
    () =>
      cards.filter(
        (c) =>
          !c.done
          && c.state.stage !== 'done'
          && c.state.waitState !== 'canceled'
          && (c.state.assigneeType === 'human' || c.state.ownerKind === 'human'),
      ).length,
    [cards],
  );

  const projectCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of cards) {
      if (c.done || c.state.stage === 'done' || c.state.waitState === 'canceled') continue;
      const key = (c.state.projectKey || c.adoProject || '').trim().toLowerCase();
      if (key) map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [cards]);

  const activeProject = useMemo(
    () => (activeProjectId ? projects.find((p) => p.id === activeProjectId) ?? null : null),
    [projects, activeProjectId],
  );

  const selectSubView = (next: WorkSpaceViewMode) => {
    setCanvasMode('board');
    setActiveProjectId(null);
    setSubView(next);
    setSelectedWorkId(null);
  };

  const handleQuickCreateProject = async () => {
    const title = newProjectTitle.trim();
    if (!title) return;
    try {
      const created = await upsertProject({
        projectKey: title,
        title,
        status: 'active',
      });
      setNewProjectTitle('');
      setAddingProject(false);
      setActiveProjectId(created.id);
      setCanvasMode('project_detail');
      setSelectedWorkId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新建项目失败');
    }
  };

  const handleSaveCustomView = async () => {
    const name = newViewName.trim();
    if (!name) return;
    try {
      await upsertView({
        name,
        filtersJson: JSON.stringify({ project: selectedProject }),
        viewMode: subView,
        pinned: true,
      });
      setNewViewName('');
      setAddingView(false);
      toast.info(`已保存视图「${name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存视图失败');
    }
  };

  return (
    <div className="rx-space-shell flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <SpaceSidebarShell
        title="工作"
        headerRight={
          <button
            type="button"
            onClick={() => setCreatingWork(true)}
            title="新建工作 (C)"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <Plus size={14} />
          </button>
        }
      >
        <nav className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => selectSubView('inbox')}
            className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
              canvasMode === 'board' && subView === 'inbox' && !selectedWorkId
                ? 'bg-fill-active font-medium text-ink'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <Inbox size={14} className="shrink-0 opacity-75" />
              <span>收件箱</span>
            </span>
            {attentionCount > 0 && (
              <span className="text-xs tabular-nums opacity-80">{attentionCount}</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setCanvasMode('my_issues');
              setActiveProjectId(null);
              setSelectedProject('all');
              setSelectedWorkId(null);
            }}
            className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
              canvasMode === 'my_issues' && !selectedWorkId
                ? 'bg-fill-active font-medium text-ink'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <UserCheck size={14} className="shrink-0 opacity-75" />
              <span>我的工作</span>
            </span>
            <span className="text-xs tabular-nums opacity-70">{myIssuesCount}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedProject('all');
              selectSubView('list');
            }}
            className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
              canvasMode === 'board' && subView === 'list' && selectedProject === 'all' && !selectedWorkId
                ? 'bg-fill-active font-medium text-ink'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <List size={14} className="shrink-0 opacity-75" />
              <span>全部工作</span>
            </span>
            <span className="text-xs tabular-nums opacity-70">{openCardsCount}</span>
          </button>

          <button
            type="button"
            onClick={() => selectSubView('kanban')}
            className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
              canvasMode === 'board' && subView === 'kanban' && !selectedWorkId
                ? 'bg-fill-active font-medium text-ink'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <SquareKanban size={14} className="shrink-0 opacity-75" />
              <span>看板</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCanvasMode('docs');
              setActiveProjectId(null);
              setSelectedWorkId(null);
            }}
            className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
              canvasMode === 'docs'
                ? 'bg-fill-active font-medium text-ink'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <BookOpen size={14} className="shrink-0 opacity-75" />
              <span>知识文档</span>
            </span>
          </button>
        </nav>

        {/* Live Working Queue */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2 text-xs text-ink-4">
            <span>正在运行</span>
            <span className="tabular-nums">{workingEntries.length}</span>
          </div>
          <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
            {workingEntries.map(({ card, run, stateKind, agentName, startedAt }) => {
              const dotCls =
                stateKind === 'stuck'
                  ? 'bg-danger'
                  : stateKind === 'queued'
                    ? 'bg-warning'
                    : stateKind === 'verifying'
                      ? 'bg-success'
                      : stateKind === 'running'
                        ? 'animate-pulse bg-primary motion-reduce:animate-none'
                        : 'bg-primary/50';
              return (
                <div
                  key={card.id}
                  className={`group flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors ${
                    selectedWorkId === card.id
                      ? 'bg-fill-active font-medium text-ink'
                      : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCanvasMode('board');
                      setSelectedWorkId(card.id);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotCls}`} />
                    <span className="min-w-0 flex-1 truncate">{card.title}</span>
                  </button>
                  {run && (
                    <button
                      type="button"
                      title={`中止 ${agentName || 'Agent'} 执行`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void cancelWorkCardRun(run.id).then(() => toast.info('已发送中止指令'));
                      }}
                      className="hidden h-4 w-4 shrink-0 items-center justify-center rounded text-danger hover:bg-danger/10 group-hover:flex"
                    >
                      <Square size={9} />
                    </button>
                  )}
                  {startedAt && (
                    <span className="shrink-0 font-mono text-xs text-ink-4 group-hover:hidden">
                      {formatElapsedCompact(startedAt, nowTick)}
                    </span>
                  )}
                </div>
              );
            })}
            {workingEntries.length === 0 && (
              <div className="px-2 py-1 text-xs text-ink-4">暂无运行中任务</div>
            )}
          </div>
        </div>

        {/* First-Class Projects */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2 text-xs text-ink-4">
            <span>项目</span>
            <button
              type="button"
              onClick={() => setAddingProject((v) => !v)}
              title="新建项目"
              className="rounded p-0.5 hover:bg-fill-hover hover:text-ink"
            >
              <Plus size={11} />
            </button>
          </div>
          {addingProject && (
            <div className="mb-1.5 flex items-center gap-1 px-1.5">
              <input
                autoFocus
                type="text"
                value={newProjectTitle}
                onChange={(e) => setNewProjectTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleQuickCreateProject();
                  if (e.key === 'Escape') setAddingProject(false);
                }}
                placeholder="项目名称…"
                className="min-w-0 flex-1 rounded border border-line bg-surface-4 px-1.5 py-0.5 text-xs text-ink outline-none"
              />
            </div>
          )}
          <div className="flex flex-col gap-0.5">
            {projects
              .filter((p) => !p.archivedAt)
              .map((proj) => {
                const count = projectCounts.get(proj.projectKey.trim().toLowerCase()) ?? 0;
                const active = canvasMode === 'project_detail' && activeProjectId === proj.id;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => {
                      setActiveProjectId(proj.id);
                      setCanvasMode('project_detail');
                      setSelectedWorkId(null);
                    }}
                    className={`flex h-7 w-full items-center justify-between rounded-md px-2 text-xs transition-colors ${
                      active ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      <FolderKanban size={12} className="shrink-0 opacity-70" />
                      <span className="truncate">{proj.title}</span>
                    </span>
                    <span className="text-xs tabular-nums opacity-70">{count}</span>
                  </button>
                );
              })}
          </div>
        </div>

        {/* Custom Views & Labels Manager */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2 text-xs text-ink-4">
            <span>自定义视图</span>
            <button
              type="button"
              onClick={() => setAddingView((v) => !v)}
              title="将当前视图保存为自定义视图"
              className="rounded p-0.5 hover:bg-fill-hover hover:text-ink"
            >
              <Plus size={11} />
            </button>
          </div>
          {addingView && (
            <div className="mb-1.5 flex items-center gap-1 px-1.5">
              <input
                autoFocus
                type="text"
                value={newViewName}
                onChange={(e) => setNewViewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveCustomView();
                  if (e.key === 'Escape') setAddingView(false);
                }}
                placeholder="视图名称…"
                className="min-w-0 flex-1 rounded border border-line bg-surface-4 px-1.5 py-0.5 text-xs text-ink outline-none"
              />
            </div>
          )}
          <div className="flex flex-col gap-0.5">
            {customViews.map((v) => (
              <div key={v.id} className="group flex items-center justify-between rounded-md px-2 py-1 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink">
                <button
                  type="button"
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(v.filtersJson) as { project?: string };
                      setSelectedProject(parsed.project || 'all');
                    } catch {
                      setSelectedProject('all');
                    }
                    selectSubView((v.viewMode as WorkSpaceViewMode) || 'list');
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left"
                >
                  <Bookmark size={11} className="shrink-0 opacity-70" />
                  <span className="truncate">{v.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void deleteView(v.id)}
                  className="hidden rounded p-0.5 text-ink-4 hover:text-danger group-hover:block"
                >
                  <Trash2 size={10} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setLabelManagerOpen(true)}
              className="mt-1 flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
            >
              <Tag size={12} className="shrink-0 opacity-75" />
              <span>管理标签</span>
            </button>
          </div>
        </div>
      </SpaceSidebarShell>

      {/* Hairline Paper Frame Canvas */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col py-2 pr-2 pl-2 md:pl-0">
        <div className="rx-paper-frame flex min-h-0 flex-1 flex-col overflow-hidden">
          {canvasMode === 'docs' ? (
            <DocsPage embedded />
          ) : canvasMode === 'project_detail' && activeProject ? (
            <WorkProjectDetail
              project={activeProject}
              selectedWorkId={selectedWorkId}
              onSelectWork={setSelectedWorkId}
              onCreateWork={() => setCreatingWork(true)}
              onBack={() => {
                setCanvasMode('board');
                setActiveProjectId(null);
              }}
            />
          ) : (
            <WorkSpaceBoard
              viewMode={canvasMode === 'my_issues' ? 'list' : subView}
              projectFilter={selectedProject}
              defaultAssigneeFilter={canvasMode === 'my_issues' ? 'human' : 'all'}
              selectedWorkId={selectedWorkId}
              onSelectWork={setSelectedWorkId}
              onChangeViewMode={selectSubView}
              onCreateWork={() => setCreatingWork(true)}
            />
          )}
        </div>
      </main>

      {creatingWork && (
        <CreateWorkDialog
          defaultProject={
            canvasMode === 'project_detail' && activeProject
              ? activeProject.projectKey
              : selectedProject
          }
          onClose={() => setCreatingWork(false)}
          onCreated={(created, keepOpen) => {
            if (!keepOpen) {
              setCanvasMode('board');
              setSubView('list');
              setSelectedWorkId(created.id);
            }
          }}
        />
      )}

      {labelManagerOpen && <LabelManagerDialog onClose={() => setLabelManagerOpen(false)} />}

      <NeedsYouDrawer />
      <AppCloseSurvivalBridge />
      <BotWakeupBridge accountScope={scope} />
    </div>
  );
}
