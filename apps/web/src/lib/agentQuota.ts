export type AgentAccountProvider = 'claude' | 'codex';

export type QuotaProbeSource = 'local_telemetry' | 'unavailable';

export type QuotaProbeStatus = 'ok' | 'stale' | 'rate_limited' | 'unavailable';

export type QuotaSeverity = 'normal' | 'warning' | 'critical';

export interface AgentAccountProfile {
  id: string;
  provider: AgentAccountProvider;
  label: string;
  accountHint?: string | null;
  configDir: string;
  hasAuthState: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AgentAccountProfilesSnapshot {
  profiles: AgentAccountProfile[];
  activeClaudeProfileId: string | null;
  activeCodexProfileId: string | null;
  claudePointerPath: string;
  claudePointerTarget: string | null;
  profilesRootDir: string;
  updatedAt: number;
}

export interface AgentProfileUpsertInput {
  provider: AgentAccountProvider;
  id?: string | null;
  label: string;
  accountHint?: string | null;
  selectAfterSave?: boolean;
}

export interface QuotaWindow {
  id: string;
  label: string;
  windowMinutes?: number | null;
  usedPercent: number;
  remainingPercent: number;
  resetAtMs?: number | null;
}

export interface ProviderQuotaSnapshot {
  provider: AgentAccountProvider;
  profileId?: string | null;
  profileLabel?: string | null;
  planType?: string | null;
  source: QuotaProbeSource;
  status: QuotaProbeStatus;
  fetchedAtMs: number;
  retryAfterMs?: number | null;
  stale: boolean;
  note?: string | null;
  windows: QuotaWindow[];
}

export const QUOTA_WARNING_THRESHOLD = 80;
export const QUOTA_CRITICAL_THRESHOLD = 95;
export const DEFAULT_RETRY_BASE_MS = 15_000;
export const MAX_RETRY_DELAY_MS = 30 * 60_000;

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function roundPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 10) / 10;
}

function defaultLabelForWindowId(id: string): string {
  switch (id) {
    case '5h':
    case 'session':
    case 'fiveHour':
      return '5 小时窗口';
    case '7d':
    case 'weekly':
    case 'sevenDay':
      return '7 天窗口';
    case 'monthly':
    case '30d':
      return '月度额度';
    default:
      return id;
  }
}

export interface RawQuotaWindowInput {
  id?: string | null;
  label?: string | null;
  windowMinutes?: number | null;
  usedPercent?: number | null;
  remainingPercent?: number | null;
  resetAtMs?: number | null;
}

export function normalizeQuotaWindow(raw: RawQuotaWindowInput): QuotaWindow {
  const id = raw.id?.trim() || 'window';
  const label = raw.label?.trim() || defaultLabelForWindowId(id);

  let usedPercent: number;
  if (typeof raw.usedPercent === 'number' && Number.isFinite(raw.usedPercent)) {
    usedPercent = roundPercent(raw.usedPercent);
  } else if (typeof raw.remainingPercent === 'number' && Number.isFinite(raw.remainingPercent)) {
    usedPercent = roundPercent(100 - roundPercent(raw.remainingPercent));
  } else {
    usedPercent = 0;
  }
  const remainingPercent = roundPercent(100 - usedPercent);

  const windowMinutes =
    typeof raw.windowMinutes === 'number' && Number.isFinite(raw.windowMinutes) && raw.windowMinutes > 0
      ? Math.round(raw.windowMinutes)
      : null;

  const resetAtMs =
    typeof raw.resetAtMs === 'number' && Number.isFinite(raw.resetAtMs) && raw.resetAtMs > 0
      ? Math.round(raw.resetAtMs)
      : null;

  return {
    id,
    label,
    windowMinutes,
    usedPercent,
    remainingPercent,
    resetAtMs,
  };
}

/**
 * Compute delay until the next exact countdown display boundary (second / minute / hour),
 * allowing UI components to schedule a single `setTimeout` without busy `setInterval` ticks.
 */
export function computeNextBoundaryDelayMs(
  nowMs: number,
  resetAtMs: number | null | undefined,
): number | null {
  if (!Number.isFinite(nowMs) || resetAtMs == null || !Number.isFinite(resetAtMs)) {
    return null;
  }
  const remainingMs = resetAtMs - nowMs;
  if (remainingMs <= 0) {
    return null;
  }
  const unitMs =
    remainingMs <= MINUTE_MS
      ? SECOND_MS
      : remainingMs <= DAY_MS
        ? MINUTE_MS
        : HOUR_MS;
  const remainder = remainingMs % unitMs;
  return remainder === 0 ? unitMs : remainder;
}

/**
 * Choose the earliest next boundary tick across multiple quota windows so a view uses one timer.
 */
export function computeSoonestBoundaryDelayMs(
  nowMs: number,
  resetAtList: readonly (number | null | undefined)[],
): number | null {
  let soonest: number | null = null;
  for (const resetAtMs of resetAtList) {
    const delay = computeNextBoundaryDelayMs(nowMs, resetAtMs);
    if (delay === null) continue;
    soonest = soonest === null ? delay : Math.min(soonest, delay);
  }
  return soonest;
}

/**
 * Format remaining reset duration in Chinese, matching `computeNextBoundaryDelayMs` boundaries.
 */
export function formatQuotaCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '已重置';
  }
  if (ms < MINUTE_MS) {
    const seconds = Math.ceil(ms / SECOND_MS);
    return seconds >= 60 ? '1分' : `${seconds}秒`;
  }
  if (ms <= DAY_MS) {
    const totalMinutes = Math.ceil(ms / MINUTE_MS);
    if (totalMinutes >= 24 * 60) {
      return '1天';
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0) return `${minutes}分`;
    if (minutes === 0) return `${hours}小时`;
    return `${hours}小时 ${minutes}分`;
  }
  const totalHours = Math.ceil(ms / HOUR_MS);
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours === 0 ? `${days}天` : `${days}天 ${remHours}小时`;
}

/**
 * Compute retry delay honoring HTTP `Retry-After` (delta-seconds or HTTP-date),
 * falling back to capped exponential backoff when header is absent or invalid.
 */
export function computeRetryAfterDelayMs(
  retryAfterHeader: string | number | null | undefined,
  attempt = 0,
  nowMs = Date.now(),
): number {
  if (typeof retryAfterHeader === 'number' && Number.isFinite(retryAfterHeader)) {
    const ms = Math.round(retryAfterHeader * 1_000);
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(SECOND_MS, ms));
  }
  if (typeof retryAfterHeader === 'string') {
    const trimmed = retryAfterHeader.trim();
    if (trimmed.length > 0) {
      if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        const seconds = Number(trimmed);
        if (Number.isFinite(seconds)) {
          return Math.min(MAX_RETRY_DELAY_MS, Math.max(SECOND_MS, Math.round(seconds * 1_000)));
        }
      }
      const parsedDateMs = Date.parse(trimmed);
      if (Number.isFinite(parsedDateMs)) {
        const delta = parsedDateMs - nowMs;
        return Math.min(MAX_RETRY_DELAY_MS, Math.max(SECOND_MS, Math.round(delta)));
      }
    }
  }
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.min(8, Math.floor(attempt))) : 0;
  return Math.min(MAX_RETRY_DELAY_MS, DEFAULT_RETRY_BASE_MS * 2 ** safeAttempt);
}

function extractUsedPercent(windowOrPercent: QuotaWindow | number): number {
  const raw = typeof windowOrPercent === 'number' ? windowOrPercent : windowOrPercent.usedPercent;
  return roundPercent(raw);
}

export function isQuotaCritical(
  windowOrPercent: QuotaWindow | number,
  criticalThreshold = QUOTA_CRITICAL_THRESHOLD,
): boolean {
  return extractUsedPercent(windowOrPercent) >= criticalThreshold;
}

export function isQuotaWarning(
  windowOrPercent: QuotaWindow | number,
  warningThreshold = QUOTA_WARNING_THRESHOLD,
  criticalThreshold = QUOTA_CRITICAL_THRESHOLD,
): boolean {
  const used = extractUsedPercent(windowOrPercent);
  return used >= warningThreshold && used < criticalThreshold;
}

export function getQuotaSeverity(windowOrPercent: QuotaWindow | number): QuotaSeverity {
  if (isQuotaCritical(windowOrPercent)) return 'critical';
  if (isQuotaWarning(windowOrPercent)) return 'warning';
  return 'normal';
}

export function isRetryAfterActive(
  retryAfterUntil: number | null | undefined,
  nowMs = Date.now(),
): boolean {
  return (
    typeof retryAfterUntil === 'number' &&
    Number.isFinite(retryAfterUntil) &&
    retryAfterUntil > nowMs
  );
}
