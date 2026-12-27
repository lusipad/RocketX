import { useEffect, useMemo, useState } from 'react';
import { dispatchWorkCardRun } from '../agent/workRunExecutor';
import { evaluateAndDispatchDueWakeups } from '../agent/workWakeupScheduler';
import {
  cardAssigneeKey,
  DEFAULT_WORK_FILTER_STATE,
  filterWorkCards,
  sortWorkCards,
  type WorkFilterState,
} from '../lib/workFiltering';
import { evaluateWorkStatusTrigger } from '../lib/workTriggers';
import { resolveWorkflowStageHandoff } from '../lib/workWorkflows';
import type {
  NativeWorkCard,
  NativeWorkCommentRecord,
  NativeWorkRunRecord,
  NativeWorkSessionRecord,
  WorkCardAssigneeType,
  WorkCardStage,
} from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLabels } from '../stores/workLabels';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkWorkflows } from '../stores/workWorkflows';
import WorkCardPortal from './WorkCardPortal';
import {
  WorkGanttView,
  WorkSwimlaneView,
  WorkTableView,
} from './work/WorkAdvancedViews';
import WorkBatchBar from './work/WorkBatchBar';
import WorkFilterBar from './work/WorkFilterBar';
import WorkInboxView from './work/WorkInboxView';
import WorkflowConfigDialog from './work/WorkflowConfigDialog';
import {
  InlineAssigneePicker,
  InlinePriorityPicker,
  InlineStagePicker,
} from './work/WorkPickers';

export type WorkSpaceViewMode = 'list' | 'kanban' | 'table' | 'swimlane' | 'gantt' | 'inbox';

export interface WorkSpaceBoardProps {
  viewMode: WorkSpaceViewMode;
  projectFilter: string;
  defaultAssigneeFilter?: string;
  selectedWorkId: string | null;
  onSelectWork: (todoId: string | null) => void;
  onChangeViewMode: (mode: WorkSpaceViewMode) => void;
  onCreateWork: () => void;
}

type DisplayBucket = 'needs_you' | 'in_progress' | 'in_review' | 'backlog' | 'done';

const BUCKET_META: Record<DisplayBucket, { label: string; targetStage: WorkCardStage; dot: string }> = {
  needs_you: { label: '需要你', targetStage: 'in_progress', dot: 'bg-warning' },
  in_progress: { label: '进行中', targetStage: 'in_progress', dot: 'bg-primary' },
  in_review: { label: '待验收', targetStage: 'verifying', dot: 'bg-success' },
  backlog: { label: '待开始', targetStage: 'ready', dot: 'bg-ink-4/60' },
  done: { label: '已完成', targetStage: 'done', dot: 'bg-ink-4/40' },
};

function StatusGlyph({ bucket }: { bucket: DisplayBucket }) {
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${BUCKET_META[bucket].dot}`}
      aria-hidden="true"
    />
  );
}

function classifyCard(
  card: NativeWorkCard,
  unansweredQuestionCardIds: ReadonlySet<string>,
  runningByCardId: ReadonlyMap<string, string>,
): DisplayBucket {
  if (card.done || card.state.stage === 'done') return 'done';
  if (
    unansweredQuestionCardIds.has(card.id)
    || card.state.waitState === 'waiting_input'
    || card.state.waitState === 'waiting_approval'
    || card.state.waitState === 'blocked'
  ) {
    return 'needs_you';
  }
  if (card.state.stage === 'verifying') return 'in_review';
  if (card.state.stage === 'in_progress' || runningByCardId.has(card.id)) return 'in_progress';
  return 'backlog';
}

function shortCardKey(card: NativeWorkCard): string {
  if (card.adoWorkItemId) return `ADO-${card.adoWorkItemId}`;
  const clean = card.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase();
  return `RCX-${clean}`;
}

function cardSourceLabel(card: NativeWorkCard): string | null {
  if (card.roomName) return `#${card.roomName}`;
  if (card.state.projectKey) return card.state.projectKey;
  if (card.adoProject) return card.adoProject;
  return null;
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

function runningAgentLabel(
  cardId: string,
  runs: readonly NativeWorkRunRecord[],
  sessions: readonly NativeWorkSessionRecord[],
): string | null {
  const activeRun = [...runs]
    .reverse()
    .find((r) => r.todoId === cardId && (r.status === 'running' || r.status === 'queued' || r.status === 'verifying'));
  if (activeRun) return activeRun.agentName;
  const activeSession = sessions.find((s) => s.todoId === cardId && s.runtimeStatus === 'running');
  if (activeSession) return activeSession.runtime === 'codex' ? 'Codex' : activeSession.runtime;
  return null;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

interface BatchUndoEntry {
  cardId: string;
  stage: WorkCardStage;
  priority: number;
  ownerKind: NativeWorkCard['state']['ownerKind'];
  assigneeType?: WorkCardAssigneeType;
  assigneeId?: string | null;
  waitState: NativeWorkCard['state']['waitState'];
}

export default function WorkSpaceBoard({
  viewMode,
  projectFilter,
  defaultAssigneeFilter,
  selectedWorkId,
  onSelectWork,
  onChangeViewMode,
  onCreateWork,
}: WorkSpaceBoardProps) {
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const cards = useWorkLedger((s) => s.cards);
  const runs = useWorkLedger((s) => s.runs);
  const comments = useWorkLedger((s) => s.comments);
  const sessions = useWorkLedger((s) => s.sessions);
  const squads = useWorkLedger((s) => s.squads);
  const updateCard = useWorkLedger((s) => s.updateCard);

  const bots = useBotProfiles((s) => s.bots);
  const labels = useWorkLabels((s) => s.labels);
  const hydrateLabels = useWorkLabels((s) => s.hydrate);
  const setFloatingChatOpen = useUI((s) => s.setFloatingChatOpen);
  const setComposerDraft = useCodexWorkspace((s) => s.setComposerDraft);

  const [filter, setFilter] = useState<WorkFilterState>(() => ({
    ...DEFAULT_WORK_FILTER_STATE,
    assignee: defaultAssigneeFilter ?? 'all',
  }));
  useEffect(() => {
    setFilter((prev) => ({ ...prev, assignee: defaultAssigneeFilter ?? 'all' }));
  }, [defaultAssigneeFilter]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [batchUndo, setBatchUndo] = useState<BatchUndoEntry[] | null>(null);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropBucket, setDropBucket] = useState<DisplayBucket | null>(null);
  const [workflowDialogOpen, setWorkflowDialogOpen] = useState(false);
  const workflowConfig = useWorkWorkflows((s) => s.workflow);

  useEffect(() => {
    void hydrateLabels();
  }, [hydrateLabels]);

  const unansweredQuestionCardIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of comments as readonly NativeWorkCommentRecord[]) {
      if (c.kind === 'question' && !c.answeredAt) set.add(c.todoId);
    }
    return set;
  }, [comments]);

  const runningByCardId = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of cards) {
      const label = runningAgentLabel(card.id, runs, sessions);
      if (label) map.set(card.id, label);
    }
    return map;
  }, [cards, runs, sessions]);

  const runningCardIdSet = useMemo(() => new Set(runningByCardId.keys()), [runningByCardId]);

  const filteredOpenCards = useMemo(() => {
    const filtered = filterWorkCards(
      cards,
      { ...filter, showDone: false },
      { projectFilter, runningCardIds: runningCardIdSet },
    );
    return sortWorkCards(filtered, filter.sortField, filter.sortDir);
  }, [cards, filter, projectFilter, runningCardIdSet]);

  const doneCards = useMemo(() => {
    const allDone = filterWorkCards(
      cards,
      { ...filter, showDone: true },
      { projectFilter, runningCardIds: runningCardIdSet },
    ).filter((c) => c.done || c.state.stage === 'done');
    return sortWorkCards(allDone, filter.sortField, filter.sortDir);
  }, [cards, filter, projectFilter, runningCardIdSet]);

  const groupedByBucket = useMemo(() => {
    const map: Record<DisplayBucket, NativeWorkCard[]> = {
      needs_you: [],
      in_progress: [],
      in_review: [],
      backlog: [],
      done: doneCards,
    };
    for (const card of filteredOpenCards) {
      const bucket = classifyCard(card, unansweredQuestionCardIds, runningByCardId);
      map[bucket].push(card);
    }
    return map;
  }, [filteredOpenCards, doneCards, unansweredQuestionCardIds, runningByCardId]);

  const dynamicListGroups = useMemo<Array<{ key: string; label: string; bucket?: DisplayBucket; cards: NativeWorkCard[] }>>(() => {
    if (filter.groupBy === 'status') {
      const order: DisplayBucket[] = ['needs_you', 'in_progress', 'in_review', 'backlog'];
      return order
        .filter((b) => groupedByBucket[b].length > 0)
        .map((b) => ({ key: b, label: BUCKET_META[b].label, bucket: b, cards: groupedByBucket[b] }));
    }
    if (filter.groupBy === 'priority') {
      const labelsMap: Record<number, string> = { 1: 'P1 紧急', 2: 'P2 高', 3: 'P3 中', 4: 'P4 低' };
      return [1, 2, 3, 4]
        .map((p) => ({
          key: `p-${p}`,
          label: labelsMap[p],
          cards: filteredOpenCards.filter((c) => (c.priority >= 1 && c.priority <= 4 ? c.priority : 3) === p),
        }))
        .filter((g) => g.cards.length > 0);
    }
    if (filter.groupBy === 'assignee') {
      const byKey = new Map<string, NativeWorkCard[]>();
      for (const c of filteredOpenCards) {
        const k = cardAssigneeKey(c);
        const list = byKey.get(k) ?? [];
        list.push(c);
        byKey.set(k, list);
      }
      return [...byKey.entries()].map(([k, list]) => {
        let label = '未指派';
        if (k === 'human') label = `${userName}（人类）`;
        else if (k.startsWith('agent:')) {
          const id = k.slice('agent:'.length);
          label = bots.find((b) => b.id === id)?.name || id;
        } else if (k.startsWith('squad:')) {
          const id = k.slice('squad:'.length);
          label = `${squads.find((s) => s.id === id)?.name || id}（小队）`;
        }
        return { key: k, label, cards: list };
      });
    }
    // project
    const byProj = new Map<string, NativeWorkCard[]>();
    for (const c of filteredOpenCards) {
      const proj = (c.state.projectKey || c.adoProject || '').trim() || '未分类';
      const list = byProj.get(proj) ?? [];
      list.push(c);
      byProj.set(proj, list);
    }
    return [...byProj.entries()].map(([proj, list]) => ({ key: proj, label: proj, cards: list }));
  }, [filter.groupBy, groupedByBucket, filteredOpenCards, userName, bots, squads]);

  const selectedCard = useMemo(
    () => (selectedWorkId ? cards.find((c) => c.id === selectedWorkId) ?? null : null),
    [cards, selectedWorkId],
  );

  const resolveTargetBotForCard = (card: NativeWorkCard) => {
    const ledgerSquads = useWorkLedger.getState().squads;
    const { assigneeType, assigneeId } = card.state;
    if (assigneeType === 'human') return { bot: null, squadId: null as string | null };
    if (assigneeType === 'squad' && assigneeId) {
      const sq = ledgerSquads.find((s) => s.id === assigneeId);
      const leader = sq ? bots.find((b) => b.id === sq.leaderBotId) ?? bots[0] ?? null : bots[0] ?? null;
      return { bot: leader, squadId: sq?.id ?? assigneeId };
    }
    if (assigneeType === 'agent' && assigneeId) {
      return { bot: bots.find((b) => b.id === assigneeId) ?? bots[0] ?? null, squadId: null as string | null };
    }
    return { bot: bots[0] ?? null, squadId: null as string | null };
  };

  const transitionCardStageWithTrigger = async (card: NativeWorkCard, nextStage: WorkCardStage, position?: number) => {
    const prevStage = card.state.stage;
    try {
      const updatedCard = await updateCard(card.id, {
        stage: nextStage,
        ...(position != null ? { position } : {}),
        ...(nextStage === 'in_progress' ? { waitState: 'none', waitReason: null } : {}),
        ...(nextStage === 'done' ? { humanConfirmedDone: true } : {}),
      });
      if (nextStage === 'done') {
        void evaluateAndDispatchDueWakeups(Date.now()).catch(() => undefined);
      }
      const wfHandoff = resolveWorkflowStageHandoff({
        workflow: workflowConfig,
        prevStage,
        nextStage,
        cardUpdatedAt: card.updatedAt ?? card.createdAt,
      });
      if (wfHandoff.shouldTrigger && wfHandoff.handlerId) {
        const wfBot =
          wfHandoff.handlerType === 'squad'
            ? (() => {
                const sq = squads.find((s) => s.id === wfHandoff.handlerId);
                return sq ? bots.find((b) => b.id === sq.leaderBotId) ?? bots[0] : bots[0];
              })()
            : bots.find((b) => b.id === wfHandoff.handlerId);
        if (wfBot && !wfBot.paused) {
          void dispatchWorkCardRun({
            card: updatedCard,
            agentId: wfBot.id,
            agentName: wfBot.name,
            runtimeLabel: wfBot.engineKind === 'acp' ? `ACP · ${wfBot.engineAgentId || 'auto'}` : 'Pi 内置',
            triggerSource: 'workflow',
            instruction: wfHandoff.instructions || card.state.nextStep?.trim() || card.state.goal?.trim() || card.title,
            reason: wfHandoff.reason,
            initiatorName: userName,
            squadId: wfHandoff.handlerType === 'squad' ? wfHandoff.handlerId : null,
          }).catch((err) => toast.error(err instanceof Error ? err.message : '工作流交棒失败'));
          toast.info(`${wfHandoff.reason}：已唤醒 ${wfBot.name}`);
          return;
        }
      }
      const { bot: targetBot, squadId } = resolveTargetBotForCard(updatedCard);
      if (targetBot) {
        const trigger = evaluateWorkStatusTrigger({
          prevStage,
          nextStage,
          assigneeAgent: {
            id: targetBot.id,
            slug: targetBot.slug,
            name: targetBot.name,
            paused: targetBot.paused,
            runtimeLabel: targetBot.engineKind === 'acp' ? `ACP · ${targetBot.engineAgentId || 'auto'}` : 'Pi 内置',
          },
        });
        if (trigger) {
          void dispatchWorkCardRun({
            card: updatedCard,
            agentId: trigger.agentId,
            agentName: trigger.agentName,
            runtimeLabel: trigger.runtimeLabel,
            triggerSource: 'status',
            instruction: card.state.nextStep?.trim() || card.state.goal?.trim() || card.title,
            reason: trigger.reason,
            initiatorName: userName,
            squadId,
          }).catch((err) => toast.error(err instanceof Error ? err.message : '派发执行失败'));
          toast.info(`已移至「进行中」并唤醒 ${trigger.agentName}`);
          return;
        }
      }
      if (prevStage !== nextStage) {
        toast.info('已更新任务状态');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '状态更新失败');
    }
  };

  const quickContinueCard = async (card: NativeWorkCard) => {
    try {
      const updatedCard = await updateCard(card.id, {
        stage: 'in_progress' as WorkCardStage,
        waitState: 'none',
        waitReason: null,
      });
      const { bot: targetBot, squadId } = resolveTargetBotForCard(updatedCard);
      if (targetBot) {
        void dispatchWorkCardRun({
          card: updatedCard,
          agentId: targetBot.id,
          agentName: targetBot.name,
          runtimeLabel: targetBot.engineKind === 'acp' ? `ACP · ${targetBot.engineAgentId || 'auto'}` : 'Pi 内置',
          triggerSource: 'manual',
          instruction: '用户已确认放行：请在独立隔离分支完成提交、推送并触发验证或提 Draft PR；若核实冗余可直接自动归档。',
          reason: '一键确认并继续推进',
          initiatorName: userName,
          squadId,
        }).catch((err) => toast.error(err instanceof Error ? err.message : '派发执行失败'));
        toast.info(`已确认放行，唤醒 ${targetBot.name} 继续推进`);
      } else {
        toast.info('已移至进行中');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败');
    }
  };

  const quickArchiveCard = async (card: NativeWorkCard) => {
    try {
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
          waitReason: '用户一键归档',
        });
      }
      toast.info(`已归档「${card.title.slice(0, 28)}」`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '归档失败');
    }
  };

  // Batch helpers with Undo snapshot
  const captureSelectedUndo = (): { targetCards: NativeWorkCard[]; snapshot: BatchUndoEntry[] } => {
    const targetCards = cards.filter((c) => selectedIds.has(c.id));
    const snapshot: BatchUndoEntry[] = targetCards.map((c) => ({
      cardId: c.id,
      stage: c.state.stage,
      priority: c.priority,
      ownerKind: c.state.ownerKind,
      assigneeType: c.state.assigneeType,
      assigneeId: c.state.assigneeId,
      waitState: c.state.waitState,
    }));
    return { targetCards, snapshot };
  };

  const handleBatchStage = async (stage: WorkCardStage) => {
    const { targetCards, snapshot } = captureSelectedUndo();
    if (targetCards.length === 0) return;
    setBatchUndo(snapshot);
    for (const c of targetCards) {
      await updateCard(c.id, {
        stage,
        ...(stage === 'done' ? { humanConfirmedDone: true } : {}),
      }).catch(() => undefined);
    }
    setSelectedIds(new Set());
    toast.info(`已批量更新 ${targetCards.length} 项状态`);
  };

  const handleBatchPriority = async (priority: number) => {
    const { targetCards, snapshot } = captureSelectedUndo();
    if (targetCards.length === 0) return;
    setBatchUndo(snapshot);
    for (const c of targetCards) {
      await updateCard(c.id, { priority }).catch(() => undefined);
    }
    setSelectedIds(new Set());
    toast.info(`已批量更新 ${targetCards.length} 项优先级为 P${priority}`);
  };

  const handleBatchAssignee = async (type: WorkCardAssigneeType, id: string | null) => {
    const { targetCards, snapshot } = captureSelectedUndo();
    if (targetCards.length === 0) return;
    setBatchUndo(snapshot);
    const ownerKind = type === 'human' || !type ? 'human' : 'ai_dispatched';
    for (const c of targetCards) {
      await updateCard(c.id, { ownerKind, assigneeType: type, assigneeId: id }).catch(() => undefined);
    }
    setSelectedIds(new Set());
    toast.info(`已批量指派 ${targetCards.length} 项工作`);
  };

  const handleBatchArchive = async () => {
    const { targetCards, snapshot } = captureSelectedUndo();
    if (targetCards.length === 0) return;
    setBatchUndo(snapshot);
    for (const c of targetCards) {
      await updateCard(c.id, { waitState: 'canceled', waitReason: '批量归档' }).catch(() => undefined);
    }
    setSelectedIds(new Set());
    toast.info(`已批量归档 ${targetCards.length} 项工作`);
  };

  const handleBatchUndo = async () => {
    if (!batchUndo) return;
    const entries = batchUndo;
    setBatchUndo(null);
    for (const entry of entries) {
      await updateCard(entry.cardId, {
        stage: entry.stage,
        priority: entry.priority,
        ownerKind: entry.ownerKind,
        assigneeType: entry.assigneeType,
        assigneeId: entry.assigneeId,
        waitState: entry.waitState,
      }).catch(() => undefined);
    }
    toast.info(`已撤销对 ${entries.length} 项工作的批量修改`);
  };

  const handleSendSelectedToChief = () => {
    const selectedCards = cards.filter((c) => selectedIds.has(c.id));
    if (selectedCards.length === 0) return;
    const summary = [
      `请帮我统筹评估以下 ${selectedCards.length} 项工作并给出优先推进建议：`,
      ...selectedCards.map((c) => `- [${shortCardKey(c)}] ${c.title}${c.state.goal ? `（${c.state.goal.slice(0, 60)}）` : ''}`),
    ].join('\n');
    setComposerDraft(summary);
    setFloatingChatOpen(true);
    setSelectedIds(new Set());
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // J/K + Enter keyboard nav in list view
  useEffect(() => {
    if (viewMode !== 'list' || selectedCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      if (filteredOpenCards.length === 0) return;
      const key = e.key.toLowerCase();
      const idx = focusedId ? filteredOpenCards.findIndex((c) => c.id === focusedId) : -1;
      if (key === 'j') {
        e.preventDefault();
        const next = filteredOpenCards[Math.min(filteredOpenCards.length - 1, idx + 1)];
        if (next) setFocusedId(next.id);
      } else if (key === 'k') {
        e.preventDefault();
        const prev = filteredOpenCards[Math.max(0, idx <= 0 ? 0 : idx - 1)];
        if (prev) setFocusedId(prev.id);
      } else if (e.key === 'Enter' && focusedId) {
        e.preventDefault();
        onSelectWork(focusedId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, selectedCard, filteredOpenCards, focusedId, onSelectWork]);

  // Seamless in-frame 2-column Issue Detail
  if (selectedCard) {
    return (
      <WorkCardPortal
        card={selectedCard}
        layout="workspace"
        onClose={() => onSelectWork(null)}
        onSelectWork={(id) => onSelectWork(id)}
      />
    );
  }

  const openCount = filteredOpenCards.length;

  const viewSwitcher = (
    <div className="flex items-center gap-1 text-xs">
      {([
        ['list', '列表'],
        ['kanban', '看板'],
        ['table', '表格'],
        ['swimlane', '泳道'],
        ['gantt', '甘特'],
        ['inbox', '收件箱'],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          onClick={() => onChangeViewMode(mode)}
          className={`rounded-md px-2 py-1 transition-colors ${
            viewMode === mode ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
          }`}
        >
          {label}
        </button>
      ))}
      <button
        type="button"
        onClick={() => setWorkflowDialogOpen(true)}
        className="ml-1 rounded-md border border-line-soft px-2 py-0.5 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
      >
        工作流
      </button>
    </div>
  );

  // ---------- TRUE NOTIFICATION STREAM INBOX ----------
  if (viewMode === 'inbox') {
    return (
      <>
        <WorkInboxView
          viewSwitcher={viewSwitcher}
          onSelectWork={(id) => onSelectWork(id)}
        />
        {workflowDialogOpen && <WorkflowConfigDialog onClose={() => setWorkflowDialogOpen(false)} />}
      </>
    );
  }

  // ---------- ADVANCED VIEWS: TABLE / SWIMLANE / GANTT ----------
  if (viewMode === 'table' || viewMode === 'swimlane' || viewMode === 'gantt') {
    const viewTitle = viewMode === 'table' ? '表格' : viewMode === 'swimlane' ? '泳道' : '甘特图';
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-4">
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-ink">
              {projectFilter === 'all' ? viewTitle : `${projectFilter} · ${viewTitle}`}
            </span>
            <span className="tabular-nums text-ink-4">{openCount}</span>
          </div>
          <div className="flex items-center gap-3">
            {viewSwitcher}
            <button type="button" onClick={onCreateWork} className="text-ink-3 hover:text-ink">
              + 新建
            </button>
          </div>
        </header>
        <WorkFilterBar
          filter={filter}
          onChange={setFilter}
          userName={userName}
          bots={bots}
          squads={squads}
          labels={labels}
          showGroupBy={false}
        />
        {viewMode === 'table' && (
          <WorkTableView
            cards={filteredOpenCards}
            userName={userName}
            bots={bots}
            squads={squads}
            onSelectWork={(id) => onSelectWork(id)}
            onUpdateStage={(c, s) => void transitionCardStageWithTrigger(c, s)}
            onUpdatePriority={(id, p) => void updateCard(id, { priority: p })}
            onUpdateAssignee={(id, t, aid) =>
              void updateCard(id, {
                ownerKind: t === 'human' ? 'human' : 'ai_dispatched',
                assigneeType: t,
                assigneeId: aid,
              })
            }
          />
        )}
        {viewMode === 'swimlane' && (
          <WorkSwimlaneView
            cards={filteredOpenCards}
            userName={userName}
            bots={bots}
            squads={squads}
            onSelectWork={(id) => onSelectWork(id)}
          />
        )}
        {viewMode === 'gantt' && (
          <WorkGanttView
            cards={filteredOpenCards}
            onSelectWork={(id) => onSelectWork(id)}
          />
        )}
        {workflowDialogOpen && <WorkflowConfigDialog onClose={() => setWorkflowDialogOpen(false)} />}
      </div>
    );
  }

  // ---------- INTERACTIVE DRAG-AND-DROP 4-COLUMN KANBAN ----------
  if (viewMode === 'kanban') {
    const columns: DisplayBucket[] = ['backlog', 'in_progress', 'needs_you', 'in_review'];
    const handleDropOnColumn = async (targetBucket: DisplayBucket, beforeCardId?: string) => {
      const draggedId = dragCardId;
      setDragCardId(null);
      setDropBucket(null);
      if (!draggedId || draggedId === beforeCardId) return;
      const dragged = cards.find((c) => c.id === draggedId);
      if (!dragged) return;
      const colCards = groupedByBucket[targetBucket].filter((c) => c.id !== draggedId);
      let nextPosition = colCards.length * 100;
      if (beforeCardId) {
        const targetIdx = colCards.findIndex((c) => c.id === beforeCardId);
        if (targetIdx >= 0) {
          const prevPos = targetIdx > 0 ? (colCards[targetIdx - 1].state.position ?? (targetIdx - 1) * 100) : 0;
          const nextPos = colCards[targetIdx].state.position ?? targetIdx * 100;
          nextPosition = Math.round((prevPos + nextPos) / 2);
        }
      }
      if (targetBucket === 'needs_you') {
        await updateCard(dragged.id, { waitState: 'waiting_input', position: nextPosition });
        return;
      }
      await transitionCardStageWithTrigger(dragged, BUCKET_META[targetBucket].targetStage, nextPosition);
    };

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-4">
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-ink">
              {projectFilter === 'all' ? '看板' : projectFilter}
            </span>
            <span className="tabular-nums text-ink-4">{openCount}</span>
          </div>
          <div className="flex items-center gap-3">
            {viewSwitcher}
            <button
              type="button"
              onClick={onCreateWork}
              className="text-ink-3 transition-colors hover:text-ink"
            >
              + 新建
            </button>
          </div>
        </header>

        <WorkFilterBar
          filter={filter}
          onChange={setFilter}
          userName={userName}
          bots={bots}
          squads={squads}
          labels={labels}
          showGroupBy={false}
        />

        <div className="grid min-h-0 flex-1 grid-cols-4 gap-3 overflow-x-auto p-4 min-w-[760px]">
          {columns.map((bucket) => {
            const list = groupedByBucket[bucket];
            const isOver = dropBucket === bucket;
            return (
              <div
                key={bucket}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dropBucket !== bucket) setDropBucket(bucket);
                }}
                onDragLeave={() => {
                  if (dropBucket === bucket) setDropBucket(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleDropOnColumn(bucket);
                }}
                className="flex min-h-0 flex-col"
              >
                <div className="mb-1.5 flex items-center justify-between px-2 py-1 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-ink">
                    <StatusGlyph bucket={bucket} />
                    <span>{BUCKET_META[bucket].label}</span>
                  </div>
                  <span className="tabular-nums text-ink-4">{list.length}</span>
                </div>
                <div
                  className={`flex-1 space-y-2 overflow-y-auto rounded-xl p-2 transition-colors ${
                    isOver ? 'bg-primary/8 ring-1 ring-primary/40' : 'bg-fill-1/60'
                  }`}
                >
                  {list.map((card) => {
                    const live = runningByCardId.get(card.id);
                    const dragging = dragCardId === card.id;
                    return (
                      <div
                        key={card.id}
                        draggable
                        onDragStart={(e) => {
                          setDragCardId(card.id);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', card.id);
                        }}
                        onDragEnd={() => {
                          setDragCardId(null);
                          setDropBucket(null);
                        }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleDropOnColumn(bucket, card.id);
                        }}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectWork(card.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') onSelectWork(card.id);
                        }}
                        className={`cursor-grab space-y-2 rounded-lg border border-line bg-surface-4 p-3 text-xs transition-all hover:bg-fill-hover active:cursor-grabbing ${
                          dragging ? 'opacity-45' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs text-ink-4">
                          <span className="font-mono">{shortCardKey(card)}</span>
                          <div className="flex items-center gap-1.5">
                            <InlinePriorityPicker
                              value={card.priority}
                              onChange={(priority) => void updateCard(card.id, { priority })}
                            />
                            <span className="tabular-nums">{formatAge(card.updatedAt ?? card.createdAt)}</span>
                          </div>
                        </div>
                        <div className="font-medium leading-snug text-ink">{card.title}</div>
                        {card.state.labels && card.state.labels.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {card.state.labels.slice(0, 3).map((lbl) => (
                              <span
                                key={lbl}
                                className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs text-ink-2"
                              >
                                {lbl}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-0.5 text-xs text-ink-3">
                          <span className="truncate">{cardSourceLabel(card) || '未分类'}</span>
                          {bucket === 'backlog' ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void transitionCardStageWithTrigger(card, 'in_progress');
                              }}
                              className="shrink-0 text-primary hover:underline"
                            >
                              移出开跑
                            </button>
                          ) : live ? (
                            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none" title={live} />
                          ) : (
                            <InlineAssigneePicker
                              card={card}
                              userName={userName}
                              bots={bots}
                              squads={squads}
                              onChange={(assigneeType, assigneeId) =>
                                void updateCard(card.id, {
                                  ownerKind: assigneeType === 'human' || !assigneeType ? 'human' : 'ai_dispatched',
                                  assigneeType,
                                  assigneeId,
                                })
                              }
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ---------- ULTRA-CLEAN SINGLE-LINE LINEAR LIST WITH FILTER/PICKERS/BATCH ----------
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-4">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium text-ink">
            {projectFilter === 'all' ? '全部工作' : projectFilter}
          </span>
          <span className="tabular-nums text-ink-4">{openCount}</span>
        </div>
        <div className="flex items-center gap-3">
          {viewSwitcher}
          <button
            type="button"
            onClick={onCreateWork}
            className="text-ink-3 transition-colors hover:text-ink"
          >
            + 新建
          </button>
        </div>
      </header>

      <WorkFilterBar
        filter={filter}
        onChange={setFilter}
        userName={userName}
        bots={bots}
        squads={squads}
        labels={labels}
      />

      <div className="min-h-0 flex-1 overflow-y-auto pb-14">
        {openCount === 0 && doneCards.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-xs text-ink-3">
            <span>没有匹配的工作项</span>
            <button
              type="button"
              onClick={onCreateWork}
              className="rounded-md bg-ink px-3 py-1.5 font-medium text-surface-1 hover:opacity-90"
            >
              新建一项工作
            </button>
          </div>
        ) : (
          <>
            {dynamicListGroups.map((group) => (
              <section key={group.key}>
                <div className="flex h-8 items-center gap-2 border-b border-line-soft bg-surface-3/70 px-5 text-xs">
                  {group.bucket && <StatusGlyph bucket={group.bucket} />}
                  <span className="font-medium text-ink">{group.label}</span>
                  <span className="tabular-nums text-ink-4">{group.cards.length}</span>
                </div>
                <div>
                  {group.cards.map((card) => {
                    const live = runningByCardId.get(card.id);
                    const source = cardSourceLabel(card);
                    const bucket = classifyCard(card, unansweredQuestionCardIds, runningByCardId);
                    const checked = selectedIds.has(card.id);
                    const isFocused = focusedId === card.id;
                    return (
                      <div
                        key={card.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectWork(card.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') onSelectWork(card.id);
                        }}
                        className={`group flex h-10 w-full cursor-pointer items-center gap-2.5 border-b border-line-soft px-5 text-left text-xs transition-colors ${
                          checked
                            ? 'bg-primary/6'
                            : isFocused
                              ? 'bg-fill-active/70'
                              : 'hover:bg-fill-hover'
                        }`}
                      >
                        <input
                          type="checkbox"
                          aria-label={`选择 ${card.title}`}
                          checked={checked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleSelect(card.id)}
                          className={`h-3.5 w-3.5 shrink-0 accent-primary ${
                            checked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        />
                        <StatusGlyph bucket={bucket} />
                        <InlinePriorityPicker
                          value={card.priority}
                          onChange={(priority) => void updateCard(card.id, { priority })}
                        />
                        <span className="w-16 shrink-0 font-mono text-xs text-ink-4">
                          {shortCardKey(card)}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium text-ink">
                          {card.title}
                        </span>
                        {card.state.labels && card.state.labels.length > 0 && (
                          <span className="hidden shrink-0 rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs text-ink-3 xl:inline">
                            {card.state.labels[0]}
                          </span>
                        )}
                        {live && (
                          <span className="flex shrink-0 items-center gap-1.5 text-xs text-primary">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
                            <span>{live}</span>
                          </span>
                        )}
                        {(bucket === 'in_review' || bucket === 'needs_you') && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void (bucket === 'needs_you' ? quickContinueCard(card) : quickArchiveCard(card));
                            }}
                            className="hidden shrink-0 rounded border border-line-soft bg-surface-4 px-2 py-0.5 text-xs text-ink-2 transition-colors hover:border-primary hover:text-primary group-hover:inline-flex"
                          >
                            {bucket === 'needs_you' ? '确认继续' : '一键归档'}
                          </button>
                        )}
                        {source && (
                          <span className="hidden max-w-[96px] shrink-0 truncate text-xs text-ink-4 md:inline">
                            {source}
                          </span>
                        )}
                        <InlineStagePicker
                          value={card.state.stage}
                          onChange={(nextStage) => void transitionCardStageWithTrigger(card, nextStage)}
                        />
                        <InlineAssigneePicker
                          card={card}
                          userName={userName}
                          bots={bots}
                          squads={squads}
                          onChange={(assigneeType, assigneeId) =>
                            void updateCard(card.id, {
                              ownerKind: assigneeType === 'human' || !assigneeType ? 'human' : 'ai_dispatched',
                              assigneeType,
                              assigneeId,
                            })
                          }
                        />
                        <span className="w-8 shrink-0 text-right text-xs tabular-nums text-ink-4">
                          {formatAge(card.updatedAt ?? card.createdAt)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}

            {doneCards.length > 0 && (
              <section>
                <button
                  type="button"
                  onClick={() => setFilter((p) => ({ ...p, showDone: !p.showDone }))}
                  className="flex h-8 w-full items-center justify-between border-b border-line-soft bg-surface-3/50 px-5 text-xs text-ink-3 hover:text-ink"
                >
                  <span className="flex items-center gap-2">
                    <StatusGlyph bucket="done" />
                    <span>已完成</span>
                    <span className="tabular-nums text-ink-4">{doneCards.length}</span>
                  </span>
                  <span>{filter.showDone ? '收起' : '展开'}</span>
                </button>
                {filter.showDone && doneCards.slice(0, 30).map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onSelectWork(card.id)}
                    className="flex h-10 w-full items-center gap-3 border-b border-line-soft px-5 text-left text-xs text-ink-3 transition-colors hover:bg-fill-hover"
                  >
                    <StatusGlyph bucket="done" />
                    <span className="w-16 shrink-0 font-mono text-xs opacity-60">{shortCardKey(card)}</span>
                    <span className="min-w-0 flex-1 truncate line-through opacity-70">{card.title}</span>
                    <span className="w-8 shrink-0 text-right text-xs tabular-nums opacity-60">
                      {formatAge(card.updatedAt ?? card.createdAt)}
                    </span>
                  </button>
                ))}
              </section>
            )}
          </>
        )}
      </div>

      <WorkBatchBar
        selectedCount={selectedIds.size}
        userName={userName}
        bots={bots}
        squads={squads}
        hasUndo={Boolean(batchUndo)}
        onBatchStage={(s) => void handleBatchStage(s)}
        onBatchPriority={(p) => void handleBatchPriority(p)}
        onBatchAssignee={(t, id) => void handleBatchAssignee(t, id)}
        onBatchArchive={() => void handleBatchArchive()}
        onSendToChief={handleSendSelectedToChief}
        onUndo={() => void handleBatchUndo()}
        onClear={() => setSelectedIds(new Set())}
      />
      {workflowDialogOpen && <WorkflowConfigDialog onClose={() => setWorkflowDialogOpen(false)} />}
    </div>
  );
}
