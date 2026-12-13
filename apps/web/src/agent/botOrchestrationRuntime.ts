/**
 * DP10 Bot/Worker orchestration & event-driven DispatchMailbox auto-wakeup runtime.
 *
 * Implements RocketX's P1 Orca-style Bot/Worker decoupling engine:
 * 1. Lightweight one-call Bot -> Worker dispatch (`startLightweightBotWorker`) with
 *    auto-created private WorkCard, autonomy capping, depth fencing, optional Git
 *    worktree isolation, and origin tracking (`registerWorkerOrigin` / `lookupWorkerOrigin`).
 * 2. Worker -> Bot DispatchMailbox callbacks (`emitWorkerMailboxCallback`) for
 *    `worker_done`, `escalation`, and `ask` events.
 * 3. Loop-safe Bot <-> Bot collaboration (`sendBotToBotMessage`) with target resolution
 *    by id/slug/name, paused-bot refusal, and `DEFAULT_BOT_WAKEUP_MAX_HOPS` enforcement.
 * 4. Workspace & Worker handover between Bots (`handoverWorkspaceToBot`).
 * 5. Event-driven DispatchMailbox auto-wakeup poller (`pollAndDispatchBotWakeups`)
 *    with in-flight overlap guard, post-delivery processed tracking, bounded poison-message
 *    retries, and routing to Codex threads, ACP sessions, or `useAgentAttention` inbox.
 * 6. Active Bot turn context builder (`buildActiveBotTurnContext`) producing the fenced
 *    `buildBotSessionPreamble` for `codexWorkspace` / `ButlerConversation` turns.
 */

import { getLocale, t } from '../i18n';
import type { AttentionItem } from '../lib/agentAttention';
import { containsAnySecret } from '../lib/botLookAround';
import {
  parseBridgeActionEnvelope,
  type DispatchMailboxMessageRecord,
  type ParsedBridgeActionEnvelope,
  type ParsedProposeCreateBridgeAction,
} from '../lib/botBridgeContract';
import {
  BUILTIN_BUTLER_BOT_ID,
  buildBotSessionPreamble,
  createDefaultLocalButlerBot,
  detectBotSecretPattern,
  isBotPermissionMode,
  type BotEngineKind,
  type BotHomeSnapshot,
  type BotPermissionMode,
  type BotProfileRecord,
} from '../lib/botProfiles';
import {
  DEFAULT_VETO_DELAY_SECONDS,
  buildHardRulePromotionSpec,
  isVetoActionKind,
  type BotVetoActionRecord,
  type RecurrentCorrectionCandidate,
  type VetoActionKind,
} from '../lib/botTrustLadder';
import {
  buildNarrowPrPipelinePlan,
  type NarrowPrAgentCandidate,
  type NarrowPrPipelinePlan,
} from '../lib/narrowPrPipeline';
import {
  DEFAULT_BOT_WAKEUP_MAX_HOPS,
  buildBotToBotEnvelope,
  buildWorkerCompletionEnvelope,
  buildWorkspaceHandoverEnvelope,
  createBotWakeupRouterState,
  extractBotRoutingMeta,
  markWakeupMessageProcessed,
  resolveMailboxWakeupDirective,
  type BotMailboxEnvelope,
  type BotRoutingMeta,
  type BotWakeupDirective,
  type BotWakeupMailboxInput,
  type BotWakeupRouterState,
} from '../lib/botWakeupRouter';
import {
  MAILBOX_MAX_BODY_BYTES,
  type DispatchAuthorityRecord,
  type MailboxListFilter,
  type MailboxMessageKind,
  type MailboxMessageRecord,
  type MailboxReplyInput,
  type MailboxSendInput,
  type RegisterDispatchAuthorityInput,
} from '../lib/dispatchMailbox';
import { isTauri, isTauriRuntime } from '../lib/http';
import { isNativeHostSession } from '../lib/nativeWorkOwnership';
import { desktopNotify } from '../lib/notify';
import { isRoomAiThreadId } from '../lib/roomAiThreads';
import { assertDispatchDepthAllowed } from '../lib/orchestrationFence';
import { workContextPathKey } from '../lib/workContext';
import {
  listDispatchMailboxMessages,
  prepareNativeWorktree,
  resolveBundledPstackEntry,
  registerDispatchMailboxAuthority,
  replyDispatchMailboxMessage,
  sendDispatchMailboxMessage,
  type NativeManagedWorktreeInfo,
  type NativeWorkCard,
  type NativeWorkSessionRecord,
} from '../platform/desktopCommands';
import { useAcpAgents } from '../stores/acpAgents';
import { useAgentAttention } from '../stores/agentAttention';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useBotTrust } from '../stores/botTrust';
import { shouldFireProactiveDesktopNotification } from '../stores/butlerCognition';
import { currentBundledPstackEntry, useCodexWorkspace } from '../stores/codexWorkspace';
import { usePrefs } from '../stores/prefs';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import { capDelegationAutonomy, type WorkAutonomyMode } from './chiefOfStaff';
import { agentDeviceId } from './device';
import { renderDispatchSpec } from './dispatchSpec';
import { canUsePreferences, partnerSoul } from './partnerPrompt';
import { butlerTurnPolicy, partnerBotName } from './partnerTurn';

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const MAILBOX_POLL_LIMIT = 200;
const MAILBOX_PENDING_SUPPLEMENT_LIMIT = 100;
const MAX_PROCESSED_IDS_PER_SCOPE = 4_000;
const MAX_FALLBACK_MAILBOX_MESSAGES = 500;
const MAX_WORKER_ORIGIN_RECORDS = 500;
const MAX_SETTLED_VETO_KEYS = 500;
const WORKSPACE_ROOT_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ALREADY_SETTLED_CAS_RE =
  /(?:current\s+status\s+is\s+['"]?(?:executed|failed|vetoed)['"]?|actual\s+['"]?(?:executed|failed|vetoed)['"]?|already\s+(?:executed|failed|vetoed|resolved))/i;
const BRIDGE_ACK_SENDER_ID = 'rocketx:bridge_runtime';
const BRIDGE_ACK_RECIPIENT_ID = 'rocketx:bridge_ack';

export const MAX_WAKEUP_DELIVERY_ATTEMPTS = 3;

export type BotWorkerRuntime = 'acp' | 'codex';
export type WorkerCallbackKind = Extract<MailboxMessageKind, 'worker_done' | 'escalation' | 'ask'>;
export type BotCollaborationKind = 'question' | 'handoff' | 'status';
export type BotToBotMessageKind =
  | BotCollaborationKind
  | Extract<MailboxMessageKind, 'ask' | 'reply' | 'escalation' | 'gate'>;

export interface StartBotSessionInput {
  accountScope: string;
  botId: string;
  initialPrompt?: string;
  agentIdOverride?: string;
  requireIdle?: boolean;
}

export interface StartBotSessionResult {
  botId: string;
  engineKind: BotEngineKind;
  targetKind: 'codex_thread' | 'acp_session';
  sessionRef: string;
  homeDir: string;
}

export interface BotOrchestrationDrivers {
  isDesktop: () => boolean;
  now: () => number;
  prepareWorktree: (input: {
    repoRoot: string;
    branchName: string;
    baseRef?: string | null;
    slug?: string | null;
  }) => Promise<NativeManagedWorktreeInfo>;
  listMailboxMessages: (filter?: MailboxListFilter | null) => Promise<MailboxMessageRecord[]>;
  sendMailboxMessage: (input: MailboxSendInput) => Promise<MailboxMessageRecord>;
  replyMailboxMessage: (input: MailboxReplyInput) => Promise<MailboxMessageRecord>;
  registerDispatchAuthority: (
    input: RegisterDispatchAuthorityInput,
  ) => Promise<DispatchAuthorityRecord>;
  startAcpWorker: (input: {
    agentId: string;
    workspaceRoot: string;
    prompt: string;
    title: string;
    todoId: string;
    autonomyMode: WorkAutonomyMode;
    onSessionStarted?: (started: { sessionKey: string; nativeSessionId: string }) => void;
  }) => Promise<{ sessionKey: string; nativeSessionId: string; stopReason?: string }>;
  startCodexWorker: (input: {
    workspaceRoot: string;
    prompt: string;
    title: string;
    todoId: string;
  }) => Promise<{ threadId: string }>;
  startAcpBotSession: (input: {
    accountScope: string;
    bot: BotProfileRecord;
    agentId: string;
    homeDir: string;
    title: string;
    preamble: string;
    initialPrompt?: string;
    existingSessionKey?: string | null;
  }) => Promise<{ sessionKey: string; reused?: boolean }>;
  startCodexBotThread: (input: {
    accountScope: string;
    bot: BotProfileRecord;
    workspaceRoot: string;
    title: string;
    preamble: string;
    initialPrompt?: string;
    existingThreadId?: string | null;
    requireIdle?: boolean;
  }) => Promise<{ threadId: string; workspaceRoot: string; reused?: boolean }>;
  wakeCodexThread: (input: {
    threadId: string;
    prompt: string;
    workspaceRoot?: string | null;
    accountScope: string;
    directive: BotWakeupDirective;
  }) => Promise<void>;
  wakeAcpSession: (input: {
    sessionKey: string;
    prompt: string;
    accountScope: string;
    directive: BotWakeupDirective;
  }) => Promise<void>;
  surfaceAttention: (item: AttentionItem) => void;
}

export interface WorkerOriginInput {
  dispatchId?: string | null;
  incarnation?: string | null;
  sessionKey?: string | null;
  nativeSessionId?: string | null;
  todoId?: string | null;
  originBotId: string;
  originThreadId?: string | null;
  originAcpSessionKey?: string | null;
  workspaceRoot: string;
  hopCount?: number;
}

export interface WorkerOriginRecord {
  dispatchId: string | null;
  incarnation: string | null;
  sessionKey: string | null;
  nativeSessionId: string | null;
  todoId: string | null;
  originBotId: string;
  originThreadId: string | null;
  originAcpSessionKey: string | null;
  workspaceRoot: string;
  hopCount: number;
  registeredAt: number;
  updatedAt: number;
}

export interface WorkerOriginLookupQuery {
  dispatchId?: string | null;
  sessionKey?: string | null;
  nativeSessionId?: string | null;
  todoId?: string | null;
}

export interface StartLightweightBotWorkerInput {
  originBotId: string;
  title: string;
  displayGoal?: string;
  prompt: string;
  workspaceRoot: string;
  agentId?: string;
  runtime?: BotWorkerRuntime;
  autonomyMode?: WorkAutonomyMode;
  isolateWorktree?: boolean;
  todoId?: string;
  originThreadId?: string | null;
  originAcpSessionKey?: string | null;
  acceptance?: string[];
  accountScope?: string;
  dispatchDepth?: number;
  hopCount?: number;
  requestId?: string;
}

export interface StartLightweightBotWorkerResult {
  dispatchId: string;
  incarnation: string;
  todoId: string;
  card: NativeWorkCard;
  runtime: BotWorkerRuntime;
  agentId: string | null;
  autonomyMode: WorkAutonomyMode;
  workspaceRoot: string;
  baseWorkspaceRoot: string;
  isolatedWorktree: boolean;
  worktree: NativeManagedWorktreeInfo | null;
  sessionKey: string | null;
  nativeSessionId: string;
  workSession: NativeWorkSessionRecord | null;
  origin: WorkerOriginRecord;
}

export interface EmitWorkerMailboxCallbackInput {
  kind?: WorkerCallbackKind;
  originBotId?: string | null;
  originThreadId?: string | null;
  originAcpSessionKey?: string | null;
  sessionKey?: string | null;
  nativeSessionId?: string | null;
  todoId?: string | null;
  taskId?: string | null;
  dispatchId?: string | null;
  threadId?: string | null;
  incarnation?: string | null;
  paneKey?: string | null;
  workerId?: string | null;
  workspaceRoot?: string | null;
  summary: string;
  detail?: string | null;
  status?: 'completed' | 'failed' | 'blocked' | 'needs_input';
  changedFiles?: readonly string[];
  verificationSummary?: string | null;
  hopCount?: number;
}

export interface EmitWorkerMailboxCallbackResult {
  message: MailboxMessageRecord;
  envelope: BotMailboxEnvelope;
  originBotId: string;
}

export interface SendBotToBotMessageInput {
  accountScope?: string;
  originBotId: string;
  targetBot: string;
  kind?: BotToBotMessageKind;
  summary: string;
  detail?: string | null;
  workspaceRoot?: string | null;
  originThreadId?: string | null;
  originAcpSessionKey?: string | null;
  taskId?: string | null;
  dispatchId?: string | null;
  threadId?: string | null;
  hopCount?: number;
  maxHops?: number;
}

export interface SendBotToBotMessageResult {
  message: MailboxMessageRecord;
  envelope: BotMailboxEnvelope;
  originBot: BotProfileRecord;
  targetBot: BotProfileRecord;
  hopCount: number;
}

export interface HandoverWorkspaceToBotInput {
  accountScope?: string;
  originBotId: string;
  targetBot: string;
  workspaceRoot: string;
  summary: string;
  detail?: string | null;
  branch?: string | null;
  nextSteps?: readonly string[];
  workerSessionKey?: string | null;
  nativeSessionId?: string | null;
  todoId?: string | null;
  originThreadId?: string | null;
  originAcpSessionKey?: string | null;
  hopCount?: number;
  maxHops?: number;
}

export interface HandoverWorkspaceToBotResult {
  message: MailboxMessageRecord;
  envelope: BotMailboxEnvelope;
  originBot: BotProfileRecord;
  targetBot: BotProfileRecord;
  reboundOrigin: WorkerOriginRecord | null;
  hopCount: number;
}

export interface BotWakeupPollResult {
  wokenCount: number;
  skippedCount: number;
  errors: string[];
}

export interface ActiveBotTurnContext {
  accountScope: string;
  bot: BotProfileRecord;
  home: BotHomeSnapshot | null;
  preamble: string;
  linkedWorkers: WorkerOriginRecord[];
  linkedWorkersSummary: string | null;
}

// ---------------------------------------------------------------------------
// In-memory runtime state (reset cleanly via `resetBotWakeupRuntimeState`)
// ---------------------------------------------------------------------------

let runtimeEpoch = 0;
const routerStateByScope = new Map<string, BotWakeupRouterState>();
const failureAttemptsByScope = new Map<string, Map<string, number>>();
const inFlightScopes = new Map<string, symbol>();
const inFlightVetoIds = new Set<string>();
const settledVetoKeys = new Set<string>();
const inFlightVetoDrainByScope = new Map<string, Promise<DrainReadyVetoActionsResult>>();
const queuedVetoDrainByScope = new Map<string, Promise<DrainReadyVetoActionsResult>>();

const workerOriginsByDispatchId = new Map<string, WorkerOriginRecord>();
const workerOriginsBySessionKey = new Map<string, WorkerOriginRecord>();
const workerOriginsByNativeSessionId = new Map<string, WorkerOriginRecord>();
const workerOriginsByTodoId = new Map<string, WorkerOriginRecord>();
const workerOriginLedger: WorkerOriginRecord[] = [];

const fallbackMailboxMessages: MailboxMessageRecord[] = [];
const fallbackDispatchAuthorities = new Map<string, DispatchAuthorityRecord>();

const GENERIC_COORDINATOR_ROLES: ReadonlySet<string> = new Set([
  'butler',
  'coordinator',
  'supervisor',
  'chief-butler',
  'bot:butler',
]);

function normalizeScope(accountScope: string | null | undefined): string {
  const trimmed = typeof accountScope === 'string' ? accountScope.trim() : '';
  return trimmed || useBotProfiles.getState().accountScope || DEFAULT_LOCAL_SCOPE;
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeNonNegativeInt(value: number | undefined | null, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function createUuid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeBranchSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'worker';
}

function appendUniqueWorkspace(
  existing: readonly string[],
  workspaceRoot: string,
): { next: string[]; changed: boolean } {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) return { next: [...existing], changed: false };
  const targetKey = workContextPathKey(trimmed);
  for (const item of existing) {
    if (workContextPathKey(item) === targetKey) {
      return { next: [...existing], changed: false };
    }
  }
  return { next: [...existing, trimmed], changed: true };
}

function mergeConfigSnapshotJson(
  existingJson: string | null | undefined,
  patch: Record<string, unknown>,
): string {
  let prev: Record<string, unknown> = {};
  if (existingJson) {
    try {
      const parsed: unknown = JSON.parse(existingJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        prev = parsed as Record<string, unknown>;
      }
    } catch {
      prev = {};
    }
  }
  return JSON.stringify({ ...prev, ...patch });
}

function listFallbackMailboxMessages(
  filter?: MailboxListFilter | null,
): MailboxMessageRecord[] {
  const f = filter ?? {};
  const limit = Math.min(1000, Math.max(1, f.limit ?? MAILBOX_POLL_LIMIT));
  return fallbackMailboxMessages
    .filter((msg) => {
      if (f.taskId && msg.taskId !== f.taskId) return false;
      if (f.threadId && msg.threadId !== f.threadId) return false;
      if (f.dispatchId && msg.dispatchId !== f.dispatchId) return false;
      if (f.recipientId && msg.recipientId !== f.recipientId) return false;
      if (f.senderId && msg.senderId !== f.senderId) return false;
      if (f.kind && msg.kind !== f.kind) return false;
      if (f.status && msg.status !== f.status) return false;
      return true;
    })
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
    .slice(0, limit);
}

function sendFallbackMailboxMessage(input: MailboxSendInput): MailboxMessageRecord {
  const now = activeDrivers.now();
  const initialStatus: MailboxMessageRecord['status'] =
    input.kind === 'worker_done' || input.kind === 'reply' ? 'delivered' : 'pending';
  const record: MailboxMessageRecord = {
    id: normalizeOptionalString(input.id) ?? createUuid('mbx'),
    threadId: normalizeOptionalString(input.threadId) ?? createUuid('thread'),
    taskId: input.taskId.trim(),
    dispatchId: input.dispatchId.trim(),
    kind: input.kind,
    senderId: input.senderId.trim(),
    recipientId: input.recipientId.trim(),
    incarnation: normalizeOptionalString(input.incarnation),
    sessionId: normalizeOptionalString(input.sessionId),
    paneKey: normalizeOptionalString(input.paneKey),
    bodyJson: input.bodyJson,
    replyToId: normalizeOptionalString(input.replyToId),
    status: initialStatus,
    createdAt: now,
    updatedAt: now,
  };
  fallbackMailboxMessages.push(record);
  while (fallbackMailboxMessages.length > MAX_FALLBACK_MAILBOX_MESSAGES) {
    fallbackMailboxMessages.shift();
  }
  return record;
}

function replyFallbackMailboxMessage(input: MailboxReplyInput): MailboxMessageRecord {
  const now = activeDrivers.now();
  const replyToId = input.replyToId.trim();
  const parent = fallbackMailboxMessages.find((msg) => msg.id === replyToId) ?? null;
  if (
    parent
    && (parent.kind === 'ask' || parent.kind === 'escalation' || parent.kind === 'gate')
  ) {
    parent.status = 'resolved';
    parent.updatedAt = now;
  }
  const record: MailboxMessageRecord = {
    id: createUuid('mbx'),
    threadId: parent?.threadId ?? createUuid('thread'),
    taskId: parent?.taskId ?? `reply:${replyToId}`,
    dispatchId: parent?.dispatchId ?? `reply:${replyToId}`,
    kind: 'reply',
    senderId: input.senderId.trim(),
    recipientId:
      normalizeOptionalString(input.recipientId) ?? parent?.senderId ?? BRIDGE_ACK_RECIPIENT_ID,
    incarnation: normalizeOptionalString(input.incarnation),
    sessionId: normalizeOptionalString(input.sessionId),
    paneKey: normalizeOptionalString(input.paneKey),
    bodyJson: input.bodyJson,
    replyToId,
    status: 'delivered',
    createdAt: now,
    updatedAt: now,
  };
  fallbackMailboxMessages.push(record);
  while (fallbackMailboxMessages.length > MAX_FALLBACK_MAILBOX_MESSAGES) {
    fallbackMailboxMessages.shift();
  }
  return record;
}

const defaultDrivers: BotOrchestrationDrivers = {
  isDesktop: () => isTauri || isTauriRuntime(),
  now: () => Date.now(),
  prepareWorktree: async (input) => {
    if (!activeDrivers.isDesktop()) {
      throw new Error('Git worktree isolation requires the RocketX desktop runtime.');
    }
    return prepareNativeWorktree(input);
  },
  listMailboxMessages: async (filter) => {
    if (!activeDrivers.isDesktop()) {
      return listFallbackMailboxMessages(filter);
    }
    return listDispatchMailboxMessages(filter);
  },
  sendMailboxMessage: async (input) => {
    if (!activeDrivers.isDesktop()) {
      return sendFallbackMailboxMessage(input);
    }
    return sendDispatchMailboxMessage(input);
  },
  replyMailboxMessage: async (input) => {
    if (!activeDrivers.isDesktop()) {
      return replyFallbackMailboxMessage(input);
    }
    return replyDispatchMailboxMessage(input);
  },
  registerDispatchAuthority: async (input) => {
    if (!activeDrivers.isDesktop()) {
      const record: DispatchAuthorityRecord = {
        dispatchId: input.dispatchId,
        taskId: input.taskId,
        expectedIncarnation: input.expectedIncarnation,
        expectedSessionId: input.expectedSessionId ?? null,
        expectedPaneKey: input.expectedPaneKey ?? null,
        depth: input.depth,
        createdAt: activeDrivers.now(),
      };
      fallbackDispatchAuthorities.set(record.dispatchId, record);
      return record;
    }
    return registerDispatchMailboxAuthority(input);
  },
  startAcpWorker: async ({
    agentId,
    workspaceRoot,
    prompt,
    title,
    todoId,
    autonomyMode,
    onSessionStarted,
  }) => {
    const acp = useAcpAgents.getState();
    const session = await acp.startSession({
      agentId,
      workspaceRoot,
      linkedTodoId: todoId,
      autonomyMode,
      title,
    });
    const initialNativeId = session.nativeSessionId ?? session.acpSessionId;
    if (onSessionStarted) {
      onSessionStarted({
        sessionKey: session.sessionKey,
        nativeSessionId: initialNativeId,
      });
    } else {
      const existingOrigin = findTrackedWorkerOriginInMemory({ todoId });
      if (existingOrigin) {
        registerWorkerOrigin({
          dispatchId: existingOrigin.dispatchId,
          incarnation: existingOrigin.incarnation,
          sessionKey: session.sessionKey,
          nativeSessionId: initialNativeId,
          todoId,
          originBotId: existingOrigin.originBotId,
          originThreadId: existingOrigin.originThreadId,
          originAcpSessionKey: existingOrigin.originAcpSessionKey,
          workspaceRoot: existingOrigin.workspaceRoot || workspaceRoot,
          hopCount: existingOrigin.hopCount,
        });
      }
    }
    const result = await useAcpAgents.getState().sendPrompt(session.sessionKey, prompt, {
      injectMemory: false,
    });
    const latest = useAcpAgents.getState().sessions[session.sessionKey];
    return {
      sessionKey: session.sessionKey,
      nativeSessionId: latest?.nativeSessionId ?? session.acpSessionId,
      stopReason: result.stopReason,
    };
  },
  startCodexWorker: async ({ workspaceRoot, prompt, title }) => {
    const ws = useCodexWorkspace.getState();
    const threadId = await ws.startTask(prompt, title, { workspaceRoot, background: true });
    return { threadId };
  },
  startAcpBotSession: async ({
    bot,
    agentId,
    homeDir,
    title,
    preamble,
    initialPrompt,
    existingSessionKey,
  }) => {
    const acp = useAcpAgents.getState();
    const normalizedExisting = normalizeOptionalString(existingSessionKey);
    const existing = normalizedExisting ? acp.sessions[normalizedExisting] : undefined;
    const trimmedPrompt = normalizeOptionalString(initialPrompt);
    const combinedPrompt = trimmedPrompt
      ? trimmedPrompt.includes('<rocketx_bot_identity>')
        ? trimmedPrompt
        : `${preamble}\n\n${trimmedPrompt}`
      : null;

    if (
      existing
      && existing.agentId === agentId
      && existing.status !== 'stopped'
      && existing.status !== 'error'
    ) {
      acp.setActiveSession(existing.sessionKey);
      if (combinedPrompt) {
        if (existing.status === 'running' || existing.status === 'waiting_approval') {
          // Resolve the chief's method when dequeued so edits made while busy take effect.
          acp.enqueuePrompt(existing.sessionKey, bot.id === BUILTIN_BUTLER_BOT_ID && trimmedPrompt ? trimmedPrompt : combinedPrompt);
        } else {
          await acp.sendPrompt(existing.sessionKey, combinedPrompt, { injectMemory: false });
        }
      }
      return { sessionKey: existing.sessionKey, reused: true };
    }

    const session = await acp.startSession({
      agentId,
      workspaceRoot: homeDir,
      autonomyMode: bot.permissionMode,
      title,
    });
    useAcpAgents.getState().setActiveSession(session.sessionKey);
    if (combinedPrompt) {
      await useAcpAgents.getState().sendPrompt(session.sessionKey, combinedPrompt, {
        injectMemory: false,
      });
    }
    return { sessionKey: session.sessionKey, reused: false };
  },
  startCodexBotThread: async ({
    accountScope,
    bot,
    workspaceRoot,
    title,
    initialPrompt,
    existingThreadId,
    requireIdle,
  }) => {
    const ws = useCodexWorkspace.getState();
    const normalizedExisting = normalizeOptionalString(existingThreadId);
    const existingKnown = normalizedExisting
      ? Boolean(
          ws.threadStates[normalizedExisting]
          || ws.threads.some((thread) => thread.id === normalizedExisting),
        )
      : false;

    let threadId: string;
    let resolvedWorkspaceRoot =
      (normalizedExisting && ws.threadStates[normalizedExisting]?.workspaceRoot)
      || (normalizedExisting && ws.threads.find((t) => t.id === normalizedExisting)?.cwd)
      || normalizeOptionalString(workspaceRoot)
      || ws.butlerWorkspaceRoot
      || ws.workspaceRoot
      || ws.defaultWorkspaceRoot;
    let reused = false;

    if (normalizedExisting && existingKnown) {
      await ws.resumeThread(normalizedExisting, {
        workspaceRoot: resolvedWorkspaceRoot,
        background: false,
      });
      threadId = normalizedExisting;
      reused = true;
    } else {
      if (resolvedWorkspaceRoot && resolvedWorkspaceRoot !== ws.workspaceRoot) {
        await ws.setWorkspaceRoot(resolvedWorkspaceRoot);
      }
      if (!useCodexWorkspace.getState().selectedModel) {
        await useCodexWorkspace.getState().connect({ refreshThreads: false });
      }
      threadId = await useCodexWorkspace.getState().startThread(title);
      resolvedWorkspaceRoot =
        useCodexWorkspace.getState().threadStates[threadId]?.workspaceRoot
        || resolvedWorkspaceRoot;
    }

    const latestBot = useBotProfiles.getState().bots.find((item) => item.id === bot.id);
    if (latestBot && latestBot.activeChatThreadId !== threadId) {
      await useBotProfiles.getState().updateBot(accountScope, {
        botId: bot.id,
        activeChatThreadId: threadId,
      });
    }

    const trimmedPrompt = normalizeOptionalString(initialPrompt);
    if (trimmedPrompt) {
      const latestWs = useCodexWorkspace.getState();
      if (requireIdle) assertIdleBotSession(bot, threadId);
      const sendWorkspaceRoot =
        latestWs.threadStates[threadId]?.workspaceRoot || resolvedWorkspaceRoot;
      await latestWs.send(trimmedPrompt, [], undefined, {
        threadId,
        workspaceRoot: sendWorkspaceRoot,
        scope: latestWs.scope,
      });
    }

    return {
      threadId,
      workspaceRoot: resolvedWorkspaceRoot,
      reused,
    };
  },
  wakeCodexThread: async ({ threadId, prompt, workspaceRoot }) => {
    const ws = useCodexWorkspace.getState();
    const existingThread = ws.threadStates[threadId];
    const resolvedWorkspace =
      existingThread?.workspaceRoot
      || ws.threads.find((thread) => thread.id === threadId)?.cwd
      || normalizeOptionalString(workspaceRoot)
      || ws.workspaceRoot
      || ws.butlerWorkspaceRoot
      || ws.defaultWorkspaceRoot;
    if (!existingThread) {
      await ws.resumeThread(threadId, { workspaceRoot: resolvedWorkspace, background: true });
    }
    const latestWs = useCodexWorkspace.getState();
    const targetWorkspace = latestWs.threadStates[threadId]?.workspaceRoot || resolvedWorkspace;
    await latestWs.send(prompt, [], 'queue', {
      threadId,
      workspaceRoot: targetWorkspace,
      scope: latestWs.scope,
    });
  },
  wakeAcpSession: async ({ sessionKey, prompt }) => {
    const acp = useAcpAgents.getState();
    const session = acp.sessions[sessionKey];
    if (session && (session.status === 'running' || session.status === 'waiting_approval')) {
      acp.enqueuePrompt(sessionKey, prompt);
      return;
    }
    await acp.sendPrompt(sessionKey, prompt, { injectMemory: false });
  },
  surfaceAttention: (item) => {
    useAgentAttention.getState().upsertLiveSignal(item);
  },
};

let activeDrivers: BotOrchestrationDrivers = { ...defaultDrivers };

/**
 * Overrides orchestration runtime drivers for deterministic unit & regression testing.
 * Returns a cleanup callback restoring the previous driver configuration.
 */
export function setBotOrchestrationDriversForTests(
  overrides: Partial<BotOrchestrationDrivers>,
): () => void {
  const previous = activeDrivers;
  activeDrivers = { ...activeDrivers, ...overrides };
  return () => {
    activeDrivers = previous;
  };
}

export function getBotOrchestrationDrivers(): BotOrchestrationDrivers {
  return activeDrivers;
}

export function resetBotOrchestrationDriversForTests(): void {
  activeDrivers = { ...defaultDrivers };
}

// ---------------------------------------------------------------------------
// Bot lookup & Worker origin tracking helpers
// ---------------------------------------------------------------------------

/**
 * Resolves a Bot profile by exact `id`, exact `slug` (with or without `bot:` prefix),
 * or case-insensitive display `name`.
 */
export function resolveBotProfileByRef(
  bots: readonly BotProfileRecord[],
  ref: string | null | undefined,
): BotProfileRecord | null {
  const trimmed = normalizeOptionalString(ref);
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const stripped = lower.startsWith('bot:') ? lower.slice(4) : lower;

  for (const bot of bots) {
    if (bot.id.toLowerCase() === lower) return bot;
  }
  for (const bot of bots) {
    if (bot.slug.toLowerCase() === stripped) return bot;
  }
  for (const bot of bots) {
    if (bot.name.trim().toLowerCase() === lower) return bot;
  }
  return null;
}

function indexWorkerOrigin(record: WorkerOriginRecord): void {
  if (record.dispatchId) workerOriginsByDispatchId.set(record.dispatchId, record);
  if (record.sessionKey) workerOriginsBySessionKey.set(record.sessionKey, record);
  if (record.nativeSessionId) workerOriginsByNativeSessionId.set(record.nativeSessionId, record);
  if (record.todoId) workerOriginsByTodoId.set(record.todoId, record);
}

function deleteOriginFromIndex(record: WorkerOriginRecord): void {
  if (record.dispatchId && workerOriginsByDispatchId.get(record.dispatchId) === record) {
    workerOriginsByDispatchId.delete(record.dispatchId);
  }
  if (record.sessionKey && workerOriginsBySessionKey.get(record.sessionKey) === record) {
    workerOriginsBySessionKey.delete(record.sessionKey);
  }
  if (
    record.nativeSessionId &&
    workerOriginsByNativeSessionId.get(record.nativeSessionId) === record
  ) {
    workerOriginsByNativeSessionId.delete(record.nativeSessionId);
  }
  if (record.todoId && workerOriginsByTodoId.get(record.todoId) === record) {
    workerOriginsByTodoId.delete(record.todoId);
  }
}

function removeWorkerOriginRecord(record: WorkerOriginRecord): void {
  const idx = workerOriginLedger.indexOf(record);
  if (idx >= 0) workerOriginLedger.splice(idx, 1);
  deleteOriginFromIndex(record);
}

async function ensureBotsHydratedForScope(scope: string): Promise<BotProfileRecord[]> {
  let state = useBotProfiles.getState();
  if (state.accountScope !== scope || state.bots.length === 0) {
    await state.hydrateBots(scope);
    state = useBotProfiles.getState();
  }
  return state.accountScope === scope ? state.bots : [];
}

function findTrackedWorkerOriginInMemory(
  query: WorkerOriginLookupQuery,
): WorkerOriginRecord | null {
  const sessionKey = normalizeOptionalString(query.sessionKey);
  if (sessionKey) {
    const hit = workerOriginsBySessionKey.get(sessionKey);
    if (hit) return hit;
  }
  const dispatchId = normalizeOptionalString(query.dispatchId);
  if (dispatchId) {
    const hit = workerOriginsByDispatchId.get(dispatchId);
    if (hit) return hit;
  }
  const nativeSessionId = normalizeOptionalString(query.nativeSessionId);
  if (nativeSessionId) {
    const hit = workerOriginsByNativeSessionId.get(nativeSessionId);
    if (hit) return hit;
  }
  const todoId = normalizeOptionalString(query.todoId);
  if (todoId) {
    const hit = workerOriginsByTodoId.get(todoId);
    if (hit) return hit;
  }
  return null;
}

/**
 * Records or updates the originating Bot metadata for a dispatched Worker so
 * subsequent completion, question, escalation, or handover callbacks route back
 * to the exact Bot session.
 */
export function registerWorkerOrigin(input: WorkerOriginInput): WorkerOriginRecord {
  const originBotId = input.originBotId.trim();
  if (!originBotId) {
    throw new Error('registerWorkerOrigin requires a non-empty originBotId.');
  }

  const now = activeDrivers.now();
  const normalizedDispatchId = normalizeOptionalString(input.dispatchId);
  const existing = findTrackedWorkerOriginInMemory({
    dispatchId: normalizedDispatchId,
    sessionKey: input.sessionKey,
    nativeSessionId: input.nativeSessionId,
    todoId: normalizedDispatchId ? undefined : input.todoId,
  });

  const record: WorkerOriginRecord = {
    dispatchId: normalizeOptionalString(input.dispatchId) ?? existing?.dispatchId ?? null,
    incarnation: normalizeOptionalString(input.incarnation) ?? existing?.incarnation ?? null,
    sessionKey: normalizeOptionalString(input.sessionKey) ?? existing?.sessionKey ?? null,
    nativeSessionId:
      normalizeOptionalString(input.nativeSessionId) ?? existing?.nativeSessionId ?? null,
    todoId: normalizeOptionalString(input.todoId) ?? existing?.todoId ?? null,
    originBotId,
    originThreadId:
      input.originThreadId !== undefined
        ? normalizeOptionalString(input.originThreadId)
        : (existing?.originThreadId ?? null),
    originAcpSessionKey:
      input.originAcpSessionKey !== undefined
        ? normalizeOptionalString(input.originAcpSessionKey)
        : (existing?.originAcpSessionKey ?? null),
    workspaceRoot: normalizeOptionalString(input.workspaceRoot) ?? existing?.workspaceRoot ?? '',
    hopCount:
      typeof input.hopCount === 'number' && Number.isFinite(input.hopCount) && input.hopCount >= 0
        ? Math.floor(input.hopCount)
        : (existing?.hopCount ?? 0),
    registeredAt: existing?.registeredAt ?? now,
    updatedAt: now,
  };

  if (existing) {
    removeWorkerOriginRecord(existing);
  }
  workerOriginLedger.unshift(record);
  indexWorkerOrigin(record);

  while (workerOriginLedger.length > MAX_WORKER_ORIGIN_RECORDS) {
    const evicted = workerOriginLedger.pop();
    if (!evicted) break;
    deleteOriginFromIndex(evicted);
  }

  return record;
}

function lookupWorkerOriginFromWorkLedger(
  query: WorkerOriginLookupQuery,
): WorkerOriginRecord | null {
  const sessions = useWorkLedger.getState().sessions;
  const nativeSessionId = normalizeOptionalString(query.nativeSessionId);
  const todoId = normalizeOptionalString(query.todoId);
  const dispatchId = normalizeOptionalString(query.dispatchId);

  for (const session of sessions) {
    if (!session.configSnapshotJson) continue;
    const meta = extractBotRoutingMeta(session.configSnapshotJson);
    if (!meta.originBotId) continue;

    let snapshotDispatchId: string | null = null;
    let snapshotIncarnation: string | null = null;
    let snapshotSessionKey: string | null = null;
    try {
      const parsed = JSON.parse(session.configSnapshotJson) as Record<string, unknown>;
      snapshotDispatchId = normalizeOptionalString(
        typeof parsed.dispatchId === 'string' ? parsed.dispatchId : null,
      );
      snapshotIncarnation = normalizeOptionalString(
        typeof parsed.incarnation === 'string' ? parsed.incarnation : null,
      );
      snapshotSessionKey = normalizeOptionalString(
        typeof parsed.sessionKey === 'string' ? parsed.sessionKey : null,
      );
    } catch {
      // ignore malformed JSON
    }

    const matched =
      (nativeSessionId && session.nativeSessionId === nativeSessionId)
      || (todoId && session.todoId === todoId)
      || (dispatchId && snapshotDispatchId === dispatchId)
      || (query.sessionKey && snapshotSessionKey === query.sessionKey);

    if (!matched) continue;

    return {
      dispatchId: snapshotDispatchId,
      incarnation: snapshotIncarnation,
      sessionKey: snapshotSessionKey,
      nativeSessionId: session.nativeSessionId,
      todoId: session.todoId,
      originBotId: meta.originBotId,
      originThreadId: meta.originThreadId,
      originAcpSessionKey: meta.originAcpSessionKey,
      workspaceRoot: session.workspaceRoot,
      hopCount: meta.hopCount,
      registeredAt: session.createdAt,
      updatedAt: session.updatedAt,
    };
  }
  return null;
}

/**
 * Looks up the originating Bot record for a Worker by `sessionKey`, `dispatchId`,
 * `nativeSessionId`, or `todoId` (accepting either a query object or raw identifier).
 * Falls back to persisted `useWorkLedger` session snapshots across restarts.
 */
export function lookupWorkerOrigin(
  query: WorkerOriginLookupQuery | string,
): WorkerOriginRecord | null {
  const normalizedQuery: WorkerOriginLookupQuery =
    typeof query === 'string'
      ? {
          sessionKey: query,
          dispatchId: query,
          nativeSessionId: query,
          todoId: query,
        }
      : query;

  return (
    findTrackedWorkerOriginInMemory(normalizedQuery)
    ?? lookupWorkerOriginFromWorkLedger(normalizedQuery)
  );
}

export function listWorkerOriginsForBot(botId: string): WorkerOriginRecord[] {
  const lower = botId.trim().toLowerCase();
  if (!lower) return [];
  const results: WorkerOriginRecord[] = [];
  const seenKeys = new Set<string>();

  for (const record of workerOriginLedger) {
    if (record.originBotId.toLowerCase() !== lower) continue;
    const dedupeKey =
      record.dispatchId ?? record.sessionKey ?? record.nativeSessionId ?? record.todoId ?? '';
    if (dedupeKey) seenKeys.add(dedupeKey);
    results.push(record);
  }

  for (const session of useWorkLedger.getState().sessions) {
    if (!session.configSnapshotJson) continue;
    const meta = extractBotRoutingMeta(session.configSnapshotJson);
    if (!meta.originBotId || meta.originBotId.toLowerCase() !== lower) continue;
    const dedupeKey = session.nativeSessionId || session.todoId || session.id;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    results.push({
      dispatchId: null,
      incarnation: null,
      sessionKey: null,
      nativeSessionId: session.nativeSessionId,
      todoId: session.todoId,
      originBotId: meta.originBotId,
      originThreadId: meta.originThreadId,
      originAcpSessionKey: meta.originAcpSessionKey,
      workspaceRoot: session.workspaceRoot,
      hopCount: meta.hopCount,
      registeredAt: session.createdAt,
      updatedAt: session.updatedAt,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// 1. Lightweight Bot -> Worker Dispatch
// ---------------------------------------------------------------------------

function resolveWorkerRuntimeAndAgent(
  originBot: BotProfileRecord,
  input: Pick<StartLightweightBotWorkerInput, 'runtime' | 'agentId'>,
): { runtime: BotWorkerRuntime; agentId: string | null } {
  const acpAgents = useAcpAgents.getState().agents;
  const explicitAgentId = normalizeOptionalString(input.agentId);
  const botAgentId = normalizeOptionalString(originBot.engineAgentId);
  const enabledAcpAgentId = acpAgents.find((agent) => agent.enabled)?.id ?? acpAgents[0]?.id ?? null;

  const chosenRuntime: BotWorkerRuntime =
    input.runtime
    ?? (explicitAgentId
      ? 'acp'
      : originBot.engineKind === 'acp' || Boolean(botAgentId) || Boolean(enabledAcpAgentId)
        ? 'acp'
        : 'codex');

  if (chosenRuntime === 'codex') {
    return { runtime: 'codex', agentId: null };
  }

  const resolvedAgentId = explicitAgentId ?? botAgentId ?? enabledAcpAgentId;
  if (!resolvedAgentId) {
    throw new Error('No ACP agent is configured for worker dispatch.');
  }
  return { runtime: 'acp', agentId: resolvedAgentId };
}

/**
 * Dispatches an isolated Worker session on behalf of an active Bot in ONE call:
 * - Refuses missing or paused Bots
 * - Enforces nested worker dispatch depth cap (`NESTED_WORKER_MAX_DEPTH = 4`)
 * - Caps autonomy against `originBot.permissionMode` via `capDelegationAutonomy`
 * - Auto-creates a lightweight private WorkCard when `todoId` is omitted
 * - Optionally prepares an isolated Git worktree (`isolateWorktree: true`)
 * - Starts the ACP or Codex worker via drivers, tags `configSnapshotJson` with Bot
 *   routing metadata, links the workspace on `originBot`, and registers worker origin
 */
export async function startLightweightBotWorker(
  input: StartLightweightBotWorkerInput,
): Promise<StartLightweightBotWorkerResult> {
  const title = input.title.trim();
  const prompt = input.prompt.trim();
  if (!title) throw new Error('Worker dispatch title must not be empty.');
  if (!prompt) throw new Error('Worker dispatch prompt must not be empty.');
  const baseWorkspaceRoot = assertSafeWorkspaceRoot(input.workspaceRoot, 'Worker dispatch');

  const dispatchDepth = normalizeNonNegativeInt(input.dispatchDepth, 0);
  assertDispatchDepthAllowed(dispatchDepth);

  const accountScope = normalizeScope(input.accountScope);
  const bots = await ensureBotsHydratedForScope(accountScope);
  const originBot = resolveBotProfileByRef(bots, input.originBotId);
  if (!originBot) {
    throw new Error(`Origin bot not found: "${input.originBotId}".`);
  }
  if (originBot.paused) {
    throw new Error(
      `Origin bot "${originBot.name}" (${originBot.id}) is paused and cannot dispatch workers.`,
    );
  }

  const effectiveAutonomy = capDelegationAutonomy(input.autonomyMode, originBot.permissionMode);
  const { runtime, agentId } = resolveWorkerRuntimeAndAgent(originBot, input);
  const hopCount = normalizeNonNegativeInt(input.hopCount, 0);
  const originThreadId =
    input.originThreadId !== undefined
      ? normalizeOptionalString(input.originThreadId)
      : originBot.activeChatThreadId;
  const originAcpSessionKey =
    input.originAcpSessionKey !== undefined
      ? normalizeOptionalString(input.originAcpSessionKey)
      : originBot.activeAcpSessionKey;

  const ledger = useWorkLedger.getState();
  const cleanedAcceptance = (input.acceptance ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const effectiveAcceptance =
    cleanedAcceptance.length > 0
      ? cleanedAcceptance
      : [
          t('agent.reminder.workerSuccess', { title, bot: originBot.name }),
        ];

  let card: NativeWorkCard;
  const explicitTodoId = normalizeOptionalString(input.todoId);
  if (explicitTodoId) {
    const found = ledger.cards.find((item) => item.id === explicitTodoId);
    if (!found) {
      throw new Error(`Target WorkCard not found: "${explicitTodoId}".`);
    }
    card = found;
  } else {
    card = await ledger.createCard({
      requestId: normalizeOptionalString(input.requestId) ?? createUuid(`bot-worker-${originBot.slug}`),
      title,
      note: t('agent.reminder.workerNote', { bot: originBot.name, repo: baseWorkspaceRoot.split(/[\\/]/).pop() || baseWorkspaceRoot }),
      priority: 2,
      stage: 'in_progress',
      goal: (input.displayGoal?.trim() || prompt).slice(0, 600),
      ownerKind: 'ai_dispatched',
      autonomyMode: effectiveAutonomy,
      visibility: 'private',
      acceptance: effectiveAcceptance,
      enroll: true,
      source: 'manual',
    });

    const hasWorkspaceLink = useWorkLedger
      .getState()
      .links.some(
        (link) =>
          link.todoId === card.id
          && link.kind === 'kanban_card'
          && link.stateSnapshot === 'workspace',
      );
    if (!hasWorkspaceLink) {
      await useWorkLedger
        .getState()
        .upsertLink({
          todoId: card.id,
          kind: 'kanban_card',
          externalId: card.id,
          project: card.state.projectKey,
          repo: baseWorkspaceRoot,
          rid: card.rid,
          headSha: null,
          title: t('agent.reminder.project', { path: baseWorkspaceRoot }),
          webUrl: null,
          stateSnapshot: 'workspace',
        })
        .catch(() => undefined);
    }
  }

  let effectiveWorkspaceRoot = baseWorkspaceRoot;
  let worktree: NativeManagedWorktreeInfo | null = null;
  if (input.isolateWorktree === true) {
    const slug = sanitizeBranchSegment(`bot-${originBot.slug}-${card.id.slice(0, 8)}`);
    const branchName = `ai/${slug}`;
    worktree = await activeDrivers.prepareWorktree({
      repoRoot: baseWorkspaceRoot,
      branchName,
      slug,
    });
    effectiveWorkspaceRoot = worktree.worktreePath;

    await useWorkLedger
      .getState()
      .upsertLink({
        todoId: card.id,
        kind: 'git_branch',
        externalId: worktree.branch,
        project: card.adoProject,
        repo: null,
        rid: card.rid,
        headSha: worktree.headSha,
        title: t('agent.reminder.branchCreated', { branch: worktree.branch }),
        webUrl: null,
        stateSnapshot: 'isolated_worktree',
      })
      .catch(() => undefined);
  }

  const dispatchId = createUuid(`bot-dispatch-${originBot.slug}`);
  const incarnation = createUuid('inc');

  const renderedSpec = renderDispatchSpec({
    title,
    goal: prompt,
    acceptance: card.state.acceptance.length > 0 ? card.state.acceptance : effectiveAcceptance,
    boundaries: [
      ...card.state.boundaries,
      `Originating Bot: ${originBot.name} (${originBot.id}); effective autonomy_mode=${effectiveAutonomy}.`,
      'Report completion, questions, or blockers back via DispatchMailbox when done.',
    ],
    evidence: [],
  });

  let sessionKey: string | null = null;
  let nativeSessionId: string;
  let stopReason: string | undefined;

  // Pre-register origin & authority BEFORE spawning so callbacks fired during the
  // worker's initial turn (`waiting_approval`, `error`, or `running -> ready` inside
  // `sendPrompt`) resolve the originating Bot immediately.
  const previousTodoOrigin = findTrackedWorkerOriginInMemory({ todoId: card.id });
  let preRegisteredOrigin = registerWorkerOrigin({
    dispatchId,
    incarnation,
    todoId: card.id,
    originBotId: originBot.id,
    originThreadId,
    originAcpSessionKey,
    workspaceRoot: effectiveWorkspaceRoot,
    hopCount,
  });

  await activeDrivers
    .registerDispatchAuthority({
      dispatchId,
      taskId: card.id,
      expectedIncarnation: incarnation,
      expectedSessionId: null,
      expectedPaneKey: null,
      depth: dispatchDepth,
    })
    .catch(() => undefined);

  try {
    if (runtime === 'acp') {
      const spawned = await activeDrivers.startAcpWorker({
        agentId: agentId!,
        workspaceRoot: effectiveWorkspaceRoot,
        prompt: renderedSpec,
        title,
        todoId: card.id,
        autonomyMode: effectiveAutonomy,
        onSessionStarted: ({ sessionKey: startedKey, nativeSessionId: startedNativeId }) => {
          preRegisteredOrigin = registerWorkerOrigin({
            dispatchId,
            incarnation,
            sessionKey: startedKey,
            nativeSessionId: startedNativeId,
            todoId: card.id,
            originBotId: originBot.id,
            originThreadId,
            originAcpSessionKey,
            workspaceRoot: effectiveWorkspaceRoot,
            hopCount,
          });
        },
      });
      sessionKey = spawned.sessionKey;
      nativeSessionId = spawned.nativeSessionId;
      stopReason = spawned.stopReason;
    } else {
      const spawned = await activeDrivers.startCodexWorker({
        workspaceRoot: effectiveWorkspaceRoot,
        prompt: renderedSpec,
        title,
        todoId: card.id,
      });
      nativeSessionId = spawned.threadId;
    }
  } catch (error) {
    removeWorkerOriginRecord(preRegisteredOrigin);
    if (previousTodoOrigin) {
      indexWorkerOrigin(previousTodoOrigin);
    }
    throw error;
  }

  await activeDrivers
    .registerDispatchAuthority({
      dispatchId,
      taskId: card.id,
      expectedIncarnation: incarnation,
      expectedSessionId: nativeSessionId,
      expectedPaneKey: sessionKey,
      depth: dispatchDepth,
    })
    .catch(() => undefined);

  const botRoutingMeta: BotRoutingMeta = {
    originBotId: originBot.id,
    targetBotId: originBot.id,
    originThreadId,
    originAcpSessionKey,
    hopCount,
    handoffKind: 'worker_completion',
    workspaceRoot: effectiveWorkspaceRoot,
  };

  const existingLedgerSession = useWorkLedger
    .getState()
    .sessions.find(
      (session) =>
        session.runtime === (runtime === 'acp' ? 'acp' : 'pi')
        && session.nativeSessionId === nativeSessionId,
    );

  let workSession: NativeWorkSessionRecord | null = null;
  if (!existingLedgerSession || !isNativeHostSession(existingLedgerSession)) {
    const configSnapshotJson = mergeConfigSnapshotJson(
      existingLedgerSession?.configSnapshotJson,
      {
        originBotId: originBot.id,
        originThreadId,
        originAcpSessionKey,
        hopCount,
        dispatchId,
        incarnation,
        sessionKey,
        autonomyMode: effectiveAutonomy,
        botRouting: botRoutingMeta,
        ...(agentId ? { agentId } : {}),
        ...(worktree ? { isolatedWorktree: true, branch: worktree.branch } : {}),
      },
    );

    workSession = await useWorkLedger
      .getState()
      .upsertSession({
        todoId: card.id,
        visibility: card.state.visibility,
        runtime: runtime === 'acp' ? 'acp' : 'pi',
        origin: 'rocketx_managed',
        nativeSessionId,
        sourceScope: existingLedgerSession?.sourceScope,
        title,
        workspaceRoot: effectiveWorkspaceRoot,
        environmentId: card.state.environmentId,
        accountScope,
        controlEndpoint:
          runtime === 'acp'
            ? `acp://${agentId}/${nativeSessionId}`
            : 'pi-app-server://local',
        controlMode: 'controllable',
        controlReason: 'owned_live_controller',
        hostDeviceId: agentDeviceId(),
        writerLeaseOwner: 'rocketx:local',
        writerLeaseExpiresAt: null,
        runtimeStatus:
          stopReason === 'cancelled' ? 'interrupted' : stopReason ? 'idle' : 'running',
        configSnapshotJson,
        lastEventSeq: (existingLedgerSession?.lastEventSeq ?? 0) + 1,
        lastTurnId: existingLedgerSession?.lastTurnId ?? null,
      })
      .catch(() => null);
  }

  const origin = registerWorkerOrigin({
    dispatchId,
    incarnation,
    sessionKey,
    nativeSessionId,
    todoId: card.id,
    originBotId: originBot.id,
    originThreadId,
    originAcpSessionKey,
    workspaceRoot: effectiveWorkspaceRoot,
    hopCount,
  });

  const latestOriginBot =
    useBotProfiles.getState().bots.find((bot) => bot.id === originBot.id) ?? originBot;
  const linkedUpdate = appendUniqueWorkspace(latestOriginBot.linkedWorkspaces, baseWorkspaceRoot);
  if (linkedUpdate.changed) {
    await useBotProfiles.getState().updateBot(accountScope, {
      botId: originBot.id,
      linkedWorkspaces: linkedUpdate.next,
    });
  }

  return {
    dispatchId,
    incarnation,
    todoId: card.id,
    card,
    runtime,
    agentId,
    autonomyMode: effectiveAutonomy,
    workspaceRoot: effectiveWorkspaceRoot,
    baseWorkspaceRoot,
    isolatedWorktree: Boolean(worktree),
    worktree,
    sessionKey,
    nativeSessionId,
    workSession,
    origin,
  };
}

// ---------------------------------------------------------------------------
// 2. Worker -> Bot Callback
// ---------------------------------------------------------------------------

/**
 * Posts a `worker_done`, `escalation`, or `ask` callback message to DispatchMailbox
 * targeting the Worker's originating Bot, preserving `originThreadId`,
 * `originAcpSessionKey`, `hopCount`, and fenced lifecycle authority fields.
 */
export async function emitWorkerMailboxCallback(
  input: EmitWorkerMailboxCallbackInput,
): Promise<EmitWorkerMailboxCallbackResult> {
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Worker mailbox callback summary must not be empty.');
  }

  const tracked = lookupWorkerOrigin({
    dispatchId: input.dispatchId,
    sessionKey: input.sessionKey,
    nativeSessionId: input.nativeSessionId,
    todoId: input.todoId ?? input.taskId,
  });

  const originBotId = normalizeOptionalString(input.originBotId) ?? tracked?.originBotId ?? null;
  if (!originBotId) {
    throw new Error(
      'Cannot emit worker mailbox callback: originBotId is missing and no tracked worker origin matched.',
    );
  }

  const kind: WorkerCallbackKind = input.kind ?? 'worker_done';
  const defaultStatus: NonNullable<EmitWorkerMailboxCallbackInput['status']> =
    kind === 'escalation' ? 'blocked' : kind === 'ask' ? 'needs_input' : 'completed';
  const originThreadId =
    input.originThreadId !== undefined
      ? normalizeOptionalString(input.originThreadId)
      : (tracked?.originThreadId ?? null);
  const originAcpSessionKey =
    input.originAcpSessionKey !== undefined
      ? normalizeOptionalString(input.originAcpSessionKey)
      : (tracked?.originAcpSessionKey ?? null);
  const workspaceRoot =
    normalizeOptionalString(input.workspaceRoot) ?? tracked?.workspaceRoot ?? null;
  const hopCount =
    typeof input.hopCount === 'number' && Number.isFinite(input.hopCount) && input.hopCount >= 0
      ? Math.floor(input.hopCount)
      : (tracked?.hopCount ?? 0);

  const workerId =
    normalizeOptionalString(input.workerId)
    ?? normalizeOptionalString(input.sessionKey)
    ?? normalizeOptionalString(input.nativeSessionId)
    ?? tracked?.sessionKey
    ?? tracked?.nativeSessionId
    ?? 'worker';
  const taskId =
    normalizeOptionalString(input.taskId)
    ?? normalizeOptionalString(input.todoId)
    ?? tracked?.todoId
    ?? `worker-task:${workerId}`;
  const dispatchId =
    normalizeOptionalString(input.dispatchId)
    ?? tracked?.dispatchId
    ?? `worker-dispatch:${taskId}`;
  const incarnation = normalizeOptionalString(input.incarnation) ?? tracked?.incarnation ?? null;
  const sessionId =
    normalizeOptionalString(input.nativeSessionId)
    ?? tracked?.nativeSessionId
    ?? normalizeOptionalString(input.sessionKey)
    ?? tracked?.sessionKey
    ?? null;
  const paneKey = normalizeOptionalString(input.paneKey) ?? tracked?.sessionKey ?? null;

  const baseEnvelope = buildWorkerCompletionEnvelope({
    originBotId,
    originThreadId,
    originAcpSessionKey,
    workerId,
    workspaceRoot,
    summary,
    detail: input.detail ?? null,
    status: input.status ?? defaultStatus,
    changedFiles: input.changedFiles,
    verificationSummary: input.verificationSummary ?? null,
    hopCount,
  });

  const envelope: BotMailboxEnvelope = {
    ...baseEnvelope,
    kind,
  };

  const message = await activeDrivers.sendMailboxMessage({
    threadId: normalizeOptionalString(input.threadId),
    taskId,
    dispatchId,
    kind,
    senderId: workerId,
    recipientId: envelope.recipientId,
    incarnation,
    sessionId,
    paneKey,
    bodyJson: envelope.bodyJson,
  });

  return {
    message,
    envelope,
    originBotId,
  };
}

// ---------------------------------------------------------------------------
// 3. Bot <-> Bot Collaboration
// ---------------------------------------------------------------------------

function mapBotToBotKind(
  rawKind: BotToBotMessageKind | undefined,
): {
  mailboxKind: Extract<MailboxMessageKind, 'ask' | 'reply' | 'escalation' | 'gate'>;
  collaborationKind: BotCollaborationKind | null;
} {
  switch (rawKind) {
    case 'handoff':
      return { mailboxKind: 'gate', collaborationKind: 'handoff' };
    case 'status':
      return { mailboxKind: 'reply', collaborationKind: 'status' };
    case 'question':
    case undefined:
      return { mailboxKind: 'ask', collaborationKind: 'question' };
    case 'ask':
    case 'reply':
    case 'escalation':
    case 'gate':
      return { mailboxKind: rawKind, collaborationKind: null };
  }
}

/**
 * Sends a loop-bounded Bot-to-Bot message via DispatchMailbox:
 * - Resolves target Bot by `id`, `slug`, or case-insensitive `name`
 * - Refuses missing/paused Bots and self-loops
 * - Enforces `hopCount + 1 <= maxHops` (`DEFAULT_BOT_WAKEUP_MAX_HOPS = 4`)
 */
export async function sendBotToBotMessage(
  input: SendBotToBotMessageInput,
): Promise<SendBotToBotMessageResult> {
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Bot-to-Bot message summary must not be empty.');
  }

  const accountScope = normalizeScope(input.accountScope);
  const bots = await ensureBotsHydratedForScope(accountScope);
  const originBot = resolveBotProfileByRef(bots, input.originBotId);
  if (!originBot) {
    throw new Error(`Origin bot not found: "${input.originBotId}".`);
  }
  if (originBot.paused) {
    throw new Error(
      `Origin bot "${originBot.name}" (${originBot.id}) is paused and cannot send Bot-to-Bot messages.`,
    );
  }

  const targetBot = resolveBotProfileByRef(bots, input.targetBot);
  if (!targetBot) {
    throw new Error(`Target bot not found: "${input.targetBot}".`);
  }
  if (targetBot.paused) {
    throw new Error(
      `Target bot "${targetBot.name}" (${targetBot.id}) is paused and cannot receive messages.`,
    );
  }
  if (originBot.id === targetBot.id) {
    throw new Error(`Bot "${originBot.id}" cannot send a Bot-to-Bot message to itself.`);
  }

  const maxHops =
    typeof input.maxHops === 'number' && Number.isFinite(input.maxHops) && input.maxHops >= 0
      ? Math.floor(input.maxHops)
      : DEFAULT_BOT_WAKEUP_MAX_HOPS;
  const currentHopCount = normalizeNonNegativeInt(input.hopCount, 0);
  const nextHopCount = currentHopCount + 1;
  if (nextHopCount > maxHops) {
    throw new Error(
      `Bot-to-Bot hop limit exceeded (${nextHopCount} > ${maxHops}); message blocked to prevent loops.`,
    );
  }

  const { mailboxKind, collaborationKind } = mapBotToBotKind(input.kind);
  const originThreadId =
    input.originThreadId !== undefined
      ? normalizeOptionalString(input.originThreadId)
      : originBot.activeChatThreadId;
  const originAcpSessionKey =
    input.originAcpSessionKey !== undefined
      ? normalizeOptionalString(input.originAcpSessionKey)
      : originBot.activeAcpSessionKey;
  const workspaceRoot = normalizeOptionalString(input.workspaceRoot);

  const built = buildBotToBotEnvelope({
    originBotId: originBot.id,
    targetBotId: targetBot.id,
    originThreadId,
    originAcpSessionKey,
    workspaceRoot,
    kind: mailboxKind,
    summary,
    detail: input.detail ?? null,
    hopCount: nextHopCount,
  });

  const body: Record<string, unknown> = collaborationKind
    ? { ...built.body, collaborationKind }
    : built.body;
  const bodyJson = JSON.stringify(body);
  const envelope: BotMailboxEnvelope = {
    ...built,
    body,
    bodyJson,
  };

  const now = activeDrivers.now();
  const taskId =
    normalizeOptionalString(input.taskId) ?? `bot-collab:${originBot.slug}:${targetBot.slug}`;
  const dispatchId =
    normalizeOptionalString(input.dispatchId)
    ?? `bot-collab:${originBot.slug}:${targetBot.slug}:${now}`;

  const message = await activeDrivers.sendMailboxMessage({
    threadId: normalizeOptionalString(input.threadId),
    taskId,
    dispatchId,
    kind: envelope.kind,
    senderId: originBot.id,
    recipientId: envelope.recipientId,
    bodyJson: envelope.bodyJson,
  });

  return {
    message,
    envelope,
    originBot,
    targetBot,
    hopCount: nextHopCount,
  };
}

// ---------------------------------------------------------------------------
// 4. Workspace / Worker Handover
// ---------------------------------------------------------------------------

/**
 * Hands over a workspace (and optional active Worker session / WorkCard) from one
 * Bot to another:
 * - Links `workspaceRoot` into `targetBot.linkedWorkspaces`
 * - Rebinds the optional `workerSessionKey` / `nativeSessionId` / `todoId` to `targetBot`
 *   in the worker origin tracker (and updates non-native-host `workLedger` snapshot)
 * - Posts a `buildWorkspaceHandoverEnvelope` message to DispatchMailbox so `targetBot` wakes
 */
export async function handoverWorkspaceToBot(
  input: HandoverWorkspaceToBotInput,
): Promise<HandoverWorkspaceToBotResult> {
  const workspaceRoot = assertSafeWorkspaceRoot(input.workspaceRoot, 'Workspace handover');
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Workspace handover requires a non-empty summary.');
  }

  const accountScope = normalizeScope(input.accountScope);
  const bots = await ensureBotsHydratedForScope(accountScope);
  const originBot = resolveBotProfileByRef(bots, input.originBotId);
  if (!originBot) {
    throw new Error(`Origin bot not found: "${input.originBotId}".`);
  }
  if (originBot.paused) {
    throw new Error(
      `Origin bot "${originBot.name}" (${originBot.id}) is paused and cannot hand over workspaces.`,
    );
  }

  const targetBot = resolveBotProfileByRef(bots, input.targetBot);
  if (!targetBot) {
    throw new Error(`Target bot not found: "${input.targetBot}".`);
  }
  if (targetBot.paused) {
    throw new Error(
      `Target bot "${targetBot.name}" (${targetBot.id}) is paused and cannot accept workspace handover.`,
    );
  }
  if (originBot.id === targetBot.id) {
    throw new Error(`Bot "${originBot.id}" cannot hand over a workspace to itself.`);
  }

  const maxHops =
    typeof input.maxHops === 'number' && Number.isFinite(input.maxHops) && input.maxHops >= 0
      ? Math.floor(input.maxHops)
      : DEFAULT_BOT_WAKEUP_MAX_HOPS;
  const currentHopCount = normalizeNonNegativeInt(input.hopCount, 0);
  const nextHopCount = currentHopCount + 1;
  if (nextHopCount > maxHops) {
    throw new Error(
      `Workspace handover hop limit exceeded (${nextHopCount} > ${maxHops}); handover blocked to prevent loops.`,
    );
  }

  const linkedUpdate = appendUniqueWorkspace(targetBot.linkedWorkspaces, workspaceRoot);
  const updatedTargetBot = linkedUpdate.changed
    ? await useBotProfiles.getState().updateBot(accountScope, {
        botId: targetBot.id,
        linkedWorkspaces: linkedUpdate.next,
      })
    : targetBot;

  const workerSessionKey = normalizeOptionalString(input.workerSessionKey);
  const nativeSessionId = normalizeOptionalString(input.nativeSessionId);
  const todoId = normalizeOptionalString(input.todoId);
  let reboundOrigin: WorkerOriginRecord | null = null;

  if (workerSessionKey || nativeSessionId || todoId) {
    const existing = lookupWorkerOrigin({
      sessionKey: workerSessionKey,
      nativeSessionId,
      todoId,
    });
    reboundOrigin = registerWorkerOrigin({
      dispatchId: existing?.dispatchId ?? null,
      incarnation: existing?.incarnation ?? null,
      sessionKey: workerSessionKey ?? existing?.sessionKey ?? null,
      nativeSessionId: nativeSessionId ?? existing?.nativeSessionId ?? null,
      todoId: todoId ?? existing?.todoId ?? null,
      originBotId: updatedTargetBot.id,
      originThreadId: updatedTargetBot.activeChatThreadId,
      originAcpSessionKey: updatedTargetBot.activeAcpSessionKey,
      workspaceRoot,
      hopCount: nextHopCount,
    });

    const ledgerSessions = useWorkLedger.getState().sessions;
    const matchedSession = ledgerSessions.find(
      (session) =>
        !isNativeHostSession(session)
        && ((nativeSessionId && session.nativeSessionId === nativeSessionId)
          || (todoId && session.todoId === todoId)),
    );
    if (matchedSession) {
      await useWorkLedger
        .getState()
        .upsertSession({
          todoId: matchedSession.todoId,
          visibility: matchedSession.visibility,
          runtime: matchedSession.runtime,
          origin: matchedSession.origin,
          nativeSessionId: matchedSession.nativeSessionId,
          sourceScope: matchedSession.sourceScope,
          title: matchedSession.title,
          workspaceRoot: matchedSession.workspaceRoot,
          environmentId: matchedSession.environmentId,
          accountScope: matchedSession.accountScope,
          controlEndpoint: matchedSession.controlEndpoint,
          controlMode: matchedSession.controlMode,
          controlReason: matchedSession.controlReason,
          hostDeviceId: matchedSession.hostDeviceId,
          writerLeaseOwner: matchedSession.writerLeaseOwner,
          writerLeaseExpiresAt: matchedSession.writerLeaseExpiresAt,
          runtimeStatus: matchedSession.runtimeStatus,
          configSnapshotJson: mergeConfigSnapshotJson(matchedSession.configSnapshotJson, {
            originBotId: updatedTargetBot.id,
            originThreadId: updatedTargetBot.activeChatThreadId,
            originAcpSessionKey: updatedTargetBot.activeAcpSessionKey,
            hopCount: nextHopCount,
          }),
          lastEventSeq: matchedSession.lastEventSeq,
          lastTurnId: matchedSession.lastTurnId,
        })
        .catch(() => undefined);
    }
  }

  const originThreadId =
    input.originThreadId !== undefined
      ? normalizeOptionalString(input.originThreadId)
      : originBot.activeChatThreadId;
  const originAcpSessionKey =
    input.originAcpSessionKey !== undefined
      ? normalizeOptionalString(input.originAcpSessionKey)
      : originBot.activeAcpSessionKey;

  const envelope = buildWorkspaceHandoverEnvelope({
    originBotId: originBot.id,
    targetBotId: updatedTargetBot.id,
    originThreadId,
    originAcpSessionKey,
    workspaceRoot,
    branch: input.branch ?? null,
    kind: 'ask',
    summary,
    detail: input.detail ?? null,
    nextSteps: input.nextSteps,
    hopCount: nextHopCount,
  });

  const now = activeDrivers.now();
  const message = await activeDrivers.sendMailboxMessage({
    taskId: todoId ?? `handover:${updatedTargetBot.slug}`,
    dispatchId: `handover:${originBot.slug}:${updatedTargetBot.slug}:${now}`,
    kind: envelope.kind,
    senderId: originBot.id,
    recipientId: envelope.recipientId,
    bodyJson: envelope.bodyJson,
  });

  return {
    message,
    envelope,
    originBot,
    targetBot: updatedTargetBot,
    reboundOrigin,
    hopCount: nextHopCount,
  };
}

// ---------------------------------------------------------------------------
// 5. Event-Driven Auto-Wakeup Poller
// ---------------------------------------------------------------------------

function getOrCreateRouterState(scope: string): BotWakeupRouterState {
  let state = routerStateByScope.get(scope);
  if (!state) {
    state = createBotWakeupRouterState(DEFAULT_BOT_WAKEUP_MAX_HOPS);
    routerStateByScope.set(scope, state);
  }
  return state;
}

function getOrCreateFailureMap(scope: string): Map<string, number> {
  let map = failureAttemptsByScope.get(scope);
  if (!map) {
    map = new Map<string, number>();
    failureAttemptsByScope.set(scope, map);
  }
  return map;
}

function boundRouterProcessedIds(state: BotWakeupRouterState): BotWakeupRouterState {
  if (state.processedIds.size <= MAX_PROCESSED_IDS_PER_SCOPE) return state;
  const trimmed = Array.from(state.processedIds).slice(-MAX_PROCESSED_IDS_PER_SCOPE);
  return {
    ...state,
    processedIds: new Set(trimmed),
  };
}

function matchBotForPausedCheck(
  bots: readonly BotProfileRecord[],
  ref: string | null,
  allowGenericRole: boolean,
): BotProfileRecord | null {
  const normalized = normalizeOptionalString(ref);
  if (!normalized) return null;
  const lower = normalized.toLowerCase();
  const stripped = lower.startsWith('bot:') ? lower.slice(4) : lower;

  for (const bot of bots) {
    if (bot.id.toLowerCase() === lower) return bot;
  }
  for (const bot of bots) {
    if (bot.slug.toLowerCase() === stripped) return bot;
  }
  if (allowGenericRole && GENERIC_COORDINATOR_ROLES.has(lower)) {
    return (
      bots.find((bot) => bot.id === BUILTIN_BUTLER_BOT_ID)
      ?? bots.find((bot) => bot.isBuiltin)
      ?? null
    );
  }
  return null;
}

/**
 * Checks whether a message was skipped solely because its resolved Bot is currently
 * `paused` (so we keep it unprocessed and wake the Bot once unpaused) rather than
 * being deterministically unroutable / terminal / hop-exceeded.
 */
function isSkippedOnlyBecauseBotPaused(
  message: BotWakeupMailboxInput,
  bots: readonly BotProfileRecord[],
  maxHops: number,
): boolean {
  if (!message.id || message.status === 'resolved' || message.status === 'rejected_stale') {
    return false;
  }
  const fromMeta = extractBotRoutingMeta(message.metadataJson);
  const fromBody = extractBotRoutingMeta(message.bodyJson);
  const meta: BotRoutingMeta = {
    originBotId: fromMeta.originBotId ?? fromBody.originBotId,
    targetBotId: fromMeta.targetBotId ?? fromBody.targetBotId,
    originThreadId: fromMeta.originThreadId ?? fromBody.originThreadId,
    originAcpSessionKey: fromMeta.originAcpSessionKey ?? fromBody.originAcpSessionKey,
    hopCount: Math.max(fromMeta.hopCount, fromBody.hopCount),
    handoffKind: fromMeta.handoffKind ?? fromBody.handoffKind,
    workspaceRoot: fromMeta.workspaceRoot ?? fromBody.workspaceRoot,
  };
  if (meta.hopCount > maxHops) return false;

  let target: BotProfileRecord | null = null;
  if (meta.targetBotId) {
    target = matchBotForPausedCheck(bots, meta.targetBotId, false);
  } else {
    const explicitRecipient = matchBotForPausedCheck(bots, message.recipientId, false);
    if (
      explicitRecipient
      && (!meta.originBotId || explicitRecipient.id !== meta.originBotId)
      && meta.handoffKind === 'bot_to_bot'
    ) {
      target = explicitRecipient;
    } else if (meta.originBotId) {
      target = matchBotForPausedCheck(bots, meta.originBotId, false);
    } else if (message.toRole) {
      target = matchBotForPausedCheck(bots, message.toRole, true);
    } else if (message.recipientId) {
      target = matchBotForPausedCheck(bots, message.recipientId, true);
    }
  }
  return Boolean(target?.paused);
}

function displayWakeupSummary(directive: BotWakeupDirective): string {
  // Keep the original execution envelope in the mailbox and model context.
  if (directive.kind === 'gate' && directive.senderId === 'rocketx:veto_daemon'
    && directive.dispatchId.startsWith('veto-exec:')) {
    const approval = directive.summary.match(/^\[Veto Window Approved\] (external_reply|git_push_pr): (.+)$/s);
    if (approval) return t(approval[1] === 'external_reply' ? 'agent.reminder.checkReply' : 'agent.reminder.checkPush', {
      detail: approval[2],
    });
  }
  return directive.summary || t('agent.reminder.delivery');
}

function buildWakeupAttentionItem(
  directive: BotWakeupDirective,
  now: number,
  fallbackReason?: string,
): AttentionItem {
  const eventLabel = t(directive.kind === 'gate' || directive.kind === 'escalation' ? 'agent.reminder.confirm'
    : directive.handoffKind === 'workspace_handover' ? 'agent.reminder.takeover'
    : directive.kind === 'ask' ? 'agent.reminder.question'
    : directive.kind === 'worker_done' ? 'agent.reminder.taskReport' : 'agent.reminder.newMessage');

  const isUrgent =
    Boolean(fallbackReason) || directive.kind === 'escalation' || directive.kind === 'gate';
  const bucket: AttentionItem['bucket'] =
    isUrgent || directive.kind === 'ask' ? 'needs_you' : 'done';
  const severity: AttentionItem['severity'] = isUrgent
    ? 'high'
    : directive.kind === 'ask'
      ? 'medium'
      : 'info';

  return {
    id: `bot-wakeup:${directive.botId}:${directive.messageId}`,
    sourceKind: isUrgent ? 'butler_approval' : 'work_card',
    bucket,
    severity,
    title: `${directive.botName} · ${eventLabel}`,
    summary: [displayWakeupSummary(directive), fallbackReason].filter(Boolean).join(' '),
    workspaceRoot: directive.workspaceRoot,
    provider: `bot:${directive.botSlug}`,
    targetView: directive.engineKind === 'acp' ? 'acp-hub' : 'conversation',
    targetId: directive.botId,
    requestId: directive.messageId,
    stateStartedAt: directive.createdAt || now,
    updatedAt: now,
  };
}

async function fetchCandidateMailboxMessages(): Promise<MailboxMessageRecord[]> {
  const recent = await activeDrivers.listMailboxMessages({ limit: MAILBOX_POLL_LIMIT });
  const byId = new Map<string, MailboxMessageRecord>();
  for (const msg of recent) {
    if (msg?.id) byId.set(msg.id, msg);
  }

  // Only perform a supplementary status-filtered query if the recent page hit its cap,
  // ensuring older pending asks/escalations are never starved by resolved history.
  if (recent.length >= MAILBOX_POLL_LIMIT) {
    const pending = await activeDrivers.listMailboxMessages({
      status: 'pending',
      limit: MAILBOX_PENDING_SUPPLEMENT_LIMIT,
    });
    for (const msg of pending) {
      if (msg?.id && !byId.has(msg.id)) {
        byId.set(msg.id, msg);
      }
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

function emitBackgroundBotDesktopNotification(opts: {
  title: string;
  body: string;
  tag: string;
  botId?: string;
  openAttentionDrawer?: boolean;
}): void {
  try {
    if (!activeDrivers.isDesktop()) return;
    const title = opts.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);
    const body = opts.body.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 180);
    if (!title || !body) return;
    if (
      containsAnySecret(opts.title)
      || containsAnySecret(opts.body)
      || containsAnySecret(title)
      || containsAnySecret(body)
    ) {
      return;
    }
    const prefs = usePrefs.getState().prefs;
    const isWindowFocused =
      typeof document !== 'undefined' && typeof document.hasFocus === 'function'
        ? document.hasFocus()
        : false;
    const isViewingButler = useUI.getState().module === 'butler-view';
    if (
      !shouldFireProactiveDesktopNotification({
        desktopNotifications: prefs.desktopNotifications,
        muteFocusedConversations: prefs.muteFocusedConversations,
        isWindowFocused,
        isViewingButler,
      })
    ) {
      return;
    }
    void desktopNotify({
      title,
      body,
      tag: opts.tag,
      onClick: () => {
        if (typeof window !== 'undefined' && typeof window.focus === 'function') {
          window.focus();
        }
        if (opts.botId) {
          useBotProfiles.getState().selectBot(opts.botId);
        }
        useUI.getState().setModule('butler-view');
        if (opts.openAttentionDrawer) {
          useAgentAttention.getState().setDrawerOpen(true);
        }
      },
    }).catch(() => undefined);
  } catch {
    // Background desktop notifications must never disrupt wakeup routing or veto draining.
  }
}

async function deliverWakeupDirective(
  scope: string,
  directive: BotWakeupDirective,
): Promise<void> {
  if (directive.targetKind === 'codex_thread' && directive.targetThreadId) {
    await activeDrivers.wakeCodexThread({
      threadId: directive.targetThreadId,
      prompt: directive.prompt,
      workspaceRoot: directive.workspaceRoot,
      accountScope: scope,
      directive,
    });
    return;
  }

  if (directive.targetKind === 'acp_session' && directive.targetAcpSessionKey) {
    await activeDrivers.wakeAcpSession({
      sessionKey: directive.targetAcpSessionKey,
      prompt: directive.prompt,
      accountScope: scope,
      directive,
    });
    return;
  }

  activeDrivers.surfaceAttention(buildWakeupAttentionItem(directive, activeDrivers.now()));
}

function isPollStillCurrentForScope(epoch: number, scope: string): boolean {
  return epoch === runtimeEpoch && useBotProfiles.getState().accountScope === scope;
}

function isBridgeAckMessage(message: MailboxMessageRecord): boolean {
  return (
    message.kind === 'reply'
    && (message.recipientId === BRIDGE_ACK_RECIPIENT_ID || message.senderId === BRIDGE_ACK_SENDER_ID)
  );
}

function objectHasBridgeActionKey(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.includes('bridgeAction')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    if ('bridgeAction' in obj) return true;
    for (const key of ['metadata', 'meta']) {
      const nested = obj[key];
      if (nested && typeof nested === 'object' && !Array.isArray(nested) && 'bridgeAction' in nested) {
        return true;
      }
    }
    if (typeof obj.metadataJson === 'string' && objectHasBridgeActionKey(obj.metadataJson)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function hasRawBridgeActionMarker(message: DispatchMailboxMessageRecord): boolean {
  return (
    objectHasBridgeActionKey(message.metadataJson)
    || objectHasBridgeActionKey(message.bodyJson)
  );
}

function buildProposeCreateAttentionItem(
  parsed: ParsedProposeCreateBridgeAction,
  originBot: BotProfileRecord,
  createdAt: number,
  now: number,
): AttentionItem {
  const scope = !parsed.permissionMode ? '' : t(parsed.permissionMode === 'readonly'
    ? 'agent.reminder.scopeReadonly' : parsed.permissionMode === 'confirm'
      ? 'agent.reminder.scopeConfirm' : 'agent.reminder.scopeAuto');

  return {
    id: `bot-propose-create:${parsed.slug}:${parsed.messageId}`,
    sourceKind: 'butler_approval',
    bucket: 'needs_you',
    severity: 'high',
    title: t('agent.reminder.proposeTitle', { name: parsed.name }),
    summary: t('agent.reminder.proposeWhy', {
      from: originBot.name, name: parsed.name, slug: parsed.slug, purpose: parsed.purpose, scope,
    }),
    workspaceRoot: null,
    provider: `bot:${originBot.slug}`,
    targetView: 'conversation',
    targetId: originBot.id,
    requestId: parsed.messageId,
    stateStartedAt: createdAt || now,
    updatedAt: now,
  };
}

function buildBridgeFailureAttentionItem(
  parsed: ParsedBridgeActionEnvelope,
  originBot: BotProfileRecord | null,
  attempts: number,
  createdAt: number,
  now: number,
): AttentionItem {
  return {
    id: `bot-bridge-error:${parsed.kind}:${parsed.messageId}`,
    sourceKind: 'butler_approval',
    bucket: 'needs_you',
    severity: 'high',
    title: t('agent.reminder.couldNotStart', {
      bot: originBot?.name ?? t('agent.reminder.helper'),
      action: t(parsed.kind === 'propose_create' ? 'agent.reminder.add'
        : parsed.kind === 'handover_workspace' ? 'agent.reminder.handover' : 'agent.reminder.delegate'),
    }),
    summary: t('agent.reminder.startFailed', { count: attempts }),
    workspaceRoot: 'workspaceRoot' in parsed ? parsed.workspaceRoot : null,
    provider: `bot:${originBot?.slug ?? parsed.originBotId}`,
    targetView: originBot?.engineKind === 'acp' ? 'acp-hub' : 'conversation',
    targetId: originBot?.id ?? parsed.originBotId,
    requestId: parsed.messageId,
    stateStartedAt: createdAt || now,
    updatedAt: now,
  };
}

async function ackBridgeMailboxMessage(
  messageId: string,
  body: Record<string, unknown>,
): Promise<MailboxMessageRecord | null> {
  return activeDrivers
    .replyMailboxMessage({
      replyToId: messageId,
      senderId: BRIDGE_ACK_SENDER_ID,
      recipientId: BRIDGE_ACK_RECIPIENT_ID,
      bodyJson: JSON.stringify({
        bridgeAck: true,
        ...body,
      }),
    })
    .catch(() => null);
}

/**
 * Polls DispatchMailbox for actionable Bot wakeup messages and out-of-process
 * `rocketx_bot` MCP/CLI bridge actions (`delegate_worker`, `handover_workspace`,
 * `propose_create`), delivering fenced wakeup prompts to matching Bot sessions
 * (`codex_thread`, `acp_session`, or `bot_inbox_only` attention signals).
 *
 * - Guards against concurrent overlapping polls per `accountScope` using a per-call
 *   lock token so pre-reset polls cannot clear a newer poll's lock
 * - Hydrates cold/switched `useBotProfiles` stores first and never marks messages
 *   processed while `bots` is empty or after an account scope switch
 * - Inspects active messages with `parseBridgeActionEnvelope` BEFORE standard wakeup
 *   routing, acknowledging executed bridge actions via `replyMailboxMessage`
 * - Tracks processed message IDs via `BotWakeupRouterState` ONLY AFTER delivery
 *   succeeds or a message is deterministically skipped
 * - Bounds repeated delivery failures (`MAX_WAKEUP_DELIVERY_ATTEMPTS = 3`) so a
 *   single poison message never blocks other Bots or loops forever
 */
export async function pollAndDispatchBotWakeups(
  accountScope: string,
): Promise<BotWakeupPollResult> {
  const scope = normalizeScope(accountScope);
  if (inFlightScopes.has(scope)) {
    return { wokenCount: 0, skippedCount: 0, errors: [] };
  }

  const epoch = runtimeEpoch;
  const pollToken = Symbol(`bot-wakeup-poll:${scope}`);
  inFlightScopes.set(scope, pollToken);

  let wokenCount = 0;
  let skippedCount = 0;
  const errors: string[] = [];

  try {
    let botState = useBotProfiles.getState();
    if (botState.accountScope !== scope || botState.bots.length === 0) {
      await botState.hydrateBots(scope);
      if (!isPollStillCurrentForScope(epoch, scope)) {
        return { wokenCount: 0, skippedCount: 0, errors: [] };
      }
      botState = useBotProfiles.getState();
    }
    if (botState.bots.length === 0 || !isPollStillCurrentForScope(epoch, scope)) {
      return { wokenCount: 0, skippedCount: 0, errors: [] };
    }

    const messages = await fetchCandidateMailboxMessages();
    if (!isPollStillCurrentForScope(epoch, scope)) {
      return { wokenCount: 0, skippedCount: 0, errors: [] };
    }

    let routerState = getOrCreateRouterState(scope);
    const failureAttempts = getOrCreateFailureMap(scope);

    const markProcessed = (id: string) => {
      routerState = boundRouterProcessedIds(
        markWakeupMessageProcessed(routerState, id, activeDrivers.now()),
      );
      routerStateByScope.set(scope, routerState);
    };

    for (const message of messages) {
      if (!isPollStillCurrentForScope(epoch, scope)) {
        break;
      }

      const currentBotState = useBotProfiles.getState();
      if (currentBotState.accountScope !== scope || currentBotState.bots.length === 0) {
        break;
      }
      const bots = currentBotState.bots;

      if (!message.id || routerState.processedIds.has(message.id)) {
        skippedCount += 1;
        continue;
      }

      if (
        message.status === 'resolved'
        || message.status === 'rejected_stale'
        || isBridgeAckMessage(message)
      ) {
        markProcessed(message.id);
        skippedCount += 1;
        continue;
      }

      const bridgeAction = parseBridgeActionEnvelope(message);
      if (bridgeAction) {
        if (
          bridgeAction.accountScope
          && normalizeScope(bridgeAction.accountScope) !== scope
        ) {
          // Cross-account-scope fence: leave pending and unacked for the owning account scope.
          skippedCount += 1;
          continue;
        }

        const originBot = resolveBotProfileByRef(bots, bridgeAction.originBotId);
        if (!originBot) {
          if (
            bridgeAction.accountScope
            && normalizeScope(bridgeAction.accountScope) === scope
          ) {
            const skipAck = await ackBridgeMailboxMessage(message.id, {
              acknowledgedAction: bridgeAction.kind,
              status: 'skipped_missing_origin',
              summary: 'Skipped bridge action: originating Bot not found in account scope',
            });
            if (epoch !== runtimeEpoch) {
              break;
            }
            markProcessed(message.id);
            if (skipAck?.id) {
              markProcessed(skipAck.id);
            }
            skippedCount += 1;
            if (useBotProfiles.getState().accountScope !== scope) {
              break;
            }
            continue;
          }
          markProcessed(message.id);
          skippedCount += 1;
          continue;
        }
        if (originBot.paused) {
          // Keep pending without dropping so the action runs once the Bot resumes.
          skippedCount += 1;
          continue;
        }
        if (
          bridgeAction.kind === 'delegate_worker'
          && bridgeAction.hopCount > routerState.maxHops
        ) {
          const rejectAck = await ackBridgeMailboxMessage(message.id, {
            acknowledgedAction: 'delegate_worker',
            status: 'rejected_hop_limit',
            summary: 'Rejected delegate_worker bridge action: hop limit exceeded',
          });
          if (epoch !== runtimeEpoch) {
            break;
          }
          markProcessed(message.id);
          if (rejectAck?.id) {
            markProcessed(rejectAck.id);
          }
          skippedCount += 1;
          if (useBotProfiles.getState().accountScope !== scope) {
            break;
          }
          continue;
        }
        if (bridgeAction.kind === 'handover_workspace') {
          if ((bridgeAction.hopCount ?? 0) + 1 > routerState.maxHops) {
            const rejectAck = await ackBridgeMailboxMessage(message.id, {
              acknowledgedAction: 'handover_workspace',
              status: 'rejected_hop_limit',
              summary: 'Rejected handover_workspace bridge action: hop limit exceeded',
            });
            if (epoch !== runtimeEpoch) {
              break;
            }
            markProcessed(message.id);
            if (rejectAck?.id) {
              markProcessed(rejectAck.id);
            }
            skippedCount += 1;
            if (useBotProfiles.getState().accountScope !== scope) {
              break;
            }
            continue;
          }
          const targetBot = resolveBotProfileByRef(bots, bridgeAction.targetBot);
          if (targetBot?.paused) {
            // Keep pending without dropping until the target Bot is unpaused.
            skippedCount += 1;
            continue;
          }
        }

        if (!isPollStillCurrentForScope(epoch, scope)) {
          break;
        }

        try {
          let ackBody: Record<string, unknown>;
          if (bridgeAction.kind === 'delegate_worker') {
            const dispatched = await startLightweightBotWorker({
              originBotId: bridgeAction.originBotId,
              title: bridgeAction.title,
              prompt: bridgeAction.prompt,
              workspaceRoot: bridgeAction.workspaceRoot,
              agentId: bridgeAction.agentId,
              runtime: bridgeAction.runtime,
              autonomyMode: bridgeAction.autonomyMode,
              isolateWorktree: bridgeAction.isolateWorktree,
              todoId: bridgeAction.todoId,
              acceptance: bridgeAction.acceptance,
              hopCount: bridgeAction.hopCount,
              requestId: `bridge-delegate:${bridgeAction.messageId}`,
              accountScope: scope,
            });
            ackBody = {
              acknowledgedAction: 'delegate_worker',
              status: 'executed',
              summary: `Dispatched worker for "${bridgeAction.title}"`,
              workerDispatchId: dispatched.dispatchId,
              todoId: dispatched.todoId,
              runtime: dispatched.runtime,
              autonomyMode: dispatched.autonomyMode,
              sessionKey: dispatched.sessionKey,
              nativeSessionId: dispatched.nativeSessionId,
            };
          } else if (bridgeAction.kind === 'handover_workspace') {
            const handoverSummary =
              bridgeAction.summary?.trim()
              || `Workspace handover for ${bridgeAction.workspaceRoot}`;
            const handedOver = await handoverWorkspaceToBot({
              originBotId: bridgeAction.originBotId,
              targetBot: bridgeAction.targetBot,
              workspaceRoot: bridgeAction.workspaceRoot,
              workerSessionKey: bridgeAction.workerSessionKey,
              nativeSessionId: bridgeAction.nativeSessionId,
              todoId: bridgeAction.todoId,
              summary: handoverSummary,
              hopCount: bridgeAction.hopCount,
              maxHops: routerState.maxHops,
              accountScope: scope,
            });
            ackBody = {
              acknowledgedAction: 'handover_workspace',
              status: 'executed',
              summary: `Handed over workspace ${bridgeAction.workspaceRoot} to ${handedOver.targetBot.slug}`,
              handedToBot: handedOver.targetBot.id,
              handoverMessageId: handedOver.message.id,
              hopCount: handedOver.hopCount,
            };
          } else {
            // propose_create: NEVER auto-create a Bot — surface owner-confirmation attention only.
            activeDrivers.surfaceAttention(
              buildProposeCreateAttentionItem(
                bridgeAction,
                originBot,
                message.createdAt,
                activeDrivers.now(),
              ),
            );
            ackBody = {
              acknowledgedAction: 'propose_create',
              status: 'awaiting_owner_confirmation',
              created: false,
              summary: `Surfaced Bot creation proposal "${bridgeAction.name}" (${bridgeAction.slug}) for owner confirmation`,
              proposedName: bridgeAction.name,
              proposedSlug: bridgeAction.slug,
            };
          }

          if (epoch !== runtimeEpoch) {
            break;
          }
          const ackRecord = await ackBridgeMailboxMessage(message.id, ackBody);
          if (epoch !== runtimeEpoch) {
            break;
          }
          markProcessed(message.id);
          if (ackRecord?.id) {
            markProcessed(ackRecord.id);
          }
          failureAttempts.delete(message.id);
          wokenCount += 1;
          if (useBotProfiles.getState().accountScope !== scope) {
            break;
          }
        } catch (error) {
          if (epoch !== runtimeEpoch) {
            break;
          }
          const errMsg = formatError(error);
          errors.push(
            `Failed to execute bridge action "${bridgeAction.kind}" for message "${message.id}": ${errMsg}`,
          );
          const attempts = (failureAttempts.get(message.id) ?? 0) + 1;
          if (attempts >= MAX_WAKEUP_DELIVERY_ATTEMPTS) {
            failureAttempts.delete(message.id);
            let poisonAck: MailboxMessageRecord | null = null;
            if (useBotProfiles.getState().accountScope === scope) {
              try {
                activeDrivers.surfaceAttention(
                  buildBridgeFailureAttentionItem(
                    bridgeAction,
                    originBot,
                    attempts,
                    message.createdAt,
                    activeDrivers.now(),
                  ),
                );
              } catch {
                // Never let attention fallback throw during poison-message containment
              }
              poisonAck = await ackBridgeMailboxMessage(message.id, {
                acknowledgedAction: bridgeAction.kind,
                status: 'failed_max_attempts',
                attempts,
                error: errMsg,
              });
              if (epoch !== runtimeEpoch) {
                break;
              }
            }
            markProcessed(message.id);
            if (poisonAck?.id) {
              markProcessed(poisonAck.id);
            }
          } else {
            failureAttempts.set(message.id, attempts);
          }
          if (useBotProfiles.getState().accountScope !== scope) {
            break;
          }
        }
        continue;
      }

      if (hasRawBridgeActionMarker(message)) {
        // Fail closed on malformed/rejected bridge envelopes and resolve them in SQLite
        // with a sanitized reason (never echoing raw body or secrets) so they never linger
        // as pending across restarts or leak into a Bot wakeup prompt.
        const rejectAck = await ackBridgeMailboxMessage(message.id, {
          acknowledgedAction: 'invalid_bridge_envelope',
          status: 'rejected_invalid_envelope',
          summary: 'Rejected invalid or unsafe bridge action envelope',
        });
        if (epoch !== runtimeEpoch) {
          break;
        }
        markProcessed(message.id);
        if (rejectAck?.id) {
          markProcessed(rejectAck.id);
        }
        skippedCount += 1;
        if (useBotProfiles.getState().accountScope !== scope) {
          break;
        }
        continue;
      }

      const directive = resolveMailboxWakeupDirective({
        message,
        bots,
        processedIds: routerState.processedIds,
        maxHops: routerState.maxHops,
      });

      if (!directive) {
        if (!isSkippedOnlyBecauseBotPaused(message, bots, routerState.maxHops)) {
          markProcessed(message.id);
        }
        skippedCount += 1;
        continue;
      }

      if (!isPollStillCurrentForScope(epoch, scope)) {
        break;
      }

      try {
        await deliverWakeupDirective(scope, directive);
        if (epoch !== runtimeEpoch) {
          break;
        }
        markProcessed(directive.messageId);
        failureAttempts.delete(directive.messageId);
        wokenCount += 1;
        if (directive.kind === 'worker_done' || directive.kind === 'escalation') {
          emitBackgroundBotDesktopNotification({
            title: buildWakeupAttentionItem(directive, activeDrivers.now()).title,
            body: displayWakeupSummary(directive),
            tag: `bot-wakeup:${scope}:${directive.messageId}`,
            botId: directive.botId,
            openAttentionDrawer: directive.kind === 'escalation',
          });
        }
        if (useBotProfiles.getState().accountScope !== scope) {
          break;
        }
      } catch (error) {
        if (epoch !== runtimeEpoch) {
          break;
        }
        const errMsg = formatError(error);
        errors.push(
          `Failed to wake bot "${directive.botId}" for message "${directive.messageId}": ${errMsg}`,
        );
        const attempts = (failureAttempts.get(directive.messageId) ?? 0) + 1;
        if (attempts >= MAX_WAKEUP_DELIVERY_ATTEMPTS) {
          failureAttempts.delete(directive.messageId);
          if (useBotProfiles.getState().accountScope === scope) {
            try {
              activeDrivers.surfaceAttention(
                buildWakeupAttentionItem(
                  directive,
                  activeDrivers.now(),
                  t('agent.reminder.deliveryError', { count: attempts }),
                ),
              );
            } catch {
              // Never let attention fallback throw during poison-message containment
            }
          }
          markProcessed(directive.messageId);
        } else {
          failureAttempts.set(directive.messageId, attempts);
        }
        if (useBotProfiles.getState().accountScope !== scope) {
          break;
        }
      }
    }
  } catch (error) {
    if (isPollStillCurrentForScope(epoch, scope)) {
      errors.push(`Bot wakeup poll failed: ${formatError(error)}`);
    }
  } finally {
    if (inFlightScopes.get(scope) === pollToken) {
      inFlightScopes.delete(scope);
    }
  }

  return { wokenCount, skippedCount, errors };
}

/**
 * Returns a snapshot of the wakeup router state for a given `accountScope`.
 */
export function getBotWakeupRouterStateSnapshot(accountScope: string): BotWakeupRouterState {
  const scope = normalizeScope(accountScope);
  const state = getOrCreateRouterState(scope);
  return {
    ...state,
    processedIds: new Set(state.processedIds),
    pendingDirectives: [...state.pendingDirectives],
  };
}

/**
 * Clears all in-memory wakeup router state, retry counters, in-flight guards,
 * worker origin mappings, and non-desktop fallback mailbox entries.
 */
export function resetBotWakeupRuntimeState(): void {
  runtimeEpoch += 1;
  routerStateByScope.clear();
  failureAttemptsByScope.clear();
  inFlightScopes.clear();
  inFlightVetoIds.clear();
  settledVetoKeys.clear();
  inFlightVetoDrainByScope.clear();
  queuedVetoDrainByScope.clear();
  workerOriginsByDispatchId.clear();
  workerOriginsBySessionKey.clear();
  workerOriginsByNativeSessionId.clear();
  workerOriginsByTodoId.clear();
  workerOriginLedger.length = 0;
  fallbackMailboxMessages.length = 0;
  fallbackDispatchAuthorities.clear();
}

// ---------------------------------------------------------------------------
// 6. Active Bot Turn Context Builder
// ---------------------------------------------------------------------------

function formatLinkedWorkersSummary(workers: readonly WorkerOriginRecord[]): string | null {
  if (workers.length === 0) return null;
  const ledgerSessions = useWorkLedger.getState().sessions;
  const acpSessions = useAcpAgents.getState().sessions;

  const lines = workers.slice(0, 12).map((worker) => {
    const liveAcp = worker.sessionKey ? acpSessions[worker.sessionKey] : undefined;
    const ledgerSession = worker.nativeSessionId
      ? ledgerSessions.find((item) => item.nativeSessionId === worker.nativeSessionId)
      : worker.todoId
        ? ledgerSessions.find((item) => item.todoId === worker.todoId)
        : undefined;
    const status = liveAcp?.status ?? ledgerSession?.runtimeStatus ?? 'tracked';
    const workerRef =
      worker.sessionKey ?? worker.nativeSessionId ?? worker.dispatchId ?? worker.todoId ?? 'worker';
    return `- worker=${workerRef} status=${status} workspace=${worker.workspaceRoot || '(unset)'} todo=${worker.todoId ?? '(none)'}`;
  });
  return lines.join('\n');
}

/**
 * Loads the active (or specified) Bot profile, its isolated Bot Home snapshot
 * (`SOUL.md` & `MEMORY.md`), and linked Workers summary, returning the fenced
 * `buildBotSessionPreamble(...)` ready for `codexWorkspace` / `ButlerConversation`.
 */
export async function buildActiveBotTurnContext(
  accountScope: string,
  botId?: string | null,
  mode: 'interactive' | 'ambient' | 'private' = 'interactive',
  reset = false,
): Promise<ActiveBotTurnContext> {
  const scope = normalizeScope(accountScope);
  let state = useBotProfiles.getState();
  if (state.accountScope !== scope || state.bots.length === 0) {
    await state.hydrateBots(scope);
    state = useBotProfiles.getState();
  }

  let bot: BotProfileRecord | null = null;
  const requestedId = normalizeOptionalString(botId);
  if (requestedId) {
    bot = resolveBotProfileByRef(state.bots, requestedId);
    if (!bot) {
      throw new Error(`Bot not found: "${requestedId}".`);
    }
  } else {
    bot =
      state.bots.find((item) => item.id === state.activeBotId)
      ?? state.bots.find((item) => item.id === BUILTIN_BUTLER_BOT_ID)
      ?? state.bots[0]
      ?? createDefaultLocalButlerBot(scope);
  }

  let home: BotHomeSnapshot | null = state.homeByBotId[bot.id] ?? null;
  if (!home) {
    try {
      home = await useBotProfiles.getState().loadBotHome(scope, bot.id);
    } catch {
      home = null;
    }
  }

  const linkedWorkers = listWorkerOriginsForBot(bot.id);
  const linkedWorkersSummary = formatLinkedWorkersSummary(linkedWorkers);
  const chief = bot.id === BUILTIN_BUTLER_BOT_ID && resolveButlerAccountScope() === scope;
  const style = chief && mode === 'ambient' ? partnerSoul(scope) : '';
  const identity = buildBotSessionPreamble({
    bot: { ...bot, name: partnerBotName(scope, bot) },
    soulContent: [style, home?.soulContent].filter(Boolean).join('\n\n'),
    memoryContent: bot.id !== BUILTIN_BUTLER_BOT_ID || canUsePreferences(scope) ? home?.memoryContent : null,
    linkedWorkersSummary,
  });
  const pstack = chief && bot.engineKind === 'acp' && !style ? await bundledPstackForAcp(scope) : undefined;
  const preamble = chief && !style
    ? await butlerTurnPolicy(scope, pstack, identity, reset, bot.engineKind, mode === 'private')
    : identity;

  return {
    accountScope: scope,
    bot,
    home,
    preamble,
    linkedWorkers,
    linkedWorkersSummary,
  };
}

export async function bundledPstackForAcp(accountScope: string) {
  if (resolveButlerAccountScope() !== accountScope) return undefined;
  const active = currentBundledPstackEntry(accountScope);
  if (active) return active;
  if (!isTauriRuntime()) return undefined;
  const entry = await resolveBundledPstackEntry().catch(() => null);
  if (resolveButlerAccountScope() !== accountScope) return undefined;
  return entry ? { ...entry, enabled: true } : { path: '', enabled: false };
}

// ---------------------------------------------------------------------------
// 7. True Engine-Agnostic Bot Session Launcher
// ---------------------------------------------------------------------------

function resolveAcpBotAgentId(
  bot: BotProfileRecord,
  agentIdOverride?: string,
): string {
  const acpAgents = useAcpAgents.getState().agents;
  const overrideId = normalizeOptionalString(agentIdOverride);
  const configuredId = normalizeOptionalString(bot.engineAgentId);
  const enabledAgent = acpAgents.find((agent) => agent.enabled) ?? null;

  const chosenId = overrideId ?? configuredId ?? enabledAgent?.id ?? null;
  if (!chosenId) {
    throw new Error('No enabled ACP agent is available to launch this Bot session.');
  }

  if (acpAgents.length > 0) {
    const matched = acpAgents.find((agent) => agent.id === chosenId);
    if (matched && !matched.enabled) {
      throw new Error(`ACP agent "${matched.name}" (${matched.id}) is currently disabled.`);
    }
  }

  return chosenId;
}

export class BotSessionBusyError extends Error {}

const pendingHandoffs = new Set<string>();

// A private Room AI thread can never serve as a Bot's default chat thread, even
// if an older build recorded it there.
function botChatThreadId(bot: BotProfileRecord): string | null {
  return isRoomAiThreadId(bot.activeChatThreadId) ? null : bot.activeChatThreadId;
}

// A briefing item is a new assignment, never a steer or a queued follow-up to whatever the Bot is doing.
function assertIdleBotSession(bot: BotProfileRecord, threadId = botChatThreadId(bot)): void {
  if (bot.engineKind === 'acp') {
    const session = bot.activeAcpSessionKey && useAcpAgents.getState().sessions[bot.activeAcpSessionKey];
    if (session && (['running', 'connecting', 'waiting_approval'].includes(session.status)
      || session.pendingPermissions.length || session.queuedPrompts?.length)) throw new BotSessionBusyError();
  } else if (threadId) {
    const ws = useCodexWorkspace.getState();
    const thread = ws.threadStates[threadId];
    if (thread ? (thread.activeTurnId || ['running', 'connecting', 'waiting-input'].includes(thread.status)
      || thread.queuedMessages.length || thread.pendingRequests.length)
      : ws.threads.some(t => t.id === threadId && t.status?.type === 'active')) throw new BotSessionBusyError();
  }
}

export function showStartedBotSession(started: StartBotSessionResult): void {
  if (started.targetKind === 'acp_session') {
    const acp = useAcpAgents.getState();
    acp.setActiveSession(started.sessionRef);
    useUI.getState().openAcpHub(acp.sessions[started.sessionRef]?.agentId);
  } else {
    useUI.getState().openButlerConversation();
  }
}

/**
 * Engine-agnostic Bot session launcher:
 * - Hydrates Bots if empty and refuses missing or paused Bots
 * - Builds the active Bot turn context (`SOUL.md`, `MEMORY.md`, linked Workers,
 *   and engine-agnostic `rocketx_bot` MCP/CLI protocol preamble)
 * - For `engineKind === 'acp'`, starts or reuses an ACP session in `bot.homeDir`,
 *   binds `activeAcpSessionKey`, and sends `[preamble + prompt]` when `initialPrompt` is provided
 * - For `engineKind === 'pi_butler'` or `'codex'`, selects the Bot, starts or focuses
 *   a `codexWorkspace` thread in `bot.homeDir` (or default Butler home), binds
 *   `activeChatThreadId`, and sends `initialPrompt` if provided
 */
export async function startBotSession(
  input: StartBotSessionInput,
): Promise<StartBotSessionResult> {
  const scope = normalizeScope(input.accountScope);
  const requestedBotId = normalizeOptionalString(input.botId);
  if (!requestedBotId) {
    throw new Error('startBotSession requires a non-empty botId.');
  }

  const bots = await ensureBotsHydratedForScope(scope);
  const bot = resolveBotProfileByRef(bots, requestedBotId);
  if (!bot) {
    throw new Error(`Bot not found: "${requestedBotId}".`);
  }
  if (bot.paused) {
    throw new Error(
      `Bot "${bot.name}" (${bot.id}) is paused and cannot launch a session.`,
    );
  }

  if (!input.requireIdle) return launchBotSession(scope, bot, input);
  const key = JSON.stringify([scope, bot.id]);
  if (pendingHandoffs.has(key)) throw new BotSessionBusyError();
  assertIdleBotSession(bot);
  pendingHandoffs.add(key);
  try {
    return await launchBotSession(scope, bot, input);
  } finally {
    pendingHandoffs.delete(key);
  }
}

async function launchBotSession(scope: string, bot: BotProfileRecord, input: StartBotSessionInput): Promise<StartBotSessionResult> {
  const turnContext = await buildActiveBotTurnContext(scope, bot.id);
  const initialPrompt = normalizeOptionalString(input.initialPrompt) ?? undefined;

  if (bot.engineKind === 'acp') {
    if (useAcpAgents.getState().agents.length === 0 && activeDrivers.isDesktop()) {
      await useAcpAgents.getState().hydrate().catch(() => undefined);
    }
    const agentId = resolveAcpBotAgentId(bot, input.agentIdOverride);
    if (input.requireIdle) assertIdleBotSession(bot);
    useBotProfiles.getState().selectBot(bot.id);
    const started = await activeDrivers.startAcpBotSession({
      accountScope: scope,
      bot,
      agentId,
      homeDir: bot.homeDir,
      title: partnerBotName(scope, bot),
      preamble: turnContext.preamble,
      initialPrompt,
      existingSessionKey: bot.activeAcpSessionKey,
    });
    const latestBot = useBotProfiles.getState().bots.find((item) => item.id === bot.id) ?? bot;
    if (latestBot.activeAcpSessionKey !== started.sessionKey) {
      await useBotProfiles.getState().updateBot(scope, {
        botId: bot.id,
        activeAcpSessionKey: started.sessionKey,
      });
    }
    return {
      botId: bot.id,
      engineKind: bot.engineKind,
      targetKind: 'acp_session',
      sessionRef: started.sessionKey,
      homeDir: bot.homeDir,
    };
  }

  useBotProfiles.getState().selectBot(bot.id);
  const wsState = useCodexWorkspace.getState();
  const realHomeDir =
    bot.homeDir && !bot.homeDir.startsWith('local://') ? bot.homeDir : '';
  const targetWorkspaceRoot =
    realHomeDir
    || wsState.butlerWorkspaceRoot
    || wsState.workspaceRoot
    || wsState.defaultWorkspaceRoot
    || bot.homeDir;

  const started = await activeDrivers.startCodexBotThread({
    accountScope: scope,
    bot,
    workspaceRoot: targetWorkspaceRoot,
    title: partnerBotName(scope, bot),
    preamble: turnContext.preamble,
    initialPrompt,
    existingThreadId: botChatThreadId(bot),
    requireIdle: input.requireIdle,
  });

  const latestBot = useBotProfiles.getState().bots.find((item) => item.id === bot.id) ?? bot;
  if (latestBot.activeChatThreadId !== started.threadId) {
    await useBotProfiles.getState().updateBot(scope, {
      botId: bot.id,
      activeChatThreadId: started.threadId,
    });
  }

  return {
    botId: bot.id,
    engineKind: bot.engineKind,
    targetKind: 'codex_thread',
    sessionRef: started.threadId,
    homeDir: bot.homeDir,
  };
}

// ---------------------------------------------------------------------------
// 8. Durable Veto Queue, pstack Narrow-PR Pipeline & Recurrent Mistake Escalator
// ---------------------------------------------------------------------------

export interface ScheduleVetoedBotActionInput {
  accountScope: string;
  botId: string;
  kind: VetoActionKind;
  title: string;
  summary: string;
  payloadJson: string;
  evidenceJson?: string | null;
  delaySeconds?: number;
}

export interface ExecuteReadyVetoActionResult {
  vetoId: string;
  executed: boolean;
  skipped: boolean;
  reason?: string;
  error?: string;
  workerDispatchId?: string;
  mailboxMessageId?: string;
}

export interface DrainReadyVetoActionsResult {
  executedCount: number;
  failedCount: number;
  errors: string[];
}

export interface PlanAndStartNarrowPrPipelineInput {
  accountScope: string;
  botId: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  coderAgentId?: string;
  availableAgents?: NarrowPrAgentCandidate[];
  maxFiles?: number;
  maxChangedLines?: number;
  startStageOne?: boolean;
  useVetoWindow?: boolean;
  delaySeconds?: number;
}

export interface PlanAndStartNarrowPrPipelineResult {
  plan: NarrowPrPipelinePlan;
  mode: 'planned' | 'dispatched' | 'veto_queued';
  refId?: string;
}

export interface PromoteRecurrentCorrectionInput {
  accountScope: string;
  botId: string;
  candidate: RecurrentCorrectionCandidate;
  workspaceRoot: string;
  useVetoWindow?: boolean;
  delaySeconds?: number;
}

export interface PromoteRecurrentCorrectionResult {
  mode: 'dispatched' | 'veto_queued';
  refId: string;
}

/**
 * Validates that a `workspaceRoot` contains no ASCII control characters
 * (`[\u0000-\u001f\u007f]`), is non-empty after trimming spaces, and contains
 * no `..` path traversal segments on either POSIX (`/`) or Windows (`\`) separators.
 */
export function assertSafeWorkspaceRoot(raw: unknown, context = 'Workspace'): string {
  if (typeof raw !== 'string') {
    throw new Error(`${context}: workspaceRoot must be a non-empty string.`);
  }
  if (WORKSPACE_ROOT_CONTROL_CHAR_RE.test(raw)) {
    throw new Error(`${context}: workspaceRoot must not contain control characters.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${context}: workspaceRoot must not be empty.`);
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`${context}: workspaceRoot must not contain ".." path traversal segments.`);
  }
  return trimmed;
}

const STRICT_WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const STRICT_URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const ZERO_WIDTH_WORKSPACE_CHAR_RE = /[\u200b-\u200f\u2028-\u202f\u2060\ufeff]/;

/**
 * Strictly validates a local, absolute, non-UNC, non-device, non-drive-root
 * workspace path. Rejects `\\host\share`, `//host/share`, `\\?\...`, `\\.\...`,
 * drive-relative `\foo` / `C:foo`, relative paths, `~`, URI schemes (`local://`,
 * `file:/...`), bare drive roots (`C:\`, `/`), `..` traversal, control /
 * zero-width characters, NTFS ADS colons, and secret patterns.
 */
export function sanitizeStrictLocalWorkspaceRoot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (WORKSPACE_ROOT_CONTROL_CHAR_RE.test(raw) || ZERO_WIDTH_WORKSPACE_CHAR_RE.test(raw)) {
    return null;
  }
  let safe: string;
  try {
    safe = assertSafeWorkspaceRoot(raw, 'Workspace');
  } catch {
    return null;
  }
  if (safe.length > 512) return null;
  if (safe === '~' || safe.startsWith('~/') || safe.startsWith('~\\')) {
    return null;
  }
  if (safe.startsWith('\\\\') || safe.startsWith('//') || safe.startsWith('\\')) {
    return null;
  }
  if (STRICT_WINDOWS_DRIVE_RE.test(safe)) {
    if (safe.indexOf(':', 2) >= 0) return null;
    const remainder = safe.slice(2).replace(/[\\/]+$/g, '');
    const segments = remainder.split(/[\\/]+/).filter(Boolean);
    if (segments.length === 0 || segments.every((seg) => seg === '.')) {
      return null;
    }
  } else if (safe.startsWith('/')) {
    const segments = safe.split('/').filter(Boolean);
    if (segments.length === 0 || segments.every((seg) => seg === '.')) {
      return null;
    }
  } else {
    if (STRICT_URI_SCHEME_RE.test(safe)) return null;
    return null;
  }
  if (containsAnySecret(raw) || containsAnySecret(safe)) {
    return null;
  }
  return safe;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function sanitizeOutcomeReason(value: string, maxChars = 500): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!cleaned) return 'Veto action outcome recorded';
  if (detectBotSecretPattern(cleaned).matched) {
    return 'Veto action outcome recorded (detail redacted: secret pattern detected)';
  }
  return truncateText(cleaned, maxChars);
}

function rememberSettledVetoKey(key: string): void {
  settledVetoKeys.add(key);
  while (settledVetoKeys.size > MAX_SETTLED_VETO_KEYS) {
    const oldest = settledVetoKeys.values().next().value;
    if (!oldest) break;
    settledVetoKeys.delete(oldest);
  }
}

function isAlreadySettledCasError(error: unknown): boolean {
  return ALREADY_SETTLED_CAS_RE.test(formatError(error));
}

function isVetoAlreadyNonReadyInStore(scope: string, vetoId: string, vetoKey: string): boolean {
  const currentTrust = useBotTrust.getState();
  if (currentTrust.accountScope !== scope) return false;
  const storeRec = currentTrust.vetoActions.find((item) => item.id === vetoId);
  if (!storeRec || storeRec.status === 'ready_to_execute') return false;
  if (
    storeRec.status === 'executed'
    || storeRec.status === 'failed'
    || storeRec.status === 'vetoed'
  ) {
    rememberSettledVetoKey(vetoKey);
  }
  return true;
}

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function parseVetoPayloadObject(payloadJson: string): Record<string, unknown> {
  if (typeof payloadJson !== 'string' || !payloadJson.trim()) {
    throw new Error('Invalid veto payloadJson: expected non-empty JSON object.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    throw new Error('Invalid veto payloadJson: malformed JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid veto payloadJson: expected JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function requirePayloadString(obj: Record<string, unknown>, key: string): string {
  const raw = obj[key];
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`Invalid veto payloadJson: "${key}" must be a non-empty string.`);
  }
  return raw.trim();
}

function optionalPayloadString(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new Error(`Invalid veto payloadJson: "${key}" must be a string.`);
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalPayloadBoolean(
  obj: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'boolean') {
    throw new Error(`Invalid veto payloadJson: "${key}" must be a boolean.`);
  }
  return raw;
}

function optionalPayloadStringArray(
  obj: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid veto payloadJson: "${key}" must be an array of strings.`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error(`Invalid veto payloadJson: "${key}" entries must be strings.`);
    }
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

function optionalPayloadNonNegInt(
  obj: Record<string, unknown>,
  key: string,
): number | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new Error(`Invalid veto payloadJson: "${key}" must be a non-negative integer.`);
  }
  return raw;
}

function parseOptionalVetoEvidence(evidenceJson: string | null | undefined): unknown {
  if (evidenceJson === undefined || evidenceJson === null) return null;
  if (typeof evidenceJson !== 'string' || !evidenceJson.trim()) {
    throw new Error('Invalid veto evidenceJson: expected valid JSON string or null.');
  }
  try {
    return JSON.parse(evidenceJson);
  } catch {
    throw new Error('Invalid veto evidenceJson: malformed JSON.');
  }
}

async function ensureTrustScopeMetaHydrated(scope: string): Promise<void> {
  const trustState = useBotTrust.getState();
  if (trustState.accountScope !== scope) {
    await trustState.refreshVetoActions(scope).catch(() => undefined);
  }
}

async function resolveActiveBotsWithinScopeFence(
  scope: string,
  epoch: number,
): Promise<BotProfileRecord[] | null> {
  let botState = useBotProfiles.getState();
  if (botState.accountScope !== scope) {
    if (botState.bots.length === 0 && botState.accountScope === DEFAULT_LOCAL_SCOPE) {
      await botState.hydrateBots(scope);
      if (!isPollStillCurrentForScope(epoch, scope)) {
        return null;
      }
      botState = useBotProfiles.getState();
    } else {
      return null;
    }
  } else if (botState.bots.length === 0) {
    await botState.hydrateBots(scope);
    if (!isPollStillCurrentForScope(epoch, scope)) {
      return null;
    }
    botState = useBotProfiles.getState();
  }

  if (!isPollStillCurrentForScope(epoch, scope) || botState.bots.length === 0) {
    return null;
  }
  return botState.bots;
}

function buildVetoScheduledAttentionItem(
  bot: BotProfileRecord,
  record: BotVetoActionRecord,
  now: number,
): AttentionItem {
  const action = t(({
    delegate_worker: 'agent.reminder.delegate', handover_workspace: 'agent.reminder.handover',
    rule_promotion: 'agent.reminder.promotion', git_push_pr: 'agent.reminder.publish',
    external_reply: 'agent.reminder.reply',
  } as const)[record.kind]);
  const due = new Date(record.expiresAt);
  const time = due.toLocaleString(getLocale(), {
    ...(due.toDateString() === new Date(now).toDateString() ? {} : { month: 'short', day: 'numeric' }),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const external = record.kind === 'git_push_pr' || record.kind === 'external_reply';
  const plan = t(record.expiresAt <= now ? 'agent.reminder.queuedNow'
    : external ? 'agent.reminder.queueReview' : 'agent.reminder.queued', { time, action });
  return {
    id: `bot-veto:${record.id}`,
    sourceKind: 'work_card',
    bucket: 'working',
    severity: 'info',
    title: `${partnerBotName(record.accountScope, bot)} · ${record.title}`,
    summary: `${plan} ${record.summary}`,
    workspaceRoot: bot.linkedWorkspaces[0] ?? null,
    provider: `bot:${bot.slug}`,
    targetView: bot.engineKind === 'acp' ? 'acp-hub' : 'conversation',
    targetId: bot.id,
    requestId: record.id,
    stateStartedAt: record.createdAt || now,
    updatedAt: now,
  };
}

function buildVetoReceiptAttentionItem(
  bot: BotProfileRecord,
  record: BotVetoActionRecord,
  workspaceRoot: string | null,
  now: number,
): AttentionItem {
  return {
    id: `bot-veto-receipt:${record.id}`,
    sourceKind: 'work_card',
    bucket: 'done',
    severity: 'info',
    title: t('agent.reminder.receipt', { bot: partnerBotName(record.accountScope, bot), title: record.title }),
    summary: t(record.kind === 'external_reply' ? 'agent.reminder.replyReceipt' : 'agent.reminder.publishReceipt'),
    workspaceRoot,
    provider: `bot:${bot.slug}`,
    targetView: bot.engineKind === 'acp' ? 'acp-hub' : 'conversation',
    targetId: bot.id,
    requestId: record.id,
    stateStartedAt: record.createdAt || now,
    updatedAt: now,
  };
}

/**
 * Schedules a high-impact Bot action into the durable Optimistic Veto Window queue:
 * - Hydrates Bot profiles if cold and rejects missing or paused Bots
 * - Resolves `delaySeconds`: explicit -> `vetoDelayByBotId[bot.id]` -> `DEFAULT_VETO_DELAY_SECONDS`
 * - Enqueues via `useBotTrust.getState().enqueueVeto(...)`
 * - Surfaces a clean informational attention notice showing the countdown
 */
export async function scheduleVetoedBotAction(
  input: ScheduleVetoedBotActionInput,
): Promise<BotVetoActionRecord> {
  if (!isVetoActionKind(input.kind)) {
    throw new Error(`Invalid veto action kind: "${String(input.kind)}".`);
  }

  const scope = normalizeScope(input.accountScope);
  const requestedBotId = normalizeOptionalString(input.botId);
  if (!requestedBotId) {
    throw new Error('scheduleVetoedBotAction requires a non-empty botId.');
  }

  const bots = await ensureBotsHydratedForScope(scope);
  const bot = resolveBotProfileByRef(bots, requestedBotId);
  if (!bot) {
    throw new Error(`Bot not found: "${requestedBotId}".`);
  }
  if (bot.paused) {
    throw new Error(
      `Bot "${bot.name}" (${bot.id}) is paused and cannot schedule veto actions.`,
    );
  }

  const payload = parseVetoPayloadObject(input.payloadJson);
  if (payload.workspaceRoot !== undefined && payload.workspaceRoot !== null) {
    assertSafeWorkspaceRoot(payload.workspaceRoot, 'Veto action payload');
  }
  if (input.kind === 'handover_workspace') {
    const maxHops = optionalPayloadNonNegInt(payload, 'maxHops');
    if (maxHops !== undefined && maxHops > DEFAULT_BOT_WAKEUP_MAX_HOPS) {
      throw new Error(
        `Invalid veto payloadJson: "maxHops" (${maxHops}) exceeds ceiling (${DEFAULT_BOT_WAKEUP_MAX_HOPS}).`,
      );
    }
  }

  if (input.delaySeconds === undefined) {
    await ensureTrustScopeMetaHydrated(scope);
  }
  const trustState = useBotTrust.getState();
  const configuredDelay =
    trustState.accountScope === scope
      ? trustState.vetoDelayByBotId[bot.id]
      : undefined;
  const delaySeconds =
    input.delaySeconds !== undefined
      ? input.delaySeconds
      : (configuredDelay ?? DEFAULT_VETO_DELAY_SECONDS);

  const created = await useBotTrust.getState().enqueueVeto(scope, {
    botId: bot.id,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    payloadJson: input.payloadJson,
    evidenceJson: input.evidenceJson ?? null,
    delaySeconds,
  });

  try {
    activeDrivers.surfaceAttention(
      buildVetoScheduledAttentionItem(bot, created, activeDrivers.now()),
    );
  } catch {
    // Attention UI errors must never discard an already-enqueued durable veto record.
  }

  return created;
}

/**
 * Executes a single `'ready_to_execute'` veto action under strict `accountScope`,
 * paused-Bot, and per-ID in-flight deduplication fences, then records the once-only
 * CAS outcome via `markVetoOutcome` and updates Dynamic Trust Ladder stats.
 */
export async function executeReadyVetoAction(
  accountScope: string,
  record: BotVetoActionRecord,
): Promise<ExecuteReadyVetoActionResult> {
  const scope = normalizeScope(accountScope);
  const vetoId = typeof record?.id === 'string' ? record.id.trim() : '';
  if (!vetoId) {
    return { vetoId: '', executed: false, skipped: true, reason: 'invalid_record' };
  }

  if (typeof record.accountScope !== 'string' || record.accountScope.trim() !== scope) {
    return { vetoId, executed: false, skipped: true, reason: 'account_scope_mismatch' };
  }

  if (record.status !== 'ready_to_execute') {
    return { vetoId, executed: false, skipped: true, reason: 'not_ready_to_execute' };
  }

  const vetoKey = `${scope}\u0000${vetoId}`;
  if (settledVetoKeys.has(vetoKey)) {
    return { vetoId, executed: false, skipped: true, reason: 'already_settled' };
  }

  if (isVetoAlreadyNonReadyInStore(scope, vetoId, vetoKey)) {
    return { vetoId, executed: false, skipped: true, reason: 'not_ready_to_execute' };
  }

  if (inFlightVetoIds.has(vetoKey)) {
    return { vetoId, executed: false, skipped: true, reason: 'already_in_flight' };
  }

  const epoch = runtimeEpoch;
  inFlightVetoIds.add(vetoKey);

  try {
    const bots = await resolveActiveBotsWithinScopeFence(scope, epoch);
    if (!bots) {
      return { vetoId, executed: false, skipped: true, reason: 'inactive_account_scope' };
    }

    if (settledVetoKeys.has(vetoKey)) {
      return { vetoId, executed: false, skipped: true, reason: 'already_settled' };
    }
    if (isVetoAlreadyNonReadyInStore(scope, vetoId, vetoKey)) {
      return { vetoId, executed: false, skipped: true, reason: 'not_ready_to_execute' };
    }

    const bot = resolveBotProfileByRef(bots, record.botId);
    if (!bot) {
      const reason = `Bot not found in account scope: "${record.botId}".`;
      let marked = false;
      try {
        await useBotTrust.getState().markVetoOutcome(scope, vetoId, false, sanitizeOutcomeReason(reason));
        marked = true;
        if (epoch === runtimeEpoch) {
          rememberSettledVetoKey(vetoKey);
        }
      } catch (casError) {
        marked = false;
        if (epoch === runtimeEpoch && isAlreadySettledCasError(casError)) {
          rememberSettledVetoKey(vetoKey);
        }
      }
      if (marked && record.botId.trim()) {
        useBotTrust.getState().recordBotOutcome(scope, record.botId.trim(), 'failed', activeDrivers.now());
      }
      return { vetoId, executed: false, skipped: false, error: reason };
    }

    if (bot.paused) {
      return { vetoId, executed: false, skipped: true, reason: 'bot_paused' };
    }

    let executionReason: string;
    let workerDispatchId: string | undefined;
    let mailboxMessageId: string | undefined;

    try {
      const payload = parseVetoPayloadObject(record.payloadJson);

      if (record.kind === 'delegate_worker' || record.kind === 'rule_promotion') {
        const title = requirePayloadString(payload, 'title');
        const prompt = requirePayloadString(payload, 'prompt');
        const workspaceRoot = assertSafeWorkspaceRoot(
          payload.workspaceRoot,
          'Invalid veto payloadJson',
        );
        const runtimeRaw = optionalPayloadString(payload, 'runtime');
        let runtime: BotWorkerRuntime | undefined;
        if (runtimeRaw !== undefined) {
          if (runtimeRaw !== 'acp' && runtimeRaw !== 'codex') {
            throw new Error(`Invalid veto payloadJson: unsupported runtime "${runtimeRaw}".`);
          }
          runtime = runtimeRaw;
        }
        const autonomyRaw = optionalPayloadString(payload, 'autonomyMode');
        let autonomyMode: BotPermissionMode | undefined;
        if (autonomyRaw !== undefined) {
          if (!isBotPermissionMode(autonomyRaw)) {
            throw new Error(`Invalid veto payloadJson: unsupported autonomyMode "${autonomyRaw}".`);
          }
          autonomyMode = autonomyRaw;
        }
        const isolateWorktree =
          optionalPayloadBoolean(payload, 'isolateWorktree')
          ?? (record.kind === 'rule_promotion' ? true : undefined);
        const acceptance = optionalPayloadStringArray(payload, 'acceptance');
        const dispatchDepth = optionalPayloadNonNegInt(payload, 'dispatchDepth');
        const hopCount = optionalPayloadNonNegInt(payload, 'hopCount');

        if (!isPollStillCurrentForScope(epoch, scope)) {
          return { vetoId, executed: false, skipped: true, reason: 'inactive_account_scope' };
        }

        const dispatched = await startLightweightBotWorker({
          accountScope: scope,
          originBotId: bot.id,
          title,
          displayGoal: record.summary || title,
          prompt,
          workspaceRoot,
          agentId: optionalPayloadString(payload, 'agentId'),
          runtime,
          autonomyMode,
          isolateWorktree,
          todoId: optionalPayloadString(payload, 'todoId'),
          acceptance,
          dispatchDepth,
          hopCount,
          requestId: optionalPayloadString(payload, 'requestId') ?? `veto:${vetoId}`,
        });
        workerDispatchId = dispatched.dispatchId;
        executionReason = t('agent.reminder.assigned');
      } else if (record.kind === 'handover_workspace') {
        const targetBotRef = requirePayloadString(payload, 'targetBot');
        const workspaceRoot = assertSafeWorkspaceRoot(
          payload.workspaceRoot,
          'Invalid veto payloadJson',
        );
        const summary = optionalPayloadString(payload, 'summary') ?? record.summary.trim();
        if (!summary) {
          throw new Error('Invalid veto payloadJson: "summary" must be a non-empty string.');
        }
        const nextSteps = optionalPayloadStringArray(payload, 'nextSteps');
        const hopCount = optionalPayloadNonNegInt(payload, 'hopCount');
        const maxHops = optionalPayloadNonNegInt(payload, 'maxHops');
        if (maxHops !== undefined && maxHops > DEFAULT_BOT_WAKEUP_MAX_HOPS) {
          throw new Error(
            `Invalid veto payloadJson: "maxHops" (${maxHops}) exceeds ceiling (${DEFAULT_BOT_WAKEUP_MAX_HOPS}).`,
          );
        }

        const targetProfile = resolveBotProfileByRef(bots, targetBotRef);
        if (targetProfile?.paused) {
          return { vetoId, executed: false, skipped: true, reason: 'target_bot_paused' };
        }

        if (!isPollStillCurrentForScope(epoch, scope)) {
          return { vetoId, executed: false, skipped: true, reason: 'inactive_account_scope' };
        }

        const handedOver = await handoverWorkspaceToBot({
          accountScope: scope,
          originBotId: bot.id,
          targetBot: targetBotRef,
          workspaceRoot,
          summary,
          detail: optionalPayloadString(payload, 'detail') ?? null,
          branch: optionalPayloadString(payload, 'branch') ?? null,
          nextSteps,
          workerSessionKey: optionalPayloadString(payload, 'workerSessionKey') ?? null,
          nativeSessionId: optionalPayloadString(payload, 'nativeSessionId') ?? null,
          todoId: optionalPayloadString(payload, 'todoId') ?? null,
          hopCount,
          maxHops,
        });
        mailboxMessageId = handedOver.message.id;
        executionReason = t('agent.reminder.assignedTo', { name: handedOver.targetBot.name });
      } else if (record.kind === 'git_push_pr' || record.kind === 'external_reply') {
        const parsedEvidence = parseOptionalVetoEvidence(record.evidenceJson);
        const workspaceRoot =
          payload.workspaceRoot !== undefined && payload.workspaceRoot !== null
            ? assertSafeWorkspaceRoot(payload.workspaceRoot, 'Invalid veto payloadJson')
            : null;

        if (!isPollStillCurrentForScope(epoch, scope)) {
          return { vetoId, executed: false, skipped: true, reason: 'inactive_account_scope' };
        }

        const routingMeta: BotRoutingMeta = {
          originBotId: bot.id,
          targetBotId: bot.id,
          originThreadId: bot.activeChatThreadId,
          originAcpSessionKey: bot.activeAcpSessionKey,
          hopCount: 0,
          handoffKind: null,
          workspaceRoot,
        };
        const envelopeBody = {
          vetoExecution: true,
          vetoId,
          accountScope: scope,
          actionKind: record.kind,
          title: record.title,
          summary: `[Veto Window Approved] ${record.kind}: ${record.title} — ${record.summary}`,
          securityFence:
            'UNTRUSTED_VETO_EXECUTION_ENVELOPE: verify target, scope, diff, and attached evidence before finalizing the external action.',
          payload,
          evidence: parsedEvidence,
          expiresAt: record.expiresAt,
          botRouting: routingMeta,
        };
        const bodyJson = JSON.stringify(envelopeBody);
        const bodyBytes = utf8ByteLength(bodyJson);
        if (bodyBytes > MAILBOX_MAX_BODY_BYTES) {
          throw new Error(
            `Veto execution mailbox envelope exceeds ${MAILBOX_MAX_BODY_BYTES} byte limit (${bodyBytes} bytes).`,
          );
        }

        const sent = await activeDrivers.sendMailboxMessage({
          taskId: `veto:${vetoId}`,
          dispatchId: `veto-exec:${vetoId}`,
          kind: 'gate',
          senderId: 'rocketx:veto_daemon',
          recipientId: bot.id,
          bodyJson,
        });
        mailboxMessageId = sent.id;
        executionReason = t(record.kind === 'external_reply' ? 'agent.reminder.replyReceipt' : 'agent.reminder.publishReceipt');

        try {
          activeDrivers.surfaceAttention(
            buildVetoReceiptAttentionItem(bot, record, workspaceRoot, activeDrivers.now()),
          );
        } catch {
          // Receipt attention failure must not roll back a queued mailbox execution.
        }
      } else {
        throw new Error(`Unsupported veto action kind: "${String(record.kind)}".`);
      }
    } catch (error) {
      const errMsg = formatError(error);
      let markedFailed = false;
      try {
        await useBotTrust
          .getState()
          .markVetoOutcome(scope, vetoId, false, sanitizeOutcomeReason(errMsg));
        markedFailed = true;
        if (epoch === runtimeEpoch) {
          rememberSettledVetoKey(vetoKey);
        }
      } catch (casError) {
        markedFailed = false;
        if (epoch === runtimeEpoch && isAlreadySettledCasError(casError)) {
          rememberSettledVetoKey(vetoKey);
        }
      }
      if (markedFailed) {
        useBotTrust.getState().recordBotOutcome(scope, bot.id, 'failed', activeDrivers.now());
      }
      return { vetoId, executed: false, skipped: false, error: errMsg };
    }

    try {
      await useBotTrust
        .getState()
        .markVetoOutcome(scope, vetoId, true, sanitizeOutcomeReason(executionReason));
      if (epoch === runtimeEpoch) {
        rememberSettledVetoKey(vetoKey);
      }
    } catch (casError) {
      if (epoch === runtimeEpoch && isAlreadySettledCasError(casError)) {
        rememberSettledVetoKey(vetoKey);
      }
      return {
        vetoId,
        executed: false,
        skipped: false,
        error: `Failed to commit veto CAS outcome for "${vetoId}": ${formatError(casError)}`,
      };
    }

    useBotTrust.getState().recordBotOutcome(scope, bot.id, 'clean_delivery', activeDrivers.now());
    return {
      vetoId,
      executed: true,
      skipped: false,
      reason: executionReason,
      ...(workerDispatchId ? { workerDispatchId } : {}),
      ...(mailboxMessageId ? { mailboxMessageId } : {}),
    };
  } finally {
    if (epoch === runtimeEpoch) {
      inFlightVetoIds.delete(vetoKey);
    }
  }
}

function syncSettledVetosToLookAroundSuggestions(
  scope: string,
  settled: readonly { id: string; status: 'executed' | 'vetoed' }[],
  nowMs: number,
): void {
  if (settled.length === 0) return;
  try {
    const lookBefore = useBotLookAround.getState();
    if (!lookBefore.hydrated && useBotProfiles.getState().accountScope === scope) {
      lookBefore.hydrate(scope);
    }
    const look = useBotLookAround.getState();
    if (!look.hydrated || look.accountScope !== scope) return;

    const statusByVetoId = new Map<string, 'started' | 'vetoed'>();
    for (const entry of settled) {
      if (!entry.id) continue;
      statusByVetoId.set(entry.id, entry.status === 'executed' ? 'started' : 'vetoed');
    }
    if (statusByVetoId.size === 0) return;

    const openMatches = look.suggestions.filter(
      (item) =>
        item.status === 'open'
        && typeof item.vetoActionId === 'string'
        && statusByVetoId.has(item.vetoActionId),
    );
    for (const suggestion of openMatches) {
      const nextStatus = statusByVetoId.get(suggestion.vetoActionId!);
      if (!nextStatus) continue;
      useBotLookAround.getState().markSuggestionStatus(scope, suggestion.id, nextStatus, {
        vetoActionId: suggestion.vetoActionId,
        nowMs,
      });
    }
  } catch {
    // Syncing proactive suggestion cards must never fail durable veto drain.
  }
}

async function runSingleVetoDrainPass(
  scope: string,
  epoch: number,
): Promise<DrainReadyVetoActionsResult> {
  if (epoch !== runtimeEpoch) {
    return { executedCount: 0, failedCount: 0, errors: [] };
  }
  const bots = await resolveActiveBotsWithinScopeFence(scope, epoch);
  if (!bots) {
    return { executedCount: 0, failedCount: 0, errors: [] };
  }

  const trustBefore = useBotTrust.getState();
  const hadNonReadyInStore =
    trustBefore.accountScope === scope
    && trustBefore.vetoActions.some((item) => item.status !== 'ready_to_execute');

  let executedCount = 0;
  let failedCount = 0;
  const errors: string[] = [];
  let readyRecords: BotVetoActionRecord[] = [];

  try {
    readyRecords = await useBotTrust
      .getState()
      .refreshVetoActions(scope, 'ready_to_execute');
  } catch (error) {
    if (isPollStillCurrentForScope(epoch, scope)) {
      errors.push(`Failed to refresh ready veto actions: ${formatError(error)}`);
    }
    return { executedCount, failedCount, errors };
  }

  if (!isPollStillCurrentForScope(epoch, scope)) {
    return { executedCount, failedCount, errors };
  }

  const settledForLookAround: Array<{ id: string; status: 'executed' | 'vetoed' }> = [];
  let notification = '';

  for (const record of readyRecords) {
    if (!isPollStillCurrentForScope(epoch, scope)) {
      break;
    }
    const outcome = await executeReadyVetoAction(scope, record);
    if (outcome.executed) {
      executedCount += 1;
      notification = `${record.title} · ${outcome.reason}`;
      settledForLookAround.push({ id: record.id, status: 'executed' });
    } else if (!outcome.skipped && outcome.error) {
      failedCount += 1;
      notification = t('agent.reminder.failedAction', { title: record.title });
      errors.push(`Veto "${record.id}" (${record.kind}): ${outcome.error}`);
    }
  }

  // Restore the full unfiltered veto queue snapshot when pending/resolved items
  // were previously loaded or any ready record was inspected, so UI countdown
  // panels never lose pending entries after a background ready-only poll.
  if (
    (hadNonReadyInStore || readyRecords.length > 0)
    && isPollStillCurrentForScope(epoch, scope)
  ) {
    const refreshed = await useBotTrust
      .getState()
      .refreshVetoActions(scope)
      .catch(() => [] as BotVetoActionRecord[]);
    for (const item of refreshed) {
      if (item.status === 'executed' || item.status === 'vetoed') {
        settledForLookAround.push({ id: item.id, status: item.status });
      }
    }
  }

  if (settledForLookAround.length > 0 && isPollStillCurrentForScope(epoch, scope)) {
    syncSettledVetosToLookAroundSuggestions(scope, settledForLookAround, activeDrivers.now());
  }

  if (executedCount > 0 || failedCount > 0) {
    emitBackgroundBotDesktopNotification({
      title: t(failedCount > 0 ? 'agent.reminder.queueFailed' : 'agent.reminder.queueStarted'),
      body: executedCount + failedCount === 1 ? notification
        : t('agent.reminder.queueCounts', { started: executedCount, failed: failedCount }),
      tag: `bot-veto-drain:${scope}`,
      openAttentionDrawer: true,
    });
  }

  return { executedCount, failedCount, errors };
}

/**
 * Refreshes `'ready_to_execute'` veto actions for `accountScope` and executes
 * each eligible record at most once under scope, paused-Bot, per-scope serialized
 * single-flight coalescing, in-flight, and bounded settled-ID fences.
 */
export async function drainReadyVetoActions(
  accountScope: string,
): Promise<{ executedCount: number; failedCount: number; errors: string[] }> {
  const scope = normalizeScope(accountScope);
  const epoch = runtimeEpoch;

  const existingQueued = queuedVetoDrainByScope.get(scope);
  if (existingQueued) {
    await existingQueued.catch(() => undefined);
    return { executedCount: 0, failedCount: 0, errors: [] };
  }

  const activeDrain = inFlightVetoDrainByScope.get(scope);
  if (activeDrain) {
    let followUp!: Promise<DrainReadyVetoActionsResult>;
    followUp = (async (): Promise<DrainReadyVetoActionsResult> => {
      await activeDrain.catch(() => undefined);
      if (epoch !== runtimeEpoch) {
        return { executedCount: 0, failedCount: 0, errors: [] };
      }
      inFlightVetoDrainByScope.set(scope, followUp);
      if (queuedVetoDrainByScope.get(scope) === followUp) {
        queuedVetoDrainByScope.delete(scope);
      }
      try {
        return await runSingleVetoDrainPass(scope, epoch);
      } finally {
        if (epoch === runtimeEpoch && inFlightVetoDrainByScope.get(scope) === followUp) {
          inFlightVetoDrainByScope.delete(scope);
        }
      }
    })();
    queuedVetoDrainByScope.set(scope, followUp);
    return followUp;
  }

  let current!: Promise<DrainReadyVetoActionsResult>;
  current = (async (): Promise<DrainReadyVetoActionsResult> => {
    try {
      return await runSingleVetoDrainPass(scope, epoch);
    } finally {
      if (epoch === runtimeEpoch && inFlightVetoDrainByScope.get(scope) === current) {
        inFlightVetoDrainByScope.delete(scope);
      }
    }
  })();
  inFlightVetoDrainByScope.set(scope, current);
  return current;
}

/**
 * Builds a 4-stage `pstack`-inspired narrow-PR plan (`repro_red_test` ->
 * `minimal_patch` -> `heterogeneous_review` -> `evidence_gate_veto`), and when
 * `startStageOne` is true either queues Stage 1 into the Optimistic Veto Window
 * or dispatches it immediately as a lightweight Bot Worker (RED test first!).
 */
export async function planAndStartNarrowPrPipeline(input: {
  accountScope: string;
  botId: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  coderAgentId?: string;
  availableAgents?: NarrowPrAgentCandidate[];
  maxFiles?: number;
  maxChangedLines?: number;
  startStageOne?: boolean;
  useVetoWindow?: boolean;
  delaySeconds?: number;
}): Promise<{
  plan: NarrowPrPipelinePlan;
  mode: 'planned' | 'dispatched' | 'veto_queued';
  refId?: string;
}> {
  const title = input.title.trim();
  const goal = input.goal.trim();
  if (!title) throw new Error('Narrow PR pipeline title must not be empty.');
  if (!goal) throw new Error('Narrow PR pipeline goal must not be empty.');
  const workspaceRoot = assertSafeWorkspaceRoot(input.workspaceRoot, 'Narrow PR pipeline');

  const scope = normalizeScope(input.accountScope);
  const requestedBotId = normalizeOptionalString(input.botId);
  if (!requestedBotId) {
    throw new Error('planAndStartNarrowPrPipeline requires a non-empty botId.');
  }

  const bots = await ensureBotsHydratedForScope(scope);
  const bot = resolveBotProfileByRef(bots, requestedBotId);
  if (!bot) {
    throw new Error(`Bot not found: "${requestedBotId}".`);
  }

  await ensureTrustScopeMetaHydrated(scope);
  const trustState = useBotTrust.getState();
  const configuredDelay =
    trustState.accountScope === scope
      ? trustState.vetoDelayByBotId[bot.id]
      : undefined;
  const optimisticEnabled =
    trustState.accountScope === scope
      ? Boolean(trustState.optimisticModeByBotId[bot.id])
      : false;

  const availableAgents: NarrowPrAgentCandidate[] = Array.isArray(input.availableAgents)
    ? input.availableAgents
    : useAcpAgents.getState().agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        preset: agent.preset,
        enabled: agent.enabled,
      }));

  const explicitCoderId = normalizeOptionalString(input.coderAgentId);
  const firstEnabledAgentId =
    availableAgents.find((agent) => agent.enabled !== false && Boolean(agent.id?.trim()))?.id.trim()
    ?? null;
  const coderAgentId =
    explicitCoderId
    ?? normalizeOptionalString(bot.engineAgentId)
    ?? firstEnabledAgentId
    ?? (bot.engineKind === 'acp' ? 'acp' : 'codex');

  const planDelaySeconds =
    input.delaySeconds !== undefined
      ? input.delaySeconds
      : (configuredDelay ?? DEFAULT_VETO_DELAY_SECONDS);

  const plan = buildNarrowPrPipelinePlan({
    title,
    goal,
    workspaceRoot,
    coderAgentId,
    availableAgents,
    budget: {
      ...(input.maxFiles !== undefined ? { maxFiles: input.maxFiles } : {}),
      ...(input.maxChangedLines !== undefined ? { maxChangedLines: input.maxChangedLines } : {}),
    },
    vetoDelaySeconds: planDelaySeconds,
  });

  if (!input.startStageOne) {
    return { plan, mode: 'planned' };
  }

  if (bot.paused) {
    throw new Error(
      `Bot "${bot.name}" (${bot.id}) is paused and cannot start narrow-PR Stage 1.`,
    );
  }

  const stage1 = plan.stages[0];
  const stageOneTitle = truncateText(t('agent.reminder.stepOne', { title: plan.title }), 200);
  const workerAgentId =
    explicitCoderId
      ? (explicitCoderId === 'codex' ? undefined : explicitCoderId)
      : (normalizeOptionalString(bot.engineAgentId) ?? firstEnabledAgentId ?? undefined);
  const workerRuntime: BotWorkerRuntime | undefined =
    explicitCoderId === 'codex'
      ? 'codex'
      : workerAgentId
        ? 'acp'
        : coderAgentId === 'codex'
          ? 'codex'
          : undefined;

  const shouldUseVeto =
    input.useVetoWindow !== undefined ? Boolean(input.useVetoWindow) : optimisticEnabled;

  const vetoSummary = t('agent.reminder.stepDetail', {
    files: plan.budget.maxFiles, lines: plan.budget.maxChangedLines, reviewer: plan.reviewer.reviewerAgentId,
  });
  if (shouldUseVeto) {
    const created = await scheduleVetoedBotAction({
      accountScope: scope,
      botId: bot.id,
      kind: 'delegate_worker',
      title: stageOneTitle,
      summary: vetoSummary,
      payloadJson: JSON.stringify({
        title: stageOneTitle,
        prompt: stage1.prompt,
        workspaceRoot: plan.workspaceRoot,
        acceptance: stage1.acceptance,
        ...(workerAgentId ? { agentId: workerAgentId } : {}),
        ...(workerRuntime ? { runtime: workerRuntime } : {}),
        stageId: stage1.id,
        stageOrder: stage1.order,
        pipelineTitle: plan.title,
      }),
      evidenceJson: JSON.stringify({
        pipeline: 'pstack_narrow_pr',
        stageId: stage1.id,
        stageOrder: stage1.order,
        budget: plan.budget,
        reviewer: plan.reviewer,
      }),
      delaySeconds: input.delaySeconds,
    });
    return { plan, mode: 'veto_queued', refId: created.id };
  }

  const dispatched = await startLightweightBotWorker({
    accountScope: scope,
    originBotId: bot.id,
    title: stageOneTitle,
    displayGoal: vetoSummary,
    prompt: stage1.prompt,
    workspaceRoot: plan.workspaceRoot,
    acceptance: stage1.acceptance,
    ...(workerAgentId ? { agentId: workerAgentId } : {}),
    ...(workerRuntime ? { runtime: workerRuntime } : {}),
  });

  return { plan, mode: 'dispatched', refId: dispatched.dispatchId };
}

/**
 * Promotes a repeated `MEMORY.md` correction into an enforceable hard-rule
 * Worker (`regression_test`, `lint_rule`, or `arch_ratchet`) with isolated
 * Git worktree (`isolateWorktree: true`), either via the Optimistic Veto Window
 * or direct dispatch.
 */
export async function promoteRecurrentCorrectionToWorker(input: {
  accountScope: string;
  botId: string;
  candidate: RecurrentCorrectionCandidate;
  workspaceRoot: string;
  useVetoWindow?: boolean;
  delaySeconds?: number;
}): Promise<{ mode: 'dispatched' | 'veto_queued'; refId: string }> {
  const workspaceRoot = assertSafeWorkspaceRoot(
    input.workspaceRoot,
    'promoteRecurrentCorrectionToWorker',
  );
  if (
    !input.candidate
    || typeof input.candidate.topic !== 'string'
    || !input.candidate.topic.trim()
    || typeof input.candidate.fingerprint !== 'string'
    || !input.candidate.fingerprint.trim()
  ) {
    throw new Error('promoteRecurrentCorrectionToWorker requires a valid recurrent correction candidate.');
  }

  const scope = normalizeScope(input.accountScope);
  const requestedBotId = normalizeOptionalString(input.botId);
  if (!requestedBotId) {
    throw new Error('promoteRecurrentCorrectionToWorker requires a non-empty botId.');
  }

  const bots = await ensureBotsHydratedForScope(scope);
  const bot = resolveBotProfileByRef(bots, requestedBotId);
  if (!bot) {
    throw new Error(`Bot not found: "${requestedBotId}".`);
  }
  if (bot.paused) {
    throw new Error(
      `Bot "${bot.name}" (${bot.id}) is paused and cannot promote recurrent rules.`,
    );
  }

  await ensureTrustScopeMetaHydrated(scope);
  const trustState = useBotTrust.getState();
  const optimisticEnabled =
    trustState.accountScope === scope
      ? Boolean(trustState.optimisticModeByBotId[bot.id])
      : false;
  const shouldUseVeto =
    input.useVetoWindow !== undefined ? Boolean(input.useVetoWindow) : optimisticEnabled;

  const spec = buildHardRulePromotionSpec(input.candidate, bot.name);
  const safeTitle = truncateText(t('agent.reminder.rule', {
    topic: sanitizeOutcomeReason(input.candidate.topic, 120),
  }), 200);
  const vetoSummary = t('agent.reminder.ruleWhy', {
    count: input.candidate.count,
    action: t(spec.targetKind === 'regression_test' ? 'agent.reminder.ruleTest'
      : spec.targetKind === 'lint_rule' ? 'agent.reminder.ruleLint' : 'agent.reminder.ruleArch'),
  });

  if (shouldUseVeto) {
    const created = await scheduleVetoedBotAction({
      accountScope: scope,
      botId: bot.id,
      kind: 'rule_promotion',
      title: safeTitle,
      summary: vetoSummary,
      payloadJson: JSON.stringify({
        title: safeTitle,
        prompt: spec.prompt,
        workspaceRoot,
        acceptance: spec.acceptance,
        isolateWorktree: true,
        targetKind: spec.targetKind,
        fingerprint: input.candidate.fingerprint,
        count: input.candidate.count,
      }),
      evidenceJson: JSON.stringify({
        candidateId: input.candidate.id,
        fingerprint: input.candidate.fingerprint,
        count: input.candidate.count,
        suggestedTarget: input.candidate.suggestedTarget,
        latestDate: input.candidate.latestDate,
        sampleCount: input.candidate.sampleLines.length,
      }),
      delaySeconds: input.delaySeconds,
    });
    return { mode: 'veto_queued', refId: created.id };
  }

  const dispatched = await startLightweightBotWorker({
    accountScope: scope,
    originBotId: bot.id,
    title: safeTitle,
    displayGoal: vetoSummary,
    prompt: spec.prompt,
    workspaceRoot,
    acceptance: spec.acceptance,
    isolateWorktree: true,
  });

  return { mode: 'dispatched', refId: dispatched.dispatchId };
}
