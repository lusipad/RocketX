/**
 * Strict DP1 pure module: compound PR/CI watchpoint evaluation with monotonic
 * ownerGeneration fencing, deadline expiry, self-loop suppression, and `--once` auto-disarm.
 */

export type PrWatchEventKind =
  | 'ci_finished'
  | 'pr_conflicted'
  | 'review_requested'
  | 'pr_merged';

export const PR_WATCH_EVENT_KINDS: readonly PrWatchEventKind[] = [
  'ci_finished',
  'pr_conflicted',
  'review_requested',
  'pr_merged',
] as const;

export const OWN_EVENT_KINDS = [
  'self_comment',
  'self_push',
  'self_pr_open',
] as const;

export type OwnEventKind = (typeof OWN_EVENT_KINDS)[number];

export interface PrWatchpointSpec {
  id?: string;
  watchEvents: readonly PrWatchEventKind[];
  once?: boolean;
  deadlineAt?: number | null;
  ownerGeneration?: number;
  selfActorLogin?: string | null;
  prNumber?: number | null;
  repo?: string | null;
}

export interface PrWatchIncomingEvent {
  kind: PrWatchEventKind | OwnEventKind | (string & {});
  actorLogin?: string | null;
  ownerGeneration?: number | null;
  occurredAt?: number;
  prNumber?: number | null;
  repo?: string | null;
  summary?: string;
}

export type PrWatchEvaluationReason =
  | 'matched'
  | 'stale_generation'
  | 'expired'
  | 'self_event_kind'
  | 'self_actor'
  | 'target_mismatch'
  | 'event_not_watched'
  | 'already_disarmed';

export interface PrWatchEvaluation {
  triggered: boolean;
  shouldDisarm: boolean;
  expired: boolean;
  reason: PrWatchEvaluationReason;
  matchedEventKind?: PrWatchEventKind;
}

const OWN_EVENT_KIND_SET: ReadonlySet<string> = new Set(OWN_EVENT_KINDS);

function normalizeIdentifier(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Pure evaluator for compound PR/CI watchpoints:
 * 1. Enforces monotonic `ownerGeneration` fence (rejects stale host/generation events).
 * 2. Checks `deadlineAt` expiry (`nowMs >= deadlineAt` -> `expired: true, shouldDisarm: true`).
 * 3. Suppresses self-loops via `OWN_EVENT_KINDS` and `selfActorLogin` without disarming.
 * 4. Matches optional `repo` / `prNumber` and `watchEvents`, setting `shouldDisarm: true` when `once: true`.
 */
export function evaluatePrWatchpointTrigger(
  spec: PrWatchpointSpec,
  event: PrWatchIncomingEvent,
  nowMs: number = Date.now(),
): PrWatchEvaluation {
  if (
    typeof spec.ownerGeneration === 'number' &&
    Number.isFinite(spec.ownerGeneration) &&
    typeof event.ownerGeneration === 'number' &&
    Number.isFinite(event.ownerGeneration) &&
    event.ownerGeneration < spec.ownerGeneration
  ) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'stale_generation',
    };
  }

  if (
    typeof spec.deadlineAt === 'number' &&
    Number.isFinite(spec.deadlineAt) &&
    nowMs >= spec.deadlineAt
  ) {
    return {
      triggered: false,
      shouldDisarm: true,
      expired: true,
      reason: 'expired',
    };
  }

  const normalizedKind = normalizeIdentifier(event.kind);
  if (!normalizedKind) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'event_not_watched',
    };
  }

  if (OWN_EVENT_KIND_SET.has(normalizedKind)) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'self_event_kind',
    };
  }

  const selfLogin = normalizeIdentifier(spec.selfActorLogin);
  const eventActor = normalizeIdentifier(event.actorLogin);
  if (selfLogin && eventActor && selfLogin === eventActor) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'self_actor',
    };
  }

  const specRepo = normalizeIdentifier(spec.repo);
  const eventRepo = normalizeIdentifier(event.repo);
  if (specRepo && eventRepo && specRepo !== eventRepo) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'target_mismatch',
    };
  }

  if (
    typeof spec.prNumber === 'number' &&
    typeof event.prNumber === 'number' &&
    spec.prNumber !== event.prNumber
  ) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'target_mismatch',
    };
  }

  const watched = spec.watchEvents.find(
    (item) => normalizeIdentifier(item) === normalizedKind,
  );
  if (!watched) {
    return {
      triggered: false,
      shouldDisarm: false,
      expired: false,
      reason: 'event_not_watched',
    };
  }

  return {
    triggered: true,
    shouldDisarm: spec.once === true,
    expired: false,
    reason: 'matched',
    matchedEventKind: watched,
  };
}
