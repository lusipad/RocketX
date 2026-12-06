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
import { syncRemoteRadarToProactiveLoop } from './botLookAroundRuntime';
import { createWorkAccountGuard } from './workAccountGuard';
import { evaluateCardCompletionGate, isFollowedWork } from './workCoordinator';
import {
  resetWorkIntelligenceForTests,
  runWorkIntelligencePipeline,
} from './workIntelligenceRuntime';
import { recordCompletedWorkLongTermMemory } from './workMemoryBridge';
import {
  pollRemoteWorkSources,
  readCurrentRemoteRadarSummary,
  resetWorkRemoteRadarForTests,
} from './workRemoteRadar';
import {
  bindWorkSessionToCard,
  getSuperAgentRuntimeDrivers,
  syncLiveSessionsIntoLedger,
} from './superAgentBridge';

const GIT_INSPECT_THROTTLE_MS = 45_000;
const BACKGROUND_HEARTBEAT_MS = 30_000;
const MAX_GIT_WORKSPACES_PER_CYCLE = 6;

const lastGitInspectedAt = new Map<string, number>();
let syncInFlight: { scope: string; promise: Promise<void> } | null = null;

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
  target: WorkQuickStatusKey | 'unlock_auto' | 'archive_remove',
): Promise<void> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const scope = guard.scope;
  useWorkPanelView.getState().hydrateScope(scope);
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((item) => item.id === cardId);
  if (!card) return;

  if (target === 'unlock_auto') {
    useWorkPanelView.getState().setManualOverride(cardId, null, scope);
    return;
  }

  if (target === 'archive_remove') {
    const boundSessions = ledger.sessions.filter((s) => s.todoId === cardId);
    for (const sess of boundSessions) {
      if (!guard.isCurrent()) return;
      useWorkPanelView.getState().recordEpisodicDecision(
        {
          kind: 'declined_triage',
          targetKey: `session:${sess.id}`,
          title: sess.title || card.title,
          reason: 'Removed from My Work by user',
        },
        scope,
      );
      await bindWorkSessionToCard(sess.id, null).catch(() => undefined);
    }
    guard.assertCurrent();
    const updated = await ledger.updateCard(cardId, {
      waitState: 'canceled',
      waitReason: t('agent.portal.userCanceledFollowReason'),
    });
    if (!guard.isCurrent()) return;
    useWorkPanelView.getState().setManualOverride(
      cardId,
      { stage: updated.state.stage, waitState: 'canceled', lockedAt: Date.now() },
      scope,
    );
    useWorkPanelView.getState().recordEpisodicDecision(
      {
        kind: 'declined_triage',
        targetKey: `card:${cardId}`,
        title: card.title,
        reason: 'Removed from My Work by user',
      },
      scope,
    );
    return;
  }

  if (target === 'paused') {
    const updated = await ledger.pauseCardAutomation(cardId, t('agent.superAgent.manualPauseReason'));
    if (!guard.isCurrent()) return;
    useWorkPanelView.getState().setManualOverride(
      cardId,
      { stage: updated.state.stage, waitState: 'paused', lockedAt: Date.now() },
      scope,
    );
    useWorkPanelView.getState().recordEpisodicDecision(
      {
        kind: 'paused_card',
        targetKey: `card:${cardId}`,
        title: updated.title,
        projectOrRepo: updated.state.projectKey ?? updated.adoProject ?? null,
      },
      scope,
    );
    return;
  }

  if (target === 'done') {
    await observeWorkArtifacts(cardId).catch(() => undefined);
    guard.assertCurrent();
    let fresh = useWorkLedger.getState().cards.find((item) => item.id === cardId) ?? card;

    if (fresh.state.waitState !== 'none') {
      fresh = await useWorkLedger.getState().updateCard(cardId, {
        waitState: 'none',
        waitReason: null,
      });
      guard.assertCurrent();
    }

    const notifyCompletedMemory = (doneCard: typeof fresh) => {
      if (!guard.isCurrent()) return;
      const state = useWorkLedger.getState();
      const view = useWorkPanelView.getState();
      const root =
        state.sessions.find((s) => s.todoId === cardId && s.workspaceRoot)?.workspaceRoot ??
        state.links.find(
          (l) => l.todoId === cardId && l.kind === 'kanban_card' && l.stateSnapshot === 'workspace',
        )?.repo ??
        null;
      const outcomeNote =
        view.customSummaries[cardId] ??
        view.cardCompletionNotes[cardId] ??
        state.evidences.find((e) => e.todoId === cardId && !e.stale)?.summary ??
        null;
      void recordCompletedWorkLongTermMemory({
        card: doneCard,
        outcomeNote,
        workspaceRoot: root,
        accountScope: scope,
      });
    };

    const gate = evaluateCardCompletionGate(fresh, useWorkLedger.getState().evidences, true);
    if (gate.canMarkDone) {
      const updated = await useWorkLedger.getState().updateCard(cardId, {
        stage: 'done',
        waitState: 'none',
        waitReason: null,
        expectedRequirementsVersion: fresh.state.requirementsVersion ?? 0,
        expectedContentVersion: fresh.state.contentVersion ?? 0,
      });
      if (!guard.isCurrent()) return;
      useWorkPanelView.getState().setManualOverride(
        cardId,
        { stage: updated.state.stage, waitState: 'none', lockedAt: Date.now() },
        scope,
      );
      useWorkPanelView.getState().recordEpisodicDecision(
        { kind: 'completed_card', targetKey: `card:${cardId}`, title: updated.title },
        scope,
      );
      notifyCompletedMemory(updated);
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
        guard.assertCurrent();
      }
      const updated = await useWorkLedger.getState().acceptWork(cardId, {
        actorId: currentActorId(),
        criterionIds: fresh.state.acceptance,
        requirementsVersion: fresh.state.requirementsVersion ?? 1,
        contentVersion: fresh.state.contentVersion ?? 0,
      });
      if (!guard.isCurrent()) return;
      useWorkPanelView.getState().setManualOverride(
        cardId,
        { stage: updated.state.stage, waitState: 'none', lockedAt: Date.now() },
        scope,
      );
      useWorkPanelView.getState().recordEpisodicDecision(
        { kind: 'completed_card', targetKey: `card:${cardId}`, title: updated.title },
        scope,
      );
      notifyCompletedMemory(updated);
      return;
    }

    const updated = await useWorkLedger.getState().updateCard(cardId, {
      stage: 'done',
      waitState: 'none',
      waitReason: null,
    });
    if (!guard.isCurrent()) return;
    useWorkPanelView.getState().setManualOverride(
      cardId,
      { stage: updated.state.stage, waitState: 'none', lockedAt: Date.now() },
      scope,
    );
    useWorkPanelView.getState().recordEpisodicDecision(
      { kind: 'completed_card', targetKey: `card:${cardId}`, title: updated.title },
      scope,
    );
    notifyCompletedMemory(updated);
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
  if (!guard.isCurrent()) return;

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
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return 0;
  const viewState = useWorkPanelView.getState();
  if (viewState.scope !== guard.scope) {
    viewState.hydrateScope(guard.scope);
  }
  const overrides = useWorkPanelView.getState().manualOverrides;
  const remotePulses = readCurrentRemoteRadarSummary().cardPulses;
  const ledger = useWorkLedger.getState();
  let updatedCount = 0;

  for (const card of ledger.cards) {
    if (!guard.isCurrent()) break;
    if (card.done || card.state.stage === 'done') continue;
    if (card.state.waitState === 'paused' || card.state.waitState === 'canceled') continue;
    if (overrides[card.id]) continue;
    const remoteHasBlocker = Boolean(remotePulses[card.id]?.attention);

    const cardSessions = ledger.sessions.filter(
      (s) => s.todoId === card.id && (!s.accountScope || s.accountScope === guard.scope),
    );
    if (cardSessions.length === 0) continue;

    const anyRunning = cardSessions.some((s) => s.runtimeStatus === 'running');
    const waitingApproval = cardSessions.find((s) => s.runtimeStatus === 'waiting_approval');
    const waitingInput = cardSessions.find((s) => s.runtimeStatus === 'waiting_input');

    if (anyRunning && (card.state.stage === 'ready' || card.state.stage === 'triage')) {
      if (!guard.isCurrent()) break;
      const res = await useWorkLedger.getState().moveCardStage(card.id, 'in_progress');
      if (res.ok) updatedCount += 1;
      continue;
    }

    if (!anyRunning && (waitingApproval || waitingInput) && card.state.waitState === 'none') {
      if (!guard.isCurrent()) break;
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
      !remoteHasBlocker &&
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
        if (!guard.isCurrent()) break;
        const saDrivers = getSuperAgentRuntimeDrivers();
        if (saDrivers.isDesktop()) {
          const previousGitHeads = new Set(
            useWorkLedger
              .getState()
              .links.filter((l) => l.todoId === card.id && l.kind === 'git_branch' && l.headSha)
              .map((l) => l.headSha!.trim().toLowerCase()),
          );
          const snap = await observeWorkArtifacts(card.id, {
            inspect: saDrivers.inspectWorkspaceGit,
          }).catch(() => null);
          if (snap && guard.isCurrent()) {
            const latestCard =
              useWorkLedger.getState().cards.find((c) => c.id === card.id) ?? card;
            const reqVer = latestCard.state.requirementsVersion ?? 0;
            const contentVer = latestCard.state.contentVersion ?? 0;
            const alreadyRecorded = useWorkLedger.getState().evidences.some(
              (ev) =>
                ev.todoId === card.id &&
                !ev.stale &&
                (ev.requirementsVersion ?? 0) === reqVer &&
                (ev.contentVersion ?? 0) === contentVer,
            );
            const hasObservedWorkspaceChange =
              (snap.dirtyFiles?.length ?? 0) > 0 ||
              Boolean(snap.diffStat?.trim()) ||
              (snap.unpushedCommits ?? 0) > 0 ||
              Boolean(
                snap.headSha?.trim() &&
                  previousGitHeads.size > 0 &&
                  !previousGitHeads.has(snap.headSha.trim().toLowerCase()),
              );
            const topCommit = snap.recentCommits?.[0]?.trim() || '';
            const outcomeDetail = hasObservedWorkspaceChange
              ? topCommit ||
                snap.diffStat?.trim() ||
                (snap.dirtyFiles?.length
                  ? `${snap.dirtyFiles.length} file(s) modified`
                  : snap.headSha?.slice(0, 8) || '')
              : '';
            if (!alreadyRecorded && outcomeDetail && guard.isCurrent()) {
              const finishSession = cardSessions.find(
                (s) => s.runtimeStatus === 'idle' && s.workspaceRoot,
              );
              await useWorkLedger
                .getState()
                .addEvidence({
                  todoId: card.id,
                  sessionId: finishSession?.id ?? null,
                  kind: 'diff_check',
                  title: t('agent.workPanel.lifecycle.workerEvidenceTitle', {
                    branch: snap.branch || 'HEAD',
                  }),
                  summary: outcomeDetail.slice(0, 200),
                  headSha: snap.headSha ?? null,
                  workspaceRoot: snap.workspaceRoot,
                  webUrl: null,
                  passed: true,
                  requirementsVersion: reqVer,
                  contentVersion: contentVer,
                  // Local git diff/commit snapshots only observe code changes and never prove CI, QA, or retest criteria.
                  criterionIds: [],
                })
                .catch(() => undefined);
            }
            if (
              hasObservedWorkspaceChange &&
              guard.isCurrent() &&
              !useWorkPanelView.getState().cardCompletionNotes[card.id]
            ) {
              useWorkPanelView.getState().setCardCompletionNote(
                card.id,
                t('agent.workPanel.lifecycle.workerFinishedVerify', {
                  branch: snap.branch || 'HEAD',
                }),
                guard.scope,
              );
            }
          }
        }
        if (!guard.isCurrent()) break;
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
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return;
  const drivers = getSuperAgentRuntimeDrivers();
  if (!drivers.isDesktop()) return;

  const ledger = useWorkLedger.getState();
  const now = Date.now();
  const seen = new Set<string>();
  const roots: string[] = [];

  const pushRoot = (raw?: string | null) => {
    const root = raw?.trim();
    if (!root || root === '~') return;
    const key = workContextPathKey(root);
    if (!key || seen.has(key) || roots.length >= MAX_GIT_WORKSPACES_PER_CYCLE) return;
    seen.add(key);
    roots.push(root);
  };

  pushRoot(useCodexWorkspace.getState().workspaceRoot);
  for (const link of ledger.links) {
    if (link.kind === 'kanban_card' && link.stateSnapshot === 'workspace') {
      pushRoot(link.repo);
    }
  }
  for (const session of ledger.sessions) {
    if (session.accountScope && session.accountScope !== guard.scope) continue;
    pushRoot(session.workspaceRoot);
  }

  for (const root of roots) {
    if (!guard.isCurrent()) return;
    const key = workContextPathKey(root);
    const lastAt = lastGitInspectedAt.get(key) ?? 0;
    if (!force && now - lastAt < GIT_INSPECT_THROTTLE_MS) continue;
    lastGitInspectedAt.set(key, now);
    try {
      const snap = await drivers.inspectWorkspaceGit(root);
      if (!guard.isCurrent()) return;
      useWorkPanelView.getState().setGitBrief({
        workspaceRoot: root,
        branch: snap.branch ?? null,
        dirtyCount: snap.dirtyFiles?.length ?? 0,
        ahead: snap.unpushedCommits ?? 0,
        behind: 0,
        headSha: snap.headSha ?? null,
        isWorktree: Boolean(snap.isWorktree),
        recentCommits: snap.recentCommits ?? [],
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
  const guard = createWorkAccountGuard();
  if (!guard.isCurrent()) return;
  const scope = guard.scope;
  if (syncInFlight && syncInFlight.scope === scope) return syncInFlight.promise;
  useWorkPanelView.getState().hydrateScope(scope);
  useWorkPanelView.getState().setSyncStatus({ syncing: true });

  const entry = { scope, promise: Promise.resolve() };
  entry.promise = (async () => {
    try {
      const ledger = useWorkLedger.getState();
      if (!ledger.hydrated && !ledger.loading) {
        await ledger.hydrate();
      }
      if (!guard.isCurrent()) return;

      await syncLiveSessionsIntoLedger({
        autoPromoteRecent: options.autoPromoteRecent ?? false,
        limit: 120,
      });
      if (!guard.isCurrent()) return;

      await reconcileAutoTrackedCardStages(scope);
      if (!guard.isCurrent()) return;

      await inspectActiveWorkspacesGit(scope, Boolean(options.forceGit));
      if (!guard.isCurrent()) return;

      await pollRemoteWorkSources(scope, Boolean(options.forceRemote ?? options.forceGit));
      if (!guard.isCurrent()) return;
      void syncRemoteRadarToProactiveLoop(scope).catch(() => undefined);

      await runWorkIntelligencePipeline({
        force: Boolean(options.forceRemote ?? options.forceGit),
        accountScope: scope,
      });
      if (!guard.isCurrent()) return;

      useWorkPanelView.getState().setSyncStatus({
        syncing: false,
        lastSyncedAt: Date.now(),
      });
    } catch {
      if (guard.isCurrent()) {
        useWorkPanelView.getState().setSyncStatus({ syncing: false });
      }
    } finally {
      if (syncInFlight === entry) {
        syncInFlight = null;
      }
    }
  })();

  syncInFlight = entry;
  return entry.promise;
}

export function resetWorkPanelTrackerForTests(): void {
  lastGitInspectedAt.clear();
  resetWorkRemoteRadarForTests();
  resetWorkIntelligenceForTests();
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
