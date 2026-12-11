import { t } from '../i18n';
import { evaluateCardCompletionGate } from './workCoordinator';
import { createWorkAccountGuard } from './workAccountGuard';
import { workContextPathKey } from '../lib/workContext';
import type { NativeWorkCard, NativeWorkEvidence } from '../platform/desktopCommands';
import { validateMemoryNoSecrets } from '../stores/butlerMemory';
import {
  useRoutines,
  type ReusableWorkMethod,
  type Routine,
  type RoutineTrigger,
} from '../stores/routines';
import { useWorkLedger } from '../stores/workLedger';

export interface WorkMethodDraft {
  name: string;
  inputs: string;
  steps: string;
  failureHandling: string;
  roomId?: string | null;
  allowedActions?: string[];
}

export interface WorkMethodProposal {
  summarySentence: string;
  projectKey: string | null;
  roomId: string | null;
  allowedActions: string[];
  acceptance: string[];
  draft: WorkMethodDraft;
}

const DEFAULT_ALLOWED_ACTIONS = ['read_connected_sources', 'report_to_origin_thread'] as const;

function sanitizeAllowedActions(raw?: readonly string[]): string[] {
  const clean = (raw ?? DEFAULT_ALLOWED_ACTIONS)
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(clean)];
}

/**
 * Generates an editable, scope-bounded method proposal from a verified completed work card
 * and any user correction note made during execution.
 */
export function proposeWorkMethodFromCorrection(input: {
  card: NativeWorkCard;
  evidences: NativeWorkEvidence[];
  correctionNote?: string | null;
  roomId?: string | null;
  allowedActions?: string[];
}): WorkMethodProposal {
  const { card, evidences } = input;
  const projectKey = card.state.projectKey ?? card.adoProject ?? null;
  const roomId = input.roomId !== undefined ? input.roomId : card.rid ?? null;
  const allowedActions = sanitizeAllowedActions(input.allowedActions);
  const validTitles = evaluateCardCompletionGate(card, evidences).validEvidences
    .map((e) => e.title)
    .slice(0, 4);

  const acceptanceText =
    card.state.acceptance.length > 0
      ? card.state.acceptance.join('、')
      : t('agent.workPanel.manualAcceptCriterion');
  const correction = input.correctionNote?.trim() || '';
  const scopePrefix = projectKey ? `项目「${projectKey}」` : '同类工作';
  const targetSuffix = roomId ? '，验证齐全后回原话题交付' : '，验证齐全后在工作面板交付';
  const summarySentence = correction
    ? `以后${scopePrefix}遇到同类事项：${correction}；需核实 ${acceptanceText}${targetSuffix}。`
    : `以后${scopePrefix}遇到「${card.title}」同类事项，先核实 ${acceptanceText}${targetSuffix}。`;

  const steps = [
    correction ? `1. 遵循已确认要求：${correction}` : `1. 按「${card.title}」关联来源核对现状`,
    `2. 逐项采集新版本实测/CI 证据：${acceptanceText}`,
    validTitles.length > 0 ? `3. 参考本次已核验证据类型：${validTitles.join('；')}` : '3. 仅在证据齐全且有效时交付结果',
  ].join('\n');

  return {
    summarySentence,
    projectKey,
    roomId,
    allowedActions,
    acceptance: [...card.state.acceptance],
    draft: {
      name: `${projectKey ? `[${projectKey}] ` : ''}${card.title}`.slice(0, 80),
      inputs: card.state.goal?.trim() || card.title,
      steps,
      failureHandling: '若证据缺失、版本不匹配或出现矛盾结果，保持等待并向决定人说明具体缺口。',
      roomId,
      allowedActions,
    },
  };
}

export function buildVerifiedWorkMethod(
  card: NativeWorkCard,
  evidences: NativeWorkEvidence[],
  draft: WorkMethodDraft,
  accountScope: string,
  workspaceRoot: string,
): Routine {
  const gate = evaluateCardCompletionGate(card, evidences);
  if (!card.done || !card.state.acceptance.length || !gate.canMarkDone) {
    throw new Error(t('agent.workMethods.needVerifiedCompleted'));
  }
  if (![draft.name, draft.inputs, draft.steps, draft.failureHandling].every((v) => v.trim())) {
    throw new Error(t('agent.workMethods.fieldsRequired'));
  }
  if (card.rid && draft.roomId !== undefined && card.rid !== draft.roomId) {
    throw new Error('来自群内工作的方法必须保留原适用群。');
  }
  const allowedActions = sanitizeAllowedActions(draft.allowedActions);
  const method: ReusableWorkMethod = {
    sourceWorkId: card.id,
    accountScope,
    projectKey: card.state.projectKey,
    roomId: draft.roomId !== undefined ? draft.roomId : card.rid ?? null,
    allowedActions,
    lifecycleState: 'trial',
    appliedWorkIds: [],
    authorizedAt: null,
    revokedAt: null,
    inputs: draft.inputs.trim(),
    steps: draft.steps.trim(),
    acceptance: [...card.state.acceptance],
    failureHandling: draft.failureHandling.trim(),
    boundaries: [...card.state.boundaries],
  };
  const prompt = [
    t('agent.workMethods.promptReuse', { name: draft.name.trim() }),
    t('agent.workMethods.promptRef', { id: card.id }),
    t('agent.workMethods.promptInputs', { inputs: method.inputs }),
    t('agent.workMethods.promptSteps', { steps: method.steps }),
    t('agent.workMethods.promptAcceptance', {
      acceptance: method.acceptance.map((a) => `- ${a}`).join('\n'),
    }),
    t('agent.workMethods.promptBoundaries', {
      boundaries: method.boundaries.map((b) => `- ${b}`).join('\n') || t('agent.workMethods.defaultBoundary'),
    }),
    t('agent.workMethods.promptFailure', { failure: method.failureHandling }),
    t('agent.workMethods.promptWarning'),
  ].join('\n\n');
  const secrets = validateMemoryNoSecrets(`${draft.name}\n${prompt}`);
  if (!secrets.ok) throw new Error(secrets.reason);
  return {
    id: `work-method-${crypto.randomUUID()}`,
    name: draft.name.trim(),
    kind: 'cron',
    prompt,
    precheck: 'none',
    workspaceRoot: workspaceRoot.trim() || undefined,
    enabled: false,
    createdAt: Date.now(),
    runs: [],
    workTemplate: method,
  };
}

export function saveVerifiedWorkAsRoutine(
  workId: string,
  draft: WorkMethodDraft,
  workspaceRoot = '',
): Routine {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((c) => c.id === workId);
  if (!card) throw new Error(t('agent.workMethods.sourceMissing'));
  const saved = buildVerifiedWorkMethod(card, ledger.evidences, draft, guard.scope, workspaceRoot);
  useRoutines.getState().addRoutine(saved);
  return saved;
}

/**
 * Explicit user decision on a correction proposal:
 * - `once`: applies only to the current work item, never persisting a long-term rule.
 * - `trial`: saves a disabled-by-default trial method scoped to the card's project & room.
 */
export function applyWorkMethodChoice(input: {
  scope: 'once' | 'trial';
  workId: string;
  draft: WorkMethodDraft;
  workspaceRoot?: string;
}): { persisted: false } | { persisted: true; routine: Routine } {
  if (input.scope === 'once') {
    return { persisted: false };
  }
  const routine = saveVerifiedWorkAsRoutine(input.workId, input.draft, input.workspaceRoot ?? '');
  return { persisted: true, routine };
}

export async function createWorkFromSavedMethod(
  routineId: string,
  title: string,
  inputs: string,
  context: { projectKey?: string | null; workspaceRoot?: string | null; roomId?: string | null } = {},
): Promise<NativeWorkCard> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const routine = useRoutines.getState().routines.find((r) => r.id === routineId);
  const method = routine?.workTemplate;
  if (!routine || !method || method.accountScope !== guard.scope) {
    throw new Error(t('agent.workMethods.methodMissing'));
  }
  if (method.lifecycleState === 'revoked' || method.lifecycleState === 'paused') {
    throw new Error('该工作方法已暂停或撤回，不能继续套用。');
  }
  if (method.projectKey && method.projectKey !== context.projectKey) {
    throw new Error(t('agent.workMethods.wrongProject'));
  }
  if (method.roomId && method.roomId !== context.roomId) {
    throw new Error('该方法限定在原适用群内复用，不能跨群套用。');
  }
  if (routine.workspaceRoot && workContextPathKey(routine.workspaceRoot) !== workContextPathKey(context.workspaceRoot ?? '')) {
    throw new Error('该方法限定在原工作目录内复用。');
  }
  if (!title.trim() || !inputs.trim()) throw new Error(t('agent.workMethods.newWorkRequired'));
  const text = `${title}\n${inputs}`;
  const secrets = validateMemoryNoSecrets(text);
  if (!secrets.ok) throw new Error(secrets.reason);
  const ledger = useWorkLedger.getState();
  // The new work has its own identity and ZERO evidence copied from the successful source.
  const created = await ledger.createCard({
    title: title.trim(),
    note: t('agent.workMethods.cardNote', {
      prompt: routine.prompt ?? '',
      inputs: inputs.trim(),
      workspacePart: context.workspaceRoot
        ? t('agent.workMethods.workspacePart', { path: context.workspaceRoot })
        : '',
    }),
    goal: title.trim(),
    ownerKind: 'ai_suggested',
    stage: 'ready',
    autonomyMode: 'confirm',
    acceptance: [...method.acceptance],
    boundaries: [...method.boundaries],
    projectKey: context.projectKey ?? method.projectKey,
    ...(context.roomId ? { rid: context.roomId } : {}),
    enroll: true,
    nextStep: t('agent.workMethods.nextStep'),
  });
  guard.assertCurrent();

  // Link the work only. A receipt from its own completion gate determines whether the trial succeeded.
  const current = useRoutines.getState().routines.find((item) => item.id === routineId);
  if (current?.workTemplate && current.workTemplate.accountScope === guard.scope) {
    useRoutines.getState().addRoutine({
      ...current, updatedAt: Date.now(),
      workTemplate: { ...current.workTemplate, appliedWorkIds: [...(current.workTemplate.appliedWorkIds ?? []), created.id] },
    });
  }

  return created;
}

function hasSameEntries(left: string[], right: string[]): boolean {
  const entries = new Set(left);
  return entries.size === new Set(right).size && right.every((entry) => entries.has(entry));
}

export function hasVerifiedWorkMethodTrial(method: ReusableWorkMethod, cards: NativeWorkCard[], evidences: NativeWorkEvidence[]): boolean {
  return cards.some((card) => card.id !== method.sourceWorkId && card.done && method.appliedWorkIds?.includes(card.id)
    && (!method.projectKey || method.projectKey === card.state.projectKey)
    && (!method.roomId || method.roomId === card.rid)
    && method.acceptance.length > 0 && method.acceptance.every((entry) => card.state.acceptance.includes(entry))
    && hasSameEntries(method.boundaries, card.state.boundaries)
    && evaluateCardCompletionGate(card, evidences).canMarkDone);
}

/** Return advisory instructions for this review only. The supervisor owns all dispatch authority. */
export function authorizedFollowupMethod(card: NativeWorkCard, workspaceRoot: string) {
  const guard = createWorkAccountGuard();
  if (!guard.isCurrent() || !card.state.acceptance.length) return null;
  const { cards, evidences } = useWorkLedger.getState();
  const scoped = useRoutines.getState().routines.filter((routine) => routine.workTemplate?.accountScope === guard.scope);
  const bound = scoped.filter((routine) => routine.workTemplate?.appliedWorkIds?.includes(card.id));
  const matches = (bound.length ? bound : scoped).filter((routine) => {
    const method = routine.workTemplate!;
    if (!routine.enabled || method.lifecycleState !== 'authorized_routine' || !method.authorizedAt || method.revokedAt
      || routine.trigger?.kind !== 'event' || routine.trigger.eventType !== 'work_card_blocked' || routine.trigger.filter) return false;
    if ((method.roomId ?? null) !== (card.rid ?? null) || method.projectKey !== card.state.projectKey) return false;
    if (routine.workspaceRoot && workContextPathKey(routine.workspaceRoot) !== workContextPathKey(workspaceRoot)) return false;
    if (!bound.length && !method.projectKey && !method.roomId && !routine.workspaceRoot) return false;
    return hasSameEntries(method.acceptance, card.state.acceptance) && hasSameEntries(method.boundaries, card.state.boundaries)
      && hasVerifiedWorkMethodTrial(method, cards, evidences);
  });
  if (matches.length !== 1) return null;
  const { id, name, workTemplate } = matches[0];
  return { id, name, steps: workTemplate!.steps, failureHandling: workTemplate!.failureHandling,
    allowedActions: [...(workTemplate!.allowedActions ?? [])] };
}

/**
 * Promotes a manually trialed work method into an explicitly authorized routine.
 * - Requires at least 1 completed manual trial run before enabling automatic triggering.
 * - Strictly refuses expanding allowedActions beyond the method's declared scope.
 */
export function authorizeWorkMethodAsRoutine(
  routineId: string,
  config: {
    trigger: RoutineTrigger;
    allowedActions?: string[];
  },
): Routine {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const routine = useRoutines.getState().routines.find((r) => r.id === routineId);
  const method = routine?.workTemplate;
  if (!routine || !method || method.accountScope !== guard.scope) {
    throw new Error(t('agent.workMethods.methodMissing'));
  }
  if (method.lifecycleState === 'revoked') {
    throw new Error('已撤回的工作方法不能重新启用，请基于新的验证结果重新建立。');
  }
  const { cards, evidences } = useWorkLedger.getState();
  if (!hasVerifiedWorkMethodTrial(method, cards, evidences)) {
    throw new Error('请先手动复用并验证一次该方法，确认稳定后再授权为例行自动触发。');
  }
  const declared = new Set(sanitizeAllowedActions(method.allowedActions));
  const requested = config.allowedActions ? sanitizeAllowedActions(config.allowedActions) : [...declared];
  if (requested.some((action) => !declared.has(action))) {
    throw new Error('偏好或例行授权不能超出该方法原有允许动作范围。');
  }

  const authorized: Routine = {
    ...routine,
    trigger: config.trigger,
    enabled: true,
    updatedAt: Date.now(),
    workTemplate: {
      ...method,
      allowedActions: requested,
      lifecycleState: 'authorized_routine',
      authorizedAt: Date.now(),
    },
  };
  useRoutines.getState().addRoutine(authorized);
  return authorized;
}

export function pauseWorkMethodRoutine(routineId: string): Routine {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const routine = useRoutines.getState().routines.find((r) => r.id === routineId);
  const method = routine?.workTemplate;
  if (!routine || !method || method.accountScope !== guard.scope) {
    throw new Error(t('agent.workMethods.methodMissing'));
  }
  const paused: Routine = {
    ...routine,
    enabled: false,
    updatedAt: Date.now(),
    workTemplate: {
      ...method,
      lifecycleState: 'paused',
    },
  };
  useRoutines.getState().addRoutine(paused);
  return paused;
}

export function revokeWorkMethodRoutine(routineId: string): Routine {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const routine = useRoutines.getState().routines.find((r) => r.id === routineId);
  const method = routine?.workTemplate;
  if (!routine || !method || method.accountScope !== guard.scope) {
    throw new Error(t('agent.workMethods.methodMissing'));
  }
  const revoked: Routine = {
    ...routine,
    enabled: false,
    updatedAt: Date.now(),
    workTemplate: {
      ...method,
      lifecycleState: 'revoked',
      revokedAt: Date.now(),
    },
  };
  useRoutines.getState().addRoutine(revoked);
  return revoked;
}
