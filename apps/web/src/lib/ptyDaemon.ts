/**
 * Pure DP1 domain contracts & helpers for the detached PTY sidecar daemon
 * protocol and reconnect supervisor (`orcad` parity).
 *
 * Strictly pure TypeScript: ZERO imports from stores/, agent/, kernel/, lan/, or platform/.
 */

export const PTY_DAEMON_PROTOCOL_VERSION = 1;

export type PtyDaemonMode = 'detached_sidecar' | 'embedded' | 'stopped';

export interface PtyDaemonStatus {
  protocolVersion: number;
  mode: PtyDaemonMode;
  running: boolean;
  reachable: boolean;
  pid: number | null;
  port: number | null;
  startedAtMs: number | null;
  sessionCount: number;
  liveSessionCount: number;
  sessionsSurviveUiExit: boolean;
  manifestPath: string | null;
  staleManifestCleaned: boolean;
  lastError: string | null;
}

export interface PtyDaemonDetachSummary {
  mode: PtyDaemonMode;
  daemonRunning: boolean;
  detachedCount: number;
  survivingSessionCount: number;
  survivingSessionIds: string[];
  sessionsSurviveUiExit: boolean;
  message: string;
}

export type PtyDaemonHealthTone = 'healthy' | 'degraded' | 'offline';

export interface PtyDaemonHealthSummary {
  mode: PtyDaemonMode;
  tone: PtyDaemonHealthTone;
  isRunning: boolean;
  isDetached: boolean;
  isEmbedded: boolean;
  isHealthy: boolean;
  sessionsSurviveUiExit: boolean;
  liveSessionCount: number;
  totalSessionCount: number;
  endpointLabel: string | null;
  pid: number | null;
  port: number | null;
  needsReconnect: boolean;
}

function toSafeCount(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function toSafePositiveInt(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.floor(value);
}

/**
 * Returns `true` only when a detached sidecar daemon is actively reachable
 * and its owned PTY sessions survive desktop UI exit/reload.
 */
export function doesDaemonSurviveUiExit(
  status: PtyDaemonStatus | null | undefined,
): boolean {
  return Boolean(
    status
      && status.mode === 'detached_sidecar'
      && status.running
      && status.reachable
      && status.sessionsSurviveUiExit,
  );
}

/**
 * Derive a normalized, UI-ready health summary from the raw `PtyDaemonStatus` DTO.
 */
export function summarizeDaemonHealth(
  status: PtyDaemonStatus | null | undefined,
): PtyDaemonHealthSummary {
  if (!status || !status.running || !status.reachable || status.mode === 'stopped') {
    return {
      mode: 'stopped',
      tone: 'offline',
      isRunning: false,
      isDetached: false,
      isEmbedded: false,
      isHealthy: false,
      sessionsSurviveUiExit: false,
      liveSessionCount: 0,
      totalSessionCount: 0,
      endpointLabel: null,
      pid: null,
      port: null,
      needsReconnect: true,
    };
  }

  const pid = toSafePositiveInt(status.pid);
  const port = toSafePositiveInt(status.port);
  const liveSessionCount = toSafeCount(status.liveSessionCount);
  const totalSessionCount = Math.max(liveSessionCount, toSafeCount(status.sessionCount));
  const endpointLabel = port !== null ? `127.0.0.1:${port}` : null;

  if (status.mode === 'detached_sidecar') {
    const survives = Boolean(status.sessionsSurviveUiExit);
    return {
      mode: 'detached_sidecar',
      tone: survives ? 'healthy' : 'degraded',
      isRunning: true,
      isDetached: true,
      isEmbedded: false,
      isHealthy: true,
      sessionsSurviveUiExit: survives,
      liveSessionCount,
      totalSessionCount,
      endpointLabel,
      pid,
      port,
      needsReconnect: !survives,
    };
  }

  return {
    mode: 'embedded',
    tone: 'degraded',
    isRunning: true,
    isDetached: false,
    isEmbedded: true,
    isHealthy: true,
    sessionsSurviveUiExit: false,
    liveSessionCount,
    totalSessionCount,
    endpointLabel,
    pid,
    port,
    needsReconnect: true,
  };
}

/**
 * Determine whether desktop app exit should still prompt/warn the user once the
 * detached PTY sidecar daemon is taken into account.
 *
 * - Active in-process Agent runs (`activeAgentCount > 0`) always require warning.
 * - Live in-process embedded PTYs (`embeddedPtyCount > 0`) always require warning.
 * - Live PTYs owned by an in-process `embedded` fallback daemon also require warning
 *   because they terminate with the host process.
 * - Live PTYs owned exclusively by a healthy `detached_sidecar` daemon survive UI
 *   exit untouched, so closing the UI does NOT require an exit warning.
 */
export function shouldWarnBeforeExitWithDaemon(
  status: PtyDaemonStatus | null | undefined,
  embeddedPtyCount: number,
  activeAgentCount: number,
): boolean {
  const safeEmbeddedPtys = toSafeCount(embeddedPtyCount);
  const safeAgents = toSafeCount(activeAgentCount);

  if (safeAgents > 0 || safeEmbeddedPtys > 0) {
    return true;
  }

  if (
    status
    && status.running
    && !doesDaemonSurviveUiExit(status)
    && toSafeCount(status.liveSessionCount) > 0
  ) {
    return true;
  }

  return false;
}
