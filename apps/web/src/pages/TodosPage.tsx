import { useMemo, useState } from 'react';
import {
  CalendarClock,
  CalendarCheck2,
  Search,
  CheckCircle2,
  Circle,
  ExternalLink,
  ListTodo,
  Pencil,
  Plus,
  Trash2,
  CornerUpRight,
  Kanban,
} from 'lucide-react';
import { useChat } from '../stores/chat';
import { useUI } from '../stores/ui';
import { dueLabel, isOverdue, todayKey, useTodos, type Todo } from '../stores/todos';
import { toast } from '../stores/toast';
import { emojify } from '../lib/emoji';
import { useDayTick } from '../lib/format';
import ProductivityFilter from '../components/ProductivityFilter';
import TodoDialog from '../components/TodoDialog';
import { ConfirmDialog } from '../components/Dialog';
import { LinkifiedText } from '../lib/markdown';
import { adoWebBase } from '../lib/ado';
import { useI18n, useT, type MessageKey } from '../i18n';

// 统一看板矩阵与多会话流转已升级由 AI 管家原生看板承载 (WorkKanbanBoard)

type Tab = 'open' | 'today' | 'overdue' | 'done';

const TABS: { key: Tab; labelKey: MessageKey; icon: typeof ListTodo }[] = [
  { key: 'open', labelKey: 'pages.todos.tab.open', icon: ListTodo },
  { key: 'today', labelKey: 'pages.todos.tab.today', icon: CalendarCheck2 },
  { key: 'overdue', labelKey: 'pages.todos.tab.overdue', icon: CalendarClock },
  { key: 'done', labelKey: 'pages.todos.tab.done', icon: CheckCircle2 },
];

function TodoRow({ todo, onEdit }: { todo: Todo; onEdit: (t: Todo) => void }) {
  const t = useT();
  const toggle = useTodos((s) => s.toggle);
  const remove = useTodos((s) => s.remove);
  const openRoom = useChat((s) => s.openRoom);
  const jumpToMessage = useChat((s) => s.jumpToMessage);
  const setModule = useUI((s) => s.setModule);
  const openWorkPanel = useUI((s) => s.openWorkPanel);
  const overdue = isOverdue(todo);
  // 手动新建的待办没有来源消息，跳转和来源行都不展示
  const hasSource = !!(todo.rid && todo.mid);
  /**
   * 从 Azure DevOps 工作项转来的待办。字段（adoWorkItemId / adoProject）一直有，
   * 只是从来没有人用它开过一个入口——「这条待办是哪来的」于是无从回溯。
   */
  const adoWebBaseUrl = adoWebBase();
  const workItemUrl = todo.adoWorkItemId && adoWebBaseUrl
    ? `${adoWebBaseUrl}${todo.adoProject ? `/${encodeURIComponent(todo.adoProject)}` : ''}/_workitems/edit/${todo.adoWorkItemId}`
    : null;

  const jump = async () => {
    if (!todo.rid || !todo.mid) return;
    setModule('messages');
    await openRoom(todo.rid);
    await jumpToMessage(todo.mid, todo.rid);
  };

  return (
    <div className="organizer-row group flex items-start gap-2 py-3">
      <button
        data-list-entry
        onClick={() => toggle(todo.id)}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-3 transition hover:bg-fill-active hover:text-ink"
        title={t(todo.done ? 'pages.todos.markUndone' : 'pages.todos.markDone')}
      >
        {todo.done ? (
          <CheckCircle2 size={17} className="text-ink-2" />
        ) : (
          <Circle size={17} />
        )}
      </button>

      <div className="min-w-0 flex-1">
        {/* 自己写的说明是主角；没写就退回消息原文 */}
        <div
          className={`whitespace-pre-line break-words text-sm leading-relaxed ${
            todo.done ? 'text-ink-3 line-through' : 'font-medium text-ink'
          }`}
        >
          <LinkifiedText text={todo.note || todo.excerpt || todo.title || t('pages.todos.emptyContent')} renderPlain={emojify} />
        </div>

        {todo.note && hasSource && todo.excerpt?.trim() && todo.note.trim() !== todo.excerpt.trim() && (
          <details className="mt-1 text-xs text-ink-3">
            <summary className="w-fit cursor-pointer hover:text-ink">{t('pages.todos.originalMessage')}</summary>
            <div className="mt-1 whitespace-pre-line break-words rounded-r border-l-2 border-line bg-fill-1 px-2 py-1">
              <LinkifiedText text={todo.excerpt ?? t('pages.todos.emptyContent')} renderPlain={emojify} />
            </div>
          </details>
        )}

        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3 empty:hidden">
          {hasSource && (
            <span className="truncate">
              {todo.roomName} · {todo.author}
            </span>
          )}
          {todo.adoWorkItemId && (
            <span className="truncate">
              {t('pages.todos.workItemLabel', { id: todo.adoWorkItemId })}
              {todo.adoProject ? ` · ${todo.adoProject}` : ''}
            </span>
          )}
          {todo.committedTo && (
            <span className="truncate">{t('pages.todos.committedTo', { name: todo.committedTo })}</span>
          )}
          {todo.waitingFor && (
            <span className="truncate">{t('pages.todos.waitingFor', { name: todo.waitingFor })}</span>
          )}
          {todo.due && (
            <span
              title={todo.due}
              className={`inline-flex items-center gap-1 ${
                overdue
                  ? 'font-medium text-danger'
                  : todo.due === todayKey()
                    ? 'font-medium text-ink-2'
                    : 'text-ink-3'
              }`}
            >
              <CalendarClock size={13} aria-hidden="true" />{dueLabel(todo.due)}
            </span>
          )}
        </div>
      </div>

      <div className="organizer-row-tools flex shrink-0 items-center gap-0.5">
        {hasSource && (
          <button
            onClick={() => void jump()}
            className="flex h-7 w-7 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-primary"
            title={t('pages.todos.jumpToMessage')}
          >
            <CornerUpRight size={14} />
          </button>
        )}
        {workItemUrl && todo.adoWorkItemId && (
          <a
            href={workItemUrl}
            target="_blank"
            rel="noreferrer"
            className="flex h-7 w-7 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-primary"
            title={t('pages.todos.openWorkItem', { id: todo.adoWorkItemId })}
          >
            <ExternalLink size={14} />
          </a>
        )}
        <button
          onClick={() => {
            openWorkPanel(todo.id);
          }}
          className="flex h-7 items-center gap-1 rounded px-1.5 text-ink-3 transition hover:bg-fill-hover hover:text-primary"
          title={t('pages.todos.advanceInKanbanTitle')}
        >
          <Kanban size={13} />
          <span className="text-xs">{t('pages.todos.advanceAction')}</span>
        </button>
        <button
          onClick={() => onEdit(todo)}
          className="flex h-7 w-7 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-primary"
          title={t('common.edit')}
        >
          <Pencil size={14} />
        </button>
        <button
          onClick={() => {
            remove(todo.id);
            toast.success(t('pages.todos.deleted'));
          }}
          className="flex h-7 w-7 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-danger"
          title={t('common.delete')}
        >
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

/** 待办模块：从聊天里捞出来的事，点回原消息就能看上下文 */
export default function TodosPage() {
  // 跨过零点后「今天到期 / 已逾期」要跟着变
  useDayTick();
  const { t, tp } = useI18n();
  const todos = useTodos((s) => s.todos);
  const clearDone = useTodos((s) => s.clearDone);
  const [tab, setTab] = useState<Tab>('open');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Todo | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const today = todayKey();
  const term = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (!term) return todos;
    return todos.filter((todo) => [
      todo.note, todo.excerpt, todo.title, todo.roomName, todo.author, todo.committedTo, todo.waitingFor,
      todo.adoProject, todo.adoWorkItemId && `#${todo.adoWorkItemId}`, todo.due,
    ].some((value) => value && String(value).toLocaleLowerCase().includes(term)));
  }, [todos, term]);

  const groups = useMemo(() => {
    const open = matches.filter((todo) => !todo.done);
    return {
      open,
      today: open.filter((todo) => todo.due === today),
      overdue: open.filter((todo) => isOverdue(todo, today)),
      done: matches.filter((todo) => todo.done),
    };
  }, [matches, today]);

  const list = useMemo(() => {
    // 有截止日的排前面，越紧急越靠上；都没截止日就按创建时间倒序
    return [...groups[tab]].sort((a, b) => {
      if (tab === 'done') return (b.doneAt ?? 0) - (a.doneAt ?? 0);
      if (a.due && b.due) return a.due.localeCompare(b.due);
      if (a.due) return -1;
      if (b.due) return 1;
      return b.createdAt - a.createdAt;
    });
  }, [groups, tab]);
  const activeTab = TABS.find((item) => item.key === tab)!;
  const EmptyIcon = term ? Search : activeTab.icon;
  const emptyLabels: Record<Tab, MessageKey> = {
    open: 'pages.todos.emptyOpen',
    today: 'pages.todos.emptyToday',
    overdue: 'pages.todos.emptyOverdue',
    done: 'pages.todos.emptyDone',
  };

  return (
    <main className="organizer-page">
      <header className="organizer-heading">
        <h1>{t(activeTab.labelKey)}</h1>
        <span role="status" className="text-xs tabular-nums text-ink-3">
          {tp(list.length, 'pages.todos.countOne', 'pages.todos.countOther')}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {/* 清空作用于全部已完成项，过滤时不提供此操作。 */}
          {tab === 'done' && list.length > 0 && !term && (
            <button onClick={() => setConfirmClear(true)} className="organizer-link is-destructive">
              {t('pages.todos.clearDone')}
            </button>
          )}
          <button
            type="button"
            title={t('pages.todos.butlerKanbanSubtitle')}
            onClick={() => {
              useUI.getState().setModule('butler-view');
              useUI.getState().setButlerView('kanban');
            }}
            className="organizer-link"
          >
            <Kanban size={15} />
            {t('pages.todos.butlerKanbanTitle')}
          </button>
          <button onClick={() => setCreating(true)} className="organizer-action">
            <Plus size={15} />
            {t('pages.todos.newTodo')}
          </button>
        </div>
      </header>

      <div className="organizer-toolbar">
        <div className="organizer-switch" role="group" aria-label={t('pages.todos.title')}>
          {TABS.map(({ key, labelKey }) => (
            <button
              type="button"
              key={key}
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
            >
              {t(labelKey)}
              {groups[key].length > 0 && (
                <span className={`tabular-nums ${key === 'overdue' ? 'text-danger' : 'text-ink-3'}`}>
                  {groups[key].length}
                </span>
              )}
            </button>
          ))}
        </div>
        {(todos.length > 0 || query) && (
          <ProductivityFilter value={query} onChange={setQuery} label={t('pages.todos.filter')} />
        )}
      </div>

      <div className="organizer-list" key={tab}>
        {list.map((todo) => (
          <TodoRow key={todo.id} todo={todo} onEdit={setEditing} />
        ))}
        {list.length === 0 && (
          <div className="organizer-empty">
            <EmptyIcon size={32} strokeWidth={1.5} aria-hidden="true" />
            <h2>{t(term ? 'nav.search.noResults' : emptyLabels[tab])}</h2>
            {term ? (
              <button type="button" className="organizer-link" onClick={() => setQuery('')}>
                {t('pages.filter.clear')}
              </button>
            ) : tab === 'open' && (
              <p>{t('pages.todos.emptyHint')}</p>
            )}
          </div>
        )}
      </div>

      {editing && <TodoDialog existing={editing} onClose={() => setEditing(null)} />}
      {creating && <TodoDialog onClose={() => setCreating(false)} />}
      {confirmClear && (
        <ConfirmDialog
          title={t('pages.todos.clearDone')}
          message={tp(groups.done.length, 'pages.todos.clearDoneConfirmOne', 'pages.todos.clearDoneConfirmOther')}
          confirmLabel={t('pages.todos.clearAction')}
          onConfirm={() => {
            clearDone();
            toast.success(t('pages.todos.cleared'));
          }}
          onClose={() => setConfirmClear(false)}
        />
      )}
    </main>
  );
}
