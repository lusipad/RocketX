import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, FolderGit2, RefreshCw } from 'lucide-react';
import { runProjectCheckinSweep } from '../../agent/workWakeupScheduler';
import { renderMarkdownDoc } from '../../lib/markdown';
import type {
  NativeWorkProjectRecord,
  WorkProjectStatus,
} from '../../platform/desktopCommands';
import { useBotProfiles } from '../../stores/botProfiles';
import { toast } from '../../stores/toast';
import { useWorkLedger } from '../../stores/workLedger';
import { useWorkProjects } from '../../stores/workProjects';
import WorkSpaceBoard, { type WorkSpaceViewMode } from '../WorkSpaceBoard';

export interface WorkProjectDetailProps {
  project: NativeWorkProjectRecord;
  selectedWorkId: string | null;
  onSelectWork: (id: string | null) => void;
  onCreateWork: () => void;
  onBack: () => void;
}

const STATUS_LABELS: Record<WorkProjectStatus, string> = {
  planned: '规划中',
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
};

const INTERVAL_OPTIONS: Array<{ sec: number; label: string }> = [
  { sec: 1800, label: '每 30 分钟' },
  { sec: 3600, label: '每 1 小时' },
  { sec: 14400, label: '每 4 小时' },
  { sec: 86400, label: '每天 1 次' },
];

export default function WorkProjectDetail({
  project,
  selectedWorkId,
  onSelectWork,
  onCreateWork,
  onBack,
}: WorkProjectDetailProps) {
  const cards = useWorkLedger((s) => s.cards);
  const bots = useBotProfiles((s) => s.bots);
  const upsertProject = useWorkProjects((s) => s.upsertProject);

  const [tab, setTab] = useState<'issues' | 'overview'>('issues');
  const [boardView, setBoardView] = useState<WorkSpaceViewMode>('list');
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState(project.description);
  const [repoDraft, setRepoDraft] = useState(project.repoUrl ?? '');
  const [dirDraft, setDirDraft] = useState(project.localDir ?? '');
  const [runningCheckin, setRunningCheckin] = useState(false);

  useEffect(() => {
    setDescDraft(project.description);
    setRepoDraft(project.repoUrl ?? '');
    setDirDraft(project.localDir ?? '');
    setEditingDesc(false);
  }, [project.id, project.description, project.repoUrl, project.localDir]);

  const projectCards = useMemo(
    () =>
      cards.filter(
        (c) =>
          c.state.waitState !== 'canceled'
          && (c.state.projectKey || c.adoProject || '').trim().toLowerCase() === project.projectKey.trim().toLowerCase(),
      ),
    [cards, project.projectKey],
  );

  const doneCount = useMemo(
    () => projectCards.filter((c) => c.done || c.state.stage === 'done').length,
    [projectCards],
  );
  const progressPct = projectCards.length > 0 ? Math.round((doneCount / projectCards.length) * 100) : 0;

  const saveMeta = async (patch: Partial<Parameters<typeof upsertProject>[0]>) => {
    try {
      await upsertProject({
        id: project.id,
        projectKey: project.projectKey,
        title: project.title,
        description: project.description,
        status: project.status,
        priority: project.priority,
        leadAgentId: project.leadAgentId,
        repoUrl: project.repoUrl,
        localDir: project.localDir,
        executionMode: project.executionMode,
        checkinEnabled: project.checkinEnabled,
        checkinIntervalSec: project.checkinIntervalSec,
        checkinLastAt: project.checkinLastAt,
        checkinLastHash: project.checkinLastHash,
        checkinIdlePaused: project.checkinIdlePaused,
        ...patch,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新项目失败');
    }
  };

  const handleManualCheckin = async () => {
    setRunningCheckin(true);
    try {
      const res = await runProjectCheckinSweep(Date.now(), project.id);
      if (res.skippedZeroToken > 0) {
        toast.info('项目巡检完成：状态无新增变化（零 Token 跳过）');
      } else if (res.pausedIdle > 0) {
        toast.info('项目连续 5 天无活动，已自动休眠省 Token');
      } else if (res.triggered > 0) {
        toast.info('已完成项目巡检并更新巡检指纹');
      } else {
        toast.info('请先启用项目巡检开关');
      }
    } finally {
      setRunningCheckin(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-4">
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-line-soft px-5 text-xs">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-ink-3 hover:text-ink"
          >
            <ArrowLeft size={13} />
            <span>项目</span>
          </button>
          <span className="text-ink-4">/</span>
          <span className="truncate font-semibold text-ink">{project.title}</span>
          <span className="rounded bg-fill-2 px-1.5 py-0.5 font-mono text-xs text-ink-3">
            {doneCount}/{projectCards.length} ({progressPct}%)
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('issues')}
            className={`rounded-md px-2.5 py-1 transition-colors ${
              tab === 'issues' ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            工作列表
          </button>
          <button
            type="button"
            onClick={() => setTab('overview')}
            className={`rounded-md px-2.5 py-1 transition-colors ${
              tab === 'overview' ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            概览与巡检
          </button>
        </div>
      </header>

      {tab === 'issues' ? (
        <div className="min-h-0 flex-1">
          <WorkSpaceBoard
            viewMode={boardView}
            projectFilter={project.projectKey}
            selectedWorkId={selectedWorkId}
            onSelectWork={onSelectWork}
            onChangeViewMode={setBoardView}
            onCreateWork={onCreateWork}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 text-xs">
          <div className="mx-auto max-w-3xl space-y-6">
            {/* Progress & Status Bar */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-line-soft bg-surface-3/50 p-4 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-xs text-ink-3">项目状态</span>
                <select
                  value={project.status}
                  onChange={(e) => void saveMeta({ status: e.target.value as WorkProjectStatus })}
                  className="w-full rounded-md border border-line bg-surface-4 px-2 py-1.5 text-ink outline-none"
                >
                  {(Object.keys(STATUS_LABELS) as WorkProjectStatus[]).map((st) => (
                    <option key={st} value={st}>{STATUS_LABELS[st]}</option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-xs text-ink-3">项目 Lead Agent</span>
                <select
                  value={project.leadAgentId ?? ''}
                  onChange={(e) => void saveMeta({ leadAgentId: e.target.value || null })}
                  className="w-full rounded-md border border-line bg-surface-4 px-2 py-1.5 text-ink outline-none"
                >
                  <option value="">未指定</option>
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>

              <div className="space-y-1.5">
                <span className="text-xs text-ink-3">整体进度</span>
                <div className="flex items-center gap-2 pt-1">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-fill-2">
                    <div className="h-full bg-success transition-all" style={{ width: `${progressPct}%` }} />
                  </div>
                  <span className="font-mono text-ink">{progressPct}%</span>
                </div>
              </div>
            </div>

            {/* Project Overview Markdown */}
            <section className="space-y-2 rounded-xl border border-line-soft bg-surface-4 p-4">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-ink">项目概览（Overview）</h2>
                {!editingDesc && (
                  <button
                    type="button"
                    onClick={() => setEditingDesc(true)}
                    className="text-xs text-primary hover:underline"
                  >
                    编辑
                  </button>
                )}
              </div>
              {editingDesc ? (
                <div className="space-y-2">
                  <textarea
                    rows={6}
                    value={descDraft}
                    onChange={(e) => setDescDraft(e.target.value)}
                    placeholder="记录项目目标、核心架构约定、发布节奏与给 Agent 的长期上下文…"
                    className="w-full rounded-lg border border-line bg-surface-3 p-3 text-xs leading-relaxed text-ink outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => { setDescDraft(project.description); setEditingDesc(false); }}
                      className="rounded-md px-3 py-1 text-ink-3 hover:bg-fill-hover"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void saveMeta({ description: descDraft.trim() }).then(() => {
                          setEditingDesc(false);
                          toast.info('已保存项目概览');
                        });
                      }}
                      className="rounded-md bg-ink px-3 py-1 font-medium text-surface-1"
                    >
                      保存
                    </button>
                  </div>
                </div>
              ) : project.description.trim() ? (
                <div className="leading-relaxed text-ink-2">
                  {renderMarkdownDoc(project.description)}
                </div>
              ) : (
                <div className="text-ink-4">暂无项目概览，点击右上角「编辑」补充。</div>
              )}
            </section>

            {/* Resource Bindings */}
            <section className="space-y-3 rounded-xl border border-line-soft bg-surface-4 p-4">
              <div className="flex items-center gap-2 font-semibold text-ink">
                <FolderGit2 size={14} />
                <span>仓库与本地目录绑定</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-xs text-ink-3">Git 仓库地址（可选）</span>
                  <input
                    type="text"
                    value={repoDraft}
                    onChange={(e) => setRepoDraft(e.target.value)}
                    onBlur={() => void saveMeta({ repoUrl: repoDraft.trim() || null })}
                    placeholder="https://github.com/org/repo"
                    className="w-full rounded-md border border-line bg-surface-3 px-2.5 py-1.5 font-mono text-xs text-ink outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-ink-3">本地工作目录</span>
                  <input
                    type="text"
                    value={dirDraft}
                    onChange={(e) => setDirDraft(e.target.value)}
                    onBlur={() => void saveMeta({ localDir: dirDraft.trim() || null })}
                    placeholder="D:\Repos\project"
                    className="w-full rounded-md border border-line bg-surface-3 px-2.5 py-1.5 font-mono text-xs text-ink outline-none"
                  />
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-ink-2">
                <span>执行模式：</span>
                <select
                  value={project.executionMode}
                  onChange={(e) => void saveMeta({ executionMode: e.target.value as 'in_place' | 'worktree' })}
                  className="rounded border border-line bg-surface-3 px-2 py-1 text-ink outline-none"
                >
                  <option value="worktree">隔离 Worktree（推荐，零污染主仓）</option>
                  <option value="in_place">原地目录执行</option>
                </select>
              </label>
            </section>

            {/* Zero-Token Project Check-in Control */}
            <section className="space-y-3 rounded-xl border border-line-soft bg-surface-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-ink">项目级定时 Check-in（零 Token 预检）</div>
                  <div className="text-xs text-ink-3">
                    每次先对比卡片状态哈希指纹，无变化 0 Token 跳过；连续 5 天无活动自动休眠。
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={project.checkinEnabled}
                    onChange={(e) =>
                      void saveMeta({
                        checkinEnabled: e.target.checked,
                        checkinIdlePaused: false,
                      })
                    }
                    className="accent-primary"
                  />
                  <span>{project.checkinEnabled ? '已启用' : '已暂停'}</span>
                </label>
              </div>

              {project.checkinIdlePaused && (
                <div className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
                  该项目已连续 5 天无活动，已自动休眠省 Token；重新勾选上方开关即可恢复。
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={project.checkinIntervalSec}
                  onChange={(e) => void saveMeta({ checkinIntervalSec: Number(e.target.value) })}
                  className="rounded-md border border-line bg-surface-3 px-2.5 py-1 text-xs text-ink outline-none"
                >
                  {INTERVAL_OPTIONS.map((opt) => (
                    <option key={opt.sec} value={opt.sec}>{opt.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={runningCheckin}
                  onClick={() => void handleManualCheckin()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-3 px-3 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                >
                  <RefreshCw size={12} className={runningCheckin ? 'animate-spin' : ''} />
                  <span>立即执行巡检</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
