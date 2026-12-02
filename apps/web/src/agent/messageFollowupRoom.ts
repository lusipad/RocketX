import { buildMessagePermalink, RcApiError, type RcMessage } from '@rcx/rc-client';
import { upsertMessage } from '../chat/messageProjection';
import { t } from '../i18n';
import { ensureSiteUrl, getServerBase, loadStoredAuth, rest } from '../lib/client';
import { localPermalinkMessageId, quoteMessagePrefix } from '../lib/messageText';
import { captureButlerAccountGeneration } from '../platform/butlerAccountReady';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useChat } from '../stores/chat';

export interface MessageFollowupSource {
  accountScope: string;
  rid: string;
  sourceId: string;
  rootId: string;
}

export class MessageFollowupSourceGone extends Error {
  constructor() { super(t('chat.store.messageNotFound')); }
}

function guardAccount(scope: string): () => string {
  const assertGeneration = captureButlerAccountGeneration();
  return () => {
    assertGeneration();
    const auth = useAuth.getState();
    const stored = loadStoredAuth();
    if (auth.status !== 'authed' || auth.needsReauth || auth.localMode || !auth.user || resolveButlerAccountScope() !== scope ||
      (stored && stored.userId !== auth.user._id)) throw new Error(t('nav.butlerAccount.switchedCanceled'));
    return auth.user._id;
  };
}

function isMissing(error: unknown): boolean {
  return error instanceof RcApiError && (error.status === 404 ||
    (error.status === 400 && ['error-message-not-found', 'error-invalid-message'].includes(error.errorType ?? '')));
}

async function readSource(target: MessageFollowupSource, guard: () => string) {
  guard();
  const readMessage = (id: string) => rest.getMessage(id).catch((error: unknown) => {
    guard();
    if (isMissing(error) || (error instanceof RcApiError &&
      (error.status === 403 || (error.status === 400 && error.errorType === 'error-not-allowed')))) {
      throw new MessageFollowupSourceGone();
    }
    throw error;
  });
  const source = await readMessage(target.sourceId);
  guard();
  if (!source || source._id !== target.sourceId || source.rid !== target.rid || source.t === 'rm' ||
    (source.tmid || source._id) !== target.rootId) throw new MessageFollowupSourceGone();
  const root = source._id === target.rootId ? source : await readMessage(target.rootId);
  guard();
  if (!root || root._id !== target.rootId || root.rid !== target.rid || root.tmid || root.t === 'rm') {
    throw new MessageFollowupSourceGone();
  }
  const chat = useChat.getState();
  const room = chat.subscriptions[target.rid] ?? chat.rooms[target.rid] ?? await rest.getRoomInfo(target.rid);
  guard();
  if (!room) throw new Error(t('chat.store.messageNotFound'));
  if (room.t !== 'c' && room.t !== 'p') throw new MessageFollowupSourceGone();
  return { source, root, room };
}

export async function readMessageFollowupRoom(target: MessageFollowupSource) {
  const guard = guardAccount(target.accountScope);
  const { source, root, room } = await readSource(target, guard);
  guard();
  const messages = await rest.getThreadMessages(root._id);
  guard();
  const replies = messages.filter(message => message.rid === target.rid && message.tmid === root._id && message.t !== 'rm');
  return { source, root, replies, room };
}

/** Always retry with the same saved reply id and body, including after an uncertain HTTP outcome. */
export async function publishMessageFollowupReply(target: MessageFollowupSource, replyId: string, text: string): Promise<RcMessage> {
  const guard = guardAccount(target.accountScope);
  const { room } = await readSource(target, guard);
  if (!replyId || !text.trim()) throw new Error(t('chat.store.invalidMessageId'));
  let body = text;
  let quoteSite = '';
  if (target.sourceId !== target.rootId) {
    guard();
    quoteSite = await ensureSiteUrl();
    const link = buildMessagePermalink(quoteSite, room.t, room.name ?? '', target.sourceId);
    if (!link) throw new Error(t('chat.store.messageNotFound'));
    body = quoteMessagePrefix(link) + text;
  }
  const payload = { _id: replyId, rid: target.rid, tmid: target.rootId, msg: body };
  const acceptReceipt = (message: RcMessage) => {
    const author = guard();
    if (message?._id !== replyId || message.rid !== target.rid || message.tmid !== target.rootId ||
      message.u?._id !== author) throw new Error(t('chat.store.duplicateIdMismatch'));
    if (message.msg !== body) {
      // A room rename changes only the permalink slug. Match the source id on this server and the frozen body.
      const quote = /^\[ \]\(([^)\s]+)\) /u.exec(message.msg);
      if (!quoteSite || !quote || message.msg.slice(quote[0].length) !== text ||
        localPermalinkMessageId(quote[1], [quoteSite, getServerBase()]) !== target.sourceId) {
        throw new Error(t('chat.store.duplicateIdMismatch'));
      }
    }
    // The open thread reads the room cache. Its own confirmed reply can arrive before (or without) a realtime echo.
    const chat = useChat.getState();
    if (chat.activeRid === target.rid && chat.rightPanel?.kind === 'thread' && chat.rightPanel.mid === target.rootId) {
      const messages = chat.messages[target.rid] ?? [];
      if (!messages.some(m => m._id === replyId)) {
        useChat.setState({ messages: { ...chat.messages, [target.rid]: upsertMessage(messages, message) } });
      }
    }
    return message;
  };
  async function findReceipt() {
    guard();
    try {
      return acceptReceipt(await rest.getMessage(replyId));
    } catch (error) {
      guard();
      if (isMissing(error)) return null;
      throw error;
    }
  }
  const existing = await findReceipt();
  guard();
  if (existing) return existing;
  let message: RcMessage;
  try {
    message = await rest.sendMessageRaw(payload);
  } catch (error) {
    const delivered = await findReceipt();
    if (delivered) return delivered;
    throw error;
  }
  return acceptReceipt(message);
}
