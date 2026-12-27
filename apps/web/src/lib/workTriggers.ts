/**
 * Single-source-of-truth work trigger predicate & provider-agnostic AgentQuestion
 * rendering (inspired by Multica's `WillEnqueueRun` + `agentquestion` package).
 *
 * Pure domain module (DP1-safe, zero store/Tauri dependencies).
 */

import type {
  AgentQuestionPayload,
  WorkCardStage,
  WorkRunTriggerSource,
} from '../platform/desktopCommands';

export interface TriggerCandidateAgent {
  id: string;
  slug: string;
  name: string;
  paused?: boolean;
  runtimeLabel?: string;
}

export interface PlannedRunTrigger {
  agentId: string;
  agentName: string;
  runtimeLabel: string;
  source: WorkRunTriggerSource;
  reason: string;
}

/**
 * Stages with `parks_agent = true`: assigning an agent here parks silently (0 Token)
 * until the card is promoted into an active stage.
 */
export function isParkedWorkStage(stage: WorkCardStage): boolean {
  return stage === 'triage' || stage === 'ready';
}

export function isTerminalWorkStage(stage: WorkCardStage): boolean {
  return stage === 'done';
}

/**
 * Single predicate answering "will this status/assignee write enqueue a run?"
 * Used identically by both the UI preview and the actual execution path.
 */
export function evaluateWorkStatusTrigger(params: {
  prevStage: WorkCardStage;
  nextStage: WorkCardStage;
  assigneeAgent: TriggerCandidateAgent | null;
  assigneeChanged?: boolean;
  isCreate?: boolean;
}): PlannedRunTrigger | null {
  const { prevStage, nextStage, assigneeAgent, assigneeChanged = false, isCreate = false } = params;
  if (!assigneeAgent || assigneeAgent.paused) return null;
  if (isTerminalWorkStage(nextStage)) return null;
  if (isParkedWorkStage(nextStage)) return null;

  const promotedFromParked = isParkedWorkStage(prevStage) && !isParkedWorkStage(nextStage);
  if (isCreate || assigneeChanged) {
    return {
      agentId: assigneeAgent.id,
      agentName: assigneeAgent.name,
      runtimeLabel: assigneeAgent.runtimeLabel || '本机运行时',
      source: 'assign',
      reason: '指派给 Agent',
    };
  }
  if (promotedFromParked) {
    return {
      agentId: assigneeAgent.id,
      agentName: assigneeAgent.name,
      runtimeLabel: assigneeAgent.runtimeLabel || '本机运行时',
      source: 'status',
      reason: '移出待开始自动唤醒',
    };
  }
  return null;
}

/**
 * Single predicate answering "which agents will this comment wake up?"
 * - `/note` or `noteMode`: wakes 0 agents (0 Token).
 * - `@slug` or `@name` mentions: wakes mentioned agents without changing card status/owner.
 * - `steerMode` with an active running agent: steers the live run.
 * - Plain comment on an active (non-parked, non-terminal) card: wakes the assigned agent.
 */
export function evaluateWorkCommentTriggers(params: {
  body: string;
  stage: WorkCardStage;
  noteMode: boolean;
  steerMode: boolean;
  agents: readonly TriggerCandidateAgent[];
  assigneeAgent: TriggerCandidateAgent | null;
  runningAgent: TriggerCandidateAgent | null;
}): PlannedRunTrigger[] {
  const { body, stage, noteMode, steerMode, agents, assigneeAgent, runningAgent } = params;
  const trimmed = body.trim();
  if (noteMode || /^\/note(?:\s|$)/iu.test(trimmed)) {
    return [];
  }

  const results: PlannedRunTrigger[] = [];
  const seen = new Set<string>();
  const push = (agent: TriggerCandidateAgent, source: WorkRunTriggerSource, reason: string) => {
    if (agent.paused || seen.has(agent.id)) return;
    seen.add(agent.id);
    results.push({
      agentId: agent.id,
      agentName: agent.name,
      runtimeLabel: agent.runtimeLabel || '本机运行时',
      source,
      reason,
    });
  };

  // Detect explicit @mentions (matching @slug or @name, skipping code fences).
  const stripped = body.replace(/```[\s\S]*?```/g, ' ');
  for (const agent of agents) {
    const slugPattern = agent.slug
      ? new RegExp(`(^|[\\s(（])@${escapeRegExp(agent.slug)}(?=$|[\\s,，。.:：)）])`, 'iu')
      : null;
    const namePattern = agent.name
      ? new RegExp(`(^|[\\s(（])@${escapeRegExp(agent.name)}(?=$|[\\s,，。.:：)）])`, 'iu')
      : null;
    if ((slugPattern && slugPattern.test(stripped)) || (namePattern && namePattern.test(stripped))) {
      push(
        agent,
        steerMode && runningAgent?.id === agent.id ? 'steer' : 'mention',
        steerMode && runningAgent?.id === agent.id ? 'Steer 插入当前 Run' : '@提及（不改状态）',
      );
    }
  }

  if (results.length === 0) {
    if (steerMode && runningAgent) {
      push(runningAgent, 'steer', 'Steer 插入当前 Run');
    } else if (!isParkedWorkStage(stage) && !isTerminalWorkStage(stage) && assigneeAgent) {
      push(assigneeAgent, 'assign', '当前负责人自动接续');
    }
  }

  return results;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Renders a structured AgentQuestion payload as plain Markdown so IM channels
 * (including official Rocket.Chat clients) and other agents can always read it.
 */
export function renderAgentQuestionMarkdown(payload: AgentQuestionPayload): string {
  const lines: string[] = [];
  if (payload.text?.trim()) {
    lines.push(payload.text.trim(), '');
  }
  for (const q of payload.questions) {
    lines.push(`**${q.title.trim()}**${q.type === 'multiple' ? '（可多选）' : ''}`);
    if (q.description?.trim()) lines.push(q.description.trim());
    for (const opt of q.options) {
      const rec = opt.recommended ? '（推荐）' : '';
      const desc = opt.description?.trim() ? `：${opt.description.trim()}` : '';
      lines.push(`- ${opt.label.trim()}${rec}${desc}`);
    }
    if (q.allowOther) {
      lines.push('- 其他（自定义回复）');
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

/**
 * Escapes raw `@mention` tokens in human/agent option answers so answering a
 * question routes strictly to the asking agent and can never hijack mentions.
 */
export function escapeMentionsForAnswer(text: string): string {
  return text.replace(/@([A-Za-z0-9_\u4e00-\u9fff-]+)/g, '@\u200B$1');
}

export function renderAgentAnswerMarkdown(
  payload: AgentQuestionPayload,
  answers: Record<string, string[]>,
): string {
  const lines: string[] = [];
  for (const q of payload.questions) {
    const selectedIds = answers[q.id] ?? [];
    const labels = selectedIds.map((id) => {
      const opt = q.options.find((item) => item.id === id);
      return escapeMentionsForAnswer(opt ? `${opt.label} (${opt.id})` : id);
    });
    if (labels.length > 0) {
      lines.push(`- **${escapeMentionsForAnswer(q.title)}**：${labels.join('、')}`);
    }
  }
  return lines.join('\n');
}
