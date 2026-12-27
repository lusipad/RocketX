import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  BellOff,
  CheckCheck,
  Clock,
  Mail,
  MailOpen,
  Play,
  Radar,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { runBotLookAround } from '../../agent/botLookAroundRuntime';
import { dispatchWorkCardRun } from '../../agent/workRunExecutor';
import { BUILTIN_BUTLER_BOT_ID } from '../../lib/botProfiles';
import type { BotProactiveSuggestion } from '../../lib/botLookAround';
import { formatVetoCountdown } from '../../lib/botTrustLadder';
import {
  computeSnoozeUntil,
  formatRelativeSnooze,
  type SnoozePreset,
} from '../../lib/workFiltering';
import { renderAgentAnswerMarkdown } from '../../lib/workTriggers';
import type {
  AgentQuestionPayload,
  NativeWorkCard,
  NativeWorkCommentRecord,
  NativeWorkNotificationRecord,
  WorkCardStage,
} from '../../platform/desktopCommands';
import { useAuth } from '../../stores/auth';
import { useBotLookAround } from '../../stores/botLookAround';
import { useBotProfiles } from '../../stores/botProfiles';
import { useBotTrust } from '../../stores/botTrust';
import { resolveButlerAccountScope } from '../../stores/butlerMemory';
import { useProactiveChecks } from '../../stores/proactiveChecks';
import { toast } from '../../stores/toast';
import { classifyNotificationTab, useWorkInbox, type InboxTab } from '../../stores/workInbox';
import { useWorkLedger } from '../../stores/workLedger';
import WorkCardPortal from '../WorkCardPortal';

export interface WorkInboxViewProps {
  viewSwitcher: React.ReactNode;
  onSelectWork: (todoId: string) => void;
}

const SNOOZE_PRESETS: Array<{ preset: SnoozePreset; label: string }> = [
  { preset: '1h', label: '1 小时后' },
  { preset: '3h', label: '3 小时后' },
  { preset: 'tomorrow', label: '明早 9:00' },
  { preset: 'next_week', label: '下周一 9:00' },
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT'
    || tag === 'TEXTAREA'
    || tag === 'SELECT'
    || target.isContentEditable
  );
}

function formatAge(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export default function WorkInboxView({
  viewSwitcher,
  onSelectWork,
}: WorkInboxViewProps) {
  const scope = useAuth(() => resolveButlerAccountScope());
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const bots = useBotProfiles((s) => s.bots);

  const cards = useWorkLedger((s) => s.cards);
  const runs = useWorkLedger((s) => s.runs);
  const comments = useWorkLedger((s) => s.comments);
  const createCard = useWorkLedger((s) => s.createCard);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const addComment = useWorkLedger((s) => s.addComment);
  const answerComment = useWorkLedger((s) => s.answerComment);

  const vetoActions = useBotTrust((s) => s.vetoActions);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);

  const proactiveSettings = useProactiveChecks((s) => s.settings);
  const hydrateProactive = useProactiveChecks((s) => s.hydrate);
  const updateProactive = useProactiveChecks((s) => s.update);

  const lookScope = useBotLookAround((s) => s.accountScope);
  const rawSuggestions = useBotLookAround((s) => s.suggestions);
  const runningByBotId = useBotLookAround((s) => s.runningByBotId);
  const hydrateLookAround = useBotLookAround((s) => s.hydrate);
  const markSuggestionStatus = useBotLookAround((s) => s.markSuggestionStatus);

  const notifications = useWorkInbox((s) => s.notifications);
  const undoStack = useWorkInbox((s) => s.undoStack);
  const hydrateInbox = useWorkInbox((s) => s.hydrate);
  const syncFromLedger = useWorkInbox((s) => s.syncFromLedger);
  const markRead = useWorkInbox((s) => s.markRead);
  const snooze = useWorkInbox((s) => s.snooze);
  const archive = useWorkInbox((s) => s.archive);
  const restore = useWorkInbox((s) => s.restore);
  const archiveAllLive = useWorkInbox((s) => s.archiveAllLive);
  const undoLast = useWorkInbox((s) => s.undoLast);

  const [tab, setTab] = useState<InboxTab>('live');
  const [selectedNotifId, setSelectedNotifId] = useState<string | null>(null);
  const [snoozeMenuId, setSnoozeMenuId] = useState<string | null>(null);
  const [customSnoozeValue, setCustomSnoozeValue] = useState('');
  const [confirmArchiveAll, setConfirmArchiveAll] = useState(false);
  const [patrollingNow, setPatrollingNow] = useState(false);
  const [promotingSuggestionId, setPromotingSuggestionId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    void hydrateInbox();
    hydrateProactive(scope);
    hydrateLookAround(scope);
  }, [hydrateInbox, hydrateProactive, hydrateLookAround, scope]);

  useEffect(() => {
    void syncFromLedger({ cards, comments, runs });
  }, [cards, comments, runs, syncFromLedger]);

  const pendingVetos = useMemo(
    () => vetoActions.filter((v) => v.status === 'pending' || v.status === 'ready_to_execute'),
    [vetoActions],
  );

  const openSuggestions = useMemo(
    () => (lookScope === scope ? rawSuggestions.filter((item) => item.status === 'open') : []),
    [lookScope, scope, rawSuggestions],
  );

  const chiefBotId = useMemo(
    () => bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)?.id || bots[0]?.id || BUILTIN_BUTLER_BOT_ID,
    [bots],
  );
  const isLookRunning = patrollingNow || (lookScope === scope && Boolean(runningByBotId[chiefBotId]));

  const handlePatrolNow = async (enableProactiveFirst = false) => {
    if (isLookRunning) return;
    if (enableProactiveFirst) {
      updateProactive(scope, { enabled: true });
    }
    setPatrollingNow(true);
    try {
      const res = await runBotLookAround({
        accountScope: scope,
        botId: chiefBotId,
        trigger: 'manual',
      });
      if (res.ran) {
        if (res.suggestionsAdded > 0 || res.vetosEnqueued > 0) {
          toast.info(`巡逻完成：发现 ${res.suggestionsAdded} 条建议、${res.vetosEnqueued} 条自动准备项`);
        } else {
          toast.info(res.summaryLine || '巡逻完成：目前一切正常，没有新异常');
        }
      } else if (res.error) {
        toast.error(res.error);
      } else {
        toast.info(res.summaryLine || '当前暂未触发巡逻，请确认工作区或引擎配置');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '主动巡逻失败');
    } finally {
      setPatrollingNow(false);
    }
  };

  const handlePromoteSuggestion = async (suggestion: BotProactiveSuggestion) => {
    if (promotingSuggestionId) return;
    setPromotingSuggestionId(suggestion.id);
    try {
      const targetBot = bots.find((b) => b.id === suggestion.botId) ?? bots.find((b) => b.id === chiefBotId) ?? bots[0];
      const targetBotId = targetBot?.id || suggestion.botId || BUILTIN_BUTLER_BOT_ID;
      const targetBotName = targetBot?.name || '总管家';
      const created = await createCard({
        title: suggestion.title,
        note: `${suggestion.why}\n\n建议执行：\n${suggestion.ask}`,
        stage: 'in_progress',
        priority: suggestion.severity === 'high' ? 1 : 2,
        ownerKind: 'ai_dispatched',
        assigneeType: 'agent',
        assigneeId: targetBotId,
        projectKey: suggestion.ref?.repo || null,
        source: 'manual',
      });
      markSuggestionStatus(scope, suggestion.id, 'started');
      void dispatchWorkCardRun({
        card: created,
        agentId: targetBotId,
        agentName: targetBotName,
        triggerSource: 'assign',
        instruction: suggestion.ask || suggestion.title,
        reason: '收件箱采纳员工主动发现并派单执行',
        initiatorName: userName,
      }).catch((err) => toast.error(err instanceof Error ? err.message : '派单执行失败'));
      toast.info(`已转工作卡并派给 ${targetBotName} 开跑`);
      onSelectWork(created.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '转为工作卡失败');
    } finally {
      setPromotingSuggestionId(null);
    }
  };

  useEffect(() => {
    if (pendingVetos.length === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pendingVetos.length]);

  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  const unansweredQuestionByCard = useMemo(() => {
    const map = new Map<string, { comment: NativeWorkCommentRecord; payload: AgentQuestionPayload | null }>();
    for (const c of comments) {
      if (c.kind !== 'question' || c.answeredAt) continue;
      let payload: AgentQuestionPayload | null = null;
      if (c.questionJson) {
        try {
          const parsed = JSON.parse(c.questionJson) as Partial<AgentQuestionPayload>;
          if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
            payload = parsed as AgentQuestionPayload;
          }
        } catch {
          payload = null;
        }
      }
      map.set(c.todoId, { comment: c, payload });
    }
    return map;
  }, [comments]);

  const counts = useMemo(() => {
    let live = 0;
    let snoozed = 0;
    let archived = 0;
    for (const n of notifications) {
      const bucket = classifyNotificationTab(n, nowTick);
      if (bucket === 'live') live += 1;
      else if (bucket === 'snoozed') snoozed += 1;
      else archived += 1;
    }
    return { live, snoozed, archived };
  }, [notifications, nowTick]);

  const visibleNotifs = useMemo(
    () =>
      notifications
        .filter((n) => classifyNotificationTab(n, nowTick) === tab)
        .sort((a, b) => b.createdAt - a.createdAt),
    [notifications, tab, nowTick],
  );

  const selectedNotif = useMemo(
    () => visibleNotifs.find((n) => n.id === selectedNotifId) ?? visibleNotifs[0] ?? null,
    [visibleNotifs, selectedNotifId],
  );

  const previewCard: NativeWorkCard | null = selectedNotif
    ? cardById.get(selectedNotif.todoId) ?? null
    : null;

  const selectNotif = (notif: NativeWorkNotificationRecord) => {
    setSelectedNotifId(notif.id);
    if (!notif.readAt) {
      void markRead(notif.id, true);
    }
  };

  const handleArchiveNotifOnly = async (notif: NativeWorkNotificationRecord) => {
    await archive(notif.id);
    toast.info('已归档通知（工作卡保持原状态，按 Z 可撤销）');
  };

  const handleCompleteAndArchive = async (notif: NativeWorkNotificationRecord) => {
    const card = cardById.get(notif.todoId);
    if (card) {
      try {
        await updateCard(card.id, {
          stage: 'done' as WorkCardStage,
          waitState: 'none',
          waitReason: null,
          humanConfirmedDone: true,
        });
      } catch {
        await updateCard(card.id, {
          waitState: 'canceled',
          waitReason: '收件箱完成并归档',
        });
      }
    }
    await archive(notif.id);
    toast.info('已关单并归档通知');
  };

  const handleQuickAnswer = async (
    notif: NativeWorkNotificationRecord,
    card: NativeWorkCard,
    comment: NativeWorkCommentRecord,
    payload: AgentQuestionPayload,
    questionId: string,
    optionId: string,
  ) => {
    const answers: Record<string, string[]> = { [questionId]: [optionId] };
    const rendered = renderAgentAnswerMarkdown(payload, answers);
    if (!rendered) return;
    try {
      await answerComment({
        id: comment.id,
        answeredBy: userName,
        answerJson: JSON.stringify(answers),
      });
      await addComment({
        todoId: card.id,
        authorKind: 'human',
        authorName: userName,
        kind: 'answer',
        body: rendered,
      });
      const updatedCard = await updateCard(card.id, {
        stage: 'in_progress' as WorkCardStage,
        waitState: 'none',
        waitReason: null,
      });
      await archive(notif.id);
      const targetBotId = comment.authorId || card.state.assigneeId || bots[0]?.id;
      const targetBotName = comment.authorName || bots.find((b) => b.id === targetBotId)?.name || '总管家';
      if (targetBotId) {
        void dispatchWorkCardRun({
          card: updatedCard,
          agentId: targetBotId,
          agentName: targetBotName,
          triggerSource: 'mention',
          instruction: `用户已在收件箱一键选择决策：\n${rendered}`,
          reason: '收件箱一键决策并继续推进',
          initiatorName: userName,
        }).catch((err) => toast.error(err instanceof Error ? err.message : '回流执行失败'));
      }
      toast.info(`已提交决策并唤醒 ${targetBotName}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交决策失败');
    }
  };

  // J / K / E / Shift+E / H / U / Z keyboard workflow
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();

      if (key === 'z') {
        if (undoStack.length === 0) return;
        e.preventDefault();
        void undoLast().then((label) => {
          if (label) toast.info(`已撤销：${label}`);
        });
        return;
      }

      if (visibleNotifs.length === 0) return;
      const idx = selectedNotif ? visibleNotifs.findIndex((n) => n.id === selectedNotif.id) : 0;

      if (key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = visibleNotifs[Math.min(visibleNotifs.length - 1, idx + 1)];
        if (next) selectNotif(next);
        return;
      }
      if (key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = visibleNotifs[Math.max(0, idx - 1)];
        if (prev) selectNotif(prev);
        return;
      }
      if (!selectedNotif) return;

      if (key === 'e' && e.shiftKey) {
        e.preventDefault();
        void handleCompleteAndArchive(selectedNotif);
      } else if (key === 'e') {
        e.preventDefault();
        void handleArchiveNotifOnly(selectedNotif);
      } else if (key === 'u') {
        e.preventDefault();
        void markRead(selectedNotif.id, !selectedNotif.readAt);
      } else if (key === 'h') {
        e.preventDefault();
        setSnoozeMenuId((cur) => (cur === selectedNotif.id ? null : selectedNotif.id));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleNotifs, selectedNotif, undoStack.length]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-4">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line-soft px-5 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-medium text-ink">收件箱</span>
          <div className="flex items-center gap-1">
            {([
              ['live', '待处理', counts.live + pendingVetos.length + openSuggestions.length],
              ['snoozed', '已暂缓', counts.snoozed],
              ['archived', '已归档', counts.archived],
            ] as const).map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`rounded-md px-2 py-0.5 text-xs transition-colors ${
                  tab === id
                    ? 'bg-fill-active font-medium text-ink'
                    : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                }`}
              >
                {label}
                {count > 0 ? <span className="ml-1 font-mono text-xs opacity-75">{count}</span> : null}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!proactiveSettings.enabled && (
            <button
              type="button"
              disabled={isLookRunning}
              onClick={() => void handlePatrolNow(true)}
              title="当前处于省 Token 模式，开启后员工会定期巡检 CI/PR/未读消息与工作区异常"
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
            >
              <Sparkles size={11} />
              开启主动巡逻
            </button>
          )}
          <button
            type="button"
            disabled={isLookRunning}
            onClick={() => void handlePatrolNow(false)}
            title="让员工现在主动扫描 CI/PR、Git 工作区、Rocket.Chat 未读与卡住的工作卡"
            className="inline-flex items-center gap-1 rounded-md border border-line-soft px-2 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink disabled:opacity-50"
          >
            <Radar size={11} className={isLookRunning ? 'animate-spin text-primary' : ''} />
            {isLookRunning ? '巡逻中…' : '立即巡逻'}
          </button>
          {undoStack.length > 0 && (
            <button
              type="button"
              onClick={() =>
                void undoLast().then((label) => {
                  if (label) toast.info(`已撤销：${label}`);
                })
              }
              title="撤销上次归档/暂缓 (Z)"
              className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20"
            >
              <RotateCcw size={11} />
              撤销 (Z)
            </button>
          )}
          {tab === 'live' && counts.live > 0 && (
            confirmArchiveAll ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs">
                <span className="text-ink">归档全部 {counts.live} 条通知？</span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmArchiveAll(false);
                    void archiveAllLive().then((n) => toast.info(`已归档 ${n} 条通知（按 Z 撤销）`));
                  }}
                  className="font-medium text-primary hover:underline"
                >
                  确认
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmArchiveAll(false)}
                  className="text-ink-3 hover:text-ink"
                >
                  取消
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmArchiveAll(true)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
              >
                <CheckCheck size={12} />
                全部归档
              </button>
            )
          )}
          {viewSwitcher}
        </div>
      </header>

      {/* Split Master-Detail Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Notification Stream */}
        <div className="flex w-full shrink-0 flex-col overflow-hidden border-r border-line-soft lg:w-[376px]">
          <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line-soft">
            {/* RocketX Reverse-Trust Veto Countdown Queue (Live tab) */}
            {tab === 'live' && pendingVetos.map((veto) => (
              <div key={veto.id} className="space-y-2 bg-warning/5 px-4 py-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                    <span className="truncate font-medium text-ink">{veto.title}</span>
                  </div>
                  <span className="shrink-0 font-mono text-xs text-warning">
                    {formatVetoCountdown(veto.expiresAt, nowTick).label}
                  </span>
                </div>
                {veto.summary && <div className="line-clamp-2 pl-3.5 text-ink-3">{veto.summary}</div>}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void cancelVeto(scope, veto.id, '收件箱一键否决')}
                    className="rounded-md px-2 py-1 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
                  >
                    否决
                  </button>
                  <button
                    type="button"
                    onClick={() => void approveVetoNow(scope, veto.id)}
                    className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                  >
                    立即放行
                  </button>
                </div>
              </div>
            ))}

            {/* Employee Proactive Discoveries (Look-Around + Zero-Token Radar) */}
            {tab === 'live' && openSuggestions.map((suggestion) => {
              const botName = bots.find((b) => b.id === suggestion.botId)?.name || '总管家';
              const isPromoting = promotingSuggestionId === suggestion.id;
              return (
                <div key={suggestion.id} className="space-y-2 bg-primary/5 px-4 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Sparkles
                        size={12}
                        className={`shrink-0 ${suggestion.severity === 'high' ? 'text-danger' : 'text-primary'}`}
                      />
                      <span className="truncate font-medium text-ink">{suggestion.title}</span>
                    </div>
                    <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
                      {botName} 主动发现
                    </span>
                  </div>
                  <div className="line-clamp-2 pl-5 text-xs leading-relaxed text-ink-3">
                    {suggestion.why}
                  </div>
                  <div className="flex items-center justify-between gap-2 pl-5">
                    <span className="truncate font-mono text-xs text-ink-4">
                      {suggestion.ref?.repo ? `${suggestion.ref.repo} · ` : ''}
                      {formatAge(suggestion.updatedAt)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          markSuggestionStatus(scope, suggestion.id, 'dismissed');
                          toast.info('已忽略该主动建议');
                        }}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
                      >
                        <X size={11} />
                        忽略
                      </button>
                      <button
                        type="button"
                        disabled={isPromoting}
                        onClick={() => void handlePromoteSuggestion(suggestion)}
                        className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                      >
                        <Play size={10} />
                        {isPromoting ? '派单中…' : '转工作卡并开跑'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}

            {visibleNotifs.map((notif) => {
              const isSelected = selectedNotif?.id === notif.id;
              const unread = !notif.readAt;
              const card = cardById.get(notif.todoId);
              const pendingQ = card ? unansweredQuestionByCard.get(card.id) : undefined;
              const firstSingleQ =
                tab === 'live'
                && pendingQ?.payload?.questions.length === 1
                && pendingQ.payload.questions[0].type === 'single'
                  ? pendingQ.payload.questions[0]
                  : null;

              return (
                <div
                  key={notif.id}
                  onClick={() => selectNotif(notif)}
                  className={`group relative cursor-pointer space-y-1.5 px-4 py-3 text-xs transition-colors ${
                    isSelected ? 'bg-fill-active/70' : 'hover:bg-fill-hover'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          unread ? 'bg-primary' : 'bg-transparent'
                        }`}
                      />
                      <span className={`truncate ${unread ? 'font-semibold text-ink' : 'font-medium text-ink-2'}`}>
                        {notif.title}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-xs text-ink-4">
                      {formatAge(notif.createdAt)}
                    </span>
                  </div>

                  {notif.body && (
                    <div className="line-clamp-2 pl-3.5 text-xs leading-relaxed text-ink-3">
                      {notif.body}
                    </div>
                  )}

                  {tab === 'snoozed' && notif.snoozedUntil && (
                    <div className="pl-3.5 font-mono text-xs text-warning">
                      {formatRelativeSnooze(notif.snoozedUntil, nowTick)}
                    </div>
                  )}

                  {/* Inline 1-click question options */}
                  {firstSingleQ && pendingQ?.payload && card && (
                    <div className="flex flex-wrap gap-1.5 pl-3.5 pt-0.5" onClick={(e) => e.stopPropagation()}>
                      {firstSingleQ.options.slice(0, 2).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            void handleQuickAnswer(
                              notif,
                              card,
                              pendingQ.comment,
                              pendingQ.payload!,
                              firstSingleQ.id,
                              opt.id,
                            )
                          }
                          className={`rounded-md px-2 py-0.5 text-xs transition-colors ${
                            opt.recommended
                              ? 'bg-ink font-medium text-surface-1 hover:opacity-90'
                              : 'border border-line-soft text-ink-2 hover:bg-fill-hover'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Row Actions */}
                  <div
                    className="flex items-center justify-between pl-3.5 pt-0.5 text-xs text-ink-4"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="truncate">{notif.actorName || notif.kind}</span>
                    <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      {tab === 'live' && (
                        <>
                          <button
                            type="button"
                            title={unread ? '标为已读 (U)' : '标为未读 (U)'}
                            onClick={() => void markRead(notif.id, unread)}
                            className="rounded p-1 hover:bg-fill-active hover:text-ink"
                          >
                            {unread ? <MailOpen size={12} /> : <Mail size={12} />}
                          </button>
                          <button
                            type="button"
                            title="暂缓 (H)"
                            onClick={() => setSnoozeMenuId((cur) => (cur === notif.id ? null : notif.id))}
                            className="rounded p-1 hover:bg-fill-active hover:text-ink"
                          >
                            <Clock size={12} />
                          </button>
                          <button
                            type="button"
                            title="仅归档通知 (E) — 不修改工作卡"
                            onClick={() => void handleArchiveNotifOnly(notif)}
                            className="rounded p-1 hover:bg-fill-active hover:text-ink"
                          >
                            <Archive size={12} />
                          </button>
                        </>
                      )}
                      {tab === 'snoozed' && (
                        <button
                          type="button"
                          onClick={() => void snooze(notif.id, null)}
                          className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
                        >
                          立即唤醒
                        </button>
                      )}
                      {tab === 'archived' && (
                        <button
                          type="button"
                          onClick={() => void restore(notif.id)}
                          className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
                        >
                          恢复
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Snooze popover */}
                  {snoozeMenuId === notif.id && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1.5 space-y-1.5 rounded-lg border border-line bg-surface-2 p-2 shadow-raise"
                    >
                      <div className="flex flex-wrap gap-1">
                        {SNOOZE_PRESETS.map(({ preset, label }) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setSnoozeMenuId(null);
                              void snooze(notif.id, computeSnoozeUntil(preset));
                              toast.info(`已暂缓至 ${label}（按 Z 撤销）`);
                            }}
                            className="rounded border border-line-soft bg-surface-4 px-2 py-0.5 text-xs text-ink-2 hover:border-primary hover:text-primary"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1">
                        <input
                          type="datetime-local"
                          value={customSnoozeValue}
                          onChange={(e) => setCustomSnoozeValue(e.target.value)}
                          className="min-w-0 flex-1 rounded border border-line-soft bg-surface-4 px-1.5 py-0.5 text-xs text-ink outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const ts = Date.parse(customSnoozeValue);
                            if (Number.isNaN(ts) || ts <= Date.now()) {
                              toast.error('请选择未来的时间');
                              return;
                            }
                            setSnoozeMenuId(null);
                            void snooze(notif.id, ts);
                            toast.info('已设置自定义暂缓时间');
                          }}
                          className="rounded bg-ink px-2 py-0.5 text-xs text-surface-1"
                        >
                          确定
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {visibleNotifs.length === 0 && (tab !== 'live' || (pendingVetos.length === 0 && openSuggestions.length === 0)) && (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center text-xs text-ink-4">
                <BellOff size={18} className="opacity-60" />
                <span>
                  {tab === 'live'
                    ? '当前很安静，没有待处理的通知。'
                    : tab === 'snoozed'
                      ? '没有已暂缓的通知。'
                      : '归档列表为空。'}
                </span>
              </div>
            )}
          </div>

          <footer className="flex h-8 shrink-0 items-center justify-between border-t border-line-soft bg-surface-3/40 px-3.5 text-xs text-ink-4">
            <span>J/K 切换 · E 归档通知 · Shift+E 关单并归档</span>
            <span>H 暂缓 · U 未读 · Z 撤销</span>
          </footer>
        </div>

        {/* Right Split Live Card Preview */}
        <div className="hidden min-w-0 flex-1 flex-col overflow-hidden lg:flex">
          {previewCard ? (
            <WorkCardPortal
              key={previewCard.id}
              card={previewCard}
              layout="workspace"
              onClose={() => setSelectedNotifId(null)}
              onSelectWork={(id) => onSelectWork(id)}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-xs text-ink-4">
              选择左侧一条通知即可在此预览并直接处理关联工作卡
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
