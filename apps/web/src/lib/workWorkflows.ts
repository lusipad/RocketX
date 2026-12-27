/**
 * Pure DP1 Configurable Workflow & Stage Handoff Engine (M3-1).
 * Supports per-stage `parksAgent` (with `parksAgentDisabledAt` historical safety guard),
 * per-stage handler binding (`none | agent | squad`), stage instructions, and next/back transitions.
 * ZERO runtime imports from stores/, agent/, or Tauri APIs.
 */

import type { WorkCardStage } from '../platform/desktopCommands';

export interface WorkflowStageRule {
  stage: WorkCardStage;
  label: string;
  parksAgent: boolean;
  parksAgentDisabledAt: number | null;
  handlerType: 'none' | 'agent' | 'squad';
  handlerId: string | null;
  instructions: string;
  nextStage: WorkCardStage | null;
  backStage: WorkCardStage | null;
}

export interface WorkWorkflowConfig {
  id: string;
  name: string;
  isDefault: boolean;
  rules: WorkflowStageRule[];
  updatedAt: number;
}

export const DEFAULT_WORKFLOW_CONFIG: WorkWorkflowConfig = {
  id: 'wf-default',
  name: '默认交付工作流',
  isDefault: true,
  updatedAt: 0,
  rules: [
    {
      stage: 'triage',
      label: '待分拣',
      parksAgent: true,
      parksAgentDisabledAt: null,
      handlerType: 'none',
      handlerId: null,
      instructions: '',
      nextStage: 'ready',
      backStage: null,
    },
    {
      stage: 'ready',
      label: '待开始',
      parksAgent: true,
      parksAgentDisabledAt: null,
      handlerType: 'none',
      handlerId: null,
      instructions: '',
      nextStage: 'in_progress',
      backStage: 'triage',
    },
    {
      stage: 'in_progress',
      label: '进行中',
      parksAgent: false,
      parksAgentDisabledAt: null,
      handlerType: 'none',
      handlerId: null,
      instructions: '在隔离分支完成改动与验证后移入待验收。',
      nextStage: 'verifying',
      backStage: 'ready',
    },
    {
      stage: 'verifying',
      label: '待验收',
      parksAgent: false,
      parksAgentDisabledAt: null,
      handlerType: 'none',
      handlerId: null,
      instructions: '核对改动范围、测试结果与验收标准，给出验收结论。',
      nextStage: 'done',
      backStage: 'in_progress',
    },
    {
      stage: 'done',
      label: '已完成',
      parksAgent: true,
      parksAgentDisabledAt: null,
      handlerType: 'none',
      handlerId: null,
      instructions: '',
      nextStage: null,
      backStage: 'verifying',
    },
  ],
};

export interface WorkflowHandoffDecision {
  shouldTrigger: boolean;
  handlerType: 'none' | 'agent' | 'squad';
  handlerId: string | null;
  instructions: string;
  reason: string;
}

/**
 * Resolves whether moving a card into `nextStage` should trigger a workflow stage handoff,
 * honoring `parksAgent` and `parksAgentDisabledAt` (preventing historical cards from firing
 * retroactively when a column's parking toggle is turned off).
 */
export function resolveWorkflowStageHandoff(params: {
  workflow: WorkWorkflowConfig;
  prevStage: WorkCardStage;
  nextStage: WorkCardStage;
  cardUpdatedAt: number;
}): WorkflowHandoffDecision {
  const rule = params.workflow.rules.find((r) => r.stage === params.nextStage);
  if (!rule) {
    return { shouldTrigger: false, handlerType: 'none', handlerId: null, instructions: '', reason: 'no_rule' };
  }
  if (rule.parksAgent) {
    return { shouldTrigger: false, handlerType: 'none', handlerId: null, instructions: '', reason: 'parked_stage' };
  }
  if (
    params.prevStage === params.nextStage
    && rule.parksAgentDisabledAt != null
    && params.cardUpdatedAt < rule.parksAgentDisabledAt
  ) {
    return {
      shouldTrigger: false,
      handlerType: 'none',
      handlerId: null,
      instructions: '',
      reason: 'historical_card_protected',
    };
  }
  if (rule.handlerType === 'none' || !rule.handlerId) {
    return {
      shouldTrigger: false,
      handlerType: 'none',
      handlerId: null,
      instructions: rule.instructions,
      reason: 'no_stage_handler',
    };
  }
  return {
    shouldTrigger: true,
    handlerType: rule.handlerType,
    handlerId: rule.handlerId,
    instructions: rule.instructions,
    reason: `工作流列「${rule.label}」自动交棒`,
  };
}
