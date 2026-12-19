import { LayoutList, Search, SquareKanban, X } from 'lucide-react';
import { useRef, type RefObject } from 'react';
import { useT } from '../i18n';
import type { WorkPanelViewMode } from '../lib/workCardDigest';
import WorkContextSearch from './WorkContextSearch';
import { moveWorkControlFocus } from './workNavigation';

export type WorkFilter = 'all' | 'attention' | 'results' | 'waiting_external' | 'paused';

export function WorkFilterTrack<T extends string>({ label, items, selected, onSelect }: {
  label: string;
  items: { key: T; label: string; count: number }[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <nav aria-label={label} className="work-first-filter-track" onKeyDown={moveWorkControlFocus}>
      {items.map(item => (
        <button key={item.key} type="button" aria-pressed={selected === item.key}
          className="work-first-filter" onClick={event => {
            event.currentTarget.scrollIntoView({ inline: 'nearest', block: 'nearest' });
            onSelect(item.key);
          }}>
          {item.label}
          {item.count > 0 && <span className="work-first-filter-count">{item.count}</span>}
        </button>
      ))}
    </nav>
  );
}

export default function WorkBoardToolbar({ counts, filter, onFilter, layout, onLayout, compact, searchOpen, setSearchOpen, searchContainer, onSelectWork }: {
  counts: Record<WorkFilter, number>;
  filter: WorkFilter;
  onFilter: (value: WorkFilter) => void;
  layout: WorkPanelViewMode;
  onLayout: (layout: WorkPanelViewMode) => void;
  compact: boolean;
  searchOpen: boolean;
  setSearchOpen: (value: boolean) => void;
  searchContainer: RefObject<HTMLDivElement>;
  onSelectWork: (id: string) => void;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeSearch = () => {
    setSearchOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="work-first-toolbar" data-idle={(!counts.all && filter === 'all') || undefined}>
        <WorkFilterTrack<WorkFilter>
          label={t('agent.kanban.filterAria')} selected={filter} onSelect={onFilter}
          items={[
            { key: 'all', label: t('agent.kanban.filter.all'), count: counts.all },
            { key: 'attention', label: t('agent.kanban.filter.attention'), count: counts.attention },
            { key: 'results', label: t('agent.kanban.filter.results'), count: counts.results },
            { key: 'waiting_external', label: t('agent.kanban.filter.waitingExternal'), count: counts.waiting_external },
            { key: 'paused', label: t('agent.kanban.filter.paused'), count: counts.paused },
          ]}
        />
        <div className="flex items-center gap-1.5">
          {!compact && (
            <div role="group" aria-label={t('agent.workPanel.viewModeAria')} className="work-view-switcher" onKeyDown={moveWorkControlFocus}>
              {([
                ['list', LayoutList, t('agent.workPanel.viewList')],
                ['kanban', SquareKanban, t('agent.workPanel.viewKanban')],
              ] as const).map(([value, Icon, label]) => (
                <button key={value} type="button" aria-pressed={layout === value} aria-label={label} title={label}
                  onClick={() => onLayout(value)}>
                  <Icon size={15} aria-hidden="true" /><span>{label}</span>
                </button>
              ))}
            </div>
          )}
          <button type="button" ref={trigger} onClick={() => setSearchOpen(!searchOpen)}
            aria-expanded={searchOpen} aria-controls="work-first-search" className="work-first-view-button"
            aria-label={t('agent.kanban.searchBtn')} title={t(searchOpen ? 'common.close' : 'agent.kanban.searchBtn')}>
            {searchOpen ? <X size={16} aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
            <span>{t('agent.kanban.searchBtn')}</span>
          </button>
        </div>
      </div>
      <div ref={searchContainer} id="work-first-search" hidden={!searchOpen} className="work-board-search"
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          closeSearch();
        }}>
        <WorkContextSearch compact onSelectWork={onSelectWork} />
      </div>
    </>
  );
}
