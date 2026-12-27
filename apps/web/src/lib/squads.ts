/**
 * Multica-inspired dual-mode Squad handoff & Workflow column auto-handoff rules.
 *
 * Pure domain logic (DP1-safe, zero store/Tauri dependencies):
 * - Two handoff modes:
 *   - `leader`: every member reply routes back to the squad leader.
 *   - `direct`: members hand off to each other via `@mention`, with fixed
 *     anti-loop guardrails (`MAX_DIRECT_ROUNDS = 3`, `MAX_DAILY_HANDOFFS = 20`);
 *     member run failures automatically escalate back to the squad leader.
 * - Workflow column handoff: moving a card into a configured stage (e.g. `verifying`)
 *   automatically dispatches the bound handler agent or squad.
 */

export type SquadHandoffMode = 'leader' | 'direct';

export const SQUAD_HANDOFF_ROUND_LIMIT = 3;
export const SQUAD_HANDOFF_DAILY_LIMIT = 20;

export interface SquadDefinition {
  id: string;
  name: string;
  description: string;
  mode: SquadHandoffMode;
  leaderBotId: string;
  memberBotIds: string[];
  /** Optional workflow stage that auto-triggers this squad when a card enters it. */
  workflowStage?: 'in_progress' | 'verifying' | null;
}

export interface SquadHandoffRecord {
  issueId: string;
  squadId: string;
  fromBotId: string;
  toBotId: string;
  reason: 'mention' | 'workflow_stage' | 'run_failed' | 'leader_dispatch';
  timestamp: number;
}

export interface SquadHandoffDecision {
  allowed: boolean;
  targetBotId: string | null;
  escalatedToLeader: boolean;
  declineReason?: 'round_limit' | 'daily_limit' | 'not_member' | 'self_handoff';
}

export const DEFAULT_SQUADS: SquadDefinition[] = [
  {
    id: 'squad-core-delivery',
    name: '核心交付小队',
    description: '开发与独立审阅接力协作；异常或达到轮次上限自动升级回总管家。',
    mode: 'direct',
    leaderBotId: 'bot:butler',
    memberBotIds: ['bot:butler'],
    workflowStage: 'verifying',
  },
  {
    id: 'squad-ci-triage',
    name: 'CI 急救小队',
    description: '由主理人统一分派只读预调查与窄 PR 修复，全程受否决窗口保护。',
    mode: 'leader',
    leaderBotId: 'bot:butler',
    memberBotIds: ['bot:butler'],
    workflowStage: null,
  },
];

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Evaluates a member-to-member or failure-recovery handoff inside a squad.
 * Enforces Multica's fixed anti-loop caps so agents can never ping-pong forever.
 */
export function evaluateSquadHandoff(params: {
  squad: SquadDefinition;
  issueId: string;
  fromBotId: string;
  requestedToBotId?: string | null;
  runFailed?: boolean;
  history: readonly SquadHandoffRecord[];
  now?: number;
}): SquadHandoffDecision {
  const { squad, issueId, fromBotId, requestedToBotId, runFailed = false, history } = params;
  const now = params.now ?? Date.now();

  // Failure recovery in direct mode always escalates back to the squad leader
  // (unless the leader itself failed).
  if (runFailed) {
    if (fromBotId === squad.leaderBotId) {
      return { allowed: false, targetBotId: null, escalatedToLeader: false, declineReason: 'self_handoff' };
    }
    return {
      allowed: true,
      targetBotId: squad.leaderBotId,
      escalatedToLeader: true,
    };
  }

  // Leader mode routes all member replies back to the leader.
  if (squad.mode === 'leader') {
    if (fromBotId === squad.leaderBotId) {
      const target = requestedToBotId && squad.memberBotIds.includes(requestedToBotId)
        ? requestedToBotId
        : null;
      if (!target || target === fromBotId) {
        return { allowed: false, targetBotId: null, escalatedToLeader: false, declineReason: target ? 'self_handoff' : 'not_member' };
      }
      return { allowed: true, targetBotId: target, escalatedToLeader: false };
    }
    return { allowed: true, targetBotId: squad.leaderBotId, escalatedToLeader: false };
  }

  // Direct mode: member hands off to another member by @mention.
  const target = requestedToBotId?.trim() || null;
  if (!target) {
    return { allowed: false, targetBotId: null, escalatedToLeader: false, declineReason: 'not_member' };
  }
  if (target === fromBotId) {
    return { allowed: false, targetBotId: null, escalatedToLeader: false, declineReason: 'self_handoff' };
  }
  const allowedMembers = new Set([squad.leaderBotId, ...squad.memberBotIds]);
  if (!allowedMembers.has(target)) {
    return { allowed: false, targetBotId: null, escalatedToLeader: false, declineReason: 'not_member' };
  }

  const issueHistory = history
    .filter((entry) => entry.issueId === issueId && entry.squadId === squad.id)
    .sort((a, b) => a.timestamp - b.timestamp);

  // Daily cap across the issue (24h rolling window).
  const recentCount = issueHistory.filter((entry) => now - entry.timestamp <= DAY_MS).length;
  if (recentCount >= SQUAD_HANDOFF_DAILY_LIMIT) {
    return {
      allowed: fromBotId !== squad.leaderBotId,
      targetBotId: fromBotId !== squad.leaderBotId ? squad.leaderBotId : null,
      escalatedToLeader: fromBotId !== squad.leaderBotId,
      declineReason: 'daily_limit',
    };
  }

  // Consecutive pair round cap (unbroken back-and-forth between the same two agents).
  let consecutivePairRounds = 0;
  for (let index = issueHistory.length - 1; index >= 0; index -= 1) {
    const entry = issueHistory[index];
    const samePair =
      (entry.fromBotId === fromBotId && entry.toBotId === target)
      || (entry.fromBotId === target && entry.toBotId === fromBotId);
    if (!samePair) break;
    consecutivePairRounds += 1;
  }

  if (consecutivePairRounds >= SQUAD_HANDOFF_ROUND_LIMIT) {
    return {
      allowed: fromBotId !== squad.leaderBotId,
      targetBotId: fromBotId !== squad.leaderBotId ? squad.leaderBotId : null,
      escalatedToLeader: fromBotId !== squad.leaderBotId,
      declineReason: 'round_limit',
    };
  }

  return {
    allowed: true,
    targetBotId: target,
    escalatedToLeader: false,
  };
}

const SQUADS_STORAGE_PREFIX = 'rcx-squads-v1';

export function loadSquads(scope: string): SquadDefinition[] {
  try {
    const raw = localStorage.getItem(`${SQUADS_STORAGE_PREFIX}:${scope}`);
    if (!raw) return DEFAULT_SQUADS;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_SQUADS;
    return parsed as SquadDefinition[];
  } catch {
    return DEFAULT_SQUADS;
  }
}

export function saveSquads(scope: string, squads: SquadDefinition[]): void {
  try {
    localStorage.setItem(`${SQUADS_STORAGE_PREFIX}:${scope}`, JSON.stringify(squads));
  } catch {
    // ignore storage limits
  }
}
