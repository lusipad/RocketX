import { Archive, MessageSquare, RotateCcw, X } from 'lucide-react';
import type {
  NativeWorkSquadRecord,
  WorkCardAssigneeType,
  WorkCardStage,
} from '../../platform/desktopCommands';

export interface WorkBatchBarProps {
  selectedCount: number;
  userName: string;
  bots: readonly { id: string; name: string }[];
  squads: readonly NativeWorkSquadRecord[];
  hasUndo: boolean;
  onBatchStage: (stage: WorkCardStage) => void;
  onBatchPriority: (priority: number) => void;
  onBatchAssignee: (type: WorkCardAssigneeType, id: string | null) => void;
  onBatchArchive: () => void;
  onSendToChief: () => void;
  onUndo: () => void;
  onClear: () => void;
}

export default function WorkBatchBar({
  selectedCount,
  userName,
  bots,
  squads,
  hasUndo,
  onBatchStage,
  onBatchPriority,
  onBatchAssignee,
  onBatchArchive,
  onSendToChief,
  onUndo,
  onClear,
}: WorkBatchBarProps) {
  if (selectedCount === 0 && !hasUndo) return null;

  return (
    <div className="pointer-events-none fixed right-6 bottom-5 left-6 z-30 flex justify-center">
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2 px-3.5 py-2 text-xs shadow-pop">
        {selectedCount > 0 ? (
          <>
            <span className="font-medium text-ink">已选 {selectedCount} 项</span>
            <span className="h-3.5 w-px bg-line-soft" />

            <select
              aria-label="批量修改状态"
              value=""
              onChange={(e) => {
                if (e.target.value) onBatchStage(e.target.value as WorkCardStage);
              }}
              className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
            >
              <option value="">改状态…</option>
              <option value="ready">待开始</option>
              <option value="in_progress">进行中</option>
              <option value="verifying">待验收</option>
              <option value="done">已完成</option>
            </select>

            <select
              aria-label="批量修改优先级"
              value=""
              onChange={(e) => {
                if (e.target.value) onBatchPriority(Number(e.target.value));
              }}
              className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
            >
              <option value="">改优先级…</option>
              <option value={1}>P1 紧急</option>
              <option value={2}>P2 高</option>
              <option value={3}>P3 中</option>
              <option value={4}>P4 低</option>
            </select>

            <select
              aria-label="批量指派负责人"
              value=""
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                if (v === 'human') onBatchAssignee('human', null);
                else if (v.startsWith('squad:')) onBatchAssignee('squad', v.slice('squad:'.length));
                else if (v.startsWith('agent:')) onBatchAssignee('agent', v.slice('agent:'.length));
              }}
              className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
            >
              <option value="">改负责人…</option>
              <option value="human">{userName}（人类）</option>
              {squads.map((sq) => (
                <option key={sq.id} value={`squad:${sq.id}`}>{sq.name}（小队）</option>
              ))}
              {bots.map((b) => (
                <option key={b.id} value={`agent:${b.id}`}>{b.name}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={onSendToChief}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-line-soft bg-surface-4 px-2.5 text-ink-2 transition-colors hover:border-primary hover:text-primary"
            >
              <MessageSquare size={12} />
              <span>发给总管家</span>
            </button>

            <button
              type="button"
              onClick={onBatchArchive}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-line-soft bg-surface-4 px-2.5 text-ink-2 transition-colors hover:border-danger hover:text-danger"
            >
              <Archive size={12} />
              <span>归档</span>
            </button>

            <button
              type="button"
              onClick={onClear}
              title="清空选择"
              className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              <X size={13} />
            </button>
          </>
        ) : null}

        {hasUndo && (
          <button
            type="button"
            onClick={onUndo}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-primary/12 px-2.5 font-medium text-primary hover:bg-primary/20"
          >
            <RotateCcw size={12} />
            <span>撤销上次批量操作</span>
          </button>
        )}
      </div>
    </div>
  );
}
