import { useEffect, useMemo, useRef, useState } from 'react';
import { tsMs, type RcRoom, type RcUser } from '@rcx/rc-client';
import { ArrowLeft, Hash, Lock, MessageCircle, Tag, Users, UsersRound } from 'lucide-react';
import { rest } from '../lib/client';
import { personName, useAliases } from '../stores/aliases';
import { useChat } from '../stores/chat';
import { useUI } from '../stores/ui';
import { useAuth } from '../stores/auth';
import { toast } from '../stores/toast';
import { pinyinMatch, pinyinScore, usePinyinReady } from '../lib/pinyin';
import { collectUserDirectory } from '../lib/userDirectory';
import { settleScopedResult } from '../lib/scopedResult';
import ProductivityFilter from '../components/ProductivityFilter';
import AliasDialog from '../components/AliasDialog';
import Avatar from '../components/Avatar';
import UserCard, { type UserCardTarget } from '../components/UserCard';
import { SkeletonList } from '../components/Skeleton';
import { useI18n, useT, type MessageKey } from '../i18n';

type Tab = 'members' | 'groups';

const TABS: { key: Tab; labelKey: MessageKey; icon: typeof Users }[] = [
  { key: 'members', labelKey: 'pages.contacts.tab.members', icon: Users },
  { key: 'groups', labelKey: 'pages.contacts.tab.groups', icon: UsersRound },
];

/** 成员列表（directory 分页 + 搜索） */
function MembersTab({ onOpenCard }: { onOpenCard: (u: UserCardTarget) => void }) {
  const { t, tp } = useI18n();
  const startDM = useChat((s) => s.startDM);
  const setModule = useUI((s) => s.setModule);
  const seedUserStatus = useChat((s) => s.seedUserStatus);
  const userStatus = useChat((s) => s.userStatus);
  const me = useAuth((s) => s.user?.username);
  const [keyword, setKeyword] = useState('');
  const [roster, setRoster] = useState<RcUser[]>([]);
  const [remoteResult, setRemoteResult] = useState<{ query: string; users: RcUser[] }>({
    query: '',
    users: [],
  });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [aliasFor, setAliasFor] = useState<RcUser | null>(null);
  const setUserAlias = useAliases((s) => s.setUserAlias);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 拼音检索只能在本地做（服务端不认 zhangsan/zs），所以在安全上限内分页加载花名册。
  // 超出上限的人仍可尝试按准确姓名或用户名走服务端搜索。
  useEffect(() => {
    let cancelled = false;
    const PAGE = 100;
    (async () => {
      try {
        const first = await rest.searchUsers('', PAGE, 0);
        if (cancelled) return;
        setTotal(Math.max(first.users.length, Number.isFinite(first.total) ? first.total : 0));
        setError(null);
        setWarning(null);
        const acc = new Map(first.users.map((user) => [user._id, user]));
        setRoster([...acc.values()]);
        seedUserStatus(first.users);
        setLoading(false);
        const result = await collectUserDirectory(
          first,
          (offset) => rest.searchUsers('', PAGE, offset),
          { pageSize: PAGE, isCurrent: () => !cancelled },
        );
        if (cancelled) return;
        setTotal(result.total);
        setWarning(result.warning ?? null);
        setRoster(result.users);
        seedUserStatus(result.users);
      } catch (err: unknown) {
        if (cancelled) return;
        setRoster([]);
        setTotal(0);
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 关键词走服务端（能翻出首屏之外的人），与本地拼音结果合并
  useEffect(() => {
    let current = true;
    if (timer.current) clearTimeout(timer.current);
    const q = keyword.trim();
    if (!q) {
      setRemoteResult({ query: '', users: [] });
      return;
    }
    timer.current = setTimeout(() => {
      void settleScopedResult(
        () => rest.searchUsers(q, 50),
        {
          success: ({ users }) => {
            setRemoteResult({ query: q, users });
            seedUserStatus(users);
          },
          error: () => setRemoteResult({ query: q, users: [] }),
        },
        () => current,
      );
    }, 300);
    return () => {
      current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [keyword]);

  const pinyinReady = usePinyinReady();
  const aliases = useAliases((s) => s.aliases);
  const nameFormat = useAliases((s) => s.nameFormat);
  const remote = remoteResult.query === keyword.trim() ? remoteResult.users : [];
  const users = useMemo(() => {
    if (!keyword.trim()) return roster;
    const merged = new Map<string, RcUser>();
    for (const u of roster) {
      // 备注名也参与匹配，否则起了备注反而搜不到人
      if (pinyinMatch(keyword, aliases[`u:${u.username}`], u.name, u.username)) {
        merged.set(u._id, u);
      }
    }
    for (const u of remote) merged.set(u._id, u);
    return [...merged.values()].sort(
      (a, b) =>
        pinyinScore(keyword, aliases[`u:${a.username}`] || a.name || a.username) -
        pinyinScore(keyword, aliases[`u:${b.username}`] || b.name || b.username),
    );
  }, [roster, remote, keyword, aliases, pinyinReady]);

  const doDM = async (username: string) => {
    if (busy) return;
    setBusy(username);
    try {
      await startDM(username);
      setModule('messages');
    } catch (err) {
      toast.error(err, t('pages.contacts.startDmFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="organizer-toolbar">
        <ProductivityFilter
          value={keyword}
          onChange={setKeyword}
          label={t('pages.contacts.searchMembersPlaceholder')}
        />
        <span role="status" className="text-xs tabular-nums text-ink-3">
          {keyword ? (
            tp(users.length, 'pages.contacts.foundMembersOne', 'pages.contacts.foundMembersOther')
          ) : (
            <>
              {tp(total, 'pages.contacts.totalMembersOne', 'pages.contacts.totalMembersOther')}
              {total > users.length && (
                <span className="ml-1 text-warning">
                  {t('pages.contacts.partialRosterHint', { count: users.length })}
                </span>
              )}
            </>
          )}
        </span>
      </div>
      <div className="organizer-list">
        {loading && <SkeletonList rows={6} avatar={36} />}
        {!loading && warning && (
          <div className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning">
            {warning}
          </div>
        )}
        {!loading && error && (
          <div className="px-6 py-10 text-center">
            <div className="text-sm text-danger">{t('pages.contacts.loadMembersFailed')}</div>
            <div className="mx-auto mt-2 max-w-lg text-xs leading-relaxed break-words text-ink-3">
              {error}
            </div>
            <div className="mt-3 text-xs text-ink-3">
              {t('pages.contacts.loadMembersPermissionHint')}
            </div>
          </div>
        )}
        {!loading &&
          !error &&
          users.map((u) => {
            const alias = aliases[`u:${u.username}`];
            const real = u.name || u.username;
            const shownName = personName(aliases, u.username, real, nameFormat);
            return (
              <div
                key={u._id}
                className="organizer-row flex items-center gap-3 [contain-intrinsic-size:auto_57px] [content-visibility:auto]"
              >
                <button
                  data-list-entry
                  onClick={() => onOpenCard(u)}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2.5 text-left"
                >
                  <Avatar
                    name={shownName}
                    username={u.username}
                    size={36}
                    status={userStatus[u.username] ?? u.status}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink">
                      {shownName}
                      {u.username === me && <span className="ml-1 text-xs text-ink-3">{t('pages.contacts.meTag')}</span>}
                    </div>
                    <div className="truncate text-xs text-ink-3">
                      @{u.username}
                    </div>
                  </div>
                </button>
                {u.username !== me && (
                  <div className="organizer-row-tools flex shrink-0 items-center gap-1">
                    <button
                      onClick={() => setAliasFor(u)}
                      className="organizer-link"
                      title={alias ? t('pages.contacts.currentAliasTitle', { alias }) : t('pages.contacts.setAliasTitle')}
                    >
                      <Tag size={14} />
                      {t(alias ? 'pages.contacts.editAlias' : 'pages.contacts.addAlias')}
                    </button>
                    <button
                      onClick={() => void doDM(u.username)}
                      disabled={busy !== null}
                      className="organizer-link"
                    >
                      <MessageCircle size={14} />
                      {t(busy === u.username ? 'pages.contacts.opening' : 'pages.contacts.sendMessage')}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        {!loading && !error && users.length === 0 && (
          <div className="organizer-empty">
            <Users size={32} strokeWidth={1.5} />
            <p>{t(keyword.trim() === remoteResult.query ? 'pages.contacts.noMatchingMembers' : 'common.loading')}</p>
          </div>
        )}
      </div>
      {aliasFor && (
        <AliasDialog
          title={t('pages.contacts.aliasDialogTitle')}
          originalName={aliasFor.name || aliasFor.username}
          current={aliases[`u:${aliasFor.username}`]}
          onSubmit={(alias) => setUserAlias(aliasFor.username, alias)}
          onClose={() => setAliasFor(null)}
        />
      )}
    </>
  );
}

/** 我的群组（来自订阅） */
function GroupsTab() {
  const { t, tp } = useI18n();
  const subscriptions = useChat((s) => s.subscriptions);
  const rooms = useChat((s) => s.rooms);
  const openRoom = useChat((s) => s.openRoom);
  const setModule = useUI((s) => s.setModule);
  const [keyword, setKeyword] = useState('');

  const pinyinReady = usePinyinReady();
  const groups = useMemo(() => {
    const list = Object.values(subscriptions)
      .filter((s) => s.t === 'c' || s.t === 'p')
      .map((s) => ({
        sub: s,
        room: rooms[s.rid] as RcRoom | undefined,
        name: s.fname || s.name,
      }));
    const filtered = keyword ? list.filter((g) => pinyinMatch(keyword, g.name)) : list;
    return filtered.sort((a, b) =>
      keyword
        ? pinyinScore(keyword, a.name) - pinyinScore(keyword, b.name)
        : tsMs(b.room?.lm) - tsMs(a.room?.lm),
    );
  }, [subscriptions, rooms, keyword, pinyinReady]);

  const open = (rid: string) => {
    void openRoom(rid);
    setModule('messages');
  };

  return (
    <>
      <div className="organizer-toolbar">
        <ProductivityFilter
          value={keyword}
          onChange={setKeyword}
          label={t('pages.contacts.searchGroupsPlaceholder')}
        />
        <span role="status" className="text-xs tabular-nums text-ink-3">
          {tp(groups.length, 'pages.contacts.totalGroupsOne', 'pages.contacts.totalGroupsOther')}
        </span>
      </div>
      <div className="organizer-list">
        {groups.map(({ sub, room, name }) => (
          <button
            key={sub.rid}
            data-list-entry
            onClick={() => open(sub.rid)}
            className="organizer-row flex items-center gap-3 py-2.5 text-left"
          >
            <Avatar name={name} size={36} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 truncate text-sm font-medium text-ink">
                {sub.t === 'p' ? (
                  <Lock size={12} className="shrink-0 text-ink-3" />
                ) : (
                  <Hash size={12} className="shrink-0 text-ink-3" />
                )}
                <span className="truncate">{name}</span>
              </div>
              <div className="truncate text-xs text-ink-3">
                {room?.usersCount
                  ? tp(room.usersCount, 'pages.contacts.groupMembersOne', 'pages.contacts.groupMembersOther')
                  : t(sub.t === 'p' ? 'pages.contacts.privateGroup' : 'pages.contacts.publicChannel')}
              </div>
            </div>
          </button>
        ))}
        {groups.length === 0 && (
          <div className="organizer-empty">
            <UsersRound size={32} strokeWidth={1.5} />
            <p>{t(keyword ? 'nav.search.noResults' : 'pages.contacts.emptyGroups')}</p>
          </div>
        )}
      </div>
    </>
  );
}

/** 通讯录模块：成员 / 我的群组 */
export default function ContactsPage() {
  const t = useT();
  const [tab, setTab] = useState<Tab>('members');
  const localMode = useAuth((s) => s.localMode);
  const exitLocalMode = useAuth((s) => s.exitLocalMode);
  const [card, setCard] = useState<UserCardTarget | null>(null);

  return (
    <main className="organizer-page organizer-contacts">
      <header className="organizer-heading">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => useUI.getState().setModule('messages')}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
          >
            <ArrowLeft size={14} />
            <span>{t('nav.module.messages')}</span>
          </button>
          <h1>{t('pages.contacts.title')}</h1>
        </div>
        {!localMode && (
          <div className="organizer-switch ml-auto" role="group" aria-label={t('pages.contacts.title')}>
            {TABS.map(({ key, labelKey, icon: Icon }) => (
              <button
                key={key}
                aria-pressed={tab === key}
                onClick={() => setTab(key)}
              >
                <Icon size={15} aria-hidden="true" />
                {t(labelKey)}
              </button>
            ))}
          </div>
        )}
      </header>
      {localMode ? (
        <div className="organizer-empty">
          <Users size={32} strokeWidth={1.5} />
          <h2>{t('pages.contacts.localModeTitle')}</h2>
          <p>{t('pages.contacts.localModeHint')}</p>
          <button
            type="button"
            onClick={() => void exitLocalMode()}
            className="organizer-action mt-2"
          >
            {t('pages.contacts.connectRocketChat')}
          </button>
        </div>
      ) : tab === 'members' ? <MembersTab onOpenCard={setCard} /> : <GroupsTab />}
      {card && <UserCard user={card} onClose={() => setCard(null)} />}
    </main>
  );
}
