import { useMemo } from 'react';
import { cardAssigneeKey } from '../../lib/workFiltering';
import type {
  NativeWorkCard,
  NativeWorkSquadRecord,
  WorkCardAssigneeType,
  WorkCardStage,
} from '../../platform/desktopCommands';
import {
  InlineAssigneePicker,
  InlinePriorityPicker,
  InlineStagePicker,
} from './WorkPickers';

interface SharedAdvancedProps {
  cards: readonly NativeWorkCard[];
  userName: string;
  bots: readonly { id: string; name: string }[];
  squads: readonly NativeWorkSquadRecord[];
  onSelectWork: (id: string) => void;
  onUpdateStage: (card: NativeWorkCard, stage: WorkCardStage) => void;
  onUpdatePriority: (cardId: string, priority: number) => void;
  onUpdateAssignee: (cardId: string, type: WorkCardAssigneeType, id: string | null) => void;
}

const STAGE_COLUMNS: Array<{ stage: WorkCardStage; label: string }> = [
  { stage: 'ready', label: '待开始' },
  { stage: 'in_progress', label: '进行中' },
  { stage: 'verifying', label: '待验收' },
  { stage: 'done', label: '已完成' },
];

export function WorkTableView({
  cards,
  userName,
  bots,
  squads,
  onSelectWork,
  onUpdateStage,
  onUpdatePriority,
  onUpdateAssignee,
}: SharedAdvancedProps) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full min-w-[780px] border-collapse text-left text-xs">
        <thead className="sticky top-0 z-10 border-b border-line-soft bg-surface-3 text-xs text-ink-3">
          <tr>
            <th className="px-4 py-2 font-medium">标识</th>
            <th className="px-3 py-2 font-medium">标题</th>
            <th className="px-3 py-2 font-medium">状态</th>
            <th className="px-3 py-2 font-medium">优先级</th>
            <th className="px-3 py-2 font-medium">负责人</th>
            <th className="px-3 py-2 font-medium">项目</th>
            <th className="px-3 py-2 font-medium">标签</th>
            <th className="px-3 py-2 font-medium">截止日</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line-soft">
          {cards.map((card) => (
            <tr
              key={card.id}
              onClick={() => onSelectWork(card.id)}
              className="cursor-pointer transition-colors hover:bg-fill-hover"
            >
              <td className="px-4 py-2 font-mono text-xs text-ink-4">
                {card.adoWorkItemId ? `ADO-${card.adoWorkItemId}` : `RCX-${card.id.slice(0, 6).toUpperCase()}`}
              </td>
              <td className="max-w-[280px] truncate px-3 py-2 font-medium text-ink">
                {card.title}
              </td>
              <td className="px-3 py-2">
                <InlineStagePicker
                  value={card.state.stage}
                  onChange={(stage) => onUpdateStage(card, stage)}
                />
              </td>
              <td className="px-3 py-2">
                <InlinePriorityPicker
                  value={card.priority}
                  onChange={(priority) => onUpdatePriority(card.id, priority)}
                />
              </td>
              <td className="px-3 py-2">
                <InlineAssigneePicker
                  card={card}
                  userName={userName}
                  bots={bots}
                  squads={squads}
                  onChange={(t, id) => onUpdateAssignee(card.id, t, id)}
                />
              </td>
              <td className="px-3 py-2 text-xs text-ink-3">
                {card.state.projectKey || card.adoProject || '—'}
              </td>
              <td className="px-3 py-2">
                <div className="flex flex-wrap gap-1">
                  {(card.state.labels ?? []).slice(0, 2).map((lbl) => (
                    <span key={lbl} className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs text-ink-2">
                      {lbl}
                    </span>
                  ))}
                </div>
              </td>
              <td className="px-3 py-2 font-mono text-xs text-ink-3">
                {card.due ? card.due.slice(0, 10) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WorkSwimlaneView({
  cards,
  userName,
  bots,
  squads,
  onSelectWork,
}: Pick<SharedAdvancedProps, 'cards' | 'userName' | 'bots' | 'squads' | 'onSelectWork'>) {
  const lanes = useMemo(() => {
    const map = new Map<string, { label: string; cards: NativeWorkCard[] }>();
    for (const c of cards) {
      const k = cardAssigneeKey(c);
      if (!map.has(k)) {
        let label = '未指派';
        if (k === 'human') label = `${userName}（人类）`;
        else if (k.startsWith('agent:')) label = bots.find((b) => b.id === k.slice(6))?.name || k.slice(6);
        else if (k.startsWith('squad:')) label = `${squads.find((s) => s.id === k.slice(6))?.name || k.slice(6)}（小队）`;
        map.set(k, { label, cards: [] });
      }
      map.get(k)!.cards.push(c);
    }
    return [...map.entries()];
  }, [cards, userName, bots, squads]);

  return (
    <div className="min-h-0 flex-1 overflow-auto p-4 text-xs">
      <div className="min-w-[780px] space-y-4">
        <div className="grid grid-cols-5 gap-2 border-b border-line-soft pb-2 text-xs font-medium text-ink-3">
          <div className="px-2">泳道（负责人）</div>
          {STAGE_COLUMNS.map((col) => (
            <div key={col.stage} className="px-2">{col.label}</div>
          ))}
        </div>
        {lanes.map(([key, lane]) => (
          <div key={key} className="grid grid-cols-5 gap-2 rounded-xl border border-line-soft bg-surface-3/30 p-2">
            <div className="flex flex-col justify-start px-2 py-1">
              <span className="font-medium text-ink">{lane.label}</span>
              <span className="text-xs text-ink-4">{lane.cards.length} 项</span>
            </div>
            {STAGE_COLUMNS.map((col) => {
              const colCards = lane.cards.filter((c) =>
                col.stage === 'ready'
                  ? c.state.stage === 'ready' || c.state.stage === 'triage'
                  : c.state.stage === col.stage,
              );
              return (
                <div key={col.stage} className="space-y-1.5 rounded-lg bg-fill-1/40 p-1.5">
                  {colCards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => onSelectWork(card.id)}
                      className="block w-full rounded-md border border-line bg-surface-4 p-2 text-left transition-colors hover:bg-fill-hover"
                    >
                      <div className="line-clamp-2 font-medium text-ink">{card.title}</div>
                      <div className="mt-1 flex items-center justify-between text-xs text-ink-4">
                        <span>P{card.priority || 3}</span>
                        <span>{card.state.projectKey || card.adoProject || ''}</span>
                      </div>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export function WorkGanttView({
  cards,
  onSelectWork,
}: {
  cards: readonly NativeWorkCard[];
  onSelectWork: (id: string) => void;
}) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const windowStart = now - 3 * DAY_MS;
  const windowDays = 18;
  const windowSpan = windowDays * DAY_MS;

  const dayHeaders = useMemo(
    () =>
      Array.from({ length: windowDays }, (_, idx) => {
        const d = new Date(windowStart + idx * DAY_MS);
        return `${d.getMonth() + 1}/${d.getDate()}`;
      }),
    [windowStart],
  );

  return (
    <div className="min-h-0 flex-1 overflow-auto p-4 text-xs">
      <div className="min-w-[820px] space-y-2">
        <div className="grid grid-cols-[220px_1fr] items-center border-b border-line-soft pb-2 text-xs text-ink-3">
          <div className="px-2 font-medium">工作任务</div>
          <div className="grid grid-cols-18 gap-0 text-center font-mono text-xs">
            {dayHeaders.map((label, idx) => (
              <div key={idx} className={idx === 3 ? 'font-semibold text-primary' : ''}>
                {idx % 2 === 0 ? label : ''}
              </div>
            ))}
          </div>
        </div>

        {cards.map((card) => {
          const startMs = card.state.startDate ? Date.parse(card.state.startDate) : card.createdAt;
          const endMs = card.due ? Date.parse(card.due) : startMs + 3 * DAY_MS;
          const safeStart = Number.isNaN(startMs) ? now : startMs;
          const safeEnd = Number.isNaN(endMs) || endMs <= safeStart ? safeStart + 2 * DAY_MS : endMs;
          const leftPct = Math.max(0, Math.min(95, ((safeStart - windowStart) / windowSpan) * 100));
          const rightPct = Math.max(leftPct + 5, Math.min(100, ((safeEnd - windowStart) / windowSpan) * 100));
          const widthPct = Math.max(5, rightPct - leftPct);

          const barTone =
            card.done || card.state.stage === 'done'
              ? 'bg-success/60'
              : card.state.stage === 'verifying'
                ? 'bg-success'
                : card.state.stage === 'in_progress'
                  ? 'bg-primary'
                  : 'bg-ink-4/50';

          return (
            <div
              key={card.id}
              onClick={() => onSelectWork(card.id)}
              className="grid cursor-pointer grid-cols-[220px_1fr] items-center rounded-lg py-1.5 transition-colors hover:bg-fill-hover"
            >
              <div className="truncate px-2 font-medium text-ink">{card.title}</div>
              <div className="relative h-5 rounded bg-fill-1/50">
                <div
                  className={`absolute top-1 bottom-1 rounded-full ${barTone}`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  title={`${card.title} (${new Date(safeStart).toLocaleDateString()} → ${new Date(safeEnd).toLocaleDateString()})`}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
