import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ChevronLeft,
  CircleDot,
  ChevronRight,
  Clock,
  ListTodo,
  Plus,
  Repeat,
  PanelRight,
  CalendarDays,
  CornerUpRight,
} from 'lucide-react';
import { useI18n, useT, type MessageKey } from '../i18n';
import { useDayTick } from '../lib/format';
import { formatDate } from '../i18n/format';
import { openButlerSource } from '../lib/butlerSourceNavigation';
import {
  useCalendar,
  monthGrid,
  weekDays,
  startOfWeek,
  dateKey,
  parseDate,
  eventsInRange,
  eventsForDate,
  WEEK_HEADER_KEYS,
  isEventDone,
  type CalendarEvent,
  type CalendarView,
} from '../stores/calendar';
import { useTodos, todayKey, isOverdue, type Todo } from '../stores/todos';
import { useWorkLedger } from '../stores/workLedger';
import { useUI } from '../stores/ui';
import type { NativeWorkCard } from '../platform/desktopCommands';
import { adoDateToLocal, isWorkItemDone, useWorkbench, type WorkItem } from '../stores/workbench';
import { openExternal } from '../lib/client';
import CalendarEventDialog from '../components/CalendarEventDialog';
import TimeGrid from '../components/TimeGrid';

const VIEW_LABEL_KEYS: Record<CalendarView, MessageKey> = {
  month: 'pages.calendar.view.month',
  week: 'pages.calendar.view.week',
  day: 'pages.calendar.view.day',
};

const PREV_LABEL_KEYS: Record<CalendarView, MessageKey> = {
  month: 'pages.calendar.prev.month',
  week: 'pages.calendar.prev.week',
  day: 'pages.calendar.prev.day',
};

const NEXT_LABEL_KEYS: Record<CalendarView, MessageKey> = {
  month: 'pages.calendar.next.month',
  week: 'pages.calendar.next.week',
  day: 'pages.calendar.next.day',
};

const WEEKDAY_KEYS: readonly MessageKey[] = [
  'nav.date.weekday.0',
  'nav.date.weekday.1',
  'nav.date.weekday.2',
  'nav.date.weekday.3',
  'nav.date.weekday.4',
  'nav.date.weekday.5',
  'nav.date.weekday.6',
];

/** 日程+待办+工作卡+工作台的统一条目 */
interface UnifiedItem {
  type: 'event' | 'todo' | 'workitem' | 'workcard';
  id: string;
  title: string;
  time?: string;
  color: string;
  done?: boolean;
  overdue?: boolean;
  repeat?: boolean;
  source: 'manual' | 'todo' | 'ado' | 'work';
  raw: CalendarEvent | Todo | WorkItem | NativeWorkCard;
}

function unifyForDate(
  events: CalendarEvent[],
  todos: Todo[],
  workItems: WorkItem[],
  workCards: NativeWorkCard[],
  dateStr: string,
  emptyContent: string,
): UnifiedItem[] {
  const items: UnifiedItem[] = [];
  const today = todayKey();

  for (const e of eventsForDate(events, dateStr)) {
    items.push({
      type: 'event',
      id: e.id,
      title: e.title,
      // 会议什么时候结束和什么时候开始一样重要 —— 之前只显示开始时间
      time: e.allDay
        ? undefined
        : e.endTime
          ? `${e.startTime} - ${e.endTime}`
          : e.startTime,
      color: e.color,
      done: isEventDone(e, dateStr),
      repeat: !!e.repeat,
      source: e.source,
      raw: e,
    });
  }

  // ADO 里带截止日期的工作项也落到日历上 —— 「这周要交的东西」不该只在工作台里看得到
  for (const w of workItems) {
    if (adoDateToLocal(w.dueDate) !== dateStr) continue;
    // 已解决/已关闭的工作项即便过了截止日也不算逾期，别标红（issue #17.4，和工作台一致）
    const wOverdue = dateStr < today && !isWorkItemDone(w.state);
    items.push({
      type: 'workitem',
      id: String(w.id),
      title: `#${w.id} ${w.title}`,
      color: wOverdue ? '#f54a45' : w.priority === 1 ? '#f54a45' : '#7f3bf5',
      overdue: wOverdue,
      source: 'ado',
      raw: w,
    });
  }

  const todoIds = new Set<string>();
  for (const todo of todos) {
    todoIds.add(todo.id);
    if (todo.due !== dateStr) continue;
    items.push({
      type: 'todo',
      id: todo.id,
      title: todo.note || todo.excerpt || todo.title || emptyContent,
      color: isOverdue(todo, today) ? '#f54a45' : todo.done ? '#8f959e' : '#3370ff',
      done: todo.done,
      overdue: isOverdue(todo, today),
      source: 'todo',
      raw: todo,
    });
  }

  for (const card of workCards) {
    if (todoIds.has(card.id)) continue;
    const due = card.due?.slice(0, 10);
    if (!due || due !== dateStr || card.state.waitState === 'canceled') continue;
    const isDone = Boolean(card.done || card.state.stage === 'done');
    const cardOverdue = due < today && !isDone;
    items.push({
      type: 'workcard',
      id: card.id,
      title: card.title,
      color: cardOverdue ? '#f54a45' : isDone ? '#8f959e' : '#2563eb',
      done: isDone,
      overdue: cardOverdue,
      source: 'work',
      raw: card,
    });
  }

  items.sort((a, b) => {
    if (a.time && b.time) return a.time.localeCompare(b.time);
    if (a.time) return -1;
    if (b.time) return 1;
    return 0;
  });

  return items;
}

/**
 * 月视图的一个格子。
 *
 * 之前叫 DayCell，格子里只画最多 3 个 1.5px 的圆点 —— 一个能放四行标题的格子，
 * 只用来画三个点，用户想知道今天开什么会必须点进去看右栏。现在直接把标题铺出来。
 */
function MonthCell({
  date,
  dateLabel,
  isCurrentMonth,
  isToday,
  isSelected,
  events,
  todos,
  workItems,
  workCards,
  onSelect,
  onDateKey,
  onShowAgenda,
  onPick,
  onPickWorkCard,
  onCreate,
  onToggleDone,
}: {
  date: Date;
  dateLabel: string;
  isCurrentMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  events: CalendarEvent[];
  todos: Todo[];
  workItems: WorkItem[];
  workCards: NativeWorkCard[];
  onSelect: () => void;
  onDateKey: (event: KeyboardEvent<HTMLButtonElement>, date: Date) => void;
  onShowAgenda: () => void;
  onPick: (e: CalendarEvent) => void;
  onPickWorkCard: (cardId: string) => void;
  onCreate: () => void;
  onToggleDone: (id: string, date: string) => void;
}) {
  const { t, tp } = useI18n();
  // 有时间的排前面（按时间），全天的垫后
  const sorted = [...events].sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? 1 : -1;
    return (a.startTime ?? '').localeCompare(b.startTime ?? '');
  });
  const dayKey = dateKey(date);
  const items: {
    key: string;
    color: string;
    label: string;
    done: boolean;
    onClick: () => void;
    onToggle?: () => void;
  }[] = [
    ...sorted.map((e) => ({
      key: `e${e.id}`,
      color: e.color,
      label: e.allDay ? e.title : `${e.startTime ?? ''} ${e.title}`.trim(),
      done: isEventDone(e, dayKey),
      onClick: () => onPick(e),
      onToggle: () => onToggleDone(e.id, dayKey),
    })),
    ...todos.map((todo) => ({
      key: `t${todo.id}`,
      color: isOverdue(todo) ? '#f54a45' : '#3370ff',
      label: todo.note || todo.excerpt || todo.title || t('pages.todos.emptyContent'),
      done: todo.done,
      onClick: onShowAgenda,
    })),
    ...workCards.map((card) => ({
      key: `c${card.id}`,
      color: dayKey < todayKey() ? '#f54a45' : '#0ea5e9',
      label: card.title,
      done: Boolean(card.done || card.state.stage === 'done'),
      onClick: () => onPickWorkCard(card.id),
    })),
    ...workItems.map((w) => ({
      key: `w${w.id}`,
      color: dayKey < todayKey() && !isWorkItemDone(w.state) ? '#f54a45' : '#7f3bf5',
      label: `#${w.id} ${w.title}`,
      done: false,
      onClick: () => w.webUrl && void openExternal(w.webUrl),
    })),
  ];

  const MAX = 3;
  return (
    <div
      onClick={onSelect}
      onDoubleClick={onCreate}
      className="planner-day"
      data-selected={isSelected}
      data-outside={!isCurrentMonth}
      title={t('pages.calendar.doubleClickCreate')}
    >
      <div className="flex shrink-0 items-center justify-between">
        <button
          type="button"
          className="planner-date"
          data-calendar-date={dayKey}
          aria-pressed={isSelected}
          aria-current={isToday ? 'date' : undefined}
          aria-label={dateLabel}
          tabIndex={isSelected ? 0 : -1}
          onKeyDown={(event) => onDateKey(event, date)}
        >
          {date.getDate()}
        </button>
        <button
          type="button"
          tabIndex={isSelected ? 0 : -1}
          onClick={(event) => {
            event.stopPropagation();
            onCreate();
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="planner-add"
          title={t('pages.calendar.newEvent')}
        >
          <Plus size={14} />
        </button>
      </div>

      <div className="mt-1 min-h-0 flex-1 space-y-0.5 overflow-hidden" onDoubleClick={(event) => {
        if (event.target !== event.currentTarget) event.stopPropagation();
      }}>
        {items.slice(0, MAX).map((it) => (
          <div
            key={it.key}
            className={`flex items-center gap-1 rounded px-1 text-xs leading-tight transition hover:bg-fill-active ${it.done ? 'opacity-60' : ''}`}
          >
            {it.onToggle ? (
              <button
                type="button"
                role="checkbox"
                aria-checked={it.done}
                onClick={(event) => {
                  event.stopPropagation();
                  it.onToggle?.();
                }}
                className="grid h-5 shrink-0 place-items-center"
                title={t(it.done ? 'pages.calendar.markUndone' : 'pages.calendar.markDone')}
              >
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ background: it.done ? it.color : 'transparent', border: `1.5px solid ${it.color}` }}
                />
              </button>
            ) : (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: it.color }} />
            )}
            <button
              type="button"
              title={it.label}
              onClick={(event) => {
                event.stopPropagation();
                it.onClick();
              }}
              className={`min-w-0 flex-1 truncate py-px text-left text-ink-2 ${it.done ? 'line-through' : ''}`}
            >
              {it.label}
            </button>
          </div>
        ))}
        {items.length > MAX && (
          <button
            type="button"
            className="block w-full truncate rounded px-1 text-left text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
            onClick={(event) => {
              event.stopPropagation();
              onShowAgenda();
            }}
          >
            {tp(items.length - MAX, 'pages.calendar.moreItemsOne', 'pages.calendar.moreItemsOther')}
          </button>
        )}
      </div>
    </div>
  );
}

function EventItem({
  item,
  onClick,
  onToggle,
}: {
  item: UnifiedItem;
  onClick: () => void;
  onToggle?: () => void;
}) {
  const t = useT();
  const origin = item.type === 'event' ? (item.raw as CalendarEvent).origin : undefined;
  return (
    <div className={`flex items-start gap-2 rounded-lg px-3 py-2 transition focus-within:bg-fill-hover hover:bg-fill-hover ${item.done ? 'opacity-60' : ''}`}>
      {onToggle ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={!!item.done}
          onClick={onToggle}
          className="grid h-6 w-5 shrink-0 place-items-center rounded-md"
          title={t(item.done ? 'pages.calendar.markUndone' : 'pages.calendar.markDone')}
        >
          <span
            className="h-3.5 w-3.5 rounded-full"
            style={{ background: item.done ? item.color : 'transparent', border: `2px solid ${item.color}` }}
          />
        </button>
      ) : (
        <span className="mx-1.5 mt-2 h-2 w-2 shrink-0 rounded-full" style={{ background: item.color }} />
      )}
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onClick}
          className={`block w-full text-left text-sm break-words ${item.done ? 'text-ink-3 line-through' : 'text-ink'}`}
        >
          {item.title}
        </button>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
          {item.time && (
            <span className="flex items-center gap-0.5">
              <Clock size={12} /> {item.time}
            </span>
          )}
          {item.repeat && (
            <span className="flex items-center gap-0.5">
              <Repeat size={12} /> {t('pages.calendar.repeatBadge')}
            </span>
          )}
          {item.type === 'todo' && (
            <span className="flex items-center gap-0.5">
              <ListTodo size={12} /> {t('pages.calendar.todoBadge')}
            </span>
          )}
          {/* 有出处就让它能回去——一条日程脱离上下文就成了「这是啥来着」 */}
          {origin && (
            <button
              type="button"
              title={t('pages.calendar.backToSource', { label: origin.label })}
              onClick={() => void openButlerSource(origin)}
              className="flex max-w-40 items-center gap-0.5 text-primary hover:underline"
            >
              <CornerUpRight size={12} className="shrink-0" />
              <span className="truncate">{origin.label}</span>
            </button>
          )}
          {item.type === 'workitem' && (
            <span className="flex items-center gap-0.5">
              <CircleDot size={12} /> {t('pages.calendar.adoWorkItemBadge')}
            </span>
          )}
          {item.overdue && (
            <span className="font-medium text-danger">{t('pages.calendar.overdueBadge')}</span>
          )}
        </div>
      </div>
    </div>
  );
}

// 切换月份时夹在目标月的最后一天，避免 1 月 31 日跳过整个 2 月。
function shiftMonth(date: Date, offset: number) {
  const last = new Date(date.getFullYear(), date.getMonth() + offset + 1, 0);
  last.setDate(Math.min(date.getDate(), last.getDate()));
  return last;
}

export default function CalendarPage() {
  useDayTick();
  const { t, locale } = useI18n();
  const events = useCalendar((s) => s.events);
  const view = useCalendar((s) => s.view);
  const cursor = useCalendar((s) => s.cursor);
  const selectedDate = useCalendar((s) => s.selectedDate);
  const setView = useCalendar((s) => s.setView);
  const setCursor = useCalendar((s) => s.setCursor);
  const toggleEventDone = useCalendar((s) => s.toggleDone);
  // ADO 里带截止日期的工作项也画到日历上。
  // 工作台的数据是懒加载的 —— 不在这里也拉一次的话，用户得先去工作台转一圈，
  // 日历上才会出现工作项。
  const workItems = useWorkbench((s) => s.workItems);
  const wbConfig = useWorkbench((s) => s.config);
  const wbLastRefresh = useWorkbench((s) => s.lastRefresh);
  const wbRefresh = useWorkbench((s) => s.refresh);

  // 死循环护栏：同 WorkbenchPage —— ADO 连不上时 refresh 只置 error，若 loading 进
  // 依赖会无限重发。用 ref 记住本次连接已尝试过，失败不再自动重试。
  const wbTriedRef = useRef(false);
  useEffect(() => {
    const connected = !!wbConfig?.adoBase;
    if (!connected) {
      wbTriedRef.current = false;
      return;
    }
    if (!wbLastRefresh && !wbTriedRef.current) {
      wbTriedRef.current = true;
      void wbRefresh();
    }
  }, [wbConfig, wbLastRefresh, wbRefresh]);
  const setSelectedDate = useCalendar((s) => s.setSelectedDate);
  const [agendaOpen, setAgendaOpen] = useState(true);
  const grid = useRef<HTMLDivElement>(null);
  const goToday = useCalendar((s) => s.today);

  const todos = useTodos((s) => s.todos);
  const toggleTodo = useTodos((s) => s.toggle);

  const [dialog, setDialog] = useState<{
    mode: 'create' | 'edit';
    event?: CalendarEvent;
    defaultDate?: string;
    /** 在时间轴上点了 14:00 的空白，新建弹窗就该带着 14:00 打开 */
    defaultStart?: string;
  } | null>(null);

  const today = todayKey();

  const cursorDate = useMemo(() => parseDate(cursor), [cursor]);
  const fullDate = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'full' }), [locale]);

  const headerLabel = useMemo(() => {
    if (locale === 'zh-CN') {
      if (view === 'month') {
        return `${cursorDate.getFullYear()} 年 ${cursorDate.getMonth() + 1} 月`;
      }
      if (view === 'week') {
        const days = weekDays(cursorDate);
        const s = days[0];
        const e = days[6];
        if (s.getMonth() === e.getMonth()) {
          return `${s.getFullYear()} 年 ${s.getMonth() + 1} 月 ${s.getDate()}-${e.getDate()} 日`;
        }
        return `${s.getMonth() + 1}/${s.getDate()} - ${e.getMonth() + 1}/${e.getDate()}`;
      }
      return `${cursorDate.getFullYear()} 年 ${cursorDate.getMonth() + 1} 月 ${cursorDate.getDate()} 日`;
    }
    if (view === 'month') {
      return formatDate(cursorDate, { year: 'numeric', month: 'long' }, locale);
    }
    if (view === 'week') {
      const days = weekDays(cursorDate);
      const s = days[0];
      const e = days[6];
      if (s.getMonth() === e.getMonth()) {
        return `${formatDate(s, { month: 'short' }, locale)} ${s.getDate()}–${e.getDate()}, ${s.getFullYear()}`;
      }
      return `${formatDate(s, { month: 'short', day: 'numeric' }, locale)} – ${formatDate(e, { month: 'short', day: 'numeric', year: 'numeric' }, locale)}`;
    }
    return formatDate(cursorDate, { year: 'numeric', month: 'long', day: 'numeric' }, locale);
  }, [view, cursorDate, locale]);

  const gridAnchor = view === 'month' ? `${cursor.slice(0, 7)}-01` : cursor;
  const gridDates = useMemo(() => {
    const date = parseDate(gridAnchor);
    if (view === 'month') return monthGrid(date.getFullYear(), date.getMonth());
    if (view === 'week') return weekDays(date);
    return [date];
  }, [view, gridAnchor]);

  const workCards = useWorkLedger((s) => s.cards);

  // 一次按日期分组，避免每个格子扫描全部工作项。同月切换选中日期时复用索引。
  const month = useMemo(() => {
    if (view !== 'month') return null;
    const eventMap = eventsInRange(events, gridDates);
    const days = gridDates.map((date) => {
      const key = dateKey(date);
      return {
        date,
        key,
        events: eventMap.get(key) ?? [],
        todos: [] as Todo[],
        workItems: [] as WorkItem[],
        workCards: [] as NativeWorkCard[],
      };
    });
    const byDate = new Map(days.map((day) => [day.key, day]));
    const todoIdSet = new Set<string>();
    for (const todo of todos) {
      todoIdSet.add(todo.id);
      if (todo.due && !todo.done) byDate.get(todo.due)?.todos.push(todo);
    }
    for (const card of workCards) {
      if (todoIdSet.has(card.id)) continue;
      if (card.due && !card.done && card.state.stage !== 'done' && card.state.waitState !== 'canceled') {
        byDate.get(card.due.slice(0, 10))?.workCards.push(card);
      }
    }
    for (const item of workItems) {
      const due = adoDateToLocal(item.dueDate);
      if (due) byDate.get(due)?.workItems.push(item);
    }
    // 以每周日程最多的一天计算最小行高，最多三项和一行折叠入口。
    const rows = Array.from({ length: days.length / 7 }, (_, index) => {
      const week = days.slice(index * 7, index * 7 + 7);
      const items = Math.max(
        ...week.map((day) => day.events.length + day.todos.length + day.workCards.length + day.workItems.length),
      );
      return `minmax(${Math.max(5, 3 + Math.min(items, 4) * 1.5)}rem, 1fr)`;
    }).join(' ');
    return { days, rows };
  }, [view, gridDates, events, todos, workItems, workCards]);
  const emptyTodoContent = t('pages.todos.emptyContent');
  const selectedItems = useMemo(
    () => (selectedDate ? unifyForDate(events, todos, workItems, workCards, selectedDate, emptyTodoContent) : []),
    [events, todos, workItems, workCards, selectedDate, today, emptyTodoContent],
  );

  const todayItems = useMemo(
    () => unifyForDate(events, todos, workItems, workCards, today, emptyTodoContent),
    [events, todos, workItems, workCards, today, emptyTodoContent],
  );

  const handleItemClick = (item: UnifiedItem) => {
    if (item.type === 'event') {
      setDialog({ mode: 'edit', event: item.raw as CalendarEvent });
    } else if (item.type === 'todo') {
      toggleTodo(item.id);
    } else if (item.type === 'workcard') {
      useUI.getState().openWorkPanel(item.id);
    } else if (item.type === 'workitem') {
      // 走 openExternal：桌面端 webview 的 window.open 打不开系统浏览器，点了没反应
      const w = item.raw as WorkItem;
      if (w.webUrl) void openExternal(w.webUrl);
    }
  };

  const selectDate = (key: string) => {
    setCursor(key);
    setSelectedDate(key);
  };
  const changePeriod = (direction: 1 | -1) => {
    const date = new Date(cursorDate);
    if (view === 'month') {
      selectDate(dateKey(shiftMonth(date, direction)));
    } else {
      date.setDate(date.getDate() + direction * (view === 'week' ? 7 : 1));
      selectDate(dateKey(date));
    }
  };
  const moveDate = (event: KeyboardEvent<HTMLButtonElement>, date: Date) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return;
    let target = new Date(date);
    switch (event.key) {
      case 'ArrowLeft': target.setDate(date.getDate() - 1); break;
      case 'ArrowRight': target.setDate(date.getDate() + 1); break;
      case 'ArrowUp': target.setDate(date.getDate() - 7); break;
      case 'ArrowDown': target.setDate(date.getDate() + 7); break;
      case 'Home': target = startOfWeek(date); break;
      case 'End': target = weekDays(date)[6]; break;
      case 'PageUp': target = shiftMonth(date, -1); break;
      case 'PageDown': target = shiftMonth(date, 1); break;
      default: return;
    }
    event.preventDefault();
    const key = dateKey(target);
    selectDate(key);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>(`[data-calendar-date="${key}"]`)?.focus());
  };
  const toggleLabel = t(agendaOpen ? 'pages.calendar.hideAgenda' : 'pages.calendar.showAgenda');

  return (
    <div className="planner min-w-0 flex-1">
      <header className="planner-toolbar">
        <h1 className="text-lg font-semibold tracking-tight text-ink" aria-live="polite">{headerLabel}</h1>
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => changePeriod(-1)}
            title={t(PREV_LABEL_KEYS[view])}
            aria-label={t(PREV_LABEL_KEYS[view])}
            className="organizer-link"
          >
            <ChevronLeft size={16} />
          </button>
          <button onClick={goToday} className="organizer-link">{t('pages.calendar.today')}</button>
          <button
            onClick={() => changePeriod(1)}
            title={t(NEXT_LABEL_KEYS[view])}
            aria-label={t(NEXT_LABEL_KEYS[view])}
            className="organizer-link"
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <div className="organizer-switch">
            {(['month', 'week', 'day'] as CalendarView[]).map((v) => (
              <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
                {t(VIEW_LABEL_KEYS[v])}
              </button>
            ))}
          </div>
          <button
            onClick={() => setDialog({ mode: 'create', defaultDate: selectedDate ?? today })}
            className="organizer-action"
          >
            <Plus size={15} />
            {t('pages.calendar.newEvent')}
          </button>
          <button
            type="button"
            className="organizer-link"
            onClick={() => setAgendaOpen((open) => !open)}
            aria-expanded={agendaOpen}
            aria-controls="calendar-agenda"
            aria-label={toggleLabel}
            title={toggleLabel}
          >
            <PanelRight size={17} />
          </button>
        </div>
      </header>

      <main className="flex min-h-0 min-w-0 flex-col bg-surface-3">
        {/* 日历网格 */}
        {month ? (
          <div className="flex flex-1 flex-col overflow-hidden">
            {/* 星期头（按周起始日排，国内习惯周一） */}
            <div className="grid grid-cols-7 border-b border-line bg-surface-4">
              {WEEK_HEADER_KEYS.map((key, i) => (
                <div key={i} className="py-2 text-center text-xs font-medium text-ink-3">
                  {t(key)}
                </div>
              ))}
            </div>

            {/* 日期格子：直接显示日程标题。
                之前一个 100px 高的格子里只画三个 1.5px 的圆点 —— 月视图的价值就是
                「扫一眼这个月有什么」，只给点等于没给。 */}
            <div
              ref={grid}
              className="grid flex-1 grid-cols-7 overflow-y-auto"
              style={{ gridTemplateRows: month.rows }}
            >
              {month.days.map((day) => (
                <MonthCell
                  key={day.key}
                  date={day.date}
                  dateLabel={fullDate.format(day.date)}
                  isCurrentMonth={day.date.getMonth() === cursorDate.getMonth()}
                  isToday={day.key === today}
                  isSelected={day.key === (selectedDate ?? cursor)}
                  events={day.events}
                  todos={day.todos}
                  workItems={day.workItems}
                  workCards={day.workCards}
                  onDateKey={moveDate}
                  onSelect={() => selectDate(day.key)}
                  onShowAgenda={() => {
                    selectDate(day.key);
                    setAgendaOpen(true);
                  }}
                  onPick={(e) => setDialog({ mode: 'edit', event: e })}
                  onPickWorkCard={(cardId) => useUI.getState().openWorkPanel(cardId)}
                  onCreate={() => {
                    selectDate(day.key);
                    setDialog({ mode: 'create', defaultDate: day.key });
                  }}
                  onToggleDone={toggleEventDone}
                />
              ))}
            </div>
          </div>
        ) : (
          /* 周 / 日视图：真正的时间轴 */
          <TimeGrid
            days={gridDates}
            events={events}
            todos={todos}
            onPick={(e) => setDialog({ mode: 'edit', event: e })}
            onCreate={(date, hour) =>
              setDialog({
                mode: 'create',
                defaultDate: date,
                defaultStart: `${String(hour).padStart(2, '0')}:00`,
              })
            }
          />
        )}
      </main>

      {/* 右侧详情面板 */}
      <aside id="calendar-agenda" hidden={!agendaOpen} className="planner-agenda">
        {/* 选中日期的日程 */}
        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-ink">
              {selectedDate
                ? (() => {
                    const d = parseDate(selectedDate);
                    if (locale === 'zh-CN') {
                      return `${d.getMonth() + 1}月${d.getDate()}日 · ${t(WEEKDAY_KEYS[d.getDay()])}`;
                    }
                    return formatDate(d, { weekday: 'short', month: 'short', day: 'numeric' }, locale);
                  })()
                : t('pages.calendar.selectDate')}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() =>
                  setDialog({
                    mode: 'create',
                    defaultDate: selectedDate ?? today,
                  })
                }
                aria-label={t('pages.calendar.newEvent')}
                title={t('pages.calendar.newEvent')}
                className="flex h-6 w-6 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-primary"
              >
                <Plus size={14} />
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {selectedDate && selectedItems.length > 0 ? (
            <div className="py-1">
              {selectedItems.map((item) => (
                <EventItem
                  key={`${item.type}-${item.id}`}
                  item={item}
                  onClick={() => handleItemClick(item)}
                  onToggle={
                    item.type === 'event' && selectedDate
                      ? () => toggleEventDone(item.id, selectedDate)
                      : item.type === 'todo'
                        ? () => toggleTodo(item.id)
                        : undefined
                  }
                />
              ))}
            </div>
          ) : (
            selectedDate && (
              <div className="flex flex-col items-center gap-2 py-10 text-center">
                <CalendarDays size={24} className="text-ink-3" strokeWidth={1.5} />
                <div className="text-xs text-ink-3">{t('pages.calendar.noEvents')}</div>
                <button
                  onClick={() => setDialog({ mode: 'create', defaultDate: selectedDate })}
                  className="organizer-link"
                >
                  <Plus size={14} />{t('pages.calendar.addEvent')}
                </button>
              </div>
            )
          )}

          {/* 当天概览（当选中日期不是今天时显示） */}
          {selectedDate !== today && todayItems.length > 0 && (
            <div className="border-t border-line">
              <div className="px-4 py-2.5">
                <span className="text-xs font-medium text-ink-3">{t('pages.calendar.todayEvents')}</span>
              </div>
              {todayItems.map((item) => (
                <EventItem
                  key={`today-${item.type}-${item.id}`}
                  item={item}
                  onClick={() => handleItemClick(item)}
                  onToggle={
                    item.type === 'event'
                      ? () => toggleEventDone(item.id, today)
                      : item.type === 'todo'
                        ? () => toggleTodo(item.id)
                        : undefined // 工作项没有「完成」勾选，之前给它塞了个点了没反应的复选框
                  }
                />
              ))}
            </div>
          )}

          {/* 近期待办 */}
          {(() => {
            const upcoming = todos
              .filter((todo) => !todo.done && todo.due && todo.due >= today)
              .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))
              .slice(0, 5);
            if (upcoming.length === 0) return null;
            return (
              <div className="border-t border-line">
                <div className="px-4 py-2.5">
                  <span className="text-xs font-medium text-ink-3">{t('pages.calendar.upcomingTodos')}</span>
                </div>
                {upcoming.map((todo) => (
                  <button
                    key={todo.id}
                    onClick={() => {
                      if (todo.due) selectDate(todo.due);
                    }}
                    className="flex w-full items-center gap-2.5 px-4 py-1.5 text-left transition hover:bg-fill-hover"
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                    <span className="min-w-0 flex-1 truncate text-xs text-ink">
                      {todo.note || todo.excerpt || todo.title || emptyTodoContent}
                    </span>
                    <span className="shrink-0 text-xs text-ink-3">{todo.due}</span>
                  </button>
                ))}
              </div>
            );
          })()}
        </div>
      </aside>

      {/* 对话框 */}
      {dialog && (
        <CalendarEventDialog
          existing={dialog.mode === 'edit' ? dialog.event : undefined}
          defaultDate={dialog.defaultDate}
          defaultStart={dialog.defaultStart}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
