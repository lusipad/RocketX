import { create } from 'zustand';
import {
  DEFAULT_WORKFLOW_CONFIG,
  type WorkWorkflowConfig,
  type WorkflowStageRule,
} from '../lib/workWorkflows';
import type { WorkCardStage } from '../platform/desktopCommands';

const STORAGE_KEY = 'rcx-work-workflow-v1';

function loadWorkflow(): WorkWorkflowConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WORKFLOW_CONFIG;
    const parsed = JSON.parse(raw) as Partial<WorkWorkflowConfig>;
    if (!Array.isArray(parsed.rules) || parsed.rules.length === 0) return DEFAULT_WORKFLOW_CONFIG;
    return { ...DEFAULT_WORKFLOW_CONFIG, ...parsed } as WorkWorkflowConfig;
  } catch {
    return DEFAULT_WORKFLOW_CONFIG;
  }
}

function saveWorkflow(wf: WorkWorkflowConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(wf));
  } catch {
    // ignore
  }
}

interface WorkWorkflowsState {
  workflow: WorkWorkflowConfig;
  updateRule: (stage: WorkCardStage, patch: Partial<WorkflowStageRule>) => void;
  resetDefault: () => void;
}

export const useWorkWorkflows = create<WorkWorkflowsState>((set, get) => ({
  workflow: loadWorkflow(),

  updateRule: (stage, patch) => {
    const now = Date.now();
    const prev = get().workflow;
    const rules = prev.rules.map((r) => {
      if (r.stage !== stage) return r;
      const turningOffParking = r.parksAgent && patch.parksAgent === false;
      return {
        ...r,
        ...patch,
        ...(turningOffParking ? { parksAgentDisabledAt: now } : {}),
      };
    });
    const next: WorkWorkflowConfig = { ...prev, rules, updatedAt: now };
    saveWorkflow(next);
    set({ workflow: next });
  },

  resetDefault: () => {
    saveWorkflow(DEFAULT_WORKFLOW_CONFIG);
    set({ workflow: DEFAULT_WORKFLOW_CONFIG });
  },
}));
