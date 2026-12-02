import { t } from '../i18n';
import { isTauriRuntime } from '../lib/http';
import { workContextPathKey } from '../lib/workContext';
import type { WorkQuickStatusKey } from '../lib/workCardDigest';
import { listenDesktopEvent } from '../platform/desktopEvents';
import { subscribeButlerAccountSelection } from '../platform/butlerAccountReady';
import type { WorkCardStage } from '../platform/desktopCommands';
import { useAcpAgents } from '../stores/acpAgents';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useSharedAgent } from '../stores/sharedAgent';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';
import { observeWorkArtifacts } from './workArtifacts';
import { evaluateCardCompletionGate, isFollowedWork } from './workCoordinator';
import {
  pollRemoteWorkSources,
  reconcileRemoteLinkedCards,
  resetWorkRemoteRadarForTests,
} from './workRemoteRadar';
import {
  AUTO_BOARDED_SESSIONS_STORAGE_KEY,
  getSuperAgentRuntimeDrivers,
  promoteWorkSessionToCard,
  syncLiveSessionsIntoLedger,
} from './superAgentBridge';

const GIT_INSPECT_THROTTLE_MS = 45_000;
const BACKGROUND_HEARTBEAT_MS = 30_000;
const MAX_GIT_WORKSPACES_PER_CYCLE = 6;

const lastGitInspectedAt = new Map<string, number>();
let syncInFlight: Promise<void> | null = null;

function currentActorId(): string {
  const user = useAuth.getState().user;
  return user?.username?.trim() || user?._id?.trim() || 'local-user';
}

/**
 * Transitions a work card manually on explicit user action, recording a manual status lock
 * so background session sync respects the user's choice instead of overwriting it.
 */
export async function manualTransitionWorkCard(
  cardId: string,
  target: WorkQuickStatusKey | 'unlock_auto',
): Promise<void> {
  const scope = resolveButlerAccountScope();
  useWorkPanelView.getState().hydrateScope(scope);
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((item) => item.id === cardId);
  if (!card) return;

  if (target === 'unlock_auto') {
    useWorkPanelView.getState().setManualOverride(cardId, null, scope);
    return;
  }

  if (target === 'paused') {
    const updated = await ledger.pauseCardAutomation(cardId, t('agent.superAgent.manualPauseReason'));
    useWorkPanelView.getState().setManualOverride(
      cardId,
      { stage: updated.state.stage, waitState: 'paused', lockedAt: Date.now() },
      scope,
    );
    return;
  }

  if (target === 'done') {
    await observeWorkArtifacts(cardId).catch(() => undefined);
    let fresh = useWorkLedger.getState().cards.find((item) => item.id === cardId) ?? card;

    if (fresh.state.waitState !== 'none') {
      fresh = await useWorkLedger.getState().updateCard(cardId, {
        waitState: 'none',
        waitReason: null,
      });
    }

    const gate = evaluateCardCompletionGate(fresh, useWorkLedger.getState().evidences, true);
    if (gate.canMarkDone) {
      const updated = await useWorkLedger.getState().updateCard(cardId, {
        stage: 'done',
        waitState: 'none',
        waitReason: null,
        expectedRequirementsVersion: fresh.state.requirementsVersion ?? 0,
        expectedContentVersion: fresh.state.contentVersion ?? 0,
      });
      useWorkPanelView.getState().setManualOverride(
        cardId,
        { stage: updated.state.stage, waitState: 'none', lockedAt: Date.now() },
        scope,
      );
      return;
    }

    if (isFollowedWork(fresh)) {
      const defaultCriterion = t('agent.workPanel.manualAcceptCriterion');
      const ensuredGoal = fresh.state.goal?.trim() || fresh.title.trim();
      const ensuredAcceptance =
        fresh.state.acceptance.length > 0 ? fresh.state.acceptance : [defaultCriterion];
      if (!fresh.state.goal?.trim() || fresh.state.acceptance.length === 0) {
        fresh = await useWorkLedger.getState().updateCard(cardId, {
          goal: ensuredGoal,
          acceptance: ensuredAcceptance,
        });
      }
      const updated = await useWorkLedger.getState().acceptWork(cardId, {
        actorId: currentActorId(),
        criterionIds: fresh.state.acceptance,
        requirementsVersion: fresh.state.requirementsVersion ?? 1,
        contentVersion: fresh.state.contentVersion ?? 0,
      });
      useWorkPanelView.getState().setManualOverride(
        cardId,
        { stage: updated.state.stage, waitState: 'none', lockedAt: Date.now() },
        scope,
      );
      return;
    }

    const updated = await useWorkLedger.getState().updateCard(cardId, {
      stage: 'done',
      waitState: 'none',
      waitReason: null,
    });
    useWorkPanelView.getState().setManualOverride(
      cardId,
      { stage: updated.state.stage, waitState: 'none', lockedAt: Date.now() },
      scope,
    );
    return;
  }

  // Target is one of: 'triage' | 'ready' | 'in_progress' | 'verifying'
  const stage: WorkCardStage = target;
  const clearWait =
    card.state.waitState === 'paused' ||
    card.state.waitState === 'canceled' ||
    ((stage === 'in_progress' || stage === 'ready') && card.state.waitState !== 'none');

  const updated = await ledger.updateCard(cardId, {
    stage,
    ...(clearWait ? { waitState: 'none', waitReason: null } : {}),
  });

  useWorkPanelView.getState().setManualOverride(
    cardId,
    { stage: updated.state.stage, waitState: updated.state.waitState, lockedAt: Date.now() },
    scope,
  );
}

/**
 * Reconciles card stages automatically from live session states ONLY for cards
 * that do not carry a user manual status lock.
 */
export async function reconcileAutoTrackedCardStages(accountScope = resolveButlerAccountScope()): Promise<number> {
  const viewState = useWorkPanelView.getState();
  if (viewState.scope !== accountScope) {
    viewState.hydrateScope(accountScope);
  }
  const overrides = useWorkPanelView.getState().manualOverrides;
  const ledger = useWorkLedger.getState();
  let updatedCount = 0;

  for (const card of ledger.cards) {
    if (card.done || card.state.stage === 'done') continue;
    if (card.state.waitState === 'paused' || card.state.waitState === 'canceled') continue;
    if (overrides[card.id]) continue;

    const cardSessions = ledger.sessions.filter(
      (s) => s.todoId === card.id && (!s.accountScope || s.accountScope === accountScope),
    );
    if (cardSessions.length === 0) continue;

    const anyRunning = cardSessions.some((s) => s.runtimeStatus === 'running');
    const waitingApproval = cardSessions.find((s) => s.runtimeStatus === 'waiting_approval');
    const waitingInput = cardSessions.find((s) => s.runtimeStatus === 'waiting_input');

    if (anyRunning && (card.state.stage === 'ready' || card.state.stage === 'triage')) {
      if (resolveButlerAccountScope() !== accountScope) break;
      const res = await useWorkLedger.getState().moveCardStage(card.id, 'in_progress');
      if (res.ok) updatedCount += 1;
      continue;
    }

    if (!anyRunning && (waitingApproval || waitingInput) && card.state.waitState === 'none') {
      if (resolveButlerAccountScope() !== accountScope) break;
      await useWorkLedger
        .getState()
        .setCardWaitState(
          card.id,
          waitingApproval ? 'waiting_approval' : 'waiting_input',
          card.state.waitReason,
        )
        .catch(() => undefined);
      updatedCount += 1;
      continue;
    }

    if (
      !anyRunning &&
      !waitingApproval &&
      !waitingInput &&
      card.state.stage === 'in_progress' &&
      card.state.waitState === 'none'
    ) {
      const hasCompletedEvidenceOrTurn =
        ledger.evidences.some(
          (ev) =>
            ev.todoId === card.id &&
            !ev.stale &&
            (ev.requirementsVersion ?? 0) === (card.state.requirementsVersion ?? 0),
        ) ||
        cardSessions.some(
          (s) =>
            s.runtimeStatus === 'idle' &&
            Boolean(s.lastTurnId || (s.lastEventSeq && s.lastEventSeq > 0)),
        );
      if (hasCompletedEvidenceOrTurn) {
        if (resolveButlerAccountScope() !== accountScope) break;
        const res = await useWorkLedger.getState().moveCardStage(card.id, 'verifying');
        if (res.ok) updatedCount += 1;
      }
    }
  }

  return updatedCount;
}

async function inspectActiveWorkspacesGit(
  accountScope: string,
  force = false,
): Promise<void> {
  const drivers = getSuperAgentRuntimeDrivers();
  if (!drivers.isDesktop()) return;

  const ledger = useWorkLedger.getState();
  const now = Date.now();
  const seen = new Set<string>();
  const roots: string[] = [];

  for (const session of ledger.sessions) {
    if (session.accountScope && session.accountScope !== accountScope) continue;
    const root = session.workspaceRoot?.trim();
    if (!root) continue;
    const key = workContextPathKey(root);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    roots.push(root);
    if (roots.length >= MAX_GIT_WORKSPACES_PER_CYCLE) break;
  }

  for (const root of roots) {
    if (resolveButlerAccountScope() !== accountScope) return;
    const key = workContextPathKey(root);
    const lastAt = lastGitInspectedAt.get(key) ?? 0;
    if (!force && now - lastAt < GIT_INSPECT_THROTTLE_MS) continue;
    lastGitInspectedAt.set(key, now);
    try {
      const snap = await drivers.inspectWorkspaceGit(root);
      if (resolveButlerAccountScope() !== accountScope) return;
      useWorkPanelView.getState().setGitBrief({
        workspaceRoot: root,
        branch: snap.branch ?? null,
        dirtyCount: snap.dirtyFiles?.length ?? 0,
        ahead: snap.unpushedCommits ?? 0,
        behind: 0,
        headSha: snap.headSha ?? null,
        updatedAt: Date.now(),
      });
    } catch {
      // Non-git directories or transient git lock errors are silently skipped.
    }
  }
}

export async function runWorkPanelSyncCycle(options: {
  forceGit?: boolean;
  forceRemote?: boolean;
  autoPromoteRecent?: boolean;
} = {}): Promise<void> {
  if (syncInFlight) return syncInFlight;
  const scope = resolveButlerAccountScope();
  useWorkPanelView.getState().hydrateScope(scope);
  useWorkPanelView.getState().setSyncStatus({ syncing: true });

  const task = (async () => {
    try {
      const ledger = useWorkLedger.getState();
      if (!ledger.hydrated && !ledger.loading) {
        await ledger.hydrate();
      }
      if (resolveButlerAccountScope() !== scope) return;

      await syncLiveSessionsIntoLedger({
        autoPromoteRecent: options.autoPromoteRecent ?? false,
        limit: 120,
      });
      if (resolveButlerAccountScope() !== scope) return;

      // 后台自动纳管「正在运行中」的活跃会话，不把闲置历史旧记录批量灌入面板制造噪音
      if (!options.autoPromoteRecent) {
        let boardedKeys = new Set<string>();
        try {
          const raw = localStorage.getItem(AUTO_BOARDED_SESSIONS_STORAGE_KEY);
          if (raw) boardedKeys = new Set(JSON.parse(raw) as string[]);
        } catch { /* ignore */ }
        const runningUnbound = useWorkLedger
          .getState()
          .sessions.filter(
            (s) =>
              !s.todoId &&
              s.runtimeStatus === 'running' &&
              (!s.accountScope || s.accountScope === scope) &&
              !boardedKeys.has(`${s.runtime}:${s.nativeSessionId}`),
          )
          .slice(0, 6);
        for (const sess of runningUnbound) {
          if (resolveButlerAccountScope() !== scope) break;
          await promoteWorkSessionToCard(sess, { stage: 'in_progress' }).catch(() => undefined);
        }
      }
      if (resolveButlerAccountScope() !== scope) return;

      await reconcileAutoTrackedCardStages(scope);
      if (resolveButlerAccountScope() !== scope) return;

      await inspectActiveWorkspacesGit(scope, Boolean(options.forceGit));
      if (resolveButlerAccountScope() !== scope) return;

      await pollRemoteWorkSources(scope, Boolean(options.forceRemote ?? options.forceGit));
      if (resolveButlerAccountScope() !== scope) return;

      await reconcileRemoteLinkedCards(scope);
      if (resolveButlerAccountScope() !== scope) return;

      useWorkPanelView.getState().setSyncStatus({
        syncing: false,
        lastSyncedAt: Date.now(),
      });
    } catch {
      if (resolveButlerAccountScope() === scope) {
        useWorkPanelView.getState().setSyncStatus({ syncing: false });
      }
    } finally {
      syncInFlight = null;
    }
  })();

  syncInFlight = task;
  return task;
}

export function resetWorkPanelTrackerForTests(): void {
  lastGitInspectedAt.clear();
  resetWorkRemoteRadarForTests();
  syncInFlight = null;
}

/**
 * Starts continuous background tracking and synchronization of local sessions,
 * git workspaces, todos, and card stages across the app lifecycle.
 */
export function startWorkPanelTracker(): () => void {
  let active = true;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleSync = (delayMs = 1_200) => {
    if (!active) return;
    if (!isTauriRuntime() && !getSuperAgentRuntimeDrivers().isDesktop()) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!active) return;
      if (!isTauriRuntime() && !getSuperAgentRuntimeDrivers().isDesktop()) return;
      void runWorkPanelSyncCycle();
    }, delayMs);
  };

  useWorkPanelView.getState().hydrateScope(resolveButlerAccountScope());
  scheduleSync(600);

  const unsubAccount = subscribeButlerAccountSelection(() => {
    lastGitInspectedAt.clear();
    useWorkPanelView.getState().hydrateScope(resolveButlerAccountScope());
    scheduleSync(300);
  });

  const unsubAuth = useAuth.subscribe(() => {
    useWorkPanelView.getState().hydrateScope(resolveButlerAccountScope());
  });

  let prevCodexSig = '';
  const unsubCodex = useCodexWorkspace.subscribe((state) => {
    const sig = `${state.threads.length}:${state.activeThreadId ?? ''}:${state.activeTurnId ?? ''}:${state.status}`;
    if (sig !== prevCodexSig) {
      prevCodexSig = sig;
      scheduleSync(1_500);
    }
  });

  let prevAcpSig = '';
  const unsubAcp = useAcpAgents.subscribe((state) => {
    const sig = Object.values(state.sessions)
      .map((s) => `${s.sessionKey}:${s.status}:${s.turnCount}:${s.pendingPermissions.length}`)
      .join('|');
    if (sig !== prevAcpSig) {
      prevAcpSig = sig;
      scheduleSync(1_200);
    }
  });

  let prevSharedSig = '';
  const unsubShared = useSharedAgent.subscribe((state) => {
    const sig = Object.values(state.sessions)
      .map((s) => `${s.sessionId}:${s.status}:${s.activeTurnId ?? ''}`)
      .join('|');
    if (sig !== prevSharedSig) {
      prevSharedSig = sig;
      scheduleSync(1_500);
    }
  });

  let stopDesktopEvent: (() => void) | undefined;
  if (isTauriRuntime()) {
    void listenDesktopEvent<{ accountScope: string; sessionId?: string }>(
      'native-work-updated',
      ({ payload }) => {
        if (!active || payload?.accountScope !== resolveButlerAccountScope()) return;
        scheduleSync(500);
      },
    )
      .then((unlisten) => {
        if (active) stopDesktopEvent = unlisten;
        else void Promise.resolve(unlisten()).catch(() => undefined);
      })
      .catch(() => undefined);
  }

  const heartbeat = setInterval(() => {
    if (!active) return;
    if (!isTauriRuntime() && !getSuperAgentRuntimeDrivers().isDesktop()) return;
    void runWorkPanelSyncCycle();
  }, BACKGROUND_HEARTBEAT_MS);

  return () => {
    active = false;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    clearInterval(heartbeat);
    unsubAccount();
    unsubAuth();
    unsubCodex();
    unsubAcp();
    unsubShared();
    if (stopDesktopEvent) void Promise.resolve(stopDesktopEvent()).catch(() => undefined);
  };
}
