import { useEffect, useState } from 'react';
import { Trash2, Users, X } from 'lucide-react';
import type { BotProfileRecord } from '../lib/botProfiles';
import type { NativeWorkSquadRecord } from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';

export interface SquadDetailDrawerProps {
  open: boolean;
  squad: NativeWorkSquadRecord | null;
  bots: readonly BotProfileRecord[];
  onClose: () => void;
}

export default function SquadDetailDrawer({
  open,
  squad,
  bots,
  onClose,
}: SquadDetailDrawerProps) {
  const upsertSquad = useWorkLedger((s) => s.upsertSquad);
  const deleteSquad = useWorkLedger((s) => s.deleteSquad);
  const squadHandoffs = useWorkLedger((s) => s.squadHandoffs);
  const loadSquadHandoffs = useWorkLedger((s) => s.loadSquadHandoffs);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<'leader' | 'direct'>('direct');
  const [leaderBotId, setLeaderBotId] = useState('');
  const [memberBotIds, setMemberBotIds] = useState<string[]>([]);
  const [workflowStage, setWorkflowStage] = useState<'in_progress' | 'verifying' | ''>('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!open) return;
    setConfirmDelete(false);
    if (squad) {
      setName(squad.name);
      setDescription(squad.description);
      setMode(squad.mode);
      setLeaderBotId(squad.leaderBotId);
      setMemberBotIds(squad.memberBotIds);
      setWorkflowStage(squad.workflowStage ?? '');
      void loadSquadHandoffs();
    } else {
      const defaultLeader = bots[0]?.id ?? 'bot:butler';
      setName('');
      setDescription('');
      setMode('direct');
      setLeaderBotId(defaultLeader);
      setMemberBotIds(bots.map((b) => b.id));
      setWorkflowStage('');
    }
  }, [open, squad, bots, loadSquadHandoffs]);

  if (!open) return null;

  const toggleMember = (botId: string) => {
    setMemberBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      const effectiveLeader = leaderBotId || bots[0]?.id || 'bot:butler';
      const members = Array.from(new Set([effectiveLeader, ...memberBotIds]));
      await upsertSquad({
        id: squad?.id ?? `squad-${crypto.randomUUID().slice(0, 8)}`,
        name: trimmed,
        description: description.trim(),
        mode,
        leaderBotId: effectiveLeader,
        memberBotIds: members,
        workflowStage: workflowStage || null,
      });
      toast.info(squad ? `已保存小队「${trimmed}」` : `已创建小队「${trimmed}」`);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存小队失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!squad) return;
    try {
      await deleteSquad(squad.id);
      toast.info(`已删除小队「${squad.name}」`);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除小队失败');
    }
  };

  const relevantHandoffs = squad
    ? squadHandoffs.filter((h) => h.squadId === squad.id).slice(0, 20)
    : [];

  const botName = (id: string) => bots.find((b) => b.id === id)?.name || id;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={squad ? `编辑小队 ${squad.name}` : '新建协作小队'}
      className="rx-dialog-scrim fixed inset-0 z-50 flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="flex h-full w-full max-w-md flex-col border-l border-line bg-surface-4 shadow-pop">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-line-soft px-4 text-xs">
          <div className="flex items-center gap-2 font-medium text-ink">
            <Users size={14} />
            <span>{squad ? '小队设置与交棒审计' : '新建协作小队'}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <X size={14} />
          </button>
        </header>

        <form onSubmit={(e) => void handleSave(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
            <label className="block space-y-1">
              <span className="text-ink-3">小队名称</span>
              <input
                autoFocus
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：核心交付小队 / PR 审阅小组"
                className="w-full rounded-lg border border-line bg-surface-3 px-3 py-2 text-xs text-ink outline-none focus:border-primary"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-ink-3">职责与协作说明</span>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="描述小队分工、接力规则或默认交棒要求…"
                className="w-full resize-none rounded-lg border border-line bg-surface-3 px-3 py-2 text-xs text-ink outline-none focus:border-primary"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-ink-3">协作模式</span>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as 'leader' | 'direct')}
                  className="w-full rounded-lg border border-line bg-surface-3 px-2.5 py-2 text-xs text-ink outline-none"
                >
                  <option value="direct">Direct 接力（成员互 @，达上限回主理人）</option>
                  <option value="leader">Leader 集中调度（统一汇总主理人）</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-ink-3">看板列自动交棒</span>
                <select
                  value={workflowStage}
                  onChange={(e) => setWorkflowStage(e.target.value as 'in_progress' | 'verifying' | '')}
                  className="w-full rounded-lg border border-line bg-surface-3 px-2.5 py-2 text-xs text-ink outline-none"
                >
                  <option value="">不自动接管</option>
                  <option value="in_progress">进入「进行中」自动交棒</option>
                  <option value="verifying">进入「待验收」自动交棒</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-ink-3">小队主理人（Leader / 失败升级兜底）</span>
              <select
                value={leaderBotId}
                onChange={(e) => setLeaderBotId(e.target.value)}
                className="w-full rounded-lg border border-line bg-surface-3 px-2.5 py-2 text-xs text-ink outline-none"
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.engineKind === 'acp' ? `ACP · ${b.engineAgentId || 'auto'}` : 'Pi 内置'})
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <span className="text-ink-3">小队成员（勾选参与接力的数字员工）</span>
              <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-3">
                {bots.map((b) => {
                  const isLeader = b.id === leaderBotId;
                  const checked = isLeader || memberBotIds.includes(b.id);
                  return (
                    <label
                      key={b.id}
                      className="flex cursor-pointer items-center justify-between px-3 py-2 hover:bg-fill-hover"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isLeader}
                          onChange={() => toggleMember(b.id)}
                          className="accent-primary"
                        />
                        <span className="font-medium text-ink">{b.name}</span>
                        {isLeader && (
                          <span className="rounded bg-primary/12 px-1.5 py-0.5 text-xs text-primary">
                            主理人
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-ink-4">
                        {b.engineKind === 'acp' ? `ACP · ${b.engineAgentId || 'auto'}` : 'Pi 内置'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Persisted Handoff Audit Trail */}
            {squad && (
              <div className="space-y-1.5 border-t border-line-soft pt-3">
                <div className="flex items-center justify-between text-ink-3">
                  <span>持久化交棒审计记录（SQLite）</span>
                  <span className="font-mono text-xs">{relevantHandoffs.length}</span>
                </div>
                {relevantHandoffs.length === 0 ? (
                  <div className="rounded-lg border border-line-soft bg-surface-3/40 px-3 py-3 text-xs text-ink-4">
                    暂无交棒记录。任务在小队内发生 @接力 或 失败升级时会自动留痕。
                  </div>
                ) : (
                  <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-line-soft bg-surface-3/40 p-2 text-xs">
                    {relevantHandoffs.map((h) => (
                      <div key={h.id} className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-fill-hover">
                        <span className="truncate text-ink-2">
                          {botName(h.fromBotId)} → {botName(h.toBotId)}
                          <span className="ml-1.5 text-ink-4">({h.reason})</span>
                        </span>
                        <span className="shrink-0 font-mono text-ink-4">
                          {new Date(h.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-between border-t border-line-soft bg-surface-3 px-4 py-3 text-xs">
            {squad ? (
              confirmDelete ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    className="rounded-md bg-danger px-2.5 py-1 font-medium text-white hover:opacity-90"
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="text-ink-3 hover:text-ink"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1 text-danger hover:underline"
                >
                  <Trash2 size={12} />
                  删除小队
                </button>
              )
            ) : (
              <span />
            )}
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
                disabled={!name.trim() || saving}
                className="rounded-md bg-ink px-3.5 py-1.5 font-medium text-surface-1 hover:opacity-90 disabled:opacity-45"
              >
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </footer>
        </form>
      </aside>
    </div>
  );
}
