import { useEffect, useMemo, useState } from 'react';
import { GitPullRequest, Link2, Plus, X } from 'lucide-react';
import {
  evaluateSubtasksProgress,
  getCardBlockedByIds,
  getCardBlockingIds,
  getSubtasksOf,
  isCardDone,
} from '../../lib/workDependencies';
import type { NativeWorkCard } from '../../platform/desktopCommands';
import { toast } from '../../stores/toast';
import { useWorkLedger } from '../../stores/workLedger';
import { useWorkWakeups } from '../../stores/workWakeups';

export interface WorkSubtasksAndDepsProps {
  card: NativeWorkCard;
  onSelectWork?: (todoId: string) => void;
}

export default function WorkSubtasksAndDeps({
  card,
  onSelectWork,
}: WorkSubtasksAndDepsProps) {
  const cards = useWorkLedger((s) => s.cards);
  const links = useWorkLedger((s) => s.links);
  const createCard = useWorkLedger((s) => s.createCard);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const upsertLink = useWorkLedger((s) => s.upsertLink);

  const dependencies = useWorkWakeups((s) => s.dependencies);
  const hydrateWakeups = useWorkWakeups((s) => s.hydrate);
  const addDependency = useWorkWakeups((s) => s.addDependency);
  const removeDependency = useWorkWakeups((s) => s.removeDependency);

  const [newSubTitle, setNewSubTitle] = useState('');
  const [addingSub, setAddingSub] = useState(false);
  const [prUrlInput, setPrUrlInput] = useState('');
  const [showPrInput, setShowPrInput] = useState(false);

  useEffect(() => {
    void hydrateWakeups();
  }, [hydrateWakeups]);

  const cardsById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const subtasks = useMemo(() => getSubtasksOf(card.id, cards), [card.id, cards]);
  const subProgress = useMemo(() => evaluateSubtasksProgress(card.id, cards), [card.id, cards]);
  const blockedByIds = useMemo(() => getCardBlockedByIds(card, dependencies), [card, dependencies]);
  const blockingIds = useMemo(
    () => getCardBlockingIds(card.id, cards, dependencies),
    [card.id, cards, dependencies],
  );

  const prLinks = useMemo(
    () =>
      links.filter(
        (l) =>
          l.todoId === card.id
          && (l.kind === 'ado_pr' || (l.webUrl && /pull|\/pr\/|merge_requests/i.test(l.webUrl))),
      ),
    [links, card.id],
  );

  const candidateBlockers = useMemo(
    () =>
      cards
        .filter(
          (c) =>
            c.id !== card.id
            && c.state.waitState !== 'canceled'
            && !blockedByIds.includes(c.id),
        )
        .slice(0, 40),
    [cards, card.id, blockedByIds],
  );

  const handleQuickAddSubtask = async () => {
    const title = newSubTitle.trim();
    if (!title || addingSub) return;
    setAddingSub(true);
    try {
      const created = await createCard({
        title,
        stage: 'ready',
        priority: 3,
        projectKey: card.state.projectKey || card.adoProject || null,
        parentTodoId: card.id,
        subtaskPhase: 1,
      });
      await updateCard(created.id, { parentTodoId: card.id, subtaskPhase: 1 });
      setNewSubTitle('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新增子任务失败');
    } finally {
      setAddingSub(false);
    }
  };

  const handleAddBlocker = async (dependsOnId: string) => {
    if (!dependsOnId) return;
    try {
      await addDependency(card.id, dependsOnId);
      const nextDeps = Array.from(new Set([...(card.state.dependsOn ?? []), dependsOnId]));
      await updateCard(card.id, { dependsOn: nextDeps });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加依赖失败');
    }
  };

  const handleRemoveBlocker = async (dependsOnId: string) => {
    try {
      await removeDependency(card.id, dependsOnId);
      const nextDeps = (card.state.dependsOn ?? []).filter((id) => id !== dependsOnId);
      await updateCard(card.id, { dependsOn: nextDeps });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '移除依赖失败');
    }
  };

  const handleAttachPrUrl = async () => {
    const url = prUrlInput.trim();
    if (!url) return;
    try {
      await upsertLink({
        todoId: card.id,
        kind: 'ado_pr',
        externalId: url,
        project: card.state.projectKey || card.adoProject || null,
        repo: null,
        rid: null,
        headSha: null,
        title: url.replace(/^https?:\/\//i, '').slice(0, 64),
        webUrl: url,
        stateSnapshot: 'open',
      });
      setPrUrlInput('');
      setShowPrInput(false);
      toast.info('已关联 PR 链接');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '关联 PR 失败');
    }
  };

  const parentCard = card.state.parentTodoId ? cardsById.get(card.state.parentTodoId) : null;

  return (
    <div className="space-y-3 text-xs">
      {/* Parent breadcrumb chip if this card is a sub-issue */}
      {parentCard && (
        <div className="flex items-center gap-2 text-xs text-ink-3">
          <span>父任务：</span>
          <button
            type="button"
            onClick={() => onSelectWork?.(parentCard.id)}
            className="truncate font-medium text-primary hover:underline"
          >
            {parentCard.title}
          </button>
        </div>
      )}

      {/* PR & CI Links Bar */}
      {(prLinks.length > 0 || showPrInput) && (
        <div className="space-y-1.5 rounded-xl border border-line-soft bg-surface-3/50 p-3">
          <div className="flex items-center justify-between text-xs text-ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <GitPullRequest size={12} />
              关联 PR & CI（{prLinks.length}）
            </span>
            <button
              type="button"
              onClick={() => setShowPrInput((v) => !v)}
              className="text-ink-3 hover:text-ink"
            >
              {showPrInput ? '收起' : '+ 关联 PR'}
            </button>
          </div>
          {prLinks.map((lnk) => (
            <div key={lnk.id} className="flex items-center justify-between gap-2 text-xs">
              <a
                href={lnk.webUrl || '#'}
                target="_blank"
                rel="noreferrer"
                className="truncate text-primary hover:underline"
              >
                {lnk.title || lnk.webUrl}
              </a>
              <span className="shrink-0 rounded bg-fill-2 px-1.5 py-0.5 text-xs text-ink-3">
                {lnk.stateSnapshot || 'PR'}
              </span>
            </div>
          ))}
          {showPrInput && (
            <div className="flex items-center gap-1.5 pt-1">
              <input
                type="url"
                value={prUrlInput}
                onChange={(e) => setPrUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAttachPrUrl();
                  }
                }}
                placeholder="粘贴 GitHub / ADO PR 链接…"
                className="min-w-0 flex-1 rounded border border-line bg-surface-4 px-2 py-1 text-xs text-ink outline-none"
              />
              <button
                type="button"
                onClick={() => void handleAttachPrUrl()}
                className="rounded bg-ink px-2.5 py-1 text-xs font-medium text-surface-1"
              >
                绑定
              </button>
            </div>
          )}
        </div>
      )}

      {/* Sub-issues Section */}
      <div className="space-y-2 rounded-xl border border-line-soft bg-surface-3/40 p-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium text-ink">
            <span>子任务（{subProgress.done}/{subProgress.total}）</span>
            {subProgress.total > 0 && (
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-fill-2">
                <div
                  className="h-full bg-success transition-all"
                  style={{ width: `${Math.round((subProgress.done / subProgress.total) * 100)}%` }}
                />
              </div>
            )}
          </div>
          {!showPrInput && prLinks.length === 0 && (
            <button
              type="button"
              onClick={() => setShowPrInput(true)}
              className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink"
            >
              <Link2 size={11} />
              关联 PR
            </button>
          )}
        </div>

        {subtasks.length > 0 && (
          <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-4">
            {subtasks.map((sub) => {
              const done = isCardDone(sub);
              return (
                <div key={sub.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={done}
                      onChange={() =>
                        void updateCard(sub.id, {
                          stage: done ? 'in_progress' : 'done',
                          ...(done ? {} : { humanConfirmedDone: true }),
                        })
                      }
                      className="accent-primary"
                    />
                    <button
                      type="button"
                      onClick={() => onSelectWork?.(sub.id)}
                      className={`truncate text-left hover:underline ${
                        done ? 'text-ink-4 line-through' : 'text-ink'
                      }`}
                    >
                      {sub.title}
                    </button>
                  </div>
                  <span className="shrink-0 rounded bg-fill-2 px-1.5 py-0.5 font-mono text-xs text-ink-3">
                    Stage {sub.state.subtaskPhase ?? 1}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newSubTitle}
            onChange={(e) => setNewSubTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleQuickAddSubtask();
              }
            }}
            placeholder="+ 快速添加子任务（回车创建）…"
            className="min-w-0 flex-1 rounded-md border border-line-soft bg-surface-4 px-2.5 py-1 text-xs text-ink outline-none placeholder:text-ink-4 focus:border-primary/60"
          />
          {newSubTitle.trim() && (
            <button
              type="button"
              disabled={addingSub}
              onClick={() => void handleQuickAddSubtask()}
              className="inline-flex items-center gap-1 rounded-md bg-ink px-2 py-1 text-xs text-surface-1"
            >
              <Plus size={11} />
              添加
            </button>
          )}
        </div>
      </div>

      {/* Dependencies: Blocked by / Blocking */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-ink-3">前置阻塞：</span>
        {blockedByIds.map((depId) => {
          const dep = cardsById.get(depId);
          const done = isCardDone(dep);
          return (
            <span
              key={depId}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${
                done
                  ? 'border-success/30 bg-success/10 text-success'
                  : 'border-warning/35 bg-warning/10 text-warning'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectWork?.(depId)}
                className="max-w-[160px] truncate hover:underline"
              >
                {dep?.title || depId.slice(0, 8)}
              </button>
              <button
                type="button"
                onClick={() => void handleRemoveBlocker(depId)}
                className="opacity-70 hover:opacity-100"
                title="移除依赖"
              >
                <X size={10} />
              </button>
            </span>
          );
        })}
        <select
          aria-label="添加前置依赖"
          value=""
          onChange={(e) => void handleAddBlocker(e.target.value)}
          className="cursor-pointer rounded-full border border-dashed border-line bg-transparent px-2 py-0.5 text-2xs text-ink-3 outline-none hover:border-primary hover:text-ink"
        >
          <option value="">+ 添加阻塞项</option>
          {candidateBlockers.map((c) => (
            <option key={c.id} value={c.id}>{c.title.slice(0, 38)}</option>
          ))}
        </select>

        {blockingIds.length > 0 && (
          <span className="ml-2 text-ink-4">
            正在阻塞 {blockingIds.length} 项后续工作
          </span>
        )}
      </div>
    </div>
  );
}
