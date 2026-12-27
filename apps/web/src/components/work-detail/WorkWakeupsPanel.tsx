import { useEffect, useMemo, useState } from 'react';
import { AlarmClock, Play, Plus, Trash2 } from 'lucide-react';
import { fireWakeupNow } from '../../agent/workWakeupScheduler';
import { formatWakeupKindLabel } from '../../lib/workWakeups';
import type { WorkWakeupKind } from '../../platform/desktopCommands';
import { toast } from '../../stores/toast';
import { useWorkWakeups } from '../../stores/workWakeups';

export interface WorkWakeupsPanelProps {
  todoId: string;
  agents: readonly { id: string; name: string }[];
}

export default function WorkWakeupsPanel({
  todoId,
  agents,
}: WorkWakeupsPanelProps) {
  const wakeups = useWorkWakeups((s) => s.wakeups);
  const hydrate = useWorkWakeups((s) => s.hydrate);
  const upsertWakeup = useWorkWakeups((s) => s.upsertWakeup);
  const deleteWakeup = useWorkWakeups((s) => s.deleteWakeup);

  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState<WorkWakeupKind>('blockers_done');
  const [instruction, setInstruction] = useState('');
  const [fireAtText, setFireAtText] = useState('');
  const [targetAgentId, setTargetAgentId] = useState('');
  const [firingId, setFiringId] = useState<string | null>(null);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const cardWakeups = useMemo(
    () => wakeups.filter((w) => w.todoId === todoId),
    [wakeups, todoId],
  );

  const handleCreate = async () => {
    const fireAt = kind === 'schedule' && fireAtText ? Date.parse(fireAtText) : null;
    if (kind === 'schedule' && (!fireAt || Number.isNaN(fireAt))) {
      toast.error('请为定时唤醒选择一个有效时间');
      return;
    }
    try {
      await upsertWakeup({
        todoId,
        kind,
        fireAt,
        nextFireAt: fireAt,
        instruction: instruction.trim(),
        targetAgentId: targetAgentId || null,
        enabled: true,
        maxFires: 1,
      });
      setInstruction('');
      setFireAtText('');
      setCreating(false);
      toast.info('已添加自唤醒规则（等待期 0 Token）');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加唤醒规则失败');
    }
  };

  return (
    <div className="mt-5 space-y-2 border-t border-line-soft pt-4">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1 text-xs text-ink-3">
          <AlarmClock size={11} />
          自唤醒规则（{cardWakeups.length}）
        </span>
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="inline-flex items-center gap-0.5 text-xs text-ink-3 hover:text-ink"
        >
          <Plus size={11} />
          {creating ? '取消' : '新建'}
        </button>
      </div>

      {creating && (
        <div className="space-y-2 rounded-lg border border-line-soft bg-surface-3 p-2.5 text-xs">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as WorkWakeupKind)}
            className="w-full rounded border border-line-soft bg-surface-4 px-1.5 py-1 text-ink outline-none"
          >
            <option value="blockers_done">前置依赖清空时唤醒</option>
            <option value="children_done">子任务全部合流时唤醒</option>
            <option value="schedule">定时唤醒</option>
            <option value="pr_checks">PR / CI 状态变更时唤醒</option>
          </select>

          {kind === 'schedule' && (
            <input
              type="datetime-local"
              value={fireAtText}
              onChange={(e) => setFireAtText(e.target.value)}
              className="w-full rounded border border-line-soft bg-surface-4 px-1.5 py-1 text-ink outline-none"
            />
          )}

          <select
            value={targetAgentId}
            onChange={(e) => setTargetAgentId(e.target.value)}
            className="w-full rounded border border-line-soft bg-surface-4 px-1.5 py-1 text-ink outline-none"
          >
            <option value="">默认唤醒本卡负责人</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>

          <textarea
            rows={2}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="唤醒后执行的指令（可选）…"
            className="w-full resize-none rounded border border-line-soft bg-surface-4 px-2 py-1 text-ink outline-none"
          />

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleCreate()}
              className="rounded bg-ink px-2.5 py-1 font-medium text-surface-1 hover:opacity-90"
            >
              保存规则
            </button>
          </div>
        </div>
      )}

      {cardWakeups.length > 0 && (
        <div className="space-y-1.5">
          {cardWakeups.map((w) => (
            <div
              key={w.id}
              className="space-y-1 rounded-lg border border-line-soft bg-surface-3/60 px-2.5 py-2 text-xs"
            >
              <div className="flex items-center justify-between gap-1">
                <label className="flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={w.enabled}
                    onChange={() => void upsertWakeup({ ...w, enabled: !w.enabled })}
                    className="accent-primary"
                  />
                  <span className="truncate">{formatWakeupKindLabel(w.kind)}</span>
                </label>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={firingId === w.id}
                    title="立即触发"
                    onClick={() => {
                      setFiringId(w.id);
                      void fireWakeupNow(w.id)
                        .then((ok) => {
                          if (ok) toast.info('已触发唤醒执行');
                          else toast.error('未找到可执行的 Agent');
                        })
                        .finally(() => setFiringId(null));
                    }}
                    className="rounded p-0.5 text-primary hover:bg-primary/10 disabled:opacity-40"
                  >
                    <Play size={11} />
                  </button>
                  <button
                    type="button"
                    title="删除规则"
                    onClick={() => void deleteWakeup(w.id)}
                    className="rounded p-0.5 text-ink-4 hover:text-danger"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
              {w.instruction && <div className="line-clamp-2 text-ink-3">{w.instruction}</div>}
              {w.lastOutcome && (
                <div className="text-xs text-ink-4">上次：{w.lastOutcome}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
