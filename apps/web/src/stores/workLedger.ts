import { create } from 'zustand';
import { t } from '../i18n';
import {
  correlateExternalEvent,
  evaluateCardCompletionGate,
  evaluateEventDispatchDecision,
  isFollowedWork,
  reconcilePendingDispatchActions,
  verifyExternalEventAgainstLiveState,
  type DispatchDecision,
  type ExternalEventInput,
  type LiveStateVerificationOptions,
  type ReconcileActionOutcome,
} from '../agent/workCoordinator';
import {
  addNativeWorkComment,
  addNativeWorkEvidence,
  answerNativeWorkComment,
  appendNativeWorkRunEvent,
  createNativeWorkCard,
  createNativeWorkRun,
  deleteNativeWorkSquad,
  ingestNativeExternalEvent,
  listNativeWorkRunEvents,
  listNativeWorkSquadHandoffs,
  prepareNativeDispatchAction,
  readNativeWorkLedgerSnapshot,
  reconcileNativeOrphanWorkRuns,
  recordNativeWorkSquadHandoff,
  requestNativeWorkRunCancel,
  transitionNativeDispatchAction,
  updateNativeWorkCard,
  updateNativeWorkRun,
  upsertNativeWorkLink,
  upsertNativeWorkSession,
  upsertNativeWorkSquad,
  type AddNativeWorkCommentInput,
  type AnswerNativeWorkCommentInput,
  type AppendNativeWorkRunEventInput,
  type CreateNativeWorkRunInput,
  type DispatchActionKind,
  type DispatchActionState,
  type ExternalEventStatus,
  type NativeDispatchActionRecord,
  type NativeExternalEventRecord,
  type NativeWorkCard,
  type NativeWorkCardState,
  type NativeWorkCommentRecord,
  type NativeWorkEvidence,
  type NativeWorkLedgerSnapshot,
  type NativeWorkLink,
  type NativeWorkRunEventRecord,
  type NativeWorkRunRecord,
  type NativeWorkSessionRecord,
  type NativeWorkSquadHandoffRecord,
  type NativeWorkSquadRecord,
  type UpdateNativeWorkRunInput,
  type WorkCardAssigneeType,
  type WorkCardAutonomyMode,
  type WorkCardOwnerKind,
  type WorkCardStage,
  type WorkCardVisibility,
  type WorkCardWaitState,
  type WorkSessionRuntime,
} from '../platform/desktopCommands';

export type { WorkSessionRuntime };
import { isTauri } from '../lib/http';
import { getLocalDataSchema, writeLocalData } from '../lib/localDataContract';
import { isNativeHostAction, isNativeHostSession, isNativeHostWork, nativeHostControlReason } from '../lib/nativeWorkOwnership';
import { useTodos, type Todo } from './todos';

const STORAGE_KEY = 'rc_work_ledger_v1';
let accountGeneration = 0;
let activeAccountScope: string | null = null;
let accountReady = !isTauri;
let hydrateRequestSequence = 0;

function accountOwner(): string | null {
  try { return localStorage.getItem('rcx-owner'); } catch { return null; }
}

/** Bind before selecting the native DB; late replies may not publish into the new account. */
export function beginWorkLedgerAccount(scope: string): () => void {
  const generation = ++accountGeneration;
  hydrateRequestSequence += 1;
  accountReady = false;
  if (activeAccountScope !== scope) {
    const fallback = loadFallbackLedger();
    useWorkLedger.setState({
      cards: isTauri ? [] : buildCardsFromTodosAndStates(useTodos.getState().todos, fallback.states),
      links: isTauri ? [] : fallback.links, sessions: isTauri ? [] : fallback.sessions,
      evidences: isTauri ? [] : fallback.evidences, events: isTauri ? [] : fallback.events,
      actions: isTauri ? [] : fallback.actions,
      runs: isTauri ? [] : fallback.runs,
      comments: isTauri ? [] : fallback.comments,
      hydrated: !isTauri, loading: false, lastError: null,
    });
  } else {
    useWorkLedger.setState({ loading: false, lastError: null });
  }
  activeAccountScope = scope;
  return () => {
    if (generation !== accountGeneration) throw new Error(t('agent.workLedger.accountSwitchedDb'));
    accountReady = true;
  };
}

export function captureWorkLedgerAccount(): () => void {
  const generation = accountGeneration;
  const owner = accountOwner();
  const assertCurrent = () => {
    if (!accountReady || generation !== accountGeneration || owner !== accountOwner()
      || (activeAccountScope && owner && activeAccountScope !== owner)) {
      throw new Error(t('agent.workLedger.accountSwitchedNotPublished'));
    }
  };
  assertCurrent();
  return assertCurrent;
}

export interface WorkCardPatchInput {
  expectedRequirementsVersion?: number;
  expectedContentVersion?: number;
  title?: string;
  note?: string | null;
  priority?: number;
  due?: string | null;
  committedTo?: string | null;
  waitingFor?: string | null;
  visibility?: WorkCardVisibility;
  stage?: WorkCardStage;
  waitState?: WorkCardWaitState;
  waitReason?: string | null;
  goal?: string | null;
  ownerKind?: WorkCardOwnerKind;
  assigneeType?: WorkCardAssigneeType;
  assigneeId?: string | null;
  parentTodoId?: string | null;
  subtaskPhase?: number;
  labels?: string[];
  startDate?: string | null;
  position?: number;
  projectKey?: string | null;
  environmentId?: string | null;
  acceptance?: string[];
  boundaries?: string[];
  dependsOn?: string[];
  nextStep?: string | null;
  nextCheckAt?: number | null;
  deadlineAt?: number | null;
  lastVerifiedAt?: number | null;
  autonomyMode?: WorkCardAutonomyMode;
  maxAutoTurns?: number;
  autoTurnsUsed?: number;
  consecutiveFailures?: number;
  revokedAt?: number | null;
  humanConfirmedDone?: boolean;
  enroll?: boolean;
  rework?: boolean;
  humanAcceptance?: { actorId: string; criterionIds: string[] };
}

export interface CreateWorkCardInput {
  requestId?: string;
  title: string;
  note?: string;
  priority?: 1 | 2 | 3 | 4;
  stage?: WorkCardStage;
  goal?: string | null;
  nextStep?: string | null;
  ownerKind?: WorkCardOwnerKind;
  assigneeType?: WorkCardAssigneeType;
  assigneeId?: string | null;
  parentTodoId?: string | null;
  subtaskPhase?: number;
  labels?: string[];
  startDate?: string | null;
  position?: number;
  autonomyMode?: WorkCardAutonomyMode;
  visibility?: WorkCardVisibility;
  acceptance?: string[];
  boundaries?: string[];
  enroll?: boolean;
  source?: 'manual' | 'message' | 'ado';
  rid?: string;
  mid?: string;
  adoWorkItemId?: number;
  adoProject?: string;
  projectKey?: string | null;
}

export type UpsertWorkSessionInput = Omit<
  NativeWorkSessionRecord,
  'id' | 'lastVerifiedAt' | 'createdAt' | 'updatedAt'
> & {
  clearTodoId?: boolean;
  createdAt?: number;
  updatedAt?: number;
};

function defaultStateForTodo(todo: Todo): NativeWorkCardState {
  const now = todo.updatedAt ?? todo.createdAt ?? Date.now();
  return {
    todoId: todo.id,
    requirementsVersion: 0,
    contentVersion: 0,
    visibility: todo.source === 'ado' ? 'room_shared' : 'private',
    stage: todo.done ? 'done' : 'ready',
    waitState: !todo.done && todo.waitingFor?.trim() ? 'waiting_external' : 'none',
    waitReason: !todo.done && todo.waitingFor?.trim() ? todo.waitingFor.trim() : null,
    goal: null,
    ownerKind: 'human',
    assigneeType: 'human',
    assigneeId: null,
    parentTodoId: null,
    subtaskPhase: 0,
    labels: [],
    startDate: null,
    position: 0,
    projectKey: todo.adoProject ?? null,
    environmentId: null,
    acceptance: [],
    boundaries: [],
    dependsOn: [],
    nextStep: null,
    nextCheckAt: null,
    lastVerifiedAt: now,
    autonomyMode: 'confirm',
    maxAutoTurns: 3,
    autoTurnsUsed: 0,
    consecutiveFailures: 0,
    revokedAt: null,
    updatedAt: now,
  };
}

function todoToNativeCard(
  todo: Todo,
  existingState?: NativeWorkCardState,
): NativeWorkCard {
  const baseState = existingState ?? defaultStateForTodo(todo);
  const followed = (baseState.requirementsVersion ?? 0) > 0 || baseState.acceptance.length > 0 || baseState.ownerKind !== 'human';
  const stage: WorkCardStage = followed
    ? baseState.stage === 'done' && !baseState.requirementsVersion ? 'verifying' : baseState.stage
    : todo.done
    ? 'done'
    : baseState.stage === 'done'
      ? 'ready'
      : baseState.stage;
  const waitState: WorkCardWaitState = followed ? baseState.waitState : todo.done
    ? 'none'
    : baseState.waitState === 'none' && todo.waitingFor?.trim()
      ? 'waiting_external'
      : baseState.waitState;
  const waitReason =
    waitState === 'waiting_external'
      ? baseState.waitReason ?? todo.waitingFor ?? null
      : baseState.waitReason;

  return {
    id: todo.id,
    source: todo.source ?? (todo.mid ? 'message' : 'manual'),
    rid: todo.rid ?? null,
    mid: todo.mid ?? null,
    adoWorkItemId: todo.adoWorkItemId ?? null,
    adoProject: todo.adoProject ?? null,
    title: todo.title || todo.excerpt || todo.note || t('agent.hostTools.todoFallback'),
    note: todo.note ?? null,
    roomName: todo.roomName ?? null,
    author: todo.author ?? null,
    done: followed ? stage === 'done' : todo.done,
    priority: todo.priority ?? 3,
    due: todo.due ?? null,
    createdAt: todo.createdAt,
    doneAt: followed && stage !== 'done' ? null : todo.doneAt ?? null,
    updatedAt: todo.updatedAt ?? todo.createdAt,
    committedTo: todo.committedTo ?? null,
    waitingFor: todo.waitingFor ?? null,
    state: {
      ...baseState,
      requirementsVersion: baseState.requirementsVersion ?? (followed ? 1 : 0),
      contentVersion: baseState.contentVersion ?? 0,
      stage,
      waitState,
      waitReason,
    },
  };
}

interface PersistedFallbackLedger {
  states: Record<string, NativeWorkCardState>;
  links: NativeWorkLink[];
  sessions: NativeWorkSessionRecord[];
  evidences: NativeWorkEvidence[];
  events: NativeExternalEventRecord[];
  actions: NativeDispatchActionRecord[];
  runs: NativeWorkRunRecord[];
  comments: NativeWorkCommentRecord[];
  runEventsByRunId: Record<string, NativeWorkRunEventRecord[]>;
  squads: NativeWorkSquadRecord[];
  squadHandoffs: NativeWorkSquadHandoffRecord[];
}

function loadFallbackLedger(): PersistedFallbackLedger {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        states: {},
        links: [],
        sessions: [],
        evidences: [],
        events: [],
        actions: [],
        runs: [],
        comments: [],
        runEventsByRunId: {},
        squads: [],
        squadHandoffs: [],
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedFallbackLedger>;
    return {
      states: parsed.states ?? {},
      links: parsed.links ?? [],
      sessions: parsed.sessions ?? [],
      evidences: parsed.evidences ?? [],
      events: parsed.events ?? [],
      actions: parsed.actions ?? [],
      runs: parsed.runs ?? [],
      comments: parsed.comments ?? [],
      runEventsByRunId: parsed.runEventsByRunId ?? {},
      squads: parsed.squads ?? [],
      squadHandoffs: parsed.squadHandoffs ?? [],
    };
  } catch {
    return {
      states: {},
      links: [],
      sessions: [],
      evidences: [],
      events: [],
      actions: [],
      runs: [],
      comments: [],
      runEventsByRunId: {},
      squads: [],
      squadHandoffs: [],
    };
  }
}

function saveFallbackLedger(snapshot: {
  cards: NativeWorkCard[];
  links: NativeWorkLink[];
  sessions: NativeWorkSessionRecord[];
  evidences: NativeWorkEvidence[];
  events: NativeExternalEventRecord[];
  actions: NativeDispatchActionRecord[];
  runs?: NativeWorkRunRecord[];
  comments?: NativeWorkCommentRecord[];
  runEventsByRunId?: Record<string, NativeWorkRunEventRecord[]>;
  squads?: NativeWorkSquadRecord[];
  squadHandoffs?: NativeWorkSquadHandoffRecord[];
}, required = false) {
  try {
    const states: Record<string, NativeWorkCardState> = {};
    for (const card of snapshot.cards) {
      states[card.id] = card.state;
    }
    const payload: PersistedFallbackLedger = {
      states,
      links: snapshot.links,
      sessions: snapshot.sessions,
      evidences: snapshot.evidences,
      events: snapshot.events,
      actions: snapshot.actions,
      runs: snapshot.runs ?? [],
      comments: snapshot.comments ?? [],
      runEventsByRunId: snapshot.runEventsByRunId ?? {},
      squads: snapshot.squads ?? [],
      squadHandoffs: snapshot.squadHandoffs ?? [],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    if (required) throw new Error(t('agent.workLedger.persistFailed'));
  }
}

function buildCardsFromTodosAndStates(
  todos: Todo[],
  statesMap: Record<string, NativeWorkCardState>,
): NativeWorkCard[] {
  return todos.map((todo) => todoToNativeCard(todo, statesMap[todo.id]));
}

export interface WorkLedgerState extends NativeWorkLedgerSnapshot {
  runs: NativeWorkRunRecord[];
  comments: NativeWorkCommentRecord[];
  runEventsByRunId: Record<string, NativeWorkRunEventRecord[]>;
  squads: NativeWorkSquadRecord[];
  squadHandoffs: NativeWorkSquadHandoffRecord[];
  hydrated: boolean;
  loading: boolean;
  lastError: string | null;
  hydrate: () => Promise<void>;
  syncWithTodos: () => void;
  createCard: (input: CreateWorkCardInput) => Promise<NativeWorkCard>;
  createRun: (input: CreateNativeWorkRunInput) => Promise<NativeWorkRunRecord>;
  updateRun: (id: string, patch: UpdateNativeWorkRunInput) => Promise<NativeWorkRunRecord>;
  reconcileOrphanRuns: (maxStaleMs?: number | null) => Promise<NativeWorkRunRecord[]>;
  appendRunEvent: (input: AppendNativeWorkRunEventInput) => Promise<NativeWorkRunEventRecord>;
  loadRunEvents: (runId: string) => Promise<NativeWorkRunEventRecord[]>;
  requestRunCancel: (id: string) => Promise<NativeWorkRunRecord>;
  upsertSquad: (input: {
    id: string;
    name: string;
    description?: string;
    mode: 'leader' | 'direct';
    leaderBotId: string;
    memberBotIds: string[];
    workflowStage?: 'in_progress' | 'verifying' | null;
  }) => Promise<NativeWorkSquadRecord>;
  deleteSquad: (id: string) => Promise<boolean>;
  recordSquadHandoff: (input: {
    todoId: string;
    squadId: string;
    fromBotId: string;
    toBotId: string;
    reason: string;
  }) => Promise<NativeWorkSquadHandoffRecord>;
  loadSquadHandoffs: (todoId?: string | null, sinceMs?: number | null) => Promise<NativeWorkSquadHandoffRecord[]>;
  addComment: (input: AddNativeWorkCommentInput) => Promise<NativeWorkCommentRecord>;
  answerComment: (input: AnswerNativeWorkCommentInput) => Promise<NativeWorkCommentRecord>;
  updateCard: (todoId: string, patch: WorkCardPatchInput) => Promise<NativeWorkCard>;
  acceptWork: (todoId: string, acceptance: { actorId: string; criterionIds: string[]; requirementsVersion: number; contentVersion: number }) => Promise<NativeWorkCard>;
  moveCardStage: (
    todoId: string,
    stage: WorkCardStage,
    options?: { humanConfirmedDone?: boolean },
  ) => Promise<{ ok: boolean; error?: string; card?: NativeWorkCard }>;
  setCardWaitState: (
    todoId: string,
    waitState: WorkCardWaitState,
    waitReason?: string | null,
  ) => Promise<NativeWorkCard>;
  pauseCardAutomation: (todoId: string, reason?: string) => Promise<NativeWorkCard>;
  resumeCardAutomation: (todoId: string) => Promise<NativeWorkCard>;
  upsertLink: (
    input: Omit<NativeWorkLink, 'id' | 'lastVerifiedAt' | 'createdAt'>,
  ) => Promise<NativeWorkLink>;
  upsertSession: (
    input: UpsertWorkSessionInput,
  ) => Promise<NativeWorkSessionRecord>;
  addEvidence: (
    input: Omit<
      NativeWorkEvidence,
      'id' | 'stale' | 'staleReason' | 'verifiedAt' | 'createdAt'
    >,
  ) => Promise<NativeWorkEvidence>;
  ingestExternalEvent: (
    input: ExternalEventInput,
    options?: LiveStateVerificationOptions,
  ) => Promise<{
    duplicate: boolean;
    event: NativeExternalEventRecord;
    decision: DispatchDecision;
  }>;
  prepareDispatchAction: (input: {
    idempotencyKey: string;
    todoId: string;
    eventId?: string | null;
    sessionId?: string | null;
    actionKind: DispatchActionKind;
    specJson: string;
    baselineMarker?: string | null;
    requireConfirmation?: boolean;
  }) => Promise<NativeDispatchActionRecord>;
  transitionDispatchAction: (input: {
    id: string;
    state: DispatchActionState;
    expectedState?: DispatchActionState;
    receiptRef?: string | null;
    errorMessage?: string | null;
  }) => Promise<NativeDispatchActionRecord>;
  reconcileStartupActions: () => Promise<ReconcileActionOutcome[]>;
}

const initialFallback = loadFallbackLedger();

export const useWorkLedger = create<WorkLedgerState>((set, get) => ({
  cards: buildCardsFromTodosAndStates(useTodos.getState().todos, initialFallback.states),
  links: initialFallback.links,
  sessions: initialFallback.sessions,
  evidences: initialFallback.evidences,
  events: initialFallback.events,
  actions: initialFallback.actions,
  runs: initialFallback.runs,
  comments: initialFallback.comments,
  runEventsByRunId: initialFallback.runEventsByRunId,
  squads: initialFallback.squads,
  squadHandoffs: initialFallback.squadHandoffs,
  hydrated: !isTauri,
  loading: false,
  lastError: null,

  hydrate: async () => {
    const assertAccount = captureWorkLedgerAccount();
    const requestSequence = ++hydrateRequestSequence;
    if (!isTauri) {
      get().syncWithTodos();
      if (requestSequence === hydrateRequestSequence) set({ hydrated: true, loading: false });
      return;
    }
    set({ loading: true, lastError: null });
    try {
      const snapshot = await readNativeWorkLedgerSnapshot();
      assertAccount();
      if (requestSequence !== hydrateRequestSequence) return;
      set({
        ...snapshot,
        runs: snapshot.runs ?? [],
        comments: snapshot.comments ?? [],
        squads: snapshot.squads ?? [],
        hydrated: true,
        loading: false,
        lastError: null,
      });
    } catch (error) {
      assertAccount();
      if (requestSequence !== hydrateRequestSequence) return;
      const message = error instanceof Error ? error.message : String(error);
      get().syncWithTodos();
      set({ hydrated: true, loading: false, lastError: message });
    }
  },

  syncWithTodos: () => {
    captureWorkLedgerAccount();
    const todos = useTodos.getState().todos;
    const current = get();
    const stateMap: Record<string, NativeWorkCardState> = {};
    for (const card of current.cards) {
      stateMap[card.id] = card.state;
    }
    const nextCards = buildCardsFromTodosAndStates(todos, stateMap);
    set({ cards: nextCards });
    if (!isTauri) {
      saveFallbackLedger({ ...current, cards: nextCards });
    }
  },

  createCard: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    const followed = input.enroll || Boolean(input.acceptance?.length) || Boolean(input.ownerKind && input.ownerKind !== 'human');
    if (followed && (!input.goal?.trim() || !input.acceptance?.length || input.acceptance.some((criterion) => !criterion.trim()))) {
      throw new Error(t('agent.workLedger.goalAndAcceptanceRequired'));
    }
    const title = input.title.trim() || t('agent.dispatch.unnamedTask');
    const note = input.note?.trim() || undefined;
    const priority = input.priority ?? 3;
    const patch: WorkCardPatchInput = {
      stage: input.stage ?? 'ready',
      goal: input.goal ?? null,
      nextStep: input.nextStep ?? null,
      ownerKind: input.ownerKind ?? 'human',
      assigneeType: input.assigneeType ?? (input.ownerKind && input.ownerKind !== 'human' ? 'agent' : 'human'),
      assigneeId: input.assigneeId ?? null,
      parentTodoId: input.parentTodoId ?? null,
      subtaskPhase: input.subtaskPhase ?? 0,
      labels: input.labels ?? [],
      startDate: input.startDate ?? null,
      position: input.position ?? 0,
      autonomyMode: input.autonomyMode ?? 'confirm',
      visibility: input.visibility ?? 'private',
      acceptance: input.acceptance,
      boundaries: input.boundaries,
      enroll: input.enroll ?? Boolean(input.acceptance?.length),
      projectKey: input.projectKey ?? input.adoProject ?? null,
    };

    if (isTauri) {
      const requestId = input.requestId?.trim()
        ? JSON.stringify([localStorage.getItem('rcx-owner') ?? 'local', input.requestId.trim()]) : undefined;
      const updatedCard = await createNativeWorkCard({ ...input, requestId, title, note, priority });
      assertAccount();
      const savedTodo = updatedCard;
      useTodos.setState((state) => {
        if (state.todos.some((t) => t.id === savedTodo.id)) {
          return state;
        }
        return {
          todos: [
            {
              id: savedTodo.id,
              source: savedTodo.source,
              title: savedTodo.title,
              note: savedTodo.note ?? undefined,
              done: savedTodo.done,
              priority: savedTodo.priority,
              createdAt: savedTodo.createdAt,
              updatedAt: savedTodo.updatedAt,
              rid: savedTodo.rid ?? undefined,
              mid: savedTodo.mid ?? undefined,
              adoWorkItemId: savedTodo.adoWorkItemId ?? undefined,
              adoProject: savedTodo.adoProject ?? undefined,
            },
            ...state.todos,
          ],
        };
      });
      set((state) => ({
        cards: [updatedCard, ...state.cards.filter((c) => c.id !== updatedCard.id)],
        lastError: null,
      }));
      return updatedCard;
    }

    if (input.requestId?.trim()) {
      const scope = localStorage.getItem('rcx-owner') ?? 'local';
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([scope, input.requestId.trim()])));
      assertAccount();
      const todoId = `work-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
      const existing = get().cards.find((card) => card.id === todoId);
      if (existing && (existing.state.requirementsVersion ?? 0) > 0) return existing;
      const todos = useTodos.getState().todos;
      if (!todos.some((todo) => todo.id === todoId)) {
        const todo: Todo = { id: todoId, source: input.source ?? 'manual', title, note, priority,
          rid: input.rid, mid: input.mid, adoWorkItemId: input.adoWorkItemId, adoProject: input.adoProject,
          done: false, createdAt: Date.now(), updatedAt: Date.now() };
        const nextTodos = [todo, ...todos];
        writeLocalData('rcx-todos', getLocalDataSchema('todo').version, nextTodos);
        useTodos.setState({ todos: nextTodos });
      }
      get().syncWithTodos();
      const card = await get().updateCard(todoId, patch);
      assertAccount();
      saveFallbackLedger(get(), true);
      return card;
    }
    const todoId = useTodos.getState().add({
      title,
      note,
      priority,
      source: input.source, rid: input.rid, mid: input.mid, adoWorkItemId: input.adoWorkItemId, adoProject: input.adoProject,
    });
    get().syncWithTodos();
    return get().updateCard(todoId, patch);
  },

  updateCard: async (todoId, patch) => {
    const assertAccount = captureWorkLedgerAccount();
    if (patch.humanAcceptance && (patch.expectedRequirementsVersion === undefined || patch.expectedContentVersion === undefined)) throw new Error(t('agent.workLedger.manualAckNeedsVersions'));
    if (isTauri) {
      const updated = await updateNativeWorkCard(todoId, patch as Record<string, unknown>);
      assertAccount();
      set((state) => {
        const exists = state.cards.some((c) => c.id === todoId);
        const cards = exists
          ? state.cards.map((c) => (c.id === todoId ? updated : c))
          : [updated, ...state.cards];
        return { cards, lastError: null };
      });
      return updated;
    }

    const current = get();
    const card = current.cards.find((c) => c.id === todoId);
    if (!card) {
      throw new Error(t('agent.workLedger.cardNotFound'));
    }
    if ((patch.expectedRequirementsVersion !== undefined && patch.expectedRequirementsVersion !== (card.state.requirementsVersion ?? 0)) ||
      (patch.expectedContentVersion !== undefined && patch.expectedContentVersion !== (card.state.contentVersion ?? 0))) {
      throw new Error(t('agent.workLedger.staleVersions'));
    }

    const scopeChanged =
      (patch.acceptance !== undefined &&
        JSON.stringify(patch.acceptance) !== JSON.stringify(card.state.acceptance)) ||
      (patch.boundaries !== undefined &&
        JSON.stringify(patch.boundaries) !== JSON.stringify(card.state.boundaries)) ||
      (patch.goal !== undefined && patch.goal !== card.state.goal) ||
      (patch.note !== undefined && patch.note !== card.note);

    const acceptance = patch.acceptance ?? card.state.acceptance;
    const goal = patch.goal !== undefined ? patch.goal : card.state.goal;
    const canceling = patch.waitState === 'canceled';
    const followed = !canceling && (patch.enroll === true || isFollowedWork(card) || Boolean(acceptance.length));
    if (followed && (!goal?.trim() || !acceptance.length || acceptance.some((c) => !c.trim()))) {
      throw new Error(t('agent.workLedger.goalAndAcceptanceRequired'));
    }
    const requirementsVersion = followed
      ? Math.max(1, (card.state.requirementsVersion ?? 0) + (scopeChanged ? 1 : 0)) : 0;
    const contentVersion = (card.state.contentVersion ?? 0) + (patch.rework ? 1 : 0);

    let nextEvidences = current.evidences;
    if (scopeChanged || patch.rework) {
      nextEvidences = current.evidences.map((ev) =>
        ev.todoId === todoId && !ev.stale
          ? { ...ev, stale: true, staleReason: patch.rework ? 'rework_requested' : 'scope_changed' }
          : ev,
      );
    }

    const nextStage = patch.stage ?? (patch.rework ? 'in_progress' : scopeChanged && card.state.stage === 'done' ? 'verifying' : card.state.stage);
    if (patch.humanAcceptance) {
      const actor = patch.humanAcceptance.actorId.trim();
      const scope = [...new Set(patch.humanAcceptance.criterionIds)];
      if (!actor || !scope.length || scope.some((c) => !acceptance.includes(c))) throw new Error(t('agent.workLedger.manualAckNeedsActorScope'));
      const now = Date.now();
      nextEvidences = [{ id: crypto.randomUUID(), todoId, sessionId: null, kind: 'manual_ack',
        title: t('agent.workLedger.manualAckTitle'), summary: null, headSha: null, workspaceRoot: null, webUrl: null,
        passed: true, stale: false, staleReason: null, verifiedAt: now, createdAt: now,
        requirementsVersion, contentVersion, criterionIds: scope, acceptedBy: actor, acceptanceScope: scope }, ...nextEvidences];
    }
    if (nextStage === 'done') {
      const gate = evaluateCardCompletionGate(
        { ...card, state: { ...card.state, goal, acceptance, requirementsVersion, contentVersion, waitState: patch.waitState ?? card.state.waitState } },
        nextEvidences,
        Boolean(patch.humanConfirmedDone),
      );
      if (!gate.canMarkDone) {
        throw new Error(gate.reason);
      }
    }

    const now = Date.now();
    const nextWaitState = patch.waitState ?? card.state.waitState;
    const nextRevokedAt =
      patch.revokedAt !== undefined
        ? patch.revokedAt
        : nextWaitState === 'paused' || nextWaitState === 'canceled'
          ? now
          : card.state.revokedAt;

    const nextState: NativeWorkCardState = {
      ...card.state,
      requirementsVersion,
      contentVersion,
      deadlineAt: patch.deadlineAt !== undefined ? patch.deadlineAt : card.state.deadlineAt,
      visibility: patch.visibility ?? card.state.visibility,
      stage: nextStage,
      waitState: nextWaitState,
      waitReason: patch.waitReason !== undefined ? patch.waitReason : card.state.waitReason,
      goal: patch.goal !== undefined ? patch.goal : card.state.goal,
      ownerKind: patch.ownerKind ?? card.state.ownerKind,
      assigneeType: patch.assigneeType ?? card.state.assigneeType ?? (card.state.ownerKind === 'human' ? 'human' : 'agent'),
      assigneeId: patch.assigneeId !== undefined ? patch.assigneeId : (card.state.assigneeId ?? null),
      parentTodoId: patch.parentTodoId !== undefined ? patch.parentTodoId : (card.state.parentTodoId ?? null),
      subtaskPhase: patch.subtaskPhase ?? card.state.subtaskPhase ?? 0,
      labels: patch.labels ?? card.state.labels ?? [],
      startDate: patch.startDate !== undefined ? patch.startDate : (card.state.startDate ?? null),
      position: patch.position ?? card.state.position ?? 0,
      projectKey: patch.projectKey !== undefined ? patch.projectKey : card.state.projectKey,
      environmentId:
        patch.environmentId !== undefined ? patch.environmentId : card.state.environmentId,
      acceptance: patch.acceptance ?? card.state.acceptance,
      boundaries: patch.boundaries ?? card.state.boundaries,
      dependsOn: patch.dependsOn ?? card.state.dependsOn,
      nextStep: patch.nextStep !== undefined ? patch.nextStep : card.state.nextStep,
      nextCheckAt:
        patch.nextCheckAt !== undefined ? patch.nextCheckAt : card.state.nextCheckAt,
      lastVerifiedAt:
        patch.lastVerifiedAt !== undefined ? patch.lastVerifiedAt : card.state.lastVerifiedAt,
      autonomyMode: patch.autonomyMode ?? card.state.autonomyMode,
      maxAutoTurns: patch.maxAutoTurns ?? card.state.maxAutoTurns,
      autoTurnsUsed: patch.autoTurnsUsed ?? card.state.autoTurnsUsed,
      consecutiveFailures:
        patch.consecutiveFailures ?? card.state.consecutiveFailures,
      revokedAt: nextRevokedAt,
      updatedAt: now,
    };

    const targetDone = nextStage === 'done';

    const updatedCard: NativeWorkCard = {
      ...card,
      title: patch.title ?? card.title,
      note: patch.note !== undefined ? patch.note : card.note,
      priority: patch.priority ?? card.priority,
      due: patch.due !== undefined ? patch.due : card.due,
      done: targetDone,
      doneAt: targetDone ? card.doneAt ?? now : null,
      updatedAt: now,
      state: nextState,
    };

    const nextCards = current.cards.map((c) => (c.id === todoId ? updatedCard : c));
    saveFallbackLedger({ ...current, cards: nextCards, evidences: nextEvidences }, true);
    if (card.done !== targetDone) useTodos.getState().toggle(todoId);
    if (patch.note !== undefined || patch.due !== undefined || patch.committedTo !== undefined || patch.waitingFor !== undefined) {
      useTodos.getState().update(todoId, {
        ...(patch.note !== undefined ? { note: patch.note ?? undefined } : {}),
        ...(patch.due !== undefined ? { due: patch.due ?? undefined } : {}),
        ...(patch.committedTo !== undefined ? { committedTo: patch.committedTo ?? undefined } : {}),
        ...(patch.waitingFor !== undefined ? { waitingFor: patch.waitingFor ?? undefined } : {}),
      });
    }
    set({ cards: nextCards, evidences: nextEvidences, lastError: null });
    return updatedCard;
  },

  acceptWork: async (todoId, acceptance) => {
    const assertAccount = captureWorkLedgerAccount();
    const card = await get().updateCard(todoId, { humanAcceptance: { actorId: acceptance.actorId, criterionIds: acceptance.criterionIds }, stage: 'done',
      expectedRequirementsVersion: acceptance.requirementsVersion, expectedContentVersion: acceptance.contentVersion });
    assertAccount();
    if (isTauri) await get().hydrate();
    assertAccount();
    return card;
  },

  moveCardStage: async (todoId, stage, options) => {
    const assertAccount = captureWorkLedgerAccount();
    try {
      const card = await get().updateCard(todoId, {
        stage,
        humanConfirmedDone: options?.humanConfirmedDone,
      });
      assertAccount();
      return { ok: true, card };
    } catch (error) {
      assertAccount();
      const message = error instanceof Error ? error.message : String(error);
      set({ lastError: message });
      return { ok: false, error: message };
    }
  },

  setCardWaitState: async (todoId, waitState, waitReason = null) => {
    return get().updateCard(todoId, { waitState, waitReason });
  },

  pauseCardAutomation: async (todoId, reason = t('agent.superAgent.manualPauseReason')) => {
    const now = Date.now();
    return get().updateCard(todoId, {
      waitState: 'paused',
      waitReason: reason,
      revokedAt: now,
    });
  },

  resumeCardAutomation: async (todoId) => {
    return get().updateCard(todoId, {
      waitState: 'none',
      waitReason: null,
      consecutiveFailures: 0,
    });
  },

  upsertLink: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const link = await upsertNativeWorkLink(input as unknown as Record<string, unknown>);
      assertAccount();
      await get().hydrate();
      assertAccount();
      return link;
    }

    const now = Date.now();
    const current = get();
    const existingIndex = current.links.findIndex(
      (l) =>
        l.todoId === input.todoId &&
        l.kind === input.kind &&
        l.externalId === input.externalId,
    );
    const previousSha =
      existingIndex >= 0 ? current.links[existingIndex].headSha : null;
    const link: NativeWorkLink = {
      id: existingIndex >= 0 ? current.links[existingIndex].id : crypto.randomUUID(),
      ...input,
      lastVerifiedAt: now,
      createdAt: existingIndex >= 0 ? current.links[existingIndex].createdAt : now,
    };

    const nextLinks =
      existingIndex >= 0
        ? current.links.map((item, idx) => (idx === existingIndex ? link : item))
        : [link, ...current.links];

    let nextEvidences = current.evidences;
    let nextCards = current.cards;

    const contentObservation = input.kind === 'git_branch' && input.externalId.startsWith('workspace:') && input.stateSnapshot?.startsWith('content:');
    const contentChanged = contentObservation && (
      existingIndex >= 0 ? current.links[existingIndex].stateSnapshot !== input.stateSnapshot
        : current.evidences.some((evidence) => evidence.todoId === input.todoId && !evidence.stale)
    );
    if (contentChanged || (input.headSha && previousSha && previousSha !== input.headSha)) {
      nextEvidences = current.evidences.map((ev) => {
        if (
          ev.todoId === input.todoId &&
          !ev.stale
        ) {
          return { ...ev, stale: true, staleReason: contentChanged ? 'workspace_content_changed' : 'head_sha_changed' };
        }
        return ev;
      });
        nextCards = current.cards.map((card) =>
          card.id === input.todoId
            ? {
                ...card,
                done: false,
                doneAt: null,
                state: { ...card.state, contentVersion: (card.state.contentVersion ?? 0) + 1,
                  stage: card.state.stage === 'done' ? 'verifying' : card.state.stage, updatedAt: now },
              }
            : card,
        );
    }

    set({ links: nextLinks, evidences: nextEvidences, cards: nextCards });
    saveFallbackLedger({
      ...current,
      links: nextLinks,
      evidences: nextEvidences,
      cards: nextCards,
    });
    return link;
  },

  upsertSession: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    const nativeExisting = get().sessions.find((session) => isNativeHostSession(session)
      && session.runtime === input.runtime && session.nativeSessionId === input.nativeSessionId
      && (session.sourceScope?.trim() || 'default') === (input.sourceScope?.trim() || 'default')
      && (session.hostDeviceId ?? '') === (input.hostDeviceId ?? '') && (session.accountScope ?? '') === (input.accountScope ?? ''));
    if (nativeExisting || isNativeHostSession(input)) throw new Error(nativeHostControlReason());
    if (isTauri) {
      const session = await upsertNativeWorkSession(
        input as unknown as Record<string, unknown>,
      );
      assertAccount();
      set((state) => {
        const exists = state.sessions.some((s) => s.id === session.id);
        const sessions = exists
          ? state.sessions.map((s) => (s.id === session.id ? session : s))
          : [session, ...state.sessions];
        sessions.sort((a, b) => b.updatedAt - a.updatedAt);
        return { sessions };
      });
      return session;
    }

    const current = get();
    let existingIndex = current.sessions.findIndex(
      (s) =>
        s.runtime === input.runtime && s.nativeSessionId === input.nativeSessionId &&
        (s.sourceScope?.trim() || 'default') === (input.sourceScope?.trim() || 'default') &&
        (s.hostDeviceId ?? '') === (input.hostDeviceId ?? '') && (s.accountScope ?? '') === (input.accountScope ?? ''),
    );
    if (existingIndex < 0 && input.sourceScope && input.sourceScope !== 'default') {
      existingIndex = current.sessions.findIndex((s) => s.runtime === input.runtime && s.nativeSessionId === input.nativeSessionId &&
        (s.sourceScope?.trim() || 'default') === 'default' && (s.hostDeviceId ?? '') === (input.hostDeviceId ?? '') && (s.accountScope ?? '') === (input.accountScope ?? ''));
    }
    const existing = existingIndex >= 0 ? current.sessions[existingIndex] : undefined;
    const {
      clearTodoId,
      createdAt: inputCreatedAt,
      updatedAt: inputUpdatedAt,
      ...sessionFields
    } = input;
    const effectiveTodoId = clearTodoId
      ? null
      : (sessionFields.todoId ?? existing?.todoId ?? null);

    if (effectiveTodoId) {
      const card = current.cards.find((c) => c.id === effectiveTodoId);
      if (card?.state.visibility === 'private' && sessionFields.visibility === 'room_shared') {
        throw new Error(t('agent.workLedger.privacyNoRoomSession'));
      }
    }
    const now = Date.now();
    const record: NativeWorkSessionRecord = {
      id: existing ? existing.id : crypto.randomUUID(),
      ...sessionFields,
      sourceScope: sessionFields.sourceScope?.trim() || 'default',
      todoId: effectiveTodoId,
      configSnapshotJson:
        sessionFields.configSnapshotJson ?? existing?.configSnapshotJson ?? null,
      lastVerifiedAt: now,
      createdAt: existing ? existing.createdAt : (inputCreatedAt ?? now),
      updatedAt: inputUpdatedAt ?? now,
    };
    const nextSessions = (
      existingIndex >= 0
        ? current.sessions.map((s, idx) => (idx === existingIndex ? record : s))
        : [record, ...current.sessions]
    ).sort((a, b) => b.updatedAt - a.updatedAt);
    set({ sessions: nextSessions });
    saveFallbackLedger({ ...current, sessions: nextSessions });
    return record;
  },

  addEvidence: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (input.kind === 'manual_ack') throw new Error(t('agent.workLedger.manualAckUseExplicit'));
    if (isTauri) {
      const evidence = await addNativeWorkEvidence(
        input as unknown as Record<string, unknown>,
      );
      assertAccount();
      await get().hydrate();
      assertAccount();
      return evidence;
    }

    const now = Date.now();
    const current = get();
    const card = current.cards.find((c) => c.id === input.todoId);
    if (!card) throw new Error(t('agent.workLedger.evidenceWorkMissing'));
    if (input.sessionId && !current.sessions.some((s) => s.id === input.sessionId && s.todoId === input.todoId)) throw new Error(t('agent.workLedger.evidenceWrongSession'));
    const versionCurrent = input.requirementsVersion === (card.state.requirementsVersion ?? 0) && input.contentVersion === (card.state.contentVersion ?? 0);
    const evidence: NativeWorkEvidence = {
      id: crypto.randomUUID(),
      ...input,
      stale: !versionCurrent,
      staleReason: versionCurrent ? null : 'evidence_version_mismatch',
      acceptedBy: null,
      acceptanceScope: [],
      verifiedAt: now,
      createdAt: now,
    };
    const nextEvidences = [evidence, ...current.evidences];
    saveFallbackLedger({ ...current, evidences: nextEvidences }, true);
    set({ evidences: nextEvidences });
    return evidence;
  },

  ingestExternalEvent: async (input, options = {}) => {
    const assertAccount = captureWorkLedgerAccount();
    let eventRecord: NativeExternalEventRecord;
    let duplicate = false;

    if (isTauri) {
      const res = await ingestNativeExternalEvent(
        input as unknown as Record<string, unknown>,
      );
      assertAccount();
      eventRecord = res.event;
      duplicate = res.duplicate;
      await get().hydrate();
      assertAccount();
    } else {
      const current = get();
      const existing = current.events.find(
        (ev) => ev.dedupeKey === input.dedupeKey,
      );
      if (existing) {
        eventRecord = existing;
        duplicate = true;
      } else {
        const maxVer = current.events
          .filter((ev) => ev.resourceKey === input.resourceKey)
          .reduce((max, ev) => Math.max(max, ev.resourceVersion), -1);
        const match = correlateExternalEvent(input, current.cards, current.links);
        const card = match.todoId
          ? current.cards.find((c) => c.id === match.todoId) ?? null
          : null;
        const occurredAt = input.occurredAt ?? Date.now();

        let status: ExternalEventStatus = 'received';
        let statusDetail: string | null = match.reason;

        if (maxVer > input.resourceVersion) {
          status = 'superseded';
          statusDetail = t('agent.workLedger.staleOutOfOrderEvent', { maxVer, ver: input.resourceVersion });
        } else if (card) {
          if (
            (card.state.revokedAt != null && occurredAt <= card.state.revokedAt) ||
            card.state.waitState === 'paused' ||
            card.state.waitState === 'canceled'
          ) {
            status = 'verified_stale';
            statusDetail = t('agent.workLedger.staleBeforeRevokedOrPaused');
          } else if (match.tier === 'heuristic') {
            status = 'pending_approval';
          } else if (
            card.state.autonomyMode === 'autonomous' &&
            card.state.autoTurnsUsed < card.state.maxAutoTurns &&
            card.state.consecutiveFailures < 2
          ) {
            status = 'correlated';
          } else {
            status = 'pending_approval';
          }
        }

        eventRecord = {
          id: crypto.randomUUID(),
          dedupeKey: input.dedupeKey,
          source: input.source,
          eventType: input.eventType,
          resourceKey: input.resourceKey,
          resourceVersion: input.resourceVersion,
          project: input.project ?? null,
          repo: input.repo ?? null,
          branch: input.branch ?? null,
          commitSha: input.commitSha ?? null,
          workItemId: input.workItemId ?? null,
          prId: input.prId ?? null,
          buildId: input.buildId ?? null,
          rid: input.rid ?? null,
          todoId: match.todoId,
          correlationTier: match.tier,
          payloadJson: input.payloadJson ?? '{}',
          status,
          statusDetail,
          occurredAt,
          processedAt: status === 'superseded' || status === 'verified_stale' ? Date.now() : null,
        };
        const nextEvents = [eventRecord, ...current.events];
        set({ events: nextEvents });
        saveFallbackLedger({ ...current, events: nextEvents });
      }
    }

    const latestState = get();
    const card = eventRecord.todoId
      ? latestState.cards.find((c) => c.id === eventRecord.todoId) ?? null
      : null;
    const verification = card
      ? verifyExternalEventAgainstLiveState(eventRecord, card, options)
      : { stale: false, reason: t('agent.workLedger.unlinkedCard') };

    const decision = evaluateEventDispatchDecision(
      eventRecord,
      card,
      latestState.sessions,
      verification,
    );

    return { duplicate, event: eventRecord, decision };
  },

  prepareDispatchAction: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isNativeHostAction(input) || (input.actionKind.startsWith('session_') && (isNativeHostWork(input.todoId, get().sessions)
      || get().sessions.some((session) => session.id === input.sessionId && isNativeHostSession(session))))) {
      throw new Error(nativeHostControlReason());
    }
    if (isTauri) {
      const record = await prepareNativeDispatchAction(
        input as unknown as Record<string, unknown>,
      );
      assertAccount();
      await get().hydrate();
      assertAccount();
      return record;
    }

    const current = get();
    const existing = current.actions.find(
      (a) => a.idempotencyKey === input.idempotencyKey,
    );
    if (existing) {
      return existing;
    }

    const card = current.cards.find((c) => c.id === input.todoId);
    if (!card) {
      throw new Error(t('agent.superAgent.targetCardMissing'));
    }
    let specJson = input.specJson;
    if (['session_create', 'session_prompt', 'session_steer'].includes(input.actionKind)) {
      const spec = JSON.parse(specJson) as Record<string, unknown>;
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error(t('agent.workLedger.specMustBeObject'));
      specJson = JSON.stringify({ requirementsVersion: card.state.requirementsVersion ?? 0,
        contentVersion: card.state.contentVersion ?? 0, ...spec });
    }
    if (card.state.waitState === 'paused' || card.state.waitState === 'canceled') {
      throw new Error(t('agent.workLedger.cardPausedOrCanceled'));
    }
    if (card.state.autonomyMode === 'readonly') throw new Error(t('agent.workLedger.cardReadonly'));

    if (input.sessionId) {
      const session = current.sessions.find((s) => s.id === input.sessionId);
      if (!session) {
        throw new Error(t('agent.workLedger.targetSessionMissing'));
      }
      if (card.state.visibility === 'private' && session.visibility === 'room_shared') {
        throw new Error(t('agent.workLedger.privacyNoDispatchRoom'));
      }
      if (
        session.controlMode === 'readonly' &&
        (input.actionKind === 'session_prompt' || input.actionKind === 'session_steer')
      ) {
        throw new Error(t('agent.workLedger.sessionReadonly'));
      }
    }

    const agentAction = ['session_create', 'session_prompt', 'session_steer'].includes(input.actionKind);
    const requireConfirmation =
      input.requireConfirmation ??
      (card.state.autonomyMode !== 'autonomous' ||
        (agentAction && (card.state.autoTurnsUsed >= card.state.maxAutoTurns || card.state.consecutiveFailures >= 2)));
    if (agentAction && !requireConfirmation && (card.state.autoTurnsUsed >= card.state.maxAutoTurns || card.state.consecutiveFailures >= 2)) {
      throw new Error(t('agent.workLedger.budgetOrFailuresLimit'));
    }

    const now = Date.now();
    const record: NativeDispatchActionRecord = {
      id: crypto.randomUUID(),
      idempotencyKey: input.idempotencyKey,
      todoId: input.todoId,
      eventId: input.eventId ?? null,
      sessionId: input.sessionId ?? null,
      actionKind: input.actionKind,
      specJson,
      baselineMarker: input.baselineMarker ?? null,
      state: requireConfirmation ? 'awaiting_approval' : 'prepared',
      receiptRef: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    };

    const nextActions = [record, ...current.actions];
    const nextCards = agentAction && !requireConfirmation
      ? current.cards.map((c) =>
          c.id === input.todoId
            ? {
                ...c,
                state: {
                  ...c.state,
                  autoTurnsUsed: c.state.autoTurnsUsed + 1,
                  stage: c.state.stage === 'ready' ? 'in_progress' : c.state.stage,
                  updatedAt: now,
                },
              }
            : c,
        )
      : current.cards;

    saveFallbackLedger({ ...current, actions: nextActions, cards: nextCards }, true);
    set({ actions: nextActions, cards: nextCards });
    return record;
  },

  transitionDispatchAction: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    const targetAction = get().actions.find((action) => action.id === input.id);
    if (targetAction && (isNativeHostAction(targetAction)
      || (targetAction.actionKind.startsWith('session_') && (isNativeHostWork(targetAction.todoId, get().sessions)
        || get().sessions.some((session) => session.id === targetAction.sessionId && isNativeHostSession(session)))))) {
      throw new Error(nativeHostControlReason());
    }
    if (isTauri) {
      const record = await transitionNativeDispatchAction(
        input as unknown as Record<string, unknown>,
      );
      assertAccount();
      await get().hydrate();
      assertAccount();
      return record;
    }

    const current = get();
    const target = current.actions.find((a) => a.id === input.id);
    if (!target) {
      throw new Error(t('agent.workLedger.actionNotFound'));
    }
    if (input.expectedState && target.state !== input.expectedState) throw new Error(t('agent.workLedger.actionUpdatedElsewhere'));
    const now = Date.now();
    const updated: NativeDispatchActionRecord = {
      ...target,
      state: input.state,
      receiptRef: input.receiptRef ?? target.receiptRef,
      errorMessage: input.errorMessage ?? null,
      updatedAt: now,
    };
    const nextActions = current.actions.map((a) =>
      a.id === input.id ? updated : a,
    );
    saveFallbackLedger({ ...current, actions: nextActions }, true);
    set({ actions: nextActions });
    return updated;
  },

  reconcileStartupActions: async () => {
    const assertAccount = captureWorkLedgerAccount();
    const current = get();
    const outcomes = reconcilePendingDispatchActions(
      current.actions.filter((action) => !isNativeHostAction(action)
        && !isNativeHostWork(action.todoId, current.sessions)
        && !current.sessions.some((session) => session.id === action.sessionId && isNativeHostSession(session))),
      current.sessions,
    );
    for (const outcome of outcomes) {
      await get().transitionDispatchAction({
        id: outcome.actionId,
        state: outcome.nextState,
        receiptRef: outcome.receiptRef ?? null,
        errorMessage: outcome.nextState === 'failed' ? outcome.reason : null,
      });
      assertAccount();
    }
    return outcomes;
  },

  createRun: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const created = await createNativeWorkRun(input);
      assertAccount();
      set((state) => ({ runs: [...state.runs, created] }));
      return created;
    }
    const now = Date.now();
    const created: NativeWorkRunRecord = {
      id: `run-${now}-${Math.random().toString(36).slice(2, 8)}`,
      todoId: input.todoId,
      agentId: input.agentId,
      agentName: input.agentName,
      runtimeLabel: input.runtimeLabel ?? null,
      triggerSource: input.triggerSource ?? 'manual',
      status: input.status ?? 'queued',
      summary: input.summary ?? null,
      steps: input.steps ?? [],
      tokenCount: input.tokenCount ?? 0,
      cacheHitPct: input.cacheHitPct ?? null,
      startedAt: now,
      endedAt: input.status === 'completed' || input.status === 'failed' || input.status === 'canceled' ? now : null,
      updatedAt: now,
      sessionId: input.sessionId ?? null,
      workDir: input.workDir ?? null,
      branchName: input.branchName ?? null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      coalescedCommentIds: input.coalescedCommentIds ?? [],
      cancelRequestedAt: null,
      heartbeatAt: now,
      errorCode: null,
    };
    const nextRuns = [...get().runs, created];
    saveFallbackLedger({ ...get(), runs: nextRuns }, true);
    set({ runs: nextRuns });
    return created;
  },

  updateRun: async (id, patch) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const updated = await updateNativeWorkRun(id, patch);
      assertAccount();
      set((state) => ({ runs: state.runs.map((r) => (r.id === id ? updated : r)) }));
      return updated;
    }
    const current = get().runs.find((r) => r.id === id);
    if (!current) throw new Error('找不到工作执行记录');
    const now = Date.now();
    const nextStatus = patch.status ?? current.status;
    const updated: NativeWorkRunRecord = {
      ...current,
      status: nextStatus,
      summary: patch.summary !== undefined ? patch.summary : current.summary,
      steps: patch.steps ?? current.steps,
      tokenCount: patch.tokenCount ?? current.tokenCount,
      cacheHitPct: patch.cacheHitPct !== undefined ? patch.cacheHitPct : current.cacheHitPct,
      sessionId: patch.sessionId !== undefined ? patch.sessionId : current.sessionId,
      workDir: patch.workDir !== undefined ? patch.workDir : current.workDir,
      branchName: patch.branchName !== undefined ? patch.branchName : current.branchName,
      inputTokens: patch.inputTokens ?? current.inputTokens,
      outputTokens: patch.outputTokens ?? current.outputTokens,
      cacheReadTokens: patch.cacheReadTokens ?? current.cacheReadTokens,
      cacheWriteTokens: patch.cacheWriteTokens ?? current.cacheWriteTokens,
      coalescedCommentIds: patch.coalescedCommentIds ?? current.coalescedCommentIds,
      cancelRequestedAt: patch.cancelRequestedAt !== undefined ? patch.cancelRequestedAt : current.cancelRequestedAt,
      heartbeatAt: patch.heartbeatAt !== undefined ? patch.heartbeatAt : now,
      errorCode: patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
      endedAt: patch.endedAt !== undefined
        ? patch.endedAt
        : (nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'canceled')
          ? (current.endedAt ?? now)
          : current.endedAt,
      updatedAt: now,
    };
    const nextRuns = get().runs.map((r) => (r.id === id ? updated : r));
    saveFallbackLedger({ ...get(), runs: nextRuns }, true);
    set({ runs: nextRuns });
    return updated;
  },

  reconcileOrphanRuns: async (maxStaleMs = null) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const fixed = await reconcileNativeOrphanWorkRuns(maxStaleMs);
      assertAccount();
      if (fixed.length > 0) {
        const fixedMap = new Map(fixed.map((r) => [r.id, r]));
        set((state) => ({ runs: state.runs.map((r) => fixedMap.get(r.id) ?? r) }));
      }
      return fixed;
    }
    const now = Date.now();
    const cutoff = maxStaleMs != null ? now - Math.max(0, maxStaleMs) : null;
    const fixed: NativeWorkRunRecord[] = [];
    const nextRuns = get().runs.map((run) => {
      const active = run.status === 'queued' || run.status === 'running' || run.status === 'verifying';
      const stale = cutoff == null || (run.heartbeatAt ?? run.updatedAt) <= cutoff;
      if (!active || !stale) return run;
      const updated: NativeWorkRunRecord = {
        ...run,
        status: 'failed',
        summary: '上次执行因应用退出或刷新中断，已自动释放，可点击重试继续',
        steps: [...run.steps, '应用重启或执行中断，已自动回收运行槽位'],
        endedAt: now,
        updatedAt: now,
        errorCode: 'app_restarted',
      };
      fixed.push(updated);
      return updated;
    });
    if (fixed.length > 0) {
      saveFallbackLedger({ ...get(), runs: nextRuns });
      set({ runs: nextRuns });
    }
    return fixed;
  },

  appendRunEvent: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const created = await appendNativeWorkRunEvent(input);
      assertAccount();
      set((state) => {
        const prev = state.runEventsByRunId[input.runId] ?? [];
        const filtered = prev.filter((e) => e.seq !== created.seq);
        return {
          runEventsByRunId: {
            ...state.runEventsByRunId,
            [input.runId]: [...filtered, created].sort((a, b) => a.seq - b.seq),
          },
        };
      });
      return created;
    }
    const now = Date.now();
    const created: NativeWorkRunEventRecord = {
      id: now + input.seq,
      runId: input.runId,
      seq: input.seq,
      eventType: input.eventType,
      toolName: input.toolName ?? null,
      title: input.title ?? null,
      inputJson: input.inputJson ?? null,
      outputText: input.outputText ?? null,
      createdAt: now,
    };
    const prev = get().runEventsByRunId[input.runId] ?? [];
    const nextList = [...prev.filter((e) => e.seq !== created.seq), created].sort((a, b) => a.seq - b.seq);
    const nextMap = { ...get().runEventsByRunId, [input.runId]: nextList };
    saveFallbackLedger({ ...get(), runEventsByRunId: nextMap });
    set({ runEventsByRunId: nextMap });
    return created;
  },

  loadRunEvents: async (runId) => {
    if (isTauri) {
      const list = await listNativeWorkRunEvents(runId);
      set((state) => ({
        runEventsByRunId: { ...state.runEventsByRunId, [runId]: list },
      }));
      return list;
    }
    return get().runEventsByRunId[runId] ?? [];
  },

  requestRunCancel: async (id) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const updated = await requestNativeWorkRunCancel(id);
      assertAccount();
      set((state) => ({ runs: state.runs.map((r) => (r.id === id ? updated : r)) }));
      return updated;
    }
    const now = Date.now();
    return get().updateRun(id, {
      status: 'canceled',
      cancelRequestedAt: now,
      endedAt: now,
      errorCode: 'user_canceled',
    });
  },

  upsertSquad: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const saved = await upsertNativeWorkSquad(input);
      assertAccount();
      set((state) => ({
        squads: state.squads.some((s) => s.id === saved.id)
          ? state.squads.map((s) => (s.id === saved.id ? saved : s))
          : [...state.squads, saved],
      }));
      return saved;
    }
    const now = Date.now();
    const existing = get().squads.find((s) => s.id === input.id);
    const saved: NativeWorkSquadRecord = {
      id: input.id,
      name: input.name.trim(),
      description: input.description ?? '',
      mode: input.mode,
      leaderBotId: input.leaderBotId,
      memberBotIds: input.memberBotIds,
      workflowStage: input.workflowStage ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const nextSquads = existing
      ? get().squads.map((s) => (s.id === saved.id ? saved : s))
      : [...get().squads, saved];
    saveFallbackLedger({ ...get(), squads: nextSquads });
    set({ squads: nextSquads });
    return saved;
  },

  deleteSquad: async (id) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const ok = await deleteNativeWorkSquad(id);
      assertAccount();
      if (ok) set((state) => ({ squads: state.squads.filter((s) => s.id !== id) }));
      return ok;
    }
    const nextSquads = get().squads.filter((s) => s.id !== id);
    const removed = nextSquads.length !== get().squads.length;
    saveFallbackLedger({ ...get(), squads: nextSquads });
    set({ squads: nextSquads });
    return removed;
  },

  recordSquadHandoff: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const created = await recordNativeWorkSquadHandoff(input);
      assertAccount();
      set((state) => ({ squadHandoffs: [...state.squadHandoffs, created] }));
      return created;
    }
    const now = Date.now();
    const created: NativeWorkSquadHandoffRecord = {
      id: `ho-${now}-${Math.random().toString(36).slice(2, 8)}`,
      todoId: input.todoId,
      squadId: input.squadId,
      fromBotId: input.fromBotId,
      toBotId: input.toBotId,
      reason: input.reason,
      createdAt: now,
    };
    const next = [...get().squadHandoffs, created];
    saveFallbackLedger({ ...get(), squadHandoffs: next });
    set({ squadHandoffs: next });
    return created;
  },

  loadSquadHandoffs: async (todoId = null, sinceMs = null) => {
    if (isTauri) {
      const list = await listNativeWorkSquadHandoffs({ todoId, sinceMs });
      if (!todoId) set({ squadHandoffs: list });
      return list;
    }
    const cutoff = sinceMs ?? 0;
    return get().squadHandoffs.filter(
      (h) => (!todoId || h.todoId === todoId) && h.createdAt >= cutoff,
    );
  },

  addComment: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const created = await addNativeWorkComment(input);
      assertAccount();
      set((state) => ({ comments: [...state.comments, created] }));
      return created;
    }
    const now = Date.now();
    const created: NativeWorkCommentRecord = {
      id: `cmt-${now}-${Math.random().toString(36).slice(2, 8)}`,
      todoId: input.todoId,
      authorKind: input.authorKind ?? 'human',
      authorId: input.authorId ?? null,
      authorName: input.authorName,
      kind: input.kind ?? 'comment',
      body: input.body,
      questionJson: input.questionJson ?? null,
      answeredBy: null,
      answeredAt: null,
      answerJson: null,
      createdAt: now,
    };
    const nextComments = [...get().comments, created];
    saveFallbackLedger({ ...get(), comments: nextComments }, true);
    set({ comments: nextComments });
    return created;
  },

  answerComment: async (input) => {
    const assertAccount = captureWorkLedgerAccount();
    if (isTauri) {
      const updated = await answerNativeWorkComment(input);
      assertAccount();
      set((state) => ({ comments: state.comments.map((c) => (c.id === input.id ? updated : c)) }));
      return updated;
    }
    const target = get().comments.find((c) => c.id === input.id);
    if (!target) throw new Error('找不到对应的提问评论');
    const updated: NativeWorkCommentRecord = {
      ...target,
      answeredBy: input.answeredBy,
      answeredAt: Date.now(),
      answerJson: input.answerJson,
    };
    const nextComments = get().comments.map((c) => (c.id === input.id ? updated : c));
    saveFallbackLedger({ ...get(), comments: nextComments }, true);
    set({ comments: nextComments });
    return updated;
  },
}));
