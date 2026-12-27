import { useEffect } from 'react';
import { tickAllBotsLookAround } from '../agent/botLookAroundRuntime';
import {
  drainReadyVetoActions,
  pollAndDispatchBotWakeups,
} from '../agent/botOrchestrationRuntime';
import {
  evaluateAndDispatchDueWakeups,
  runProjectCheckinSweep,
} from '../agent/workWakeupScheduler';
import {
  listenBotLookAroundTick,
  listenBotVetoReady,
  listenBotWakeupPending,
} from '../platform/desktopEvents';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { useVetoFeedback } from '../stores/vetoFeedback';
import { useWorkProjects } from '../stores/workProjects';
import { useWorkWakeups } from '../stores/workWakeups';

export interface BotWakeupBridgeProps {
  accountScope: string;
  pollIntervalMs?: number;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_POLL_INTERVAL_MS = 6_000;
const MIN_POLL_INTERVAL_MS = 1_000;
const LOOK_AROUND_FALLBACK_INTERVAL_MS = 60_000;

interface StandbyBridgeEntry {
  token: symbol;
  promote: () => void;
}

/**
 * Module-level single-owner registry keyed by `normalizedScope` so simultaneous
 * mounts across MainPage / ButlerPage / WorkPanelPage never register duplicate
 * Tauri listeners or overlapping fallback intervals. When an active owner
 * unmounts, the next live standby instance promotes automatically.
 */
const activeBridgeScopes = new Map<string, symbol>();
const standbyBridgeQueues = new Map<string, StandbyBridgeEntry[]>();

function removeStandbyEntry(scope: string, token: symbol): void {
  const queue = standbyBridgeQueues.get(scope);
  if (!queue) return;
  const next = queue.filter((entry) => entry.token !== token);
  if (next.length === 0) {
    standbyBridgeQueues.delete(scope);
  } else {
    standbyBridgeQueues.set(scope, next);
  }
}

function promoteNextStandby(scope: string): void {
  const queue = standbyBridgeQueues.get(scope);
  if (!queue || queue.length === 0) {
    standbyBridgeQueues.delete(scope);
    return;
  }
  while (queue.length > 0 && !activeBridgeScopes.has(scope)) {
    const next = queue.shift();
    if (!next) continue;
    try {
      next.promote();
    } catch {
      // Skip failing standby callback and continue promoting the next live mount.
    }
  }
  if (queue.length === 0) {
    standbyBridgeQueues.delete(scope);
  }
}

function normalizePollIntervalMs(pollIntervalMs?: number): number {
  if (typeof pollIntervalMs !== 'number' || !Number.isFinite(pollIntervalMs)) {
    return DEFAULT_POLL_INTERVAL_MS;
  }
  return Math.max(MIN_POLL_INTERVAL_MS, Math.floor(pollIntervalMs));
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Zero-DOM lifecycle bridge mounted globally in MainPage (and kept deduped when
 * also mounted inside ButlerPage / WorkPanelPage):
 * 1. Hydrates Multi-Bot profiles, Look-Around state, and Veto/Daemon status
 *    immediately on mount so global NavRail badges reflect real counts on open.
 * 2. Subscribes to Rust background daemon push events (`butler-bot-wakeup-pending`,
 *    `butler-bot-veto-ready`, and `butler-bot-lookaround-tick`) — running daemon
 *    ticks even when the document is hidden.
 * 3. Runs visibility-aware fallback polling for wakeup dispatch, ready veto
 *    action draining, and proactive Look-Around scheduling (60s), guarded
 *    against overlapping executions and cleanly cancelled/handed off on unmount.
 */
export function BotWakeupBridge({
  accountScope,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}: BotWakeupBridgeProps): null {
  useEffect(() => {
    let unmounted = false;
    let stopOwner: (() => void) | null = null;
    const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
    const intervalMs = normalizePollIntervalMs(pollIntervalMs);
    const mountToken = Symbol(`bot-wakeup-bridge:${normalizedScope}`);

    const startOwnedBridge = (): (() => void) => {
      activeBridgeScopes.set(normalizedScope, mountToken);

      let disposed = false;
      const lookAroundAbort = new AbortController();
      let wakeupInFlight = false;
      let wakeupQueued = false;
      let vetoDrainInFlight = false;
      let vetoDrainQueued = false;
      let lookAroundInFlight = false;
      let lookAroundQueued = false;
      let queuedLookAroundTickAt: number | undefined;
      let unlistenWakeup: (() => void) | null = null;
      let unlistenVetoReady: (() => void) | null = null;
      let unlistenLookAround: (() => void) | null = null;

      // Hydrate Look-Around & Veto-Feedback synchronously and prime trust/daemon badge state right on mount.
      try {
        useBotLookAround.getState().hydrate(accountScope);
      } catch {
        // Ignore invalid scope or storage issues during early boot.
      }
      try {
        useVetoFeedback.getState().hydrate(accountScope);
      } catch {
        // Ignore invalid scope or storage issues during early boot.
      }
      const initialTrust = useBotTrust.getState();
      void initialTrust.refreshDaemonStatus(accountScope).catch(() => undefined);
      void initialTrust.refreshVetoActions(accountScope).catch(() => undefined);

      const runWakeupPoll = async (force = false) => {
        if (disposed || (!force && isDocumentHidden())) return;
        if (wakeupInFlight) {
          if (force) wakeupQueued = true;
          return;
        }
        wakeupInFlight = true;
        try {
          await pollAndDispatchBotWakeups(accountScope);
        } catch {
          // Silent error resilience: background wakeup polling must never surface toast storms.
        } finally {
          wakeupInFlight = false;
          if (wakeupQueued && !disposed) {
            wakeupQueued = false;
            void runWakeupPoll(true);
          }
        }
      };

      const runVetoDrain = async (force = false, refreshDaemon = false) => {
        if (disposed || (!force && isDocumentHidden())) return;
        if (vetoDrainInFlight) {
          if (force) vetoDrainQueued = true;
          return;
        }
        vetoDrainInFlight = true;
        try {
          const trustStore = useBotTrust.getState();
          if (refreshDaemon) {
            await trustStore.refreshDaemonStatus(accountScope).catch(() => undefined);
            if (disposed) return;
          }
          await trustStore.refreshVetoActions(accountScope).catch(() => undefined);
          if (disposed) return;
          await drainReadyVetoActions(accountScope);
          if (disposed) return;
          // Restore full unfiltered veto list in case drainReadyVetoActions queried by status
          await useBotTrust.getState().refreshVetoActions(accountScope).catch(() => undefined);
        } catch {
          // Silent error resilience: background veto draining must never surface toast storms.
        } finally {
          vetoDrainInFlight = false;
          if (vetoDrainQueued && !disposed) {
            vetoDrainQueued = false;
            void runVetoDrain(true, true);
          }
        }
      };

      const runLookAroundTick = async (force = false, tickAt?: number) => {
        if (disposed || (!force && isDocumentHidden())) return;
        if (lookAroundInFlight) {
          if (force) {
            lookAroundQueued = true;
            if (typeof tickAt === 'number' && Number.isFinite(tickAt)) {
              queuedLookAroundTickAt = tickAt;
            }
          }
          return;
        }
        lookAroundInFlight = true;
        try {
          await tickAllBotsLookAround(
            accountScope,
            typeof tickAt === 'number' && Number.isFinite(tickAt) ? tickAt : undefined,
            lookAroundAbort.signal,
          );
          await evaluateAndDispatchDueWakeups(Date.now()).catch(() => undefined);
          await runProjectCheckinSweep(Date.now()).catch(() => undefined);
        } catch {
          // Silent error resilience: background look-around scheduling must never throw unhandled errors.
        } finally {
          lookAroundInFlight = false;
          if (lookAroundQueued && !disposed) {
            const nextTickAt = queuedLookAroundTickAt;
            lookAroundQueued = false;
            queuedLookAroundTickAt = undefined;
            void runLookAroundTick(true, nextTickAt);
          }
        }
      };

      const runFallbackTick = () => {
        void runWakeupPoll(false);
        void runVetoDrain(false, false);
        void evaluateAndDispatchDueWakeups(Date.now()).catch(() => undefined);
      };

      void useWorkWakeups.getState().hydrate().catch(() => undefined);
      void useWorkProjects.getState().hydrate().catch(() => undefined);

      void useBotProfiles
        .getState()
        .hydrateBots(accountScope)
        .catch(() => undefined)
        .finally(() => {
          if (!disposed) {
            runFallbackTick();
            void runLookAroundTick(false);
          }
        });

      void Promise.resolve(
        listenBotWakeupPending(() => {
          if (disposed) return;
          void runWakeupPoll(true);
        }),
      )
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenWakeup = fn;
          }
        })
        .catch(() => undefined);

      void Promise.resolve(
        listenBotVetoReady((payload) => {
          if (disposed) return;
          const eventScope =
            typeof payload?.accountScope === 'string' ? payload.accountScope.trim() : '';
          if (!eventScope || eventScope !== normalizedScope) {
            return;
          }
          void runVetoDrain(true, true);
        }),
      )
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenVetoReady = fn;
          }
        })
        .catch(() => undefined);

      void Promise.resolve(
        listenBotLookAroundTick((payload) => {
          if (disposed) return;
          // Run daemon-pushed look-around ticks even when document is hidden (force = true).
          void runLookAroundTick(true, payload?.tickAt);
        }),
      )
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenLookAround = fn;
          }
        })
        .catch(() => undefined);

      const timer = window.setInterval(() => {
        runFallbackTick();
      }, intervalMs);

      const lookAroundTimer = window.setInterval(() => {
        void runLookAroundTick(false);
      }, LOOK_AROUND_FALLBACK_INTERVAL_MS);

      const onVisibilityChange = () => {
        if (!isDocumentHidden()) {
          runFallbackTick();
          void runLookAroundTick(false);
        }
      };

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }

      return () => {
        disposed = true;
        lookAroundAbort.abort();
        window.clearInterval(timer);
        window.clearInterval(lookAroundTimer);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
        unlistenWakeup?.();
        unlistenVetoReady?.();
        unlistenLookAround?.();
      };
    };

    if (!activeBridgeScopes.has(normalizedScope)) {
      stopOwner = startOwnedBridge();
    } else {
      const queue = standbyBridgeQueues.get(normalizedScope) ?? [];
      queue.push({
        token: mountToken,
        promote: () => {
          if (unmounted || stopOwner || activeBridgeScopes.has(normalizedScope)) {
            return;
          }
          stopOwner = startOwnedBridge();
        },
      });
      standbyBridgeQueues.set(normalizedScope, queue);
    }

    return () => {
      unmounted = true;
      removeStandbyEntry(normalizedScope, mountToken);
      if (activeBridgeScopes.get(normalizedScope) === mountToken) {
        stopOwner?.();
        stopOwner = null;
        activeBridgeScopes.delete(normalizedScope);
        promoteNextStandby(normalizedScope);
      }
    };
  }, [accountScope, pollIntervalMs]);

  return null;
}

export default BotWakeupBridge;
