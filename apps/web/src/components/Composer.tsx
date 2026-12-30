import {
  useEffect,
  type ComponentType,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import type { RcUser } from '@rcx/rc-client';
import { ArrowUp, AtSign, BarChart3, Bot, CircleHelp, Image, Network, Paperclip, Plus, Reply, Slash, Smile, Sticker, X } from 'lucide-react';
import { stripQuotePrefix, useChat } from '../stores/chat';
import { getServerBase, isTauri, rest } from '../lib/client';
import { openDesktopDialog } from '../platform/desktopDialog';
import { toast } from '../stores/toast';
import { personName, useAliases } from '../stores/aliases';
import { useAuth } from '../stores/auth';
import { usePrefs } from '../stores/prefs';
import { useCommandUi } from '../stores/commandUi';
import { useUI } from '../stores/ui';
import { pinyinMatch, pinyinScore, usePinyinReady } from '../lib/pinyin';
import { applyScopedResult, settleScopedResult } from '../lib/scopedResult';
import {
  commandDesc,
  commandParams,
  filterCommands,
  slashPrefix,
} from '../lib/slash';
import { composerCommands, dispatchInput } from '../kernel/dispatch';
import { useKernelContributions } from '../kernel/registry';
import EmojiPicker from './EmojiPicker';
import ContextMenu from './ContextMenu';
import Avatar from './Avatar';
import { shouldInsertNewline, shouldSendMessage } from '../lib/sendKeys';
import {
  canMentionInRoom,
  insertMentionAtCursor,
  mentionQueryAtCursor,
  shouldSearchMentionDirectory,
} from '../lib/mentions';
import { stripAgentSessionMarker } from '../agent/card';
import UploadConfirm from './UploadConfirm';
import type { StickerEntry } from '../lib/stickerManifest';
import {
  builtinStickerServerEmojiAlias,
  classifyServerEmojiCreateError,
  pickComposerStickerWithServerCompat,
  sendBuiltinStickerWithServerCompat,
} from '../lib/stickerServerCompat';
import { matchSharedAiMention, resolveSharedAiMentionTarget } from '../lib/aiMention';
import { runtimeFeatures } from '../lib/runtimeMode';
import { useSharedAgent } from '../stores/sharedAgent';
import { useRoomAiParticipants } from '../stores/roomAiParticipants';
import { loadUserSearchRoster } from '../lib/userSearch';
import { useT } from '../i18n';

// 现代 Chromium（含 Tauri 的 WebView2）用 CSS field-sizing 原生自适应高度，
// 就不必每次输入用 JS 重置 height='auto' 再量——那个每键强制回流在中文输入法
// 逐字合成时会让输入框肉眼可见地抖一下（issue #15）。不支持时才回退 JS。
const SUPPORTS_FIELD_SIZING =
  typeof CSS !== 'undefined' && !!CSS.supports?.('field-sizing', 'content');

type StickerPickerProps = {
  onPick: (sticker: StickerEntry) => void;
  onClose: () => void;
  className?: string;
};

type MentionCandidate = {
  username: string;
  name?: string;
  isRemote?: boolean;
  kind: 'agent' | 'broadcast' | 'user';
  agentStatus?: 'active' | 'interrupted';
};

export default function Composer() {
  const t = useT();
  const activeRid = useChat((s) => s.activeRid);
  const myId = useAuth((s) => s.user?._id);
  const roomType = useChat((s) => (s.activeRid ? s.subscriptions[s.activeRid]?.t : undefined));
  const canMention = canMentionInRoom(roomType);
  const sharedAiStatus = useSharedAgent((s) => {
    if (!activeRid || !runtimeFeatures().sharedAgent) return null;
    return resolveSharedAiMentionTarget(activeRid, undefined, s.sessions, s.remoteCards)?.status ?? null;
  });
  const roomAiParticipant = useRoomAiParticipants((s) => {
    if (!activeRid) return undefined;
    const entry = s.participants[activeRid];
    return entry?.enabled ? entry : undefined;
  });
  const send = useChat((s) => s.send);
  const loadMembers = useChat((s) => s.loadMembers);
  const inviteMembers = useChat((s) => s.inviteMembers);
  const requestUpload = useChat((s) => s.requestUpload);
  const uploadNativeFiles = useChat((s) => s.uploadNativeFiles);
  const prepareP2p = useChat((s) => s.prepareP2p);
  const sendP2pFiles = useChat((s) => s.sendP2pFiles);
  const uploading = useChat((s) => s.uploading);
  const setDraft = useChat((s) => s.setDraft);
  const replyTo = useChat((s) => s.replyTo);
  const setReplyTo = useChat((s) => s.setReplyTo);
  const emitTyping = useChat((s) => s.emitTyping);
  // 'alternative' = Ctrl+Enter 发送、Enter 换行
  const sendOnEnter = usePrefs((s) => s.prefs.sendOnEnter);
  const prefsLoaded = usePrefs((s) => s.loaded);

  const runSlash = useChat((s) => s.runSlash);
  const serverSlashCommands = useChat((s) => s.slashCommands);
  const localSlashCommands = useKernelContributions('composer.command');
  const slashCommands = useMemo(
    () =>
      composerCommands(serverSlashCommands).map((cmd) => {
        if (cmd.command === 'summary') return { ...cmd, description: t('chat.command.summaryDesc') };
        if (cmd.command === 'ai') return { ...cmd, description: t('chat.command.aiDesc'), params: t('chat.command.aiParams') };
        return cmd;
      }),
    [localSlashCommands, serverSlashCommands, t],
  );
  const [text, setText] = useState('');
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraft = useRef<string | null>(null);
  const [tools, setTools] = useState<{ x: number; y: number } | null>(null);
  const [picker, setPicker] = useState(false);
  const [stickerPicker, setStickerPicker] = useState(false);
  const [StickerPickerComponent, setStickerPickerComponent] = useState<ComponentType<StickerPickerProps> | null>(null);
  const stickerPickerLoaderRef = useRef<Promise<ComponentType<StickerPickerProps>> | null>(null);
  const [members, setMembers] = useState<RcUser[]>([]);
  const [mentionRoster, setMentionRoster] = useState<RcUser[]>([]);
  // 目录里搜到的群外用户（@ 群外的人用，防抖搜索）
  const [remoteResult, setRemoteResult] = useState<{
    rid: string | null;
    query: string;
    users: RcUser[];
  }>({ rid: null, query: '', users: [] });
  const mentionSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // @ 了群外的人：记下来，发送前邀请入群（否则 RC 不会给非成员发 @ 提醒）
  const [pendingInvites, setPendingInvites] = useState<RcUser[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  /** 光标停在命令名上时的前缀（'' 表示刚打了个 /）；null 表示不在命令补全状态 */
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const mentionListRef = useRef<HTMLDivElement>(null);
  const slashListRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (replyTo) textareaRef.current?.focus();
  }, [replyTo]);

  // 切换会话时恢复该会话草稿并预取成员（供 @ 补全）
  useEffect(() => {
    const rid = activeRid;
    setText(rid ? (useChat.getState().drafts[rid] ?? '') : '');
    setMentionQuery(null);
    setSlashQuery(null);
    setTools(null);
    setPicker(false);
    setStickerPicker(false);
    setPendingInvites([]); // 待邀请名单跟着会话走，切走就清
    setMembers(rid ? (useChat.getState().members[rid] ?? []) : []);
    textareaRef.current?.focus();
    if (rid) {
      void applyScopedResult(
        () => loadMembers(rid),
        setMembers,
        () => useChat.getState().activeRid === rid,
      );
    }
  }, [activeRid, loadMembers]);

  // Flush pending input before a fast room switch or a return to the list.
  useEffect(() => {
    const owner = useAuth.getState().user?._id;
    const server = getServerBase();
    return () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (pendingDraft.current !== null && activeRid && owner === useAuth.getState().user?._id && server === getServerBase()) {
        setDraft(activeRid, pendingDraft.current);
      }
      pendingDraft.current = null;
    };
  }, [activeRid, setDraft]);

  // 草稿防抖保存
  const persistDraft = (value: string) => {
    if (!activeRid) return;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    const rid = activeRid;
    pendingDraft.current = value.trim() ? value : '';
    draftTimer.current = setTimeout(() => {
      if (pendingDraft.current !== null) setDraft(rid, pendingDraft.current);
      pendingDraft.current = null;
    }, 300);
  };

  const pinyinReady = usePinyinReady();
  const aliases = useAliases((s) => s.aliases);
  const nameFormat = useAliases((s) => s.nameFormat);

  // @ 群外的人：输入 @关键词 时防抖搜全局目录，把不在群里的人也拉进候选
  useEffect(() => {
    let current = true;
    const rid = activeRid;
    const q = mentionQuery?.trim() ?? '';
    if (!shouldSearchMentionDirectory(mentionQuery, roomType)) {
      setRemoteResult({ rid, query: '', users: [] });
      return;
    }
    if (mentionSearchTimer.current) clearTimeout(mentionSearchTimer.current);
    mentionSearchTimer.current = setTimeout(() => {
      void settleScopedResult(
        () => rest.searchUsers(q, 20),
        {
          success: ({ users }) => setRemoteResult({ rid, query: q, users }),
          error: () => setRemoteResult({ rid, query: q, users: [] }),
        },
        () => current && useChat.getState().activeRid === rid,
      );
    }, 250);
    return () => {
      current = false;
      if (mentionSearchTimer.current) clearTimeout(mentionSearchTimer.current);
    };
  }, [activeRid, mentionQuery, roomType]);

  // 私聊也允许引用会话外的人；本地花名册补上服务端不认识的拼音查询。
  useEffect(() => {
    const q = mentionQuery?.trim() ?? '';
    if (!q || roomType !== 'd') return;
    let current = true;
    void loadUserSearchRoster(
      (offset) => rest.searchUsers('', 100, offset),
      {
        cacheKey: `${getServerBase()}\0${myId ?? ''}`,
        isCurrent: () => current,
        onFirstPage: (users) => setMentionRoster(users),
      },
    )
      .then((result) => {
        if (current) setMentionRoster(result.users);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [mentionQuery, myId, roomType]);

  const remoteUsers =
    remoteResult.rid === activeRid && remoteResult.query === mentionQuery?.trim()
      ? remoteResult.users
      : [];

  const candidates = useMemo(() => {
    if (!canMention || mentionQuery === null) return [];
    const q = mentionQuery.trim();
    const roundtableAgentCandidates: MentionCandidate[] =
      sharedAiStatus || !roomAiParticipant?.enabled || roomAiParticipant.mode !== 'roundtable'
        ? []
        : [
            ...(roomAiParticipant.seats ?? [])
              .filter((seat) => seat.enabled)
              .filter((seat) => pinyinMatch(q, seat.roleTitle, seat.agentName))
              .map((seat) => ({
                username: seat.roleTitle,
                name: seat.agentName,
                kind: 'agent' as const,
                agentStatus: 'active' as const,
              })),
            ...(pinyinMatch(q, t('chat.aiParticipant.roundtableAllAlias'), 'roundtable')
              ? [{
                  username: t('chat.aiParticipant.roundtableAllAlias'),
                  name: t('chat.aiParticipant.composerRoundtableDesc'),
                  kind: 'agent' as const,
                  agentStatus: 'active' as const,
                }]
              : []),
          ];
    const agent: MentionCandidate[] = sharedAiStatus && matchSharedAiMention(q)
      ? [{ username: 'ai', name: t('chat.area.aiHosting'), kind: 'agent', agentStatus: sharedAiStatus }]
      : roomAiParticipant && matchSharedAiMention(q)
        ? [
            ...roundtableAgentCandidates,
            {
              username: 'ai',
              name: t('chat.aiParticipant.composerMentionDesc', { name: roomAiParticipant.agentName }),
              kind: 'agent',
              agentStatus: 'active',
            },
          ]
        : roundtableAgentCandidates;
    const base: MentionCandidate[] = [
      // 一对一私聊没有“通知所有人/在线成员”的语境，DM 候选里不出现广播项（issue #353）
      ...(roomType === 'd'
        ? []
        : [
            { username: 'all', name: t('chat.composer.notifyAll'), kind: 'broadcast' as const },
            { username: 'here', name: t('chat.composer.notifyHere'), kind: 'broadcast' as const },
          ]),
      ...members
        .filter((member) => agent.length === 0 || member.username !== 'ai')
        .map((member) => ({ ...member, kind: 'user' as const })),
    ];
    // 支持拼音（zhangsan / zs → 张三）与备注名（给谁起了备注就按备注找谁）
    const label = (u: { username: string; name?: string }) =>
      personName(aliases, u.username, u.name || u.username, nameFormat);
    const local = base
      .filter((u) => pinyinMatch(q, aliases[`u:${u.username}`], u.name, u.username))
      .sort((a, b) => pinyinScore(q, label(a)) - pinyinScore(q, label(b)));
    // 群外用户：目录搜到的、不在群成员里的，标 isRemote 拼在本地结果后面
    const memberNames = new Set([...agent, ...base].map((u) => u.username));
    const directoryUsers = [...new Map(
      [...mentionRoster, ...remoteUsers].map((user) => [user.username, user]),
    ).values()];
    const remoteUsernames = new Set(remoteUsers.map((user) => user.username));
    const remote = directoryUsers
      // 服务端搜索结果已经按当前关键词匹配；本地花名册才需要补做拼音过滤。
      .filter((u) => remoteUsernames.has(u.username) || pinyinMatch(q, aliases[`u:${u.username}`], u.name, u.username))
      .filter((u) => u.username && !memberNames.has(u.username))
      .map((u) => ({ username: u.username, name: u.name, isRemote: true, kind: 'user' as const }));
    return [...agent, ...local, ...remote]
      .sort((a, b) => pinyinScore(q, label(a)) - pinyinScore(q, label(b)))
      .slice(0, 8);
    // pinyinReady：字典异步加载完成后要重算一次候选
  }, [canMention, mentionQuery, roomType, members, mentionRoster, aliases, nameFormat, pinyinReady, remoteUsers, sharedAiStatus, t]);

  const slashCandidates = useMemo(
    () => (slashQuery === null ? [] : filterCommands(slashCommands, slashQuery)),
    [slashQuery, slashCommands],
  );

  // 命令帮助对话框「点击插入」播种的命令文本（nonce 变化即消费一次）
  const composerSeed = useUI((s) => s.composerSeed);
  useEffect(() => {
    if (!composerSeed) return;
    const value = composerSeed.text;
    let nextLength = value.length;
    setText((prev) => {
      if (composerSeed.mode === 'append') {
        const next = prev.trim() ? `${prev.trimEnd()}\n\n${value}` : value;
        nextLength = next.length;
        return next;
      }
      const ok = !prev.trim() || /^\/[\w-]*$/.test(prev.trim());
      if (ok) return value;
      nextLength = prev.length;
      return prev;
    });
    if (activeRid && composerSeed.mode === 'append') {
      const current = useChat.getState().drafts[activeRid] ?? '';
      persistDraft(current.trim() ? `${current.trimEnd()}\n\n${value}` : value);
    }
    setSlashQuery(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(nextLength, nextLength);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerSeed?.nonce]);

  /**
   * 参数区提示：光标离开命令名后，把「这条命令要什么参数」常驻显示在输入框下方。
   * 之前只有命令名补全，参数全靠背 —— /invite-all-from 这类谁记得住。
   */
  const paramHint = useMemo(() => {
    const firstLine = text.split('\n')[0];
    const m = /^\/([a-zA-Z0-9_-]+)(?:\s([\s\S]*))?$/.exec(firstLine);
    if (!m) return null;
    const info = slashCommands.find((c) => c.command.toLowerCase() === m[1].toLowerCase());
    if (!info) return null;
    return { desc: commandDesc(info), params: commandParams(info), hasArgs: !!m[2] };
  }, [text, slashCommands]);

  // 面板会滚动，选中项必须跟着滚进可视区，否则按方向键翻到第 9 条以后就看不见高亮了
  useEffect(() => {
    const list = slashListRef.current;
    if (!list) return;
    list
      .querySelector(`[data-slash-index="${slashIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [slashIndex, slashQuery]);

  useEffect(() => {
    mentionListRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [mentionIndex, mentionQuery, candidates.length]);

  const refreshMention = (value: string, cursor: number) => {
    setMentionQuery(mentionQueryAtCursor(value, cursor, roomType));
    setMentionIndex(0);
    setSlashQuery(slashPrefix(value.slice(0, cursor)));
    setSlashIndex(0);
  };

  /**
   * 把光标所在的命令名补全，**只替换命令那一段**。
   *
   * 之前是 `setText('/' + command + ' ')` —— 整个输入框被换掉。写好 `hello` 之后把光标
   * 挪到行首打个 `/`，弹出补全一回车，`hello` 就没了。参数也一样：`/kic @张三` 回头补全
   * 命令名，`@张三` 被吞掉。补全只该动它该动的那几个字符。
   */
  const insertCommand = (command: string) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const head = `/${command} `;
    const next = head + text.slice(cursor);
    setText(next);
    persistDraft(next); // 补全插入的内容也要进草稿，否则切会话就丢（P2-g）
    setSlashQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      // 光标停在命令后面（接着打参数），不是整段文本的末尾
      el?.setSelectionRange(head.length, head.length);
    });
  };

  /** 按实际内容高度自适应（数换行符算不出自动换行的长文本） */
  const autoResize = () => {
    // 浏览器原生 field-sizing 已处理，JS 不再插手（避免每键回流抖动）
    if (SUPPORTS_FIELD_SIZING) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    persistDraft(e.target.value);
    emitTyping();
    refreshMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
    // 高度自适应交给 useEffect([text]) 统一做，这里不再重复调（原本每键跑两遍回流）
  };

  // 文本被外部改变（发送清空、切换会话恢复草稿）时同步高度
  useEffect(autoResize, [text, activeRid]);

  // 粘贴图片/文件 → 发送确认弹窗（飞书交互）
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      requestUpload(files, text);
    }
  };

  const insertMention = (candidate: MentionCandidate) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const inserted = insertMentionAtCursor(text, cursor, candidate.username);
    setText(inserted.value);
    persistDraft(inserted.value); // 同上（P2-g）
    // @ 的是群外的人 → 记下来，发送前拉进群（这样 TA 才收得到 @ 提醒）。
    // DM 拉不了人（对 t='d' 邀请会另建新会话），只插入提及文本，不记待邀请
    const remote = candidate.isRemote && roomType !== 'd'
      ? remoteUsers.find((u) => u.username === candidate.username)
      : undefined;
    if (remote && !members.some((m) => m.username === candidate.username)) {
      setPendingInvites((prev) =>
        prev.some((u) => u.username === candidate.username) ? prev : [...prev, remote],
      );
    }
    setMentionQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(inserted.cursor, inserted.cursor);
    });
  };

  const insertEmoji = (char: string) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const next = text.slice(0, cursor) + char + text.slice(cursor);
    setText(next);
    persistDraft(next); // 同上（P2-g）
    setPicker(false);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(cursor + char.length, cursor + char.length);
    });
  };

  const ensureStickerPicker = async (): Promise<ComponentType<StickerPickerProps>> => {
    if (StickerPickerComponent) return StickerPickerComponent;
    if (!stickerPickerLoaderRef.current) {
      stickerPickerLoaderRef.current = import('./StickerPicker').then((mod) => mod.default);
    }
    const component = await stickerPickerLoaderRef.current;
    setStickerPickerComponent(() => component);
    return component;
  };

  const pickSticker = async (sticker: StickerEntry) => {
    try {
      const { fetchStickerFile } = await import('../lib/stickerLoader');
      let filePromise: Promise<File> | null = null;
      const ensureFile = () => {
        filePromise ??= fetchStickerFile(sticker);
        return filePromise;
      };
      await pickComposerStickerWithServerCompat(sticker, text, {
        fetchStickerFile: ensureFile,
        requestUpload: (files, caption) => requestUpload(files, caption),
        sendBuiltinStickerWithServerCompat: async (candidate) => {
          if (!activeRid) {
            requestUpload([await ensureFile()], text);
            return;
          }
          let collision = false;
          await sendBuiltinStickerWithServerCompat(candidate, {
            inspectServerEmoji: async (name) => {
              const emoji = await rest.getCustomEmojiByName(name);
              if (!emoji) return 'missing';
              if (emoji.aliases.includes(builtinStickerServerEmojiAlias(name))) return 'owned';
              collision = true;
              return 'foreign';
            },
            createServerEmoji: async (_candidate, name) => {
              try {
                await rest.createCustomEmoji({
                  name,
                  file: await ensureFile(),
                  fileName: sticker.fileName,
                  aliases: [builtinStickerServerEmojiAlias(name)],
                });
                return 'created';
              } catch (error) {
                const kind = classifyServerEmojiCreateError(error);
                if (kind === 'collision') collision = true;
                if (kind) return kind;
                throw error;
              }
            },
            sendShortcodeMessage: async (shortcode) => {
              const quote = replyTo;
              if (quote) setReplyTo(null);
              await send(shortcode, { rid: activeRid, ...(quote ? { quote } : {}) });
            },
            sendImageAttachmentFallback: async () => {
              requestUpload([await ensureFile()], text);
              toast.info(
                collision
                  ? t('chat.composer.stickerCollisionFallback')
                  : t('chat.composer.stickerPermissionFallback'),
              );
            },
          });
        },
      });
      setStickerPicker(false);
    } catch (err) {
      toast.error(err, t('chat.composer.sendStickerFailed'));
    }
  };

  const clearInput = () => {
    setText('');
    setMentionQuery(null);
    setSlashQuery(null);
    if (activeRid) {
      if (draftTimer.current) clearTimeout(draftTimer.current);
      pendingDraft.current = null;
      setDraft(activeRid, '');
    }
    textareaRef.current?.focus();
  };

  const insertNewline = () => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? start;
    const next = `${text.slice(0, start)}\n${text.slice(end)}`;
    setText(next);
    persistDraft(next);
    setMentionQuery(null);
    setSlashQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + 1, start + 1);
    });
  };

  const doSend = async () => {
    const value = text.trim();
    const rid = activeRid;
    if (!value || !rid) return;

    // 斜杠命令走服务端执行，不能当文本发出去
    const dispatched = await dispatchInput(value, { rid, runSlash, commands: slashCommands });
    if (dispatched.handled) {
      // 认不出的命令 runSlash 会提示并拦下，输入框保留原文让用户改
      if (dispatched.accepted) clearInput();
      else setSlashQuery(null);
      return;
    }

    // @ 了群外的人 → 发送前先把他们拉进群，RC 才会把 @ 提醒送到（非成员收不到提及通知）。
    // 只对群/频道有效；DM 不适用。
    const toInvite =
      roomType && roomType !== 'd'
        ? pendingInvites.filter((u) => value.includes(`@${u.username}`))
        : [];

    const quote = replyTo;
    // 乐观发送：立刻清空输入框，不阻塞下一条（连发不会被吞）
    clearInput();
    setReplyTo(null);
    setPendingInvites([]);

    if (rid && toInvite.length > 0) {
      try {
        // inviteMembers 会邀请 + 清成员缓存 + toast「已添加」；之后 TA 是成员，@ 提醒才发得到
        await inviteMembers(rid, toInvite);
        void applyScopedResult(
          () => loadMembers(rid),
          setMembers,
          () => useChat.getState().activeRid === rid,
        ); // 缓存已清，重拉刷新本地 @ 补全用的成员表
      } catch (err) {
        // 邀请失败：消息照常发，但对方可能收不到提醒，得说一声
        toast.error(err, t('chat.composer.autoInviteFailed'));
      }
    }

    // 失败由消息气泡的红色标记与 toast「重试」承接
    await send(value, { rid, ...(quote ? { quote } : {}) });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法合成中，方向键/回车/Esc 都归 IME 选字用，补全面板一律不拦（P2-f）
    const composing = e.nativeEvent.isComposing;
    const effectiveMode = prefsLoaded ? sendOnEnter : 'normal';
    // Ctrl+/ 打开命令帮助（参数提示条里提到这个快捷键，就一定要能用）
    if (!composing && e.key === '/' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      useCommandUi.getState().open({ kind: 'help' });
      return;
    }
    if (!composing && e.key === 'Enter' && shouldInsertNewline(effectiveMode, e)) {
      e.preventDefault();
      insertNewline();
      return;
    }
    if (!composing && e.key === 'Escape' && (slashQuery !== null || mentionQuery !== null || replyTo)) {
      e.preventDefault();
      e.stopPropagation();
      if (slashQuery !== null || mentionQuery !== null) {
        setSlashQuery(null);
        setMentionQuery(null);
      } else {
        setReplyTo(null);
      }
      return;
    }
    if (!composing && slashQuery !== null && slashCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashCandidates.length) % slashCandidates.length);
        return;
      }
      // Tab 永远是补全。
      // Enter：名字还没打全就先补全（免得 `/kic` 回车换来一句「没有这个命令」）；
      // 已经打全了（`/shrug`）就直接执行，不用多按一次。
      const isTab = e.key === 'Tab';
      const isEnter = e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey;
      if (isTab || isEnter) {
        const typedIsComplete = slashCommands.some(
          (c) => c.command.toLowerCase() === slashQuery.toLowerCase(),
        );
        if (isTab || !typedIsComplete) {
          e.preventDefault();
          insertCommand((slashCandidates[slashIndex] ?? slashCandidates[0]).command);
          return;
        }
        // 打全了：落到下面的发送逻辑，由 doSend 派发成命令
      }
    }
    if (!composing && mentionQuery !== null && candidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % candidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + candidates.length) % candidates.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertMention(candidates[mentionIndex] ?? candidates[0]);
        return;
      }
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    // 发送手势与当前显示的快捷键一致。
    if (shouldSendMessage(effectiveMode, e)) {
      e.preventDefault();
      void doSend();
    }
  };

  const onFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) requestUpload(files, text);
  };

  const chooseNativeFiles = async (imagesOnly: boolean) => {
    const selected = await openDesktopDialog({
      multiple: true,
      title: imagesOnly ? t('chat.composer.selectImages') : t('chat.composer.selectFiles'),
      ...(imagesOnly
        ? {
            filters: [
              {
                name: t('chat.common.imageFilterName'),
                extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'],
              },
            ],
          }
        : {}),
    });
    const paths = selected ? (Array.isArray(selected) ? selected : [selected]) : [];
    if (paths.length > 0 && await uploadNativeFiles(paths, undefined, text)) clearInput();
  };

  const chooseP2pFiles = async () => {
    if (!isTauri || !(await prepareP2p())) return;
    const selected = await openDesktopDialog({
      multiple: true,
      directory: false,
      title: t('chat.composer.selectP2pFiles'),
    });
    const paths = selected ? (Array.isArray(selected) ? selected : [selected]) : [];
    if (paths.length > 0 && await sendP2pFiles(paths)) clearInput();
  };

  const showSlash = slashQuery !== null && slashCandidates.length > 0;
  const showMention = !showSlash && mentionQuery !== null && candidates.length > 0;
  const alternative = prefsLoaded && sendOnEnter === 'alternative';

  return (
    <>
    <div
      className="chat-composer relative shrink-0"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.key !== 'Escape' || (!picker && !stickerPicker)) return;
        event.preventDefault();
        event.stopPropagation();
        setPicker(false);
        setStickerPicker(false);
        textareaRef.current?.focus();
      }}
    >
      {/* 补全列表支持键盘翻页与鼠标选择 */}
      {showSlash && (
        <div
          ref={slashListRef}
          id="composer-command-list"
          role="listbox"
          aria-label={t('chat.composer.slashBtn')}
          className="chat-suggestions absolute bottom-full left-0 z-30 mb-1 rounded-xl border border-line bg-panel p-1 shadow-pop"
        >
          {slashCandidates.map((c, i) => {
            // 服务器给的是 i18n 键名（Slash_Shrug_Description），得翻成人话
            const desc = commandDesc(c);
            const params = commandParams(c);
            return (
              <button
                key={c.command}
                data-slash-index={i}
                role="option"
                id={`composer-command-option-${i}`}
                aria-selected={i === slashIndex}
                tabIndex={-1}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertCommand(c.command);
                }}
                onMouseEnter={() => setSlashIndex(i)}
                className={`flex w-full flex-col gap-0.5 px-3 py-1.5 text-left ${
                  i === slashIndex ? 'bg-fill-active' : ''
                }`}
              >
                <span className="flex items-baseline gap-1.5">
                  <span className="font-medium text-ink">/{c.command}</span>
                  {params && <span className="truncate text-xs text-ink-3">{params}</span>}
                </span>
                {desc && <span className="truncate text-xs text-ink-3">{desc}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* @ 成员补全弹层 */}
      {showMention && (
        <div
          ref={mentionListRef}
          id="composer-mention-list"
          role="listbox"
          aria-label={t('chat.composer.mentionListAria')}
          className="chat-suggestions absolute bottom-full left-0 z-30 mb-1 rounded-xl border border-line bg-panel p-1 shadow-pop"
        >
          {candidates.map((u, i) => (
            <button
              key={u.username}
              id={`composer-mention-option-${i}`}
              role="option"
              aria-selected={i === mentionIndex}
              tabIndex={-1}
              onMouseDown={(e) => {
                e.preventDefault();
                insertMention(u);
              }}
              onMouseEnter={() => setMentionIndex(i)}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${
                i === mentionIndex ? 'bg-fill-active' : ''
              }`}
            >
              {u.kind === 'agent' ? (
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-primary-light text-primary">
                  <Bot size={14} />
                </span>
              ) : u.kind === 'broadcast' ? (
                <span className="flex h-6 w-6 items-center justify-center rounded bg-primary-light text-primary">
                  <AtSign size={14} />
                </span>
              ) : (
                <Avatar
                  name={personName(aliases, u.username, u.name || u.username, nameFormat)}
                  username={u.username}
                  size={24}
                />
              )}
              {u.kind === 'agent' ? (
                <>
                  <span className="font-medium text-ink">
                    {u.username === 'ai' ? t('chat.area.aiHosting') : u.username}
                  </span>
                  <span className="min-w-0 truncate text-xs text-ink-3">
                    @{u.username}
                    {u.username !== 'ai' && u.name ? ` · ${u.name}` : ''}
                  </span>
                  <span className="ml-auto shrink-0 rounded bg-fill-1 px-1.5 py-0.5 text-xs text-ink-3">
                    {u.agentStatus === 'interrupted' ? t('chat.composer.roomSharedInterrupted') : t('chat.composer.roomShared')}
                  </span>
                </>
              ) : (
                <>
                  <span className="font-medium text-ink">
                    {personName(aliases, u.username, u.name || u.username, nameFormat)}
                  </span>
                  <span className="min-w-0 truncate text-xs text-ink-3">@{u.username}</span>
                </>
              )}
              {u.isRemote && (
                <span
                  className={`ml-auto shrink-0 rounded px-1 text-xs text-ink-3 ${
                    roomType === 'd' ? 'border border-line bg-fill-2' : 'bg-fill-1'
                  }`}
                  title={
                    roomType === 'd'
                      ? t('chat.composer.notInDmTooltip')
                      : t('chat.composer.notInRoomTooltip')
                  }
                >
                  {roomType === 'd' ? t('chat.composer.notInDmBadge') : t('chat.composer.notInRoomBadge')}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {picker && (
        <EmojiPicker
          onPick={(e) => insertEmoji(e.char)}
          onClose={() => setPicker(false)}
          className="absolute bottom-full left-0 mb-1 shadow-pop"
        />
      )}
      {stickerPicker && StickerPickerComponent && (
        <StickerPickerComponent
          onPick={(sticker) => void pickSticker(sticker)}
          onClose={() => setStickerPicker(false)}
          className="absolute bottom-full left-0 mb-1 shadow-pop"
        />
      )}

      {tools && (
        <ContextMenu
          {...tools}
          above
          onClose={() => setTools(null)}
          items={[
            {
              label: t('chat.composer.sendImageBtn'),
              icon: Image,
              onClick: () => isTauri ? void chooseNativeFiles(true) : imageInputRef.current?.click(),
            },
            ...(activeRid ? [{
              label: t('chat.cmd.poll.title'),
              icon: BarChart3,
              onClick: () => useCommandUi.getState().open({ kind: 'poll', rid: activeRid, prefill: '' }),
            }] : []),
            {
              label: t('chat.composer.helpAria'),
              icon: CircleHelp,
              onClick: () => useCommandUi.getState().open({ kind: 'help' }),
            },
          ]}
        />
      )}

      <div className="chat-input-surface">
        {/* 引用回复条 */}
        {replyTo && (
          <div className="mx-2.5 mt-2 flex items-center gap-2 rounded-lg border border-line-soft border-l-2 border-l-primary bg-fill-1/85 px-2.5 py-1.5">
            <Reply size={14} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate text-xs text-ink-2">
              {t('chat.composer.replyPrefix', { name: replyTo.u.name || replyTo.u.username })}
              {stripQuotePrefix(stripAgentSessionMarker(replyTo.msg)) || t('chat.projection.cardMessage')}
            </span>
            <button
              onClick={() => { setReplyTo(null); textareaRef.current?.focus(); }}
              aria-label={t('chat.composer.cancelReplyAria')}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-ink-3 transition hover:bg-fill-hover hover:text-ink"
            >
              <X size={12} />
            </button>
          </div>
        )}
        <input ref={imageInputRef} type="file" accept="image/*" multiple hidden onChange={onFiles} />
        <input ref={fileInputRef} type="file" multiple hidden onChange={onFiles} />

        {/* 经典顶部工具栏 */}
        <div className="chat-composer-toolbar">
          <div className="chat-tools">
            <button
              title={t('chat.composer.emojiBtn')}
              aria-expanded={picker}
              onMouseDown={(event) => { if (picker) event.stopPropagation(); }}
              className="chat-icon-btn"
              onClick={() => {
                setStickerPicker(false);
                setPicker((v) => !v);
              }}
            >
              <Smile size={16} />
            </button>
            <button
              type="button"
              title={t('chat.composer.stickerBtn')}
              aria-expanded={stickerPicker}
              onMouseDown={(event) => { if (stickerPicker) event.stopPropagation(); }}
              aria-label={t('chat.composer.stickerBtn')}
              className="chat-icon-btn"
              onClick={() => {
                if (stickerPicker) {
                  setStickerPicker(false);
                  return;
                }
                setPicker(false);
                void ensureStickerPicker()
                  .then(() => setStickerPicker(true))
                  .catch((err) => toast.error(err, t('chat.composer.loadStickersFailed')));
              }}
            >
              <Sticker size={16} />
            </button>
            <button
              title={t('chat.composer.sendFileBtn')}
              className="chat-icon-btn"
              onClick={() =>
                isTauri ? void chooseNativeFiles(false) : fileInputRef.current?.click()
              }
            >
              <Paperclip size={16} />
            </button>
            {isTauri && (
              <button
                title={t('chat.composer.p2pBtn')}
                aria-label={t('chat.composer.p2pBtn')}
                className="chat-icon-btn"
                onClick={() => void chooseP2pFiles()}
              >
                <Network size={16} />
              </button>
            )}
            {canMention && (
              <button
                title={t('chat.composer.mentionBtn')}
                className="chat-icon-btn"
                onClick={() => {
                  const el = textareaRef.current;
                  const cursor = el?.selectionStart ?? text.length;
                  const prefix = text.slice(0, cursor);
                  const needsSpace = prefix && !/\s$/.test(prefix);
                  const inserted = `${needsSpace ? ' ' : ''}@`;
                  const next = prefix + inserted + text.slice(cursor);
                  setText(next);
                  persistDraft(next);
                  setMentionQuery('');
                  setMentionIndex(0);
                  requestAnimationFrame(() => {
                    el?.focus();
                    el?.setSelectionRange(cursor + inserted.length, cursor + inserted.length);
                  });
                }}
              >
                <AtSign size={16} />
              </button>
            )}
            {slashCommands.length > 0 && (
              <button
                title={t('chat.composer.slashBtn')}
                className="chat-icon-btn"
                onClick={() => {
                  // 草稿已有内容时，打开帮助供查阅，避免覆盖已输入的正文。
                  if (text.trim()) {
                    useCommandUi.getState().open({ kind: 'help' });
                    return;
                  }
                  setText('/');
                  persistDraft('/');
                  setSlashQuery('');
                  setSlashIndex(0);
                  requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    el?.focus();
                    el?.setSelectionRange(1, 1);
                  });
                }}
              >
                <Slash size={16} />
              </button>
            )}
            <button
              type="button"
              className="chat-icon-btn"
              title={t('chat.composer.tools')}
              aria-expanded={!!tools}
              onMouseDown={(event) => { if (tools) event.stopPropagation(); }}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setTools(tools ? null : { x: rect.left, y: rect.top - 4 });
              }}
            >
              <Plus size={16} className={`transition-transform ${tools ? 'rotate-45' : ''}`} />
            </button>
          </div>
          {uploading > 0 && (
            <span role="status" className="truncate text-xs text-ink-3">{t('chat.composer.uploadingCount', { count: uploading })}</span>
          )}
        </div>

        {paramHint && (
          <div
            data-command-hint
            className="mx-2.5 mt-2 flex items-baseline gap-2 rounded-lg border border-line-soft bg-fill-1/80 px-3 py-1.5"
          >
            <span className="shrink-0 text-xs text-ink-2">
              {paramHint.params || t('chat.composer.noParams')}
            </span>
            <span className="min-w-0 truncate text-xs text-ink-3">{paramHint.desc}</span>
            {!paramHint.hasArgs && (
              <span className="ml-auto shrink-0 text-xs text-ink-3">{t('chat.composer.allCommandsShortcut')}</span>
            )}
          </div>
        )}
        <div className="px-3 pt-2 pb-1">
          <textarea
            ref={textareaRef}
            data-composer-input
            value={text}
            onChange={onChange}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onClick={(e) =>
              refreshMention(text, (e.target as HTMLTextAreaElement).selectionStart ?? 0)
            }
            onBlur={() => { setSlashQuery(null); setMentionQuery(null); }}
            aria-label={t('chat.composer.inputLabel')}
            aria-description={alternative ? t('chat.composer.placeholderAlt') : t('chat.composer.placeholderNormal')}
            aria-autocomplete="list"
            aria-controls={showMention ? 'composer-mention-list' : showSlash ? 'composer-command-list' : undefined}
            aria-expanded={showMention || showSlash}
            aria-activedescendant={showMention
              ? `composer-mention-option-${mentionIndex}`
              : showSlash ? `composer-command-option-${slashIndex}` : undefined}
            rows={2}
            placeholder={t('chat.composer.inputLabel')}
            className="block max-h-40 min-h-[44px] w-full resize-none overflow-y-auto bg-transparent text-sm leading-relaxed text-ink outline-none placeholder:text-ink-3"
          />
        </div>
        <div className="chat-composer-footer">
          <span className="chat-send-hint ml-auto" aria-hidden="true">
            {alternative
              ? t('chat.composer.ctrlEnterSend')
              : t('chat.composer.lineBreak')}
          </span>
          <button
            type="button"
            onClick={() => void doSend()}
            disabled={!text.trim()}
            title={t('chat.composer.sendBtn')}
            aria-label={t('chat.composer.sendBtn')}
            aria-keyshortcuts={alternative ? 'Control+Enter Meta+Enter' : 'Enter'}
            className="chat-send"
          >
            <ArrowUp size={15} strokeWidth={2.25} />
            <span>{t('chat.composer.sendBtn')}</span>
          </button>
        </div>
      </div>
    </div>
    <UploadConfirm caption={text} onSent={clearInput} />
    </>
  );
}
