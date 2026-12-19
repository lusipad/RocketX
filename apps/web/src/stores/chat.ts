import { create } from 'zustand';
import { t, tp } from '../i18n';
import {
  RcApiError,
  tsMs,
  type RcMessage,
  type RcRoom,
  type RcRoomRole,
  type RcSlashCommand,
  type RcSubscription,
  type RcTeam,
  type RcTeamMember,
  type RcTeamRoom,
  type RcUser,
  type RoomType,
  type RealtimeStatus,
} from '@rcx/rc-client';
import {
  ensureSiteUrl,
  getPublicSetting,
  loadStoredAuth,
  readPublicSettingResult,
  realtime,
  rest,
  siteUrlSync,
} from '../lib/client';
import {
  normalizeMessageMaxAllowedSize,
  toSendableMessageChunks,
} from '../lib/messageChunks';
import { findCommand, nearestCommand } from '../lib/slash';
import { buildMessagePermalink } from '@rcx/rc-client';
import { isAbortError } from '../lib/download';
import { resolveClientCommand } from '../lib/clientCommands';
import { composerCommands } from '../kernel/dispatch';
import { useCommandUi } from './commandUi';
import {
  pollAttachment,
  pollFromMessage,
  pollIsClosed,
  pollText,
  POLL_CLOSED_REACTION,
  POLL_DIGIT_CODES,
  type PollPayload,
} from '../lib/poll';
import {
  findBoardRoot,
  kanbanEventAttachment,
  kanbanEventText,
  kanbanColumnName,
  KANBAN_BOARD_TYPE,
} from '../lib/kanban';
import {
  findOncallRoot,
  oncallEventAttachment,
  oncallEventText,
  oncallSummaryText,
  ONCALL_BOARD_TYPE,
  type OncallShift,
} from '../lib/oncall';
import { formatMixedLanguageText } from '../lib/mixedLanguageFormat';
import { kernelRegistry } from '../kernel/registry';
import { desktopNotify } from '../lib/notify';
import { playNotificationSound } from '../lib/notificationSound';
import { flashTaskbar } from '../lib/taskbar';
import {
  forwardFileName,
  forwardableAttachments,
  mergedForwardAttachments,
  protectedFilePath,
} from '../lib/forward';
import { quoteMessagePrefix, stripQuotePrefix } from '../lib/messageText';
import { normalizeDiscussionName } from '@rcx/rc-client';
import {
  COPY_ALL_CAP,
  COPY_PAGE_SIZE,
  COPY_SEND_INTERVAL_MS,
  isCopyableMessage,
  selectRecent,
} from '../lib/historyCopy';
import { openHistoryCopy } from './historyCopyUi';
import {
  canApplyRetainedRoomResult,
  omitRoomEntries,
  retainRecentRooms,
  trimRoomMessages,
} from '../lib/chatMemory';
import { useUiPrefs } from './uiPrefs';
import { createActiveRoomStreams } from '../lib/roomStreams';
import {
  messageScrollTransactionMatches,
  nextMessageScrollTransaction,
  type MessageScrollEntry,
  type MessageScrollTransaction,
} from '../lib/messageScrollTransaction';
import { recordMessageScrollDiagnostic } from '../lib/messageScrollDiagnostics';
import { useAuth } from './auth';
import { usePrefs } from './prefs';
import { useOnboarding } from './onboarding';
import { humanError, toast } from './toast';
import { useUI } from './ui';
import { useFocus } from './focus';
import { useNotificationAggregation } from './notificationAggregation';
import { isLanControlMessage } from '../lan/protocol';
import { registerLanHost } from '../lan/host';
import {
  checkLanFirewall,
  repairLanFirewall,
  sendLanFile,
  probeLanPeer,
  startLanRuntime,
  waitForLanPeer,
  type LanFileEvent,
} from '../lan/runtime';
import { lanFirewallFailureHint, withLanFirewallGate } from '../lan/firewall';
import { stripAgentSessionMarker } from '../agent/card';
import { agentReplyNotificationTracker } from '../agent/replyNotification';
import {
  enqueueAttachmentArchives,
  scheduleAttachmentArchiveCleanup,
} from '../lib/attachmentArchiveRuntime';
import {
  localQuoteAttachment,
  messageTime,
  upsertMessage,
} from '../chat/messageProjection';
import {
  type Conversation,
} from '../chat/roomDirectory';
import { notifyChatMessage, rememberLocalMessage } from '../chat/notificationCoordinator';
import { conversationIsActivelyViewed } from '../chat/notificationPolicy';
import { notificationTarget } from '../lib/notificationNavigation';
import { statDesktopFile, uploadDesktopBlob, uploadDesktopFile } from '../platform/desktopFs';
import { isTauri } from '../lib/http';
import { shouldSpoolUpload } from '../lib/uploadRouting';

/** 右侧面板：话题 / Pin / 标记 / 成员 / 搜索 / 群信息 / 文件 / 提及我的，同一时刻只开一个 */
export type RightPanel =
  | { kind: 'thread'; mid: string; root?: RcMessage | null }
  | { kind: 'pins' }
  | { kind: 'starred' }
  | { kind: 'members'; highlightName?: string }
  | { kind: 'search' }
  | { kind: 'info' }
  | { kind: 'files'; fileId?: string }
  | { kind: 'mentions' }
  | { kind: 'kanban' }
  | { kind: 'oncall' }
  | { kind: 'ai' }
  | { kind: 'butler'; tmid?: string }
  | { kind: 'agent'; tmid: string }
  | { kind: `app:${string}`; props?: unknown }
  | null;

const HISTORY_PAGE = 50;
const INACTIVE_ROOM_MESSAGE_LIMIT = 60;
const RECENT_INACTIVE_ROOM_LIMIT = 8;
const INITIAL_CONNECT_WAIT_MS = 4_000;
const WAKE_RESYNC_MIN_INTERVAL_MS = 30_000;
const DRAFTS_KEY = 'rcx-drafts';

/** 进行中的上传批次 → 取消句柄（issue #385：toast 上的「取消」按钮走这里） */
const uploadCancelHandles = new Map<string, AbortController>();

function loadDrafts(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

/** hideConv/restoreConv/leaveConv 只用到这三个字段；完整 Conversation 或轻量构造均可 */
export interface ConvRef {
  rid: string;
  name: string;
  type: RcSubscription['t'];
}

interface ChatState {
  ready: boolean;
  /** 服务端 `Discussion_enabled`；未知时保持 true */
  discussionsEnabled: boolean;
  connection: RealtimeStatus;
  subscriptions: Record<string, RcSubscription>;
  rooms: Record<string, RcRoom>;
  messages: Record<string, RcMessage[]>;
  historyLoaded: Record<string, boolean>;
  hasMore: Record<string, boolean>;
  members: Record<string, RcUser[]>;
  /** 成员拉取失败的原因:rid -> 错误文案。用来把「拉取失败」和「群里真没人」区分开 */
  memberErrors: Record<string, string>;
  activeRid: string | null;
  rightPanel: RightPanel;
  /** 自己发送消息后递增，MessageList 据此强制滚到底部 */
  scrollNonce: number;
  /** 每次普通打开或消息定位都会生成新的滚动事务，同一房间也不复用。 */
  messageScrollGeneration: number;
  messageScrollTransaction: MessageScrollTransaction | null;
  uploading: number;
  /** 每个会话的输入草稿（持久化） */
  drafts: Record<string, string>;
  /** 「以下为新消息」分割线时间戳（打开有未读的会话时记录） */
  unreadMarkTs: Record<string, number>;
  /** 待确认发送的文件（粘贴/拖拽后进入预览确认） */
  pendingFiles: File[] | null;
  /** 选择文件时输入框里的文字，确认后随第一个文件发送 */
  pendingUploadMessage: string | null;
  /** 正在引用回复的消息 */
  replyTo: RcMessage | null;
  /** 被跳转定位的消息 id（短暂高亮） */
  highlightMid: string | null;
  /** 正在输入的用户：rid -> username -> 过期时间戳 */
  typing: Record<string, Record<string, number>>;
  /** 已读回执：rid -> { mid: 最后一条自己消息, users: 已读的其他人 } */
  readReceipts: Record<string, { mid: string; users: { username: string; name?: string }[] }>;
  /** 服务器提供的斜杠命令（登录后拉一次，全局共用） */
  slashCommands: RcSlashCommand[];
  /** 房间里有角色的人：rid -> [{ u, roles: ['owner'] }]。普通成员不在里面 */
  roomRoles: Record<string, RcRoomRole[]>;
  /** 其他人的在线状态：username -> 'online' | 'away' | 'busy' | 'offline'。
      按用户名键（各处都拿得到用户名；DM 房间 id 推不出对端 userId）。
      初值由通讯录/成员列表播种，之后靠 stream-notify-logged/user-status 实时更新 */
  userStatus: Record<string, string>;

  init: () => Promise<void>;
  /** 批量播种在线状态（通讯录/成员列表拿到 status 时调用，不覆盖已有的实时值） */
  seedUserStatus: (users: { username: string; status?: string }[]) => void;
  /** 滚到当前会话最新消息。再点一次已打开的会话时用（跳看历史后想回底部） */
  scrollToLatest: () => void;
  closeRoom: () => void;
  openRoom: (
    rid: string,
    options?: { entry?: MessageScrollEntry; messageId?: string },
  ) => Promise<void>;
  openThread: (mid: string) => Promise<void>;
  toggleThreadFollow: (mid: string, follow: boolean) => Promise<boolean>;
  setPanel: (panel: RightPanel) => void;
  loadOlder: () => Promise<number>;
  loadMembers: (rid: string, options?: { force?: boolean }) => Promise<RcUser[]>;
  /** 绕过缓存重新拉成员（别人在其它端拉了人，本地缓存不会自己失效） */
  refreshMembers: (rid: string) => Promise<RcUser[]>;
  send: (
    text: string,
    opts?: { rid?: string; tmid?: string; quote?: RcMessage; clientId?: string; preserveWhitespace?: boolean },
  ) => Promise<ChatSendResult | undefined>;
  /** 执行斜杠命令。tmid 有值时在话题里执行 */
  runSlash: (command: string, params: string, tmid?: string) => Promise<void>;

  /** 拉房间详情并并回 store（rooms.get 的字段不全，公告/禁言名单/归档只有 rooms.info 有） */
  refreshRoomInfo: (rid: string) => Promise<RcRoom | null>;
  /** 从父频道的「讨论」卡片跳进讨论 */
  openDiscussion: (drid: string) => Promise<void>;
  /** 加入公开频道/讨论，成功后刷新订阅让它进会话列表 */
  joinRoom: (rid: string) => Promise<void>;
  loadRoomRoles: (rid: string) => Promise<RcRoomRole[]>;
  kickMember: (rid: string, user: RcUser) => Promise<void>;
  setMemberRole: (
    rid: string,
    user: RcUser,
    role: 'owner' | 'moderator' | 'leader',
    grant: boolean,
  ) => Promise<void>;
  toggleMemberMute: (rid: string, user: RcUser) => Promise<void>;
  setRoomReadOnly: (rid: string, readOnly: boolean) => Promise<void>;
  archiveConv: (rid: string, archive: boolean) => Promise<void>;
  deleteConv: (rid: string) => Promise<void>;
  /** 重发失败的消息 */
  resendMessage: (tempId: string) => Promise<void>;
  /** 丢弃失败的本地消息 */
  discardMessage: (tempId: string) => void;
  setReplyTo: (msg: RcMessage | null) => void;
  /** 跳转到某条消息（必要时向上加载历史），并高亮 2 秒 */
  jumpToMessage: (mid: string, rid?: string) => Promise<void>;
  /** 输入中广播（内部已节流） */
  emitTyping: () => void;
  refreshReceipts: (rid: string) => Promise<void>;
  inviteMembers: (rid: string, users: RcUser[]) => Promise<void>;
  editMessage: (msgId: string, text: string) => Promise<void>;
  deleteMessage: (message: Pick<RcMessage, '_id' | 'rid'>) => Promise<void>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  /** 发起投票：把题目选项写进消息附件，票用数字表情回应存（跨客户端可见） */
  sendPoll: (rid: string, poll: PollPayload) => Promise<void>;
  /** 投票：切换某选项的数字回应；单选时先撤掉本人在其他选项的票 */
  votePoll: (message: RcMessage, optionIndex: number) => Promise<void>;
  /** 结束投票：创建者把附件标记为 closed */
  closePoll: (rid: string, messageId: string) => Promise<void>;
  /** 找到（或创建）频道看板根消息。一个频道一块看板 */
  ensureKanbanBoard: (rid: string) => Promise<RcMessage>;
  /** 新建看板卡片（收纳消息也走这里） */
  addKanbanCard: (
    rid: string,
    input: { title: string; sourceMid?: string; column?: 'todo' | 'doing' | 'done' },
  ) => Promise<void>;
  /** 移动看板卡片到另一列 */
  moveKanbanCard: (rid: string, cardId: string, to: 'todo' | 'doing' | 'done', title: string) => Promise<void>;
  /** 删除看板卡片 */
  removeKanbanCard: (rid: string, cardId: string, title: string) => Promise<void>;
  /** 找到（或创建）频道值班表根消息。一个频道一张值班表 */
  ensureOncallBoard: (rid: string) => Promise<RcMessage>;
  /** 加一条排班 */
  addOncallShift: (rid: string, shift: { date: string; shift: string; username: string }) => Promise<void>;
  /** 取消一条排班 */
  removeOncallShift: (rid: string, shiftId: string) => Promise<void>;
  /** 把当前排班以文本快照发到频道 */
  publishOncall: (rid: string, shifts: OncallShift[]) => Promise<void>;
  togglePin: (msg: RcMessage) => Promise<void>;
  /**
   * 从服务端拉取置顶列表并把本房间消息的 pinned 标志同步成服务端状态，
   * 返回置顶消息列表。RC 不随消息更新推送置顶变化，别人置顶后本地永远不知道 ——
   * 右键菜单就只有「置顶」、看不到「取消置顶」（issue #19-5）。
   */
  reconcilePinned: (rid: string) => Promise<RcMessage[]>;
  toggleStar: (msg: RcMessage) => Promise<void>;
  toggleFavorite: (conv: Conversation) => Promise<void>;
  toggleMute: (conv: Conversation) => Promise<void>;
  markConvRead: (rid: string) => Promise<void>;
  hideConv: (conv: ConvRef) => Promise<void>;
  restoreConv: (conv: ConvRef) => Promise<void>;
  /** 改群设置（话题/公告/描述/名称）；无权限时会抛出 */
  saveRoomSettings: (
    rid: string,
    settings: { topic?: string; announcement?: string; description?: string; name?: string },
  ) => Promise<void>;
  /** 退出群组（DM 只能隐藏） */
  leaveConv: (conv: ConvRef) => Promise<void>;
  forwardMessage: (msg: RcMessage, rids: string[]) => Promise<void>;
  /** 多条消息转发到多个会话。merge=true 合并成一条「聊天记录」卡片，否则逐条 */
  forwardMessages: (msgs: RcMessage[], rids: string[], merge: boolean) => Promise<void>;
  /** 消息多选（合并转发用）：是否在多选态、选中的消息 id */
  selectMode: boolean;
  selectedMids: Set<string>;
  enterSelectMode: (mid: string) => void;
  toggleSelectMid: (mid: string) => void;
  exitSelectMode: () => void;
  setDraft: (rid: string, text: string) => void;
  /**
   * 开启直聊并跳转，返回房间 id。
   * 传多个用户名即多人直聊 —— 不用起群名、选完人就能聊的那种群聊。
   */
  startDM: (usernames: string | string[]) => Promise<string>;
  /** 创建群组并跳转，返回房间 id */
  createGroup: (name: string, members: string[], priv: boolean) => Promise<string>;
  /** 创建团队（Team = 主频道 + 子频道）并跳转 */
  createTeam: (name: string, members: string[], priv: boolean) => Promise<string>;
  // ---- 团队管理（Team）----
  /** 团队下的房间（合并 listRooms 与 listChildren） */
  loadTeamRooms: (teamId: string) => Promise<RcTeamRoom[]>;
  /** 团队成员 */
  loadTeamMembers: (teamId: string) => Promise<RcTeamMember[]>;
  /** 团队信息（含 createdBy / 房间数） */
  loadTeamInfo: (teamId: string) => Promise<RcTeam>;
  /** 团队维度加成员 */
  addTeamMembers: (teamId: string, usernames: string[]) => Promise<number>;
  /** 团队维度移除成员 */
  removeTeamMember: (teamId: string, userId: string) => Promise<void>;
  /** 在团队下新建频道并跳转 */
  createTeamRoom: (teamId: string, name: string, priv: boolean) => Promise<string>;
  /** 把已有房间挂到团队下 */
  addRoomsToTeam: (teamId: string, roomIds: string[]) => Promise<number>;
  /** 把房间移出团队（房间保留） */
  removeRoomFromTeam: (teamId: string, roomId: string) => Promise<void>;
  /** 指定团队主频道 */
  setTeamMainRoom: (teamId: string, roomId: string) => Promise<void>;
  /** 改团队名 */
  renameTeam: (teamId: string, name: string) => Promise<void>;
  /** 解散团队（可一并删除团队房间） */
  deleteTeam: (teamId: string, roomsToRemove?: string[]) => Promise<void>;
  /** 退出团队 */
  leaveTeam: (teamId: string) => Promise<void>;
  /** 频道 / 群组 → 团队 */
  convertRoomToTeam: (rid: string, type: RoomType, teamName: string) => Promise<void>;
  /** 把服务器上所有用户加进房间 */
  addAllUsersToRoom: (rid: string, type: RoomType, activeUsersOnly?: boolean) => Promise<void>;
  /** 从消息创建讨论（RC Discussion）并跳转 */
  createDiscussionFrom: (msg: RcMessage, name?: string) => Promise<void>;
  /**
   * 直接在房间里创建讨论并跳转（不带 `pmid`）。
   * Rocket.Chat 的 `rooms.createDiscussion` 允许没有来源消息 —— 群里一条消息都
   * 没有时这是唯一可用的入口。
   */
  createDiscussionInRoom: (rid: string, name?: string) => Promise<void>;
  /** 发起多人聊天/加人后，把原会话的聊天记录复制到新会话 */
  copyHistoryToRoom: (
    sourceRid: string,
    targetRid: string,
    limit: number,
    options?: { onProgress?: (copied: number, total: number) => void; signal?: AbortSignal },
  ) => Promise<{ copied: number; skipped: number }>;
  requestUpload: (files: File[], message?: string) => void;
  confirmUpload: (message?: string) => Promise<boolean>;
  cancelUpload: () => void;
  uploadFiles: (files: File[], tmid?: string, message?: string) => Promise<boolean>;
  uploadNativeFiles: (paths: string[], tmid?: string, message?: string) => Promise<boolean>;
  /** 取消一批进行中的上传（issue #385）。原生流式批次不支持中断时为空操作 */
  cancelUploadBatch: (batchId: string) => void;
  sendP2pFiles: (paths: string[]) => Promise<boolean>;
  prepareP2p: () => Promise<boolean>;
}

export interface ChatSendResult {
  id: string;
  delivery: 'server' | 'lan' | 'unknown' | 'failed';
  reason?: string;
}

async function lanRecipientIds(rid: string): Promise<string[]> {
  const state = useChat.getState();
  const me = useAuth.getState().user?._id;
  if (!me) return [];
  const roomIds = state.rooms[rid]?.uids?.filter((id) => id !== me) ?? [];
  if (roomIds.length > 0) return [...new Set(roomIds)];
  const members = await state.loadMembers(rid);
  return [...new Set(members.map((member) => member._id).filter((id) => id !== me))];
}

/**
 * 把 Rust 通道的英文错误换算成可操作的中文提示；错误详情随摘要保留。
 * 现场复测时不用看英文串也能知道卡在哪一层，并指引导出 lan_diagnostics 日志。
 */
function lanP2pFriendlyError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error);
  if (/no LAN peer is online for this user/i.test(raw)) {
    return new Error(t('chat.p2p.error.noPeer'));
  }
  if (/no LAN peer candidate is available/i.test(raw)) {
    return new Error(t('chat.p2p.error.noCandidate'));
  }
  if (/LAN service is not running/i.test(raw)) {
    return new Error(t('chat.p2p.error.serviceNotRunning'));
  }
  if (/failed to connect LAN peer/i.test(raw)) {
    // 发现了对方却连不进去，最常见的是对方的防火墙挡了入站；对方只要在与你的私聊里
    // 点一次 P2P 直传，就会在他那边检查并请求授权。
    return new Error(t('chat.p2p.error.connectFailed', { raw }));
  }
  return new Error(raw);
}

/**
 * P2P 失败时先看本机防火墙：两端任一端入站被挡都会失败，而本机这一端是唯一能当场
 * 查清并当场修好的（issue #369）。对方那一端只能请对方在私聊里点一次 P2P 直传。
 */
async function lanP2pFailure(error: unknown, recipient: string): Promise<Error> {
  const friendly = lanP2pFriendlyError(error);
  const firewall = await checkLanFirewall(recipient).catch(() => null);
  const hint = firewall ? lanFirewallFailureHint(firewall) : null;
  if (!hint) return friendly;
  return hint.cause
    ? new Error(t('chat.p2p.error.withRaw', { hint: hint.text, error: friendly.message }))
    : new Error(`${friendly.message}${hint.text}`);
}

function localLanFileMessage(
  event: Pick<
    LanFileEvent,
    | 'messageId'
    | 'roomId'
    | 'originalTs'
    | 'fileName'
    | 'size'
    | 'blake3'
    | 'localPath'
  >,
  author: Pick<RcUser, '_id' | 'username' | 'name'>,
  bytesPerSecond?: number,
): RcMessage {
  return {
    _id: event.messageId,
    rid: event.roomId,
    msg: '',
    ts: new Date(event.originalTs).toISOString(),
    u: author,
    file: {
      _id: `lan-${event.blake3.slice(0, 24)}`,
      name: event.fileName,
      type: 'application/octet-stream',
      size: event.size,
    },
    attachments: [
      {
        title: event.fileName,
        title_link: 'rocketx-local://file',
        title_link_download: true,
      },
    ],
    rocketxOriginalTs: event.originalTs,
    rocketxOffline: true,
    rocketxLocalPath: event.localPath,
    rocketxLanHash: event.blake3,
    rocketxLanBytesPerSecond: bytesPerSecond,
  };
}

function insertLanFileMessage(message: RcMessage): void {
  const current = useChat.getState();
  const next = upsertMessage(current.messages[message.rid] ?? [], message).sort(
    (left, right) => messageTime(left) - messageTime(right),
  );
  const room = current.rooms[message.rid];
  useChat.setState({
    messages: { ...current.messages, [message.rid]: next },
    ...(room
      ? {
          rooms: {
            ...current.rooms,
            [message.rid]: { ...room, lastMessage: message, lm: message.ts },
          },
        }
      : {}),
  });
}

async function acceptLanFile(event: LanFileEvent): Promise<void> {
  const state = useChat.getState();
  if (!state.subscriptions[event.roomId]) return;
  const members = await state.loadMembers(event.roomId);
  const author = members.find((member) => member._id === event.fromUserId);
  if (!author) return;
  const message = localLanFileMessage(event, author);
  insertLanFileMessage(message);
  void notifyIfNeeded(message, event.roomId, state);
}

/**
 * 内存里的文件走哪条上传通道：桌面端的大文件必须先落盘再由 Rust 流式提交，
 * 否则请求体会在 WebView 里物化成按字节展开的数组，直接抛
 * `RangeError: Invalid array length`（issue #377）。
 */
async function uploadBlobToRoom(
  rid: string,
  blob: Blob,
  options: {
    msg?: string;
    tmid?: string;
    fileName?: string;
    signal?: AbortSignal;
    onUploadProgress?: (loaded: number, total: number) => void;
  } = {},
): Promise<void> {
  const fileName =
    options.fileName ?? (typeof File !== 'undefined' && blob instanceof File ? blob.name : undefined);
  if (shouldSpoolUpload(blob.size, isTauri)) {
    await uploadDesktopBlob(blob, rid, {
      msg: options.msg,
      tmid: options.tmid,
      fileName: fileName ?? 'file',
      signal: options.signal,
      onProgress: options.onUploadProgress,
    });
    return;
  }
  await rest.uploadMedia(rid, blob, options);
}

/** 新建 DM/群组后刷新订阅与房间（新条目要出现在会话列表里） */
async function refreshSubsAndRooms(
  set: (partial: Partial<ChatState>) => void,
  get: () => ChatState = () => useChat.getState(),
): Promise<void> {
  const [subs, rooms] = await Promise.all([rest.getSubscriptions(), rest.getRooms()]);
  const subMap: Record<string, RcSubscription> = {};
  for (const s of subs) subMap[s.rid] = s;
  const roomMap: Record<string, RcRoom> = {};
  for (const r of rooms) roomMap[r._id] = r;
  set({ subscriptions: subMap, rooms: roomMap });
  mergeServerDrafts(subs, set, get);
}

/**
 * 把服务端草稿并进本地。
 *
 * `subscriptions.get` 的返回里本来就带 `draft`（真机实测），所以登录/刷新时顺手把
 * 别的设备写的草稿捞回来，不用逐房间请求 `getOne`。
 *
 * **只在本地该房间没有草稿时才写**：本地有内容说明本机是更新的那一份，覆盖会把
 * 用户正在打的字抹掉。
 */
function mergeServerDrafts(
  subs: RcSubscription[],
  set: (partial: Partial<ChatState>) => void,
  get: () => ChatState,
): void {
  const current = get().drafts;
  const merged = { ...current };
  let changed = false;
  for (const sub of subs) {
    const draft = sub.draft?.trim();
    if (!draft) continue;
    if (merged[sub.rid]) continue;
    merged[sub.rid] = draft;
    changed = true;
  }
  if (!changed) return;
  set({ drafts: merged });
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(merged));
  } catch {
    /* 忽略 */
  }
}

const subscribeRoomStreams = createActiveRoomStreams(
  (stream, key) => realtime.subscribe(stream, key),
  (stream, key) => realtime.unsubscribe(stream, key),
);
/** 每次 init 递增：防止并发/过期的 init 回调、重连补拉与网络唤醒监听覆盖新会话 */
let chatInitGeneration = 0;
let cleanupRealtimeLifecycle: (() => void) | null = null;
let lastChatSyncAt = 0;

/** 合并服务端房间快照时，若本地已收到更新的实时消息，不让稍晚返回的旧快照把 lastMessage/lm 回滚。 */
function mergeRoomSnapshot(existing: RcRoom | undefined, incoming: RcRoom): RcRoom {
  if (!existing) return incoming;
  const existingTs = existing.lastMessage
    ? messageTime(existing.lastMessage)
    : existing.lm
      ? tsMs(existing.lm)
      : 0;
  const incomingTs = incoming.lastMessage
    ? messageTime(incoming.lastMessage)
    : incoming.lm
      ? tsMs(incoming.lm)
      : 0;
  if (existingTs > incomingTs) {
    return {
      ...incoming,
      ...(existing.lastMessage ? { lastMessage: existing.lastMessage } : {}),
      ...(existing.lm ? { lm: existing.lm } : {}),
    };
  }
  return incoming;
}
/**
 * 按房间各记各的。共用一个 timer 的话，600ms 内切走就会把上一个房间的
 * 已读请求连根取消，而且永不补发——服务端那边的未读标记就再也下不去了。
 * 群里有讨论组时最容易撞上：点开群、随手点进讨论，正好在这 600ms 内。
 */
const markReadTimers = new Map<string, ReturnType<typeof setTimeout>>();
let receiptTimer: ReturnType<typeof setTimeout> | null = null;
let lastTypingEmit = 0;
/** 正在飞的 channels.roles 请求，按房间去重 */
const rolesInflight = new Map<string, Promise<RcRoomRole[]>>();
/** 成员列表请求版本；邀请/移除后让更早的请求结果失效，避免旧名单回滚新状态。 */
const memberVersions = new Map<string, number>();
/** 同一房间、同一版本的成员请求共享一个 Promise，避免多个面板重复全量分页。 */
const memberInflight = new Map<string, { version: number; promise: Promise<RcUser[]> }>();
/** 服务端成员快照确认前，跨并发请求保留本地已成功的增删变更。 */
const pendingMemberAdds = new Map<string, Map<string, RcUser>>();
const pendingMemberRemovals = new Map<string, Set<string>>();
let retainedRoomOrder: string[] = [];
let retainedRoomGeneration = 0;

function memberVersion(rid: string): number {
  return memberVersions.get(rid) ?? 0;
}

function invalidateMemberRequests(rid: string): number {
  const next = memberVersion(rid) + 1;
  memberVersions.set(rid, next);
  return next;
}

function requestMemberSnapshot(rid: string, type: RcRoom['t'], version: number): Promise<RcUser[]> {
  const current = memberInflight.get(rid);
  if (current?.version === version) return current.promise;

  const promise = rest.getMembers(rid, type);
  memberInflight.set(rid, { version, promise });
  const clear = () => {
    if (memberInflight.get(rid)?.promise === promise) memberInflight.delete(rid);
  };
  void promise.then(clear, clear);
  return promise;
}

function resetMemberRequestState() {
  for (const rid of memberInflight.keys()) invalidateMemberRequests(rid);
  memberInflight.clear();
  pendingMemberAdds.clear();
  pendingMemberRemovals.clear();
}

function resetRoomRetention() {
  retainedRoomOrder = [];
  retainedRoomGeneration += 1;
}

function evictMemberRequestState(rid: string) {
  if (memberInflight.has(rid)) {
    invalidateMemberRequests(rid);
    memberInflight.delete(rid);
  } else {
    memberVersions.delete(rid);
  }
  pendingMemberAdds.delete(rid);
  pendingMemberRemovals.delete(rid);
}

function compactEvictedRoomData(state: ChatState, evictedRids: readonly string[]) {
  return {
    messages: trimRoomMessages(state.messages, evictedRids, INACTIVE_ROOM_MESSAGE_LIMIT),
    historyLoaded: omitRoomEntries(state.historyLoaded, evictedRids),
    hasMore: omitRoomEntries(state.hasMore, evictedRids),
    members: omitRoomEntries(state.members, evictedRids),
    memberErrors: omitRoomEntries(state.memberErrors, evictedRids),
    typing: omitRoomEntries(state.typing, evictedRids),
    readReceipts: omitRoomEntries(state.readReceipts, evictedRids),
    roomRoles: omitRoomEntries(state.roomRoles, evictedRids),
  };
}

function stageMemberAdds(rid: string, users: RcUser[]) {
  const additions = pendingMemberAdds.get(rid) ?? new Map<string, RcUser>();
  const removals = pendingMemberRemovals.get(rid);
  for (const user of users) {
    additions.set(user._id, user);
    removals?.delete(user._id);
  }
  pendingMemberAdds.set(rid, additions);
}

function stageMemberRemoval(rid: string, userId: string) {
  pendingMemberAdds.get(rid)?.delete(userId);
  const removals = pendingMemberRemovals.get(rid) ?? new Set<string>();
  removals.add(userId);
  pendingMemberRemovals.set(rid, removals);
}

function applyPendingMemberChanges(
  rid: string,
  members: RcUser[],
  serverSnapshot = false,
): RcUser[] {
  const merged = new Map(members.map((member) => [member._id, member]));
  const additions = pendingMemberAdds.get(rid);
  for (const [id, member] of additions ?? []) {
    if (serverSnapshot && merged.has(id)) additions?.delete(id);
    else merged.set(id, member);
  }
  const removals = pendingMemberRemovals.get(rid);
  for (const id of removals ?? []) {
    if (serverSnapshot && !merged.has(id)) removals?.delete(id);
    else merged.delete(id);
  }
  if (additions?.size === 0) pendingMemberAdds.delete(rid);
  if (removals?.size === 0) pendingMemberRemovals.delete(rid);
  return [...merged.values()];
}
/**
 * 已读回执是 RC 企业版功能。
 *
 * init 时读一次服务器的 Message_Read_Receipt_Enabled 就能知道支不支持，用不着先打过去
 * 挨一个 400 再降级 —— 社区版每次刷新页面都会在控制台留一条红色错误，白打一个请求。
 * 请求失败时的熔断（refreshReceipts 的 catch）作为兜底保留：万一设置读不到，行为不变。
 */
let receiptsSupported = true;

function scheduleMarkRead(rid: string) {
  const pending = markReadTimers.get(rid);
  if (pending) clearTimeout(pending);
  markReadTimers.set(
    rid,
    setTimeout(() => {
      markReadTimers.delete(rid);
      rest.markRead(rid).catch(() => {});
    }, 600),
  );
}

function scheduleReceiptRefresh(rid: string) {
  if (!receiptsSupported) return;
  if (receiptTimer) clearTimeout(receiptTimer);
  receiptTimer = setTimeout(() => {
    void useChat.getState().refreshReceipts(rid);
  }, 1200);
}

/**
 * 房间类型。订阅里没有就退到 rooms —— 从讨论卡片跳进一个自己还没订阅的私有讨论时，
 * 只有 rooms[rid] 有值。少了这层兜底，'p' 会被当成 'c'，归档/只读/删除全都会打到
 * channels.* 而不是 groups.*，报「房间不存在」。
 */
function roomTypeOf(
  state: Pick<ChatState, 'subscriptions' | 'rooms'>,
  rid: string,
): RcSubscription['t'] {
  return state.subscriptions[rid]?.t ?? state.rooms[rid]?.t ?? 'c';
}

/**
 * 客户端生成消息 _id（Meteor Random.id() 同款：17 位、去掉易混字符的字母表）。
 * 乐观消息与提交给服务端的是同一个 id —— WS 回声、REST 响应都带它，
 * upsertMessage 按 _id 天然合并，杜绝「同一条消息显示两遍」和「重试发出第二条」。
 */
const ID_CHARS = '23456789ABCDEFGHJKLMNPQRSTWXYZabcdefghijkmnopqrstuvwxyz';
const MESSAGE_ID_RE = /^[23456789ABCDEFGHJKLMNPQRSTWXYZabcdefghijkmnopqrstuvwxyz]{17}$/;
function randomMessageId(): string {
  let s = '';
  for (let i = 0; i < 17; i++) s += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return s;
}

function safeMessageId(value: string | undefined): string | undefined {
  return value && MESSAGE_ID_RE.test(value) ? value : undefined;
}

function isUncertainSendError(error: unknown): boolean {
  return !(error instanceof RcApiError) || error.status >= 500;
}

// Message_MaxAllowedSize 是公开设置且不常变，拉一次缓存起来，避免每次发送都多一次请求。
let chatMessageSizeProvider: () => Promise<unknown> = () => getPublicSetting('Message_MaxAllowedSize');
let messageMaxAllowedSizeCache: number | undefined;

async function messageMaxAllowedSize(): Promise<number> {
  if (messageMaxAllowedSizeCache !== undefined) return messageMaxAllowedSizeCache;
  const value = await chatMessageSizeProvider().catch(() => undefined);
  const size = normalizeMessageMaxAllowedSize(value);
  messageMaxAllowedSizeCache = size;
  return size;
}

/**
 * 草稿同步到服务端（`rooms.saveDraft`）。
 *
 * 策略：本地写 localStorage 立即生效（离线可用、随手打字不卡），另外**防抖**推服务端，
 * 让草稿跨设备可见。失败不提示、不清本地——草稿丢不起，服务端失败时本地仍是权威。
 */
const DRAFT_SYNC_DELAY_MS = 1200;
const draftSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleDraftSync(rid: string, text: string): void {
  const existing = draftSyncTimers.get(rid);
  if (existing) clearTimeout(existing);
  draftSyncTimers.set(
    rid,
    setTimeout(() => {
      draftSyncTimers.delete(rid);
      void rest.saveDraft(rid, text).catch(() => {
        /* 离线/限流：本地草稿仍然在，下次输入会再试 */
      });
    }, DRAFT_SYNC_DELAY_MS),
  );
}

/**
 * 打开房间时把服务端草稿同步下来。
 *
 * 只在**本地没有草稿**时才用服务端的值：本地有内容说明本机是更新的那一份，
 * 直接覆盖会把用户刚打的字抹掉。
 */
async function pullServerDraft(rid: string, set: (partial: Partial<ChatState>) => void, get: () => ChatState): Promise<void> {
  if (get().drafts[rid]) return;
  try {
    const subscription = await rest.getSubscription(rid);
    const draft = subscription?.draft?.trim();
    if (!draft) return;
    // 期间用户可能已经开始输入了，再确认一次
    if (get().drafts[rid]) return;
    const drafts = { ...get().drafts, [rid]: draft };
    set({ drafts });
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    } catch {
      /* 忽略 */
    }
  } catch {
    /* 取不到就算了，本地草稿照常 */
  }
}

/**
 * 把用户名解析成用户对象（团队加成员用）。
 *
 * `teams.addMembers` 要的是 `userId`，而界面上的选择器给的是用户名。逐个走
 * `users.info` 直查（快且不依赖目录权限），查不到再退回目录搜索。
 */
async function resolveUsersByUsername(usernames: string[]): Promise<RcUser[]> {
  const wanted = [...new Set(usernames.map((name) => name.trim().replace(/^@/, '')).filter(Boolean))];
  const users = await Promise.all(
    wanted.map(async (username) => {
      try {
        return await rest.getUserInfo(username);
      } catch {
        try {
          const { users: found } = await rest.searchUsers(username, 5);
          return found.find((user) => user.username.toLowerCase() === username.toLowerCase()) ?? null;
        } catch {
          return null;
        }
      }
    }),
  );
  return users.filter((user): user is RcUser => !!user?._id);
}

/**
 * `Discussion_enabled`（默认 true）：管理员关掉讨论后，创建入口不该还摆在那里让
 * 用户点了才吃服务端错误。取值读不到时（老服务端、限流）按「开启」处理，宁可让
 * 服务端拒绝，也不要凭一次读取失败把功能藏起来。
 */
let discussionEnabledProvider: () => Promise<unknown> = () => getPublicSetting('Discussion_enabled');
let discussionEnabledCache: boolean | undefined;

export function normalizeDiscussionEnabled(value: unknown): boolean {
  return value === false || value === 'false' ? false : true;
}

async function discussionsEnabled(): Promise<boolean> {
  if (discussionEnabledCache !== undefined) return discussionEnabledCache;
  const value = await discussionEnabledProvider().catch(() => undefined);
  const enabled = normalizeDiscussionEnabled(value);
  discussionEnabledCache = enabled;
  return enabled;
}

/** 取服务端讨论开关，并把结果同步进 store（入口按它决定是否显示）。 */
async function ensureDiscussionsEnabled(): Promise<boolean> {
  const enabled = await discussionsEnabled();
  if (useChat.getState().discussionsEnabled !== enabled) {
    useChat.setState({ discussionsEnabled: enabled });
  }
  return enabled;
}

/** 会话就绪后刷新讨论开关，供界面隐藏入口用。 */
export async function refreshDiscussionsCapability(): Promise<boolean> {
  return ensureDiscussionsEnabled();
}

/** 测试用：替换讨论开关来源并清掉缓存，返回还原函数 */
export function setDiscussionEnabledProviderForTests(
  provider: () => Promise<unknown>,
): () => void {
  const previous = discussionEnabledProvider;
  discussionEnabledProvider = provider;
  discussionEnabledCache = undefined;
  return () => {
    discussionEnabledProvider = previous;
    discussionEnabledCache = undefined;
  };
}

/** 测试用：替换长度上限来源并清掉缓存，返回还原函数 */
export function setChatMessageSizeProviderForTests(
  provider: () => Promise<unknown>,
): () => void {
  const previous = chatMessageSizeProvider;
  chatMessageSizeProvider = provider;
  messageMaxAllowedSizeCache = undefined;
  return () => {
    chatMessageSizeProvider = previous;
    messageMaxAllowedSizeCache = undefined;
  };
}

function findMessageById(
  messages: Record<string, RcMessage[]>,
  messageId: string,
): RcMessage | undefined {
  for (const list of Object.values(messages)) {
    const found = list.find((message) => message._id === messageId);
    if (found) return found;
  }
  return undefined;
}

/**
 * 逐条转发一条消息到目标会话（issue #69）。
 *
 * 受保护文件跨房间引用会 403，此前只能留提示「请在原会话查看」。现在把文件
 * 下载后重传到目标会话：原消息只有一个文件时文字作为它的说明，转发结果仍是
 * 一条消息；多附件时先发文字和可复用附件，再逐个重传。单个文件下载或重传
 * 失败时退回原来的元数据 + 提示，转发不整体失败。
 */
async function forwardSingleMessage(msg: RcMessage, rid: string): Promise<void> {
  const attachments = msg.attachments ?? [];
  const reupload = rid === msg.rid ? [] : attachments.filter((a) => protectedFilePath(a));
  const text = stripQuotePrefix(msg.msg || '') || undefined;
  if (reupload.length === 0) {
    await rest.sendMessageRaw({
      _id: randomMessageId(),
      rid,
      msg: text,
      attachments: forwardableAttachments(attachments, rid === msg.rid),
    });
    return;
  }

  const others = forwardableAttachments(attachments.filter((a) => !reupload.includes(a)));
  const singleFileOnly = reupload.length === 1 && others.length === 0;
  if (!singleFileOnly && (text || others.length > 0)) {
    await rest.sendMessageRaw({ _id: randomMessageId(), rid, msg: text, attachments: others });
  }

  for (const attachment of reupload) {
    try {
      const blob = await rest.fetchFile(protectedFilePath(attachment)!);
      await uploadBlobToRoom(rid, blob, {
        fileName: forwardFileName(attachment),
        msg: singleFileOnly ? (text ?? '') : '',
      });
    } catch {
      await rest.sendMessageRaw({
        _id: randomMessageId(),
        rid,
        msg: singleFileOnly ? text : undefined,
        attachments: forwardableAttachments([attachment]),
      });
    }
  }
}

/** RC 用户状态的数字编码 → 语义字符串 */
const STATUS_BY_NUM: Record<number, string> = {
  0: 'offline',
  1: 'online',
  2: 'away',
  3: 'busy',
};

/**
 * 消息所属房间的永久链接路径参数。
 *
 * 订阅里没有名字就退到 rooms —— 未订阅的频道/讨论只有 rooms[rid] 有值，少了这层
 * 兜底 'c'/'p' 会被当成 DM 拼成 `/direct/<rid>`，链接打不开。链接组装统一走
 * rc-client 的 buildMessagePermalink（c/p 用频道名、DM 用 rid，拿不到名字返回空）。
 */
function roomPermalinkArgs(rid: string, subs: Record<string, RcSubscription>): {
  roomType: string;
  roomNameOrId: string;
} {
  const sub = subs[rid];
  const room = useChat.getState().rooms[rid];
  const type = sub?.t ?? room?.t ?? '';
  const name = sub?.name ?? room?.name ?? '';
  return { roomType: type, roomNameOrId: type === 'd' ? rid : name };
}

/**
 * 引用回复走 RC 官方机制：消息文本以 `[ ](Site_Url 消息链接) ` 开头，
 * 服务端自动展开为引用附件（REST 直接发 message_link 附件会被服务端清洗）。
 *
 * site 必须精确等于服务端配置的 Site_Url，否则服务端不展开（实测:前缀差一点就
 * 完全不展开）。调用方要传 ensureSiteUrl() 拿到的值，别用可能回退到 getServerBase()
 * 的 siteUrlSync()——桌面端填 IP / 经代理访问时两者不一致，就会「有动画没引用」(#9)。
 */
function quoteLinkPrefix(
  quoted: RcMessage,
  subs: Record<string, RcSubscription>,
  site: string,
): string {
  const { roomType, roomNameOrId } = roomPermalinkArgs(quoted.rid, subs);
  return quoteMessagePrefix(
    buildMessagePermalink(site, roomType, roomNameOrId, quoted._id),
  );
}

/**
 * 消息的永久链接（右键「复制消息链接」）。
 *
 * 复用与引用回复同一套组装（服务端能正确解析、引用会被展开成附件）。
 * **别照着 room.name 另拼一份**：DM 的房间文档根本没有 name / fname
 * （实测：room.name=undefined，名字只在订阅上），那样拼出来是 `/direct/?msg=xxx`，
 * 段名为空，打开是个死链。DM 要用 rid。
 */
export function permalinkOf(rid: string, mid: string): string {
  const { roomType, roomNameOrId } = roomPermalinkArgs(rid, useChat.getState().subscriptions);
  return buildMessagePermalink(siteUrlSync(), roomType, roomNameOrId, mid);
}

/** 本地乐观展示用的引用附件（服务器确认后会被展开后的正式附件替换） */
/** 消息文本开头的引用链接（渲染与预览时隐藏） */
export { QUOTE_LINK_RE, stripQuotePrefix } from '../lib/messageText';
export { normalizeDiscussionName, slugifyRoomName } from '@rcx/rc-client';

export {
  localQuoteAttachment,
  mergeMessageUpdate,
  messagePreview,
  messageTime,
  shouldUseLanFallback,
  upsertMessage,
} from '../chat/messageProjection';
export {
  conversationIsActivelyViewed,
  messageIsFromCurrentUser,
  messageIsNotificationCandidate,
  notificationAttentionPolicy,
  threadReplyShouldNotify,
} from '../chat/notificationPolicy';
export { buildConversations, buildSections, roomMembershipPolicy, SECTION_LABELS, sectionOf } from '../chat/roomDirectory';
export type { Conversation, SectionKey } from '../chat/roomDirectory';

// 开发调试：控制台可通过 window.__chat 检查 store 状态
declare global {
  interface Window {
    __chat?: typeof useChat;
  }
}

export function isViewingConversation(rid: string): boolean {
  const focused = useUI.getState().module === 'messages' && typeof document !== 'undefined' &&
    document.visibilityState === 'visible' && document.hasFocus();
  return conversationIsActivelyViewed(useChat.getState().activeRid, rid, focused);
}

async function loadMessageContext(target: RcMessage, type: RoomType): Promise<RcMessage[]> {
  const { _id, rid } = target;
  const surrounding = realtime.status === 'connected'
    ? await realtime.call<{ messages?: RcMessage[] } | false>(
      'loadSurroundingMessages', { _id, rid }, HISTORY_PAGE, usePrefs.getState().prefs.showThreadsInMainChannel,
    ).catch(() => undefined)
    : undefined;
  // 实时方法不可用时，从目标的时间往前取一页；即使取不到上下文也能显示已查到的原文。
  const neighbors = surrounding && surrounding.messages?.length ? surrounding.messages
    : await rest.getHistory(rid, type, HISTORY_PAGE, new Date(tsMs(target.ts)).toISOString()).catch(() => []);
  const context = neighbors.filter((message) => message.rid === rid && !isLanControlMessage(message.msg));
  return upsertMessage(context, target).sort((a, b) => messageTime(a) - messageTime(b));
}

/** 同一条消息可能同时出现在最近历史、定位片段和话题面板里。 */
function updateLoadedMessage(
  state: ChatState,
  rid: string,
  mid: string,
  update: (message: RcMessage) => RcMessage | null,
): Partial<ChatState> {
  const patch: Partial<ChatState> = {};
  const replace = (list: RcMessage[]) => list.flatMap((message) =>
    message._id === mid ? update(message) ?? [] : message);
  const latest = state.messages[rid];
  if (latest?.some((message) => message._id === mid)) {
    patch.messages = { ...state.messages, [rid]: replace(latest) };
  }
  const transaction = state.messageScrollTransaction;
  if (transaction?.rid === rid && transaction.context?.some((message) => message._id === mid)) {
    patch.messageScrollTransaction = { ...transaction, context: replace(transaction.context) };
  }
  const panel = state.rightPanel;
  if (state.activeRid === rid && panel?.kind === 'thread' && panel.root?._id === mid) {
    const root = update(panel.root);
    patch.rightPanel = root ? { ...panel, root } : null;
  }
  return patch;
}

async function notifyIfNeeded(msg: RcMessage, rid: string, state: ChatState) {
  await notifyChatMessage(msg, rid, state, {
    loadAuth: loadStoredAuth,
    currentUser: () => useAuth.getState().user,
    consumeExpectedAgentReply: (roomId, text) => agentReplyNotificationTracker.consume(roomId, text),
    getPrefs: () => usePrefs.getState().prefs,
    taskbarFlash: () => useUiPrefs.getState().taskbarFlash,
    focus: () => useFocus.getState(),
    aggregation: () => useNotificationAggregation.getState(),
    fetchMessage: (messageId) => rest.getMessage(messageId),
    flashTaskbar,
    showDesktopNotification: (options) => desktopNotify({
      ...options,
      onClick: () => {
        window.focus();
        useUI.getState().setModule('messages');
        options.onClick();
      },
    }),
    playNotificationSound,
    navigateToMessage: (mid, roomId) => void useChat.getState().jumpToMessage(mid, roomId),
    isViewingRoom: isViewingConversation,
  });
}

registerLanHost({
  currentUserId: () => useAuth.getState().user?._id ?? null,
  ensureSiteUrl,
  readPublicSettingResult,
  sendRawMessage: (message) => rest.sendMessageRaw(message),
  getRawMessage: (messageId) => rest.getMessage(messageId),
});

export const useChat = create<ChatState>((set, get) => ({
  ready: false,
  /** 服务端 Discussion_enabled；未知时保持 true，不凭一次读取失败藏功能 */
  discussionsEnabled: true,
  connection: 'idle',
  subscriptions: {},
  rooms: {},
  messages: {},
  historyLoaded: {},
  hasMore: {},
  members: {},
  memberErrors: {},
  activeRid: null,
  rightPanel: null,
  scrollNonce: 0,
  messageScrollGeneration: 0,
  messageScrollTransaction: null,
  uploading: 0,
  drafts: loadDrafts(),
  unreadMarkTs: {},
  pendingFiles: null,
  pendingUploadMessage: null,
  replyTo: null,
  highlightMid: null,
  typing: {},
  readReceipts: {},
  slashCommands: [],
  roomRoles: {},
  userStatus: {},
  selectMode: false,
  selectedMids: new Set(),

  scrollToLatest: () => {
    const rid = get().activeRid;
    if (!rid) return;
    const transaction = nextMessageScrollTransaction(
      get().messageScrollGeneration,
      rid,
      'latest',
    );
    set({
      messageScrollGeneration: transaction.generation,
      messageScrollTransaction: transaction,
      highlightMid: null,
    });
    recordMessageScrollDiagnostic({
      rid,
      generation: transaction.generation,
      entry: 'latest',
      phase: 'history',
      historyLoaded: get().historyLoaded[rid] ?? false,
      messageCount: get().messages[rid]?.length ?? 0,
      stickToBottom: true,
      userIntent: false,
      jumpVisible: false,
    });
  },

  seedUserStatus: (users) => {
    const cur = get().userStatus;
    const next = { ...cur };
    let changed = false;
    for (const u of users) {
      // 只播种、不覆盖已有值：实时流的值比列表快照新
      if (u.username && u.status && !(u.username in cur)) {
        next[u.username] = u.status;
        changed = true;
      }
    }
    if (changed) set({ userStatus: next });
  },

  init: async () => {
    const generation = ++chatInitGeneration;
    cleanupRealtimeLifecycle?.();
    cleanupRealtimeLifecycle = null;

    if (useAuth.getState().localMode) {
      subscribeRoomStreams.reset();
      realtime.clearStreamHandlers();
      realtime.close();
      lastChatSyncAt = 0;
      set({
        subscriptions: {},
        rooms: {},
        messages: {},
        historyLoaded: {},
        hasMore: {},
        activeRid: null,
        ready: true,
        connection: 'idle',
      });
      return;
    }
    const auth = loadStoredAuth();
    if (!auth || useAuth.getState().needsReauth) {
      subscribeRoomStreams.reset();
      realtime.clearStreamHandlers();
      realtime.close();
      lastChatSyncAt = 0;
      set({
        ready: true,
        connection: 'idle',
      });
      return;
    }

    // 重新初始化（如失效后重新登录 / StrictMode / HMR）前彻底重置旧连接、旧 token 与活动房间订阅缓存，
    // 防止旧 token 或缓存的 activeRid 阻止新会话重订房间流。
    subscribeRoomStreams.reset();
    realtime.clearStreamHandlers();
    realtime.close();
    const sessionStartedAt = Date.now();
    const isCurrentSession = () =>
      generation === chatInitGeneration &&
      !useAuth.getState().localMode &&
      !useAuth.getState().needsReauth &&
      loadStoredAuth()?.authToken === auth.authToken;

    scheduleAttachmentArchiveCleanup();
    // 重新登录/切换服务器后不能复用上一个会话尚未完成的成员请求。
    resetMemberRequestState();
    resetRoomRetention();
    // 预热 Site_Url 缓存（引用回复的链接前缀需要）
    void ensureSiteUrl();
    // 已读回执是企业版功能，社区版直接别调，省掉每次刷新那个 400
    void getPublicSetting('Message_Read_Receipt_Enabled').then((v) => {
      if (v === false) receiptsSupported = false;
    });
    // 讨论开关：管理员关掉后创建入口不该还摆在那里（读取失败按开启处理）
    void refreshDiscussionsCapability();
    // 命令表：拉不到就当没有命令，输入框退回纯文本，不该拖住整个初始化
    void rest
      .listCommands()
      .then((slashCommands) => {
        if (isCurrentSession()) set({ slashCommands });
      })
      .catch(() => {});

    let subs: RcSubscription[] = [];
    let rooms: RcRoom[] = [];
    let initialFetchFailed = false;
    try {
      [subs, rooms] = await Promise.all([rest.getSubscriptions(), rest.getRooms()]);
    } catch (err) {
      // 离线/网络异常时不卡死在「加载会话中…」或拖垮启动协调器，先就绪日历/待办等本地模块，连上后自动补拉。
      initialFetchFailed = true;
      toast.error(err, t('chat.store.loadConversationsFailed'));
      console.error('[rcx] 初始化失败', err);
    }
    if (!isCurrentSession()) return;

    if (initialFetchFailed) {
      set({ ready: true, connection: 'reconnecting' });
    } else {
      const subMap: Record<string, RcSubscription> = {};
      for (const s of subs) subMap[s.rid] = s;
      const roomMap: Record<string, RcRoom> = {};
      for (const r of rooms) roomMap[r._id] = r;
      lastChatSyncAt = Date.now();
      set({ subscriptions: subMap, rooms: roomMap, historyLoaded: {}, ready: true });
      mergeServerDrafts(subs, set, get);
    }

    let needsBackfillOnConnect = initialFetchFailed || Boolean(get().activeRid);
    let recoveredFromOfflineBoot = initialFetchFailed;
    let backfillInFlight: Promise<void> | null = null;
    // 重连/唤醒/离线恢复后补数据：DDP 的 stream 是纯 live 推送、服务端不回放，只重订阅收不到
    // 断线期间产生的消息（P0-2）。除刷新会话列表、未读与当前房间最新一页外，还必须让其他已加载房间的
    // historyLoaded 失效，避免用户切回其他房间时永久跳过拉取而漏看断线期间的消息。
    const backfillAfterReconnect = async () => {
      if (!isCurrentSession()) return;
      if (backfillInFlight) return backfillInFlight;
      backfillInFlight = (async () => {
        try {
          const [subs2, rooms2] = await Promise.all([rest.getSubscriptions(), rest.getRooms()]);
          if (!isCurrentSession()) return;
          const prevState = get();
          const subMap2: Record<string, RcSubscription> = {};
          for (const s of subs2) subMap2[s.rid] = s;
          const roomMap2: Record<string, RcRoom> = {};
          for (const r of rooms2) roomMap2[r._id] = mergeRoomSnapshot(prevState.rooms[r._id], r);
          const activeRid = prevState.activeRid;
          const nextHistoryLoaded: Record<string, boolean> = {};
          if (activeRid && prevState.historyLoaded[activeRid]) {
            nextHistoryLoaded[activeRid] = true;
          }
          needsBackfillOnConnect = false;
          lastChatSyncAt = Date.now();
          set({
            subscriptions: subMap2,
            rooms: roomMap2,
            historyLoaded: nextHistoryLoaded,
          });
          mergeServerDrafts(subs2, set, get);

          if (recoveredFromOfflineBoot) {
            recoveredFromOfflineBoot = false;
            void useAuth.getState().refreshUser().catch(() => {});
          }
          if (Object.keys(get().userStatus).length === 0) {
            void rest
              .getPresences()
              .then((users) => {
                if (isCurrentSession()) get().seedUserStatus(users);
              })
              .catch(() => {});
          }

          const rid = get().activeRid;
          if (rid && (subMap2[rid] || roomMap2[rid])) {
            const wasLoaded = Boolean(get().historyLoaded[rid]);
            const type = subMap2[rid]?.t ?? roomMap2[rid]?.t ?? 'c';
            const latest = (await rest.getHistory(rid, type, HISTORY_PAGE)).filter(
              (message) => !isLanControlMessage(message.msg),
            );
            if (!isCurrentSession()) return;
            const snapshot = get();
            enqueueAttachmentArchives(
              latest,
              snapshot.subscriptions[rid]?.fname || snapshot.subscriptions[rid]?.name ||
                snapshot.rooms[rid]?.fname || snapshot.rooms[rid]?.name || t('chat.common.conversation'),
            );
            let merged = (snapshot.messages[rid] ?? []).filter(
              (message) => !isLanControlMessage(message.msg),
            );
            for (const m of latest) merged = upsertMessage(merged, m);
            merged.sort((a, b) => messageTime(a) - messageTime(b));
            set({
              messages: { ...get().messages, [rid]: merged },
              historyLoaded: { ...get().historyLoaded, [rid]: true },
              ...(wasLoaded ? {} : { hasMore: { ...get().hasMore, [rid]: latest.length >= HISTORY_PAGE } }),
            });
          }
        } catch {
          /* 补拉失败：下次重连、唤醒或用户手动切房间时再补 */
        } finally {
          backfillInFlight = null;
        }
      })();
      return backfillInFlight;
    };

    const projectIncomingMessage = (
      msg: RcMessage,
      rid: string,
      options: { notify: boolean },
    ): void => {
      if (!isCurrentSession() || !msg?._id || !rid) return;
      // LAN 控制消息仅用于兼容旧版本遗留数据，不能作为聊天内容显示。
      if (isLanControlMessage(msg.msg)) return;
      const state = get();
      // 定位片段里旧消息的更新不应作为一条新消息追加到最近历史。
      const transaction = state.messageScrollTransaction;
      if (
        (transaction?.rid === rid && transaction.context?.some((message) => message._id === msg._id)) ||
        (state.rightPanel?.kind === 'thread' && state.rightPanel.root?._id === msg._id)
      ) {
        set(updateLoadedMessage(state, rid, msg._id, () => msg));
        return;
      }
      enqueueAttachmentArchives(
        [msg],
        state.subscriptions[rid]?.fname || state.subscriptions[rid]?.name ||
          state.rooms[rid]?.fname || state.rooms[rid]?.name || t('chat.common.conversation'),
      );
      const prevList = state.messages[rid] ?? [];
      const alreadyKnown = prevList.some((message) => message._id === msg._id);
      let nextList = upsertMessage(prevList, msg);
      if (
        !alreadyKnown &&
        prevList.length > 0 &&
        messageTime(msg) < messageTime(prevList[prevList.length - 1])
      ) {
        nextList = nextList.slice().sort((a, b) => messageTime(a) - messageTime(b));
      }
      // 还没打开过的会话只留个尾巴当预览：全局流会给所有房间推消息，
      // 不截断的话长时间挂机后台房间会无限积累；打开时反正要拉历史再合并
      if (!state.historyLoaded[rid] && nextList.length > INACTIVE_ROOM_MESSAGE_LIMIT) {
        nextList = nextList.slice(-INACTIVE_ROOM_MESSAGE_LIMIT);
      }
      set({ messages: { ...state.messages, [rid]: nextList } });
      const room = get().rooms[rid];
      if (room && !msg.tmid) {
        const currentLastTs = room.lastMessage
          ? messageTime(room.lastMessage)
          : room.lm
            ? tsMs(room.lm)
            : 0;
        if (!room.lastMessage || room.lastMessage._id === msg._id || messageTime(msg) >= currentLastTs) {
          set({ rooms: { ...get().rooms, [rid]: { ...room, lastMessage: msg, lm: msg.ts } } });
        }
      }
      // 置顶/取消置顶不推送消息更新，但会产生一条系统消息——以它为信号
      // 同步一次本房间的 pinned 标志（issue #19-5）
      if ((msg.t === 'message_pinned' || msg.t === 'message_unpinned') && state.historyLoaded[rid]) {
        void get().reconcilePinned(rid).catch(() => {});
      }
      if (options.notify && !alreadyKnown) void notifyIfNeeded(msg, rid, get());
      const activeRid = get().activeRid;
      // read 是按房间整体确认。离开后有新消息时，取消之前为已看消息排队的确认。
      const pendingRead = markReadTimers.get(rid);
      if (pendingRead && !isViewingConversation(rid)) {
        clearTimeout(pendingRead);
        markReadTimers.delete(rid);
      }
      if (activeRid === rid) {
        if (get().subscriptions[rid] && isViewingConversation(rid)) {
          scheduleMarkRead(rid);
        }
        scheduleReceiptRefresh(rid);
      }
      // 对方发出消息即视为停止输入
      const typingOfRoom = get().typing[rid];
      if (msg.u?.username && typingOfRoom?.[msg.u.username]) {
        const next = { ...typingOfRoom };
        delete next[msg.u.username];
        set({ typing: { ...get().typing, [rid]: next } });
      }
    };

    // 断线/恢复给出可见提示（顶部横幅 + toast 各司其职：横幅表状态，toast 表变化）
    let offlineToastId: string | null = null;
    let hadConnectedOnce = false;
    realtime.onStatus = (s) => {
      if (!isCurrentSession()) return;
      const prev = get().connection;
      const uiStatus: RealtimeStatus =
        initialFetchFailed && !hadConnectedOnce && s === 'connecting' ? 'reconnecting' : s;
      set({ connection: uiStatus });
      if (s === 'reconnecting') {
        needsBackfillOnConnect = true;
        if (prev === 'connected') {
          offlineToastId = toast.show({
            kind: 'error',
            message: t('chat.store.reconnecting'),
            duration: 0,
          });
        }
      } else if (s === 'connected') {
        const shouldBackfill = needsBackfillOnConnect || hadConnectedOnce || prev === 'reconnecting';
        hadConnectedOnce = true;
        if (offlineToastId) {
          toast.update(offlineToastId, { kind: 'success', message: t('chat.store.reconnected') });
          offlineToastId = null;
        }
        // 从重连态或离线启动恢复 → 补断线期间漏掉的数据
        if (shouldBackfill) {
          void backfillAfterReconnect();
        }
      }
    };

    // 所有流处理器与订阅必须在建连前注册：即使离线启动或连接慢于启动超时，
    // 后续网络恢复、重连完成 login 后仍会自动下发订阅、收到实时消息并补拉历史。
    // 事件名可能是房间 id（房间订阅）或 '__my_messages__'（全局订阅），
    // 一律以消息自带的 rid 为准
    realtime.onStream('stream-room-messages', (_eventName, args) => {
      const msg = args[0] as RcMessage | undefined;
      if (!msg?._id || !msg.rid) return;
      projectIncomingMessage(msg, msg.rid, { notify: true });
    });

    // 房间级通知：消息删除 / 正在输入
    realtime.onStream('stream-notify-room', (eventName, args) => {
      if (!isCurrentSession()) return;
      const [rid, kind] = eventName.split('/');
      if (kind === 'deleteMessage') {
        const deleted = args[0] as { _id: string } | undefined;
        if (!deleted?._id) return;
        set(updateLoadedMessage(get(), rid, deleted._id, () => null));
      } else if (kind === 'user-activity') {
        const [username, activities] = args as [string, string[]];
        const me = useAuth.getState().user?.username;
        if (!username || username === me) return;
        const room = { ...(get().typing[rid] ?? {}) };
        if (Array.isArray(activities) && activities.includes('user-typing')) {
          room[username] = Date.now() + 8000;
          // 到期自动清理（顺带触发一次重渲染）
          setTimeout(() => {
            if (!isCurrentSession()) return;
            const cur = get().typing[rid];
            if (cur?.[username] && cur[username] <= Date.now()) {
              const next = { ...cur };
              delete next[username];
              set({ typing: { ...get().typing, [rid]: next } });
            }
          }, 8200);
        } else {
          delete room[username];
        }
        set({ typing: { ...get().typing, [rid]: room } });
      }
    });

    const notifyFromUserStream = async (rid: string, mid: string) => {
      if (!isCurrentSession()) return;
      const state = get();
      const lastMessage = state.rooms[rid]?.lastMessage;
      const cached = lastMessage?._id === mid ? lastMessage : state.messages[rid]?.find((item) => item._id === mid);
      // 个人通知只带精简消息；完整记录保留提及、附件及讨论串，走与房间流相同的规则。
      const [message, subscription] = await Promise.all([
        cached ?? rest.getMessage(mid),
        state.subscriptions[rid] ?? rest.getSubscription(rid),
      ]);
      if (!isCurrentSession() || message?._id !== mid || message.rid !== rid ||
        !subscription || subscription.rid !== rid || isLanControlMessage(message.msg)) return;
      const current = get();
      if (state.subscriptions[rid] && !current.subscriptions[rid]) return;
      if (!current.subscriptions[rid]) {
        set({ subscriptions: { ...current.subscriptions, [rid]: subscription } });
      }
      // __my_messages__ 在部分服务器/新会话上可能漏推；个人通知捞回的完整消息一并写入本地列表。
      if (!(get().messages[rid] ?? []).some((item) => item._id === message._id)) {
        projectIncomingMessage(message, rid, { notify: false });
      }
      await notifyIfNeeded(message, rid, get());
    };
    realtime.onStream('stream-notify-user', (eventName, args) => {
      if (!isCurrentSession()) return;
      if (eventName === `${auth.userId}/notification`) {
        const payload = (args[0] as { payload?: { _id?: unknown; rid?: unknown } } | null)?.payload;
        const target = notificationTarget({ mid: payload?._id, rid: payload?.rid });
        if (target) void notifyFromUserStream(target.rid, target.mid).catch(() => {});
        return;
      }
      const [action, payload] = args as [string, RcRoom & RcSubscription];
      if (!payload) return;
      if (eventName.endsWith('/rooms-changed')) {
        if (action === 'removed') return;
        const incomingRoom = payload as RcRoom;
        const prevRoom = get().rooms[incomingRoom._id];
        const mergedRoom = mergeRoomSnapshot(prevRoom, incomingRoom);
        set({ rooms: { ...get().rooms, [incomingRoom._id]: mergedRoom } });
        const lastMsg = incomingRoom.lastMessage;
        if (
          lastMsg?._id &&
          !isLanControlMessage(lastMsg.msg) &&
          lastMsg._id !== prevRoom?.lastMessage?._id &&
          !(get().messages[incomingRoom._id] ?? []).some((item) => item._id === lastMsg._id)
        ) {
          const isRecent = messageTime(lastMsg) >= sessionStartedAt - 10_000;
          const normalizedLastMsg = lastMsg.rid ? lastMsg : { ...lastMsg, rid: incomingRoom._id };
          projectIncomingMessage(normalizedLastMsg, incomingRoom._id, { notify: isRecent });
          // 新会话首条消息的 rooms-changed 可能早于 subscriptions-changed 到达；补拉一次订阅确保不漏通知。
          if (isRecent && !get().subscriptions[incomingRoom._id]) {
            void notifyFromUserStream(incomingRoom._id, lastMsg._id).catch(() => {});
          }
        }
      } else if (eventName.endsWith('/subscriptions-changed')) {
        const subs2 = { ...get().subscriptions };
        if (action === 'removed') delete subs2[payload.rid];
        else subs2[payload.rid] = payload as RcSubscription;
        set({ subscriptions: subs2 });
      }
    });
    realtime.subscribe('stream-notify-user', `${auth.userId}/notification`);
    realtime.subscribe('stream-notify-user', `${auth.userId}/rooms-changed`);
    realtime.subscribe('stream-notify-user', `${auth.userId}/subscriptions-changed`);

    // 全局消息流：我加入的所有房间的新消息都推过来。
    // 以前只订阅「本次会话里打开过的房间」（openRoom → subscribeRoomStreams），
    // 没点开过的会话来消息就不会进 notifyIfNeeded —— 这正是「有些人发消息会提示、
    // 有些人不会」的原因（issue #19-7）。房间级订阅保留作为兜底（服务器不支持
    // __my_messages__ 时行为与从前一致），重复送达由 upsert 幂等 + 通知去重兜住。
    realtime.subscribe('stream-room-messages', '__my_messages__');

    // 其他人的在线状态：RC 在有人状态变化时广播 [userId, username, statusNum, statusText]
    // statusNum：0=离线 1=在线 2=离开 3=忙。只推变化，初值由通讯录/成员列表播种。
    // 按 username 存：消息(u.username)、会话列表(avatarUsername)、成员都拿得到用户名，
    // 而 DM 的房间 id 在 RC 8.6.1 是普通房间 id、推不出对端 userId。
    realtime.onStream('stream-notify-logged', (eventName, args) => {
      if (!isCurrentSession() || eventName !== 'user-status') return;
      // args 可能是单个元组，也可能是一批元组，统一成数组处理
      const tuples = (Array.isArray(args[0]) ? args : [args]) as unknown[][];
      const cur = get().userStatus;
      const next = { ...cur };
      let changed = false;
      for (const t of tuples) {
        const username = t[1] as string;
        const num = t[2] as number;
        const status = STATUS_BY_NUM[num] ?? 'offline';
        if (username && next[username] !== status) {
          next[username] = status;
          changed = true;
        }
      }
      if (changed) set({ userStatus: next });
    });
    realtime.subscribe('stream-notify-logged', 'user-status');
    const currentActiveRid = get().activeRid;
    if (currentActiveRid) {
      subscribeRoomStreams(currentActiveRid);
    }

    // 切回前台 / 休眠唤醒 / 网络恢复时主动探活并按需补拉，避免半开 TCP 连接静默丢消息。
    const handleWakeOrOnline = (source: 'online' | 'foreground') => {
      if (!isCurrentSession()) return;
      if (source === 'foreground' && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      realtime.probeLiveness(
        source === 'online' ? { forceIfConnecting: true, immediatePing: true } : undefined,
      );
      if (
        realtime.status === 'connected' &&
        (source === 'online' ||
          needsBackfillOnConnect ||
          Date.now() - lastChatSyncAt >= WAKE_RESYNC_MIN_INTERVAL_MS)
      ) {
        void backfillAfterReconnect();
      }
    };
    const onOnline = () => handleWakeOrOnline('online');
    const onFocus = () => handleWakeOrOnline('foreground');
    const onVisibilityChange = () => handleWakeOrOnline('foreground');
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', onOnline);
      window.addEventListener('focus', onFocus);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    cleanupRealtimeLifecycle = () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('focus', onFocus);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };

    const connectPromise = realtime.connect(auth.authToken).catch(() => {
      if (isCurrentSession() && realtime.status !== 'connected' && realtime.status !== 'closed') {
        set({ connection: 'reconnecting' });
      }
    });
    if (!initialFetchFailed) {
      let connectWaitTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        connectPromise,
        new Promise<void>((resolve) => {
          connectWaitTimer = setTimeout(resolve, INITIAL_CONNECT_WAIT_MS);
        }),
      ]).finally(() => {
        if (connectWaitTimer !== null) clearTimeout(connectWaitTimer);
      });
    }

    // 启动播种全量在线状态：实时流只推「变化」，不播种的话刚打开软件时
    // 会话列表/消息头像一个状态点都没有，要等别人恰好切状态才亮
    void rest
      .getPresences()
      .then((users) => {
        if (isCurrentSession()) get().seedUserStatus(users);
      })
      .catch(() => {});
    void startLanRuntime(undefined, acceptLanFile).catch((error) => {
      console.warn('[rcx] LAN 服务启动失败', error);
    });
  },

  // The narrow layout actually leaves the room. Hidden messages must not be marked read.
  closeRoom: () => set(state => ({
    activeRid: null, rightPanel: null, replyTo: null, highlightMid: null,
    selectMode: false, selectedMids: new Set<string>(),
    messageScrollGeneration: state.messageScrollGeneration + 1,
    messageScrollTransaction: null,
  })),

  openRoom: async (rid, options) => {
    const requestGeneration = retainedRoomGeneration;
    const transaction = nextMessageScrollTransaction(
      get().messageScrollGeneration,
      rid,
      options?.entry ?? 'latest',
      options?.messageId,
    );
    const sub = get().subscriptions[rid];
    // 打开有未读的会话时记录「以下为新消息」位置（取上次已读时间）。
    // RC 对频道默认只有 @ 才累计 unread，普通新消息只置 alert，两者都算未读
    const marks = { ...get().unreadMarkTs };
    if (sub && (sub.unread > 0 || sub.alert) && sub.ls) marks[rid] = tsMs(sub.ls);
    else delete marks[rid];
    const retention = retainRecentRooms(retainedRoomOrder, rid, RECENT_INACTIVE_ROOM_LIMIT);
    retainedRoomOrder = retention.order;
    for (const evictedRid of retention.evicted) evictMemberRequestState(evictedRid);
    const compacted = retention.evicted.length
      ? compactEvictedRoomData(get(), retention.evicted)
      : {};
    set({
      ...compacted,
      activeRid: rid,
      rightPanel: null,
      unreadMarkTs: marks,
      pendingFiles: null,
      pendingUploadMessage: null,
      replyTo: null,
      // 普通打开/重复点击会话应回到最新消息，不能让上一次搜索或通知跳转
      // 遗留的高亮随后 scrollIntoView，把列表从底部再次拉回旧消息。
      highlightMid: null,
      // 切会话退出多选态
      selectMode: false,
      selectedMids: new Set(),
      messageScrollGeneration: transaction.generation,
      messageScrollTransaction: transaction,
    });
    recordMessageScrollDiagnostic({
      rid,
      generation: transaction.generation,
      entry: transaction.entry,
      phase: 'history',
      historyLoaded: get().historyLoaded[rid] ?? false,
      messageCount: get().messages[rid]?.length ?? 0,
      stickToBottom: transaction.entry === 'latest',
      userIntent: false,
      jumpVisible: false,
    });

    // 服务端草稿（换设备/换客户端时把未发送的内容接上）；本地有草稿就不覆盖
    void pullServerDraft(rid, set, get);

    const { historyLoaded, subscriptions, rooms } = get();
    subscribeRoomStreams(rid);

    // 顺手播种本房间成员的在线状态，让消息/会话头像的状态点有初值（issue #18.1）。
    // loadMembers 带缓存，重复打开不会多打请求；失败也不影响打开会话。
    void get()
      .loadMembers(rid)
      .then((ms) => get().seedUserStatus(ms))
      .catch(() => {});

    const wasHistoryLoaded = Boolean(historyLoaded[rid]);
    const roomMeta = rooms[rid];
    const subMeta = subscriptions[rid];
    const loadedMessages = get().messages[rid] ?? [];
    const latestLoadedTs =
      loadedMessages.length > 0 ? messageTime(loadedMessages[loadedMessages.length - 1]) : 0;
    const roomLastMsg = roomMeta?.lastMessage;
    const roomLastMsgVisibleInMain =
      !!roomLastMsg?._id &&
      !isLanControlMessage(roomLastMsg.msg) &&
      (!roomLastMsg.tmid || Boolean(roomLastMsg.tshow));
    const hasNewerRoomActivity =
      wasHistoryLoaded &&
      (Boolean(subMeta && (subMeta.unread > 0 || subMeta.alert)) ||
        Boolean(roomMeta?.lm && tsMs(roomMeta.lm) > latestLoadedTs) ||
        (roomLastMsgVisibleInMain &&
          !loadedMessages.some((message) => message._id === roomLastMsg._id)));

    if (!wasHistoryLoaded || hasNewerRoomActivity) {
      const type = subMeta?.t ?? roomMeta?.t ?? 'c';
      let history: RcMessage[];
      try {
        history = await rest.getHistory(rid, type, HISTORY_PAGE);
      } catch (err) {
        if (!wasHistoryLoaded) throw err;
        history = [];
      }
      if (history.length > 0 || !wasHistoryLoaded) {
        enqueueAttachmentArchives(
          history,
          subMeta?.fname || subMeta?.name ||
            roomMeta?.fname || roomMeta?.name || t('chat.common.conversation'),
        );
        // 用户快速切过很多房间时，旧请求可能在该房间已被淘汰后才返回。
        // 不再保留的房间由下次打开重新加载，避免迟到响应绕过内存上限。
        if (
          !canApplyRetainedRoomResult(
            requestGeneration,
            retainedRoomGeneration,
            retainedRoomOrder,
            rid,
          )
        ) {
          return;
        }
        const existing = (get().messages[rid] ?? []).filter(
          (message) => !isLanControlMessage(message.msg),
        );
        // 历史中可能包含旧版本发送的 LAN 控制消息；先过滤，再将服务端最新一页覆盖合并到本地列表，
        // 既保留此前上翻加载的更早历史与刚收到的实时消息，又能补齐断线/漏推期间的新消息与编辑。
        const freshHistory = history.filter((message) => !isLanControlMessage(message.msg));
        let merged = existing.slice();
        for (const m of freshHistory) merged = upsertMessage(merged, m);
        merged.sort((a, b) => messageTime(a) - messageTime(b));
        set({
          messages: { ...get().messages, [rid]: merged },
          historyLoaded: { ...get().historyLoaded, [rid]: true },
          ...(wasHistoryLoaded
            ? {}
            : { hasMore: { ...get().hasMore, [rid]: history.length >= HISTORY_PAGE } }),
        });
        recordMessageScrollDiagnostic({
          rid,
          generation: transaction.generation,
          entry: transaction.entry,
          phase: 'history',
          historyLoaded: true,
          messageCount: merged.length,
          stickToBottom: transaction.entry === 'latest',
          userIntent: false,
          jumpVisible: false,
        });
      }
    }
    if (get().subscriptions[rid]) scheduleMarkRead(rid);
    scheduleReceiptRefresh(rid);
  },

  openThread: async (mid) => {
    const rid = get().activeRid;
    if (!rid) return;
    const panel = { kind: 'thread' as const, mid };
    set({ rightPanel: panel });
    const knownRoot = get().messages[rid]?.find((m) => m._id === mid)
      ?? get().messageScrollTransaction?.context?.find((m) => m._id === mid);
    // chat.getThreadMessages 只保证返回回复。单独保留远处的根消息，不改变房间历史游标。
    const [root, replies] = await Promise.all([
      knownRoot ?? rest.getMessage(mid).catch(() => null),
      rest.getThreadMessages(mid).catch((error: unknown) => {
        if (get().rightPanel === panel) toast.error(error, t('chat.store.loadThreadFailed'));
        return [];
      }),
    ]);
    const snapshot = get();
    if (snapshot.activeRid !== rid || snapshot.rightPanel !== panel) return;
    const threadMessages = replies.filter((message) => message.rid === rid && message.tmid === mid);
    enqueueAttachmentArchives(
      threadMessages,
      snapshot.subscriptions[rid]?.fname || snapshot.subscriptions[rid]?.name ||
        snapshot.rooms[rid]?.fname || snapshot.rooms[rid]?.name || t('chat.common.conversation'),
    );
    let list = snapshot.messages[rid] ?? [];
    for (const m of threadMessages) {
      if (!isLanControlMessage(m.msg)) list = upsertMessage(list, m);
    }
    set({
      messages: { ...snapshot.messages, [rid]: [...list].sort((a, b) => messageTime(a) - messageTime(b)) },
      rightPanel: { ...panel, root: root?.rid === rid ? root : null },
    });
  },

  toggleThreadFollow: async (mid, follow) => {
    const rid = get().activeRid;
    try {
      if (follow) await rest.followMessage(mid);
      else await rest.unfollowMessage(mid);

      const userId = useAuth.getState().user?._id ?? loadStoredAuth()?.userId;
      if (rid && userId) {
        set(updateLoadedMessage(get(), rid, mid, (message) => {
          const replies = new Set(message.replies ?? []);
          if (follow) replies.add(userId);
          else replies.delete(userId);
          return { ...message, replies: [...replies] };
        }));
      }
      toast.success(follow ? t('chat.store.threadFollowed') : t('chat.store.threadUnfollowed'));
      return true;
    } catch (error) {
      toast.error(error, follow ? t('chat.store.threadFollowFailed') : t('chat.store.threadUnfollowFailed'));
      return false;
    }
  },

  setPanel: (panel) => set({ rightPanel: panel }),

  loadOlder: async () => {
    const rid = get().activeRid;
    if (!rid || get().hasMore[rid] === false) return 0;
    const list = get().messages[rid] ?? [];
    const oldest = list.find((m) => !m.tmid) ?? list[0];
    if (!oldest) return 0;
    const type = get().subscriptions[rid]?.t ?? get().rooms[rid]?.t ?? 'c';
    const older = await rest.getHistory(
      rid,
      type,
      HISTORY_PAGE,
      new Date(tsMs(oldest.ts)).toISOString(),
    );
    const snapshot = get();
    enqueueAttachmentArchives(
      older,
      snapshot.subscriptions[rid]?.fname || snapshot.subscriptions[rid]?.name ||
        snapshot.rooms[rid]?.fname || snapshot.rooms[rid]?.name || t('chat.common.conversation'),
    );
    let merged = get().messages[rid] ?? [];
    for (const m of older) {
      if (!isLanControlMessage(m.msg)) merged = upsertMessage(merged, m);
    }
    merged.sort((a, b) => messageTime(a) - messageTime(b));
    set({
      messages: { ...get().messages, [rid]: merged },
      hasMore: { ...get().hasMore, [rid]: older.length >= HISTORY_PAGE },
    });
    return older.length;
  },

  // 缓存里已有成员列表就不再请求；force 只在明确知道服务端已经变了时用
  // （群人数变化、邀请成功），它会作废在途请求，保证拿到的是本次快照。
  refreshMembers: (rid) => get().loadMembers(rid, { force: true }),

  loadMembers: async (rid, options) => {
    const force = options?.force === true;
    const cached = get().members[rid];
    if (!force && cached && !get().memberErrors[rid]) return cached;
    const type = get().subscriptions[rid]?.t ?? get().rooms[rid]?.t ?? 'c';
    const version = force ? invalidateMemberRequests(rid) : memberVersion(rid);
    try {
      const snapshot = await requestMemberSnapshot(rid, type, version);
      if (memberVersion(rid) !== version) return get().members[rid] ?? snapshot;
      const members = applyPendingMemberChanges(rid, snapshot, true);
      const errs = { ...get().memberErrors };
      delete errs[rid];
      set({ members: { ...get().members, [rid]: members }, memberErrors: errs });
      return members;
    } catch (err) {
      if (memberVersion(rid) !== version) return get().members[rid] ?? [];
      // 保留已有缓存，让其它调用方继续可用；同时记录原因，使成员面板能区分
      // 「拉取失败」和「群里真没人」(P1-11)。
      set({
        memberErrors: { ...get().memberErrors, [rid]: humanError(err, t('chat.store.loadMembersFailed')) },
      });
      return get().members[rid] ?? [];
    }
  },

  send: async (text, opts) => {
    const rid = opts?.rid ?? get().activeRid;
    const preserveWhitespace = opts?.preserveWhitespace === true;
    const normalized = preserveWhitespace ? text : text.trim();
    const me = useAuth.getState().user;
    if (!rid || !normalized.trim() || !me) return undefined;
    const explicitClientId = opts?.clientId;
    const clientId = safeMessageId(explicitClientId);
    if (explicitClientId !== undefined && !clientId) {
      return {
        id: explicitClientId,
        delivery: 'failed',
        reason: t('chat.store.invalidMessageId'),
      };
    }

    // 引用回复：文本前缀消息链接，服务端展开为引用附件。
    // 必须 await 到服务端真正的 Site_Url——缓存没热时 siteUrlSync 会回退到
    // getServerBase()，与服务端 Site_Url 不一致就不展开（issue #9）。
    const rawFullText = opts?.quote
      ? quoteLinkPrefix(opts.quote, get().subscriptions, await ensureSiteUrl()) + normalized
      : normalized;
    const fullText = usePrefs.getState().prefs.rcxAutoFormatMixedLanguage
      ? formatMixedLanguageText(rawFullText)
      : rawFullText;
    const expectsAgentReply = agentReplyNotificationTracker.expect(rid, fullText);

    // 超长消息按服务端 Message_MaxAllowedSize 自动分段发送，而不是整条被 400 拒绝
    // （issue #349）。引用前缀已经在 fullText 里，拆分后自然只落在第一段；
    // 不超长时 chunks[0] === fullText，走原有路径零行为变化。
    const chunks = toSendableMessageChunks(fullText, await messageMaxAllowedSize());
    const firstChunk = chunks[0] ?? fullText;

    // 乐观上屏：秒回显，pending 状态等服务器确认。
    // _id 由客户端生成并随请求提交 —— WS 回声先到时同 id 被 upsert 合并，
    // 不会「同一条显示两遍」；504 但服务端已落库时重试同 id 也不会发出第二条。
    const resolvedClientId = clientId ?? randomMessageId();

    const sendRemainingChunks = async (): Promise<string | null> => {
      // 后续分段：各自生成新 id 顺序发送，WS 回声按 id 合并不会重复上屏。
      // 中途失败即停止：已发出的段不回滚，剩余段不再发送（issue #349）。
      for (let index = 1; index < chunks.length; index += 1) {
        const chunkId = randomMessageId();
        rememberLocalMessage(chunkId);
        try {
          const chunkMessage = await rest.sendMessageRaw({
            _id: chunkId,
            rid,
            msg: chunks[index] ?? '',
            ...(opts?.tmid ? { tmid: opts.tmid } : {}),
          });
          set({
            messages: {
              ...get().messages,
              [rid]: upsertMessage(get().messages[rid] ?? [], chunkMessage),
            },
          });
        } catch (chunkError) {
          const reason = t('chat.store.chunkSendFailed', {
            index: index + 1,
            total: chunks.length,
            error: humanError(chunkError, t('chat.store.sendFailed')),
          });
          toast.show({ kind: 'error', message: reason });
          return reason;
        }
      }
      return null;
    };

    rememberLocalMessage(resolvedClientId);
    const temp: RcMessage = {
      _id: resolvedClientId,
      rid,
      msg: firstChunk,
      ts: new Date().toISOString(),
      u: { _id: me._id, username: me.username, name: me.name },
      ...(opts?.tmid ? { tmid: opts.tmid } : {}),
      ...(opts?.quote ? { attachments: [localQuoteAttachment(opts.quote)] } : {}),
      pending: true,
    };
    set({
      messages: { ...get().messages, [rid]: upsertMessage(get().messages[rid] ?? [], temp) },
      ...(!opts?.tmid && get().activeRid === rid ? { scrollNonce: get().scrollNonce + 1 } : {}),
    });
    // 发送即视为停止输入
    void realtime.call('stream-notify-room', `${rid}/user-activity`, me.username, []).catch(() => {});

    try {
      const msg = await rest.sendMessageRaw({
        _id: resolvedClientId,
        rid,
        msg: firstChunk,
        ...(opts?.tmid ? { tmid: opts.tmid } : {}),
      });
      set({ messages: { ...get().messages, [rid]: upsertMessage(get().messages[rid] ?? [], msg) } });
      useOnboarding.getState().markChecklist('sentMessage');
      const remainingFailure = await sendRemainingChunks();
      if (remainingFailure) {
        return { id: resolvedClientId, delivery: 'failed' as const, reason: remainingFailure };
      }
      scheduleReceiptRefresh(rid);
      return { id: resolvedClientId, delivery: 'server' as const };
    } catch (err) {
      const uncertain = isUncertainSendError(err);
      let delivery: ChatSendResult['delivery'] = uncertain ? 'unknown' : 'failed';
      let reason = uncertain
        ? t('chat.store.sendUncertain')
        : humanError(err, t('chat.store.sendFailed'));
      if (uncertain) {
        // 8.6.1 对重复 _id 会只保留一条但返回 500；先按 id 回查，避免把已成功的消息
        // 又转成 LAN 离线消息或未知态。
        try {
          const existing = await rest.getMessage(resolvedClientId);
          if (existing.rid === rid && existing.msg === firstChunk) {
            set({
              messages: {
                ...get().messages,
                [rid]: upsertMessage(get().messages[rid] ?? [], existing),
              },
            });
            useOnboarding.getState().markChecklist('sentMessage');
            const remainingFailure = await sendRemainingChunks();
            if (remainingFailure) {
              return { id: resolvedClientId, delivery: 'failed' as const, reason: remainingFailure };
            }
            scheduleReceiptRefresh(rid);
            return { id: resolvedClientId, delivery: 'server' as const };
          }
          if (existing.rid === rid && existing.msg !== firstChunk) {
            delivery = 'failed';
            reason = t('chat.store.duplicateIdMismatch');
          } else if (existing.rid !== rid) {
            delivery = 'failed';
            reason = t('chat.store.duplicateIdOtherRoom');
          }
        } catch {
          /* 服务端不可达或确实未落库，继续判断 LAN 降级 */
        }
      }

      // 只对**仍是 pending** 的那条标失败：WS 回声可能已抢先把 temp 替换成真实消息
      //（同 _id、无 pending 字段），此时其实发送成功了，不能给它扣一顶失败的帽子。
      const cur = get().messages[rid] ?? [];
      const stillPending = cur.some((m) => m._id === resolvedClientId && m.pending);
      if (!stillPending) {
        const currentMessage = findMessageById(get().messages, resolvedClientId);
        if (currentMessage?.rid === rid && currentMessage.msg === firstChunk) {
          useOnboarding.getState().markChecklist('sentMessage');
          const remainingFailure = await sendRemainingChunks();
          if (remainingFailure) {
            return { id: resolvedClientId, delivery: 'failed' as const, reason: remainingFailure };
          }
          scheduleReceiptRefresh(rid);
          return { id: resolvedClientId, delivery: 'server' as const };
        }
        delivery = currentMessage ? 'failed' : 'unknown';
        reason = !currentMessage
          ? t('chat.store.sendUncertain')
          : currentMessage.rid !== rid
            ? t('chat.store.duplicateIdOtherRoom')
            : t('chat.store.duplicateIdMismatch');
      }
      set({
        messages: {
          ...get().messages,
          [rid]: cur.map((m) =>
            m._id === resolvedClientId && m.pending ? { ...m, pending: false, failed: true } : m,
          ),
        },
      });
      if (expectsAgentReply) agentReplyNotificationTracker.cancel(rid);
      toast.show({
        kind: 'error',
        message: reason,
        ...(explicitClientId === undefined
          ? { action: { label: t('common.retry'), onClick: () => void get().resendMessage(resolvedClientId) } }
          : {}),
      });
      return {
        id: resolvedClientId,
        delivery,
        reason,
      };
    }
  },

  runSlash: async (command, params, tmid) => {
    const rid = get().activeRid;
    if (!rid) return;
    const local = kernelRegistry
      .get('composer.command')
      .find((candidate) => candidate.name.toLowerCase() === command.toLowerCase());
    if (local) {
      try {
        await local.run({ rid, params, ...(tmid ? { tmid } : {}) });
      } catch (err) {
        toast.error(err, t('chat.store.slashFailed', { command }));
      }
      return;
    }
    // 客户端有实现的命令：纯文本直发、参数化命令打开 GUI、hide 直接执行。
    // 转发型（forward）落到下面的服务端分支。
    const action = resolveClientCommand(command, params, rid);
    if (action) {
      try {
        if (action.type === 'send') {
          await get().send(action.text, { rid, ...(tmid ? { tmid } : {}) });
        } else if (action.type === 'open') {
          useCommandUi.getState().open(action.dialog);
        } else if (action.type === 'panel') {
          get().setPanel({ kind: action.panel });
        } else if (action.type === 'hideConv') {
          const conv = get().subscriptions[action.rid];
          if (conv) {
            await get().hideConv({ rid: conv.rid, name: conv.fname || conv.name, type: conv.t });
          } else {
            toast.info(t('chat.store.alreadyHidden'));
          }
        }
        if (action.type !== 'forward') return;
      } catch (err) {
        toast.error(err, t('chat.store.slashFailed', { command }));
        return;
      }
    }
    // 认不出来的命令**不发**。以前会把 `/kick @张三` 原样广播给全群——
    // 打错一个字母就变成公开处刑，宁可让用户看见「没有这个命令」。
    if (!action && !findCommand(get().slashCommands, command)) {
      // 建议基于合并后的完整命令表（服务端 + 应用 + 客户端注册表），别漏了本地命令
      const hint = nearestCommand(command, composerCommands(get().slashCommands));
      toast.show({
        kind: 'error',
        message: hint
          ? t('chat.store.unknownSlashWithHint', { command, hint })
          : t('chat.store.unknownSlash', { command }),
      });
      return;
    }
    try {
      await rest.runCommand(command, rid, params, tmid);
      // 命令的结果由服务端产生（发消息 / 改房间 / 踢人），走实时流回来，这里不用管
    } catch (err) {
      toast.error(err, t('chat.store.slashFailed', { command }));
    }
  },

  resendMessage: async (tempId) => {
    // 用消息自身的 rid：用户可能已切换到别的会话
    const rid = Object.keys(get().messages).find((r) =>
      (get().messages[r] ?? []).some((m) => m._id === tempId),
    );
    if (!rid) return;
    const failed = (get().messages[rid] ?? []).find((m) => m._id === tempId);
    // 只重发仍是失败态的：WS 回声若已把它替换成真实消息，说明其实发出去了
    if (!failed || !failed.failed) return;
    const messageText = usePrefs.getState().prefs.rcxAutoFormatMixedLanguage
      ? formatMixedLanguageText(failed.msg)
      : failed.msg;
    rememberLocalMessage(tempId);
    set({
      messages: {
        ...get().messages,
        [rid]: (get().messages[rid] ?? []).map((m) =>
          m._id === tempId ? { ...m, msg: messageText, pending: true, failed: false } : m,
        ),
      },
    });
    const expectsAgentReply = agentReplyNotificationTracker.expect(rid, messageText);
    try {
      // 附件是本地展示用的，不随重发提交（引用信息已在消息文本前缀里）。
      // 沿用同一个 _id：上次其实已落库时（504 但服务端收到了），同 id 不会发出第二条。
      const msg = await rest.sendMessageRaw({
        _id: tempId,
        rid,
        msg: messageText,
        ...(failed.tmid ? { tmid: failed.tmid } : {}),
      });
      set({ messages: { ...get().messages, [rid]: upsertMessage(get().messages[rid] ?? [], msg) } });
    } catch {
      // 同 send()：回声已替换成真实消息（无 pending 字段）就不再标失败
      const cur = get().messages[rid] ?? [];
      if (!cur.some((m) => m._id === tempId && m.pending)) return;
      if (expectsAgentReply) agentReplyNotificationTracker.cancel(rid);
      set({
        messages: {
          ...get().messages,
          [rid]: cur.map((m) =>
            m._id === tempId && m.pending ? { ...m, pending: false, failed: true } : m,
          ),
        },
      });
    }
  },

  discardMessage: (tempId) => {
    const rid = Object.keys(get().messages).find((r) =>
      (get().messages[r] ?? []).some((m) => m._id === tempId),
    );
    if (!rid) return;
    set({
      messages: {
        ...get().messages,
        [rid]: (get().messages[rid] ?? []).filter((m) => m._id !== tempId),
      },
    });
  },

  setReplyTo: (msg) => set({ replyTo: msg }),

  jumpToMessage: async (mid, rid) => {
    const targetRid = rid ?? get().activeRid;
    if (!targetRid) return;

    // 消息定位是独立事务，优先级高于普通打开后的贴底；同一房间也要生成新 generation。
    const opening = get().openRoom(targetRid, { entry: 'locate', messageId: mid });
    const generation = get().messageScrollTransaction?.generation;
    if (generation === undefined) {
      await opening;
      return;
    }
    const isCurrent = () => messageScrollTransactionMatches(
      get().messageScrollTransaction,
      generation,
      targetRid,
      'locate',
      mid,
    );

    // 通知里的房间可能已经过时。即使该房间的历史请求失败，也按消息 ID 查真实房间。
    await opening.catch(() => undefined);
    if (!isCurrent()) return;
    const cached = get().messages[targetRid]?.find((message) => message._id === mid);
    try {
      const target = cached ?? await rest.getMessage(mid);
      if (!isCurrent()) return;
      if (!target || target._id !== mid) throw new Error(t('chat.store.messageNotFound'));
      if (target.rid !== targetRid) return get().jumpToMessage(mid, target.rid);
      if (target.tmid) {
        if (!cached) {
          set({ messages: { ...get().messages, [targetRid]: upsertMessage(get().messages[targetRid] ?? [], target) } });
        }
        await get().openThread(target.tmid);
        const panel = get().rightPanel;
        if (!isCurrent() || panel?.kind !== 'thread' || panel.mid !== target.tmid) return;
      } else if (!cached) {
        const transaction = get().messageScrollTransaction!;
        const context = await loadMessageContext(target, roomTypeOf(get(), targetRid));
        if (!isCurrent()) return;
        set({ messageScrollTransaction: { ...transaction, context } });
      }
    } catch (error) {
      if (isCurrent()) {
        get().scrollToLatest();
        toast.error(error, t('chat.store.locateMessageFailed'));
      }
      return;
    }
    set({ highlightMid: mid });
    setTimeout(() => {
      if (isCurrent() && get().highlightMid === mid) set({ highlightMid: null });
    }, 2600);
  },

  emitTyping: () => {
    const rid = get().activeRid;
    const me = useAuth.getState().user;
    if (!rid || !me) return;
    const now = Date.now();
    if (now - lastTypingEmit < 3000) return; // 节流
    lastTypingEmit = now;
    void realtime
      .call('stream-notify-room', `${rid}/user-activity`, me.username, ['user-typing'])
      .catch(() => {});
  },

  refreshReceipts: async (rid) => {
    const requestGeneration = retainedRoomGeneration;
    const me = useAuth.getState().user;
    if (!me || !receiptsSupported) return;
    const list = (get().messages[rid] ?? []).filter(
      (m) => !m.tmid && !m.t && !m.pending && !m.failed,
    );
    const lastOwn = [...list].reverse().find((m) => m.u._id === me._id);
    if (!lastOwn) return;
    try {
      const receipts = await rest.getReadReceipts(lastOwn._id);
      const users = receipts
        .filter((r) => r.user?._id !== me._id)
        .map((r) => ({ username: r.user?.username ?? '', name: r.user?.name }));
      if (
        !canApplyRetainedRoomResult(
          requestGeneration,
          retainedRoomGeneration,
          retainedRoomOrder,
          rid,
        )
      ) {
        return;
      }
      set({ readReceipts: { ...get().readReceipts, [rid]: { mid: lastOwn._id, users } } });
    } catch (err) {
      // 社区版 / 未开启回执：停止后续请求，功能静默降级
      const raw = err instanceof Error ? err.message : '';
      if (/enterprise|not-allowed|not allowed|disabled/i.test(raw)) receiptsSupported = false;
    }
  },

  inviteMembers: async (rid, users) => {
    const type = get().subscriptions[rid]?.t ?? get().rooms[rid]?.t ?? 'c';

    /**
     * 直聊没法「加人」—— Rocket.Chat 根本没有这个 API
     * （channels.invite / groups.invite / im.invite 对 DM 房间全部报错）。
     * 官方客户端和 Slack 的多人私聊一样：拉新人 = 新建一个包含所有人的会话。
     * 原会话保留，历史消息留在那边。
     */
    if (type === 'd') {
      const existing = await get().loadMembers(rid);
      const me = useAuth.getState().user?.username;
      const usernames = [
        ...new Set([...existing.map((u) => u.username), ...users.map((u) => u.username)]),
      ].filter((u) => u && u !== me);
      // startDM 会跳进新会话，返回值就是新房间的 id
      const targetRid = await get().startDM(usernames);
      // 新会话是空的、且 RC 不会给任何「承接自旧会话」的提示，用户很容易以为记录丢了。
      // 所以这里直接给一个「把原会话记录带过来」的入口（30 / 100 / 全部）。
      toast.show({
        kind: 'info',
        message: t('chat.store.newGroupDmCreated', {
          name: get().subscriptions[rid]?.fname || get().subscriptions[rid]?.name || t('chat.store.directMessageFallback'),
        }),
        // 给操作按钮留足点击时间（默认 info 只停 2.8 秒）
        duration: 12_000,
        action: { label: t('chat.store.bringHistoryAction'), onClick: () => openHistoryCopy({ sourceRid: rid, targetRid }) },
      });
      return;
    }

    for (const u of users) {
      await rest.inviteToRoom(rid, type, u._id);
    }
    // 邀请接口成功即代表这些用户已经是成员。服务端成员列表在高并发时可能短暂滞后，
    // 直接清缓存并立刻重拉会偶发把刚邀请的人漏掉（issue #23）。刷新成功时以
    // 服务器结果为准并补上本次邀请；只有刷新失败才退回旧缓存。这样既能立即显示
    // 新人，也不会把其他管理员刚移除的旧成员重新塞回来。
    stageMemberAdds(rid, users);
    const version = invalidateMemberRequests(rid);
    const optimistic = applyPendingMemberChanges(rid, get().members[rid] ?? []);
    set({ members: { ...get().members, [rid]: optimistic } });

    let refreshed: RcUser[] | null = null;
    let refreshError: string | null = null;
    try {
      refreshed = await requestMemberSnapshot(rid, type, version);
    } catch (err) {
      // 邀请本身已经成功；刷新失败时保留旧缓存并乐观加入新人。
      refreshError = humanError(err, t('chat.store.refreshMembersFailed'));
    }
    if (memberVersion(rid) !== version) return;
    const nextMembers = applyPendingMemberChanges(
      rid,
      refreshed ?? get().members[rid] ?? [],
      refreshed !== null,
    );
    const memberErrors = { ...get().memberErrors };
    if (refreshError) memberErrors[rid] = refreshError;
    else delete memberErrors[rid];
    const room = get().rooms[rid];
    set({
      members: { ...get().members, [rid]: nextMembers },
      memberErrors,
      ...(room
        ? {
            rooms: {
              ...get().rooms,
              [rid]: {
                ...room,
                usersCount:
                  refreshed === null
                    ? Math.max(room.usersCount ?? 0, nextMembers.length)
                    : nextMembers.length,
              },
            },
          }
        : {}),
    });
    toast.success(
      users.length === 1
        ? t('chat.store.memberAddedSingle', { name: users[0].name || users[0].username })
        : tp(users.length, 'chat.store.memberAddedOne', 'chat.store.memberAddedOther'),
    );
  },

  editMessage: async (msgId, text) => {
    const rid = get().activeRid;
    if (!rid || !text.trim()) return;
    try {
      const updated = await rest.updateMessage(rid, msgId, text.trim());
      set(updateLoadedMessage(get(), rid, msgId, () => updated));
    } catch (err) {
      toast.error(err, t('chat.store.editFailed'));
    }
  },

  deleteMessage: async (message) => {
    const { _id: msgId, rid } = message;
    try {
      await rest.deleteMessage(rid, msgId);
      set(updateLoadedMessage(get(), rid, msgId, () => null));
      const panel = get().rightPanel;
      if (panel?.kind === 'thread' && panel.mid === msgId) set({ rightPanel: null });
    } catch (err) {
      toast.error(err, t('chat.store.deleteFailed'));
    }
  },

  toggleReaction: async (messageId, emoji) => {
    try {
      await rest.react(messageId, emoji);
    } catch (err) {
      toast.error(err, t('chat.store.reactionFailed'));
    }
  },

  sendPoll: async (rid, poll) => {
    try {
      const message = await rest.sendMessageRaw({
        rid,
        msg: pollText(poll),
        attachments: [pollAttachment(poll)],
      });
      // 立即本地落卡，不等流推送（否则刚发的投票卡片会闪一下纯文本）
      const list = get().messages[rid];
      if (list && !list.some((m) => m._id === message._id)) {
        set({ messages: { ...get().messages, [rid]: [...list, message] } });
      }
    } catch (err) {
      toast.error(err, t('chat.store.pollCreateFailed'));
      throw err;
    }
  },

  votePoll: async (message, optionIndex) => {
    const parsed = pollFromMessage(message);
    if (!parsed) return;
    const { poll } = parsed;
    const my = useAuth.getState().user?.username;
    if (!my) return;
    if (pollIsClosed(poll, message)) {
      toast.info(t('chat.store.pollAlreadyClosed'));
      return;
    }
    const code = POLL_DIGIT_CODES[optionIndex];
    if (!code) return;
    const already = !!message.reactions?.[code]?.usernames.includes(my);
    try {
      // 单选：先撤掉本人在其他选项上的票（服务端一次只撤一个，逐个来）
      if (!poll.multi) {
        const others = POLL_DIGIT_CODES.filter(
          (c, i) => i !== optionIndex && message.reactions?.[c]?.usernames.includes(my),
        );
        for (const other of others) await rest.react(message._id, other, false);
      }
      await rest.react(message._id, code, !already);
      // 计票由服务端的消息更新流推回来，这里不做乐观改动，避免和流对账打架
    } catch (err) {
      toast.error(err, t('chat.store.pollVoteFailed'));
    }
  },

  closePoll: async (rid, messageId) => {
    const message = (get().messages[rid] ?? []).find((m) => m._id === messageId);
    if (!message || !pollFromMessage(message)) return;
    try {
      // 锁表情就是结束标记：chat.update 改附件会被服务端 schema 拒收，表情不会；
      // 消息更新流会把新回应推回来，卡片随即显示「已结束」。
      await rest.react(messageId, POLL_CLOSED_REACTION);
      toast.success(t('chat.store.pollClosed'));
    } catch (err) {
      toast.error(err, t('chat.store.pollCloseFailed'));
    }
  },

  ensureKanbanBoard: async (rid) => {
    // 先翻本地缓存，再翻最近历史，都没有才创建根消息
    const cached = findBoardRoot(get().messages[rid] ?? []);
    if (cached) return cached;
    try {
      const type = roomTypeOf(get(), rid);
      const history = await rest.getHistory(rid, type, 100);
      const found = findBoardRoot(history);
      if (found) return found;
    } catch {
      // 历史拉不到就当作还没有看板
    }
    const message = await rest.sendMessageRaw({
      rid,
      msg: t('chat.kanban.boardCreatedMsg'),
      attachments: [{ type: KANBAN_BOARD_TYPE, text: t('chat.kanban.boardTitle') }],
    });
    const list = get().messages[rid];
    if (list && !list.some((m) => m._id === message._id)) {
      set({ messages: { ...get().messages, [rid]: [...list, message] } });
    }
    return message;
  },

  addKanbanCard: async (rid, input) => {
    try {
      const board = await get().ensureKanbanBoard(rid);
      // 卡片 id 预生成并作为事件消息的 _id：事件重放时 cardId 就是消息 id
      const cardId = `kc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const column = input.column ?? 'todo';
      await rest.sendMessageRaw({
        rid,
        tmid: board._id,
        _id: cardId,
        msg: kanbanEventText({ op: 'create', title: input.title }),
        attachments: [
          kanbanEventAttachment({
            op: 'create',
            cardId,
            title: input.title,
            column,
            ...(input.sourceMid ? { sourceMid: input.sourceMid } : {}),
          }),
        ],
      });
      toast.success(t('chat.kanban.addedToBoard', { column: kanbanColumnName(column) }));
    } catch (err) {
      toast.error(err, t('chat.kanban.addFailed'));
      throw err;
    }
  },

  moveKanbanCard: async (rid, cardId, to, title) => {
    try {
      const board = await get().ensureKanbanBoard(rid);
      await rest.sendMessageRaw({
        rid,
        tmid: board._id,
        msg: kanbanEventText({ op: 'move', title, column: to }),
        attachments: [kanbanEventAttachment({ op: 'move', cardId, column: to })],
      });
    } catch (err) {
      toast.error(err, t('chat.kanban.moveFailed'));
    }
  },

  removeKanbanCard: async (rid, cardId, title) => {
    try {
      const board = await get().ensureKanbanBoard(rid);
      await rest.sendMessageRaw({
        rid,
        tmid: board._id,
        msg: kanbanEventText({ op: 'remove', title }),
        attachments: [kanbanEventAttachment({ op: 'remove', cardId })],
      });
      toast.success(t('chat.kanban.removedCard'));
    } catch (err) {
      toast.error(err, t('chat.kanban.removeFailed'));
    }
  },

  ensureOncallBoard: async (rid) => {
    const cached = findOncallRoot(get().messages[rid] ?? []);
    if (cached) return cached;
    try {
      const type = roomTypeOf(get(), rid);
      const history = await rest.getHistory(rid, type, 100);
      const found = findOncallRoot(history);
      if (found) return found;
    } catch {
      // 同看板：历史拉不到就当作还没有
    }
    const message = await rest.sendMessageRaw({
      rid,
      msg: t('chat.oncall.boardCreatedMsg'),
      attachments: [{ type: ONCALL_BOARD_TYPE, text: t('chat.oncall.boardTitle') }],
    });
    const list = get().messages[rid];
    if (list && !list.some((m) => m._id === message._id)) {
      set({ messages: { ...get().messages, [rid]: [...list, message] } });
    }
    return message;
  },

  addOncallShift: async (rid, shift) => {
    try {
      const board = await get().ensureOncallBoard(rid);
      const shiftId = `os-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      await rest.sendMessageRaw({
        rid,
        tmid: board._id,
        _id: shiftId,
        msg: oncallEventText({ op: 'add', shift: { id: shiftId, ...shift } }),
        attachments: [
          oncallEventAttachment({
            op: 'add',
            shiftId,
            date: shift.date,
            shift: shift.shift,
            username: shift.username,
          }),
        ],
      });
      toast.success(t('chat.oncall.addedShift', { date: shift.date, shift: shift.shift, username: shift.username }));
    } catch (err) {
      toast.error(err, t('chat.oncall.addFailed'));
      throw err;
    }
  },

  removeOncallShift: async (rid, shiftId) => {
    try {
      const board = await get().ensureOncallBoard(rid);
      await rest.sendMessageRaw({
        rid,
        tmid: board._id,
        msg: oncallEventText({ op: 'remove' }),
        attachments: [oncallEventAttachment({ op: 'remove', shiftId })],
      });
      toast.success(t('chat.oncall.removedShift'));
    } catch (err) {
      toast.error(err, t('chat.oncall.removeFailed'));
    }
  },

  publishOncall: async (rid, shifts) => {
    try {
      await rest.sendMessage(rid, oncallSummaryText(shifts));
      toast.success(t('chat.oncall.published'));
    } catch (err) {
      toast.error(err, t('chat.oncall.publishFailed'));
      throw err;
    }
  },

  togglePin: async (msg) => {
    // RC 置顶/取消置顶不会推送消息更新事件，本地乐观更新 pinned 标志
    const rid = msg.rid;
    const apply = (value: boolean) => {
      set(updateLoadedMessage(get(), rid, msg._id, (message) => ({ ...message, pinned: value })));
    };
    apply(!msg.pinned);
    try {
      if (msg.pinned) await rest.unpinMessage(msg._id);
      else await rest.pinMessage(msg._id);
      toast.success(msg.pinned ? t('chat.store.unpinned') : t('chat.store.pinned'));
    } catch (err) {
      apply(!!msg.pinned); // 失败回滚
      toast.error(err, msg.pinned ? t('chat.store.unpinFailed') : t('chat.store.pinFailed'));
    }
  },

  reconcilePinned: async (rid) => {
    const pinned = await rest.getPinnedMessages(rid, 100);
    const ids = new Set(pinned.map((m) => m._id));
    const list = get().messages[rid];
    if (list) {
      let changed = false;
      const next = list.map((m) => {
        const value = ids.has(m._id);
        if (!!m.pinned === value) return m;
        changed = true;
        return { ...m, pinned: value };
      });
      if (changed) set({ messages: { ...get().messages, [rid]: next } });
    }
    return pinned;
  },

  toggleStar: async (msg) => {
    // 与置顶同理：服务器不推送星标变更，本地乐观更新
    const rid = msg.rid;
    const auth = loadStoredAuth();
    const mine = { _id: auth?.userId ?? '' };
    const starred = msg.starred?.some((s) => s._id === mine._id);
    const apply = (value: boolean) => {
      set(updateLoadedMessage(get(), rid, msg._id, (message) => ({
        ...message,
        starred: value
          ? [...(message.starred ?? []), mine]
          : (message.starred ?? []).filter((user) => user._id !== mine._id),
      })));
    };
    apply(!starred);
    try {
      if (starred) await rest.unstarMessage(msg._id);
      else await rest.starMessage(msg._id);
      toast.success(starred ? t('chat.store.unstarred') : t('chat.store.starred'));
    } catch (err) {
      apply(!!starred);
      toast.error(err, starred ? t('chat.store.unstarFailed') : t('chat.store.starFailed'));
    }
  },

  toggleFavorite: async (conv) => {
    try {
      await rest.favoriteRoom(conv.rid, !conv.favorite);
      toast.success(conv.favorite ? t('chat.store.unfavorited') : t('chat.store.favorited'));
    } catch (err) {
      toast.error(err, t('chat.store.favoriteFailed'));
    }
  },

  toggleMute: async (conv) => {
    try {
      await rest.muteRoom(conv.rid, !conv.muted);
      // rooms.saveNotification 不一定推送订阅变更，本地同步一份
      const sub = get().subscriptions[conv.rid];
      if (sub) {
        set({
          subscriptions: {
            ...get().subscriptions,
            [conv.rid]: { ...sub, disableNotifications: !conv.muted },
          },
        });
      }
      toast.success(conv.muted ? t('chat.store.unmuted') : t('chat.store.muted'));
    } catch (err) {
      toast.error(err, t('chat.store.muteFailed'));
    }
  },

  markConvRead: async (rid) => {
    try {
      await rest.markRead(rid);
    } catch (err) {
      toast.error(err, t('chat.store.markReadFailed'));
    }
  },

  hideConv: async (conv) => {
    try {
      await rest.hideRoom(conv.rid, conv.type);
      const sub = get().subscriptions[conv.rid];
      if (sub) {
        set({
          subscriptions: { ...get().subscriptions, [conv.rid]: { ...sub, open: false } },
        });
      }
      if (get().activeRid === conv.rid) set({ activeRid: null, rightPanel: null });
      toast.success(t('chat.store.convHidden', { name: conv.name }));
    } catch (err) {
      toast.error(err, t('chat.store.hideFailed'));
    }
  },

  restoreConv: async (conv) => {
    try {
      await rest.openRoom(conv.rid, conv.type);
      const sub = get().subscriptions[conv.rid];
      if (sub) {
        set({
          subscriptions: { ...get().subscriptions, [conv.rid]: { ...sub, open: true } },
        });
      }
      toast.success(t('chat.store.convRestored', { name: conv.name }));
    } catch (err) {
      toast.error(err, t('chat.store.restoreFailed'));
      throw err;
    }
  },

  saveRoomSettings: async (rid, settings) => {
    try {
      await rest.saveRoomSettings(rid, settings);
    } catch (err) {
      if (err instanceof RcApiError && err.errorType === 'error-invalid-room-name') {
        toast.error(new Error(t('chat.store.invalidRoomName')));
      } else {
        toast.error(err, t('chat.common.saveFailed'));
      }
      throw err;
    }

    if (settings.name !== undefined) {
      try {
        // RC 只返回保存状态。讨论修改 fname，普通群还可能生成新的 name，
        // 必须回读并同步会话订阅，不能把输入直接覆盖内部 name（issue #397）。
        const info = await rest.getRoomInfo(rid);
        set((state) => {
          const sub = state.subscriptions[rid];
          return {
            rooms: { ...state.rooms, [rid]: { ...state.rooms[rid], ...info, fname: info.fname } },
            subscriptions: sub ? {
              ...state.subscriptions,
              [rid]: { ...sub, name: info.name ?? sub.name, fname: info.fname },
            } : state.subscriptions,
          };
        });
      } catch {
        // 写入已经成功，不能提示保存失败或伪造未经确认的新名称。
        toast.info(t('chat.store.nameSavedRefreshFailed'));
        return;
      }
    } else {
      set((state) => {
        const room = state.rooms[rid];
        return room ? { rooms: { ...state.rooms, [rid]: { ...room, ...settings } } } : {};
      });
    }
    toast.success(t('chat.common.saved'));
  },

  // ---- 群管理 ----

  refreshRoomInfo: async (rid) => {
    try {
      const info = await rest.getRoomInfo(rid);
      const prev = get().rooms[rid];
      // 合并而不是替换：rooms.get 带的 lastMessage / lm 在 rooms.info 里没有，
      // 直接盖掉会把会话列表的「最后一条消息」抹空
      set({ rooms: { ...get().rooms, [rid]: { ...prev, ...info } } });
      return info;
    } catch {
      return get().rooms[rid] ?? null;
    }
  },

  openDiscussion: async (drid) => {
    const previousRid = get().activeRid;
    // 本地快照可能落后于服务端：先尽力刷新，避免把已加入的讨论误判成未订阅。
    if (!get().subscriptions[drid]) {
      try {
        await refreshSubsAndRooms(set);
      } catch {
        // 刷新失败不阻塞打开；后续仍可按未订阅讨论读取历史。
      }
    }
    // 讨论在未订阅时仍允许父房间成员读历史、发消息；先补齐类型，再统一走 openRoom，
    // 这样历史加载和实时订阅不会被旁路。
    if (!get().subscriptions[drid] && !get().rooms[drid]) {
      const info = await get().refreshRoomInfo(drid);
      if (!info) {
        toast.show({ kind: 'error', message: t('chat.store.openDiscussionFailed') });
        return;
      }
    }
    try {
      await get().openRoom(drid);
    } catch (err) {
      // 只回滚这次打开留下的状态，不能覆盖用户随后发起的其他导航。
      if (get().activeRid === drid) set({ activeRid: previousRid });
      toast.error(err, t('chat.store.openDiscussionFailed'));
    }
  },

  joinRoom: async (rid) => {
    try {
      try {
        await rest.joinRoom(rid);
      } catch (err) {
        // Rocket.Chat 旧版本没有 rooms.join：服务端返回 404，部分部署（反代/网关）对
        // 不支持的端点返回 405（issue #62）。两者都走 DDP joinRoom 兼容路径。
        const missingEndpoint =
          err instanceof RcApiError && (err.status === 404 || err.status === 405);
        if (!missingEndpoint) throw err;
        await realtime.call('joinRoom', rid);
      }
      // 加入不一定推订阅变更，主动刷新并重新打开讨论。
      await refreshSubsAndRooms(set);
      await get().openRoom(rid);
      toast.success(t('chat.store.joined'));
    } catch (err) {
      toast.error(err, t('chat.store.joinFailed'));
    }
  },

  loadRoomRoles: async (rid) => {
    const requestGeneration = retainedRoomGeneration;
    const type = roomTypeOf(get(), rid);
    // 单聊和多人聊天（都是 t='d'）没有角色一说，groups.roles 对它们直接 400
    if (type === 'd') return [];
    // 同一房间的并发请求合流：群信息面板和成员面板都会调，成员列表一变（比如踢完人）
    // effect 还会再跑一次 —— 不去重的话一次「群信息 → 群成员」要打三次 channels.roles
    const pending = rolesInflight.get(rid);
    if (pending) return pending;

    const p = (async () => {
      try {
        const roles = await rest.getRoomRoles(rid, type);
        if (
          canApplyRetainedRoomResult(
            requestGeneration,
            retainedRoomGeneration,
            retainedRoomOrder,
            rid,
          )
        ) {
          set({ roomRoles: { ...get().roomRoles, [rid]: roles } });
        }
        return roles;
      } catch {
        // 拿不到角色就当自己没权限，界面退回只读——不该因此报错打断用户
        return [];
      } finally {
        rolesInflight.delete(rid);
      }
    })();
    rolesInflight.set(rid, p);
    return p;
  },

  kickMember: async (rid, user) => {
    const type = roomTypeOf(get(), rid);
    try {
      await rest.kickFromRoom(rid, type, user._id);
      stageMemberRemoval(rid, user._id);
      invalidateMemberRequests(rid);
      set({
        members: {
          ...get().members,
          [rid]: applyPendingMemberChanges(rid, get().members[rid] ?? []),
        },
      });
      toast.success(t('chat.store.kickedMember', { name: user.name || user.username }));
    } catch (err) {
      toast.error(err, t('chat.store.kickFailed'));
    }
  },

  setMemberRole: async (rid, user, role, grant) => {
    const type = roomTypeOf(get(), rid);
    const label = role === 'owner' ? t('chat.role.owner') : role === 'moderator' ? t('chat.role.moderator') : t('chat.role.leader');
    try {
      await rest.setRoomRole(rid, type, user._id, role, grant);
      await get().loadRoomRoles(rid);
      toast.success(
        grant
          ? t('chat.store.roleGranted', { role: label, name: user.name || user.username })
          : t('chat.store.roleRevoked', { role: label, name: user.name || user.username }),
      );
    } catch (err) {
      toast.error(
        err,
        grant
          ? t('chat.store.roleGrantFailed', { role: label })
          : t('chat.store.roleRevokeFailed', { role: label }),
      );
    }
  },

  toggleMemberMute: async (rid, user) => {
    // 禁言名单只在 rooms.info 里，rooms.get 不一定带。拿不到就先补一次 ——
    // 否则 muted 恒为空，willMute 永远是 true，「解除禁言」点了还是禁言。
    let room = get().rooms[rid];
    if (!room?.muted) room = (await get().refreshRoomInfo(rid)) ?? room;

    const muted = room?.muted ?? [];
    const willMute = !muted.includes(user.username);
    try {
      await rest.muteUser(rid, user.username, willMute);
      // 禁言走的是斜杠命令，服务端不会推房间更新，本地自己维护 muted 列表
      const cur = get().rooms[rid];
      if (cur) {
        set({
          rooms: {
            ...get().rooms,
            [rid]: {
              ...cur,
              muted: willMute
                ? [...muted, user.username]
                : muted.filter((u) => u !== user.username),
            },
          },
        });
      }
      toast.success(
        willMute
          ? t('chat.store.memberMuted', { name: user.name || user.username })
          : t('chat.store.memberUnmuted', { name: user.name || user.username }),
      );
    } catch (err) {
      toast.error(err, willMute ? t('chat.store.memberMuteFailed') : t('chat.store.memberUnmuteFailed'));
    }
  },

  setRoomReadOnly: async (rid, readOnly) => {
    const type = roomTypeOf(get(), rid);
    const room = get().rooms[rid];
    try {
      await rest.setReadOnly(rid, type, readOnly);
      if (room) set({ rooms: { ...get().rooms, [rid]: { ...room, ro: readOnly } } });
      toast.success(readOnly ? t('chat.store.readOnlyEnabled') : t('chat.store.readOnlyDisabled'));
    } catch (err) {
      toast.error(err, t('chat.store.readOnlyFailed'));
    }
  },

  archiveConv: async (rid, archive) => {
    const type = roomTypeOf(get(), rid);
    const room = get().rooms[rid];
    try {
      await rest.archiveRoom(rid, type, archive);
      if (room) set({ rooms: { ...get().rooms, [rid]: { ...room, archived: archive } } });
      toast.success(archive ? t('chat.store.archived') : t('chat.store.unarchived'));
    } catch (err) {
      toast.error(err, archive ? t('chat.store.archiveFailed') : t('chat.store.unarchiveFailed'));
    }
  },

  deleteConv: async (rid) => {
    const type = roomTypeOf(get(), rid);
    const name = get().subscriptions[rid]?.fname ?? get().subscriptions[rid]?.name ?? t('chat.store.thisRoomFallback');
    try {
      await rest.deleteRoom(rid, type);
      // 服务端会推 subscriptions-changed，但先本地摘掉，别让用户盯着一个已经没了的群
      const subs = { ...get().subscriptions };
      const rooms = { ...get().rooms };
      delete subs[rid];
      delete rooms[rid];
      set({
        subscriptions: subs,
        rooms,
        ...(get().activeRid === rid ? { activeRid: null, rightPanel: null } : {}),
      });
      toast.success(t('chat.store.deletedConv', { name }));
    } catch (err) {
      toast.error(err, t('chat.store.deleteConvFailed'));
    }
  },

  leaveConv: async (conv) => {
    try {
      // DM 不能「退出」，只能隐藏
      if (conv.type === 'd') await rest.hideRoom(conv.rid, conv.type);
      else await rest.leaveRoom(conv.rid, conv.type);
      const subs = { ...get().subscriptions };
      delete subs[conv.rid];
      set({ subscriptions: subs });
      if (get().activeRid === conv.rid) set({ activeRid: null, rightPanel: null });
      toast.success(
        conv.type === 'd'
          ? t('chat.store.leftDmHidden', { name: conv.name })
          : t('chat.store.leftConv', { name: conv.name }),
      );
    } catch (err) {
      toast.error(err, t('chat.store.leaveFailed'));
    }
  },

  forwardMessage: async (msg, rids) => {
    const names = rids.map(
      (rid) => get().subscriptions[rid]?.fname || get().subscriptions[rid]?.name || t('chat.common.conversation'),
    );
    for (const rid of rids) {
      await forwardSingleMessage(msg, rid);
    }
    toast.success(
      rids.length === 1
        ? t('chat.store.forwardedSingleRoom', { name: names[0] })
        : tp(rids.length, 'chat.store.forwardedRoomsOne', 'chat.store.forwardedRoomsOther'),
    );
  },

  forwardMessages: async (msgs, rids, merge) => {
    // 按时间正序转发，保证目标会话里顺序和原会话一致
    const ordered = [...msgs].sort((a, b) => messageTime(a) - messageTime(b));
    const names = rids.map(
      (rid) => get().subscriptions[rid]?.fname || get().subscriptions[rid]?.name || t('chat.common.conversation'),
    );
    for (const rid of rids) {
      if (merge) {
        // 合并成一条「聊天记录」卡片：每条消息一个 attachment，AttachmentCard 的
        // 富文本分支会把 author_name + text 堆叠渲染成一块转发记录（无需服务端支持）
        await rest.sendMessageRaw({
          _id: randomMessageId(),
          rid,
          msg: tp(ordered.length, 'chat.store.mergedForwardHeaderOne', 'chat.store.mergedForwardHeaderOther'),
          attachments: mergedForwardAttachments(
            ordered.map((m) => ({
              text: stripQuotePrefix(stripAgentSessionMarker(m.msg || '')),
              ts: m.ts,
              attachments: m.attachments,
            })),
            ordered.every((message) => message.rid === rid),
          ),
        });
      } else {
        for (const m of ordered) {
          await forwardSingleMessage(m, rid);
        }
      }
    }
    toast.success(
      rids.length === 1
        ? tp(ordered.length, 'chat.store.forwardedCountSingleRoomOne', 'chat.store.forwardedCountSingleRoomOther', { name: names[0] })
        : ordered.length === 1
          ? t('chat.store.forwardedCountMultiRoomSingleMsg', { count: rids.length })
          : tp(rids.length, 'chat.store.forwardedCountMultiRoomOne', 'chat.store.forwardedCountMultiRoomOther', { msgs: ordered.length }),
    );
  },

  copyHistoryToRoom: async (sourceRid, targetRid, limit, options) => {
    if (sourceRid === targetRid) return { copied: 0, skipped: 0 };
    const source = get().subscriptions[sourceRid] ?? get().rooms[sourceRid];
    const type = source?.t ?? 'c';
    const site = await ensureSiteUrl();

    // 拉取：一页页往回翻，直到够 limit 条或到底（issue：#369 之后统一走 getHistory）
    const collected: RcMessage[] = [];
    let latest: string | undefined;
    for (let page = 0; page < 50; page += 1) {
      const batch = await rest.getHistory(sourceRid, type, COPY_PAGE_SIZE, latest);
      if (batch.length === 0) break;
      collected.push(...batch);
      const enough = limit > 0 && collected.filter(isCopyableMessage).length >= limit;
      if (enough || batch.length < COPY_PAGE_SIZE) break;
      if (collected.length >= COPY_ALL_CAP) break;
      // getHistory 已经翻成正序，最早的一条就是下一页的游标
      latest = batch[0]._id;
    }

    const candidates = selectRecent(collected, limit).filter(isCopyableMessage);
    const total = candidates.length;
    let copied = 0;
    for (const message of candidates) {
      if (options?.signal?.aborted) break;
      const text = stripQuotePrefix(stripAgentSessionMarker(message.msg ?? '')).trim();
      const prefix = quoteLinkPrefix(message, get().subscriptions, site);
      try {
        await rest.sendMessageRaw({
          _id: randomMessageId(),
          rid: targetRid,
          // 引用链接 + 正文：服务端会展开成官方引用块，发送人显示的是原作者
          msg: text ? `${prefix}${text}` : prefix.trim(),
        });
        copied += 1;
      } catch (error) {
        // 单条失败不该中断整批：继续复制剩下的，最后在提示里说明数量差异
        console.warn('[rcx] 复制聊天记录时有一条失败', error);
      }
      options?.onProgress?.(copied, total);
      if (COPY_SEND_INTERVAL_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, COPY_SEND_INTERVAL_MS));
      }
    }
    return { copied, skipped: total - copied };
  },

  enterSelectMode: (mid) => set({ selectMode: true, selectedMids: new Set([mid]) }),
  toggleSelectMid: (mid) => {
    const next = new Set(get().selectedMids);
    if (next.has(mid)) next.delete(mid);
    else next.add(mid);
    set({ selectedMids: next });
  },
  exitSelectMode: () => set({ selectMode: false, selectedMids: new Set() }),

  setDraft: (rid, text) => {
    const drafts = { ...get().drafts };
    if (text) drafts[rid] = text;
    else delete drafts[rid];
    set({ drafts });
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    } catch {
      /* 存储满时忽略 */
    }
    // 本地立即生效（离线也能用），同时防抖同步到服务端，让草稿跨设备可见
    scheduleDraftSync(rid, text);
  },

  startDM: async (usernames) => {
    const room = await rest.createDirectMessage(usernames);
    // 新建的直聊订阅可能是关闭状态，不显式 open 就不会出现在会话列表里
    await rest.openDirectMessage(room._id).catch(() => {});
    await refreshSubsAndRooms(set);
    await get().openRoom(room._id);
    useOnboarding.getState().markChecklist('startedConversation');
    return room._id;
  },

  createGroup: async (name, members, priv) => {
    const room = await rest.createGroup(name, members, priv);
    await refreshSubsAndRooms(set);
    await get().openRoom(room._id);
    useOnboarding.getState().markChecklist('startedConversation');
    toast.success(t('chat.store.groupCreated', { name }));
    return room._id;
  },

  createTeam: async (name, members, priv) => {
    const team = await rest.createTeam(name, members, priv);
    await refreshSubsAndRooms(set);
    await get().openRoom(team.roomId);
    useOnboarding.getState().markChecklist('startedConversation');
    toast.success(t('chat.store.teamCreated', { name }));
    return team.roomId;
  },

  // ---- 团队管理 ----

  loadTeamRooms: async (teamId) => {
    // listRooms 在真机（RC 8.6）上连团队创建者都拿到 0 条，所以走 listChildren：
    // 传 teamId 能列出团队房间，并且已经补上 teamMain（主频道标记）。
    return rest.listTeamRoomsViaChildren(teamId, 100);
  },

  loadTeamMembers: async (teamId) => rest.listTeamMembers(teamId, 200),

  loadTeamInfo: async (teamId) => rest.getTeamInfo(teamId),

  addTeamMembers: async (teamId, usernames) => {
    const users = await resolveUsersByUsername(usernames);
    if (users.length === 0) throw new Error(t('chat.store.noUsersToAdd'));
    await rest.addTeamMembers(teamId, users.map((user) => ({ userId: user._id })));
    await refreshSubsAndRooms(set);
    toast.success(tp(users.length, 'chat.store.teamMembersAddedOne', 'chat.store.teamMembersAddedOther'));
    return users.length;
  },

  removeTeamMember: async (teamId, userId) => {
    // 不传 rooms：服务端会把他从团队的所有房间里移除（团队语义下的「移除成员」）
    await rest.removeTeamMember(teamId, userId);
    await refreshSubsAndRooms(set);
    toast.success(t('chat.store.teamMemberRemoved'));
  },

  createTeamRoom: async (teamId, name, priv) => {
    // 两步法：REST 的 groups.create / channels.create **不接受 teamId**（schema 里有这个
    // 字段，但 handler 根本不读它，真机实测建出来的房间没有 teamId）。RC 客户端的做法
    // 是「先建普通房间，再 teams.addRooms 挂到团队下」，这里照做。
    const room = await rest.createGroup(name, [], priv);
    await rest.addTeamRooms(teamId, [room._id]);
    await refreshSubsAndRooms(set);
    await get().openRoom(room._id);
    toast.success(t('chat.store.teamRoomCreated', { name: room.fname || room.name || name }));
    return room._id;
  },

  addRoomsToTeam: async (teamId, roomIds) => {
    await rest.addTeamRooms(teamId, roomIds);
    await refreshSubsAndRooms(set);
    toast.success(tp(roomIds.length, 'chat.store.teamRoomsAddedOne', 'chat.store.teamRoomsAddedOther'));
    return roomIds.length;
  },

  removeRoomFromTeam: async (teamId, roomId) => {
    await rest.removeTeamRoom(teamId, roomId);
    await refreshSubsAndRooms(set);
    toast.success(t('chat.store.teamRoomRemoved'));
  },

  setTeamMainRoom: async (teamId, roomId) => {
    void teamId;
    await rest.updateTeamRoom(roomId, true);
    await refreshSubsAndRooms(set);
    toast.success(t('chat.store.teamMainSet'));
  },

  renameTeam: async (teamId, name) => {
    // updateRoom: true 让服务端把主频道的名字一起改掉，避免团队名与主频道名不一致
    await rest.updateTeam(teamId, { name, updateRoom: true });
    await refreshSubsAndRooms(set);
    toast.success(t('chat.store.teamRenamed'));
  },

  deleteTeam: async (teamId, roomsToRemove) => {
    await rest.deleteTeam(teamId, roomsToRemove);
    await refreshSubsAndRooms(set);
    toast.success(
      roomsToRemove && roomsToRemove.length > 0
        ? tp(roomsToRemove.length, 'chat.store.teamDeletedWithRoomsOne', 'chat.store.teamDeletedWithRoomsOther')
        : t('chat.store.teamDeletedKeepRooms'),
    );
  },

  leaveTeam: async (teamId) => {
    await rest.leaveTeam(teamId);
    await refreshSubsAndRooms(set);
    toast.success(t('chat.store.teamLeft'));
  },

  convertRoomToTeam: async (rid, type, teamName) => {
    // 团队名沿用房间名（服务端不接受自定义 teamName），所以这里的 teamName 只用于提示
    await rest.convertRoomToTeam(rid, type);
    await refreshSubsAndRooms(set);
    toast.success(t('chat.store.convertedToTeam', { name: teamName }));
  },

  addAllUsersToRoom: async (rid, type, activeUsersOnly = false) => {
    await rest.addAllUsersToRoom(rid, type, activeUsersOnly);
    await refreshSubsAndRooms(set);
    // 服务端批量加完人后，成员缓存必须作废重拉：否则面板还是旧的几个人
    invalidateMemberRequests(rid);
    await get().loadMembers(rid, { force: true }).catch(() => undefined);
    toast.success(activeUsersOnly ? t('chat.store.addedActiveUsers') : t('chat.store.addedAllUsers'));
  },

  createDiscussionFrom: async (msg, requestedName) => {
    const id = toast.loading(t('chat.discussion.creating'));
    try {
      if (!(await ensureDiscussionsEnabled())) {
        toast.update(id, { kind: 'error', message: t('chat.discussion.disabled') });
        return;
      }
      // 消息原文作为讨论展示名，保留中文与标点并统一清理空白。
      const fallbackDiscussion = t('chat.discussion.defaultName');
      const name = normalizeDiscussionName(
        requestedName?.trim() || stripQuotePrefix(msg.msg) || fallbackDiscussion,
        fallbackDiscussion,
      );
      const room = await rest.createDiscussion(msg.rid, name, msg._id);
      await refreshSubsAndRooms(set);
      await get().openRoom(room._id);
      toast.update(id, { kind: 'success', message: t('chat.discussion.created', { name }) });
    } catch (err) {
      toast.update(id, { kind: 'error', message: humanError(err, t('chat.discussion.createFailed')) });
    }
  },

  createDiscussionInRoom: async (rid, requestedName) => {
    const id = toast.loading(t('chat.discussion.creating'));
    try {
      if (!(await ensureDiscussionsEnabled())) {
        toast.update(id, { kind: 'error', message: t('chat.discussion.disabled') });
        return;
      }
      const room = get().rooms[rid];
      // 不带 pmid：Rocket.Chat 允许讨论没有来源消息，群里还没有消息时也能开。
      const fallbackDiscussion = t('chat.discussion.defaultName');
      const name = normalizeDiscussionName(
        requestedName?.trim() || room?.fname || room?.name || fallbackDiscussion,
        fallbackDiscussion,
      );
      const discussion = await rest.createDiscussion(rid, name);
      await refreshSubsAndRooms(set);
      await get().openRoom(discussion._id);
      toast.update(id, { kind: 'success', message: t('chat.discussion.created', { name }) });
    } catch (err) {
      toast.update(id, { kind: 'error', message: humanError(err, t('chat.discussion.createFailed')) });
    }
  },

  requestUpload: (files, message) => {
    if (files.length > 0) set({ pendingFiles: files, pendingUploadMessage: message?.trim() || null });
  },

  confirmUpload: async (message) => {
    const files = get().pendingFiles;
    const uploadMessage = message ?? get().pendingUploadMessage ?? undefined;
    set({ pendingFiles: null, pendingUploadMessage: null });
    return files ? get().uploadFiles(files, undefined, uploadMessage) : false;
  },

  cancelUpload: () => set({ pendingFiles: null, pendingUploadMessage: null }),

  cancelUploadBatch: (batchId) => {
    uploadCancelHandles.get(batchId)?.abort();
  },

  uploadFiles: async (files, tmid, message) => {
    const rid = get().activeRid;
    if (!rid || files.length === 0) return false;
    // 服务器上传接口是大小限制的唯一权威。公开设置可能因缓存、代理或部署
    // 配置与实际上传能力不一致，客户端不能据此提前拒绝（issue #367）。
    // 用图片/文件回复：主输入区挂着的引用要跟着第一个文件发出去，服务端会把
    // 消息链接前缀展开成引用附件（issue #91）。话题面板上传（带 tmid）不消费它。
    const quote = !tmid ? get().replyTo : null;
    if (quote) set({ replyTo: null });
    const label = files.length === 1
      ? files[0].name
      : tp(files.length, 'chat.upload.filesLabelOne', 'chat.upload.filesLabelOther');
    const id = toast.loading(t('chat.upload.sending', { label }));
    // 上传取消（issue #385）：fetch 路径直接中断；spool 路径在落盘块之间中止。
    // 原生流式上传（Rust 命令）暂不支持中断，那批不挂取消按钮。
    const batchId = `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const controller = new AbortController();
    uploadCancelHandles.set(batchId, controller);
    // 两条路径都至少支持部分取消：fetch 路径直接中断，spool 路径在块间中止
    // （最终一段 Rust 原生上传不可中断，abort 会在进入它之前生效）。
    set({ uploading: get().uploading + files.length });
    toast.update(id, {
      action: { label: t('common.cancel'), onClick: () => get().cancelUploadBatch(batchId) },
    });
    try {
      const quoteMsg = quote
        ? quoteLinkPrefix(quote, get().subscriptions, await ensureSiteUrl())
        : undefined;
      const caption = message?.trim();
      const firstMessage = quoteMsg ? `${quoteMsg}${caption ?? ''}` : caption;
      // 上传百分比（issue #385）：浏览器端 XHR 能拿到已发送字节；桌面通道暂无
      // 进度事件，回调不传。整体进度 = 已完成文件字节 + 当前文件已发送字节。
      const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
      let sentBytes = 0;
      let lastPaint = 0;
      const paintProgress = (loaded: number) => {
        if (!totalBytes) return;
        const now = Date.now();
        if (now - lastPaint < 200) return;
        lastPaint = now;
        const overall = Math.min(totalBytes, sentBytes + loaded);
        toast.update(id, {
          message: t('chat.upload.sendingProgress', { label, percent: Math.floor((overall / totalBytes) * 100) }),
        });
      };
      for (const [index, file] of files.entries()) {
        await uploadBlobToRoom(rid, file, {
          tmid,
          fileName: file.name,
          signal: controller.signal,
          ...(isTauri ? {} : { onUploadProgress: (loaded: number) => paintProgress(loaded) }),
          ...(index === 0 && firstMessage ? { msg: firstMessage } : {}),
        });
        sentBytes += file.size || 0;
        set({ uploading: get().uploading - 1 });
      }
      toast.dismiss(id);
      return true;
    } catch (err) {
      set({ uploading: 0 });
      if (isAbortError(err) || controller.signal.aborted) {
        toast.update(id, { kind: 'info', message: t('chat.upload.canceled') });
        return false;
      }
      toast.update(id, {
        kind: 'error',
        message: humanError(err, t('chat.upload.sendFailedLabel', { label })),
      });
      return false;
    } finally {
      uploadCancelHandles.delete(batchId);
    }
  },

  uploadNativeFiles: async (paths, tmid, message) => {
    const rid = get().activeRid;
    const me = useAuth.getState().user;
    if (!rid || !me || paths.length === 0) return false;
    // 原生拖拽文件回复也要带引用（issue #91 同类）。挂着引用时不走局域网
    // 直传——那条链路绕开 Rocket.Chat，引用附件带不过去。
    const quote = !tmid ? get().replyTo : null;
    if (quote) set({ replyTo: null });
    const label = paths.length === 1
      ? t('chat.common.file')
      : tp(paths.length, 'chat.upload.filesLabelOne', 'chat.upload.filesLabelOther');
    const id = toast.loading(t('chat.upload.sending', { label }));
    // 原生流式上传现支持进度与取消（issue #385）：Rust 计数流经 Channel 推
    // loaded/total，取消经 cancel_native_upload 真实断开在途请求。
    const batchId = `nt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const controller = new AbortController();
    uploadCancelHandles.set(batchId, controller);
    set({ uploading: get().uploading + paths.length });
    toast.update(id, {
      action: { label: t('common.cancel'), onClick: () => get().cancelUploadBatch(batchId) },
    });
    const totalBytes = await Promise.all(
      paths.map(async (path) => (await statDesktopFile(path)).size),
    ).then((sizes) => sizes.reduce((sum, size) => sum + size, 0));
    let sentBytes = 0;
    let lastPaint = 0;
    try {
      const quoteMsg = quote
        ? quoteLinkPrefix(quote, get().subscriptions, await ensureSiteUrl())
        : undefined;
      const caption = message?.trim();
      const firstMessage = quoteMsg ? `${quoteMsg}${caption ?? ''}` : caption;
      for (const [index, path] of paths.entries()) {
        const { size } = await statDesktopFile(path);
        await uploadDesktopFile(path, rid, {
          tmid,
          signal: controller.signal,
          onProgress: (loaded) => {
            if (!totalBytes) return;
            const now = Date.now();
            if (now - lastPaint < 200) return;
            lastPaint = now;
            const overall = Math.min(totalBytes, sentBytes + loaded);
            toast.update(id, {
              message: t('chat.upload.sendingProgress', { label, percent: Math.floor((overall / totalBytes) * 100) }),
            });
          },
          ...(index === 0 && firstMessage ? { msg: firstMessage } : {}),
        });
        sentBytes += size;
        set({ uploading: Math.max(0, get().uploading - 1) });
      }
      toast.dismiss(id);
      return true;
    } catch (error) {
      set({ uploading: 0 });
      if (isAbortError(error) || controller.signal.aborted) {
        toast.update(id, { kind: 'info', message: t('chat.upload.canceled') });
        return false;
      }
      toast.update(id, {
        kind: 'error',
        message: humanError(error, t('chat.upload.sendFileFailed')),
      });
      return false;
    } finally {
      uploadCancelHandles.delete(batchId);
    }
  },

  sendP2pFiles: async (paths) => {
    const rid = get().activeRid;
    const me = useAuth.getState().user;
    if (!rid || !me || paths.length === 0) return false;
    const recipients = await lanRecipientIds(rid).catch(() => []);
    if (recipients.length !== 1) {
      toast.error(new Error(t('chat.p2p.dmOnly')));
      return false;
    }
    const recipient = recipients[0];
    const id = toast.loading(tp(paths.length, 'chat.p2p.sendingOne', 'chat.p2p.sendingOther'));
    try {
      for (const path of paths) {
        const originalTs = Date.now();
        const receipt = await sendLanFile(recipient, path, {
          messageId: randomMessageId(),
          roomId: rid,
          originalTs,
        });
        insertLanFileMessage(
          localLanFileMessage({ ...receipt, roomId: rid, originalTs, localPath: path }, me, receipt.bytesPerSecond),
        );
      }
      toast.dismiss(id);
      toast.info(t('chat.p2p.sent'));
      return true;
    } catch (error) {
      toast.dismiss(id);
      toast.error(await lanP2pFailure(error, recipient), t('chat.p2p.unavailable'));
      return false;
    }
  },

  prepareP2p: async () => {
    const rid = get().activeRid;
    if (!rid) return false;
    const recipients = await lanRecipientIds(rid).catch(() => []);
    if (recipients.length !== 1) {
      toast.error(new Error(t('chat.p2p.dmOnly')));
      return false;
    }
    const recipient = recipients[0];
    try {
      // 默认不碰防火墙、不要管理员权限：只在点击 P2P 时检查；确定被挡才请求授权，
      // 拿不准时先直传，失败了再请求授权并重试一次。
      await withLanFirewallGate({
        check: () => checkLanFirewall(recipient),
        repair: () => repairLanFirewall(recipient),
        waitForPeer: () => waitForLanPeer(recipient),
        attempt: async () => {
          if (!(await probeLanPeer(recipient))) throw new Error(t('chat.p2p.peerUnavailable'));
        },
        onElevate: (reason) =>
          toast.info(
            reason === 'blocked'
              ? t('chat.p2p.firewallBlocked')
              : t('chat.p2p.firewallRetry'),
          ),
      });
      toast.info(t('chat.p2p.ready'));
      return true;
    } catch (error) {
      toast.error(await lanP2pFailure(error, recipient), t('chat.p2p.unavailable'));
      return false;
    }
  },
}));

if (typeof window !== 'undefined') window.__chat = useChat;
