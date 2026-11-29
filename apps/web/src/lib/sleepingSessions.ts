/**
 * Pure DP1 domain contracts & helpers for detached/sleeping CLI session survival
 * and live PTY reattachment.
 *
 * Strictly pure TypeScript: ZERO imports from stores/, agent/, kernel/, lan/, or platform/.
 */

export const SLEEPING_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_SLEEPING_SESSIONS = 50;

export type SleepReason =
  | 'app_exit'
  | 'workspace_switch'
  | 'window_reload'
  | 'manual_park'
  | 'detached'
  | 'idle_sleep';

export type SleepingSessionProvider = 'claude' | 'codex' | 'pi' | 'shell';

export interface SleepingSessionRecord {
  id: string;
  workspaceRoot: string;
  provider: SleepingSessionProvider | string;
  nativeSessionId: string | null;
  title: string;
  command: string | null;
  args: string[];
  cwd: string;
  reason: SleepReason | string;
  lastActiveAt: number;
  createdAt: number;
}

export interface SleepingSessionUpsertInput {
  id?: string | null;
  workspaceRoot: string;
  provider: SleepingSessionProvider | string;
  nativeSessionId?: string | null;
  title: string;
  command?: string | null;
  args?: string[] | null;
  cwd?: string | null;
  reason?: SleepReason | string | null;
}

export interface ActivePtySessionSummary {
  terminalId: string;
  workspaceRoot: string;
  cwd: string;
  command: string | null;
  exited: boolean;
  exitCode: number | null;
  createdAt: number;
}

export interface SleepingSessionResumeSpec {
  command: string;
  args: string[];
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const ALLOWED_SHELL_FALLBACKS = new Set([
  'pwsh',
  'pwsh.exe',
  'powershell',
  'powershell.exe',
  'cmd',
  'cmd.exe',
  'bash',
  'sh',
  'zsh',
]);

/**
 * Validate a native CLI session ID before placing it into argv.
 * Rejects control characters, traversal (`..`), whitespace, shell metacharacters,
 * and leading dashes (flag injection).
 */
export function isSafeNativeSessionId(raw: string | null | undefined): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..')) return false;
  return SAFE_SESSION_ID_RE.test(trimmed);
}

function resolveShellFallbackCommand(rawCommand: string | null | undefined): string {
  if (typeof rawCommand !== 'string') return '';
  const trimmed = rawCommand.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return '';
  }
  return ALLOWED_SHELL_FALLBACKS.has(trimmed.toLowerCase()) ? trimmed : '';
}

/**
 * Build a safe argv resume specification for a parked/sleeping CLI or shell session.
 * - `claude` / `claude-code` with valid session ID -> `{ command: 'claude', args: ['--resume', id] }`
 * - `codex` / `codex-acp` with valid session ID -> `{ command: 'codex', args: ['resume', id] }`
 * - `pi` with valid session ID -> `{ command: 'pi', args: ['--session', id] }`
 * - Otherwise (missing/unsafe session ID or shell session) -> safe interactive shell fallback
 *   (`{ command: allowedShell || '', args: [] }`, where `''` tells the Rust PTY layer to pick
 *   the native interactive shell).
 */
export function buildSleepingSessionResumeSpec(
  record: Pick<SleepingSessionRecord, 'provider' | 'nativeSessionId' | 'command'>,
): SleepingSessionResumeSpec {
  const normalizedProvider = (record.provider ?? '').trim().toLowerCase();
  const safeSessionId = isSafeNativeSessionId(record.nativeSessionId)
    ? record.nativeSessionId.trim()
    : null;

  if (safeSessionId) {
    if (normalizedProvider === 'claude' || normalizedProvider === 'claude-code') {
      return { command: 'claude', args: ['--resume', safeSessionId] };
    }
    if (normalizedProvider === 'codex' || normalizedProvider === 'codex-acp') {
      return { command: 'codex', args: ['resume', safeSessionId] };
    }
    if (normalizedProvider === 'pi') {
      return { command: 'pi', args: ['--session', safeSessionId] };
    }
  }

  return {
    command: resolveShellFallbackCommand(record.command),
    args: [],
  };
}

/**
 * Prune sleeping session records older than 7 days (`SLEEPING_SESSION_TTL_MS`),
 * sort newest-active first, and enforce the `MAX_SLEEPING_SESSIONS` (50) cap.
 */
export function pruneExpiredSleepingSessions(
  records: readonly SleepingSessionRecord[],
  nowMs: number = Date.now(),
): SleepingSessionRecord[] {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  return records
    .filter((record) => (
      Number.isFinite(record.lastActiveAt)
      && record.lastActiveAt > 0
      && safeNow - record.lastActiveAt <= SLEEPING_SESSION_TTL_MS
    ))
    .sort((a, b) => (
      b.lastActiveAt - a.lastActiveAt
      || b.createdAt - a.createdAt
      || a.id.localeCompare(b.id)
    ))
    .slice(0, MAX_SLEEPING_SESSIONS);
}

/**
 * Determine whether app quit / window close should warn or park active sessions
 * because at least one live PTY or active Agent run is still in progress.
 */
export function shouldGuardAppExit(
  activePtyCount: number,
  activeAgentCount: number,
): boolean {
  const safePty = Number.isFinite(activePtyCount) ? activePtyCount : 0;
  const safeAgent = Number.isFinite(activeAgentCount) ? activeAgentCount : 0;
  return safePty > 0 || safeAgent > 0;
}
