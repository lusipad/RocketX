import { useEffect, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { dispatchWorkCardRun } from '../../agent/workRunExecutor';
import { isParkedWorkStage } from '../../lib/workTriggers';
import type {
  NativeWorkCard,
  WorkCardAssigneeType,
  WorkCardStage,
} from '../../platform/desktopCommands';
import { useAuth } from '../../stores/auth';
import { useBotProfiles } from '../../stores/botProfiles';
import { resolveButlerAccountScope } from '../../stores/butlerMemory';
import { toast } from '../../stores/toast';
import { useWorkLabels } from '../../stores/workLabels';
import { useWorkLedger } from '../../stores/workLedger';

const DRAFT_KEY = 'rcx-create-work-draft-v1';

interface CreateWorkDraft {
  title: string;
  goal: string;
  acceptanceText: string;
  stage: WorkCardStage;
  priority: number;
  assigneeEncoded: string;
  projectKey: string;
  labels: string[];
  startDate: string;
  due: string;
  parentTodoId: string;
  dependsOn: string[];
}

const EMPTY_DRAFT = (defaultProject: string): CreateWorkDraft => ({
  title: '',
  goal: '',
  acceptanceText: '',
  stage: 'ready',
  priority: 3,
  assigneeEncoded: 'unassigned',
  projectKey: defaultProject === 'all' ? '' : defaultProject,
  labels: [],
  startDate: '',
  due: '',
  parentTodoId: '',
  dependsOn: [],
});

function loadDraft(defaultProject: string): CreateWorkDraft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return EMPTY_DRAFT(defaultProject);
    const parsed = JSON.parse(raw) as Partial<CreateWorkDraft>;
    return { ...EMPTY_DRAFT(defaultProject), ...parsed };
  } catch {
    return EMPTY_DRAFT(defaultProject);
  }
}

function saveDraft(draft: CreateWorkDraft): void {
  try {
    if (!draft.title.trim() && !draft.goal.trim()) {
      localStorage.removeItem(DRAFT_KEY);
    } else {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    }
  } catch {
    // ignore
  }
}

export interface CreateWorkDialogProps {
  defaultProject?: string;
  defaultParentTodoId?: string | null;
  onCreated?: (card: NativeWorkCard, keepOpen: boolean) => void;
  onClose: () => void;
}

export default function CreateWorkDialog({
  defaultProject = 'all',
  defaultParentTodoId = null,
  onCreated,
  onClose,
}: CreateWorkDialogProps) {
  const scope = useAuth(() => resolveButlerAccountScope());
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const bots = useBotProfiles((s) => s.bots);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);
  const cards = useWorkLedger((s) => s.cards);
  const squads = useWorkLedger((s) => s.squads);
  const createCard = useWorkLedger((s) => s.createCard);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const labelsCatalog = useWorkLabels((s) => s.labels);
  const hydrateLabels = useWorkLabels((s) => s.hydrate);
  const upsertLabel = useWorkLabels((s) => s.upsertLabel);

  const [draft, setDraft] = useState<CreateWorkDraft>(() => {
    const loaded = loadDraft(defaultProject);
    return defaultParentTodoId ? { ...loaded, parentTodoId: defaultParentTodoId } : loaded;
  });
  const [keepOpen, setKeepOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(Boolean(defaultParentTodoId));

  useEffect(() => {
    void hydrateBots(scope);
    void hydrateLabels();
  }, [scope, hydrateBots, hydrateLabels]);

  useEffect(() => {
    saveDraft(draft);
  }, [draft]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const existingProjects = useMemo(() => {
    const set = new Set<string>();
    for (const c of cards) {
      const p = (c.state.projectKey || c.adoProject || '').trim();
      if (p) set.add(p);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [cards]);

  const openCardsForRel = useMemo(
    () =>
      cards
        .filter((c) => !c.done && c.state.stage !== 'done' && c.state.waitState !== 'canceled')
        .slice(0, 60),
    [cards],
  );

  const parsedAssignee = useMemo((): {
    type: WorkCardAssigneeType | null;
    id: string | null;
    targetBot: { id: string; name: string; runtimeLabel: string } | null;
    squadId: string | null;
  } => {
    const enc = draft.assigneeEncoded;
    if (enc === 'human') {
      return { type: 'human', id: null, targetBot: null, squadId: null };
    }
    if (enc.startsWith('squad:')) {
      const sqId = enc.slice('squad:'.length);
      const sq = squads.find((s) => s.id === sqId);
      const leader = sq ? bots.find((b) => b.id === sq.leaderBotId) ?? bots[0] : bots[0];
      return {
        type: 'squad',
        id: sqId,
        squadId: sqId,
        targetBot: leader
          ? {
              id: leader.id,
              name: leader.name,
              runtimeLabel: leader.engineKind === 'acp' ? `ACP · ${leader.engineAgentId || 'auto'}` : 'Pi 内置',
            }
          : null,
      };
    }
    if (enc.startsWith('agent:')) {
      const botId = enc.slice('agent:'.length);
      const bot = bots.find((b) => b.id === botId);
      return {
        type: 'agent',
        id: botId,
        squadId: null,
        targetBot: bot
          ? {
              id: bot.id,
              name: bot.name,
              runtimeLabel: bot.engineKind === 'acp' ? `ACP · ${bot.engineAgentId || 'auto'}` : 'Pi 内置',
            }
          : null,
      };
    }
    return { type: null, id: null, targetBot: null, squadId: null };
  }, [draft.assigneeEncoded, bots, squads]);

  const willAutoWake = !isParkedWorkStage(draft.stage) && Boolean(parsedAssignee.targetBot);

  const toggleLabel = (name: string) => {
    setDraft((prev) => ({
      ...prev,
      labels: prev.labels.includes(name)
        ? prev.labels.filter((l) => l !== name)
        : [...prev.labels, name],
    }));
  };

  const handleAddInlineLabel = async () => {
    const trimmed = newLabelName.trim();
    if (!trimmed) return;
    try {
      await upsertLabel({ name: trimmed });
      setDraft((prev) => ({
        ...prev,
        labels: prev.labels.includes(trimmed) ? prev.labels : [...prev.labels, trimmed],
      }));
      setNewLabelName('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新建标签失败');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.title.trim();
    if (!title || submitting) return;
    setSubmitting(true);
    try {
      const acceptance = draft.acceptanceText
        .split('\n')
        .map((line) => line.replace(/^[-*•]\s*/, '').trim())
        .filter(Boolean);
      const safePriority = (
        draft.priority === 1 || draft.priority === 2 || draft.priority === 3 || draft.priority === 4
          ? draft.priority
          : 3
      ) as 1 | 2 | 3 | 4;
      const created = await createCard({
        title,
        goal: draft.goal.trim() || null,
        stage: draft.stage,
        priority: safePriority,
        projectKey: draft.projectKey.trim() || null,
        acceptance,
        ownerKind: parsedAssignee.type === 'human' || !parsedAssignee.type ? 'human' : 'ai_dispatched',
        assigneeType: parsedAssignee.type ?? 'human',
        assigneeId: parsedAssignee.id,
        parentTodoId: draft.parentTodoId || null,
        labels: draft.labels,
        startDate: draft.startDate || null,
      });

      // Ensure extended fields persisted even if createCard path stripped optional extras
      const finalCard = await updateCard(created.id, {
        due: draft.due || null,
        assigneeType: parsedAssignee.type ?? 'human',
        assigneeId: parsedAssignee.id,
        labels: draft.labels,
        parentTodoId: draft.parentTodoId || null,
        startDate: draft.startDate || null,
        dependsOn: draft.dependsOn,
      });

      if (willAutoWake && parsedAssignee.targetBot) {
        void dispatchWorkCardRun({
          card: finalCard,
          agentId: parsedAssignee.targetBot.id,
          agentName: parsedAssignee.targetBot.name,
          runtimeLabel: parsedAssignee.targetBot.runtimeLabel,
          triggerSource: 'status',
          instruction: draft.goal.trim() || title,
          reason: `新建任务直接进入「${draft.stage}」并指派给 ${parsedAssignee.targetBot.name}`,
          initiatorName: userName,
          squadId: parsedAssignee.squadId,
        }).catch((err) => {
          toast.error(err instanceof Error ? err.message : '唤醒执行失败');
        });
      }

      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {
        // ignore
      }

      if (keepOpen) {
        setDraft((prev) => ({
          ...EMPTY_DRAFT(defaultProject),
          stage: prev.stage,
          priority: prev.priority,
          assigneeEncoded: prev.assigneeEncoded,
          projectKey: prev.projectKey,
          parentTodoId: defaultParentTodoId || '',
        }));
        toast.info(`已创建「${title}」，可继续新建下一项`);
      } else {
        onClose();
      }
      onCreated?.(finalCard, keepOpen);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建工作失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="新建工作"
      className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-surface-4 shadow-pop"
      >
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-ink">新建工作</span>
            <span
              className={`rounded-full px-2 py-0.5 text-2xs ${
                willAutoWake
                  ? 'bg-primary/12 text-primary'
                  : 'bg-fill-2 text-ink-3'
              }`}
            >
              {willAutoWake
                ? `创建后自动唤醒 ${parsedAssignee.targetBot?.name}`
                : '静默入池 · 0 Token'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <X size={14} />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          <input
            autoFocus
            type="text"
            value={draft.title}
            onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
            placeholder="任务标题（一句话说清目标）…"
            className="w-full rounded-lg border border-line bg-surface-3 px-3 py-2 text-sm font-medium text-ink outline-none focus:border-primary"
          />

          <textarea
            rows={3}
            value={draft.goal}
            onChange={(e) => setDraft((p) => ({ ...p, goal: e.target.value }))}
            placeholder="背景上下文、执行约束或需求描述（支持 Markdown）…"
            className="w-full resize-y rounded-lg border border-line bg-surface-3 px-3 py-2 text-xs leading-relaxed text-ink outline-none focus:border-primary"
          />

          {/* Compact Property Chips Row */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="space-y-1">
              <span className="text-xs text-ink-3">状态</span>
              <select
                value={draft.stage}
                onChange={(e) => setDraft((p) => ({ ...p, stage: e.target.value as WorkCardStage }))}
                className="w-full rounded-md border border-line bg-surface-3 px-2 py-1.5 text-xs text-ink outline-none"
              >
                <option value="ready">待开始</option>
                <option value="triage">待分拣</option>
                <option value="in_progress">进行中</option>
                <option value="verifying">待验收</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs text-ink-3">优先级</span>
              <select
                value={draft.priority}
                onChange={(e) => setDraft((p) => ({ ...p, priority: Number(e.target.value) }))}
                className="w-full rounded-md border border-line bg-surface-3 px-2 py-1.5 text-xs text-ink outline-none"
              >
                <option value={1}>P1 紧急</option>
                <option value={2}>P2 高</option>
                <option value={3}>P3 中</option>
                <option value={4}>P4 低</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs text-ink-3">负责人</span>
              <select
                value={draft.assigneeEncoded}
                onChange={(e) => setDraft((p) => ({ ...p, assigneeEncoded: e.target.value }))}
                className="w-full rounded-md border border-line bg-surface-3 px-2 py-1.5 text-xs text-ink outline-none"
              >
                <option value="unassigned">未指派</option>
                <option value="human">{userName}（人类）</option>
                {squads.map((sq) => (
                  <option key={sq.id} value={`squad:${sq.id}`}>{sq.name}（小队）</option>
                ))}
                {bots.map((bot) => (
                  <option key={bot.id} value={`agent:${bot.id}`}>{bot.name}</option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs text-ink-3">项目</span>
              <input
                type="text"
                list="rcx-create-work-projects"
                value={draft.projectKey}
                onChange={(e) => setDraft((p) => ({ ...p, projectKey: e.target.value }))}
                placeholder="未分类"
                className="w-full rounded-md border border-line bg-surface-3 px-2 py-1.5 text-xs text-ink outline-none"
              />
              <datalist id="rcx-create-work-projects">
                {existingProjects.map((proj) => (
                  <option key={proj} value={proj} />
                ))}
              </datalist>
            </label>
          </div>

          {/* Labels Multi-Select */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs text-ink-3">标签</span>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddInlineLabel();
                    }
                  }}
                  placeholder="新标签…"
                  className="w-24 rounded border border-line-soft bg-surface-3 px-1.5 py-0.5 text-xs text-ink outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleAddInlineLabel()}
                  className="flex h-5 w-5 items-center justify-center rounded border border-line-soft text-ink-3 hover:text-ink"
                  title="添加标签"
                >
                  <Plus size={11} />
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {labelsCatalog.map((lbl) => {
                const selected = draft.labels.includes(lbl.name);
                return (
                  <button
                    key={lbl.id}
                    type="button"
                    onClick={() => toggleLabel(lbl.name)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs transition-colors ${
                      selected
                        ? 'border-primary bg-primary/10 font-medium text-ink'
                        : 'border-line-soft bg-surface-3 text-ink-3 hover:text-ink'
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: lbl.color }}
                    />
                    <span>{lbl.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Collapsible Advanced: Acceptance, Dates, Parent, Dependencies */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-xs text-ink-3 hover:text-ink"
            >
              {showAdvanced ? '▾ 收起高级选项（验收标准 / 日期 / 父任务 / 前置依赖）' : '▸ 展开高级选项（验收标准 / 日期 / 父任务 / 前置依赖）'}
            </button>

            {showAdvanced && (
              <div className="mt-2.5 space-y-3 rounded-lg border border-line-soft bg-surface-3/50 p-3">
                <label className="block space-y-1">
                  <span className="text-xs text-ink-3">验收标准（每行一条）</span>
                  <textarea
                    rows={2}
                    value={draft.acceptanceText}
                    onChange={(e) => setDraft((p) => ({ ...p, acceptanceText: e.target.value }))}
                    placeholder="- 单测全部通过&#10;- 不破坏旧接口"
                    className="w-full resize-none rounded-md border border-line bg-surface-4 px-2.5 py-1.5 text-xs text-ink outline-none"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-xs text-ink-3">开始日期</span>
                    <input
                      type="date"
                      value={draft.startDate}
                      onChange={(e) => setDraft((p) => ({ ...p, startDate: e.target.value }))}
                      className="w-full rounded-md border border-line bg-surface-4 px-2 py-1 text-xs text-ink outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-ink-3">截止日期</span>
                    <input
                      type="date"
                      value={draft.due}
                      onChange={(e) => setDraft((p) => ({ ...p, due: e.target.value }))}
                      className="w-full rounded-md border border-line bg-surface-4 px-2 py-1 text-xs text-ink outline-none"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs text-ink-3">父任务（可选，建立子任务层级）</span>
                  <select
                    value={draft.parentTodoId}
                    onChange={(e) => setDraft((p) => ({ ...p, parentTodoId: e.target.value }))}
                    className="w-full rounded-md border border-line bg-surface-4 px-2 py-1.5 text-xs text-ink outline-none"
                  >
                    <option value="">无父任务</option>
                    {openCardsForRel.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title.slice(0, 48)}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <span className="text-xs text-ink-3">前置阻塞依赖（选中的工作完成后才解锁）</span>
                  <select
                    value=""
                    onChange={(e) => {
                      const id = e.target.value;
                      if (!id || draft.dependsOn.includes(id)) return;
                      setDraft((p) => ({ ...p, dependsOn: [...p.dependsOn, id] }));
                    }}
                    className="w-full rounded-md border border-line bg-surface-4 px-2 py-1.5 text-xs text-ink outline-none"
                  >
                    <option value="">+ 选择前置依赖工作…</option>
                    {openCardsForRel
                      .filter((c) => !draft.dependsOn.includes(c.id))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title.slice(0, 48)}
                        </option>
                      ))}
                  </select>
                  {draft.dependsOn.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {draft.dependsOn.map((depId) => {
                        const dep = cards.find((c) => c.id === depId);
                        return (
                          <span
                            key={depId}
                            className="inline-flex items-center gap-1 rounded bg-surface-4 px-2 py-0.5 text-xs text-ink-2 border border-line-soft"
                          >
                            <span className="max-w-[160px] truncate">{dep?.title || depId.slice(0, 8)}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((p) => ({
                                  ...p,
                                  dependsOn: p.dependsOn.filter((x) => x !== depId),
                                }))
                              }
                              className="text-ink-4 hover:text-ink"
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-line-soft bg-surface-3 px-4 py-2.5 text-xs">
          <label className="flex cursor-pointer items-center gap-1.5 text-ink-3">
            <input
              type="checkbox"
              checked={keepOpen}
              onChange={(e) => setKeepOpen(e.target.checked)}
              className="accent-primary"
            />
            <span>连续创建</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!draft.title.trim() || submitting}
              className="rounded-md bg-ink px-3.5 py-1.5 font-medium text-surface-1 hover:opacity-90 disabled:opacity-45"
            >
              {submitting ? '创建中…' : '创建'}
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
