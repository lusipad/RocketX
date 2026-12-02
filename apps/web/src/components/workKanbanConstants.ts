import type {
  WorkCardAutonomyMode,
  WorkCardStage,
  WorkCardWaitState,
  WorkSessionControlMode,
} from '../platform/desktopCommands';
import type { NativeWorkDecision } from '../platform/nativeWorkRuntime';
import { t as rawT, type MessageKey } from '../i18n';
import type { WorkQuickStatusKey } from '../lib/workCardDigest';

export const WORK_KANBAN_STAGES: {
  key: WorkCardStage;
  labelKey: MessageKey;
  taglineKey: MessageKey;
  readonly label: string;
  readonly tagline: string;
  accent: string;
  dotClass: string;
  borderAccent: string;
  badgeBg: string;
}[] = [
  {
    key: 'triage',
    labelKey: 'agent.kanban.stage.triage',
    taglineKey: 'agent.kanban.stage.triageTagline',
    get label() { return rawT(this.labelKey); },
    get tagline() { return rawT(this.taglineKey); },
    accent: 'text-purple-700 dark:text-purple-300',
    dotClass: 'bg-purple-500',
    borderAccent: 'border-purple-500/30',
    badgeBg: 'bg-purple-500/12 text-purple-700 dark:text-purple-300',
  },
  {
    key: 'ready',
    labelKey: 'agent.kanban.stage.ready',
    taglineKey: 'agent.kanban.stage.readyTagline',
    get label() { return rawT(this.labelKey); },
    get tagline() { return rawT(this.taglineKey); },
    accent: 'text-blue-700 dark:text-blue-300',
    dotClass: 'bg-blue-500',
    borderAccent: 'border-blue-500/30',
    badgeBg: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
  },
  {
    key: 'in_progress',
    labelKey: 'agent.kanban.stage.in_progress',
    taglineKey: 'agent.kanban.stage.in_progressTagline',
    get label() { return rawT(this.labelKey); },
    get tagline() { return rawT(this.taglineKey); },
    accent: 'text-amber-700 dark:text-amber-300',
    dotClass: 'bg-amber-500',
    borderAccent: 'border-amber-500/30',
    badgeBg: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  {
    key: 'verifying',
    labelKey: 'agent.kanban.stage.verifying',
    taglineKey: 'agent.kanban.stage.verifyingTagline',
    get label() { return rawT(this.labelKey); },
    get tagline() { return rawT(this.taglineKey); },
    accent: 'text-cyan-700 dark:text-cyan-300',
    dotClass: 'bg-cyan-500',
    borderAccent: 'border-cyan-500/30',
    badgeBg: 'bg-cyan-500/12 text-cyan-700 dark:text-cyan-300',
  },
  {
    key: 'done',
    labelKey: 'agent.kanban.stage.done',
    taglineKey: 'agent.kanban.stage.doneTagline',
    get label() { return rawT(this.labelKey); },
    get tagline() { return rawT(this.taglineKey); },
    accent: 'text-emerald-700 dark:text-emerald-300',
    dotClass: 'bg-emerald-500',
    borderAccent: 'border-emerald-500/30',
    badgeBg: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
];

export const WAIT_STATE_LABELS: Record<
  WorkCardWaitState,
  { labelKey: MessageKey; readonly label: string; badgeClass: string }
> = {
  none: { labelKey: 'agent.kanban.wait.none', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-fill-2 text-ink-3' },
  waiting_input: { labelKey: 'agent.kanban.wait.waiting_input', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-warning/15 text-warning font-medium' },
  waiting_approval: { labelKey: 'agent.kanban.wait.waiting_approval', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-warning/15 text-warning font-medium' },
  waiting_external: { labelKey: 'agent.kanban.wait.waiting_external', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-primary/15 text-primary font-medium' },
  blocked: { labelKey: 'agent.kanban.wait.blocked', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-danger/15 text-danger font-medium' },
  paused: { labelKey: 'agent.kanban.wait.paused', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-fill-3 text-ink-3 font-medium' },
  canceled: { labelKey: 'agent.kanban.wait.canceled', get label() { return rawT(this.labelKey); }, badgeClass: 'bg-fill-3 text-ink-4 line-through' },
};

export const AUTONOMY_MODE_LABELS: Record<WorkCardAutonomyMode, string> = {
  get readonly() { return rawT('agent.kanban.autonomy.readonly'); },
  get confirm() { return rawT('agent.kanban.autonomy.confirm'); },
  get autonomous() { return rawT('agent.kanban.autonomy.autonomous'); },
};

export const SESSION_CONTROL_BADGES: Record<
  WorkSessionControlMode,
  { labelKey: MessageKey; readonly label: string; className: string }
> = {
  controllable: { labelKey: 'agent.kanban.control.controllable', get label() { return rawT(this.labelKey); }, className: 'bg-success/15 text-success border border-success/30' },
  resumable: { labelKey: 'agent.kanban.control.resumable', get label() { return rawT(this.labelKey); }, className: 'bg-primary/15 text-primary border border-primary/30' },
  readonly: { labelKey: 'agent.kanban.control.readonly', get label() { return rawT(this.labelKey); }, className: 'bg-fill-3 text-ink-3 border border-line' },
};

export const WORK_GROUPS = [
  { key: 'saved', labelKey: 'agent.kanban.group.saved', dropTarget: 'ready' as WorkQuickStatusKey },
  { key: 'active', labelKey: 'agent.kanban.group.active', dropTarget: 'in_progress' as WorkQuickStatusKey },
  { key: 'attention', labelKey: 'agent.kanban.group.attention', dropTarget: null },
  { key: 'results', labelKey: 'agent.kanban.group.results', dropTarget: 'verifying' as WorkQuickStatusKey },
  { key: 'stopped', labelKey: 'agent.kanban.group.stopped', dropTarget: 'paused' as WorkQuickStatusKey },
] as const;

export type WorkGroup = (typeof WORK_GROUPS)[number]['key'] | 'history';

export const PENDING_DESCRIPTION_KEYS: Record<string, MessageKey> = {
  rc_report: 'agent.kanban.pending.rc_report',
  ado_state_write: 'agent.kanban.pending.ado_state_write',
  ado_comment: 'agent.kanban.pending.ado_comment',
};

export const ISSUE_DESCRIPTION_KEYS: Record<string, MessageKey> = {
  waiting_input: 'agent.kanban.issue.waiting_input',
  waiting_approval: 'agent.kanban.issue.waiting_approval',
  error: 'agent.kanban.issue.error',
};

export function shortWorkspaceName(workspaceRoot: string, tFn: typeof rawT = rawT): string {
  const clean = workspaceRoot.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!clean) return tFn('agent.kanban.unknownWorkspace');
  const parts = clean.split('/');
  return parts[parts.length - 1] || clean;
}

export function decisionHeadline(decision: NativeWorkDecision, tFn: typeof rawT = rawT): string {
  const params = decision.params as { questions?: Array<{ question?: string }>; reason?: string; command?: string } | null;
  if (decision.method === 'item/tool/requestUserInput') {
    const first = Array.isArray(params?.questions) ? params.questions[0]?.question : null;
    return typeof first === 'string' && first.trim() ? first : tFn('agent.kanban.decision.userQuestionFallback');
  }
  if (typeof params?.reason === 'string' && params.reason.trim()) return params.reason;
  if (typeof params?.command === 'string' && params.command.trim()) return tFn('agent.kanban.decision.runCommand', { command: params.command });
  if (decision.method === 'item/fileChange/requestApproval') return tFn('agent.kanban.decision.fileChange');
  return tFn('agent.kanban.decision.fallback');
}
