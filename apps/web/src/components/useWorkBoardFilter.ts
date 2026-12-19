import { useMemo } from 'react';
import { compareLocaleText } from '../i18n/format';
import { useI18n } from '../i18n';
import type { WorkFilter } from './WorkBoardToolbar';

interface BoardItem {
  project: string;
  group: string;
  card: { id: string; state: { waitState: string } };
}

// Derive both the search scope and the board from the resolved project shown
// on the row. Older cards can have only an ADO name or a workspace directory.
export function useWorkBoardFilter<Row extends BoardItem>(rows: Row[], selection: string, filter: WorkFilter) {
  const { locale } = useI18n();
  const projects = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { project } of rows) totals.set(project, (totals.get(project) ?? 0) + 1);
    return [...totals.entries()].sort(([a], [b]) => compareLocaleText(a, b, locale));
  }, [rows, locale]);
  const project = projects.some(([name]) => name === selection) ? selection : '';
  const scoped = useMemo(() => project ? rows.filter(row => row.project === project) : rows, [project, rows]);
  const workIds = useMemo(() => project ? new Set(scoped.map(row => row.card.id)) : undefined, [scoped, project]);
  const counts = {
    all: scoped.length,
    attention: scoped.filter(row => row.group === 'attention').length,
    results: scoped.filter(row => row.group === 'results').length,
    waiting_external: scoped.filter(row => row.card.state.waitState === 'waiting_external').length,
    paused: scoped.filter(row => row.card.state.waitState === 'paused').length,
  };
  const filteredRows = scoped.filter(row => filter === 'all' || (filter === 'attention' || filter === 'results'
    ? row.group === filter : row.card.state.waitState === filter));
  return { project, projects, scoped, workIds, counts, filteredRows };
}
