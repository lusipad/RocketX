/**
 * Strict DP1 pure module: orchestration lifecycle fencing, nested worker depth cap,
 * git base-drift evaluation, and per-room group roundtable turn serialization.
 */

export const NESTED_WORKER_MAX_DEPTH = 4;
export const DISPATCH_STALE_THRESHOLD = 20;

export interface LifecycleAuthorityToken {
  sessionId?: string | null;
  paneKey?: string | null;
  incarnation?: number | string | null;
  dispatchId?: string | null;
  ownerGeneration?: number | null;
}

function normalizedNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Fences stale retries, wrong panes, or superseded incarnations from forging
 * `worker_done`, `heartbeat`, or `gate` results.
 * Fail-closed: if `expected` specifies no authority fields, returns `false`.
 */
export function hasLifecycleAuthority(
  expected: LifecycleAuthorityToken,
  candidate: LifecycleAuthorityToken,
): boolean {
  let checkedFields = 0;

  const expectedDispatchId = normalizedNonEmpty(expected.dispatchId);
  if (expectedDispatchId !== null) {
    checkedFields += 1;
    if (normalizedNonEmpty(candidate.dispatchId) !== expectedDispatchId) return false;
  }

  const expectedSessionId = normalizedNonEmpty(expected.sessionId);
  if (expectedSessionId !== null) {
    checkedFields += 1;
    if (normalizedNonEmpty(candidate.sessionId) !== expectedSessionId) return false;
  }

  const expectedPaneKey = normalizedNonEmpty(expected.paneKey);
  if (expectedPaneKey !== null) {
    checkedFields += 1;
    if (normalizedNonEmpty(candidate.paneKey) !== expectedPaneKey) return false;
  }

  if (
    expected.incarnation !== undefined &&
    expected.incarnation !== null &&
    expected.incarnation !== ''
  ) {
    checkedFields += 1;
    if (candidate.incarnation !== expected.incarnation) return false;
  }

  if (typeof expected.ownerGeneration === 'number' && Number.isFinite(expected.ownerGeneration)) {
    checkedFields += 1;
    if (
      typeof candidate.ownerGeneration !== 'number' ||
      !Number.isFinite(candidate.ownerGeneration) ||
      candidate.ownerGeneration !== expected.ownerGeneration
    ) {
      return false;
    }
  }

  return checkedFields > 0;
}

/**
 * Enforces the nested worker dispatch depth cap (default: maxDepth = 4,
 * allowing depths 0..3 and rejecting depth >= 4).
 */
export function assertDispatchDepthAllowed(
  currentDepth: number,
  maxDepth: number = NESTED_WORKER_MAX_DEPTH,
): void {
  const limit = Number.isFinite(maxDepth) && maxDepth > 0
    ? Math.floor(maxDepth)
    : NESTED_WORKER_MAX_DEPTH;
  if (!Number.isFinite(currentDepth) || currentDepth < 0) {
    throw new Error(`非法嵌套派发深度：${String(currentDepth)}。`);
  }
  const normalizedDepth = Math.floor(currentDepth);
  if (normalizedDepth >= limit) {
    throw new Error(
      `嵌套子任务派发深度已达上限（当前深度 ${normalizedDepth}，最大允许 ${limit} 层），已拦截以防递归失控。`,
    );
  }
}

export interface BaseDriftEvaluation {
  commitsBehind: number;
  threshold: number;
  stale: boolean;
  severity: 'ok' | 'warn' | 'stale';
  message: string | null;
}

/**
 * Evaluates how far a branch lags behind its base ref prior to worker dispatch.
 */
export function evaluateBaseDrift(
  commitsBehind: number,
  threshold: number = DISPATCH_STALE_THRESHOLD,
): BaseDriftEvaluation {
  const behind = Number.isFinite(commitsBehind) && commitsBehind > 0
    ? Math.floor(commitsBehind)
    : 0;
  const limit = Number.isFinite(threshold) && threshold > 0
    ? Math.floor(threshold)
    : DISPATCH_STALE_THRESHOLD;
  const stale = behind >= limit;
  const warnAt = Math.max(1, Math.floor(limit / 2));
  const severity: BaseDriftEvaluation['severity'] = stale
    ? 'stale'
    : behind >= warnAt
      ? 'warn'
      : 'ok';

  const message = stale
    ? `当前分支落后基线 ${behind} 个提交（阈值 ${limit}），请先同步基线后再派发。`
    : severity === 'warn'
      ? `当前分支落后基线 ${behind} 个提交，派发前建议留意基线漂移。`
      : null;

  return {
    commitsBehind: behind,
    threshold: limit,
    stale,
    severity,
    message,
  };
}

export interface GroupTurnReservation {
  granted: boolean;
  token: string | null;
  roomId: string;
  seatId: string;
  holderSeatId: string | null;
  expiresAt: number;
}

interface ActiveGroupTurnEntry {
  token: string;
  seatId: string;
  acquiredAt: number;
  expiresAt: number;
}

/**
 * In-memory per-room serial turn reservation helper preventing multi-agent
 * group roundtable crosstalk. Releases are fenced by exact reservation token.
 */
export class GroupTurnLock {
  private readonly locks = new Map<string, ActiveGroupTurnEntry>();
  private seq = 0;

  constructor(private readonly defaultTtlMs = 30_000) {}

  reserve(
    roomId: string,
    seatId: string,
    ttlMs: number = this.defaultTtlMs,
    nowMs: number = Date.now(),
  ): GroupTurnReservation {
    const room = roomId.trim();
    const seat = seatId.trim();
    if (!room || !seat) {
      return {
        granted: false,
        token: null,
        roomId: room,
        seatId: seat,
        holderSeatId: null,
        expiresAt: nowMs,
      };
    }

    const existing = this.locks.get(room);
    if (existing) {
      if (existing.expiresAt > nowMs) {
        return {
          granted: false,
          token: null,
          roomId: room,
          seatId: seat,
          holderSeatId: existing.seatId,
          expiresAt: existing.expiresAt,
        };
      }
      this.locks.delete(room);
    }

    const effectiveTtl = Number.isFinite(ttlMs) && ttlMs > 0
      ? Math.floor(ttlMs)
      : this.defaultTtlMs;
    this.seq += 1;
    const token = `turn-${this.seq}-${nowMs.toString(36)}`;
    const expiresAt = nowMs + effectiveTtl;
    this.locks.set(room, {
      token,
      seatId: seat,
      acquiredAt: nowMs,
      expiresAt,
    });

    return {
      granted: true,
      token,
      roomId: room,
      seatId: seat,
      holderSeatId: seat,
      expiresAt,
    };
  }

  release(roomId: string, token: string): boolean {
    const room = roomId.trim();
    const existing = this.locks.get(room);
    if (!existing || existing.token !== token) {
      return false;
    }
    this.locks.delete(room);
    return true;
  }

  getActiveHolder(
    roomId: string,
    nowMs: number = Date.now(),
  ): { seatId: string; token: string; expiresAt: number } | null {
    const room = roomId.trim();
    const existing = this.locks.get(room);
    if (!existing) return null;
    if (existing.expiresAt <= nowMs) {
      this.locks.delete(room);
      return null;
    }
    return {
      seatId: existing.seatId,
      token: existing.token,
      expiresAt: existing.expiresAt,
    };
  }

  clear(): void {
    this.locks.clear();
  }
}
