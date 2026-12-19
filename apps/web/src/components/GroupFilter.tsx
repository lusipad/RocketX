import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AtSign,
  ChevronDown,
  ChevronUp,
  Folder as FolderIcon,
  FolderPlus,
  Hash,
  EyeOff,
  MessageSquareText,
  MessagesSquare,
  Check,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  Star,
  MailOpen,
  Trash2,
  User,
  Users,
  UsersRound,
  Wand2,
} from 'lucide-react';
import { moveListFocus } from '../lib/listFocus';
import { buildConversations, useChat } from '../stores/chat';
import { useT, type MessageKey } from '../i18n';
import { inFolder, useFolders } from '../stores/folders';
import { useUI, type ConvFilter } from '../stores/ui';
import { toast } from '../stores/toast';
import ContextMenu, { type MenuItem } from './ContextMenu';
import { ConfirmDialog, useDialogBehavior } from './Dialog';
import FolderRulesDialog from './FolderRulesDialog';

const FILTERS: { key: ConvFilter; labelKey: MessageKey; icon: typeof AtSign }[] = [
  { key: 'all', labelKey: 'chat.filter.all', icon: MessageSquareText },
  { key: 'unread', labelKey: 'chat.filter.unread', icon: MailOpen },
  { key: 'mentions', labelKey: 'chat.filter.mentions', icon: AtSign },
  // 图钉在本应用里已经代表「置顶」，收藏改用星标，两个概念别共用一个图标
  { key: 'favorites', labelKey: 'chat.filter.favorites', icon: Star },
  { key: 'dm', labelKey: 'chat.filter.dm', icon: User },
  { key: 'multi', labelKey: 'chat.filter.multi', icon: UsersRound },
  { key: 'groups', labelKey: 'chat.filter.groups', icon: Hash },
  { key: 'teams', labelKey: 'chat.filter.teams', icon: Users },
  { key: 'discussions', labelKey: 'chat.filter.discussions', icon: MessagesSquare },
  { key: 'hidden', labelKey: 'chat.filter.hidden', icon: EyeOff },
];

/** 新建 / 重命名分组弹窗 */
function FolderDialog({
  title,
  initial,
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(initial ?? '');
  const dialogRef = useDialogBehavior(onClose);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="w-80 rounded-2xl border border-line bg-surface-4 p-5 shadow-pop"
      >
        <div className="mb-3 text-base font-semibold text-ink">{title}</div>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && name.trim()) {
              onSubmit(name);
              onClose();
            } else if (e.key === 'Escape') onClose();
          }}
          placeholder={t('chat.groupFilter.folderPlaceholder')}
          maxLength={20}
          className="h-9 w-full rounded-md border border-line px-3 text-sm outline-none focus:border-primary"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="h-8 rounded-md border border-line px-4 text-sm text-ink-2 hover:bg-fill-hover"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={() => {
              if (name.trim()) {
                onSubmit(name);
                onClose();
              }
            }}
            disabled={!name.trim()}
            className="h-8 rounded-md bg-primary px-4 text-sm text-white hover:bg-primary-hover disabled:opacity-40"
          >
            {t('common.ok')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 把系统筛选器和支持拖拽的自定义分组合并到会话列。 */
export default function GroupFilter({
  collapsed,
  onCollapse,
  title,
  children,
}: {
  collapsed: boolean;
  onCollapse: () => void;
  title: string;
  children: ReactNode;
}) {
  const t = useT();
  const subscriptions = useChat((s) => s.subscriptions);
  const rooms = useChat((s) => s.rooms);
  const filter = useUI((s) => s.convFilter);
  const setFilter = useUI((s) => s.setConvFilter);
  const activeFolder = useUI((s) => s.activeFolder);
  const setActiveFolder = useUI((s) => s.setActiveFolder);
  const retainUnread = useUI((s) => s.retainUnread);
  const activeRid = useChat((s) => s.activeRid);

  const folders = useFolders((s) => s.folders);
  const create = useFolders((s) => s.create);
  const rename = useFolders((s) => s.rename);
  const remove = useFolders((s) => s.remove);
  const move = useFolders((s) => s.move);
  const addRoom = useFolders((s) => s.addRoom);
  const prune = useFolders((s) => s.prune);

  // 订阅变化后清理分组里已经不存在的会话，否则计数虚高、点进去是空的
  useEffect(() => {
    const rids = Object.keys(subscriptions);
    if (rids.length > 0) prune(new Set(rids));
  }, [subscriptions, prune]);

  const [dialog, setDialog] = useState<{ mode: 'create' | 'rename'; id?: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [rulesFor, setRulesFor] = useState<string | null>(null);

  const counts = useMemo(() => {
    const convs = buildConversations(subscriptions, rooms);
    const hidden = buildConversations(subscriptions, rooms, true).filter((c) => c.hidden);
    return {
      all: 0,
      unread: convs.filter((c) => c.unread > 0 || c.alert).length,
      mentions: convs.reduce((n, c) => n + c.userMentions, 0),
      favorites: convs.filter((c) => c.favorite).length,
      dm: convs.filter((c) => c.type === 'd' && !c.isMultiDM).length,
      multi: convs.filter((c) => c.isMultiDM).length,
      groups: convs.filter(
        (c) => (c.type === 'c' || c.type === 'p') && !c.isTeam && !c.isDiscussion,
      ).length,
      teams: convs.filter((c) => c.isTeam || !!c.teamId).length,
      discussions: convs.filter((c) => c.isDiscussion).length,
      hidden: hidden.length,
    } as Record<ConvFilter, number>;
  }, [subscriptions, rooms]);

  // 分组计数要按「实际会渲染出来的条数」算：手工拖入 + 规则命中，且会话确实存在
  const folderCounts = useMemo(() => {
    const convs = buildConversations(subscriptions, rooms);
    const out: Record<string, number> = {};
    for (const f of folders) out[f.id] = convs.filter((c) => inFolder(f, c)).length;
    return out;
  }, [subscriptions, rooms, folders]);

  const folderMenuItems = (id: string): MenuItem[] => [
    { label: t('chat.groupFilter.rename'), icon: Pencil, onClick: () => setDialog({ mode: 'rename', id }) },
    { label: t('chat.groupFilter.rules'), icon: Wand2, onClick: () => setRulesFor(id) },
    { label: t('chat.groupFilter.moveUp'), icon: ChevronUp, onClick: () => move(id, -1) },
    { label: t('chat.groupFilter.moveDown'), icon: ChevronDown, onClick: () => move(id, 1) },
    {
      label: t('chat.groupFilter.deleteFolder'),
      icon: Trash2,
      danger: true,
      onClick: () => setConfirmDelete(id),
    },
  ];

  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?? panel.current?.querySelector<HTMLButtonElement>('button'))?.focus();
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [open]);

  const selectFilter = (key: ConvFilter) => {
    setActiveFolder(null);
    if (key === 'unread' && activeRid) {
      const active = subscriptions[activeRid];
      retainUnread(active && (active.unread > 0 || active.alert) ? activeRid : null);
    }
    setFilter(key);
    close();
  };

  const openFolder = (folder: string) => {
    setActiveFolder(folder);
    if (open) close();
  };

  return (
    <>
      <div className="chat-directory-head">
        <div ref={root} className="mr-auto min-w-0">
          <button
            type="button"
            ref={trigger}
            className="chat-filter-trigger"
            aria-label={`${t('chat.groupFilter.title')} · ${title}`}
            title={t('chat.groupFilter.title')}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onKeyDown={e => {
              if (e.key === 'ArrowDown' && !e.altKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                setOpen(true);
              }
            }}
            onClick={() => setOpen(value => !value)}
          >
            <span className="truncate">{title}</span>
            <ChevronDown size={14} className="shrink-0 text-ink-3" />
          </button>
          {open && (
            <div role="group" ref={panel} id={id} aria-label={t('chat.groupFilter.title')}
              className="chat-filter-menu"
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                } else moveListFocus(event, 'button');
              }}>
              {FILTERS.map(({ key, labelKey, icon: Icon }) => {
                const active = !activeFolder && key === filter;
                const count = counts[key];
                return (
                  <button type="button" key={key} aria-pressed={active} onClick={() => selectFilter(key)}>
                    <Icon size={15} aria-hidden="true" />
                    <span className="mr-auto truncate">{t(labelKey)}</span>
                    {count > 0 && <span className="tabular-nums text-ink-3">{count > 99 ? '99+' : count}</span>}
                    {active && <Check size={14} aria-hidden="true" />}
                  </button>
                );
              })}
              <div className="my-1 h-px bg-line" />
              {collapsed && folders.map(folder => (
                <button type="button" key={folder.id} aria-pressed={activeFolder === folder.id}
                  onClick={() => openFolder(folder.id)}>
                  <FolderIcon size={15} />
                  <span className="mr-auto truncate">{folder.name}</span>
                  {activeFolder === folder.id && <Check size={14} />}
                </button>
              ))}
              <button type="button" onClick={() => { close(); setDialog({ mode: 'create' }); }}>
                <FolderPlus size={15} />
                {t('chat.groupFilter.newFolder')}
              </button>
            </div>
          )}
        </div>
        {children}
      </div>

      {folders.length > 0 && (
        <section className="chat-folders" aria-label={t('chat.groupFilter.myFolders')}>
          <button type="button" onClick={onCollapse} aria-expanded={!collapsed}
            onDragEnter={event => {
              if (collapsed && event.dataTransfer.types.includes('text/rcx-rid')) onCollapse();
            }}
            className="flex w-full items-center rounded-lg text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
            title={t(collapsed ? 'chat.groupFilter.expand' : 'chat.groupFilter.collapse')}
            aria-label={t(collapsed ? 'chat.groupFilter.expand' : 'chat.groupFilter.collapse')}>
            <span className={collapsed ? 'w-12 min-h-0 overflow-x-hidden p-2' : 'w-8 p-2'}>
              <ChevronRight size={14} className={collapsed ? '' : 'rotate-90'} />
            </span>
            <span className={collapsed ? '-ml-4 truncate' : 'truncate'}>{t('chat.groupFilter.myFolders')}</span>
            <span className="ml-auto mr-2 tabular-nums">{folders.length}</span>
          </button>
          {!collapsed && (
            <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
              onKeyDown={event => moveListFocus(event, 'button[data-folder]')}>
              {folders.map(folder => {
                const manage = (el: HTMLElement) => {
                  const bounds = el.getBoundingClientRect();
                  setMenu({ x: bounds.left + 8, y: bounds.bottom, id: folder.id });
                };
                return (
                  <div key={folder.id} className="chat-folder-row"
                    onDragOver={event => {
                      if (!event.dataTransfer.types.includes('text/rcx-rid')) return;
                      event.preventDefault();
                      setDragOver(folder.id);
                    }}
                    onDragLeave={() => setDragOver(null)}
                    onDrop={event => {
                      event.preventDefault();
                      setDragOver(null);
                      const rid = event.dataTransfer.getData('text/rcx-rid');
                      if (rid) addRoom(folder.id, rid);
                    }}
                  >
                    <button type="button" data-folder aria-pressed={activeFolder === folder.id}
                      title={t('chat.groupFilter.folderTooltip')}
                      className={dragOver === folder.id ? 'ring-2 ring-primary ring-inset' : ''}
                      onClick={() => openFolder(folder.id)}
                      onContextMenu={event => {
                        event.preventDefault();
                        setMenu({ x: event.clientX, y: event.clientY, id: folder.id });
                      }}>
                      <FolderIcon size={15} />
                      <span className="mr-auto truncate">{folder.name}</span>
                      {!!folder.rules?.length && <Wand2 size={13} />}
                      <span className="text-xs tabular-nums text-ink-3">{folderCounts[folder.id]}</span>
                    </button>
                    <button type="button" aria-label={t('chat.groupFilter.folderAriaLabel', {name: folder.name})}
                      className="chat-icon-btn" aria-expanded={menu?.id === folder.id}
                      onClick={event => manage(event.currentTarget)}>
                      <MoreHorizontal size={15} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {dialog && (
        <FolderDialog
          title={dialog.mode === 'create' ? t('chat.groupFilter.newFolder') : t('chat.groupFilter.renameFolder')}
          initial={dialog.mode === 'rename' ? folders.find((f) => f.id === dialog.id)?.name : ''}
          onSubmit={(name) => {
            if (dialog.mode === 'create') {
              const id = create(name);
              setActiveFolder(id);
            } else if (dialog.id) {
              rename(dialog.id, name);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={folderMenuItems(menu.id)}
          onClose={() => setMenu(null)}
        />
      )}
      {rulesFor && folders.find((f) => f.id === rulesFor) && (
        <FolderRulesDialog
          folder={folders.find((f) => f.id === rulesFor)!}
          onClose={() => setRulesFor(null)}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title={t('chat.groupFilter.deleteFolder')}
          message={t('chat.groupFilter.deleteConfirm', {
            name: folders.find((f) => f.id === confirmDelete)?.name ?? '',
          })}
          confirmLabel={t('common.delete')}
          onConfirm={() => {
            remove(confirmDelete);
            if (activeFolder === confirmDelete) setActiveFolder(null);
            toast.success(t('chat.groupFilter.deletedToast'));
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  );
}
