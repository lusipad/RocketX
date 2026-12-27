/**
 * Pure DP1 Project Check-in precheck engine:
 * - Zero-token change fingerprint hash (skips LLM when nothing changed)
 * - 5-day inactivity auto-sleep (`idle_paused`)
 * - Stale/blocked card detection for concise lead-agent summary
 */

import type {
  NativeWorkCard,
  NativeWorkProjectRecord,
} from '../platform/desktopCommands';

export const PROJECT_IDLE_PAUSE_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export function computeProjectChangeFingerprint(cards: readonly NativeWorkCard[]): string {
  const parts = [...cards]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (c) =>
        `${c.id}:${c.state.stage}:${c.state.waitState}:${c.done ? 1 : 0}:${c.updatedAt ?? c.createdAt}:${c.state.assigneeId ?? ''}`,
    );
  // Deterministic lightweight FNV-1a 32-bit hash (zero Node crypto dep)
  let hash = 0x811c9dc5;
  const joined = parts.join('|');
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fp-${(hash >>> 0).toString(16)}`;
}

export interface ProjectCheckinDecision {
  action: 'skip_disabled' | 'skip_not_due' | 'skip_unchanged' | 'pause_idle' | 'run_checkin';
  fingerprint: string;
  staleCards: NativeWorkCard[];
  reason: string;
}

export function evaluateProjectCheckin(
  project: NativeWorkProjectRecord,
  projectCards: readonly NativeWorkCard[],
  nowMs: number = Date.now(),
): ProjectCheckinDecision {
  const fingerprint = computeProjectChangeFingerprint(projectCards);
  if (!project.checkinEnabled || project.archivedAt != null) {
    return { action: 'skip_disabled', fingerprint, staleCards: [], reason: '项目巡检未启用' };
  }

  const intervalMs = Math.max(1800, project.checkinIntervalSec) * 1000;
  if (project.checkinLastAt != null && nowMs - project.checkinLastAt < intervalMs) {
    return { action: 'skip_not_due', fingerprint, staleCards: [], reason: '未到下次巡检窗口' };
  }

  const latestCardUpdate = projectCards.reduce(
    (max, c) => Math.max(max, c.updatedAt ?? c.createdAt),
    project.updatedAt,
  );
  if (nowMs - latestCardUpdate >= PROJECT_IDLE_PAUSE_DAYS * DAY_MS) {
    return {
      action: 'pause_idle',
      fingerprint,
      staleCards: [],
      reason: `连续 ${PROJECT_IDLE_PAUSE_DAYS} 天无活动，自动休眠省 Token`,
    };
  }

  if (project.checkinLastHash && project.checkinLastHash === fingerprint) {
    return {
      action: 'skip_unchanged',
      fingerprint,
      staleCards: [],
      reason: '项目状态无新增变化（零 Token 跳过）',
    };
  }

  const staleThresholdMs = 48 * 60 * 60 * 1000;
  const staleCards = projectCards.filter(
    (c) =>
      !c.done
      && c.state.stage !== 'done'
      && c.state.waitState !== 'canceled'
      && (c.state.waitState === 'blocked'
        || c.state.waitState === 'waiting_input'
        || nowMs - (c.updatedAt ?? c.createdAt) >= staleThresholdMs),
  );

  return {
    action: 'run_checkin',
    fingerprint,
    staleCards,
    reason: staleCards.length > 0 ? `发现 ${staleCards.length} 项停滞/待确认任务` : '检测到项目进展变更',
  };
}
