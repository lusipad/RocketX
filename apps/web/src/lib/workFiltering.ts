/**
 * Pure DP1 domain module for Work Space filtering, sorting, grouping, and Inbox snooze math.
 * ZERO imports from stores/, agent/, kernel/, lan/, or Tauri runtime APIs.
 */

import type { NativeWorkCard, WorkCardStage } from '../platform/desktopCommands';

export type WorkSortField =
  | 'updatedAt'
  | 'priority'
  | 'due'
  | 'createdAt'
  | 'title'
  | 'position';

export type WorkSortDir = 'asc' | 'desc';

export type WorkGroupBy = 'status' | 'priority' | 'assignee' | 'project';

export interface WorkFilterState {
  search: string;
  stages: WorkCardStage[];
  priorities: number[];
  assignee: string; // 'all' | 'human' | 'unassigned' | 'agent:<id>' | 'squad:<id>'
  label: string; // 'all' | labelName
  runningOnly: boolean;
  showDone: boolean;
  sortField: WorkSortField;
  sortDir: WorkSortDir;
  groupBy: WorkGroupBy;
}

export const DEFAULT_WORK_FILTER_STATE: WorkFilterState = {
  search: '',
  stages: [],
  priorities: [],
  assignee: 'all',
  label: 'all',
  runningOnly: false,
  showDone: false,
  sortField: 'updatedAt',
  sortDir: 'desc',
  groupBy: 'status',
};

export function hasActiveWorkFilters(filter: WorkFilterState): boolean {
  return Boolean(
    filter.search.trim()
      || filter.stages.length > 0
      || filter.priorities.length > 0
      || filter.assignee !== 'all'
      || filter.label !== 'all'
      || filter.runningOnly,
  );
}

export function cardAssigneeKey(card: NativeWorkCard): string {
  if (card.state.assigneeType === 'human') return 'human';
  if (card.state.assigneeType === 'agent' && card.state.assigneeId) {
    return `agent:${card.state.assigneeId}`;
  }
  if (card.state.assigneeType === 'squad' && card.state.assigneeId) {
    return `squad:${card.state.assigneeId}`;
  }
  if (card.state.ownerKind === 'human') return 'human';
  return 'unassigned';
}

export function filterWorkCards(
  cards: readonly NativeWorkCard[],
  filter: WorkFilterState,
  opts: {
    projectFilter?: string;
    runningCardIds?: ReadonlySet<string>;
  } = {},
): NativeWorkCard[] {
  const query = filter.search.trim().toLowerCase();
  const projectFilter = opts.projectFilter ?? 'all';
  const runningIds = opts.runningCardIds ?? new Set<string>();

  return cards.filter((card) => {
    if (card.state.waitState === 'canceled') return false;
    if (!filter.showDone && (card.done || card.state.stage === 'done')) return false;

    if (projectFilter !== 'all') {
      const proj = (card.state.projectKey || card.adoProject || '').trim();
      if (proj !== projectFilter) return false;
    }

    if (filter.stages.length > 0 && !filter.stages.includes(card.state.stage)) {
      return false;
    }

    if (filter.priorities.length > 0 && !filter.priorities.includes(card.priority || 3)) {
      return false;
    }

    if (filter.assignee !== 'all' && cardAssigneeKey(card) !== filter.assignee) {
      return false;
    }

    if (filter.label !== 'all') {
      const labels = card.state.labels ?? [];
      if (!labels.includes(filter.label)) return false;
    }

    if (filter.runningOnly && !runningIds.has(card.id)) {
      return false;
    }

    if (query) {
      const haystack = [
        card.id,
        card.title,
        card.note ?? '',
        card.state.goal ?? '',
        card.state.nextStep ?? '',
        card.state.projectKey ?? '',
        card.adoProject ?? '',
        ...(card.state.labels ?? []),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });
}

export function sortWorkCards(
  cards: readonly NativeWorkCard[],
  sortField: WorkSortField,
  sortDir: WorkSortDir,
): NativeWorkCard[] {
  const factor = sortDir === 'asc' ? 1 : -1;
  return [...cards].sort((a, b) => {
    let cmp = 0;
    switch (sortField) {
      case 'priority': {
        const pa = a.priority >= 1 && a.priority <= 4 ? a.priority : 3;
        const pb = b.priority >= 1 && b.priority <= 4 ? b.priority : 3;
        cmp = pa - pb;
        break;
      }
      case 'due': {
        const da = a.due ? Date.parse(a.due) : Number.POSITIVE_INFINITY;
        const db = b.due ? Date.parse(b.due) : Number.POSITIVE_INFINITY;
        cmp = (Number.isNaN(da) ? Number.POSITIVE_INFINITY : da) - (Number.isNaN(db) ? Number.POSITIVE_INFINITY : db);
        break;
      }
      case 'createdAt':
        cmp = a.createdAt - b.createdAt;
        break;
      case 'title':
        cmp = a.title.localeCompare(b.title, 'zh-CN');
        break;
      case 'position':
        cmp = (a.state.position ?? 0) - (b.state.position ?? 0);
        break;
      case 'updatedAt':
      default:
        cmp = (a.updatedAt ?? a.createdAt) - (b.updatedAt ?? b.createdAt);
        break;
    }
    if (cmp !== 0) return cmp * factor;
    return (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt);
  });
}

export type SnoozePreset = '1h' | '3h' | 'tomorrow' | 'next_week';

export function computeSnoozeUntil(preset: SnoozePreset, nowMs: number = Date.now()): number {
  const base = new Date(nowMs);
  switch (preset) {
    case '1h':
      return nowMs + 60 * 60 * 1000;
    case '3h':
      return nowMs + 3 * 60 * 60 * 1000;
    case 'tomorrow': {
      const next = new Date(base);
      next.setDate(next.getDate() + 1);
      next.setHours(9, 0, 0, 0);
      return next.getTime();
    }
    case 'next_week': {
      const next = new Date(base);
      const day = next.getDay(); // 0=Sun..6=Sat
      const daysUntilMon = day === 0 ? 1 : 8 - day;
      next.setDate(next.getDate() + daysUntilMon);
      next.setHours(9, 0, 0, 0);
      return next.getTime();
    }
  }
}

export function formatRelativeSnooze(snoozedUntil: number, nowMs: number = Date.now()): string {
  const diffMin = Math.max(1, Math.round((snoozedUntil - nowMs) / 60000));
  if (diffMin < 60) return `${diffMin} 分钟后恢复`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours} 小时后恢复`;
  const d = new Date(snoozedUntil);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 恢复`;
}
