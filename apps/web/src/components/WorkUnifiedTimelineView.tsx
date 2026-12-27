import { useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelWorkCardRun,
  dispatchWorkCardRun,
  retryWorkCardRun,
} from '../agent/workRunExecutor';
import { formatVetoCountdown, type BotVetoActionRecord } from '../lib/botTrustLadder';
import { renderMarkdownDoc } from '../lib/markdown';
import { loadSquads, type SquadDefinition } from '../lib/squads';
import {
  evaluateWorkCommentTriggers,
  evaluateWorkStatusTrigger,
  isParkedWorkStage,
  renderAgentAnswerMarkdown,
  type TriggerCandidateAgent,
} from '../lib/workTriggers';
import type {
  AgentQuestionPayload,
  NativeWorkCard,
  NativeWorkCommentRecord,
  NativeWorkEvidence,
  NativeWorkRunRecord,
  NativeWorkSessionRecord,
  WorkCardAssigneeType,
  WorkCardStage,
} from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';
import WorkCommentComposer, { saveWorkCommentDraft } from './work-detail/WorkCommentComposer';
import {
  WorkDetailHeader,
  WorkDetailTopBar,
  type LegacyPortalTab,
} from './work-detail/WorkDetailHeader';
import WorkInspectorSidebar, { WORK_STAGE_LABELS } from './work-detail/WorkInspectorSidebar';
import WorkQuestionCard from './work-detail/WorkQuestionCard';
import WorkRunCard from './work-detail/WorkRunCard';
import WorkSubtasksAndDeps from './work-detail/WorkSubtasksAndDeps';
import { useUI } from '../stores/ui';

export interface WorkUnifiedTimelineViewProps {
  card: NativeWorkCard;
  sessions: NativeWorkSessionRecord[];
  evidences: NativeWorkEvidence[];
  gitBranch?: string | null;
  onClose: () => void;
  onOpenDiff?: () => void;
  onOpenTerminal?: () => void;
  onOpenSession?: (session: NativeWorkSessionRecord) => void;
  onSpawnWorktree?: () => void;
  onOpenLegacyTab?: (tab: LegacyPortalTab) => void;
}

function formatShortTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return new Date(ts).toLocaleDateString();
}

function parseQuestionPayload(raw: string | null): AgentQuestionPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AgentQuestionPayload>;
    if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) return null;
    return parsed as AgentQuestionPayload;
  } catch {
    return null;
  }
}

function vetoMatchesCard(veto: BotVetoActionRecord, card: NativeWorkCard): boolean {
  if (veto.payloadJson) {
    try {
      const parsed = JSON.parse(veto.payloadJson) as Record<string, unknown>;
      const refId = parsed.todoId ?? parsed.cardId ?? parsed.workId;
      if (typeof refId === 'string' && refId.trim()) {
        return refId.trim() === card.id;
      }
    } catch {
      // fall through to text fallback
    }
  }
  if (veto.summary.includes(card.id)) return true;
  return card.title.length >= 6 && veto.title.includes(card.title);
}

type MergedTimelineEntry =
  | { kind: 'run'; ts: number; run: NativeWorkRunRecord }
  | { kind: 'comment'; ts: number; comment: NativeWorkCommentRecord }
  | { kind: 'evidence'; ts: number; evidence: NativeWorkEvidence };

export default function WorkUnifiedTimelineView({
  card,
  sessions,
  evidences,
  gitBranch,
  onClose,
  onOpenDiff,
  onOpenTerminal,
  onOpenSession,
  onSpawnWorktree,
  onOpenLegacyTab,
}: WorkUnifiedTimelineViewProps) {
  const scope = useAuth(() => resolveButlerAccountScope());
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const bots = useBotProfiles((s) => s.bots);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);

  const allRuns = useWorkLedger((s) => s.runs);
  const allComments = useWorkLedger((s) => s.comments);
  const persistedSquads = useWorkLedger((s) => s.squads);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const addComment = useWorkLedger((s) => s.addComment);
  const answerComment = useWorkLedger((s) => s.answerComment);

  const vetoActions = useBotTrust((s) => s.vetoActions);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);

  const [composerText, setComposerText] = useState('');
  const [noteMode, setNoteMode] = useState(false);
  const [steerMode, setSteerMode] = useState(false);
  const [uncheckedIds, setUncheckedIds] = useState<Set<string>>(() => new Set());
  const [expandedRuns, setExpandedRuns] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void hydrateBots(scope);
  }, [scope, hydrateBots]);

  const cardRuns = useMemo(
    () => allRuns.filter((r) => r.todoId === card.id).sort((a, b) => a.startedAt - b.startedAt),
    [allRuns, card.id],
  );

  const cardComments = useMemo(
    () => allComments.filter((c) => c.todoId === card.id).sort((a, b) => a.createdAt - b.createdAt),
    [allComments, card.id],
  );

  const cardVetos = useMemo(
    () =>
      vetoActions.filter(
        (v) =>
          (v.status === 'pending' || v.status === 'ready_to_execute')
          && vetoMatchesCard(v, card),
      ),
    [vetoActions, card],
  );

  useEffect(() => {
    if (cardVetos.length === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [cardVetos.length]);

  const squads = useMemo<SquadDefinition[]>(() => {
    if (persistedSquads.length > 0) {
      return persistedSquads.map((sq) => ({
        id: sq.id,
        name: sq.name,
        description: sq.description || '',
        mode: sq.mode,
        leaderBotId: sq.leaderBotId,
        memberBotIds: sq.memberBotIds,
        workflowStage: sq.workflowStage ?? undefined,
      }));
    }
    return loadSquads(scope);
  }, [persistedSquads, scope]);

  const candidateAgents = useMemo<TriggerCandidateAgent[]>(
    () =>
      bots.map((bot) => ({
        id: bot.id,
        slug: bot.slug,
        name: bot.name,
        paused: bot.paused,
        runtimeLabel: bot.engineKind === 'acp' ? `ACP · ${bot.engineAgentId || 'auto'}` : 'Pi 内置',
      })),
    [bots],
  );

  const selectedSquadId = useMemo(
    () =>
      card.state.assigneeType === 'squad' && card.state.assigneeId
        ? (squads.some((sq) => sq.id === card.state.assigneeId) ? card.state.assigneeId : null)
        : null,
    [card.state.assigneeType, card.state.assigneeId, squads],
  );

  const assigneeAgent = useMemo<TriggerCandidateAgent | null>(() => {
    if (card.state.assigneeType === 'human') return null;
    if (card.state.assigneeType === 'squad' && card.state.assigneeId) {
      const squad = squads.find((sq) => sq.id === card.state.assigneeId);
      if (squad) {
        return candidateAgents.find((a) => a.id === squad.leaderBotId) ?? candidateAgents[0] ?? null;
      }
    }
    if (card.state.assigneeType === 'agent' && card.state.assigneeId) {
      return candidateAgents.find((a) => a.id === card.state.assigneeId) ?? null;
    }
    if (card.state.ownerKind === 'human') return null;
    return candidateAgents[0] ?? null;
  }, [card.state.assigneeType, card.state.assigneeId, card.state.ownerKind, squads, candidateAgents]);

  const activeRunningRun = useMemo(
    () => [...cardRuns].reverse().find((r) => r.status === 'running' || r.status === 'queued') ?? null,
    [cardRuns],
  );

  const runningAgent = useMemo<TriggerCandidateAgent | null>(() => {
    if (!activeRunningRun) return null;
    return (
      candidateAgents.find((a) => a.id === activeRunningRun.agentId) ?? {
        id: activeRunningRun.agentId,
        slug: activeRunningRun.agentId,
        name: activeRunningRun.agentName,
        runtimeLabel: activeRunningRun.runtimeLabel ?? '本机运行时',
      }
    );
  }, [activeRunningRun, candidateAgents]);

  const plannedTriggers = useMemo(
    () =>
      evaluateWorkCommentTriggers({
        body: composerText,
        stage: card.state.stage,
        noteMode,
        steerMode,
        agents: candidateAgents,
        assigneeAgent,
        runningAgent,
      }),
    [composerText, card.state.stage, noteMode, steerMode, candidateAgents, assigneeAgent, runningAgent],
  );

  const mergedTimeline = useMemo<MergedTimelineEntry[]>(() => {
    const list: MergedTimelineEntry[] = [];
    for (const run of cardRuns) list.push({ kind: 'run', ts: run.startedAt, run });
    for (const comment of cardComments) list.push({ kind: 'comment', ts: comment.createdAt, comment });
    for (const evidence of evidences) list.push({ kind: 'evidence', ts: evidence.createdAt, evidence });
    return list.sort((a, b) => a.ts - b.ts);
  }, [cardRuns, cardComments, evidences]);

  const toggleRun = (id: string) => {
    setExpandedRuns((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTriggerCheck = (agentId: string) => {
    setUncheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const handleStageChange = async (nextStage: WorkCardStage) => {
    const prevStage = card.state.stage;
    try {
      const updatedCard = await updateCard(card.id, {
        stage: nextStage,
        ...(nextStage === 'done' ? { humanConfirmedDone: true } : {}),
      });
      const trigger = evaluateWorkStatusTrigger({
        prevStage,
        nextStage,
        assigneeAgent,
      });
      if (trigger) {
        void dispatchWorkCardRun({
          card: updatedCard,
          agentId: trigger.agentId,
          agentName: trigger.agentName,
          runtimeLabel: trigger.runtimeLabel,
          triggerSource: trigger.source,
          instruction: card.state.nextStep?.trim() || card.state.goal?.trim() || card.title,
          reason: trigger.reason,
          initiatorName: userName,
          squadId: selectedSquadId,
          gitBranch,
        }).catch((err) => {
          toast.error(err instanceof Error ? err.message : '派发执行失败');
        });
        toast.info(`已移出待开始并自动唤醒 ${trigger.agentName}`);
      } else if (nextStage === 'verifying') {
        const workflowSquad = squads.find((sq) => sq.workflowStage === 'verifying');
        if (workflowSquad) {
          const leader = candidateAgents.find((a) => a.id === workflowSquad.leaderBotId) ?? candidateAgents[0];
          if (leader) {
            void dispatchWorkCardRun({
              card: updatedCard,
              agentId: leader.id,
              agentName: leader.name,
              runtimeLabel: leader.runtimeLabel,
              triggerSource: 'workflow',
              instruction: '任务已进入待验收列，请核对改动范围、测试结果与验收证据，给出明确验收意见。',
              reason: `看板列「待验收」自动交棒：${workflowSquad.name}`,
              initiatorName: userName,
              squadId: workflowSquad.id,
              gitBranch,
            }).catch((err) => {
              toast.error(err instanceof Error ? err.message : '自动交棒失败');
            });
            toast.info(`已进入待验收，自动交棒 ${workflowSquad.name}`);
            return;
          }
        }
        toast.info(`状态已更新为 ${WORK_STAGE_LABELS[nextStage]}`);
      } else {
        toast.info(`状态已更新为 ${WORK_STAGE_LABELS[nextStage]}`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '更新状态失败');
    }
  };

  const handleAssigneeChange = async (
    nextAssigneeType: WorkCardAssigneeType,
    nextAssigneeId: string | null,
  ) => {
    const nextOwnerKind = nextAssigneeType === 'human' ? 'human' : 'ai_dispatched';
    try {
      await updateCard(card.id, {
        ownerKind: nextOwnerKind,
        assigneeType: nextAssigneeType,
        assigneeId: nextAssigneeId,
      });
      if (nextAssigneeType !== 'human' && isParkedWorkStage(card.state.stage)) {
        toast.info('已指派负责人（当前停在待开始，静默挂起 0 Token）');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '更新负责人失败');
    }
  };

  const handleSendComment = async () => {
    const body = composerText.trim();
    if (!body || submitting) return;
    setSubmitting(true);
    try {
      const effectiveTriggers = plannedTriggers.filter((tr) => !uncheckedIds.has(tr.agentId));
      const kind = noteMode || /^\/note(?:\s|$)/iu.test(body)
        ? 'note'
        : steerMode
          ? 'steer'
          : 'comment';
      const createdComment = await addComment({
        todoId: card.id,
        authorKind: 'human',
        authorName: userName,
        kind,
        body,
      });

      for (const trigger of effectiveTriggers) {
        void dispatchWorkCardRun({
          card,
          agentId: trigger.agentId,
          agentName: trigger.agentName,
          runtimeLabel: trigger.runtimeLabel,
          triggerSource: trigger.source,
          instruction: body,
          reason: trigger.reason,
          initiatorName: userName,
          steer: trigger.source === 'steer',
          squadId: selectedSquadId,
          gitBranch,
          commentId: createdComment.id,
        }).catch((err) => {
          toast.error(err instanceof Error ? err.message : `唤醒 ${trigger.agentName} 失败`);
        });
      }

      setComposerText('');
      saveWorkCommentDraft(card.id, '');
      setUncheckedIds(new Set());
      if (effectiveTriggers.length > 0) {
        toast.info(`已唤醒 ${effectiveTriggers.map((t) => t.agentName).join('、')}`);
      }
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '发送失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAnswerQuestion = async (
    comment: NativeWorkCommentRecord,
    payload: AgentQuestionPayload,
    answers: Record<string, string[]>,
  ) => {
    const rendered = renderAgentAnswerMarkdown(payload, answers);
    if (!rendered) {
      toast.error('请先选择至少一个选项或填写自定义内容');
      return;
    }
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
      if (comment.authorId) {
        void dispatchWorkCardRun({
          card,
          agentId: comment.authorId,
          agentName: comment.authorName,
          triggerSource: 'mention',
          instruction: `人类已确认你的决策选项，请基于以下结果继续推进：\n${rendered}`,
          reason: '收到决策回答并继续推进',
          initiatorName: userName,
          squadId: selectedSquadId,
          gitBranch,
        }).catch((err) => {
          toast.error(err instanceof Error ? err.message : '回流执行失败');
        });
      }
      toast.info(`回答已回流给 ${comment.authorName}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交回答失败');
    }
  };

  const handleDismissQuestion = async (comment: NativeWorkCommentRecord) => {
    try {
      await answerComment({
        id: comment.id,
        answeredBy: userName,
        answerJson: JSON.stringify({ __dismissed__: true }),
      });
      toast.info('已标记为暂不回答（不唤醒 Agent）');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败');
    }
  };

  const handleCancelRun = (runId: string) => {
    void cancelWorkCardRun(runId)
      .then(() => toast.info('已发送中止指令'))
      .catch((err) => toast.error(err instanceof Error ? err.message : '中止失败'));
  };

  const handleRetryRun = (runId: string) => {
    void retryWorkCardRun(runId)
      .then((res) => {
        if (res) toast.info(`已重新发起 ${res.run.agentName} 执行`);
        else toast.error('未找到可重试的执行上下文');
      })
      .catch((err) => toast.error(err instanceof Error ? err.message : '重试失败'));
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-4">
      <WorkDetailTopBar
        card={card}
        onClose={onClose}
        onOpenDiff={onOpenDiff}
        onOpenTerminal={onOpenTerminal}
        onSpawnWorktree={onSpawnWorktree}
        onOpenLegacyTab={onOpenLegacyTab}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-8 py-7 select-text">
            <div className="mx-auto max-w-[660px] space-y-6">
              <WorkDetailHeader
                card={card}
                onSaveTitle={async (title) => {
                  try {
                    await updateCard(card.id, { title });
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : '更新标题失败');
                  }
                }}
                onSaveGoal={async (goal) => {
                  try {
                    await updateCard(card.id, { goal: goal || null });
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : '更新描述失败');
                  }
                }}
              />

              <WorkSubtasksAndDeps
                card={card}
                onSelectWork={(id) => useUI.getState().setWorkSelectedId(id)}
              />

              {cardVetos.map((veto) => (
                <div
                  key={veto.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-soft bg-surface-3 px-4 py-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                      <span className="font-medium text-ink">{veto.title}</span>
                      <span className="font-mono text-warning">
                        {formatVetoCountdown(veto.expiresAt, nowTick).label}
                      </span>
                    </div>
                    {veto.summary && <div className="pl-3.5 text-ink-3">{veto.summary}</div>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void cancelVeto(scope, veto.id, '用户在工作时间线中否决')}
                      className="rounded-md px-2.5 py-1 text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
                    >
                      否决
                    </button>
                    <button
                      type="button"
                      onClick={() => void approveVetoNow(scope, veto.id)}
                      className="rounded-md bg-primary px-3 py-1 font-medium text-white hover:opacity-90"
                    >
                      立即放行
                    </button>
                  </div>
                </div>
              ))}

              <div className="flex items-center gap-3 pt-1 text-xs text-ink-3">
                <span>动态与执行</span>
                <div className="flex-1 border-b border-line-soft" />
              </div>

              <div className="space-y-4">
                {mergedTimeline.length === 0 && (
                  <div className="py-4 text-xs text-ink-4">
                    暂无执行记录。移出「待开始」或在下方 @提及 Agent 即可唤醒执行。
                  </div>
                )}

                {mergedTimeline.map((entry) => {
                  if (entry.kind === 'run') {
                    const { run } = entry;
                    const linkedSession = run.sessionId
                      ? sessions.find((s) => s.id === run.sessionId || s.nativeSessionId === run.sessionId) ?? null
                      : null;
                    return (
                      <WorkRunCard
                        key={run.id}
                        run={run}
                        expanded={expandedRuns.has(run.id)}
                        linkedSession={linkedSession}
                        onToggle={toggleRun}
                        onCancelRun={handleCancelRun}
                        onRetryRun={handleRetryRun}
                        onSteerRun={() => {
                          setSteerMode(true);
                          setNoteMode(false);
                          composerRef.current?.focus();
                        }}
                        onOpenDiff={onOpenDiff}
                        onOpenSession={onOpenSession}
                      />
                    );
                  }

                  if (entry.kind === 'evidence') {
                    const { evidence } = entry;
                    return (
                      <div key={evidence.id} className="flex items-center justify-between gap-3 text-xs text-ink-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${evidence.passed ? 'bg-success' : 'bg-danger'}`} />
                          <span className="truncate font-medium text-ink">{evidence.title}</span>
                          {evidence.summary && <span className="truncate">{evidence.summary}</span>}
                        </div>
                        <span className="shrink-0 text-xs">{formatShortTime(evidence.createdAt)}</span>
                      </div>
                    );
                  }

                  const { comment } = entry;
                  const questionPayload = comment.kind === 'question' ? parseQuestionPayload(comment.questionJson) : null;
                  if (questionPayload) {
                    return (
                      <WorkQuestionCard
                        key={comment.id}
                        comment={comment}
                        payload={questionPayload}
                        shortTime={formatShortTime(comment.createdAt)}
                        onSubmit={handleAnswerQuestion}
                        onDismiss={handleDismissQuestion}
                      />
                    );
                  }

                  const initials = Array.from(comment.authorName.trim())[0] ?? '我';
                  return (
                    <div key={comment.id} className="flex items-start gap-2.5 text-xs">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-fill-2 text-2xs font-medium text-ink">
                        {initials}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-ink">{comment.authorName}</span>
                          {comment.kind === 'note' && <span className="text-xs text-ink-4">静默备注</span>}
                          {comment.kind === 'steer' && <span className="text-xs text-primary">Steer</span>}
                          <span className="text-xs text-ink-4">{formatShortTime(comment.createdAt)}</span>
                        </div>
                        <div className="leading-relaxed text-ink">
                          {renderMarkdownDoc(comment.body)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <WorkCommentComposer
            cardId={card.id}
            composerRef={composerRef}
            composerText={composerText}
            onChangeText={setComposerText}
            noteMode={noteMode}
            onChangeNoteMode={setNoteMode}
            steerMode={steerMode}
            onChangeSteerMode={setSteerMode}
            hasActiveRunningRun={Boolean(activeRunningRun)}
            candidateAgents={candidateAgents}
            squads={squads}
            plannedTriggers={plannedTriggers}
            uncheckedIds={uncheckedIds}
            onToggleTriggerCheck={toggleTriggerCheck}
            submitting={submitting}
            onSend={handleSendComment}
          />
        </div>

        <WorkInspectorSidebar
          card={card}
          userName={userName}
          gitBranch={gitBranch}
          squads={squads}
          candidateAgents={candidateAgents}
          sessions={sessions}
          onStageChange={handleStageChange}
          onAssigneeChange={handleAssigneeChange}
          onUpdateCardFields={async (patch) => {
            try {
              await updateCard(card.id, patch);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : '更新属性失败');
            }
          }}
          onOpenSession={onOpenSession}
          onOpenLegacyTab={onOpenLegacyTab}
        />
      </div>
    </div>
  );
}
