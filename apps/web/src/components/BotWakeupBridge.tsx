import { useEffect } from 'react';
import {
  drainReadyVetoActions,
  pollAndDispatchBotWakeups,
} from '../agent/botOrchestrationRuntime';
import {
  listenBotVetoReady,
  listenBotWakeupPending,
} from '../platform/desktopEvents';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';

export interface BotWakeupBridgeProps {
  accountScope: string;
  pollIntervalMs?: number;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_POLL_INTERVAL_MS = 6_000;
const MIN_POLL_INTERVAL_MS = 1_000;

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
 * Zero-DOM lifecycle bridge mounted in ButlerPage:
 * 1. Hydrates Multi-Bot profiles for the active `accountScope`.
 * 2. Subscribes to Rust background daemon push events (`butler-bot-wakeup-pending`
 *    and `butler-bot-veto-ready`) for instant wakeup routing and veto draining.
 * 3. Runs visibility-aware fallback polling for both wakeup dispatch and ready
 *    veto action draining, guarded against overlapping executions and cleanly
 *    cancelled on unmount.
 */
export function BotWakeupBridge({
  accountScope,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}: BotWakeupBridgeProps): null {
  useEffect(() => {
    let disposed = false;
    let wakeupInFlight = false;
    let wakeupQueued = false;
    let vetoDrainInFlight = false;
    let vetoDrainQueued = false;
    let unlistenWakeup: (() => void) | null = null;
    let unlistenVetoReady: (() => void) | null = null;

    const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
    const intervalMs = normalizePollIntervalMs(pollIntervalMs);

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

    const runFallbackTick = () => {
      void runWakeupPoll(false);
      void runVetoDrain(false, false);
    };

    void useBotProfiles
      .getState()
      .hydrateBots(accountScope)
      .catch(() => undefined)
      .finally(() => {
        if (!disposed) {
          runFallbackTick();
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

    const timer = window.setInterval(() => {
      runFallbackTick();
    }, intervalMs);

    const onVisibilityChange = () => {
      if (!isDocumentHidden()) {
        runFallbackTick();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      disposed = true;
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      unlistenWakeup?.();
      unlistenVetoReady?.();
    };
  }, [accountScope, pollIntervalMs]);

  return null;
}

export default BotWakeupBridge;
