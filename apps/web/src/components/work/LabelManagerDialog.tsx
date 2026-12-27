import { useEffect, useMemo, useState } from 'react';
import { Plus, Tag, Trash2, X } from 'lucide-react';
import { toast } from '../../stores/toast';
import { useWorkLabels } from '../../stores/workLabels';
import { useWorkLedger } from '../../stores/workLedger';

const COLOR_SWATCHES = ['#2563eb', '#ef4444', '#d97706', '#10b981', '#7c3aed', '#ec4899', '#0ea5e9', '#64748b'];

export default function LabelManagerDialog({ onClose }: { onClose: () => void }) {
  const labels = useWorkLabels((s) => s.labels);
  const hydrate = useWorkLabels((s) => s.hydrate);
  const upsertLabel = useWorkLabels((s) => s.upsertLabel);
  const deleteLabel = useWorkLabels((s) => s.deleteLabel);
  const cards = useWorkLedger((s) => s.cards);

  const [name, setName] = useState('');
  const [color, setColor] = useState(COLOR_SWATCHES[0]);
  const [description, setDescription] = useState('');

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const usageByLabel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) {
      for (const lbl of c.state.labels ?? []) {
        counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
      }
    }
    return counts;
  }, [cards]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await upsertLabel({ name: trimmed, color, description: description.trim() });
      setName('');
      setDescription('');
      toast.info(`已保存标签「${trimmed}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存标签失败');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="标签管理"
      className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[82vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-line bg-surface-4 shadow-pop">
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <Tag size={13} />
            工作空间标签管理（{labels.length}）
          </span>
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <X size={14} />
          </button>
        </header>

        <form onSubmit={(e) => void handleCreate(e)} className="space-y-2 border-b border-line-soft bg-surface-3/50 p-4 text-xs">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="新建标签名称…"
              className="min-w-0 flex-1 rounded-md border border-line bg-surface-4 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-primary"
            />
            <button
              type="submit"
              disabled={!name.trim()}
              className="inline-flex items-center gap-1 rounded-md bg-ink px-3 py-1.5 font-medium text-surface-1 disabled:opacity-40"
            >
              <Plus size={12} />
              添加
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {COLOR_SWATCHES.map((sw) => (
                <button
                  key={sw}
                  type="button"
                  onClick={() => setColor(sw)}
                  className={`h-4 w-4 rounded-full transition-transform ${
                    color === sw ? 'scale-110 ring-2 ring-ink ring-offset-1 ring-offset-surface-3' : ''
                  }`}
                  style={{ backgroundColor: sw }}
                />
              ))}
            </div>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="说明（可选）"
              className="w-36 rounded border border-line-soft bg-surface-4 px-2 py-0.5 text-xs text-ink outline-none"
            />
          </div>
        </form>

        <div className="min-h-0 flex-1 divide-y divide-line-soft overflow-y-auto text-xs">
          {labels.map((lbl) => (
            <div key={lbl.id} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-fill-hover">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: lbl.color }} />
                <div className="min-w-0">
                  <div className="truncate font-medium text-ink">{lbl.name}</div>
                  {lbl.description && <div className="truncate text-xs text-ink-3">{lbl.description}</div>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                <span className="font-mono text-xs text-ink-4">{usageByLabel.get(lbl.name) ?? 0} 卡</span>
                <button
                  type="button"
                  onClick={() => void deleteLabel(lbl.id)}
                  className="rounded p-1 text-ink-4 hover:bg-danger/10 hover:text-danger"
                  title="删除标签"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
