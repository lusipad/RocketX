import { ArrowUpDown, Search, X } from 'lucide-react';
import {
  DEFAULT_WORK_FILTER_STATE,
  hasActiveWorkFilters,
  type WorkFilterState,
  type WorkGroupBy,
  type WorkSortField,
} from '../../lib/workFiltering';
import type {
  NativeWorkLabelRecord,
  NativeWorkSquadRecord,
  WorkCardStage,
} from '../../platform/desktopCommands';

export interface WorkFilterBarProps {
  filter: WorkFilterState;
  onChange: (next: WorkFilterState) => void;
  userName: string;
  bots: readonly { id: string; name: string }[];
  squads: readonly NativeWorkSquadRecord[];
  labels: readonly NativeWorkLabelRecord[];
  showGroupBy?: boolean;
}

const STAGE_OPTIONS: Array<{ value: WorkCardStage; label: string }> = [
  { value: 'in_progress', label: '进行中' },
  { value: 'verifying', label: '待验收' },
  { value: 'ready', label: '待开始' },
  { value: 'triage', label: '待分拣' },
];

export default function WorkFilterBar({
  filter,
  onChange,
  userName,
  bots,
  squads,
  labels,
  showGroupBy = true,
}: WorkFilterBarProps) {
  const dirty = hasActiveWorkFilters(filter);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-surface-3/40 px-5 py-2 text-xs">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <div className="relative flex items-center">
          <Search size={12} className="pointer-events-none absolute left-2 text-ink-4" />
          <input
            type="text"
            value={filter.search}
            onChange={(e) => onChange({ ...filter, search: e.target.value })}
            placeholder="搜索标题、项目、标签…"
            className="h-7 w-44 rounded-md border border-line-soft bg-surface-4 pr-2 pl-6 text-xs text-ink outline-none placeholder:text-ink-4 focus:w-56 focus:border-primary/60 transition-all"
          />
        </div>

        {/* Stage filter */}
        <select
          aria-label="按状态筛选"
          value={filter.stages[0] ?? 'all'}
          onChange={(e) =>
            onChange({
              ...filter,
              stages: e.target.value === 'all' ? [] : [e.target.value as WorkCardStage],
            })
          }
          className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
        >
          <option value="all">全部状态</option>
          {STAGE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>

        {/* Priority filter */}
        <select
          aria-label="按优先级筛选"
          value={filter.priorities[0] ?? 'all'}
          onChange={(e) =>
            onChange({
              ...filter,
              priorities: e.target.value === 'all' ? [] : [Number(e.target.value)],
            })
          }
          className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
        >
          <option value="all">全部优先级</option>
          <option value={1}>P1 紧急</option>
          <option value={2}>P2 高</option>
          <option value={3}>P3 中</option>
          <option value={4}>P4 低</option>
        </select>

        {/* Assignee filter */}
        <select
          aria-label="按负责人筛选"
          value={filter.assignee}
          onChange={(e) => onChange({ ...filter, assignee: e.target.value })}
          className="h-7 max-w-[120px] cursor-pointer truncate rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
        >
          <option value="all">全部负责人</option>
          <option value="human">{userName}</option>
          <option value="unassigned">未指派</option>
          {squads.map((sq) => (
            <option key={sq.id} value={`squad:${sq.id}`}>{sq.name}（小队）</option>
          ))}
          {bots.map((b) => (
            <option key={b.id} value={`agent:${b.id}`}>{b.name}</option>
          ))}
        </select>

        {/* Label filter */}
        {labels.length > 0 && (
          <select
            aria-label="按标签筛选"
            value={filter.label}
            onChange={(e) => onChange({ ...filter, label: e.target.value })}
            className="h-7 max-w-[108px] cursor-pointer truncate rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
          >
            <option value="all">全部标签</option>
            {labels.map((l) => (
              <option key={l.id} value={l.name}>{l.name}</option>
            ))}
          </select>
        )}

        <button
          type="button"
          onClick={() => onChange({ ...filter, runningOnly: !filter.runningOnly })}
          className={`h-7 rounded-md border px-2 text-xs transition-colors ${
            filter.runningOnly
              ? 'border-primary/40 bg-primary/10 font-medium text-primary'
              : 'border-line-soft bg-surface-4 text-ink-3 hover:text-ink'
          }`}
        >
          运行中
        </button>

        {dirty && (
          <button
            type="button"
            onClick={() =>
              onChange({
                ...DEFAULT_WORK_FILTER_STATE,
                sortField: filter.sortField,
                sortDir: filter.sortDir,
                groupBy: filter.groupBy,
              })
            }
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <X size={11} />
            清除
          </button>
        )}
      </div>

      {/* Group & Sort controls */}
      <div className="flex shrink-0 items-center gap-1.5">
        {showGroupBy && (
          <select
            aria-label="分组方式"
            value={filter.groupBy}
            onChange={(e) => onChange({ ...filter, groupBy: e.target.value as WorkGroupBy })}
            className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
          >
            <option value="status">分组：状态</option>
            <option value="priority">分组：优先级</option>
            <option value="assignee">分组：负责人</option>
            <option value="project">分组：项目</option>
          </select>
        )}
        <select
          aria-label="排序字段"
          value={filter.sortField}
          onChange={(e) => onChange({ ...filter, sortField: e.target.value as WorkSortField })}
          className="h-7 cursor-pointer rounded-md border border-line-soft bg-surface-4 px-2 text-xs text-ink-2 outline-none"
        >
          <option value="updatedAt">排序：更新时间</option>
          <option value="priority">排序：优先级</option>
          <option value="due">排序：截止日</option>
          <option value="createdAt">排序：创建时间</option>
          <option value="title">排序：标题</option>
          <option value="position">排序：手动顺序</option>
        </select>
        <button
          type="button"
          title={filter.sortDir === 'asc' ? '当前升序，点击切降序' : '当前降序，点击切升序'}
          onClick={() =>
            onChange({ ...filter, sortDir: filter.sortDir === 'asc' ? 'desc' : 'asc' })
          }
          className="flex h-7 w-7 items-center justify-center rounded-md border border-line-soft bg-surface-4 text-ink-3 hover:text-ink"
        >
          <ArrowUpDown size={12} />
        </button>
      </div>
    </div>
  );
}
