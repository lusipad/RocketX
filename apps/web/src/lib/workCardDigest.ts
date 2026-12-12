import type {
  NativeDispatchActionRecord,
  NativeWorkCard,
  NativeWorkEvidence,
  NativeWorkLedgerSnapshot,
  NativeWorkSessionRecord,
  WorkCardStage,
  WorkCardWaitState,
} from '../platform/desktopCommands';
import type { Todo } from '../stores/todos';

export type WorkPanelViewMode = 'list' | 'kanban';

export type WorkQuickStatusKey =
  | 'triage'
  | 'ready'
  | 'in_progress'
  | 'verifying'
  | 'paused'
  | 'done';

export interface ManualStatusOverride {
  stage: WorkCardStage;
  waitState: WorkCardWaitState;
  lockedAt: number;
}

export interface WorkspaceGitBrief {
  workspaceRoot: string;
  branch: string | null;
  dirtyCount: number;
  ahead: number;
  behind: number;
  headSha: string | null;
  isWorktree?: boolean;
  recentCommits?: string[];
  updatedAt: number;
}

export type WorkInspectionKind =
  | 'needs_decision'
  | 'uncommitted_changes'
  | 'stalled_work'
  | 'ready_to_close'
  | 'untracked_activity'
  | 'remote_risk';

export type WorkInspectionActionKind =
  | 'open_card'
  | 'mark_verifying'
  | 'mark_done'
  | 'promote_session'
  | 'ask_butler_commit'
  | 'open_todos'
  | 'ai_analyze_remote'
  | 'import_remote';

export interface WorkInspectionItem {
  id: string;
  kind: WorkInspectionKind;
  severity: 'high' | 'medium' | 'info';
  title: string;
  detail: string;
  actionLabel: string;
  primaryAction: WorkInspectionActionKind;
  cardId?: string;
  sessionId?: string;
  workspaceRoot?: string;
  todoId?: string;
  remoteKey?: string;
}

const BOILERPLATE_OPENING_RE =
  /^(?:好的[，,。！!\s]*|没问题[，,。！!\s]*|收到[，,。！!\s]*|让我(?:先)?|我先来|我将|现在开始|下面我来|sure[,!.\s]+|okay[,!.\s]+|let me\s+|i['’]ll\s+|i will\s+)/iu;

const FILLER_SENTENCE_RE =
  /^(?:(?:好的[，,。！!\s]*)?(?:我已经|我已|已帮你|让我先|我先|接下来我将)(?:帮你)?(?:检查|查看|阅读|浏览|扫描)了[^，,；;。！？]{0,24}[。！？!?.]?|sure[,!.\s]*i(?:'ve| have) (?:checked|reviewed|inspected)[^.!?;]{0,40}[.!?]?)$/iu;

/**
 * Strips Markdown formatting, code blocks, XML spec wrappers, and list noise
 * into clean single-line human prose suitable for 1-2 sentence summaries.
 */
export function stripMarkdownToPlain(raw: string | null | undefined): string {
  if (!raw) return '';
  let text = raw
    .replace(/<rocketx_[a-z0-9_]+>[\s\S]*?<\/rocketx_[a-z0-9_]+>/giu, ' ')
    .replace(/<\/?[a-z][^>]*>/giu, ' ')
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/~~~[\s\S]*?~~~/gu, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1');

  const rawLines = text.split(/\r?\n/u);
  const hasBodyLines = rawLines.some((l) => {
    const trimmed = l.trim();
    return trimmed.length > 0 && !/^#{1,6}\s+/u.test(trimmed) && !/^[-=|]{3,}$/u.test(trimmed);
  });

  const lines = rawLines
    .filter((line) => !(hasBodyLines && /^\s*#{1,6}\s+[^\n]{1,36}$/u.test(line)))
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/u, '')
        .replace(/^\s*>\s*/u, '')
        .replace(/^\s*(?:[-*+]|•|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, '')
        .replace(/\*\*([^*]+)\*\*/gu, '$1')
        .replace(/__([^_]+)__/gu, '$1')
        .replace(/`([^`]+)`/gu, '$1')
        .trim(),
    )
    .filter((line) => line.length > 0 && !/^[-=|]{3,}$/u.test(line));

  text = lines.join('。').replace(/([。！？!?；;.])\s*。+/gu, '$1');
  return text.replace(/\s+/gu, ' ').trim();
}

function effectiveMaxChars(text: string, customMax?: number): number {
  if (customMax && customMax > 0) return customMax;
  const cjkCount = (text.match(/[\u4e00-\u9fff]/gu) ?? []).length;
  return cjkCount > text.length * 0.25 ? 88 : 148;
}

/**
 * Extracts at most 1-2 concise, complete sentences without dumping walls of text.
 */
export function extractConciseSentences(
  raw: string | null | undefined,
  options: { maxChars?: number; maxSentences?: number; excludeTitle?: string } = {},
): string {
  const cleaned = stripMarkdownToPlain(raw);
  if (!cleaned) return '';

  const maxSentences = options.maxSentences ?? 2;
  const excludeNorm = stripMarkdownToPlain(options.excludeTitle).toLowerCase();

  // Split on CJK sentence terminators or Latin punctuation followed by whitespace/end.
  const rawSegments = cleaned
    .split(/(?<=[。！？；])|(?<=[.!?;])\s+/u)
    .map((seg) => seg.replace(/^[。！？；.!?;，,\s]+/u, '').trim())
    .filter(Boolean);

  const meaningful: string[] = [];
  for (const seg of rawSegments) {
    if (excludeNorm && seg.toLowerCase() === excludeNorm) continue;
    if (rawSegments.length > 1 && FILLER_SENTENCE_RE.test(seg)) continue;
    const strippedOpening =
      rawSegments.length > 1 ? seg.replace(BOILERPLATE_OPENING_RE, '').trim() : seg;
    const candidate = strippedOpening || seg;
    if (!candidate) continue;
    if (rawSegments.length > 1 && FILLER_SENTENCE_RE.test(candidate)) continue;
    if (excludeNorm && candidate.toLowerCase() === excludeNorm) continue;
    meaningful.push(candidate);
    if (meaningful.length >= maxSentences + 1) break;
  }

  if (meaningful.length === 0) return '';

  const limit = effectiveMaxChars(meaningful.join(' '), options.maxChars);
  const picked: string[] = [];
  let lengthSoFar = 0;

  for (const seg of meaningful) {
    if (picked.length >= maxSentences) break;
    const normalizedSeg = /[。！？.!?;；]$/u.test(seg) ? seg : seg;
    const separator = picked.length === 0 ? '' : /[。！？]$/u.test(picked[picked.length - 1]) ? '' : '；';
    const projected = lengthSoFar + separator.length + normalizedSeg.length;
    if (picked.length > 0 && projected > limit) break;
    if (picked.length === 0 && normalizedSeg.length > limit) {
      return `${normalizedSeg.slice(0, Math.max(24, limit - 1)).trim()}…`;
    }
    picked.push(picked.length === 0 ? normalizedSeg : `${separator}${normalizedSeg}`);
    lengthSoFar = projected;
  }

  return picked.join('').trim();
}

export interface DistillWorkCardDigestInput {
  title: string;
  customSummary?: string | null;
  blockerReason?: string | null;
  admissionMessage?: string | null;
  pendingStartText?: string | null;
  latestEvidenceSummary?: string | null;
  latestEvidenceTitle?: string | null;
  latestReplyText?: string | null;
  sessionPreview?: string | null;
  nextStep?: string | null;
  goal?: string | null;
  note?: string | null;
  gitBrief?: WorkspaceGitBrief | null;
  providerLabel?: string | null;
  stepCount?: number | null;
  fallbackText?: string | null;
}

/**
 * Produces a guaranteed crisp 1-2 sentence summary for a work item:
 * - Never blank when context exists ("只有个标题")
 * - Never a raw multi-paragraph wall of text ("全是大片的文字")
 */
export function distillWorkCardDigest(input: DistillWorkCardDigestInput): string {
  const custom = input.customSummary?.trim();
  if (custom) {
    return extractConciseSentences(custom, { maxChars: 120, maxSentences: 2 }) || custom.slice(0, 120);
  }

  const primaryCandidates = [
    input.blockerReason,
    input.admissionMessage,
    input.pendingStartText,
    input.latestEvidenceSummary || input.latestEvidenceTitle,
    input.latestReplyText,
    input.nextStep,
    input.sessionPreview,
    input.goal,
    input.note,
  ];

  for (const candidate of primaryCandidates) {
    const concise = extractConciseSentences(candidate, {
      excludeTitle: input.title,
      maxSentences: 2,
    });
    if (concise) {
      return concise;
    }
  }

  const metaParts: string[] = [];
  if (input.providerLabel) {
    metaParts.push(
      input.stepCount && input.stepCount > 0
        ? `${input.providerLabel} · ${input.stepCount} steps`
        : input.providerLabel,
    );
  }
  if (input.gitBrief) {
    if (input.gitBrief.branch) metaParts.push(input.gitBrief.branch);
    if (input.gitBrief.dirtyCount > 0) metaParts.push(`${input.gitBrief.dirtyCount} uncommitted`);
  }
  if (input.fallbackText?.trim()) {
    return input.fallbackText.trim();
  }
  return metaParts.join(' · ');
}

/** The board and navigation must agree about whether an earlier session failure still matters. */
export function workCardSignals(
  card: NativeWorkCard,
  cardSessions: readonly NativeWorkSessionRecord[],
  evidences: readonly NativeWorkEvidence[],
) {
  const latestEvidence = evidences.filter((evidence) => evidence.todoId === card.id && !evidence.stale
    && (evidence.requirementsVersion ?? 0) === (card.state.requirementsVersion ?? 0)
    && (evidence.contentVersion ?? 0) === (card.state.contentVersion ?? 0))
    .sort((a, b) => b.verifiedAt - a.verifiedAt)[0];
  const verifiedRecord = Boolean(latestEvidence && ['test_run', 'ci_build', 'diff_check', 'manual_ack'].includes(latestEvidence.kind));
  const observedIssue = cardSessions.find((item) => {
    if (['waiting_input', 'waiting_approval'].includes(item.runtimeStatus)) return true;
    if (item.runtimeStatus !== 'error') return false;
    const recovered = verifiedRecord && latestEvidence.passed && latestEvidence.verifiedAt > item.updatedAt
      && cardSessions.some((newer) => newer.updatedAt > item.updatedAt && ['idle', 'ended', 'running'].includes(newer.runtimeStatus));
    return !recovered;
  });
  return { latestEvidence, verifiedRecord, observedIssue };
}

export function countWorkAttention(
  ledger: Pick<NativeWorkLedgerSnapshot, 'cards' | 'sessions' | 'actions' | 'evidences'>,
  accountScope: string,
): number {
  const approvals = new Set(ledger.actions.filter((a) => a.state === 'awaiting_approval').map((a) => a.todoId));
  return ledger.cards.filter((card) => {
    if (card.done || card.state.stage === 'done' || card.state.waitState === 'canceled') return false;
    if (approvals.has(card.id) || ['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState)) return true;
    const sessions = ledger.sessions.filter((s) => s.todoId === card.id && (!s.accountScope || s.accountScope === accountScope));
    const { latestEvidence, verifiedRecord, observedIssue } = workCardSignals(card, sessions, ledger.evidences);
    return observedIssue || (verifiedRecord && !latestEvidence.passed);
  }).length;
}

export function resolveQuickStatusFromCard(
  card: NativeWorkCard,
  options: {
    hasLiveRunning?: boolean;
    hasAttention?: boolean;
    isStopped?: boolean;
    group?: string;
    isManualLocked?: boolean;
  } = {},
): WorkQuickStatusKey {
  if (card.done || card.state.stage === 'done' || options.group === 'history') return 'done';
  if (card.state.waitState === 'paused' || options.isStopped || options.group === 'stopped') {
    return 'paused';
  }
  if (options.group && !options.isManualLocked) {
    if (options.group === 'active') return 'in_progress';
    if (options.group === 'results') return 'verifying';
    if (options.group === 'saved') return card.state.stage === 'triage' ? 'triage' : 'ready';
  }
  if (options.hasLiveRunning) return 'in_progress';
  if (card.state.stage === 'in_progress') {
    return options.isManualLocked ? 'in_progress' : 'ready';
  }
  if (card.state.stage === 'verifying') return 'verifying';
  if (card.state.stage === 'triage') return 'triage';
  return 'ready';
}

export interface AnalyzeWorkInspectionLabels {
  needsDecisionTitle: (cardTitle: string) => string;
  needsDecisionAction: string;
  uncommittedTitle: (repoName: string, count: number) => string;
  uncommittedDetail: (branch: string) => string;
  uncommittedOpenCardAction: string;
  uncommittedAskButlerAction: string;
  stalledTitle: (cardTitle: string) => string;
  stalledDetail: (hours: number) => string;
  stalledAction: string;
  readyToCloseTitle: (cardTitle: string) => string;
  readyToCloseDetail: string;
  readyToCloseAction: string;
  untrackedSessionTitle: (sessionTitle: string) => string;
  untrackedSessionDetail: (provider: string) => string;
  untrackedSessionAction: string;
  overdueTodoTitle: (count: number) => string;
  overdueTodoDetail: (sample: string) => string;
  overdueTodoAction: string;
}

const ACTIVE_DIRTY_REPO_WINDOW_MS = 12 * 60 * 60 * 1_000;

function basenameOfPath(raw: string): string {
  const clean = raw.trim().replace(/\\/gu, '/').replace(/\/+$/u, '');
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

export function isInspectionItemDismissed(
  dismissedIds: Record<string, number>,
  item: { id: string; cardId?: string; remoteKey?: string; workspaceRoot?: string; kind: WorkInspectionKind },
): boolean {
  if (dismissedIds[item.id]) return true;
  if (item.remoteKey && dismissedIds[`remote:${item.remoteKey}`]) return true;
  if (item.cardId && dismissedIds[`card:${item.cardId}:${item.kind}`]) return true;
  if (item.workspaceRoot) {
    const normRoot = item.workspaceRoot.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
    if (dismissedIds[`repo:${normRoot}:${item.kind}`]) return true;
  }
  return false;
}

export function analyzeWorkInspection(input: {
  cards: NativeWorkCard[];
  sessions: NativeWorkSessionRecord[];
  evidences: NativeWorkEvidence[];
  actions: NativeDispatchActionRecord[];
  todos: Todo[];
  gitBriefs: Record<string, WorkspaceGitBrief>;
  dismissedIds: Record<string, number>;
  todayKey: string;
  now?: number;
  maxItems?: number;
  labels: AnalyzeWorkInspectionLabels;
}): WorkInspectionItem[] {
  const now = input.now ?? Date.now();
  const maxItems = input.maxItems ?? 4;
  const items: WorkInspectionItem[] = [];

  const openCards = input.cards.filter(
    (c) => !c.done && c.state.stage !== 'done' && c.state.waitState !== 'canceled',
  );

  // 1. Blocked / waiting decision cards (hard human-in-the-loop waits only)
  for (const card of openCards) {
    const pendingAction = input.actions.find(
      (a) => a.todoId === card.id && a.state === 'awaiting_approval',
    );
    const waitingSession = input.sessions.find(
      (s) =>
        s.todoId === card.id &&
        (s.runtimeStatus === 'waiting_approval' || s.runtimeStatus === 'waiting_input'),
    );
    const needsDecision =
      ['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState) ||
      Boolean(pendingAction) ||
      Boolean(waitingSession);
    if (!needsDecision) continue;
    const id = `decision:${card.id}`;
    const candidate: WorkInspectionItem = {
      id,
      kind: 'needs_decision',
      severity: 'high',
      title: input.labels.needsDecisionTitle(card.title),
      detail:
        extractConciseSentences(card.state.waitReason || card.state.nextStep, {
          maxSentences: 1,
          maxChars: 72,
        }) || card.title,
      actionLabel: input.labels.needsDecisionAction,
      primaryAction: 'open_card',
      cardId: card.id,
    };
    if (isInspectionItemDismissed(input.dismissedIds, candidate)) continue;
    items.push(candidate);
    if (items.length >= maxItems) return items;
  }

  // 2. Uncommitted git changes ONLY in recently active non-worktree workspaces (never nag old worktrees!)
  for (const brief of Object.values(input.gitBriefs)) {
    if (brief.dirtyCount <= 0) continue;
    const normRoot = brief.workspaceRoot.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
    const repoSessions = input.sessions.filter(
      (s) => s.workspaceRoot.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase() === normRoot,
    );
    if (repoSessions.some((s) => s.runtimeStatus === 'running')) continue;
    const matchedCard = openCards.find((card) =>
      repoSessions.some((s) => s.todoId === card.id),
    );
    if (brief.isWorktree && !matchedCard) continue;
    const latestTouch = Math.max(
      matchedCard?.updatedAt ?? 0,
      ...repoSessions.map((s) => s.updatedAt || 0),
    );
    if (latestTouch > 0 && now - latestTouch > ACTIVE_DIRTY_REPO_WINDOW_MS) continue;

    const repoName = basenameOfPath(brief.workspaceRoot);
    const candidate: WorkInspectionItem = {
      id: `git-dirty:${normRoot}`,
      kind: 'uncommitted_changes',
      severity: 'medium',
      title: input.labels.uncommittedTitle(repoName, brief.dirtyCount),
      detail: input.labels.uncommittedDetail(brief.branch || 'HEAD'),
      actionLabel: matchedCard
        ? input.labels.uncommittedOpenCardAction
        : input.labels.uncommittedAskButlerAction,
      primaryAction: matchedCard ? 'open_card' : 'ask_butler_commit',
      cardId: matchedCard?.id,
      workspaceRoot: brief.workspaceRoot,
    };
    if (isInspectionItemDismissed(input.dismissedIds, candidate)) continue;
    items.push(candidate);
    if (items.length >= maxItems) return items;
  }

  // 3. Verifying cards with passed evidence ready to mark done
  for (const card of openCards) {
    if (card.state.stage !== 'verifying' || card.state.waitState !== 'none') continue;
    const passedEv = input.evidences.find(
      (ev) =>
        ev.todoId === card.id &&
        ev.passed &&
        !ev.stale &&
        (ev.requirementsVersion ?? 0) === (card.state.requirementsVersion ?? 0) &&
        (ev.contentVersion ?? 0) === (card.state.contentVersion ?? 0) &&
        ['test_run', 'ci_build', 'diff_check', 'manual_ack'].includes(ev.kind),
    );
    if (!passedEv) continue;
    const candidate: WorkInspectionItem = {
      id: `ready-close:${card.id}`,
      kind: 'ready_to_close',
      severity: 'info',
      title: input.labels.readyToCloseTitle(card.title),
      detail:
        extractConciseSentences(passedEv.summary || passedEv.title, {
          maxSentences: 1,
          maxChars: 72,
        }) || input.labels.readyToCloseDetail,
      actionLabel: input.labels.readyToCloseAction,
      primaryAction: 'mark_done',
      cardId: card.id,
    };
    if (isInspectionItemDismissed(input.dismissedIds, candidate)) continue;
    items.push(candidate);
    if (items.length >= maxItems) return items;
  }

  // 4. Recent overdue personal todos (ignore ancient forgotten items > 14 days old unless recent)
  const overdueTodos = input.todos.filter(
    (todo) =>
      !todo.done &&
      Boolean(todo.due && todo.due < input.todayKey) &&
      now - (todo.createdAt || now) <= 14 * 24 * 3_600_000,
  );
  if (overdueTodos.length > 0) {
    const sample = overdueTodos[0].note || overdueTodos[0].title || overdueTodos[0].excerpt || '';
    const candidate: WorkInspectionItem = {
      id: `overdue-todos:${overdueTodos[0].id}`,
      kind: 'untracked_activity',
      severity: 'medium',
      title: input.labels.overdueTodoTitle(overdueTodos.length),
      detail: input.labels.overdueTodoDetail(
        extractConciseSentences(sample, { maxSentences: 1, maxChars: 56 }) || sample.slice(0, 56),
      ),
      actionLabel: input.labels.overdueTodoAction,
      primaryAction: 'open_todos',
      todoId: overdueTodos[0].id,
    };
    if (!isInspectionItemDismissed(input.dismissedIds, candidate)) {
      items.push(candidate);
    }
  }

  return items.slice(0, maxItems);
}
