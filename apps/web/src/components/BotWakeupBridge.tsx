import { useEffect } from 'react';
import { pollAndDispatchBotWakeups } from '../agent/botOrchestrationRuntime';
import { useBotProfiles } from '../stores/botProfiles';

export interface BotWakeupBridgeProps {
  accountScope: string;
  pollIntervalMs?: number;
}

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
 * 2. Polls DispatchMailbox wakeup routing on a visibility-aware interval,
 *    skipping ticks while the window is hidden and cleanly cancelling on unmount.
 */
export function BotWakeupBridge({
  accountScope,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}: BotWakeupBridgeProps): null {
  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    const intervalMs = normalizePollIntervalMs(pollIntervalMs);

    const runPoll = async () => {
      if (disposed || inFlight || isDocumentHidden()) return;
      inFlight = true;
      try {
        await pollAndDispatchBotWakeups(accountScope);
      } catch {
        // Silent error resilience: background wakeup polling must never surface toast storms.
      } finally {
        inFlight = false;
      }
    };

    void useBotProfiles
      .getState()
      .hydrateBots(accountScope)
      .catch(() => undefined)
      .finally(() => {
        if (!disposed) {
          void runPoll();
        }
      });

    const timer = window.setInterval(() => {
      void runPoll();
    }, intervalMs);

    const onVisibilityChange = () => {
      if (!isDocumentHidden()) {
        void runPoll();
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
    };
  }, [accountScope, pollIntervalMs]);

  return null;
}

export default BotWakeupBridge;
