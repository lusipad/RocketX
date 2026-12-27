/**
 * Live Work Run Executor — bridges RocketX's Multica-style unified Work Timeline
 * (`work_runs` + `work_run_events` + `work_comments`) to the real Pi / Codex / ACP engines.
 *
 * M0-3 Capabilities:
 * - Per-card serial queue & `(todoId, agentId)` Coalesce merging (`WorkRunCoordinatorQueue`)
 * - Guardrail enforcement (`readonly`, `paused/canceled`, `maxAutoTurns`, `consecutiveFailures`)
 * - Real `AbortController` cancellation (`cancelWorkCardRun`) + retry (`retryWorkCardRun`) + orphan reconciliation
 * - Live streaming `work_run_events` + real `tokenCount` / `cacheHitPct` persistence
 * - Real `threadId` persistence to `work_sessions` + `FreshFallbackPrompt` on thread reset
 * - Real ACP assistant reply extraction from `useAcpAgents` session messages
 * - Real live Steer targeting `codexAutomation.steerAutomationTurn` (`sharedController`) + GUI/ACP fallback
 * - Optional isolated Worktree (`isolatedGitMetadata: true`) for Windows/Linux Codex sandboxes
 * - Structured `<rocketx_question>` & `<rocketx_resolution>` (`auto_close`) handling
 * - SQLite-backed dual-mode Squad handoffs (`leader` / `direct`) with failure escalation
 */

import {
  runCodexAutomation,
  steerAutomationTurn,
  type CodexAutomationStreamEvent,
  type CodexAutomationUsage,
} from './codexAutomation';
import { applyTurnContextDelta } from './partnerTurn';
import { spawnCardWorkerInWorktree, steerAcpSessionForCard } from './superAgentBridge';
import { registerWorkRunDispatchAdapter } from './workRunDispatchBridge';
import { isTauri } from '../lib/http';
import { isNativeHostWork, nativeHostControlReason } from '../lib/nativeWorkOwnership';
import {
  evaluateSquadHandoff,
  loadSquads,
  type SquadDefinition,
  type SquadHandoffRecord,
} from '../lib/squads';
import {
  buildFreshFallbackPrompt,
  computeCacheHitPct,
  mergeCoalescedInstructions,
  WorkRunCoordinatorQueue,
} from '../lib/workRunQueue';
import {
  renderAgentQuestionMarkdown,
  type TriggerCandidateAgent,
} from '../lib/workTriggers';
import {
  prepareNativeWorktree,
  type AgentQuestionPayload,
  type NativeWorkCard,
  type NativeWorkRunRecord,
  type WorkRunStatus,
  type WorkRunTriggerSource,
} from '../platform/desktopCommands';
import { useAcpAgents } from '../stores/acpAgents';
import { useBotProfiles } from '../stores/botProfiles';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkProjects } from '../stores/workProjects';

export interface WorkRunExecutorDrivers {
  isDesktop: () => boolean;
  resolveWorkspaceRoot: (card: NativeWorkCard) => string;
  prepareIsolatedWorktree?: (input: {
    repoRoot: string;
    branchName: string;
    slug: string;
  }) => Promise<{ worktreePath: string; branch: string }>;
  runPiCodex: (input: {
    workspaceRoot: string;
    prompt: string;
    freshFallbackPrompt?: string;
    name: string;
    model?: string;
    targetThreadId?: string;
    signal?: AbortSignal;
    idleTimeoutMs?: number;
    onEvent?: (event: CodexAutomationStreamEvent) => void;
  }) => Promise<{
    text: string;
    threadId?: string;
    usage?: CodexAutomationUsage;
    sessionReset?: boolean;
  }>;
  steerPiCodex: (input: {
    workspaceRoot: string;
    threadId: string;
    prompt: string;
    name: string;
    signal?: AbortSignal;
  }) => Promise<{ text?: string; threadId?: string; usage?: CodexAutomationUsage }>;
  runAcp: (input: {
    todoId: string;
    instruction: string;
    acpAgentId?: string;
    workspaceRoot: string;
  }) => Promise<{ text?: string; sessionId?: string }>;
  steerAcp: (input: {
    todoId: string;
    instruction: string;
    acpAgentId?: string;
  }) => Promise<{ text?: string; sessionId?: string }>;
}

export interface DispatchWorkCardRunInput {
  card: NativeWorkCard;
  agentId: string;
  agentName: string;
  runtimeLabel?: string;
  triggerSource: WorkRunTriggerSource;
  instruction: string;
  reason?: string;
  initiatorName?: string;
  steer?: boolean;
  squadId?: string | null;
  gitBranch?: string | null;
  commentId?: string | null;
  isolateWorktree?: boolean;
  idleTimeoutMs?: number;
  /** Internal recursion depth guard for automatic squad handoffs. */
  handoffDepth?: number;
}

export interface DispatchWorkCardRunResult {
  run: NativeWorkRunRecord;
  status: WorkRunStatus;
  replyText?: string;
  autoClosed?: boolean;
  coalesced?: boolean;
  handoffTargetBotId?: string | null;
  escalatedToLeader?: boolean;
}

export interface AgentWorkResolution {
  action: 'auto_close';
  reason: string;
}

const MAX_AUTO_HANDOFF_DEPTH = 3;
const squadHandoffHistory: SquadHandoffRecord[] = [];
const runQueue = new WorkRunCoordinatorQueue<DispatchWorkCardRunInput>();
const activeRunControllers = new Map<string, AbortController>();
const lastRunInputById = new Map<string, DispatchWorkCardRunInput>();

function resolveDefaultWorkspaceRoot(card: NativeWorkCard): string {
  const ledger = useWorkLedger.getState();
  const sessionRoot = ledger.sessions.find(
    (s) => s.todoId === card.id && s.workspaceRoot?.trim(),
  )?.workspaceRoot;
  if (sessionRoot?.trim()) return sessionRoot.trim();

  const projectKey = (card.state.projectKey || card.adoProject || '').trim().toLowerCase();
  if (projectKey) {
    const matchedProject = useWorkProjects
      .getState()
      .projects.find((p) => p.projectKey.trim().toLowerCase() === projectKey);
    if (matchedProject?.localDir?.trim()) {
      return matchedProject.localDir.trim();
    }
  }

  const linkRoot = ledger.links.find(
    (l) => l.todoId === card.id && l.repo?.trim(),
  )?.repo;
  if (linkRoot?.trim()) return linkRoot.trim();

  const codex = useCodexWorkspace.getState();
  return (
    codex.workspaceRoot?.trim()
    || codex.defaultWorkspaceRoot?.trim()
    || codex.butlerWorkspaceRoot?.trim()
    || ''
  );
}

function extractLatestAcpAssistantReply(todoId: string, nativeSessionId?: string | null): string {
  const sessions = Object.values(useAcpAgents.getState().sessions);
  const matched = sessions.find(
    (s) =>
      (nativeSessionId && (s.nativeSessionId === nativeSessionId || s.acpSessionId === nativeSessionId))
      || s.linkedTodoId === todoId,
  );
  if (!matched) return '';
  for (let idx = matched.messages.length - 1; idx >= 0; idx -= 1) {
    const msg = matched.messages[idx];
    if (msg.role === 'assistant' && msg.text.trim()) {
      return msg.text.trim();
    }
  }
  return '';
}

const defaultDrivers: WorkRunExecutorDrivers = {
  isDesktop: () => isTauri,
  resolveWorkspaceRoot: resolveDefaultWorkspaceRoot,
  prepareIsolatedWorktree: async ({ repoRoot, branchName, slug }) => {
    const info = await prepareNativeWorktree({
      repoRoot,
      branchName,
      slug,
      isolatedGitMetadata: true,
    });
    return { worktreePath: info.worktreePath, branch: info.branch };
  },
  runPiCodex: async ({
    workspaceRoot,
    prompt,
    freshFallbackPrompt,
    name,
    model,
    targetThreadId,
    signal,
    idleTimeoutMs,
    onEvent,
  }) => {
    const res = await runCodexAutomation({
      workspaceRoot,
      text: prompt,
      name,
      ...(freshFallbackPrompt ? { freshFallbackText: freshFallbackPrompt } : {}),
      ...(model ? { model } : {}),
      ...(targetThreadId ? { targetThreadId } : {}),
      ...(signal ? { signal } : {}),
      ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
      ...(onEvent ? { onEvent } : {}),
    });
    return {
      text: res.text,
      threadId: res.threadId,
      usage: res.usage,
      sessionReset: res.sessionReset,
    };
  },
  steerPiCodex: async ({ workspaceRoot, threadId, prompt, name, signal }) => {
    // 1. Prefer live Steer directly into `codexAutomation`'s sharedController active turn!
    const steeredAutomation = await steerAutomationTurn(threadId, prompt).catch(() => false);
    if (steeredAutomation) {
      return { text: '', threadId };
    }
    // 2. Fallback to active GUI Codex workspace thread if running there.
    const ws = useCodexWorkspace.getState();
    const threadState = ws.threadStates[threadId];
    if (threadState && threadState.status === 'running') {
      await ws.send(prompt, [], 'steer', {
        threadId,
        workspaceRoot,
        scope: ws.scope,
      });
      return { text: '', threadId };
    }
    // 3. Otherwise send as a follow-up turn on the same thread.
    const res = await runCodexAutomation({
      workspaceRoot,
      text: prompt,
      name,
      targetThreadId: threadId,
      ...(signal ? { signal } : {}),
    });
    return { text: res.text, threadId: res.threadId, usage: res.usage };
  },
  runAcp: async ({ todoId, instruction, acpAgentId, workspaceRoot }) => {
    const result = await spawnCardWorkerInWorktree({
      todoId,
      instruction,
      isolateWorktree: false,
      runtime: 'acp',
      acpAgentId,
      repoRootOverride: workspaceRoot,
    });
    if (!result.ok) {
      throw new Error(result.error || 'ACP 派发失败');
    }
    const sessionId = result.session?.nativeSessionId ?? undefined;
    const text = extractLatestAcpAssistantReply(todoId, sessionId);
    return { text, sessionId };
  },
  steerAcp: async ({ todoId, instruction, acpAgentId }) => {
    const result = await steerAcpSessionForCard(todoId, instruction, acpAgentId);
    if (!result.ok) {
      throw new Error(result.error || 'ACP Steer 失败');
    }
    const sessionId = result.session?.nativeSessionId ?? undefined;
    const text = extractLatestAcpAssistantReply(todoId, sessionId);
    return { text, sessionId };
  },
};

let activeDrivers: WorkRunExecutorDrivers = { ...defaultDrivers };

export function setWorkRunExecutorDriversForTests(
  overrides: Partial<WorkRunExecutorDrivers>,
): () => void {
  const prev = activeDrivers;
  activeDrivers = { ...activeDrivers, ...overrides };
  return () => {
    activeDrivers = prev;
  };
}

export function resetSquadHandoffHistoryForTests(): void {
  squadHandoffHistory.length = 0;
  runQueue.clearForTests();
  activeRunControllers.clear();
  lastRunInputById.clear();
}

export function getSquadHandoffHistory(): readonly SquadHandoffRecord[] {
  return squadHandoffHistory;
}

export async function cancelWorkCardRun(runId: string): Promise<NativeWorkRunRecord | null> {
  const controller = activeRunControllers.get(runId);
  if (controller) {
    controller.abort(new Error('用户已手动中止执行'));
    activeRunControllers.delete(runId);
  }
  try {
    return await useWorkLedger.getState().requestRunCancel(runId);
  } catch {
    return null;
  }
}

export async function retryWorkCardRun(runId: string): Promise<DispatchWorkCardRunResult | null> {
  const ledger = useWorkLedger.getState();
  const cached = lastRunInputById.get(runId);
  if (cached) {
    const latestCard = ledger.cards.find((c) => c.id === cached.card.id) ?? cached.card;
    return dispatchWorkCardRun({
      ...cached,
      card: latestCard,
      triggerSource: 'manual',
      reason: '手动重试执行',
    });
  }
  const existingRun = ledger.runs.find((r) => r.id === runId);
  if (!existingRun) return null;
  const card = ledger.cards.find((c) => c.id === existingRun.todoId);
  if (!card) return null;
  return dispatchWorkCardRun({
    card,
    agentId: existingRun.agentId,
    agentName: existingRun.agentName,
    runtimeLabel: existingRun.runtimeLabel ?? undefined,
    triggerSource: 'manual',
    instruction: card.state.nextStep?.trim() || card.state.goal?.trim() || card.title,
    reason: '手动重试执行',
  });
}

export async function reconcileOrphanWorkRuns(
  maxStaleMs?: number | null,
): Promise<NativeWorkRunRecord[]> {
  return useWorkLedger.getState().reconcileOrphanRuns(maxStaleMs);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts explicit `@slug` / `@name` mentions from an agent reply (skipping code fences).
 */
export function findMentionedBotIds(
  text: string,
  agents: readonly Pick<TriggerCandidateAgent, 'id' | 'slug' | 'name'>[],
): string[] {
  const stripped = text.replace(/```[\s\S]*?```/g, ' ');
  const found: string[] = [];
  for (const agent of agents) {
    const slugPattern = agent.slug
      ? new RegExp(`(^|[\\s(（])@${escapeRegExp(agent.slug)}(?=$|[\\s,，。.:：)）])`, 'iu')
      : null;
    const namePattern = agent.name
      ? new RegExp(`(^|[\\s(（])@${escapeRegExp(agent.name)}(?=$|[\\s,，。.:：)）])`, 'iu')
      : null;
    if ((slugPattern && slugPattern.test(stripped)) || (namePattern && namePattern.test(stripped))) {
      if (!found.includes(agent.id)) found.push(agent.id);
    }
  }
  return found;
}

/**
 * Extracts a provider-agnostic `<rocketx_question>{...}</rocketx_question>` (or fenced
 * ` ```rocketx_question ` block) from an agent reply so the timeline renders interactive cards.
 */
export function extractAgentQuestionFromReply(replyText: string): {
  cleanText: string;
  question: AgentQuestionPayload | null;
} {
  const tagMatch = replyText.match(/<rocketx_question>\s*([\s\S]*?)\s*<\/rocketx_question>/iu);
  const fenceMatch = !tagMatch
    ? replyText.match(/```rocketx_question\s*\r?\n([\s\S]*?)\r?\n```/iu)
    : null;
  const match = tagMatch ?? fenceMatch;
  if (!match?.[1]) {
    return { cleanText: replyText.trim(), question: null };
  }
  try {
    const parsed = JSON.parse(match[1]) as Partial<AgentQuestionPayload>;
    if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
      return { cleanText: replyText.trim(), question: null };
    }
    const validQuestions = parsed.questions.filter(
      (q) =>
        q
        && typeof q.id === 'string'
        && typeof q.title === 'string'
        && Array.isArray(q.options)
        && q.options.length > 0,
    );
    if (validQuestions.length === 0) {
      return { cleanText: replyText.trim(), question: null };
    }
    const payload: AgentQuestionPayload = {
      ...(typeof parsed.text === 'string' && parsed.text.trim() ? { text: parsed.text.trim() } : {}),
      questions: validQuestions,
    };
    const stripped = replyText.replace(match[0], '').trim();
    return {
      cleanText: stripped || renderAgentQuestionMarkdown(payload),
      question: payload,
    };
  } catch {
    return { cleanText: replyText.trim(), question: null };
  }
}

/**
 * Extracts a structured `<rocketx_resolution>{"action":"auto_close","reason":"..."}</rocketx_resolution>`
 * directive when an agent verifies a task is already fixed on main / redundant / obsolete.
 */
export function extractWorkResolutionFromReply(replyText: string): {
  cleanText: string;
  resolution: AgentWorkResolution | null;
} {
  const tagMatch = replyText.match(/<rocketx_resolution>\s*([\s\S]*?)\s*<\/rocketx_resolution>/iu);
  const fenceMatch = !tagMatch
    ? replyText.match(/```rocketx_resolution\s*\r?\n([\s\S]*?)\r?\n```/iu)
    : null;
  const match = tagMatch ?? fenceMatch;
  if (!match?.[1]) {
    return { cleanText: replyText.trim(), resolution: null };
  }
  try {
    const parsed = JSON.parse(match[1]) as Partial<AgentWorkResolution>;
    if (parsed.action !== 'auto_close') {
      return { cleanText: replyText.trim(), resolution: null };
    }
    const reason = typeof parsed.reason === 'string' && parsed.reason.trim()
      ? parsed.reason.trim()
      : '已验证无需继续处理，自动归档';
    const stripped = replyText.replace(match[0], '').trim();
    return {
      cleanText: stripped || `已自动归档：${reason}`,
      resolution: { action: 'auto_close', reason },
    };
  } catch {
    return { cleanText: replyText.trim(), resolution: null };
  }
}

export function buildWorkRunInstruction(params: {
  card: NativeWorkCard;
  instruction: string;
  reason?: string;
  steer?: boolean;
}): string {
  const { card, instruction, reason, steer } = params;
  if (steer) {
    return `[实时纠偏 Steer · 任务「${card.title}」]\n${instruction.trim()}`;
  }
  const lines: string[] = [
    `任务：${card.title}`,
  ];
  if (reason?.trim()) lines.push(`触发原因：${reason.trim()}`);
  if (card.state.goal?.trim() && card.state.goal.trim() !== card.title.trim()) {
    lines.push(`目标：${card.state.goal.trim()}`);
  }
  if (card.state.acceptance.length > 0) {
    lines.push(`验收标准：\n${card.state.acceptance.map((a) => `- ${a}`).join('\n')}`);
  }
  if (card.state.boundaries.length > 0) {
    lines.push(`边界约束：\n${card.state.boundaries.map((b) => `- ${b}`).join('\n')}`);
  }
  if (card.state.autonomyMode !== 'readonly') {
    lines.push(
      '自主收尾准则：在独立隔离分支/工作树（非 main/master）完成修改并通过本地验证后，可直接提交并推送隔离分支、创建或更新 Draft PR / 触发 CI，不要停下询问是否建分支；仅在合并主分支、发布生产环境或需求存在实质分歧时，使用 <rocketx_question>{...}</rocketx_question> 提供 2–3 个可直接点击的决策选项。若核实缺陷已在主线修复或本卡已冗余，请输出 <rocketx_resolution>{"action":"auto_close","reason":"简述依据"}</rocketx_resolution> 自动归档。',
    );
  }
  lines.push('', `本次指令：${instruction.trim()}`);
  return lines.join('\n');
}

function conciseSummaryFromReply(replyText: string, fallback: string): string {
  const firstLine = replyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('```'));
  if (!firstLine) return fallback;
  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine;
}

function resolveSquadsFromLedgerOrStorage(scope: string): SquadDefinition[] {
  const ledgerSquads = useWorkLedger.getState().squads;
  if (ledgerSquads.length > 0) {
    return ledgerSquads.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      mode: s.mode,
      leaderBotId: s.leaderBotId,
      memberBotIds: s.memberBotIds,
      workflowStage: s.workflowStage,
    }));
  }
  return loadSquads(scope);
}

function resolveSquadForAgent(
  scope: string,
  agentId: string,
  preferredSquadId?: string | null,
): SquadDefinition | null {
  const squads = resolveSquadsFromLedgerOrStorage(scope);
  if (preferredSquadId) {
    const exact = squads.find((sq) => sq.id === preferredSquadId);
    if (exact) return exact;
  }
  return (
    squads.find((sq) => sq.leaderBotId === agentId || sq.memberBotIds.includes(agentId)) ?? null
  );
}

function mergedHandoffHistory(todoId: string): SquadHandoffRecord[] {
  const persisted = useWorkLedger
    .getState()
    .squadHandoffs.filter((h) => h.todoId === todoId)
    .map<SquadHandoffRecord>((h) => ({
      issueId: h.todoId,
      squadId: h.squadId,
      fromBotId: h.fromBotId,
      toBotId: h.toBotId,
      reason: (h.reason as SquadHandoffRecord['reason']) || 'mention',
      timestamp: h.createdAt,
    }));
  const seen = new Set(persisted.map((h) => `${h.squadId}:${h.fromBotId}:${h.toBotId}:${h.timestamp}`));
  const combined = [...persisted];
  for (const item of squadHandoffHistory) {
    if (item.issueId !== todoId) continue;
    const key = `${item.squadId}:${item.fromBotId}:${item.toBotId}:${item.timestamp}`;
    if (!seen.has(key)) combined.push(item);
  }
  return combined;
}

/**
 * Dispatches a real Pi / Codex / ACP execution run for a Work Card with per-card
 * serialization, `(todoId, agentId)` coalescing, guardrails, streaming events,
 * token/cache writeback, cancel/watchdog, and automatic Squad handoffs.
 */
export async function dispatchWorkCardRun(
  input: DispatchWorkCardRunInput,
): Promise<DispatchWorkCardRunResult> {
  // Live Steer bypasses the per-card wait queue so it injects directly into the active turn.
  // Recursive squad handoffs (handoffDepth > 0) run inside the parent turn's slot.
  if (input.steer || (input.handoffDepth ?? 0) > 0) {
    return executeWorkCardRunNow(input);
  }

  const slot = runQueue.acquireOrEnqueue({
    todoId: input.card.id,
    agentId: input.agentId,
    commentId: input.commentId ?? null,
    instruction: input.instruction,
    reason: input.reason,
    payload: input,
    enqueuedAt: Date.now(),
  });

  if (slot.status === 'coalesced' || slot.status === 'queued') {
    const ledger = useWorkLedger.getState();
    const existingQueued = [...ledger.runs]
      .reverse()
      .find(
        (r) =>
          r.todoId === input.card.id
          && r.agentId === input.agentId
          && r.status === 'queued',
      );
    if (existingQueued) {
      const updated = await ledger.updateRun(existingQueued.id, {
        summary: `已合并 ${slot.batch.coalescedCount} 条排队指令，等待当前执行结束后自动接续`,
        coalescedCommentIds: slot.batch.commentIds,
      });
      return { run: updated, status: 'queued', coalesced: true };
    }
    const queuedRun = await ledger.createRun({
      todoId: input.card.id,
      agentId: input.agentId,
      agentName: input.agentName,
      runtimeLabel: input.runtimeLabel ?? null,
      triggerSource: input.triggerSource,
      status: 'queued',
      summary: '当前卡片正在执行中，已排队等待本轮完成后自动接续',
      steps: ['已进入单卡串行队列（防止并发冲突）'],
      coalescedCommentIds: slot.batch.commentIds,
    });
    return { run: queuedRun, status: 'queued', coalesced: slot.status === 'coalesced' };
  }

  try {
    return await executeWorkCardRunNow(input);
  } finally {
    const nextBatch = runQueue.releaseAndPopNext(input.card.id);
    if (nextBatch) {
      const latestCard =
        useWorkLedger.getState().cards.find((c) => c.id === input.card.id)
        ?? nextBatch.primary.payload.card;
      const mergedInstruction = mergeCoalescedInstructions(nextBatch.instructions);
      // Drain queued/coalesced follow-up asynchronously inside the retained card lock.
      void drainNextQueuedBatch({
        ...nextBatch.primary.payload,
        card: latestCard,
        instruction: mergedInstruction,
        reason:
          nextBatch.coalescedCount > 1
            ? `合并 ${nextBatch.coalescedCount} 条连续指令接续执行`
            : nextBatch.primary.payload.reason,
      });
    }
  }
}

async function drainNextQueuedBatch(input: DispatchWorkCardRunInput): Promise<void> {
  try {
    // Mark any placeholder queued run as superseded before running the merged execution.
    const queued = useWorkLedger
      .getState()
      .runs.filter(
        (r) => r.todoId === input.card.id && r.agentId === input.agentId && r.status === 'queued',
      );
    for (const q of queued) {
      await useWorkLedger
        .getState()
        .updateRun(q.id, { status: 'canceled', summary: '已合并入下一轮执行', endedAt: Date.now() })
        .catch(() => undefined);
    }
    await executeWorkCardRunNow(input);
  } finally {
    const nextBatch = runQueue.releaseAndPopNext(input.card.id);
    if (nextBatch) {
      const latestCard =
        useWorkLedger.getState().cards.find((c) => c.id === input.card.id)
        ?? nextBatch.primary.payload.card;
      void drainNextQueuedBatch({
        ...nextBatch.primary.payload,
        card: latestCard,
        instruction: mergeCoalescedInstructions(nextBatch.instructions),
      });
    }
  }
}

async function executeWorkCardRunNow(
  input: DispatchWorkCardRunInput,
): Promise<DispatchWorkCardRunResult> {
  const {
    card,
    agentId,
    agentName,
    triggerSource,
    instruction,
    reason,
    initiatorName,
    steer = false,
    squadId = null,
    gitBranch = null,
    isolateWorktree = false,
    idleTimeoutMs,
    handoffDepth = 0,
  } = input;

  const ledger = useWorkLedger.getState();
  const bots = useBotProfiles.getState().bots;
  const bot = bots.find((b) => b.id === agentId);
  const resolvedRuntimeLabel =
    input.runtimeLabel
    || (bot?.engineKind === 'acp' ? `ACP · ${bot.engineAgentId || 'auto'}` : 'Pi 内置');

  // Guardrail checks (aligning timeline execution with workSupervisor safety invariants).
  const isAutomaticTrigger = triggerSource !== 'manual' && !steer;
  if (card.state.autonomyMode === 'readonly' && !steer) {
    const blocked = await ledger.createRun({
      todoId: card.id,
      agentId,
      agentName,
      runtimeLabel: resolvedRuntimeLabel,
      triggerSource,
      status: 'blocked',
      summary: '当前卡片处于只读模式（readonly），已拦截写入型自动派发',
      steps: ['护栏拦截：请将自主档位调整为「需确认」或「自主推进」后重试'],
    });
    return { run: blocked, status: 'blocked' };
  }
  if (isAutomaticTrigger && (card.state.waitState === 'paused' || card.state.waitState === 'canceled')) {
    const blocked = await ledger.createRun({
      todoId: card.id,
      agentId,
      agentName,
      runtimeLabel: resolvedRuntimeLabel,
      triggerSource,
      status: 'blocked',
      summary: '当前卡片已暂停或归档，已跳过自动唤醒',
      steps: ['护栏拦截：仅允许手动重新启动'],
    });
    return { run: blocked, status: 'blocked' };
  }
  if (
    isAutomaticTrigger
    && typeof card.state.maxAutoTurns === 'number'
    && card.state.maxAutoTurns > 0
    && (card.state.autoTurnsUsed ?? 0) >= card.state.maxAutoTurns
  ) {
    const blocked = await ledger.createRun({
      todoId: card.id,
      agentId,
      agentName,
      runtimeLabel: resolvedRuntimeLabel,
      triggerSource,
      status: 'blocked',
      summary: `已达到单卡自动推进轮次上限（${card.state.autoTurnsUsed}/${card.state.maxAutoTurns}），请人工确认后手动继续`,
      steps: ['轮次预算门禁已触发'],
    });
    return { run: blocked, status: 'blocked' };
  }

  const initialSteps: string[] = [
    steer ? '准备实时纠偏 Steer 注入' : '对齐差量上下文（保护 Prompt Cache）',
  ];

  const baseWorkspaceRoot = activeDrivers.resolveWorkspaceRoot(card);
  const existingPiSession = ledger.sessions.find(
    (s) => s.todoId === card.id && s.runtime === 'pi' && s.nativeSessionId,
  );
  const existingAcpSession = ledger.sessions.find(
    (s) => s.todoId === card.id && s.runtime === 'acp',
  );
  const hasNativeHostLock = isNativeHostWork(card.id, ledger.sessions);
  const useAcpEngine =
    !hasNativeHostLock && (bot?.engineKind === 'acp' || (steer && Boolean(existingAcpSession)));

  let effectiveWorkDir = baseWorkspaceRoot;
  let effectiveBranch = gitBranch;

  const run = await ledger.createRun({
    todoId: card.id,
    agentId,
    agentName,
    runtimeLabel: resolvedRuntimeLabel,
    triggerSource,
    status: 'running',
    summary: steer
      ? `正在实时纠偏：${instruction.slice(0, 100)}`
      : `${reason || '执行任务'}：${instruction.slice(0, 100)}`,
    steps: initialSteps,
    workDir: effectiveWorkDir || null,
    branchName: effectiveBranch,
  });

  lastRunInputById.set(run.id, input);
  const abortController = new AbortController();
  activeRunControllers.set(run.id, abortController);

  let eventSeq = 0;
  const liveSteps = [...initialSteps];
  let lastStepFlushAt = 0;
  const recordStreamEvent = (ev: CodexAutomationStreamEvent) => {
    eventSeq += 1;
    const seq = eventSeq;
    void useWorkLedger
      .getState()
      .appendRunEvent({
        runId: run.id,
        seq,
        eventType: ev.eventType,
        toolName: ev.toolName ?? null,
        title: ev.title ?? null,
        inputJson: ev.inputJson ?? null,
        outputText: ev.outputText ?? null,
      })
      .catch(() => undefined);

    if (ev.title && (ev.eventType === 'tool_call' || ev.eventType === 'tool_result' || ev.eventType === 'thinking')) {
      liveSteps.push(ev.title);
      if (liveSteps.length > 24) liveSteps.splice(2, liveSteps.length - 24);
      const now = Date.now();
      if (now - lastStepFlushAt >= 300) {
        lastStepFlushAt = now;
        void useWorkLedger
          .getState()
          .updateRun(run.id, { steps: [...liveSteps], heartbeatAt: now })
          .catch(() => undefined);
      }
    }
  };

  if (!effectiveWorkDir && (!useAcpEngine || !steer)) {
    activeRunControllers.delete(run.id);
    const blockedSummary = activeDrivers.isDesktop()
      ? '尚未绑定本地工作目录，请先在工作台选择仓库后重试'
      : '当前为 Web 预览模式，需要桌面端本地工作区才能启动真实 Agent 进程';
    const updated = await useWorkLedger.getState().updateRun(run.id, {
      status: 'blocked',
      summary: blockedSummary,
      steps: [...liveSteps, blockedSummary],
      endedAt: Date.now(),
      errorCode: 'no_workspace',
    });
    return { run: updated, status: 'blocked' };
  }

  // Optional isolated Worktree with self-contained `.git` metadata (fixes Windows Codex #6449).
  if (
    isolateWorktree
    && !steer
    && activeDrivers.isDesktop()
    && activeDrivers.prepareIsolatedWorktree
    && effectiveWorkDir
  ) {
    try {
      const slug = `card-${card.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'work'}`;
      const branchName = effectiveBranch || `ai/${slug}`;
      const wt = await activeDrivers.prepareIsolatedWorktree({
        repoRoot: effectiveWorkDir,
        branchName,
        slug,
      });
      effectiveWorkDir = wt.worktreePath;
      effectiveBranch = wt.branch;
      liveSteps.push(`已就绪隔离工作树（${wt.branch}）`);
    } catch {
      // Non-git workspace: fall back cleanly to the bound directory.
    }
  }

  const basePrompt = buildWorkRunInstruction({ card, instruction, reason, steer });
  const sessionKey = `work:${card.id}:${agentId}`;
  const finalPrompt = applyTurnContextDelta(sessionKey, basePrompt, {
    initiatorName: initiatorName || null,
    worktreeBranch: effectiveBranch,
    workCardId: card.id,
    workCardStage: card.state.stage,
  });
  const recentComments = useWorkLedger
    .getState()
    .comments.filter((c) => c.todoId === card.id)
    .slice(-4)
    .map((c) => ({ authorName: c.authorName, body: c.body }));
  const freshFallbackPrompt = buildFreshFallbackPrompt({
    cardTitle: card.title,
    goal: card.state.goal,
    recentComments,
    turnPrompt: basePrompt,
  });

  const dispatchStep = hasNativeHostLock
    ? '已绕开旧会话归属锁，自动切至隔离运行通道继续执行'
    : useAcpEngine
      ? steer
        ? `通过 ACP Steer 注入实时指令（${bot?.engineAgentId || 'auto'}）`
        : `派发 ACP 运行时（${bot?.engineAgentId || 'auto'}）`
      : steer
        ? '通过 Pi / Codex Steer 注入实时指令'
        : `派发 Pi / Codex 自动化引擎（${bot?.modelOverride || '默认模型'}）`;

  liveSteps.push(dispatchStep);
  await useWorkLedger.getState().updateRun(run.id, {
    steps: [...liveSteps],
    workDir: effectiveWorkDir || null,
    branchName: effectiveBranch,
  });

  try {
    let replyText = '';
    let resolvedThreadId: string | undefined;
    let resolvedUsage: CodexAutomationUsage | undefined;

    if (useAcpEngine) {
      try {
        const res = steer
          ? await activeDrivers.steerAcp({
              todoId: card.id,
              instruction: finalPrompt,
              acpAgentId: bot?.engineAgentId ?? undefined,
            })
          : await activeDrivers.runAcp({
              todoId: card.id,
              instruction: finalPrompt,
              acpAgentId: bot?.engineAgentId ?? undefined,
              workspaceRoot: effectiveWorkDir,
            });
        replyText = res.text ?? '';
        resolvedThreadId = res.sessionId;
      } catch (acpError) {
        const acpMsg = acpError instanceof Error ? acpError.message : String(acpError);
        if (effectiveWorkDir && acpMsg.includes(nativeHostControlReason())) {
          const fallbackRes = await activeDrivers.runPiCodex({
            workspaceRoot: effectiveWorkDir,
            prompt: finalPrompt,
            freshFallbackPrompt,
            name: card.title,
            model: bot?.modelOverride ?? undefined,
            signal: abortController.signal,
            idleTimeoutMs,
            onEvent: recordStreamEvent,
          });
          replyText = fallbackRes.text ?? '';
          resolvedThreadId = fallbackRes.threadId;
          resolvedUsage = fallbackRes.usage;
        } else {
          throw acpError;
        }
      }
    } else if (steer && existingPiSession?.nativeSessionId && !hasNativeHostLock) {
      const res = await activeDrivers.steerPiCodex({
        workspaceRoot: effectiveWorkDir,
        threadId: existingPiSession.nativeSessionId,
        prompt: finalPrompt,
        name: card.title,
        signal: abortController.signal,
      });
      replyText = res.text ?? '';
      resolvedThreadId = res.threadId ?? existingPiSession.nativeSessionId;
      resolvedUsage = res.usage;
    } else {
      const res = await activeDrivers.runPiCodex({
        workspaceRoot: effectiveWorkDir,
        prompt: finalPrompt,
        freshFallbackPrompt,
        name: card.title,
        model: bot?.modelOverride ?? undefined,
        targetThreadId: hasNativeHostLock ? undefined : (existingPiSession?.nativeSessionId ?? undefined),
        signal: abortController.signal,
        idleTimeoutMs,
        onEvent: recordStreamEvent,
      });
      replyText = res.text ?? '';
      resolvedThreadId = res.threadId;
      resolvedUsage = res.usage;
    }

    // Persist Pi/Codex threadId into `work_sessions` so follow-up turns reuse the same thread & hit Prompt Cache!
    let linkedSessionRecordId = existingPiSession?.id ?? existingAcpSession?.id ?? null;
    if (!useAcpEngine && resolvedThreadId && effectiveWorkDir) {
      try {
        const savedSession = await useWorkLedger.getState().upsertSession({
          todoId: card.id,
          visibility: card.state.visibility,
          runtime: 'pi',
          origin: 'rocketx_managed',
          nativeSessionId: resolvedThreadId,
          title: card.title,
          workspaceRoot: effectiveWorkDir,
          environmentId: card.state.environmentId ?? null,
          accountScope: resolveButlerAccountScope(),
          controlEndpoint: null,
          controlMode: 'controllable',
          controlReason: null,
          hostDeviceId: null,
          writerLeaseOwner: null,
          writerLeaseExpiresAt: null,
          runtimeStatus: 'idle',
          configSnapshotJson: JSON.stringify({ agentId, model: bot?.modelOverride ?? null }),
          lastEventSeq: eventSeq,
          lastTurnId: null,
        });
        linkedSessionRecordId = savedSession.id;
      } catch {
        // Non-fatal in minimal test setups where work_sessions isn't hydrated.
      }
    }

    const inputTokens = resolvedUsage?.inputTokens ?? 0;
    const outputTokens = resolvedUsage?.outputTokens ?? 0;
    const cacheReadTokens = resolvedUsage?.cacheReadTokens ?? 0;
    const cacheWriteTokens = resolvedUsage?.cacheWriteTokens ?? 0;
    const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    const cacheHitPct = computeCacheHitPct(inputTokens, cacheReadTokens);

    const usagePatch = {
      sessionId: linkedSessionRecordId,
      workDir: effectiveWorkDir || null,
      branchName: effectiveBranch,
      ...(totalTokens > 0 ? { tokenCount: totalTokens } : {}),
      ...(cacheHitPct !== null ? { cacheHitPct } : {}),
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    };

    const { cleanText: afterResolutionText, resolution } = extractWorkResolutionFromReply(replyText);
    if (resolution?.action === 'auto_close') {
      try {
        await useWorkLedger.getState().updateCard(card.id, {
          stage: 'done',
          waitState: 'none',
          waitReason: null,
          humanConfirmedDone: true,
        });
      } catch {
        await useWorkLedger.getState().updateCard(card.id, {
          waitState: 'canceled',
          waitReason: `已自动归档：${resolution.reason}`,
        });
      }
      liveSteps.push(`核实无需继续处理，已自动关闭卡片（${resolution.reason.slice(0, 80)}）`);
      const updated = await useWorkLedger.getState().updateRun(run.id, {
        ...usagePatch,
        status: 'completed',
        summary: `已自动归档：${resolution.reason.slice(0, 110)}`,
        steps: [...liveSteps],
        endedAt: Date.now(),
      });
      await useWorkLedger.getState().addComment({
        todoId: card.id,
        authorKind: 'agent',
        authorId: agentId,
        authorName: agentName,
        kind: 'comment',
        body: afterResolutionText,
      });
      return { run: updated, status: 'completed', replyText: afterResolutionText, autoClosed: true };
    }

    const { cleanText, question } = extractAgentQuestionFromReply(afterResolutionText);

    if (question) {
      const waitingSummary = question.text || question.questions[0]?.title || '等待你的决策确认';
      liveSteps.push('发起结构化选项提问，等待人类决策');
      const updated = await useWorkLedger.getState().updateRun(run.id, {
        ...usagePatch,
        status: 'blocked',
        summary: waitingSummary,
        steps: [...liveSteps],
        endedAt: Date.now(),
      });
      await useWorkLedger.getState().addComment({
        todoId: card.id,
        authorKind: 'agent',
        authorId: agentId,
        authorName: agentName,
        kind: 'question',
        body: cleanText,
        questionJson: JSON.stringify(question),
      });
      return { run: updated, status: 'blocked', replyText: cleanText };
    }

    const doneSummary = conciseSummaryFromReply(
      cleanText,
      steer ? '实时纠偏指令已送达执行中会话' : `${agentName} 已完成本轮推进`,
    );
    liveSteps.push('执行完成并回写时间线');
    const updated = await useWorkLedger.getState().updateRun(run.id, {
      ...usagePatch,
      status: 'completed',
      summary: doneSummary,
      steps: [...liveSteps],
      endedAt: Date.now(),
    });

    if (cleanText) {
      await useWorkLedger.getState().addComment({
        todoId: card.id,
        authorKind: 'agent',
        authorId: agentId,
        authorName: agentName,
        kind: 'comment',
        body: cleanText,
      });
    }

    // Evaluate Multica-style Squad Handoff if reply mentions another squad member or routes back in leader mode.
    let handoffTargetBotId: string | null = null;
    let escalatedToLeader = false;
    if (handoffDepth < MAX_AUTO_HANDOFF_DEPTH && cleanText) {
      const scope = resolveButlerAccountScope();
      const squad = resolveSquadForAgent(scope, agentId, squadId);
      if (squad) {
        const mentionedIds = findMentionedBotIds(cleanText, bots).filter((id) => id !== agentId);
        const shouldEvaluateHandoff =
          mentionedIds.length > 0
          || (squad.mode === 'leader' && Boolean(squadId) && agentId !== squad.leaderBotId);
        if (shouldEvaluateHandoff) {
          const decision = evaluateSquadHandoff({
            squad,
            issueId: card.id,
            fromBotId: agentId,
            requestedToBotId: mentionedIds[0] ?? null,
            runFailed: false,
            history: mergedHandoffHistory(card.id),
          });
          if (decision.allowed && decision.targetBotId) {
            const targetBot = bots.find((b) => b.id === decision.targetBotId);
            if (targetBot && !targetBot.paused) {
              handoffTargetBotId = targetBot.id;
              escalatedToLeader = decision.escalatedToLeader;
              const handoffReasonCode = decision.escalatedToLeader ? 'leader_dispatch' : 'mention';
              squadHandoffHistory.push({
                issueId: card.id,
                squadId: squad.id,
                fromBotId: agentId,
                toBotId: targetBot.id,
                reason: handoffReasonCode,
                timestamp: Date.now(),
              });
              void useWorkLedger
                .getState()
                .recordSquadHandoff({
                  todoId: card.id,
                  squadId: squad.id,
                  fromBotId: agentId,
                  toBotId: targetBot.id,
                  reason: handoffReasonCode,
                })
                .catch(() => undefined);
              const handoffReason = decision.escalatedToLeader
                ? `小队协作达到上限（${decision.declineReason}），自动升级回主理人 ${targetBot.name}`
                : `${agentName} 交棒给 ${targetBot.name}`;
              await executeWorkCardRunNow({
                card,
                agentId: targetBot.id,
                agentName: targetBot.name,
                triggerSource: 'mention',
                instruction: cleanText,
                reason: handoffReason,
                initiatorName: agentName,
                squadId: squad.id,
                gitBranch: effectiveBranch,
                handoffDepth: handoffDepth + 1,
              });
            }
          }
        }
      }
    }

    return {
      run: updated,
      status: 'completed',
      replyText: cleanText,
      handoffTargetBotId,
      escalatedToLeader,
    };
  } catch (error) {
    const isCanceled = abortController.signal.aborted;
    const errorMessage = error instanceof Error ? error.message : String(error);
    liveSteps.push(isCanceled ? '执行已被用户手动中止' : `异常中断：${errorMessage.slice(0, 160)}`);
    const updated = await useWorkLedger.getState().updateRun(run.id, {
      status: isCanceled ? 'canceled' : 'failed',
      summary: isCanceled ? '已手动中止执行' : `执行失败：${errorMessage.slice(0, 120)}`,
      steps: [...liveSteps],
      endedAt: Date.now(),
      errorCode: isCanceled ? 'user_canceled' : 'execution_failed',
    });

    if (isCanceled) {
      return { run: updated, status: 'canceled' };
    }

    // Automatic failure escalation back to squad leader (Multica direct-mode safety net).
    let handoffTargetBotId: string | null = null;
    let escalatedToLeader = false;
    if (handoffDepth < MAX_AUTO_HANDOFF_DEPTH) {
      const scope = resolveButlerAccountScope();
      const squad = resolveSquadForAgent(scope, agentId, squadId);
      if (squad && squad.leaderBotId !== agentId) {
        const decision = evaluateSquadHandoff({
          squad,
          issueId: card.id,
          fromBotId: agentId,
          runFailed: true,
          history: mergedHandoffHistory(card.id),
        });
        if (decision.allowed && decision.escalatedToLeader && decision.targetBotId) {
          const leaderBot = bots.find((b) => b.id === decision.targetBotId);
          if (leaderBot && !leaderBot.paused) {
            handoffTargetBotId = leaderBot.id;
            escalatedToLeader = true;
            squadHandoffHistory.push({
              issueId: card.id,
              squadId: squad.id,
              fromBotId: agentId,
              toBotId: leaderBot.id,
              reason: 'run_failed',
              timestamp: Date.now(),
            });
            void useWorkLedger
              .getState()
              .recordSquadHandoff({
                todoId: card.id,
                squadId: squad.id,
                fromBotId: agentId,
                toBotId: leaderBot.id,
                reason: 'run_failed',
              })
              .catch(() => undefined);
            await executeWorkCardRunNow({
              card,
              agentId: leaderBot.id,
              agentName: leaderBot.name,
              triggerSource: 'workflow',
              instruction: `成员 ${agentName} 在执行本任务时失败（${errorMessage}），请作为小队主理人评估并接手处理。`,
              reason: `成员 ${agentName} 失败，自动升级回小队主理人`,
              initiatorName: agentName,
              squadId: squad.id,
              gitBranch: effectiveBranch,
              handoffDepth: handoffDepth + 1,
            });
          }
        }
      }
    }

    return {
      run: updated,
      status: 'failed',
      handoffTargetBotId,
      escalatedToLeader,
    };
  } finally {
    activeRunControllers.delete(run.id);
  }
}

registerWorkRunDispatchAdapter({
  dispatch: (input) =>
    dispatchWorkCardRun({
      card: input.card,
      agentId: input.agentId,
      agentName: input.agentName,
      triggerSource: 'assign',
      instruction: input.instruction?.trim() || input.card.state.nextStep || input.card.title,
      reason: input.reason ?? '管家对话中直接派单执行',
      initiatorName: input.initiatorName ?? '总管家',
    }),
});
