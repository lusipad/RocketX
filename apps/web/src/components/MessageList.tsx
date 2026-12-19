import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { tsMs, type RcMessage } from '@rcx/rc-client';
import { ArrowDown, Bot, Copy, Download, Share2, Star, Trash2 } from 'lucide-react';
import { useChat } from '../stores/chat';
import { isLanControlMessage } from '../lan/protocol';
import { usePrefs } from '../stores/prefs';
import { useAuth } from '../stores/auth';
import { fmtDayDivider, sameDay, systemMessageText, useDayTick } from '../lib/format';
import { toast } from '../stores/toast';
import MessageItem from './MessageItem';
import DiscussionCard from './DiscussionCard';
import ForwardDialog from './ForwardDialog';
import { SkeletonList } from './Skeleton';
import { askButlerAboutMessages } from '../kernel/butler';
import {
  getButlerExtractCommitmentsPrompt,
  getButlerSummarizePrompt,
} from '../lib/butlerPrompts';
import { useI18n } from '../i18n';
import { messagesToMarkdown } from '../lib/messageOutput';
import { saveTextFile } from '../lib/exportText';
import { useKernelContributions } from '../kernel/registry';
import { runtimeFeatures } from '../lib/runtimeMode';
import {
  messageScrollCommand,
  messageScrollTransactionMatches,
  type MessageScrollTransaction,
} from '../lib/messageScrollTransaction';
import {
  recordMessageScrollDiagnostic,
  type MessageScrollDiagnosticPhase,
} from '../lib/messageScrollDiagnostics';

const GROUP_GAP_MS = 5 * 60 * 1000;
const NEAR_BOTTOM_PX = 120;
const OPEN_SETTLE_FRAME_LIMIT = 4;

function messageTime(message: RcMessage): number {
  return message.rocketxOriginalTs ?? tsMs(message.ts);
}

function centerMessage(viewport: HTMLElement, target: HTMLElement) {
  const row = target.getBoundingClientRect();
  const top = row.top - viewport.getBoundingClientRect().top;
  viewport.scrollTop += top - Math.max(0, (viewport.clientHeight - row.height) / 2);
}

export function shouldShowUnreadDivider({
  unreadMark,
  messageTs,
  previousMessageTs,
  hasMore,
}: {
  unreadMark: number | undefined;
  messageTs: number;
  previousMessageTs: number | undefined;
  hasMore: boolean;
}): boolean {
  if (!unreadMark || messageTs <= unreadMark) return false;
  // 还有更早分页时，当前页首条之前的消息未知，不能把它冒充成精确未读边界。
  return previousMessageTs !== undefined ? previousMessageTs <= unreadMark : !hasMore;
}

export function nextMessageScrollState({
  stickToBottom,
  userInitiated,
  scrollHeight,
  scrollTop,
  clientHeight,
}: {
  stickToBottom: boolean;
  userInitiated: boolean;
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}): { nearBottom: boolean; stickToBottom: boolean } {
  const nearBottom = scrollHeight - scrollTop - clientHeight < NEAR_BOTTOM_PX;
  return {
    nearBottom,
    // scroll 事件本身分不出用户滚动和布局补偿；只有明确的用户输入
    // 才能让列表脱离底部。
    stickToBottom: nearBottom || (stickToBottom && !userInitiated),
  };
}

export function messagesInMain(
  messages: readonly RcMessage[],
  showThreadsInMain: boolean,
): RcMessage[] {
  return messages.filter(
    (message) =>
      !isLanControlMessage(message.msg) &&
      (showThreadsInMain || !message.tmid || message.tshow === true),
  );
}

export default function MessageList({
  rid,
  transaction,
}: {
  rid: string;
  transaction: MessageScrollTransaction | null;
}) {
  const { t, tp } = useI18n();
  const features = runtimeFeatures();
  const extensionRenderers = useKernelContributions('message.renderer');
  // 跨过零点后「今天/昨天」分割线要跟着变
  useDayTick();
  const all = useChat((s) => s.messages[rid]);
  const historyLoaded = useChat((s) => s.historyLoaded[rid] ?? false);
  const context = transaction?.context;
  const hasMore = useChat((s) => !context && (s.hasMore[rid] ?? false));
  const loadOlder = useChat((s) => s.loadOlder);
  const scrollToLatest = useChat((s) => s.scrollToLatest);
  const scrollNonce = useChat((s) => s.scrollNonce);
  const unreadMark = useChat((s) => context ? undefined : s.unreadMarkTs[rid]);
  const highlightMid = useChat((s) => s.highlightMid);
  const showThreadsInMain = usePrefs((s) => s.prefs.showThreadsInMainChannel);
  const myId = useAuth((s) => s.user?._id);
  // 多选合并转发（issue #16）
  const selectMode = useChat((s) => s.selectMode);
  const selectedMids = useChat((s) => s.selectedMids);
  const exitSelectMode = useChat((s) => s.exitSelectMode);
  const deleteMessage = useChat((s) => s.deleteMessage);
  const toggleStar = useChat((s) => s.toggleStar);
  const [forwardOpen, setForwardOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(transaction?.entry !== 'locate');
  const userScrollIntent = useRef(false);
  const openPhase = useRef<'waiting' | 'settling' | 'complete' | 'cancelled'>('waiting');
  const settleScrollFrame = useRef<number | null>(null);
  const locatedRow = useRef<HTMLElement | null>(null);
  /** 翻页前的可见消息位置；只在请求完成后消费，实时消息不能提前把它清掉。 */
  const anchor = useRef<{
    height: number;
    messageId?: string;
    messageTop?: number;
    settled: boolean;
  } | null>(null);
  const [anchorTick, setAnchorTick] = useState(0);
  const initialScrollNonce = useRef(scrollNonce);
  const observedInitialList = useRef(false);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showJump, setShowJump] = useState(false);
  /** 在上面看历史时新到的消息数 */
  const [newCount, setNewCount] = useState(0);

  // 线程回复默认不进主消息流（可在设置里打开）
  const list = useMemo(() => {
    if (!context) return messagesInMain(all ?? [], showThreadsInMain);
    const cached = new Map(all?.map((message) => [message._id, message] as const));
    return messagesInMain(context.map((message) => cached.get(message._id) ?? message), showThreadsInMain);
  }, [all, context, showThreadsInMain]);

  const recordScrollPhase = useCallback((
    phase: MessageScrollDiagnosticPhase,
    options: { userIntent?: boolean; jumpVisible?: boolean } = {},
  ) => {
    const el = scrollRef.current;
    const scrollTop = el?.scrollTop;
    const scrollHeight = el?.scrollHeight;
    const clientHeight = el?.clientHeight;
    recordMessageScrollDiagnostic({
      rid,
      generation: transaction?.generation ?? 0,
      entry: transaction?.entry ?? 'latest',
      phase,
      historyLoaded,
      messageCount: list.length,
      ...(scrollTop === undefined ? {} : { scrollTop }),
      ...(scrollHeight === undefined ? {} : { scrollHeight }),
      ...(clientHeight === undefined ? {} : { clientHeight }),
      ...(scrollTop === undefined || scrollHeight === undefined || clientHeight === undefined
        ? {}
        : { bottomGap: scrollHeight - scrollTop - clientHeight }),
      stickToBottom: stickToBottom.current,
      userIntent: options.userIntent ?? userScrollIntent.current,
      jumpVisible: options.jumpVisible ?? showJump,
    });
  }, [historyLoaded, list.length, rid, showJump, transaction]);

  const transactionEntry = transaction?.entry ?? 'latest';
  const transactionGeneration = transaction?.generation ?? 0;
  const transactionIsCurrent = useCallback(() => {
    const state = useChat.getState();
    if (!transaction) return state.activeRid === rid && !state.messageScrollTransaction;
    return messageScrollTransactionMatches(
      state.messageScrollTransaction,
      transactionGeneration,
      rid,
    );
  }, [rid, transaction, transactionGeneration]);

  const cancelSettleFrame = useCallback(() => {
    if (settleScrollFrame.current === null) return;
    cancelAnimationFrame(settleScrollFrame.current);
    settleScrollFrame.current = null;
  }, []);

  const scheduleBottomVerification = useCallback((completeOpen: boolean) => {
    cancelSettleFrame();
    const verify = (remaining: number) => {
      settleScrollFrame.current = requestAnimationFrame(() => {
        settleScrollFrame.current = null;
        if (!transactionIsCurrent() || openPhase.current === 'cancelled') return;
        const current = scrollRef.current;
        if (!current) return;
        const gap = current.scrollHeight - current.scrollTop - current.clientHeight;
        recordScrollPhase('frame');
        if (gap > 2) {
          current.scrollTop = current.scrollHeight;
          stickToBottom.current = true;
        }
        if (remaining > 1) {
          verify(remaining - 1);
        } else if (completeOpen) {
          openPhase.current = 'complete';
        }
      });
    };
    verify(OPEN_SETTLE_FRAME_LIMIT);
  }, [cancelSettleFrame, recordScrollPhase, transactionIsCurrent]);

  const scrollToBottom = useCallback((smooth = false, settleNextFrame = false) => {
    const el = scrollRef.current;
    if (!el) return;
    cancelSettleFrame();
    openPhase.current = 'complete';
    locatedRow.current = null;
    userScrollIntent.current = false;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    stickToBottom.current = true;
    setShowJump(false);
    setNewCount(0);
    if (!smooth && settleNextFrame) scheduleBottomVerification(false);
  }, [cancelSettleFrame, scheduleBottomVerification]);

  const settleLatestOpen = useCallback(() => {
    if (
      transactionEntry !== 'latest' ||
      openPhase.current === 'cancelled' ||
      !transactionIsCurrent()
    ) {
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    openPhase.current = 'settling';
    userScrollIntent.current = false;
    el.scrollTop = el.scrollHeight;
    stickToBottom.current = true;
    setShowJump(false);
    setNewCount(0);
    scheduleBottomVerification(true);
  }, [scheduleBottomVerification, transactionEntry, transactionIsCurrent]);

  const markUserScrollIntent = useCallback(() => {
    userScrollIntent.current = true;
  }, []);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const userInitiated = userScrollIntent.current;
    // 定位产生的 scroll 事件不应开启贴底或在列表顶部触发翻页。
    if (locatedRow.current && !userInitiated) return;
    if (userInitiated) locatedRow.current = null;
    const scrollState = nextMessageScrollState({
      stickToBottom: stickToBottom.current,
      userInitiated,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
    });
    userScrollIntent.current = false;
    stickToBottom.current = scrollState.stickToBottom;
    const { nearBottom } = scrollState;
    if (userInitiated && !nearBottom) {
      openPhase.current = 'cancelled';
      cancelSettleFrame();
    } else if (userInitiated && nearBottom) {
      openPhase.current = 'complete';
    }
    setShowJump(!scrollState.stickToBottom);
    if (nearBottom) setNewCount(0);
    recordScrollPhase('scroll', {
      userIntent: userInitiated,
      jumpVisible: !scrollState.stickToBottom,
    });

    if (el.scrollTop < 60 && hasMore && !loadingOlder) {
      setLoadingOlder(true);
      const viewportTop = el.getBoundingClientRect().top;
      const visible = [...el.querySelectorAll<HTMLElement>('[data-message-id]')].find(
        (node) => node.getBoundingClientRect().bottom >= viewportTop,
      );
      anchor.current = {
        height: el.scrollHeight,
        messageId: visible?.dataset.messageId,
        messageTop: visible?.offsetTop,
        settled: false,
      };
      void loadOlder()
        .then(() => {
          // Zustand 已先写入旧消息；下一帧再让 layout effect 读取更新后的 DOM。
          requestAnimationFrame(() => {
            if (!anchor.current) return;
            anchor.current.settled = true;
            setAnchorTick((tick) => tick + 1);
          });
        })
        .catch((err: unknown) => {
          anchor.current = null;
          toast.error(err, t('chat.messageList.loadOlderFailed'));
        })
        .finally(() => setLoadingOlder(false));
    }
  };

  // 每个 generation 都是新的打开事务；同一房间重复打开也必须清空旧的本地滚动状态。
  useLayoutEffect(() => {
    cancelSettleFrame();
    stickToBottom.current = transactionEntry === 'latest';
    userScrollIntent.current = false;
    openPhase.current = 'waiting';
    observedInitialList.current = false;
    locatedRow.current = null;
    setShowJump(false);
    setNewCount(0);
    anchor.current = null;
  }, [cancelSettleFrame, rid, transactionEntry, transactionGeneration]);

  // 列表变化：翻页还原锚点 / 未读定位 / 跟随底部
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    recordScrollPhase('layout');

    const pendingAnchor = anchor.current;
    const command = messageScrollCommand({
      anchorSettled: pendingAnchor?.settled === true,
      entry: transactionEntry,
      openPending: openPhase.current === 'waiting' || openPhase.current === 'settling',
      stickToBottom: stickToBottom.current,
    });

    // 1) 向上翻页锚点优先于消息定位和普通贴底（issue #19-3）。
    if (command === 'anchor' && pendingAnchor) {
      const sameMessage = pendingAnchor.messageId
        ? [...el.querySelectorAll<HTMLElement>('[data-message-id]')].find(
            (node) => node.dataset.messageId === pendingAnchor.messageId,
          )
        : undefined;
      const delta =
        sameMessage && pendingAnchor.messageTop !== undefined
          ? sameMessage.offsetTop - pendingAnchor.messageTop
          : el.scrollHeight - pendingAnchor.height;
      // 加到「用户此刻的位置」上：请求期间继续滚动也不会被拉回旧绝对位置；
      // 用同一条消息的 offset 差值又能排除底部新消息造成的高度变化。
      el.scrollTop += delta;
      anchor.current = null;
      return;
    }

    // 2) 显式消息定位在列表完成布局后执行一次，不能被普通贴底覆盖。
    // 列表级定位与 transaction 和 DOM 布局同步，避免跨房间切换时遗漏子项 effect。
    if (command === 'locate') {
      const messageId = transaction?.messageId;
      if (messageId && transactionIsCurrent()) {
        const target = [...el.querySelectorAll<HTMLElement>('[data-message-id]')].find(
          (node) => node.dataset.messageId === messageId,
        );
        if (target) {
          centerMessage(el, target);
          locatedRow.current = target;
          openPhase.current = 'complete';
          stickToBottom.current = false;
          setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= NEAR_BOTTOM_PX);
        }
      }
      return;
    }

    // 3) 先显示实时缓存时也在首次绘制前贴底，历史返回后继续跟随。
    if (command === 'latest') {
      settleLatestOpen();
      return;
    }

    // 4) 打开事务完成后的新消息或布局变化继续遵循贴底意图。
    if (command === 'follow') {
      el.scrollTop = el.scrollHeight;
    }
  }, [
    list,
    historyLoaded,
    anchorTick,
    recordScrollPhase,
    settleLatestOpen,
    transaction,
    transactionEntry,
    transactionIsCurrent,
  ]);

  // 不在底部时来了新消息 → 计数（用于「N 条新消息」浮条）
  const prevLen = useRef(0);
  useEffect(() => {
    if (!observedInitialList.current) {
      observedInitialList.current = true;
      prevLen.current = list.length;
      return;
    }
    const added = list.length - prevLen.current;
    prevLen.current = list.length;
    if (added > 0 && !stickToBottom.current) {
      setNewCount((n) => n + added);
    }
  }, [list.length]);

  // 自己发消息后强制到底
  useEffect(() => {
    if (scrollNonce === initialScrollNonce.current) return;
    initialScrollNonce.current = scrollNonce;
    if (context) scrollToLatest();
    else scrollToBottom(false, true);
  }, [context, scrollNonce, scrollToBottom, scrollToLatest]);

  /**
   * 图片/附件是异步加载的，撑开高度发生在渲染之后。
   * 监听容器尺寸变化，在贴底状态下补偿滚动，否则会「停在半空」。
   *
   * 依赖必须带 historyLoaded：首次打开会话时渲染的是骨架屏（scrollRef 为 null），
   * 此时 effect 早退；等 historyLoaded 翻 true、真容器才挂出来。只依赖 [rid] 的话
   * rid 没变、effect 不重跑，观察器永远挂不上，带图会话就停在半空不到底（issue #8）。
   */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!transactionIsCurrent() || anchor.current) return;
      recordScrollPhase('resize');
      if (locatedRow.current && el.contains(locatedRow.current)) {
        centerMessage(el, locatedRow.current);
        return;
      }
      if (openPhase.current === 'cancelled') return;
      if (
        transactionEntry === 'latest' &&
        (openPhase.current === 'waiting' || openPhase.current === 'settling')
      ) {
        settleLatestOpen();
      } else if (stickToBottom.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    // 内容异步撑高、输入区/窗口改变导致视口缩放，都要保持贴底。
    ro.observe(el);
    const content = el.firstElementChild;
    if (content) ro.observe(content);
    return () => ro.disconnect();
  }, [historyLoaded, recordScrollPhase, rid, settleLatestOpen, transactionEntry, transactionIsCurrent]);

  useEffect(
    () => () => cancelSettleFrame(),
    [cancelSettleFrame],
  );

  useEffect(() => {
    if (!selectMode || forwardOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') exitSelectMode();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [exitSelectMode, forwardOpen, selectMode]);

  // 首次加载：骨架屏，避免闪一下「暂无消息」
  if (!historyLoaded && list.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-hidden px-4 py-4">
        <SkeletonList rows={6} avatar={36} />
      </div>
    );
  }

  const selectedMessages = list.filter((m) => selectedMids.has(m._id));

  const handOverToButler = (question: string, actionLabel: string): void => {
    if (!selectedMessages.length) return;
    askButlerAboutMessages(rid, selectedMessages, question);
    toast.success(t('chat.messageList.handedOverToButler', { action: actionLabel }));
    exitSelectMode();
  };
  const deletableSelected = selectedMessages.filter((message) => message.u._id === myId);
  const copySelected = async () => {
    await navigator.clipboard.writeText(messagesToMarkdown(selectedMessages));
    toast.success(tp(selectedMessages.length, 'chat.messageList.copiedOne', 'chat.messageList.copiedOther'));
  };
  const exportSelected = async () => {
    const saved = await saveTextFile(
      messagesToMarkdown(selectedMessages),
      t('chat.messageList.exportFilename', { date: new Date().toISOString().slice(0, 10) }),
    );
    if (saved) toast.success(tp(selectedMessages.length, 'chat.messageList.exportedOne', 'chat.messageList.exportedOther'));
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 多选操作栏（issue #16 合并转发） */}
      {selectMode && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-fill-2 px-4 py-2">
          <span className="text-sm text-ink-2">
            {tp(selectedMessages.length, 'chat.messageList.selectedOne', 'chat.messageList.selectedOther')}
            <span className="ml-2 text-xs text-ink-3">{t('chat.messageList.escCancel')}</span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => void copySelected().catch((err) => toast.error(err, t('chat.common.copyFailed')))}
              disabled={selectedMessages.length === 0}
              className="flex h-7 items-center gap-1 rounded-md border border-line px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover disabled:opacity-40"
            >
              <Copy size={14} />
              {t('common.copy')}
            </button>
            <button
              onClick={() => setForwardOpen(true)}
              disabled={selectedMessages.length === 0}
              className="flex h-7 items-center gap-1 rounded-md bg-primary px-3 text-xs text-white transition hover:bg-primary-hover disabled:opacity-40"
            >
              <Share2 size={14} />
              {t('chat.messageList.forward')}
            </button>
            <button
              onClick={() => void exportSelected().catch((err) => toast.error(err, t('chat.messageList.exportFailed')))}
              disabled={selectedMessages.length === 0}
              className="flex h-7 items-center gap-1 rounded-md border border-line px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover disabled:opacity-40"
            >
              <Download size={14} />
              {t('chat.messageList.export')}
            </button>
            {features.butler ? (
              <>
                <button
                  onClick={() =>
                    handOverToButler(
                      getButlerExtractCommitmentsPrompt(),
                      t('chat.messageList.extractCommitments'),
                    )
                  }
                  disabled={selectedMessages.length === 0}
                  className="flex h-7 items-center gap-1 rounded-md border border-line px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover disabled:opacity-40"
                  title={t('chat.messageList.extractCommitmentsTooltip')}
                >
                  <Bot size={14} />
                  {t('chat.messageList.extractCommitments')}
                </button>
                <button
                  onClick={() =>
                    handOverToButler(
                      getButlerSummarizePrompt(),
                      t('chat.messageList.summarizeSelected'),
                    )
                  }
                  disabled={selectedMessages.length === 0}
                  className="flex h-7 items-center gap-1 rounded-md border border-line px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover disabled:opacity-40"
                  title={t('chat.messageList.summarizeSelectedTooltip')}
                >
                  <Bot size={14} />
                  {t('chat.messageList.summarizeSelected')}
                </button>
              </>
            ) : null}
            <button
              onClick={() => {
                for (const m of selectedMessages) toggleStar(m);
                toast.success(tp(selectedMessages.length, 'chat.messageList.starredOne', 'chat.messageList.starredOther'));
                exitSelectMode();
              }}
              disabled={selectedMessages.length === 0}
              className="h-7 rounded-md border border-line px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover disabled:opacity-40"
              title={t('chat.messageList.batchStarTooltip')}
            >
              <Star size={14} />
            </button>
            <button
              onClick={() => {
                if (
                  !confirm(
                    tp(
                      deletableSelected.length,
                      'chat.messageList.confirmDeleteOne',
                      'chat.messageList.confirmDeleteOther',
                    ),
                  )
                ) return;
                void (async () => {
                  // 逐条等待：并发删除会让各请求用同一份旧列表回写，已删消息可能重新出现。
                  for (const message of deletableSelected) await deleteMessage(message);
                  exitSelectMode();
                })();
              }}
              disabled={deletableSelected.length === 0}
              className="h-7 rounded-md border border-line px-2.5 text-xs text-danger transition hover:bg-danger/10 disabled:opacity-40"
              title={t('chat.messageList.batchDeleteTooltip')}
            >
              <Trash2 size={14} />
            </button>
            <button
              onClick={exitSelectMode}
              className="h-7 rounded-md border border-line px-3 text-xs text-ink-2 transition hover:bg-fill-hover"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
      {/* overflow-anchor 关掉：翻页/贴底的滚动补偿全由我们自己做，
          浏览器原生锚定再插一脚就是双重补偿，表现为滚动时突然回跳 */}
      <div
        ref={scrollRef}
        data-testid="message-scroll"
        role="region"
        aria-label={t('chat.messageList.navigation')}
        tabIndex={0}
        onScroll={onScroll}
        onWheel={markUserScrollIntent}
        onPointerDown={(event) => {
          if (event.pointerType === 'touch' || event.target === event.currentTarget) {
            markUserScrollIntent();
          }
        }}
        onPointerUp={() => {
          userScrollIntent.current = false;
        }}
        onPointerCancel={() => {
          userScrollIntent.current = false;
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          const viewport = event.currentTarget;
          const target = event.target;
          // 只接管滚动区和消息行本身的按键，保留链接、编辑器和弹层的键盘行为。
          if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
              target instanceof HTMLElement && (target === viewport || target.matches('[data-chat-message]'))) {
            if (event.key === 'Escape' && target !== viewport) {
              event.preventDefault();
              event.stopPropagation();
              viewport.focus({ preventScroll: true });
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const rows = [...viewport.querySelectorAll<HTMLElement>('[data-chat-message]')];
              if (event.key === 'ArrowUp') rows.reverse();
              const bounds = viewport.getBoundingClientRect();
              const next = target === viewport ? rows.find((row) => {
                const rect = row.getBoundingClientRect();
                return rect.bottom > bounds.top && rect.top < bounds.bottom;
              }) : rows[rows.indexOf(target) + 1];
              if (next) {
                event.preventDefault();
                markUserScrollIntent();
                next.focus({ preventScroll: true });
                next.scrollIntoView({ block: 'nearest' });
                return;
              }
            }
          }
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
            markUserScrollIntent();
          }
        }}
        onKeyUp={() => {
          userScrollIntent.current = false;
        }}
        className="chat-transcript min-h-0 flex-1 overflow-y-auto py-3 [overflow-anchor:none]"
      >
        <div className="chat-log">
          {hasMore && (
            <div className="py-2 text-center text-xs text-ink-3">
              {loadingOlder ? t('chat.messageList.loadingOlder') : t('chat.messageList.scrollForOlder')}
            </div>
          )}
          {list.length === 0 && (
            <div className="py-10 text-center text-sm text-ink-3">{t('chat.messageList.empty')}</div>
          )}
          {list.map((msg, i) => {
            const prev: RcMessage | undefined = list[i - 1];
            const ms = messageTime(msg);
            const newDay = !prev || !sameDay(messageTime(prev), ms);

            // 「以下为新消息」：上次已读之后的第一条消息前
            const isUnreadStart = shouldShowUnreadDivider({
              unreadMark,
              messageTs: ms,
              previousMessageTs: prev ? messageTime(prev) : undefined,
              hasMore,
            });

            const unreadDivider = isUnreadStart ? (
              <div className="my-3 flex items-center gap-3">
                <div className="h-px flex-1 bg-danger/30" />
                <span className="text-xs text-danger">{t('chat.messageList.unreadDivider')}</span>
                <div className="h-px flex-1 bg-danger/30" />
              </div>
            ) : null;

            const divider = newDay ? (
              <div className="my-4 flex items-center gap-4">
                <div className="h-px flex-1 bg-line-soft" />
                <span className="text-xs font-medium text-ink-3">{fmtDayDivider(ms)}</span>
                <div className="h-px flex-1 bg-line-soft" />
              </div>
            ) : null;

            const extensionRenderer = extensionRenderers.find((renderer) =>
              renderer.match({ message: msg }),
            );
            const specialRowProps = {
              'data-message-id': msg._id,
              className: highlightMid === msg._id ? 'bg-primary-light' : undefined,
            };
            if (extensionRenderer) {
              return (
                <div key={msg._id} {...specialRowProps}>
                  {divider}
                  {unreadDivider}
                  {extensionRenderer.render({ message: msg })}
                </div>
              );
            }

            // 建讨论：RC 在父频道留的是一张可点的卡片，不是一行灰字
            if (msg.t === 'discussion-created' && msg.drid) {
              return (
                <div key={msg._id} {...specialRowProps}>
                  {divider}
                  {unreadDivider}
                  <DiscussionCard message={msg} />
                </div>
              );
            }

            if (msg.t) {
              return (
                <div key={msg._id} {...specialRowProps}>
                  {divider}
                  {unreadDivider}
                  <div className="my-2 text-center text-xs text-ink-3">
                    {systemMessageText(
                      msg.t,
                      msg.u?.name || msg.u?.username || '',
                      msg.msg,
                      msg.role,
                    )}
                  </div>
                </div>
              );
            }

            const grouped =
              !newDay &&
              !isUnreadStart &&
              !!prev &&
              !prev.t &&
              prev.u._id === msg.u._id &&
              ms - messageTime(prev) < GROUP_GAP_MS;

            return (
              <div key={msg._id}>
                {divider}
                {unreadDivider}
                <MessageItem message={msg} mine={msg.u._id === myId} grouped={grouped} />
              </div>
            );
          })}
        </div>
      </div>

      {/* 回到底部 / N 条新消息（飞书式浮条） */}
      {(showJump || context) && (
        <button
          onClick={() => context ? scrollToLatest() : scrollToBottom(true)}
          className={`absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-panel shadow-card transition hover:border-line-hover hover:text-ink ${
            context || newCount > 0 ? 'h-8 px-3 text-primary' : 'h-9 w-9 justify-center text-ink-2'
          }`}
          title={context ? t('chat.messageList.backToLatest') : t('chat.messageList.scrollToBottom')}
        >
          <ArrowDown size={16} />
          {context ? <span className="text-xs font-medium">{t('chat.messageList.backToLatest')}</span> : newCount > 0 && (
            <span className="text-xs font-medium">{tp(newCount, 'chat.messageList.newMessagesOne', 'chat.messageList.newMessagesOther')}</span>
          )}
        </button>
      )}

      {forwardOpen && (
        <ForwardDialog
          messages={selectedMessages}
          onClose={() => {
            setForwardOpen(false);
            exitSelectMode();
          }}
        />
      )}
    </div>
  );
}
