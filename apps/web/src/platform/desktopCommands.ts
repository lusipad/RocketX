import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import type {
  AgentHooksInstallStatus,
  ManagedHookProvider,
  ManagedHookProviderTarget,
  WorkspacePretrustResult,
} from '../lib/agentHookInstall';
import type {
  AgentAccountProfilesSnapshot,
  AgentAccountProvider,
  AgentProfileUpsertInput,
  ProviderQuotaSnapshot,
} from '../lib/agentQuota';
import type { BotBridgeLaunchConfig } from '../lib/botBridgeContract';
import type {
  BotCreateInput,
  BotEngineKind,
  BotHomeSnapshot,
  BotHomeWriteInput,
  BotPackageImportInput,
  BotPackageV1,
  BotPermissionMode,
  BotProfileRecord,
  BotUpdateInput,
} from '../lib/botProfiles';
import type {
  BotDaemonStatus,
  BotVetoActionRecord,
  BotVetoEnqueueInput,
  BotVetoReadyEvent,
  BotWakeupPendingEvent,
  VetoActionKind,
  VetoActionStatus,
} from '../lib/botTrustLadder';
import type {
  DispatchAuthorityRecord,
  MailboxListFilter,
  MailboxMessageRecord,
  MailboxReplyInput,
  MailboxSendInput,
  RegisterDispatchAuthorityInput,
} from '../lib/dispatchMailbox';
import type {
  PtyDaemonDetachSummary,
  PtyDaemonStatus,
} from '../lib/ptyDaemon';
import type {
  ActivePtySessionSummary,
  SleepingSessionRecord,
  SleepingSessionUpsertInput,
} from '../lib/sleepingSessions';
import type {
  SetupScriptPhase,
  WorkspaceSetupInspection,
  WorkspaceSetupRunResult,
} from '../lib/workspaceSetup';
import { isTauri, isTauriRuntime } from '../lib/http';
import {
  beginButlerAccountSelection,
  captureButlerRuntimeAccountContext,
  isButlerAccountReady,
  runWithButlerAccount,
  runWithButlerAccountIfManaged,
} from './butlerAccountReady';
import type { RuntimeAccountContext } from './butlerAccountReady';
import type { WorkRuntimeEventsPage } from './workRuntimeEvents';
import type { NativeWorkSnapshot, NativeWorkSnapshotInput, NativeWorkStartInput, NativeWorkResumeInput, NativeWorkSubmitInput, NativeWorkAnswerInput, NativeWorkCancelQueuedInput } from './nativeWorkRuntime';

export interface AgentBotConfigStatus {
  enabled: boolean;
  serverUrl?: string;
  userId?: string;
  username?: string;
}

export interface ReverseMcpConfigStatus {
  enabled: boolean;
  serverUrl?: string;
  userId?: string;
  command?: string;
}

export interface NativeTodoRecord {
  id: string;
  source: 'manual' | 'message' | 'ado';
  rid: string | null;
  mid: string | null;
  adoWorkItemId: number | null;
  adoProject: string | null;
  title: string;
  note: string | null;
  roomName: string | null;
  author: string | null;
  done: boolean;
  priority: number;
  due: string | null;
  createdAt: number;
  doneAt: number | null;
  updatedAt: number;
  committedTo: string | null;
  waitingFor: string | null;
}

export async function readAgentBotConfig(): Promise<AgentBotConfigStatus> {
  return invoke<AgentBotConfigStatus>('agent_bot_config_status');
}

export async function saveAgentBotConfig(input: {
  serverUrl: string;
  userId: string;
  username: string;
  authToken: string;
}): Promise<void> {
  await invoke('agent_bot_config_set', input);
}

export async function deleteAgentBotConfig(): Promise<void> {
  await invoke('agent_bot_config_delete');
}

export async function readReverseMcpConfig(): Promise<ReverseMcpConfigStatus> {
  return invoke<ReverseMcpConfigStatus>('mcp_config_status');
}

export async function enableReverseMcp(input: {
  serverUrl: string;
  userId: string;
  authToken: string;
}): Promise<void> {
  await invoke('mcp_config_enable', input);
}

export async function disableReverseMcp(): Promise<void> {
  await invoke('mcp_config_disable');
}

export async function openDownloadedPath(path: string, reveal: boolean): Promise<void> {
  await invoke(reveal ? 'download_history_reveal' : 'download_history_open', { path });
}

export async function readCodexDefaultWorkspace(): Promise<string> {
  return invoke<string>('codex_default_workspace');
}

export async function readCodexButlerWorkspace(): Promise<string> {
  return invoke<string>('codex_butler_workspace');
}

export async function readCodexArtifact(workspaceRoot: string, path: string): Promise<string> {
  return invoke<string>('codex_artifact_read', { workspaceRoot, path });
}

export async function openCodexArtifact(workspaceRoot: string, path: string): Promise<void> {
  await invoke('codex_artifact_open', { workspaceRoot, path });
}

export async function revealCodexArtifact(workspaceRoot: string, path: string): Promise<void> {
  await invoke('codex_artifact_reveal', { workspaceRoot, path });
}

export async function addNativeTodo(todo: Record<string, unknown>): Promise<NativeTodoRecord> {
  return runWithButlerAccount(() => invoke<NativeTodoRecord>('butler_todo_add', { todo }));
}

export async function createNativeWorkCard(input: Record<string, unknown>): Promise<NativeWorkCard> {
  return invoke<NativeWorkCard>('butler_work_card_create', { input });
}

export async function updateNativeTodo(
  id: string,
  patch: Record<string, unknown>,
): Promise<NativeTodoRecord> {
  return runWithButlerAccount(() => invoke<NativeTodoRecord>('butler_todo_update', { id, patch }));
}

export async function deleteNativeTodo(id: string): Promise<void> {
  await runWithButlerAccount(() => invoke('butler_todo_delete', { id }));
}

export async function listNativeTodos(): Promise<NativeTodoRecord[]> {
  return runWithButlerAccount(() => invoke<NativeTodoRecord[]>('butler_todo_list', { filter: {} }));
}

let butlerAccountSelectionQueue: Promise<void> = Promise.resolve();
export async function readNativeButlerRuntimeAccountContext(): Promise<RuntimeAccountContext> {
  return invoke<RuntimeAccountContext>('butler_runtime_account_context');
}

// Native work owns execution; these calls only submit intent or read its projection.
export function readNativeWorkSnapshot(input: NativeWorkSnapshotInput): Promise<NativeWorkSnapshot> {
  return runWithButlerAccount(() => invoke<NativeWorkSnapshot>('butler_native_work_snapshot', { input }));
}

export function startNativeWork(input: NativeWorkStartInput): Promise<NativeWorkSnapshot> {
  return runWithButlerAccount(() => invoke<NativeWorkSnapshot>('butler_native_work_start', { input }));
}

export function resumeNativeWork(input: NativeWorkResumeInput): Promise<NativeWorkSnapshot> {
  return runWithButlerAccount(() => invoke<NativeWorkSnapshot>('butler_native_work_resume', { input }));
}

export function submitNativeWork(input: NativeWorkSubmitInput): Promise<NativeDispatchActionRecord> {
  return runWithButlerAccount(() => invoke<NativeDispatchActionRecord>('butler_native_work_submit', { input }));
}

export function answerNativeWork(input: NativeWorkAnswerInput): Promise<NativeWorkSnapshot> {
  return runWithButlerAccount(() => invoke<NativeWorkSnapshot>('butler_native_work_answer', { input }));
}

export function cancelQueuedNativeWork(input: NativeWorkCancelQueuedInput): Promise<NativeDispatchActionRecord> {
  return runWithButlerAccount(() => invoke<NativeDispatchActionRecord>('butler_native_work_cancel_queued', { input }));
}

export async function readWorkRuntimeEvents(query: {
  afterSequence: number;
  limit?: number;
  todoId?: string;
}): Promise<WorkRuntimeEventsPage> {
  if (!Number.isSafeInteger(query.afterSequence) || query.afterSequence < 0
    || !Number.isInteger(query.limit ?? 100) || (query.limit ?? 100) < 1 || (query.limit ?? 100) > 500) {
    throw new Error(t('nav.desktopCommands.invalidEventCursor'));
  }
  const account = captureButlerRuntimeAccountContext();
  return runWithButlerAccount(() => invoke<WorkRuntimeEventsPage>('butler_work_runtime_events', {
    query: { account, afterSequence: query.afterSequence, limit: query.limit ?? 100, todoId: query.todoId ?? null },
  }));
}

export async function selectNativeButlerAccount(accountScope: string): Promise<void> {
  if (isButlerAccountReady(accountScope)) return;
  const selection = beginButlerAccountSelection(accountScope);
  const selected = butlerAccountSelectionQueue.then(async () => {
    selection.assertCurrent();
    try {
      const context = await invoke<RuntimeAccountContext>('butler_db_select_account', { accountScope });
      selection.activate(context);
    } catch (error) {
      selection.fail(error);
      throw error;
    }
  });
  butlerAccountSelectionQueue = selected.catch(() => undefined);
  await selected;
}

export async function migrateNativeTodos(json: string): Promise<number> {
  return runWithButlerAccount(() => invoke<number>('butler_todo_migrate_from_json', { json }));
}

export async function showMainWindow(): Promise<void> {
  await invoke('show_main_window');
}

export async function takePendingNotificationNavigation(): Promise<unknown | null> {
  return invoke<unknown | null>('take_pending_notification_navigation');
}

export async function sendAgentBotMessage(input: Record<string, unknown>): Promise<unknown | null> {
  return invoke<unknown | null>('agent_bot_send', input);
}

export type WorkCardVisibility = 'private' | 'room_shared';
export type WorkCardStage = 'triage' | 'ready' | 'in_progress' | 'verifying' | 'done';
export type WorkCardWaitState =
  | 'none'
  | 'waiting_input'
  | 'waiting_approval'
  | 'waiting_external'
  | 'blocked'
  | 'paused'
  | 'canceled';
export type WorkCardOwnerKind = 'human' | 'ai_suggested' | 'ai_dispatched';
export type WorkCardAssigneeType = 'human' | 'agent' | 'squad';
export type WorkCardAutonomyMode = 'readonly' | 'confirm' | 'autonomous';

export interface NativeWorkCardState {
  todoId: string;
  /** 0/absent keeps ordinary todos outside managed execution. */
  requirementsVersion?: number;
  contentVersion?: number;
  deadlineAt?: number | null;
  visibility: WorkCardVisibility;
  stage: WorkCardStage;
  waitState: WorkCardWaitState;
  waitReason: string | null;
  goal: string | null;
  ownerKind: WorkCardOwnerKind;
  assigneeType?: WorkCardAssigneeType;
  assigneeId?: string | null;
  parentTodoId?: string | null;
  subtaskPhase?: number;
  labels?: string[];
  startDate?: string | null;
  position?: number;
  projectKey: string | null;
  environmentId: string | null;
  acceptance: string[];
  boundaries: string[];
  dependsOn: string[];
  nextStep: string | null;
  nextCheckAt: number | null;
  lastVerifiedAt: number | null;
  autonomyMode: WorkCardAutonomyMode;
  maxAutoTurns: number;
  autoTurnsUsed: number;
  consecutiveFailures: number;
  revokedAt: number | null;
  updatedAt: number;
}

export interface NativeWorkCard extends NativeTodoRecord {
  state: NativeWorkCardState;
}

export type WorkLinkKind =
  | 'message'
  | 'discussion'
  | 'kanban_card'
  | 'ado_work_item'
  | 'ado_pr'
  | 'ci_build'
  | 'git_branch';

export interface NativeWorkLink {
  id: string;
  todoId: string;
  kind: WorkLinkKind;
  externalId: string;
  project: string | null;
  repo: string | null;
  rid: string | null;
  headSha: string | null;
  title: string | null;
  webUrl: string | null;
  stateSnapshot: string | null;
  lastVerifiedAt: number;
  createdAt: number;
}

export type WorkSessionControlMode = 'readonly' | 'resumable' | 'controllable';
export type WorkSessionRuntime = 'codex' | 'deepseek' | 'dsh' | 'pi' | 'acp';

export interface NativeWorkSessionRecord {
  id: string;
  sourceScope?: string;
  todoId: string | null;
  visibility: WorkCardVisibility;
  runtime: WorkSessionRuntime;
  origin:
    | 'rocketx_managed'
    | 'native_cli'
    | 'native_desktop'
    | 'butler'
    | 'shared_room'
    | 'scheduled'
    | 'external_discovered';
  nativeSessionId: string;
  title: string | null;
  workspaceRoot: string;
  environmentId: string | null;
  accountScope: string | null;
  controlEndpoint: string | null;
  controlMode: WorkSessionControlMode;
  controlReason: string | null;
  hostDeviceId: string | null;
  writerLeaseOwner: string | null;
  writerLeaseExpiresAt: number | null;
  runtimeStatus:
    | 'idle'
    | 'running'
    | 'waiting_input'
    | 'waiting_approval'
    | 'stopped'
    | 'error'
    | 'ended'
    | 'interrupted'
    | 'unknown';
  configSnapshotJson: string | null;
  lastEventSeq: number | null;
  lastTurnId: string | null;
  lastVerifiedAt: number;
  createdAt: number;
  updatedAt: number;
}

export type WorkEvidenceKind =
  | 'test_run'
  | 'ci_build'
  | 'pr_status'
  | 'diff_check'
  | 'manual_note'
  | 'agent_report'
  | 'pull_request'
  | 'git_commit'
  | 'manual_ack';

export interface NativeWorkEvidence {
  id: string;
  todoId: string;
  sessionId: string | null;
  kind: WorkEvidenceKind;
  title: string;
  summary: string | null;
  headSha: string | null;
  workspaceRoot: string | null;
  webUrl: string | null;
  passed: boolean;
  stale: boolean;
  staleReason: string | null;
  verifiedAt: number;
  createdAt: number;
  criterionIds?: string[];
  requirementsVersion?: number;
  contentVersion?: number;
  acceptedBy?: string | null;
  acceptanceScope?: string[];
}

export type ExternalEventCorrelationTier = 'exact' | 'heuristic' | 'unmatched';
export type ExternalEventStatus =
  | 'received'
  | 'superseded'
  | 'correlated'
  | 'verified_stale'
  | 'pending_approval'
  | 'dispatched'
  | 'done'
  | 'failed';

export interface NativeExternalEventRecord {
  id: string;
  dedupeKey: string;
  source: string;
  eventType: string;
  resourceKey: string;
  resourceVersion: number;
  project: string | null;
  repo: string | null;
  branch: string | null;
  commitSha: string | null;
  workItemId: number | null;
  prId: number | null;
  buildId: number | null;
  rid: string | null;
  todoId: string | null;
  correlationTier: ExternalEventCorrelationTier;
  payloadJson: string;
  status: ExternalEventStatus;
  statusDetail: string | null;
  occurredAt: number;
  processedAt: number | null;
}

export interface NativeExternalEventIngestResult {
  duplicate: boolean;
  event: NativeExternalEventRecord;
}

export type DispatchActionKind =
  | 'session_create'
  | 'session_resume'
  | 'session_prompt'
  | 'session_steer'
  | 'session_interrupt'
  | 'ado_comment'
  | 'ado_state_write'
  | 'rc_report';

export type DispatchActionState =
  | 'awaiting_approval'
  | 'prepared'
  | 'dispatched'
  | 'verifying_delivery'
  | 'acknowledged'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface NativeDispatchActionRecord {
  id: string;
  idempotencyKey: string;
  todoId: string;
  eventId: string | null;
  sessionId: string | null;
  actionKind: DispatchActionKind;
  specJson: string;
  baselineMarker: string | null;
  state: DispatchActionState;
  receiptRef: string | null;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export type WorkRunStatus =
  | 'queued'
  | 'running'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'canceled';

export type WorkRunTriggerSource =
  | 'assign'
  | 'status'
  | 'mention'
  | 'steer'
  | 'workflow'
  | 'autopilot'
  | 'manual';

export interface NativeWorkRunRecord {
  id: string;
  todoId: string;
  agentId: string;
  agentName: string;
  runtimeLabel: string | null;
  triggerSource: WorkRunTriggerSource;
  status: WorkRunStatus;
  summary: string | null;
  steps: string[];
  tokenCount: number;
  cacheHitPct: number | null;
  startedAt: number;
  endedAt: number | null;
  updatedAt: number;
  sessionId?: string | null;
  workDir?: string | null;
  branchName?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  coalescedCommentIds?: string[];
  cancelRequestedAt?: number | null;
  heartbeatAt?: number | null;
  errorCode?: string | null;
}

export interface CreateNativeWorkRunInput {
  todoId: string;
  agentId: string;
  agentName: string;
  runtimeLabel?: string | null;
  triggerSource?: WorkRunTriggerSource;
  status?: WorkRunStatus;
  summary?: string | null;
  steps?: string[];
  tokenCount?: number;
  cacheHitPct?: number | null;
  sessionId?: string | null;
  workDir?: string | null;
  branchName?: string | null;
  coalescedCommentIds?: string[];
}

export interface UpdateNativeWorkRunInput {
  status?: WorkRunStatus;
  summary?: string | null;
  steps?: string[];
  tokenCount?: number;
  cacheHitPct?: number | null;
  endedAt?: number | null;
  sessionId?: string | null;
  workDir?: string | null;
  branchName?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  coalescedCommentIds?: string[];
  cancelRequestedAt?: number | null;
  heartbeatAt?: number | null;
  errorCode?: string | null;
}

export type WorkRunEventType =
  | 'status'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'assistant_delta'
  | 'usage'
  | 'error';

export interface NativeWorkRunEventRecord {
  id: number;
  runId: string;
  seq: number;
  eventType: WorkRunEventType;
  toolName: string | null;
  title: string | null;
  inputJson: string | null;
  outputText: string | null;
  createdAt: number;
}

export interface AppendNativeWorkRunEventInput {
  runId: string;
  seq: number;
  eventType: WorkRunEventType;
  toolName?: string | null;
  title?: string | null;
  inputJson?: string | null;
  outputText?: string | null;
}

export interface NativeWorkSquadRecord {
  id: string;
  name: string;
  description: string;
  mode: 'leader' | 'direct';
  leaderBotId: string;
  memberBotIds: string[];
  workflowStage: 'in_progress' | 'verifying' | null;
  createdAt: number;
  updatedAt: number;
}

export interface NativeWorkSquadHandoffRecord {
  id: string;
  todoId: string;
  squadId: string;
  fromBotId: string;
  toBotId: string;
  reason: string;
  createdAt: number;
}

export type WorkCommentKind = 'comment' | 'note' | 'steer' | 'question' | 'answer';

export interface AgentQuestionOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface AgentQuestionItem {
  id: string;
  type: 'single' | 'multiple';
  title: string;
  description?: string;
  options: AgentQuestionOption[];
  allowOther?: boolean;
}

export interface AgentQuestionPayload {
  text?: string;
  questions: AgentQuestionItem[];
}

export interface NativeWorkCommentRecord {
  id: string;
  todoId: string;
  authorKind: 'human' | 'agent' | 'system';
  authorId: string | null;
  authorName: string;
  kind: WorkCommentKind;
  body: string;
  questionJson: string | null;
  answeredBy: string | null;
  answeredAt: number | null;
  answerJson: string | null;
  createdAt: number;
}

export interface AddNativeWorkCommentInput {
  todoId: string;
  authorKind?: 'human' | 'agent' | 'system';
  authorId?: string | null;
  authorName: string;
  kind?: WorkCommentKind;
  body: string;
  questionJson?: string | null;
}

export interface AnswerNativeWorkCommentInput {
  id: string;
  answeredBy: string;
  answerJson: string;
}

export interface NativeWorkLedgerSnapshot {
  cards: NativeWorkCard[];
  links: NativeWorkLink[];
  sessions: NativeWorkSessionRecord[];
  evidences: NativeWorkEvidence[];
  events: NativeExternalEventRecord[];
  actions: NativeDispatchActionRecord[];
  runs?: NativeWorkRunRecord[];
  comments?: NativeWorkCommentRecord[];
  squads?: NativeWorkSquadRecord[];
}

export async function readNativeWorkLedgerSnapshot(): Promise<NativeWorkLedgerSnapshot> {
  return invoke<NativeWorkLedgerSnapshot>('butler_work_ledger_snapshot');
}

export async function createNativeWorkRun(
  input: CreateNativeWorkRunInput,
): Promise<NativeWorkRunRecord> {
  return invoke<NativeWorkRunRecord>('butler_work_run_create', { input });
}

export async function updateNativeWorkRun(
  id: string,
  patch: UpdateNativeWorkRunInput,
): Promise<NativeWorkRunRecord> {
  return invoke<NativeWorkRunRecord>('butler_work_run_update', { id, patch });
}

export async function reconcileNativeOrphanWorkRuns(
  maxStaleMs?: number | null,
): Promise<NativeWorkRunRecord[]> {
  const res = await invoke<NativeWorkRunRecord[] | null>('butler_work_run_reconcile_orphans', {
    maxStaleMs: maxStaleMs ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function appendNativeWorkRunEvent(
  input: AppendNativeWorkRunEventInput,
): Promise<NativeWorkRunEventRecord> {
  return invoke<NativeWorkRunEventRecord>('butler_work_run_append_event', { input });
}

export async function listNativeWorkRunEvents(
  runId: string,
  afterSeq?: number | null,
): Promise<NativeWorkRunEventRecord[]> {
  const res = await invoke<NativeWorkRunEventRecord[] | null>('butler_work_run_events_list', {
    runId,
    afterSeq: afterSeq ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function requestNativeWorkRunCancel(id: string): Promise<NativeWorkRunRecord> {
  return invoke<NativeWorkRunRecord>('butler_work_run_request_cancel', { id });
}

export async function listNativeWorkSquads(): Promise<NativeWorkSquadRecord[]> {
  const res = await invoke<NativeWorkSquadRecord[] | null>('butler_work_squad_list');
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkSquad(input: {
  id: string;
  name: string;
  description?: string;
  mode: 'leader' | 'direct';
  leaderBotId: string;
  memberBotIds: string[];
  workflowStage?: 'in_progress' | 'verifying' | null;
}): Promise<NativeWorkSquadRecord> {
  return invoke<NativeWorkSquadRecord>('butler_work_squad_upsert', { input });
}

export async function deleteNativeWorkSquad(id: string): Promise<boolean> {
  return invoke<boolean>('butler_work_squad_delete', { id });
}

export async function recordNativeWorkSquadHandoff(input: {
  todoId: string;
  squadId: string;
  fromBotId: string;
  toBotId: string;
  reason: string;
}): Promise<NativeWorkSquadHandoffRecord> {
  return invoke<NativeWorkSquadHandoffRecord>('butler_work_squad_handoff_record', { input });
}

export async function listNativeWorkSquadHandoffs(input?: {
  todoId?: string | null;
  sinceMs?: number | null;
}): Promise<NativeWorkSquadHandoffRecord[]> {
  const res = await invoke<NativeWorkSquadHandoffRecord[] | null>('butler_work_squad_handoff_list', {
    todoId: input?.todoId ?? null,
    sinceMs: input?.sinceMs ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export interface NativeWorkLabelRecord {
  id: string;
  name: string;
  color: string;
  description: string;
  updatedAt: number;
}

export type WorkNotificationKind =
  | 'veto'
  | 'question'
  | 'approval'
  | 'mention'
  | 'run_done'
  | 'run_failed'
  | 'assign'
  | 'change';

export interface NativeWorkNotificationRecord {
  id: string;
  todoId: string;
  kind: WorkNotificationKind;
  title: string;
  body: string;
  actorName: string;
  readAt: number | null;
  archivedAt: number | null;
  snoozedUntil: number | null;
  createdAt: number;
  updatedAt: number;
}

export async function listNativeWorkLabels(): Promise<NativeWorkLabelRecord[]> {
  const res = await invoke<NativeWorkLabelRecord[] | null>('butler_work_label_list');
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkLabel(input: {
  id?: string | null;
  name: string;
  color?: string | null;
  description?: string | null;
}): Promise<NativeWorkLabelRecord> {
  return invoke<NativeWorkLabelRecord>('butler_work_label_upsert', { input });
}

export async function deleteNativeWorkLabel(id: string): Promise<boolean> {
  return invoke<boolean>('butler_work_label_delete', { id });
}

export async function listNativeWorkNotifications(limit = 200): Promise<NativeWorkNotificationRecord[]> {
  const res = await invoke<NativeWorkNotificationRecord[] | null>('butler_work_notification_list', {
    limit,
  });
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkNotification(input: {
  id: string;
  todoId: string;
  kind: WorkNotificationKind;
  title: string;
  body?: string;
  actorName?: string;
  createdAt?: number;
}): Promise<NativeWorkNotificationRecord> {
  return invoke<NativeWorkNotificationRecord>('butler_work_notification_upsert', { input });
}

export async function patchNativeWorkNotification(input: {
  id: string;
  readAt?: number | null;
  archivedAt?: number | null;
  snoozedUntil?: number | null;
}): Promise<NativeWorkNotificationRecord> {
  return invoke<NativeWorkNotificationRecord>('butler_work_notification_patch', { input });
}

export async function archiveAllNativeWorkNotifications(): Promise<number> {
  return invoke<number>('butler_work_notification_archive_all');
}

export type WorkWakeupKind = 'schedule' | 'blockers_done' | 'children_done' | 'stage_change' | 'pr_checks';

export interface NativeWorkWakeupRecord {
  id: string;
  todoId: string;
  kind: WorkWakeupKind;
  cronExpr: string | null;
  fireAt: number | null;
  conditionJson: string | null;
  instruction: string;
  targetAgentId: string | null;
  enabled: boolean;
  maxFires: number;
  fireCount: number;
  nextFireAt: number | null;
  lastFiredAt: number | null;
  lastOutcome: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NativeWorkDependencyRecord {
  todoId: string;
  dependsOnId: string;
  createdAt: number;
}

export type WorkProjectStatus = 'planned' | 'active' | 'paused' | 'completed';

export interface NativeWorkProjectRecord {
  id: string;
  projectKey: string;
  title: string;
  description: string;
  status: WorkProjectStatus;
  priority: number;
  leadAgentId: string | null;
  repoUrl: string | null;
  localDir: string | null;
  executionMode: 'in_place' | 'worktree';
  checkinEnabled: boolean;
  checkinIntervalSec: number;
  checkinLastAt: number | null;
  checkinLastHash: string | null;
  checkinIdlePaused: boolean;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface NativeWorkViewRecord {
  id: string;
  name: string;
  filtersJson: string;
  viewMode: string;
  pinned: boolean;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface NativeWorkDocRecord {
  id: string;
  projectKey: string | null;
  parentId: string | null;
  title: string;
  content: string;
  revision: number;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface NativeWorkDocRevisionRecord {
  id: string;
  docId: string;
  revision: number;
  content: string;
  summary: string;
  createdAt: number;
}

export async function listNativeWorkWakeups(todoId?: string | null): Promise<NativeWorkWakeupRecord[]> {
  const res = await invoke<NativeWorkWakeupRecord[] | null>('butler_work_wakeup_list', { todoId: todoId ?? null });
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkWakeup(input: {
  id?: string | null;
  todoId: string;
  kind: WorkWakeupKind;
  cronExpr?: string | null;
  fireAt?: number | null;
  conditionJson?: string | null;
  instruction?: string;
  targetAgentId?: string | null;
  enabled?: boolean;
  maxFires?: number;
  fireCount?: number;
  nextFireAt?: number | null;
  lastFiredAt?: number | null;
  lastOutcome?: string | null;
}): Promise<NativeWorkWakeupRecord> {
  return invoke<NativeWorkWakeupRecord>('butler_work_wakeup_upsert', { input });
}

export async function deleteNativeWorkWakeup(id: string): Promise<boolean> {
  return invoke<boolean>('butler_work_wakeup_delete', { id });
}

export async function listNativeWorkDependencies(): Promise<NativeWorkDependencyRecord[]> {
  const res = await invoke<NativeWorkDependencyRecord[] | null>('butler_work_dependency_list');
  return Array.isArray(res) ? res : [];
}

export async function addNativeWorkDependency(todoId: string, dependsOnId: string): Promise<NativeWorkDependencyRecord> {
  return invoke<NativeWorkDependencyRecord>('butler_work_dependency_add', { todoId, dependsOnId });
}

export async function removeNativeWorkDependency(todoId: string, dependsOnId: string): Promise<boolean> {
  return invoke<boolean>('butler_work_dependency_remove', { todoId, dependsOnId });
}

export async function listNativeWorkProjects(): Promise<NativeWorkProjectRecord[]> {
  const res = await invoke<NativeWorkProjectRecord[] | null>('butler_work_project_list');
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkProject(input: {
  id?: string | null;
  projectKey: string;
  title: string;
  description?: string;
  status?: WorkProjectStatus;
  priority?: number;
  leadAgentId?: string | null;
  repoUrl?: string | null;
  localDir?: string | null;
  executionMode?: 'in_place' | 'worktree';
  checkinEnabled?: boolean;
  checkinIntervalSec?: number;
  checkinLastAt?: number | null;
  checkinLastHash?: string | null;
  checkinIdlePaused?: boolean;
  archivedAt?: number | null;
}): Promise<NativeWorkProjectRecord> {
  return invoke<NativeWorkProjectRecord>('butler_work_project_upsert', { input });
}

export async function deleteNativeWorkProject(id: string): Promise<boolean> {
  return invoke<boolean>('butler_work_project_delete', { id });
}

export async function listNativeWorkViews(): Promise<NativeWorkViewRecord[]> {
  const res = await invoke<NativeWorkViewRecord[] | null>('butler_work_view_list');
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkView(input: {
  id?: string | null;
  name: string;
  filtersJson?: string;
  viewMode?: string;
  pinned?: boolean;
  position?: number;
}): Promise<NativeWorkViewRecord> {
  return invoke<NativeWorkViewRecord>('butler_work_view_upsert', { input });
}

export async function deleteNativeWorkView(id: string): Promise<boolean> {
  return invoke<boolean>('butler_work_view_delete', { id });
}

export async function listNativeWorkDocs(): Promise<NativeWorkDocRecord[]> {
  const res = await invoke<NativeWorkDocRecord[] | null>('butler_work_doc_list');
  return Array.isArray(res) ? res : [];
}

export async function upsertNativeWorkDoc(input: {
  id?: string | null;
  projectKey?: string | null;
  parentId?: string | null;
  title: string;
  content: string;
  expectedRevision?: number | null;
  updatedBy?: string;
  summary?: string;
}): Promise<NativeWorkDocRecord> {
  return invoke<NativeWorkDocRecord>('butler_work_doc_upsert', { input });
}

export async function deleteNativeWorkDoc(id: string): Promise<boolean> {
  return invoke<boolean>('butler_work_doc_delete', { id });
}

export async function listNativeWorkDocRevisions(docId: string): Promise<NativeWorkDocRevisionRecord[]> {
  const res = await invoke<NativeWorkDocRevisionRecord[] | null>('butler_work_doc_revisions_list', { docId });
  return Array.isArray(res) ? res : [];
}

export async function rollbackNativeWorkDoc(
  docId: string,
  targetRevision: number,
  updatedBy?: string,
): Promise<NativeWorkDocRecord> {
  return invoke<NativeWorkDocRecord>('butler_work_doc_rollback', {
    docId,
    targetRevision,
    updatedBy: updatedBy ?? null,
  });
}

export interface NativeBotWebhookDeliveryRecord {
  id: string;
  webhookId: string;
  accountScope: string;
  receivedAt: number;
  statusCode: number;
  rejectReason: string | null;
  matchedFields: string[];
  payloadPreview: string;
  enqueuedTaskId: string | null;
  replayedFromId?: string | null;
}

export async function listNativeBotWebhookDeliveries(
  accountScope: string,
  webhookId?: string | null,
): Promise<NativeBotWebhookDeliveryRecord[]> {
  const res = await invoke<NativeBotWebhookDeliveryRecord[] | null>(
    'butler_bot_webhook_deliveries_list',
    { accountScope, webhookId: webhookId ?? null },
  );
  return Array.isArray(res) ? res : [];
}

export async function replayNativeBotWebhookDelivery(
  accountScope: string,
  deliveryId: string,
): Promise<NativeBotWebhookDeliveryRecord> {
  return invoke<NativeBotWebhookDeliveryRecord>('butler_bot_webhook_delivery_replay', {
    accountScope,
    deliveryId,
  });
}

export async function addNativeWorkComment(
  input: AddNativeWorkCommentInput,
): Promise<NativeWorkCommentRecord> {
  return invoke<NativeWorkCommentRecord>('butler_work_comment_add', { input });
}

export async function answerNativeWorkComment(
  input: AnswerNativeWorkCommentInput,
): Promise<NativeWorkCommentRecord> {
  return invoke<NativeWorkCommentRecord>('butler_work_comment_answer', { input });
}

export async function updateNativeWorkCard(
  todoId: string,
  patch: Record<string, unknown>,
): Promise<NativeWorkCard> {
  return invoke<NativeWorkCard>('butler_work_card_update', { id: todoId, patch });
}

export async function upsertNativeWorkLink(
  input: Record<string, unknown>,
): Promise<NativeWorkLink> {
  return invoke<NativeWorkLink>('butler_work_link_upsert', { link: input });
}

export async function upsertNativeWorkSession(
  input: Record<string, unknown>,
): Promise<NativeWorkSessionRecord> {
  return invoke<NativeWorkSessionRecord>('butler_work_session_upsert', { session: input });
}

export async function addNativeWorkEvidence(
  input: Record<string, unknown>,
): Promise<NativeWorkEvidence> {
  return invoke<NativeWorkEvidence>('butler_work_evidence_add', { evidence: input });
}

export async function ingestNativeExternalEvent(
  input: Record<string, unknown>,
): Promise<NativeExternalEventIngestResult> {
  return invoke<NativeExternalEventIngestResult>('butler_external_event_ingest', { event: input });
}

export async function prepareNativeDispatchAction(
  input: Record<string, unknown>,
): Promise<NativeDispatchActionRecord> {
  return invoke<NativeDispatchActionRecord>('butler_dispatch_action_prepare', { action: input });
}

export async function transitionNativeDispatchAction(
  input: Record<string, unknown>,
): Promise<NativeDispatchActionRecord> {
  return invoke<NativeDispatchActionRecord>('butler_dispatch_action_transition', { transition: input });
}


export interface NativeWorkspaceGitSnapshot {
  contentFingerprint: string;
  workspaceRoot: string;
  repoTopLevel: string;
  branch: string | null;
  headSha: string | null;
  isWorktree: boolean;
  dirtyFiles: string[];
  diffStat: string | null;
  recentCommits: string[];
  unpushedCommits?: number;
  hasUntracked?: boolean;
}

export interface NativeManagedWorktreeInfo {
  worktreePath: string;
  repoTopLevel: string;
  branch: string;
  headSha: string;
  reused: boolean;
}

export async function inspectNativeWorkspaceGit(
  workspaceRoot: string,
): Promise<NativeWorkspaceGitSnapshot> {
  return invoke<NativeWorkspaceGitSnapshot>('butler_workspace_git_inspect', { workspaceRoot });
}

export async function prepareNativeWorktree(input: {
  repoRoot: string;
  branchName: string;
  baseRef?: string | null;
  slug?: string | null;
  isolatedGitMetadata?: boolean | null;
}): Promise<NativeManagedWorktreeInfo> {
  return invoke<NativeManagedWorktreeInfo>('butler_worktree_prepare', { input });
}

export async function removeNativeWorktree(
  repoRoot: string,
  worktreePath: string,
  options?: { force?: boolean },
): Promise<void> {
  await invoke('butler_worktree_remove', {
    repoRoot,
    worktreePath,
    force: options?.force ?? false,
  });
}

export interface GitDiffFileSummary {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
  patch: string;
  truncated: boolean;
}

export interface GitWorkspaceDiff {
  workspaceRoot: string;
  repoTopLevel: string;
  branch: string | null;
  headSha: string | null;
  baseRef: string | null;
  compareRef: string | null;
  ahead: number;
  behind: number;
  totalAdditions: number;
  totalDeletions: number;
  files: GitDiffFileSummary[];
  truncatedTotal: boolean;
}

export interface GitCheckpointRecord {
  id: string;
  refName: string;
  commitSha: string;
  treeSha: string;
  label: string;
  turnId: string | null;
  createdAt: number;
  changedFiles: number;
}

export interface GitCommitResult {
  commitSha: string;
  branch: string | null;
  summary: string;
}

export interface GitPushResult {
  remote: string;
  branch: string;
  output: string;
}

export interface GitCreatePrResult {
  created: boolean;
  url: string | null;
  fallbackCompareUrl: string | null;
  message: string;
}

export interface GitWorktreeItem {
  path: string;
  headSha: string | null;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  isCurrent: boolean;
  isManaged: boolean;
}

export interface GitBranchItem {
  name: string;
  current: boolean;
  upstream: string | null;
}

export async function diffWorkspaceGit(
  workspaceRoot: string,
  baseRef?: string | null,
): Promise<GitWorkspaceDiff> {
  return invoke<GitWorkspaceDiff>('butler_git_diff_workspace', {
    workspaceRoot,
    baseRef: baseRef ?? null,
  });
}

export async function createGitCheckpoint(
  workspaceRoot: string,
  label: string,
  turnId?: string | null,
): Promise<GitCheckpointRecord> {
  return invoke<GitCheckpointRecord>('butler_git_checkpoint_create', {
    workspaceRoot,
    label,
    turnId: turnId ?? null,
  });
}

export async function listGitCheckpoints(
  workspaceRoot: string,
): Promise<GitCheckpointRecord[]> {
  const res = await invoke<GitCheckpointRecord[] | null>('butler_git_checkpoint_list', { workspaceRoot });
  return Array.isArray(res) ? res : [];
}

export async function diffGitCheckpoints(
  workspaceRoot: string,
  fromRef: string,
  toRef?: string | null,
): Promise<GitWorkspaceDiff> {
  return invoke<GitWorkspaceDiff>('butler_git_checkpoint_diff', {
    workspaceRoot,
    fromRef,
    toRef: toRef ?? null,
  });
}

export async function revertGitCheckpoint(
  workspaceRoot: string,
  checkpointId: string,
  mode: 'working_tree' = 'working_tree',
): Promise<GitCheckpointRecord> {
  return invoke<GitCheckpointRecord>('butler_git_checkpoint_revert', {
    workspaceRoot,
    checkpointId,
    mode,
  });
}

export async function stageGitFile(workspaceRoot: string, path: string): Promise<void> {
  await invoke('butler_git_stage_file', { workspaceRoot, path });
}

export async function unstageGitFile(workspaceRoot: string, path: string): Promise<void> {
  await invoke('butler_git_unstage_file', { workspaceRoot, path });
}

export async function discardGitFile(workspaceRoot: string, path: string): Promise<void> {
  await invoke('butler_git_discard_file', { workspaceRoot, path });
}

export async function commitGitChanges(
  workspaceRoot: string,
  message: string,
  stageAll = false,
): Promise<GitCommitResult> {
  return invoke<GitCommitResult>('butler_git_commit', { workspaceRoot, message, stageAll });
}

export async function pushGitBranch(input: {
  workspaceRoot: string;
  remote?: string | null;
  branch?: string | null;
  setUpstream?: boolean;
}): Promise<GitPushResult> {
  return invoke<GitPushResult>('butler_git_push', {
    workspaceRoot: input.workspaceRoot,
    remote: input.remote ?? null,
    branch: input.branch ?? null,
    setUpstream: input.setUpstream ?? true,
  });
}

export async function createGitPullRequest(input: {
  workspaceRoot: string;
  title: string;
  body?: string | null;
  base?: string | null;
  draft?: boolean;
}): Promise<GitCreatePrResult> {
  return invoke<GitCreatePrResult>('butler_git_create_pr', {
    workspaceRoot: input.workspaceRoot,
    title: input.title,
    body: input.body ?? null,
    base: input.base ?? null,
    draft: input.draft ?? false,
  });
}

export async function listGitWorktrees(workspaceRoot: string): Promise<GitWorktreeItem[]> {
  const res = await invoke<GitWorktreeItem[] | null>('butler_worktree_list', { workspaceRoot });
  return Array.isArray(res) ? res : [];
}

export async function listGitBranches(workspaceRoot: string): Promise<GitBranchItem[]> {
  const res = await invoke<GitBranchItem[] | null>('butler_git_branch_list', { workspaceRoot });
  return Array.isArray(res) ? res : [];
}

export async function checkoutGitBranch(
  workspaceRoot: string,
  branch: string,
  create = false,
): Promise<void> {
  await invoke('butler_git_branch_checkout', { workspaceRoot, branch, create });
}

export interface ButlerTerminalOutputSnapshot {
  output: string;
  truncated: boolean;
  exitStatus: { exitCode: number | null; signal: string | null } | null;
}

export async function startButlerTerminal(input: {
  workspaceRoot: string;
  shell?: string | null;
  cwd?: string | null;
}): Promise<string> {
  return invoke<string>('butler_terminal_start', {
    workspaceRoot: input.workspaceRoot,
    shell: input.shell ?? null,
    cwd: input.cwd ?? null,
  });
}

export async function writeButlerTerminal(terminalId: string, data: string): Promise<void> {
  await invoke('butler_terminal_write', { terminalId, data });
}

export async function readButlerTerminalOutput(
  terminalId: string,
): Promise<ButlerTerminalOutputSnapshot> {
  return invoke<ButlerTerminalOutputSnapshot>('butler_terminal_output', { terminalId });
}

export async function killButlerTerminal(terminalId: string): Promise<void> {
  await invoke('butler_terminal_kill', { terminalId });
}

export async function releaseButlerTerminal(terminalId: string): Promise<void> {
  await invoke('butler_terminal_release', { terminalId });
}

export interface PtySnapshot {
  bufferedOutput: string;
  exited: boolean;
  exitCode: number | null;
  cwd: string;
}

export async function startButlerPty(input: {
  workspaceRoot: string;
  cwd?: string | null;
  shell?: string | null;
  command?: string | null;
  args?: string[] | null;
  cols?: number | null;
  rows?: number | null;
}): Promise<string> {
  return invoke<string>('butler_pty_start', {
    input: {
      workspaceRoot: input.workspaceRoot,
      cwd: input.cwd ?? null,
      shell: input.shell ?? null,
      command: input.command ?? null,
      args: input.args ?? null,
      cols: input.cols ?? null,
      rows: input.rows ?? null,
    },
  });
}

export async function writeButlerPty(terminalId: string, data: string): Promise<void> {
  await invoke('butler_pty_write', { terminalId, data });
}

export async function resizeButlerPty(
  terminalId: string,
  cols: number,
  rows: number,
): Promise<void> {
  await invoke('butler_pty_resize', { terminalId, cols, rows });
}

export async function snapshotButlerPty(terminalId: string): Promise<PtySnapshot> {
  return invoke<PtySnapshot>('butler_pty_snapshot', { terminalId });
}

export async function killButlerPty(terminalId: string): Promise<void> {
  await invoke('butler_pty_kill', { terminalId });
}

export async function listActivePtys(
  workspaceRoot?: string | null,
): Promise<ActivePtySessionSummary[]> {
  const res = await invoke<ActivePtySessionSummary[] | null>('butler_pty_list_active', {
    workspaceRoot: workspaceRoot ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function listSleepingSessions(
  workspaceRoot?: string | null,
): Promise<SleepingSessionRecord[]> {
  const res = await invoke<SleepingSessionRecord[] | null>('butler_sleeping_sessions_list', {
    workspaceRoot: workspaceRoot ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function upsertSleepingSession(
  input: SleepingSessionUpsertInput,
): Promise<SleepingSessionRecord[]> {
  const res = await invoke<SleepingSessionRecord[] | null>('butler_sleeping_sessions_upsert', {
    input: {
      id: input.id ?? null,
      workspaceRoot: input.workspaceRoot,
      provider: input.provider,
      nativeSessionId: input.nativeSessionId ?? null,
      title: input.title,
      command: input.command ?? null,
      args: input.args ?? null,
      cwd: input.cwd ?? null,
      reason: input.reason ?? null,
    },
  });
  return Array.isArray(res) ? res : [];
}

export async function removeSleepingSession(id: string): Promise<SleepingSessionRecord[]> {
  const res = await invoke<SleepingSessionRecord[] | null>('butler_sleeping_sessions_remove', {
    id,
  });
  return Array.isArray(res) ? res : [];
}

export async function confirmDesktopAppExit(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('butler_confirm_app_exit');
}

export async function detectExternalTools(): Promise<
  Array<{ id: string; label: string; available: boolean; kind: string }>
> {
  const res = await invoke<
    Array<{ id: string; label: string; available: boolean; kind: string }> | null
  >('butler_external_tools_detect');
  return Array.isArray(res) ? res : [];
}

export async function openInExternalTool(input: {
  toolId: string;
  workspaceRoot: string;
  filePath?: string | null;
  provider?: string | null;
  sessionId?: string | null;
}): Promise<void> {
  await invoke('butler_open_in_external_tool', {
    input: {
      toolId: input.toolId,
      workspaceRoot: input.workspaceRoot,
      filePath: input.filePath ?? null,
      provider: input.provider ?? null,
      sessionId: input.sessionId ?? null,
    },
  });
}

export async function pollWorkspaceExternalPulse(input: {
  workspaceRoot: string;
  provider?: string | null;
  sessionId?: string | null;
  sourcePath?: string | null;
  messageLimit?: number;
}): Promise<{
  workspaceRoot: string;
  externalWriterActive: boolean;
  writerHint: string | null;
  transcriptMtimeMs: number | null;
  transcriptSizeBytes: number | null;
  latestMessages: LocalSessionMessage[];
  gitSnapshot: NativeWorkspaceGitSnapshot | null;
}> {
  return invoke('butler_workspace_external_pulse', {
    input: {
      workspaceRoot: input.workspaceRoot,
      provider: input.provider ?? null,
      sessionId: input.sessionId ?? null,
      sourcePath: input.sourcePath ?? null,
      messageLimit: input.messageLimit ?? 16,
    },
  });
}

export async function listWorkspaceFiles(
  workspaceRoot: string,
  query?: string,
  limit = 60,
): Promise<string[]> {
  const res = await invoke<string[] | null>('butler_workspace_list_files', {
    workspaceRoot,
    query: query ?? null,
    limit,
  });
  return Array.isArray(res) ? res : [];
}

export type PiProviderPreset =
  | 'deepseek'
  | 'custom-openai'
  | 'ollama'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'openrouter';

export type PiApiProtocol =
  | 'auto'
  | 'openai-responses'
  | 'openai-completions'
  | 'anthropic-messages'
  | 'google-generative-ai'
  | 'azure-openai-responses'
  | 'mistral-conversations'
  | 'bedrock-converse-stream';

export interface PiConfigView {
  provider: PiProviderPreset;
  apiProtocol?: PiApiProtocol;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint?: string | null;
  defaultModel: string;
  extraModels: string[];
  manualPath?: string | null;
}

export interface PiConfigWriteInput {
  provider?: PiProviderPreset;
  apiProtocol?: PiApiProtocol;
  baseUrl?: string;
  apiKey?: string;
  defaultModel?: string;
  extraModels?: string[];
  manualPath?: string;
}

export interface PiEndpointProbeInput {
  baseUrl: string;
  apiKey?: string;
  provider?: PiProviderPreset;
  apiProtocol?: PiApiProtocol;
  preferredModel?: string;
}

export interface PiProtocolProbeDetail {
  protocol: string;
  status: 'verified' | 'detected' | 'unsupported' | 'error' | string;
  httpStatus?: number | null;
  message?: string | null;
}

export interface PiEndpointProbeResult {
  ok: boolean;
  normalizedBaseUrl: string;
  detectedProtocol: PiApiProtocol;
  supportedProtocols: PiApiProtocol[];
  probeDetails: PiProtocolProbeDetail[];
  discoveredModels: string[];
  suggestedModel?: string | null;
  latencyMs: number;
  summary: string;
}

export interface PiLocalGatewayCandidate {
  id: string;
  label: string;
  baseUrl: string;
  protocol: PiApiProtocol;
  models: string[];
  latencyMs: number;
}

export interface PiRuntimeProbe {
  ready: boolean;
  version?: string | null;
  nodePath?: string | null;
  nodeVersion?: string | null;
  packagePath?: string | null;
  source?: 'manual' | 'bundled' | 'standard' | 'system' | null;
  configuredProvider: string;
  defaultModel: string;
  hasCredentials: boolean;
  reason?: string | null;
}

export async function probePiRuntime(manualPath?: string | null): Promise<PiRuntimeProbe> {
  return invoke<PiRuntimeProbe>('pi_runtime_probe', { manualPath: manualPath ?? null });
}

export async function readPiConfig(): Promise<PiConfigView> {
  return invoke<PiConfigView>('pi_config_read');
}

export async function resolveBundledPstackEntry(): Promise<{ path: string; disabledSkills: string[] } | null> {
  return invoke('resolve_bundled_pstack_entry');
}

export async function resolvePartnerPack(id: string): Promise<string> {
  return invoke('resolve_partner_pack', { id });
}

export async function writePiConfig(input: PiConfigWriteInput): Promise<PiConfigView> {
  return invoke<PiConfigView>('pi_config_write', { input });
}

export async function probePiEndpoint(input: PiEndpointProbeInput): Promise<PiEndpointProbeResult> {
  return invoke<PiEndpointProbeResult>('pi_endpoint_probe', { input });
}

export async function scanLocalPiGateways(): Promise<PiLocalGatewayCandidate[]> {
  const res = await invoke<PiLocalGatewayCandidate[] | null>('pi_local_gateways_scan');
  return Array.isArray(res) ? res : [];
}

// ============================================================================
// ACP (Agent Client Protocol) 本地 Agent 客户端与托管进程 / 工作区能力
// ============================================================================

export type AcpAgentPreset =
  | 'codex-acp'
  | 'antigravity'
  | 'claude-code'
  | 'kimi-cli'
  | 'copilot-cli'
  | 'gemini-cli'
  | 'opencode'
  | 'goose'
  | 'qwen-code'
  | 'dsh'
  | 'custom';

export interface AcpAgentProfile {
  id: string;
  sourceScope?: string | null;
  name: string;
  preset: string;
  command: string;
  args: string[];
  cwd: string | null;
  envKeys: string[];
  enabled: boolean;
  autoApproveSafeReads: boolean;
  description: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AcpAgentUpsertInput {
  id?: string | null;
  name: string;
  preset: string;
  command: string;
  args?: string[];
  cwd?: string | null;
  env?: Record<string, string>;
  clearEnvKeys?: string[];
  enabled?: boolean;
  autoApproveSafeReads?: boolean;
  description?: string | null;
}

export interface AcpDiscoveredCandidate {
  preset: string;
  name: string;
  command: string;
  args: string[];
  resolvedPath: string;
  version: string | null;
  alreadyRegistered: boolean;
}

export interface AcpAgentProbeResult {
  agentId: string;
  ready: boolean;
  resolvedPath: string | null;
  version: string | null;
  reason: string | null;
}

export interface AcpProcessInfo {
  processId: string;
  agentId: string;
  agentName: string;
  workspaceRoot: string;
  startedAt: number;
}

export interface DiscoveredLocalSession {
  provider: 'antigravity' | 'codex' | 'claude' | 'pi' | string;
  preset: string;
  nativeSessionId: string;
  title: string;
  preview: string | null;
  workspaceRoot: string;
  runtimeStatus: 'running' | 'idle' | string;
  createdAt: number;
  updatedAt: number;
  stepCount: number | null;
  sourcePath: string | null;
  sourceScope?: string;
  executionProfileId?: string | null;
}

export interface NativeResumeAuthorization {
  token: string;
  sessionId: string;
  sourceScope: string;
  accountScope: string;
  hostDeviceId: string;
}

export interface LocalSessionMessage {
  id: string;
  role: 'user' | 'assistant' | string;
  text: string;
  timestamp: number;
}

export interface AcpTerminalExitStatus {
  exitCode: number | null;
  signal: string | null;
}

export interface AcpTerminalOutputSnapshot {
  output: string;
  truncated: boolean;
  exitStatus: AcpTerminalExitStatus | null;
}

export async function acpAgentList(): Promise<AcpAgentProfile[]> {
  const res = await invoke<AcpAgentProfile[] | null>('acp_agent_list');
  return Array.isArray(res) ? res : [];
}

export async function acpAgentDiscover(): Promise<AcpDiscoveredCandidate[]> {
  const res = await invoke<AcpDiscoveredCandidate[] | null>('acp_agent_discover');
  return Array.isArray(res) ? res : [];
}

export async function acpAgentUpsert(input: AcpAgentUpsertInput): Promise<AcpAgentProfile> {
  return invoke<AcpAgentProfile>('acp_agent_upsert', { input });
}

export async function acpAgentDelete(agentId: string): Promise<boolean> {
  return invoke<boolean>('acp_agent_delete', { agentId });
}

export async function acpAgentProbe(agentId: string): Promise<AcpAgentProbeResult> {
  return invoke<AcpAgentProbeResult>('acp_agent_probe', { agentId });
}

export async function acpProcessStart(
  agentId: string,
  workspaceRoot: string,
  nativeResume?: NativeResumeAuthorization,
): Promise<AcpProcessInfo> {
  return invoke<AcpProcessInfo>('acp_process_start', { agentId, workspaceRoot, nativeResume: nativeResume ?? null });
}

/** Only call after the user explicitly confirms the original Codex has stopped. */
export async function acpLocalSessionHandoff(input: Omit<NativeResumeAuthorization, 'token'> & { workspaceRoot: string; profileId: string }): Promise<NativeResumeAuthorization> {
  const token = await invoke<string>('acp_local_session_handoff', input);
  return { ...input, token };
}

export async function acpProcessWrite(processId: string, line: string): Promise<void> {
  await invoke('acp_process_write', { processId, line });
}

export async function acpProcessStop(processId: string): Promise<void> {
  await invoke('acp_process_stop', { processId });
}

export async function acpProcessList(): Promise<AcpProcessInfo[]> {
  const res = await invoke<AcpProcessInfo[] | null>('acp_process_list');
  return Array.isArray(res) ? res : [];
}

export async function acpLocalSessionsDiscover(
  limit = 120,
): Promise<DiscoveredLocalSession[]> {
  const res = await invoke<DiscoveredLocalSession[] | null>('acp_local_sessions_discover', { limit });
  return Array.isArray(res) ? res : [];
}

export async function queryButlerTokenUsage(): Promise<import('../lib/tokenUsage').TokenUsageReport> {
  return invoke<import('../lib/tokenUsage').TokenUsageReport>('butler_token_usage_query');
}

export async function acpLocalSessionMessages(input: {
  provider: string;
  sessionId: string;
  sourcePath?: string | null;
  sourceScope?: string;
  limit?: number;
}): Promise<LocalSessionMessage[]> {
  const res = await invoke<LocalSessionMessage[] | null>('acp_local_session_messages', {
    provider: input.provider,
    sessionId: input.sessionId,
    sourcePath: input.sourcePath ?? null,
    sourceScope: input.sourceScope ?? null,
    limit: input.limit ?? 24,
  });
  return Array.isArray(res) ? res : [];
}

export async function acpFsReadTextFile(
  workspaceRoot: string,
  path: string,
  line?: number | null,
  limit?: number | null,
): Promise<string> {
  return invoke<string>('acp_fs_read_text_file', {
    workspaceRoot,
    path,
    line: line ?? null,
    limit: limit ?? null,
  });
}

export async function acpFsWriteTextFile(
  workspaceRoot: string,
  path: string,
  content: string,
): Promise<void> {
  await invoke('acp_fs_write_text_file', { workspaceRoot, path, content });
}

export async function acpTerminalCreate(input: {
  workspaceRoot: string;
  command: string;
  args?: string[] | null;
  cwd?: string | null;
  env?: Record<string, string> | null;
  outputByteLimit?: number | null;
}): Promise<string> {
  return invoke<string>('acp_terminal_create', {
    workspaceRoot: input.workspaceRoot,
    command: input.command,
    args: input.args ?? null,
    cwd: input.cwd ?? null,
    env: input.env ?? null,
    outputByteLimit: input.outputByteLimit ?? null,
  });
}

export async function acpTerminalOutput(
  terminalId: string,
): Promise<AcpTerminalOutputSnapshot> {
  return invoke<AcpTerminalOutputSnapshot>('acp_terminal_output', { terminalId });
}

export async function acpTerminalWaitForExit(
  terminalId: string,
  timeoutMs?: number | null,
): Promise<AcpTerminalExitStatus> {
  return invoke<AcpTerminalExitStatus>('acp_terminal_wait_for_exit', {
    terminalId,
    timeoutMs: timeoutMs ?? null,
  });
}

export async function acpTerminalKill(terminalId: string): Promise<void> {
  await invoke('acp_terminal_kill', { terminalId });
}

export async function acpTerminalRelease(terminalId: string): Promise<void> {
  await invoke('acp_terminal_release', { terminalId });
}

// ============================================================================
// 管家长期记忆与个人助理摘要 (Butler Memory & Assistant Digests)
// ============================================================================

export type ButlerMemoryCategory =
  | 'preference'
  | 'project_fact'
  | 'workflow_habit'
  | 'person_context'
  | 'episodic_summary';

export type ButlerMemorySourceKind =
  | 'manual'
  | 'conversation'
  | 'workflow_report'
  | 'assistant_review';

export interface ButlerMemoryEntry {
  id: string;
  accountScope: string;
  category: ButlerMemoryCategory;
  title: string;
  content: string;
  tags: string[];
  workspaceRoot: string | null;
  sourceKind: ButlerMemorySourceKind;
  sourceRef: string | null;
  pinned: boolean;
  confidence: number;
  enabled: boolean;
  recallCount: number;
  lastRecalledAt: number | null;
  createdAt: number;
  updatedAt: number;
  supersededBy?: string | null;
  expiresAt?: number | null;
}

export interface ButlerMemoryUpsertInput {
  id?: string | null;
  accountScope: string;
  category: ButlerMemoryCategory;
  title: string;
  content: string;
  tags?: string[];
  workspaceRoot?: string | null;
  sourceKind: ButlerMemorySourceKind;
  sourceRef?: string | null;
  pinned?: boolean;
  confidence?: number;
  enabled?: boolean;
  supersedesId?: string | null;
  expiresAt?: number | null;
}

export interface ButlerMemoryFilter {
  accountScope: string;
  category?: ButlerMemoryCategory | null;
  workspaceRoot?: string | null;
  query?: string | null;
  enabledOnly?: boolean;
}

export type ButlerAssistantDigestKind =
  | 'morning_brief'
  | 'evening_review'
  | 'workflow_report'
  | 'focus_digest';

export interface ButlerAssistantDigest {
  id: string;
  accountScope: string;
  kind: ButlerAssistantDigestKind;
  dateKey: string;
  title: string;
  summaryMd: string;
  metricsJson: string;
  actionItemsJson: string;
  relatedTodoId: string | null;
  relatedSessionId: string | null;
  createdAt: number;
}

export interface ButlerAssistantDigestInput {
  id?: string | null;
  accountScope: string;
  kind: ButlerAssistantDigestKind;
  dateKey: string;
  title: string;
  summaryMd: string;
  metricsJson?: string;
  actionItemsJson?: string;
  relatedTodoId?: string | null;
  relatedSessionId?: string | null;
}

export async function butlerMemoryList(
  filter: ButlerMemoryFilter,
): Promise<ButlerMemoryEntry[]> {
  const res = await runWithButlerAccountIfManaged(() =>
    invoke<ButlerMemoryEntry[] | null>('butler_memory_list', {
      accountScope: filter.accountScope,
      category: filter.category ?? null,
      workspaceRoot: filter.workspaceRoot ?? null,
      query: filter.query ?? null,
      enabledOnly: filter.enabledOnly ?? null,
    }),
  );
  return Array.isArray(res) ? res : [];
}

export async function butlerMemoryUpsert(
  input: ButlerMemoryUpsertInput,
): Promise<ButlerMemoryEntry> {
  return runWithButlerAccountIfManaged(() =>
    invoke<ButlerMemoryEntry>('butler_memory_upsert', { input }),
  );
}

export async function butlerMemoryDelete(
  id: string,
  accountScope?: string,
): Promise<boolean> {
  return runWithButlerAccountIfManaged(() =>
    invoke<boolean>('butler_memory_delete', { id, accountScope: accountScope ?? null }),
  );
}

export async function butlerMemoryMarkRecalled(
  ids: string[],
  accountScope?: string,
): Promise<number> {
  return runWithButlerAccountIfManaged(() =>
    invoke<number>('butler_memory_mark_recalled', { ids, accountScope: accountScope ?? null }),
  );
}

export async function butlerMemoryClearScope(accountScope: string): Promise<number> {
  return runWithButlerAccountIfManaged(() =>
    invoke<number>('butler_memory_clear_scope', { accountScope }),
  );
}

export async function butlerAssistantDigestList(input: {
  accountScope: string;
  kind?: ButlerAssistantDigestKind | null;
  limit?: number | null;
}): Promise<ButlerAssistantDigest[]> {
  const res = await runWithButlerAccountIfManaged(() =>
    invoke<ButlerAssistantDigest[] | null>('butler_assistant_digest_list', {
      accountScope: input.accountScope,
      kind: input.kind ?? null,
      limit: input.limit ?? null,
    }),
  );
  return Array.isArray(res) ? res : [];
}

export async function butlerAssistantDigestSave(
  input: ButlerAssistantDigestInput,
): Promise<ButlerAssistantDigest> {
  return runWithButlerAccountIfManaged(() =>
    invoke<ButlerAssistantDigest>('butler_assistant_digest_save', { input }),
  );
}

export async function butlerAssistantDigestDelete(
  id: string,
  accountScope?: string,
): Promise<boolean> {
  return runWithButlerAccountIfManaged(() =>
    invoke<boolean>('butler_assistant_digest_delete', { id, accountScope: accountScope ?? null }),
  );
}

export type ButlerSkillApprovalPolicy = 'auto' | 'confirm_write' | 'confirm_all';

export interface ButlerSkillEntry {
  id: string;
  accountScope: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  instructionsMd: string;
  triggers: string[];
  allowedTools: string[];
  approvalPolicy: ButlerSkillApprovalPolicy | string;
  workspaceRoot: string | null;
  enabled: boolean;
  pinned: boolean;
  runCount: number;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ButlerSkillUpsertInput {
  id?: string | null;
  accountScope: string;
  slug?: string | null;
  name: string;
  description?: string | null;
  category?: string | null;
  instructionsMd: string;
  triggers?: string[];
  allowedTools?: string[];
  approvalPolicy?: ButlerSkillApprovalPolicy | string;
  workspaceRoot?: string | null;
  enabled?: boolean;
  pinned?: boolean;
}

export async function butlerSkillList(input: {
  accountScope: string;
  workspaceRoot?: string | null;
  includeDisabled?: boolean;
}): Promise<ButlerSkillEntry[]> {
  const res = await runWithButlerAccountIfManaged(() =>
    invoke<ButlerSkillEntry[] | null>('butler_skill_list', {
      accountScope: input.accountScope,
      workspaceRoot: input.workspaceRoot ?? null,
      includeDisabled: input.includeDisabled ?? true,
    }),
  );
  return Array.isArray(res) ? res : [];
}

export async function butlerSkillUpsert(
  input: ButlerSkillUpsertInput,
): Promise<ButlerSkillEntry> {
  return runWithButlerAccountIfManaged(() =>
    invoke<ButlerSkillEntry>('butler_skill_upsert', { input }),
  );
}

export async function butlerSkillDelete(
  id: string,
  accountScope?: string,
): Promise<boolean> {
  return runWithButlerAccountIfManaged(() =>
    invoke<boolean>('butler_skill_delete', { id, accountScope: accountScope ?? null }),
  );
}

export async function butlerSkillRecordRun(
  id: string,
  accountScope?: string,
): Promise<ButlerSkillEntry> {
  return runWithButlerAccountIfManaged(() =>
    invoke<ButlerSkillEntry>('butler_skill_record_run', { id, accountScope: accountScope ?? null }),
  );
}

export async function butlerSkillImportMarkdown(input: {
  accountScope: string;
  markdown: string;
  workspaceRoot?: string | null;
}): Promise<ButlerSkillEntry> {
  return runWithButlerAccountIfManaged(() =>
    invoke<ButlerSkillEntry>('butler_skill_import_markdown', {
      accountScope: input.accountScope,
      markdown: input.markdown,
      workspaceRoot: input.workspaceRoot ?? null,
    }),
  );
}

export async function butlerSkillExportMarkdown(
  id: string,
  accountScope?: string,
): Promise<string> {
  return runWithButlerAccountIfManaged(() =>
    invoke<string>('butler_skill_export_markdown', { id, accountScope: accountScope ?? null }),
  );
}

export interface ProjectPolicyConfig {
  version: number;
  allowedCommands: string[];
  deniedCommands: string[];
  allowedPaths: string[];
  deniedPaths: string[];
  requireApprovalForExternal: boolean;
  maxAutonomyMode: 'readonly' | 'confirm' | 'autonomous' | string;
  allowNetworkTools: boolean;
}

export interface ProjectPolicyDecision {
  verdict: 'allow' | 'confirm' | 'deny' | string;
  reason: string;
  matchedRule: string | null;
}

export async function butlerPolicyGet(workspaceRoot: string): Promise<ProjectPolicyConfig> {
  return invoke<ProjectPolicyConfig>('butler_policy_get', { workspaceRoot });
}

export async function butlerPolicySave(
  workspaceRoot: string,
  policy: ProjectPolicyConfig,
): Promise<ProjectPolicyConfig> {
  return invoke<ProjectPolicyConfig>('butler_policy_save', { workspaceRoot, policy });
}

export async function butlerPolicyEvaluate(input: {
  workspaceRoot: string;
  actionKind: string;
  target: string;
}): Promise<ProjectPolicyDecision> {
  return invoke<ProjectPolicyDecision>('butler_policy_evaluate', input);
}

export interface ButlerMcpServerView {
  id: string;
  name: string;
  transport: string;
  command: string;
  args: string[];
  publicEnv: Record<string, string>;
  secretEnvKeys: string[];
  hasSecrets: boolean;
  enabled: boolean;
  scope: string;
  workspaceRoot: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ButlerMcpServerUpsertInput {
  id?: string | null;
  name: string;
  command: string;
  args?: string[];
  publicEnv?: Record<string, string>;
  secretEnv?: Record<string, string>;
  clearSecretKeys?: string[];
  enabled?: boolean;
  scope?: 'global' | 'workspace';
  workspaceRoot?: string | null;
}

export interface ButlerMcpHealthCheckResult {
  ok: boolean;
  latencyMs: number;
  toolCount: number;
  tools: string[];
  error: string | null;
}

export interface ButlerMcpLaunchConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export async function butlerMcpList(workspaceRoot?: string | null): Promise<ButlerMcpServerView[]> {
  const res = await invoke<ButlerMcpServerView[] | null>('butler_mcp_list', { workspaceRoot: workspaceRoot ?? null });
  return Array.isArray(res) ? res : [];
}

export async function butlerMcpUpsert(input: ButlerMcpServerUpsertInput): Promise<ButlerMcpServerView> {
  return invoke<ButlerMcpServerView>('butler_mcp_upsert', { input });
}

export async function butlerMcpDelete(id: string): Promise<boolean> {
  return invoke<boolean>('butler_mcp_delete', { id });
}

export async function butlerMcpHealthCheck(id: string): Promise<ButlerMcpHealthCheckResult> {
  return invoke<ButlerMcpHealthCheckResult>('butler_mcp_health_check', { id });
}

export async function butlerMcpLaunchConfigs(
  workspaceRoot?: string | null,
): Promise<ButlerMcpLaunchConfig[]> {
  const res = await invoke<ButlerMcpLaunchConfig[] | null>('butler_mcp_launch_configs', {
    workspaceRoot: workspaceRoot ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export interface GitHubConnectorStatus {
  configured: boolean;
  apiBaseUrl: string;
  hasToken: boolean;
  tokenHint: string | null;
  ghCliAvailable: boolean;
  ghCliAuthenticated?: boolean;
}

export interface GitHubRepoIdentity {
  owner: string;
  repo: string;
  remoteUrl: string;
}

export interface GitHubIssueComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

export interface GitHubIssueDetail {
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  bodyTruncated: boolean;
  state: string;
  author: string;
  labels: string[];
  assignees: string[];
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  comments: GitHubIssueComment[];
}

export interface GitHubPullSummary {
  number: number;
  title: string;
  state: string;
  author: string;
  headRef: string;
  baseRef: string;
  draft: boolean;
  htmlUrl: string;
  updatedAt: string;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  state: string;
  author: string;
  labels: string[];
  htmlUrl: string;
  updatedAt: string;
}

export interface GitHubPrDiffResult {
  owner: string;
  repo: string;
  number: number;
  diff: string;
  truncated: boolean;
}

export async function butlerGithubStatus(): Promise<GitHubConnectorStatus> {
  return invoke<GitHubConnectorStatus>('butler_github_status');
}

export async function butlerGithubSaveConfig(input: {
  apiBaseUrl?: string | null;
  token?: string | null;
}): Promise<GitHubConnectorStatus> {
  return invoke<GitHubConnectorStatus>('butler_github_save_config', {
    apiBaseUrl: input.apiBaseUrl ?? null,
    token: input.token ?? null,
  });
}

export async function butlerGithubClearConfig(): Promise<void> {
  return invoke<void>('butler_github_clear_config');
}

export async function butlerGithubTestConnection(): Promise<{
  ok: boolean;
  login: string;
  name: string;
  apiBaseUrl: string;
}> {
  return invoke('butler_github_test_connection');
}

export async function butlerGithubListPrs(input: {
  owner: string;
  repo: string;
  state?: 'open' | 'closed' | 'all';
  limit?: number;
}): Promise<GitHubPullSummary[]> {
  const res = await invoke<GitHubPullSummary[] | null>('butler_github_list_prs', {
    owner: input.owner,
    repo: input.repo,
    state: input.state ?? 'open',
    limit: input.limit ?? 20,
  });
  return Array.isArray(res) ? res : [];
}

export async function butlerGithubListIssues(input: {
  owner: string;
  repo: string;
  state?: 'open' | 'closed' | 'all';
  limit?: number;
}): Promise<GitHubIssueSummary[]> {
  const res = await invoke<GitHubIssueSummary[] | null>('butler_github_list_issues', {
    owner: input.owner,
    repo: input.repo,
    state: input.state ?? 'open',
    limit: input.limit ?? 20,
  });
  return Array.isArray(res) ? res : [];
}

export async function butlerGithubGetPrDiff(input: {
  owner: string;
  repo: string;
  number: number;
}): Promise<GitHubPrDiffResult> {
  return invoke<GitHubPrDiffResult>('butler_github_get_pr_diff', input);
}

export interface GitHubPrFailedCheckItem {
  name: string;
  conclusion: string;
  status: string;
  detailsUrl?: string | null;
  summary?: string | null;
  logTail: string;
  logTruncated: boolean;
}

export interface GitHubPrFailedChecksResult {
  owner: string;
  repo: string;
  prNumber: number;
  prTitle: string;
  headRef: string;
  headSha: string;
  totalChecks: number;
  failedChecks: GitHubPrFailedCheckItem[];
}

export async function butlerGithubGetPrFailedChecks(input: {
  owner: string;
  repo: string;
  number: number;
}): Promise<GitHubPrFailedChecksResult> {
  return invoke<GitHubPrFailedChecksResult>('butler_github_get_pr_failed_checks', input);
}

export interface GitHubPrCheckRunItem {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl?: string | null;
  detailsUrl?: string | null;
  headSha: string;
  startedAt?: string | null;
  completedAt?: string | null;
  appName?: string | null;
}

export interface GitHubPrChecksResult {
  apiBaseUrl: string;
  owner: string;
  repo: string;
  prNumber: number;
  prTitle: string;
  prState: string;
  merged: boolean;
  htmlUrl: string;
  headRef: string;
  headSha: string;
  totalChecks: number;
  checks: GitHubPrCheckRunItem[];
}

export async function butlerGithubGetPrChecks(input: {
  owner: string;
  repo: string;
  number: number;
}): Promise<GitHubPrChecksResult> {
  return invoke<GitHubPrChecksResult>('butler_github_get_pr_checks', input);
}

export interface GitHubRadarRepoInput {
  owner: string;
  repo: string;
}

export interface GitHubRadarRepoBinding {
  owner: string;
  repo: string;
  workspaceRoots: string[];
}

export interface GitHubRadarPull {
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: string;
  merged: boolean;
  author: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  draft: boolean;
  requestedReviewers: string[];
  reviewState: 'changes_requested' | 'approved' | 'review_required' | 'none' | string;
  ciState: 'failing' | 'passing' | 'pending' | 'none' | string;
  failedCheckNames: string[];
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubRadarIssue {
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: string;
  author: string;
  assignees: string[];
  labels: string[];
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubWorkRadarSnapshot {
  configured: boolean;
  viewerLogin: string | null;
  repos: GitHubRadarRepoBinding[];
  prs: GitHubRadarPull[];
  issues: GitHubRadarIssue[];
  fetchedAt: number;
}

export async function butlerGithubWorkRadar(input?: {
  workspaceRoots?: string[];
  explicitRepos?: GitHubRadarRepoInput[];
}): Promise<GitHubWorkRadarSnapshot> {
  return invoke<GitHubWorkRadarSnapshot>('butler_github_work_radar', {
    workspaceRoots: input?.workspaceRoots ?? [],
    explicitRepos: input?.explicitRepos ?? [],
  });
}

export interface AgentHookServerInfo {
  active: boolean;
  port: number;
  url: string;
  permissionUrl: string;
  tokenHeader: string;
  token: string;
}

export async function getAgentHookServerInfo(): Promise<AgentHookServerInfo> {
  return invoke<AgentHookServerInfo>('butler_agent_hook_server_info');
}

export async function resolveAgentHookPermission(input: {
  requestId: string;
  allow: boolean;
  reason?: string | null;
}): Promise<boolean> {
  return invoke<boolean>('butler_agent_hook_resolve_permission', {
    requestId: input.requestId,
    allow: input.allow,
    reason: input.reason ?? null,
  });
}

export async function getAgentHooksStatus(
  workspaceRoot?: string | null,
): Promise<AgentHooksInstallStatus> {
  return invoke<AgentHooksInstallStatus>('butler_agent_hooks_status', {
    workspaceRoot: workspaceRoot ?? null,
  });
}

export async function installAgentHooks(
  provider: ManagedHookProviderTarget,
  workspaceRoot?: string | null,
): Promise<AgentHooksInstallStatus> {
  return invoke<AgentHooksInstallStatus>('butler_agent_hooks_install', {
    provider,
    workspaceRoot: workspaceRoot ?? null,
  });
}

export async function uninstallAgentHooks(
  provider: ManagedHookProviderTarget,
): Promise<AgentHooksInstallStatus> {
  return invoke<AgentHooksInstallStatus>('butler_agent_hooks_uninstall', {
    provider,
  });
}

export async function pretrustWorkspace(
  workspaceRoot: string,
  providers: ManagedHookProvider[] = ['claude', 'codex'],
): Promise<WorkspacePretrustResult> {
  return invoke<WorkspacePretrustResult>('butler_workspace_pretrust', {
    workspaceRoot,
    providers,
  });
}

export async function listAgentAccountProfiles(): Promise<AgentAccountProfilesSnapshot> {
  return invoke<AgentAccountProfilesSnapshot>('butler_agent_profiles_list');
}

export async function upsertAgentAccountProfile(
  input: AgentProfileUpsertInput,
): Promise<AgentAccountProfilesSnapshot> {
  return invoke<AgentAccountProfilesSnapshot>('butler_agent_profile_upsert', {
    input: {
      provider: input.provider,
      id: input.id ?? null,
      label: input.label,
      accountHint: input.accountHint ?? null,
      selectAfterSave: input.selectAfterSave ?? true,
    },
  });
}

export async function selectAgentAccountProfile(
  provider: AgentAccountProvider,
  profileId: string,
): Promise<AgentAccountProfilesSnapshot> {
  return invoke<AgentAccountProfilesSnapshot>('butler_agent_profile_select', {
    provider,
    profileId,
  });
}

export async function deleteAgentAccountProfile(
  provider: AgentAccountProvider,
  profileId: string,
): Promise<AgentAccountProfilesSnapshot> {
  return invoke<AgentAccountProfilesSnapshot>('butler_agent_profile_delete', {
    provider,
    profileId,
  });
}

export async function probeAgentQuotas(
  provider?: AgentAccountProvider | null,
): Promise<ProviderQuotaSnapshot[]> {
  const res = await invoke<ProviderQuotaSnapshot[] | null>('butler_agent_quota_probe', {
    provider: provider ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function inspectWorkspaceSetup(
  workspaceRoot: string,
): Promise<WorkspaceSetupInspection> {
  return invoke<WorkspaceSetupInspection>('butler_workspace_setup_inspect', {
    workspaceRoot,
  });
}

export async function setWorkspaceSetupTrust(
  workspaceRoot: string,
  scriptSha256: string,
  trusted: boolean,
): Promise<WorkspaceSetupInspection> {
  return invoke<WorkspaceSetupInspection>('butler_workspace_setup_trust', {
    workspaceRoot,
    scriptSha256,
    trusted,
  });
}

export async function runWorkspaceSetup(
  workspaceRoot: string,
  phase: SetupScriptPhase,
): Promise<WorkspaceSetupRunResult> {
  return invoke<WorkspaceSetupRunResult>('butler_workspace_setup_run', {
    workspaceRoot,
    phase,
  });
}

export async function getPtyDaemonStatus(): Promise<PtyDaemonStatus> {
  return invoke<PtyDaemonStatus>('butler_pty_daemon_status');
}

export async function ensurePtyDaemon(): Promise<PtyDaemonStatus> {
  return invoke<PtyDaemonStatus>('butler_pty_daemon_ensure');
}

export async function detachAllPtyDaemonSessions(): Promise<PtyDaemonDetachSummary> {
  return invoke<PtyDaemonDetachSummary>('butler_pty_daemon_detach_all');
}

export type ExecutionHostKind = 'local' | 'wsl' | 'ssh';

export interface SshHostProfile {
  id: string;
  label: string;
  sshTarget: string;
  port: number;
  identityFile: string | null;
  remoteWorkspaceRoot: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SshHostUpsertInput {
  id?: string;
  label: string;
  sshTarget: string;
  port?: number;
  identityFile?: string | null;
  remoteWorkspaceRoot?: string | null;
  enabled?: boolean;
}

export interface ExecutionHostDescriptor {
  id: string;
  kind: ExecutionHostKind;
  label: string;
  available: boolean;
  enabled: boolean;
  target: string | null;
  port: number | null;
  identityFile: string | null;
  remoteWorkspaceRoot: string | null;
}

export interface ExecutionHostsSnapshot {
  localHostId: string;
  wslAvailable: boolean;
  wslDistros: string[];
  sshHosts: SshHostProfile[];
  hosts: ExecutionHostDescriptor[];
  updatedAt: number;
}

export interface ExecutionHostProbeResult {
  hostId: string;
  kind: ExecutionHostKind;
  reachable: boolean;
  latencyMs: number;
  gitVersion: string | null;
  remotePwd: string | null;
  checkedAt: number;
  error: string | null;
}

export async function listExecutionHosts(): Promise<ExecutionHostsSnapshot> {
  return invoke<ExecutionHostsSnapshot>('butler_execution_hosts_list');
}

export async function upsertSshExecutionHost(
  input: SshHostUpsertInput,
): Promise<ExecutionHostsSnapshot> {
  return invoke<ExecutionHostsSnapshot>('butler_execution_host_ssh_upsert', {
    input: {
      id: input.id ?? null,
      label: input.label,
      sshTarget: input.sshTarget,
      port: input.port ?? null,
      identityFile: input.identityFile ?? null,
      remoteWorkspaceRoot: input.remoteWorkspaceRoot ?? null,
      enabled: input.enabled ?? null,
    },
  });
}

export async function deleteSshExecutionHost(hostId: string): Promise<ExecutionHostsSnapshot> {
  return invoke<ExecutionHostsSnapshot>('butler_execution_host_ssh_delete', { hostId });
}

export async function probeExecutionHost(hostId: string): Promise<ExecutionHostProbeResult> {
  return invoke<ExecutionHostProbeResult>('butler_execution_host_probe', { hostId });
}

export async function registerDispatchMailboxAuthority(
  input: RegisterDispatchAuthorityInput,
): Promise<DispatchAuthorityRecord> {
  return invoke<DispatchAuthorityRecord>('butler_mailbox_register_dispatch', {
    input: {
      dispatchId: input.dispatchId,
      taskId: input.taskId,
      expectedIncarnation: input.expectedIncarnation,
      expectedSessionId: input.expectedSessionId ?? null,
      expectedPaneKey: input.expectedPaneKey ?? null,
      depth: input.depth,
    },
  });
}

export async function sendDispatchMailboxMessage(
  input: MailboxSendInput,
): Promise<MailboxMessageRecord> {
  return invoke<MailboxMessageRecord>('butler_mailbox_send', {
    input: {
      id: input.id ?? null,
      threadId: input.threadId ?? null,
      taskId: input.taskId,
      dispatchId: input.dispatchId,
      kind: input.kind,
      senderId: input.senderId,
      recipientId: input.recipientId,
      incarnation: input.incarnation ?? null,
      sessionId: input.sessionId ?? null,
      paneKey: input.paneKey ?? null,
      bodyJson: input.bodyJson,
      replyToId: input.replyToId ?? null,
    },
  });
}

export async function listDispatchMailboxMessages(
  filter?: MailboxListFilter | null,
): Promise<MailboxMessageRecord[]> {
  const res = await invoke<MailboxMessageRecord[] | null>('butler_mailbox_list', {
    filter: filter ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function replyDispatchMailboxMessage(
  input: MailboxReplyInput,
): Promise<MailboxMessageRecord> {
  return invoke<MailboxMessageRecord>('butler_mailbox_reply', {
    input: {
      replyToId: input.replyToId,
      senderId: input.senderId,
      recipientId: input.recipientId ?? null,
      bodyJson: input.bodyJson,
      incarnation: input.incarnation ?? null,
      sessionId: input.sessionId ?? null,
      paneKey: input.paneKey ?? null,
    },
  });
}

export interface ButlerMemoryMarkdownSnapshot {
  dirPath: string;
  soulPath: string;
  memoryPath: string;
  soulContent: string;
  memoryContent: string;
  undoCount: number;
  lastUpdatedAt: number;
}

export async function readButlerMemoryMarkdown(
  accountScope: string,
): Promise<ButlerMemoryMarkdownSnapshot> {
  return invoke<ButlerMemoryMarkdownSnapshot>('butler_memory_markdown_read', {
    accountScope,
  });
}

export async function writeButlerMemoryMarkdown(input: {
  accountScope: string;
  soulContent?: string | null;
  memoryContent?: string | null;
  reason?: string | null;
}): Promise<ButlerMemoryMarkdownSnapshot> {
  return invoke<ButlerMemoryMarkdownSnapshot>('butler_memory_markdown_write', {
    input: {
      accountScope: input.accountScope,
      soulContent: input.soulContent ?? null,
      memoryContent: input.memoryContent ?? null,
      reason: input.reason ?? null,
    },
  });
}

export async function undoButlerMemoryMarkdown(
  accountScope: string,
): Promise<ButlerMemoryMarkdownSnapshot> {
  return invoke<ButlerMemoryMarkdownSnapshot>('butler_memory_markdown_undo', {
    accountScope,
  });
}

export type {
  BotBridgeLaunchConfig,
  BotCreateInput,
  BotEngineKind,
  BotHomeSnapshot,
  BotHomeWriteInput,
  BotPackageImportInput,
  BotPackageV1,
  BotPermissionMode,
  BotProfileRecord,
  BotUpdateInput,
};

export async function listButlerBots(accountScope: string): Promise<BotProfileRecord[]> {
  const res = await invoke<BotProfileRecord[] | null>('butler_bot_list', {
    accountScope,
  });
  return Array.isArray(res) ? res : [];
}

export async function createButlerBot(input: BotCreateInput): Promise<BotProfileRecord> {
  return invoke<BotProfileRecord>('butler_bot_create', {
    input: {
      accountScope: input.accountScope,
      name: input.name,
      slug: input.slug ?? null,
      purpose: input.purpose ?? null,
      avatarEmoji: input.avatarEmoji ?? null,
      avatarColor: input.avatarColor ?? null,
      engineKind: input.engineKind ?? null,
      engineAgentId: input.engineAgentId ?? null,
      modelOverride: input.modelOverride ?? null,
      permissionMode: input.permissionMode ?? null,
      roomBindings: input.roomBindings ?? null,
      mcpServers: input.mcpServers ?? null,
      routineIds: input.routineIds ?? null,
      linkedWorkspaces: input.linkedWorkspaces ?? null,
      templateId: input.templateId ?? null,
      soulContent: input.soulContent ?? null,
      memoryContent: input.memoryContent ?? null,
    },
  });
}

export async function updateButlerBot(input: BotUpdateInput): Promise<BotProfileRecord> {
  return invoke<BotProfileRecord>('butler_bot_update', {
    input: {
      accountScope: input.accountScope,
      botId: input.botId,
      name: input.name ?? null,
      purpose: input.purpose ?? null,
      avatarEmoji: input.avatarEmoji ?? null,
      avatarColor: input.avatarColor ?? null,
      engineKind: input.engineKind ?? null,
      engineAgentId: input.engineAgentId ?? null,
      modelOverride: input.modelOverride ?? null,
      permissionMode: input.permissionMode ?? null,
      paused: input.paused ?? null,
      roomBindings: input.roomBindings ?? null,
      mcpServers: input.mcpServers ?? null,
      routineIds: input.routineIds ?? null,
      linkedWorkspaces: input.linkedWorkspaces ?? null,
      activeChatThreadId: input.activeChatThreadId ?? null,
      activeAcpSessionKey: input.activeAcpSessionKey ?? null,
      templateId: input.templateId ?? null,
    },
  });
}

export async function deleteButlerBot(accountScope: string, botId: string): Promise<boolean> {
  return invoke<boolean>('butler_bot_delete', {
    accountScope,
    botId,
  });
}

export async function readButlerBotHome(
  accountScope: string,
  botId: string,
): Promise<BotHomeSnapshot> {
  return invoke<BotHomeSnapshot>('butler_bot_home_read', {
    accountScope,
    botId,
  });
}

export async function writeButlerBotHome(input: BotHomeWriteInput): Promise<BotHomeSnapshot> {
  return invoke<BotHomeSnapshot>('butler_bot_home_write', {
    input: {
      accountScope: input.accountScope,
      botId: input.botId,
      soulContent: input.soulContent ?? null,
      memoryContent: input.memoryContent ?? null,
      reason: input.reason ?? null,
    },
  });
}

export async function undoButlerBotHome(
  accountScope: string,
  botId: string,
): Promise<BotHomeSnapshot> {
  return invoke<BotHomeSnapshot>('butler_bot_home_undo', {
    accountScope,
    botId,
  });
}

export async function exportButlerBotPackage(
  accountScope: string,
  botId: string,
): Promise<BotPackageV1> {
  return invoke<BotPackageV1>('butler_bot_package_export', {
    accountScope,
    botId,
  });
}

export async function importButlerBotPackage(
  input: BotPackageImportInput,
): Promise<BotProfileRecord> {
  return invoke<BotProfileRecord>('butler_bot_package_import', {
    input: {
      accountScope: input.accountScope,
      package: input.package,
      nameOverride: input.nameOverride ?? null,
      slugOverride: input.slugOverride ?? null,
    },
  });
}

export interface BotSecretMetadata {
  connector: string;
  field: string;
  maskedPreview: string;
  sha256Prefix: string;
  updatedAt: number;
}

export async function setButlerBotSecret(input: {
  accountScope: string;
  botId: string;
  connector: string;
  field: string;
  value: string;
}): Promise<BotSecretMetadata> {
  return invoke<BotSecretMetadata>('butler_bot_secret_set', {
    accountScope: input.accountScope,
    botId: input.botId,
    connector: input.connector,
    field: input.field,
    value: input.value,
  });
}

export async function listButlerBotSecrets(
  accountScope: string,
  botId: string,
): Promise<BotSecretMetadata[]> {
  const res = await invoke<BotSecretMetadata[] | null>('butler_bot_secret_list', {
    accountScope,
    botId,
  });
  return Array.isArray(res) ? res : [];
}

export async function deleteButlerBotSecret(input: {
  accountScope: string;
  botId: string;
  connector: string;
  field: string;
}): Promise<boolean> {
  return invoke<boolean>('butler_bot_secret_delete', {
    accountScope: input.accountScope,
    botId: input.botId,
    connector: input.connector,
    field: input.field,
  });
}

export interface BotDecisionLogEntry {
  ts: string;
  phase: string;
  decision: string;
  why: string;
  evidence: string;
  result: string;
}

export async function appendButlerBotDecisionLog(input: {
  accountScope: string;
  botId: string;
  phase: string;
  decision: string;
  why: string;
  evidence: string;
  result: string;
  ts?: string | null;
}): Promise<BotDecisionLogEntry> {
  return invoke<BotDecisionLogEntry>('butler_bot_decision_log_append', {
    accountScope: input.accountScope,
    botId: input.botId,
    phase: input.phase,
    decision: input.decision,
    why: input.why,
    evidence: input.evidence,
    result: input.result,
    ts: input.ts ?? null,
  });
}

export async function listButlerBotDecisionLog(
  accountScope: string,
  botId: string,
  limit?: number | null,
): Promise<BotDecisionLogEntry[]> {
  const res = await invoke<BotDecisionLogEntry[] | null>('butler_bot_decision_log_list', {
    accountScope,
    botId,
    limit: limit ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function getButlerBotBridgeConfig(
  accountScope: string,
  botId?: string | null,
): Promise<BotBridgeLaunchConfig> {
  return invoke<BotBridgeLaunchConfig>('butler_bot_bridge_config', {
    accountScope,
    botId: botId ?? null,
  });
}

export type {
  BotDaemonStatus,
  BotVetoActionRecord,
  BotVetoEnqueueInput,
  BotVetoReadyEvent,
  BotWakeupPendingEvent,
  VetoActionKind,
  VetoActionStatus,
};

export async function getButlerBotDaemonStatus(accountScope: string): Promise<BotDaemonStatus> {
  return invoke<BotDaemonStatus>('butler_bot_daemon_status', {
    accountScope,
  });
}

export async function setButlerBotDaemonEnabled(enabled: boolean): Promise<BotDaemonStatus> {
  return invoke<BotDaemonStatus>('butler_bot_daemon_set_enabled', {
    enabled,
  });
}

export async function enqueueButlerBotVeto(
  input: BotVetoEnqueueInput,
): Promise<BotVetoActionRecord> {
  const payload: Record<string, unknown> = {
    accountScope: input.accountScope,
    botId: input.botId,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    payloadJson: input.payloadJson,
  };
  if (input.evidenceJson !== undefined) {
    payload.evidenceJson = input.evidenceJson;
  }
  if (input.delaySeconds !== undefined) {
    payload.delaySeconds = input.delaySeconds;
  }
  return invoke<BotVetoActionRecord>('butler_bot_veto_enqueue', {
    input: payload,
  });
}

export async function listButlerBotVetos(
  accountScope: string,
  status?: VetoActionStatus | null,
  limit?: number | null,
): Promise<BotVetoActionRecord[]> {
  const res = await invoke<BotVetoActionRecord[] | null>('butler_bot_veto_list', {
    accountScope,
    status: status ?? null,
    limit: limit ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function cancelButlerBotVeto(
  accountScope: string,
  id: string,
  reason?: string | null,
): Promise<BotVetoActionRecord> {
  return invoke<BotVetoActionRecord>('butler_bot_veto_cancel', {
    accountScope,
    id,
    reason: reason ?? null,
  });
}

export async function approveButlerBotVetoNow(
  accountScope: string,
  id: string,
): Promise<BotVetoActionRecord> {
  return invoke<BotVetoActionRecord>('butler_bot_veto_approve_now', {
    accountScope,
    id,
  });
}

export async function markButlerBotVetoOutcome(
  accountScope: string,
  id: string,
  executed: boolean,
  reason?: string | null,
): Promise<BotVetoActionRecord> {
  return invoke<BotVetoActionRecord>('butler_bot_veto_mark_outcome', {
    accountScope,
    id,
    executed,
    reason: reason ?? null,
  });
}

export type BotWebhookBindMode = 'loopback' | 'lan';

export interface BotWebhookRecord {
  id: string;
  accountScope: string;
  botId: string;
  name: string;
  slug: string;
  promptTemplate: string;
  allowedFields: string[];
  maskedKeyPreview: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastTriggeredAt: number | null;
  lastProbedAt: number | null;
  triggerCount: number;
}

export interface BotWebhookServerStatus {
  running: boolean;
  bindMode: BotWebhookBindMode;
  bindAddr: string;
  port: number | null;
  baseUrl: string | null;
  activeWebhookCount: number;
}

export interface BotWebhookCreateResult {
  record: BotWebhookRecord;
  senderKeyOnce: string;
  endpointUrl: string | null;
}

export interface BotWebhookRotateResult {
  record: BotWebhookRecord;
  senderKeyOnce: string;
}

export interface BotWebhookProbeResult {
  ok: boolean;
  probedAt: number;
  message: string;
}

export async function getButlerBotWebhookServerStatus(): Promise<BotWebhookServerStatus> {
  return invoke<BotWebhookServerStatus>('butler_bot_webhook_server_status');
}

export async function configureButlerBotWebhookServer(input: {
  enabled: boolean;
  bindMode?: BotWebhookBindMode | null;
  preferredPort?: number | null;
}): Promise<BotWebhookServerStatus> {
  return invoke<BotWebhookServerStatus>('butler_bot_webhook_server_configure', {
    enabled: input.enabled,
    bindMode: input.bindMode ?? null,
    preferredPort: input.preferredPort ?? null,
  });
}

export async function listButlerBotWebhooks(
  accountScope: string,
  botId?: string | null,
): Promise<BotWebhookRecord[]> {
  const res = await invoke<BotWebhookRecord[] | null>('butler_bot_webhook_list', {
    accountScope,
    botId: botId ?? null,
  });
  return Array.isArray(res) ? res : [];
}

export async function createButlerBotWebhook(input: {
  accountScope: string;
  botId: string;
  name: string;
  slug: string;
  promptTemplate: string;
  allowedFields: string[];
}): Promise<BotWebhookCreateResult> {
  return invoke<BotWebhookCreateResult>('butler_bot_webhook_create', {
    accountScope: input.accountScope,
    botId: input.botId,
    name: input.name,
    slug: input.slug,
    promptTemplate: input.promptTemplate,
    allowedFields: input.allowedFields,
  });
}

export async function setButlerBotWebhookEnabled(input: {
  accountScope: string;
  id: string;
  enabled: boolean;
}): Promise<BotWebhookRecord> {
  return invoke<BotWebhookRecord>('butler_bot_webhook_set_enabled', {
    accountScope: input.accountScope,
    id: input.id,
    enabled: input.enabled,
  });
}

export async function rotateButlerBotWebhookKey(input: {
  accountScope: string;
  id: string;
}): Promise<BotWebhookRotateResult> {
  return invoke<BotWebhookRotateResult>('butler_bot_webhook_rotate_key', {
    accountScope: input.accountScope,
    id: input.id,
  });
}

export async function deleteButlerBotWebhook(input: {
  accountScope: string;
  id: string;
}): Promise<boolean> {
  return invoke<boolean>('butler_bot_webhook_delete', {
    accountScope: input.accountScope,
    id: input.id,
  });
}

export async function probeButlerBotWebhook(input: {
  accountScope: string;
  id: string;
}): Promise<BotWebhookProbeResult> {
  return invoke<BotWebhookProbeResult>('butler_bot_webhook_probe', {
    accountScope: input.accountScope,
    id: input.id,
  });
}

export async function butlerGithubCreateComment(input: {
  owner: string;
  repo: string;
  number: number;
  body: string;
}): Promise<unknown> {
  return invoke('butler_github_create_comment', input);
}

export async function butlerGithubDetectWorkspaceRepo(
  workspaceRoot: string,
): Promise<GitHubRepoIdentity | null> {
  return invoke<GitHubRepoIdentity | null>('butler_github_detect_workspace_repo', {
    workspaceRoot,
  });
}

export async function butlerGithubGetIssueDetail(input: {
  owner: string;
  repo: string;
  number: number;
  commentLimit?: number;
}): Promise<GitHubIssueDetail> {
  return invoke<GitHubIssueDetail>('butler_github_get_issue_detail', {
    owner: input.owner,
    repo: input.repo,
    number: input.number,
    commentLimit: input.commentLimit ?? 20,
  });
}

export interface BrowserInspectResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  title: string | null;
  headings: string[];
  textExcerpt: string;
  links: Array<{ text: string; href: string }>;
  durationMs: number;
}

export async function butlerBrowserInspect(input: {
  url: string;
  maxChars?: number;
  allowInsecureLan?: boolean;
}): Promise<BrowserInspectResult> {
  return invoke<BrowserInspectResult>('butler_browser_inspect', {
    url: input.url,
    maxChars: input.maxChars ?? null,
    allowInsecureLan: input.allowInsecureLan ?? false,
  });
}

export async function readDesktopPreferencesScope(scope: string): Promise<unknown | null> {
  if (!isTauri) return null;
  try {
    return await invoke<unknown | null>('read_desktop_preferences', { scope });
  } catch {
    return null;
  }
}

export async function writeDesktopPreferencesScope(
  scope: string,
  patch: Record<string, unknown>,
): Promise<void> {
  if (!isTauri) return;
  try {
    await invoke('write_desktop_preferences', { scope, patch });
  } catch {
    // 原生镜像只是升级后的兜底，不应阻断常规交互。
  }
}
