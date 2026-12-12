import { agentDeviceId } from './device';
import { registerAcpHostBridge, type AcpSessionLedgerSyncInput } from './acp/acpHostBridge';
import {
  buildActiveBotTurnContext,
  emitWorkerMailboxCallback,
  bundledPstackForAcp,
  lookupWorkerOrigin,
  type WorkerCallbackKind,
} from './botOrchestrationRuntime';
import { workContextPathKey } from '../lib/workContext';
import {
  formatMemoryRecallPromptBlock,
  resolveButlerAccountScope,
  useButlerMemory,
} from '../stores/butlerMemory';
import { useWorkLedger } from '../stores/workLedger';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { butlerTurnPolicy } from './partnerTurn';
import { useBotProfiles } from '../stores/botProfiles';

const PRESERVED_SNAPSHOT_KEYS = [
  'provider',
  'sourcePath',
  'preview',
  'stepCount',
  'originBotId',
  'originThreadId',
  'originAcpSessionKey',
  'hopCount',
  'dispatchId',
  'incarnation',
  'sessionKey',
  'botRouting',
  'isolatedWorktree',
  'branch',
] as const;

const MAX_TRACKED_CALLBACK_SESSIONS = 500;
const sessionCallbackTracker = new Map<
  string,
  { status: string; turnCount: number; lastEmittedKey: string }
>();

export function resetAcpButlerCallbackTrackerForTests(): void {
  sessionCallbackTracker.clear();
}

function recordSessionCallbackState(
  trackingKey: string,
  entry: { status: string; turnCount: number; lastEmittedKey: string },
): void {
  if (!sessionCallbackTracker.has(trackingKey) && sessionCallbackTracker.size >= MAX_TRACKED_CALLBACK_SESSIONS) {
    const oldestKey = sessionCallbackTracker.keys().next().value;
    if (oldestKey !== undefined) sessionCallbackTracker.delete(oldestKey);
  }
  sessionCallbackTracker.set(trackingKey, entry);
}

function mapAcpStatusToLedgerStatus(
  status: AcpSessionLedgerSyncInput['status'],
): 'idle' | 'running' | 'waiting_approval' | 'stopped' | 'error' {
  switch (status) {
    case 'running':
    case 'connecting':
      return 'running';
    case 'waiting_approval':
      return 'waiting_approval';
    case 'stopped':
      return 'stopped';
    case 'error':
      return 'error';
    case 'ready':
    case 'idle':
    default:
      return 'idle';
  }
}

export async function syncAcpSessionToLedger(session: AcpSessionLedgerSyncInput): Promise<void> {
  if (session.nativeIdentityPending) return;
  const nativeSessionId = session.nativeSessionId ?? session.acpSessionId;
  if (!nativeSessionId) return;
  const accountScope = session.accountScope ?? resolveButlerAccountScope();
  if (accountScope !== resolveButlerAccountScope()) return;
  const ledger = useWorkLedger.getState();
  const existingLedgerSession = ledger.sessions.find(
    (s) =>
      s.runtime === 'acp' &&
      s.nativeSessionId === nativeSessionId &&
      (s.sourceScope ?? 'default') === (session.sourceScope ?? 'default') &&
      (!s.accountScope || s.accountScope === accountScope) &&
      (!s.hostDeviceId || s.hostDeviceId === agentDeviceId()),
  );
  const resolvedTodoId = session.linkedTodoId ?? existingLedgerSession?.todoId ?? null;
  const card = resolvedTodoId
    ? ledger.cards.find((c) => c.id === resolvedTodoId)
    : undefined;
  const visibility = card?.state.visibility ?? existingLedgerSession?.visibility ?? 'private';
  const stopped = session.status === 'stopped' || session.status === 'error';
  const disconnected = stopped || session.connectionReady === false;

  let preservedMeta: Record<string, unknown> = {};
  if (existingLedgerSession?.configSnapshotJson) {
    try {
      const parsed = JSON.parse(existingLedgerSession.configSnapshotJson) as Record<
        string,
        unknown
      >;
      if (parsed && typeof parsed === 'object') {
        for (const key of PRESERVED_SNAPSHOT_KEYS) {
          if (parsed[key] !== undefined && parsed[key] !== null) {
            preservedMeta[key] = parsed[key];
          }
        }
      }
    } catch {
      // ignore malformed snapshot JSON
    }
  }

  const sessionKeyCandidate =
    (session as AcpSessionLedgerSyncInput & { sessionKey?: string | null }).sessionKey
    ?? (typeof preservedMeta.sessionKey === 'string' ? preservedMeta.sessionKey : null);
  const trackingKey = sessionKeyCandidate || nativeSessionId;
  const previous = sessionCallbackTracker.get(trackingKey);

  let callbackKind: WorkerCallbackKind | null = null;
  if (previous !== undefined) {
    if (
      (previous.status === 'running' || previous.status === 'connecting')
      && (session.status === 'ready' || session.status === 'idle')
    ) {
      callbackKind = 'worker_done';
    } else if (session.status === 'waiting_approval' && previous.status !== 'waiting_approval') {
      callbackKind = 'ask';
    } else if (session.status === 'error' && previous.status !== 'error') {
      callbackKind = 'escalation';
    }
  }

  let nextLastEmittedKey =
    session.status === 'running' || session.status === 'connecting'
      ? ''
      : (previous?.lastEmittedKey ?? '');
  let pendingCallback: Parameters<typeof emitWorkerMailboxCallback>[0] | null = null;

  if (callbackKind) {
    const emitKey = `${callbackKind}:${session.status}:${session.turnCount}`;
    if (nextLastEmittedKey !== emitKey) {
      const origin = lookupWorkerOrigin({
        sessionKey: sessionKeyCandidate,
        nativeSessionId,
        todoId: resolvedTodoId,
      });
      if (origin) {
        nextLastEmittedKey = emitKey;
        const summary =
          callbackKind === 'worker_done'
            ? `Worker "${session.title}" (${session.agentName}) completed turn ${session.turnCount}.`
            : callbackKind === 'ask'
              ? `Worker "${session.title}" (${session.agentName}) is waiting for approval.`
              : `Worker "${session.title}" (${session.agentName}) encountered an error.`;
        pendingCallback = {
          kind: callbackKind,
          originBotId: origin.originBotId,
          originThreadId: origin.originThreadId,
          originAcpSessionKey: origin.originAcpSessionKey,
          sessionKey: sessionKeyCandidate ?? origin.sessionKey,
          nativeSessionId,
          todoId: resolvedTodoId ?? origin.todoId,
          dispatchId: origin.dispatchId,
          incarnation: origin.incarnation,
          workerId: sessionKeyCandidate ?? nativeSessionId,
          workspaceRoot: session.workspaceRoot || origin.workspaceRoot,
          summary,
          status:
            callbackKind === 'worker_done'
              ? 'completed'
              : callbackKind === 'ask'
                ? 'needs_input'
                : 'failed',
          hopCount: origin.hopCount,
        };
      }
    }
  }

  // Record transition synchronously before awaiting ledger upsert so unawaited `running`
  // syncs cannot finish after a fast `ready`/`error` sync and misclassify transitions.
  recordSessionCallbackState(trackingKey, {
    status: session.status,
    turnCount: session.turnCount,
    lastEmittedKey: nextLastEmittedKey,
  });

  await ledger.upsertSession({
    todoId: resolvedTodoId,
    visibility,
    runtime: 'acp',
    origin: existingLedgerSession?.origin ?? 'rocketx_managed',
    nativeSessionId,
    sourceScope: session.sourceScope,
    title: `${session.agentName}: ${session.title}`,
    workspaceRoot: session.workspaceRoot,
    environmentId: null,
    accountScope,
    controlEndpoint: disconnected ? null : `acp://${session.agentId}/${session.acpSessionId}`,
    controlMode: disconnected ? 'resumable' : 'controllable',
    controlReason:
      session.connectionReady === false
        ? 'connection_unavailable'
        : stopped
          ? 'stopped_local_matching_cwd'
          : 'owned_live_controller',
    hostDeviceId: agentDeviceId(),
    writerLeaseOwner: 'rocketx:local',
    writerLeaseExpiresAt: null,
    runtimeStatus: mapAcpStatusToLedgerStatus(session.status),
    configSnapshotJson: JSON.stringify({
      ...preservedMeta,
      agentId: session.agentId,
      preset: session.preset,
      autonomyMode: session.autonomyMode,
      modeId: session.modesCurrentModeId ?? null,
      transportSessionId: session.acpSessionId,
    }),
    lastEventSeq: session.turnCount,
    lastTurnId: session.lastTurnId ?? null,
  });

  if (pendingCallback) {
    void emitWorkerMailboxCallback(pendingCallback).catch(() => {});
  }
}

let wired = false;

export function installAcpButlerWiring(): void {
  if (wired) return;
  wired = true;
  registerAcpHostBridge({
    resolveAccountScope: resolveButlerAccountScope,
    butlerMethodForSession: (sessionKey, accountScope, hadMethod, privateChat) => {
      const ownsSession = () => {
        const profiles = useBotProfiles.getState();
        return profiles.accountScope === accountScope && profiles.bots.some((bot) =>
          bot.id === BUILTIN_BUTLER_BOT_ID && bot.engineKind === 'acp' && bot.activeAcpSessionKey === sessionKey);
      };
      if (!ownsSession()) return undefined;
      if (privateChat) {
        return buildActiveBotTurnContext(accountScope, BUILTIN_BUTLER_BOT_ID, 'private', hadMethod)
          .then(({ preamble }) => ownsSession() && resolveButlerAccountScope() === accountScope ? preamble : undefined);
      }
      return bundledPstackForAcp(accountScope).then(async (entry) => {
        if (!ownsSession()) return undefined;
        const policy = await butlerTurnPolicy(accountScope, entry, '', Boolean(entry || hadMethod), 'acp');
        return ownsSession() && resolveButlerAccountScope() === accountScope && policy ? policy : undefined;
      });
    },
    syncSessionToLedger: syncAcpSessionToLedger,
    findOriginalWorkTodoId: (input) => {
      const match = useWorkLedger.getState().sessions.find(
        (record) =>
          record.runtime === 'acp' &&
          record.nativeSessionId === input.nativeSessionId &&
          (record.sourceScope ?? 'default') === (input.sourceScope ?? 'default') &&
          (!record.accountScope || record.accountScope === input.accountScope) &&
          (!record.hostDeviceId || record.hostDeviceId === input.hostDeviceId) &&
          workContextPathKey(record.workspaceRoot) === workContextPathKey(input.workspaceRoot),
      );
      return match?.todoId ?? undefined;
    },
    canUsePersonalMemory: (linkedTodoId) =>
      !linkedTodoId ||
      useWorkLedger.getState().cards.find((card) => card.id === linkedTodoId)?.state.visibility === 'private',
    recallMemoryBlock: async ({ query, workspaceRoot, limit }) => {
      const memories = await useButlerMemory.getState().recallRelevantMemories({
        query,
        workspaceRoot,
        limit,
      });
      return formatMemoryRecallPromptBlock(memories);
    },
  });
}

installAcpButlerWiring();
