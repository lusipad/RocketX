import { getLocale, t } from '../i18n';
import type {
  ButlerAssistantDigest,
  ButlerMemoryEntry,
} from '../platform/desktopCommands';
import { useAcpAgents } from '../stores/acpAgents';
import { isMemoryCurrent, isMemoryInWorkspace, useButlerMemory } from '../stores/butlerMemory';
import { dateKey as formatDateKey, eventsForDate, isEventDone, useCalendar } from '../stores/calendar';
import { useTodos, type Todo } from '../stores/todos';
import { useWorkLedger } from '../stores/workLedger';

export type PersonalAssistantBriefKind =
  | 'morning_brief'
  | 'evening_review'
  | 'focus_digest';

export interface PersonalAssistantMetrics {
  openTodos: number;
  overdueTodos: number;
  dueTodayTodos: number;
  completedTodayTodos: number;
  todayEvents: number;
  completedTodayEvents: number;
  activeWorkflows: number;
  waitingApprovalCount: number;
  blockedCount: number;
  acpActiveSessions: number;
  memoryCount: number;
}

export interface PersonalAssistantFocusItem {
  id: string;
  title: string;
  reason: string;
  priority: number;
  due?: string | null;
  stage?: string;
}

export interface PersonalAssistantCommitment {
  todoId: string;
  title: string;
  direction: 'committed_to' | 'waiting_for';
  person: string;
  due?: string | null;
}

export interface PersonalAssistantScheduleItem {
  id: string;
  title: string;
  startTime?: string;
  endTime?: string;
  allDay: boolean;
  done: boolean;
}

export interface PersonalAssistantWorkflowItem {
  id: string;
  title: string;
  runtime: string;
  status: string;
  workspaceRoot?: string;
  pendingApprovals?: number;
}

export interface PersonalAssistantSnapshot {
  kind: PersonalAssistantBriefKind;
  dateKey: string;
  title: string;
  generatedAt: number;
  metrics: PersonalAssistantMetrics;
  focusItems: PersonalAssistantFocusItem[];
  commitments: PersonalAssistantCommitment[];
  schedule: PersonalAssistantScheduleItem[];
  activeWorkflows: PersonalAssistantWorkflowItem[];
  relevantMemories: ButlerMemoryEntry[];
  actionItems: string[];
  markdown: string;
}

function kindTitle(kind: PersonalAssistantBriefKind, dateKey: string): string {
  switch (kind) {
    case 'morning_brief':
      return t('agent.assistant.morningBriefTitle', { dateKey });
    case 'evening_review':
      return t('agent.assistant.eveningReviewTitle', { dateKey });
    case 'focus_digest':
    default:
      return t('agent.assistant.focusDigestTitle', { dateKey });
  }
}

// A message todo stores its original message in title. The editable action is in note.
function todoLabel(todo: Todo): string {
  const action = todo.mid && todo.note?.trim().split('\n', 1)[0];
  return action || todo.title || todo.note || todo.excerpt || t('agent.assistant.unnamedTodo');
}

function todoDetails(todo: Todo, title: string) {
  const note = todo.note?.trim();
  const detail = note === title || note?.startsWith(`${title}\n`) ? note.slice(title.length).trim() : note;
  const original = todo.mid && detail && detail === todo.excerpt?.trim();
  return [
    original ? t('agent.assistant.reason.quotedMessage', { text: detail }) : detail?.replace(/\s*\n\s*/g, ' '),
    todo.roomName && todo.mid && t('agent.assistant.reason.room', { room: todo.roomName }),
  ].filter((part): part is string => Boolean(part));
}

function sentences(parts: (string | undefined)[]): string {
  const english = getLocale() === 'en-US';
  return parts.filter((part): part is string => Boolean(part))
    .map((part) => /[。！？.?!]$/u.test(part) ? part : part + (english ? '.' : '。'))
    .join(english ? ' ' : '');
}

function workflowStatus(status: string): string {
  switch (status) {
    case 'waiting_approval': return t('agent.acpSurface.status.waitingApproval');
    case 'running': return t('agent.acpSurface.status.running');
    case 'connecting': return t('agent.acpSurface.status.connecting');
    case 'ready': return t('agent.acpSurface.status.ready');
    default: return t('agent.nativeScene.status.unknown');
  }
}

export function generatePersonalAssistantBrief(
  kind: PersonalAssistantBriefKind,
  now: Date = new Date(),
  workspaceRoot?: string | null,
): PersonalAssistantSnapshot {
  const today = formatDateKey(now);
  const startOfDayMs = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const endOfDayMs = startOfDayMs + 24 * 60 * 60 * 1000;

  const todos = useTodos.getState().todos;
  const calendarEvents = useCalendar.getState().events;
  const ledger = useWorkLedger.getState();
  const acpState = useAcpAgents.getState();
  const memoryState = useButlerMemory.getState();

  const openTodos = todos.filter((t) => !t.done);
  const overdueTodos = openTodos.filter((t) => Boolean(t.due && t.due < today));
  const dueTodayTodos = openTodos.filter((t) => t.due === today);
  const completedTodayTodos = todos.filter(
    (t) => t.done && t.doneAt != null && t.doneAt >= startOfDayMs && t.doneAt < endOfDayMs,
  );

  const todayCalendar = eventsForDate(calendarEvents, today).sort((a, b) =>
    (a.startTime ?? '').localeCompare(b.startTime ?? ''),
  );
  const schedule: PersonalAssistantScheduleItem[] = todayCalendar.map((ev) => ({
    id: ev.id,
    title: ev.title,
    startTime: ev.startTime,
    endTime: ev.endTime,
    allDay: ev.allDay,
    done: isEventDone(ev, today),
  }));
  const completedTodayEvents = schedule.filter((s) => s.done).length;

  const cardById = new Map(ledger.cards.map((c) => [c.id, c]));
  const waitingApprovalCards = ledger.cards.filter(
    (c) => !c.done && c.state.waitState === 'waiting_approval',
  );
  const waitingInputCards = ledger.cards.filter((c) => !c.done && c.state.waitState === 'waiting_input');
  const blockedCards = ledger.cards.filter(
    (c) => !c.done && c.state.waitState === 'blocked',
  );

  const acpSessionsList = Object.values(acpState.sessions);
  const acpActiveSessions = acpSessionsList.filter(
    (s) => s.status !== 'stopped' && s.status !== 'error',
  );
  const acpWaitingApprovalCount = acpSessionsList.reduce(
    (sum, s) => sum + s.pendingPermissions.length,
    0,
  );

  const activeWorkflows: PersonalAssistantWorkflowItem[] = [];
  for (const s of acpActiveSessions) {
    activeWorkflows.push({
      id: s.sessionKey,
      title: s.title,
      runtime: `acp:${s.preset}`,
      status: s.status,
      workspaceRoot: s.workspaceRoot,
      pendingApprovals: s.pendingPermissions.length,
    });
  }
  for (const s of ledger.sessions) {
    if (s.runtime === 'acp') continue;
    if (s.runtimeStatus === 'running' || s.runtimeStatus === 'waiting_approval') {
      activeWorkflows.push({
        id: s.id,
        title: s.title || t('agent.assistant.md.unnamedWork'),
        runtime: s.runtime,
        status: s.runtimeStatus,
        workspaceRoot: s.workspaceRoot,
      });
    }
  }

  const commitments: PersonalAssistantCommitment[] = [];
  for (const todo of openTodos) {
    const label = todoLabel(todo);
    if (todo.committedTo?.trim()) {
      commitments.push({
        todoId: todo.id,
        title: label,
        direction: 'committed_to',
        person: todo.committedTo.trim(),
        due: todo.due ?? null,
      });
    }
    if (todo.waitingFor?.trim()) {
      commitments.push({
        todoId: todo.id,
        title: label,
        direction: 'waiting_for',
        person: todo.waitingFor.trim(),
        due: todo.due ?? null,
      });
    }
  }

  const focusCandidates: Array<{ score: number; item: PersonalAssistantFocusItem }> = [];
  for (const todo of openTodos) {
    const card = cardById.get(todo.id);
    const title = todoLabel(todo);
    const priority = todo.priority ?? 3;
    let score = (6 - Math.min(5, Math.max(1, priority))) * 15;
    const reasons: string[] = [];

    if (todo.due && todo.due < today) {
      score += 45;
      reasons.push(t('agent.assistant.reason.overdue', { due: todo.due ?? '' }));
    } else if (todo.due === today) {
      score += 35;
      reasons.push(t('agent.assistant.reason.dueToday'));
    } else if (todo.due) {
      reasons.push(t('agent.assistant.reason.due', { due: todo.due }));
    }
    if (card?.state.waitState === 'waiting_approval') {
      score += 40;
      reasons.push(t('agent.assistant.reason.waitingApproval'));
    } else if (card?.state.waitState === 'blocked') {
      score += 30;
      reasons.push(t('agent.assistant.reason.blocked'));
    } else if (card?.state.stage === 'verifying') {
      score += 25;
      reasons.push(t('agent.assistant.reason.verifying'));
    } else if (card?.state.stage === 'in_progress') {
      score += 20;
      reasons.push(t('agent.assistant.reason.inProgress'));
    }
    if (todo.committedTo?.trim()) {
      score += 15;
      reasons.push(t('agent.assistant.reason.committedTo', { person: todo.committedTo.trim() }));
    }
    if (todo.waitingFor?.trim()) reasons.push(t('butler.assistant.waitingFor', { person: todo.waitingFor.trim() }));
    if (card?.state.waitReason?.trim() && card.state.waitState !== 'none') reasons.push(card.state.waitReason.trim());
    if (reasons.length === 0) {
      reasons.push(t('agent.assistant.reason.priority', { priority }));
    }
    reasons.push(...todoDetails(todo, title).filter(detail => !reasons.includes(detail)));

    focusCandidates.push({
      score,
      item: {
        id: todo.id,
        title,
        reason: sentences(reasons),
        priority,
        due: todo.due ?? null,
        stage: card?.state.stage,
      },
    });
  }

  const focusItems = focusCandidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((entry) => entry.item);

  const relevantMemories = memoryState.memoryPaused
    ? []
    : memoryState.memories
        .filter((m) => m.accountScope === memoryState.accountScope && isMemoryCurrent(m, now.getTime()) && isMemoryInWorkspace(m, workspaceRoot))
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            b.confidence - a.confidence ||
            b.updatedAt - a.updatedAt,
        )
        .slice(0, 5);

  const metrics: PersonalAssistantMetrics = {
    openTodos: openTodos.length,
    overdueTodos: overdueTodos.length,
    dueTodayTodos: dueTodayTodos.length,
    completedTodayTodos: completedTodayTodos.length,
    todayEvents: schedule.length,
    completedTodayEvents,
    activeWorkflows: activeWorkflows.length,
    waitingApprovalCount: waitingApprovalCards.length + acpWaitingApprovalCount,
    blockedCount: blockedCards.length,
    acpActiveSessions: acpActiveSessions.length,
    memoryCount: memoryState.memories.filter((m) => m.accountScope === memoryState.accountScope && isMemoryCurrent(m, now.getTime())).length,
  };

  const actionItems: string[] = [];
  const todoById = new Map(openTodos.map((todo) => [todo.id, todo]));
  const requests = new Set<string>();
  for (const session of acpActiveSessions) {
    for (const permission of session.pendingPermissions) {
      const operation = permission.toolCall?.title?.trim() || permission.reason?.trim();
      const title = session.title || session.agentName;
      actionItems.push(operation
        ? t('agent.assistant.action.permission', { title, operation })
        : t('agent.assistant.action.approvals', { title }));
      if (session.linkedTodoId) requests.add(session.linkedTodoId);
    }
  }
  // One follow-up per task, even if the same item is overdue, blocked and waiting for someone.
  const candidates = new Set([
    ...waitingApprovalCards.map((card) => card.id),
    ...waitingInputCards.map((card) => card.id),
    ...blockedCards.map((card) => card.id),
    ...focusItems.map((item) => item.id),
  ]);
  const summarized = new Set<string>();
  for (const id of candidates) {
    const todo = todoById.get(id);
    const card = cardById.get(id);
    if (requests.has(id) || card?.done || card?.state.waitState === 'paused' || card?.state.waitState === 'canceled') continue;
    const title = todo ? todoLabel(todo) : card?.title;
    if (!title) continue;
    const waiting = todo?.waitingFor?.trim();
    const due = todo?.due;
    const waitState = card?.state.waitState;
    const person = todo?.committedTo?.trim();
    const needsContext = waitState === 'waiting_input' || waitState === 'waiting_approval' || waitState === 'blocked' || waiting;
    let action: string;
    if (waitState === 'waiting_approval') action = t('agent.assistant.action.approvals', { title });
    else if (waitState === 'waiting_input') action = t('agent.assistant.action.input', { title });
    else if (waiting) action = t('agent.assistant.action.waitingFor', { person: waiting, title });
    else if (waitState === 'blocked') action = t('agent.assistant.action.blocked', { title });
    else if (due && due < today) action = t('agent.assistant.action.overdue', { title, due });
    else if (due === today) action = t('agent.assistant.action.dueToday', { title });
    else continue;
    const reason = card && card.state.waitState !== 'none'
      ? card.state.waitReason?.trim() || card.state.nextStep?.trim()
      : undefined;
    const details = todo ? todoDetails(todo, title) : [];
    actionItems.push(sentences([
      action, reason,
      person && t('agent.assistant.reason.committedTo', { person }),
      needsContext && due ? (due === today ? t('agent.assistant.reason.dueToday') : t('agent.assistant.reason.due', { due })) : undefined,
      ...details.filter(part => part !== reason),
    ]));
    summarized.add(id);
  }
  if (kind === 'evening_review' && (completedTodayTodos.length || completedTodayEvents)) {
    actionItems.push(t('agent.assistant.action.eveningSummary', { todos: completedTodayTodos.length, events: completedTodayEvents }));
  }

  const remainingFocus = focusItems.filter((item) => !summarized.has(item.id));
  const remainingCommitments = commitments.filter((c) =>
    !summarized.has(c.todoId) && !remainingFocus.some((item) => item.id === c.todoId));
  const otherWork = activeWorkflows.filter((work) => !work.pendingApprovals);
  const title = kindTitle(kind, today);
  const mdLines: string[] = [
    `# ${title}`,
    '',
    t('agent.assistant.md.actionsHeading'),
    ...(actionItems.length ? actionItems.map((item) => `- ${item}`) : [t('agent.assistant.action.steady')]),
    '',
    t('agent.assistant.md.metricsHeading'),
    t('agent.assistant.md.todosLine', { open: metrics.openTodos, overdue: metrics.overdueTodos, dueToday: metrics.dueTodayTodos, completedToday: metrics.completedTodayTodos }),
    t('agent.assistant.md.eventsLine', { total: metrics.todayEvents, completed: metrics.completedTodayEvents }),
    t('agent.assistant.md.workflowsLine', { active: metrics.activeWorkflows, approvals: metrics.waitingApprovalCount, blocked: metrics.blockedCount }),
    ...(remainingFocus.length ? ['', t('agent.assistant.md.focusHeading')] : []),
    ...remainingFocus.map((item) => `- **${item.title}** — ${item.reason}`),
    ...(remainingCommitments.length ? ['', t('agent.assistant.md.commitmentsHeading')] : []),
    ...remainingCommitments.map((c) => {
      const duePart = c.due ? t('agent.assistant.md.duePart', { due: c.due }) : '';
      return c.direction === 'committed_to'
        ? t('agent.assistant.md.committedLine', { person: c.person, title: c.title, duePart })
        : t('agent.assistant.md.waitingForLine', { person: c.person, title: c.title, duePart });
    }),
    ...(schedule.length ? ['', t('agent.assistant.md.scheduleHeading')] : []),
    ...schedule.map((ev) => {
      const time = ev.allDay ? t('agent.assistant.md.allDay') : [ev.startTime, ev.endTime].filter(Boolean).join('-') || t('agent.assistant.md.unscheduled');
      return `- [${ev.done ? 'x' : ' '}] ${time} · ${ev.title}`;
    }),
    ...(otherWork.length ? ['', t('agent.assistant.md.workflowsHeading')] : []),
    ...otherWork.map((w) => t('agent.assistant.md.workflowLine', { title: w.title, status: workflowStatus(w.status) })),
  ];

  return {
    kind,
    dateKey: today,
    title,
    generatedAt: now.getTime(),
    metrics,
    focusItems,
    commitments,
    schedule,
    activeWorkflows,
    relevantMemories,
    actionItems,
    markdown: mdLines.join('\n'),
  };
}

export function buildAssistantAiSynthesisPrompt(
  snapshot: PersonalAssistantSnapshot,
): string {
  const memoryLines =
    snapshot.relevantMemories.length > 0
      ? snapshot.relevantMemories
          .map((m) => `- (${m.category}) ${m.title}: ${m.content}`)
          .join('\n')
      : t('agent.assistant.synth.noMemories');

  return [
    t('agent.assistant.synth.intro', { title: snapshot.title }),
    '',
    snapshot.markdown,
    '',
    t('agent.assistant.synth.memoriesHeading'),
    memoryLines,
    '',
    t('agent.assistant.synth.reqsTitle'),
    t('agent.assistant.synth.req1'),
    t('agent.assistant.synth.req2'),
    t('agent.assistant.synth.req3'),
  ].join('\n');
}

export async function saveAssistantSnapshotDigest(
  snapshot: PersonalAssistantSnapshot,
): Promise<ButlerAssistantDigest> {
  return useButlerMemory.getState().saveDigest({
    kind: snapshot.kind,
    dateKey: snapshot.dateKey,
    title: snapshot.title,
    summaryMd: snapshot.markdown,
    metricsJson: JSON.stringify(snapshot.metrics),
    actionItemsJson: JSON.stringify(snapshot.actionItems),
  });
}
