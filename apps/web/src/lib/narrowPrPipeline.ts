/**
 * Strict DP1 pure module: `pstack`-inspired 4-stage narrow-PR verification
 * pipeline (`repro_red_test` -> `minimal_patch` -> `heterogeneous_review` ->
 * `evidence_gate_veto`), diff budget evaluator, and heterogeneous reviewer
 * selector.
 *
 * ZERO imports from stores/, agent/, kernel/, lan/, platform/, lib/client.ts,
 * or Tauri runtime APIs.
 */

import {
  clampVetoDelaySeconds,
  DEFAULT_VETO_DELAY_SECONDS,
} from './botTrustLadder';

export type NarrowPrStageId =
  | 'repro_red_test'
  | 'minimal_patch'
  | 'heterogeneous_review'
  | 'evidence_gate_veto';

export const NARROW_PR_STAGE_ORDER: readonly NarrowPrStageId[] = [
  'repro_red_test',
  'minimal_patch',
  'heterogeneous_review',
  'evidence_gate_veto',
] as const;

export interface NarrowPrBudget {
  maxFiles: number;
  maxChangedLines: number;
}

export const DEFAULT_NARROW_PR_BUDGET: NarrowPrBudget = {
  maxFiles: 8,
  maxChangedLines: 400,
};

export type NarrowPrBudgetViolation = 'too_many_files' | 'too_many_lines';

export interface EvaluateNarrowPrBudgetInput {
  changedFiles: number;
  insertions: number;
  deletions: number;
  budget?: Partial<NarrowPrBudget> | null;
}

export interface NarrowPrBudgetEvaluation {
  withinBudget: boolean;
  changedFiles: number;
  changedLines: number;
  maxFiles: number;
  maxChangedLines: number;
  violations: NarrowPrBudgetViolation[];
  splitHint: string | null;
}

export interface NarrowPrAgentCandidate {
  id: string;
  name?: string | null;
  preset?: string | null;
  enabled?: boolean;
}

export interface SelectHeterogeneousReviewerInput {
  coderAgentId: string;
  availableAgents: readonly NarrowPrAgentCandidate[];
}

export interface HeterogeneousReviewerSelection {
  coderAgentId: string;
  reviewerAgentId: string;
  reviewerName: string | null;
  reviewerPreset: string | null;
  coderPreset: string | null;
  heterogeneous: boolean;
  reason: 'different_preset' | 'different_id' | 'fallback_same_coder';
}

export interface NarrowPrStageSpec {
  id: NarrowPrStageId;
  order: 1 | 2 | 3 | 4;
  title: string;
  assignedAgentId: string;
  role: 'coder' | 'reviewer' | 'gatekeeper';
  readOnly: boolean;
  prompt: string;
  acceptance: string[];
}

export interface BuildNarrowPrPipelinePlanInput {
  title: string;
  goal: string;
  workspaceRoot: string;
  coderAgentId: string;
  availableAgents: readonly NarrowPrAgentCandidate[];
  budget?: Partial<NarrowPrBudget> | null;
  vetoDelaySeconds?: number;
}

export interface NarrowPrPipelinePlan {
  title: string;
  goal: string;
  workspaceRoot: string;
  coderAgentId: string;
  reviewer: HeterogeneousReviewerSelection;
  budget: NarrowPrBudget;
  vetoDelaySeconds: number;
  stages: readonly [
    NarrowPrStageSpec,
    NarrowPrStageSpec,
    NarrowPrStageSpec,
    NarrowPrStageSpec,
  ];
}

function nonNegInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function resolveBudget(raw?: Partial<NarrowPrBudget> | null): NarrowPrBudget {
  const maxFiles =
    typeof raw?.maxFiles === 'number' && Number.isFinite(raw.maxFiles) && raw.maxFiles >= 1
      ? Math.floor(raw.maxFiles)
      : DEFAULT_NARROW_PR_BUDGET.maxFiles;
  const maxChangedLines =
    typeof raw?.maxChangedLines === 'number' &&
    Number.isFinite(raw.maxChangedLines) &&
    raw.maxChangedLines >= 1
      ? Math.floor(raw.maxChangedLines)
      : DEFAULT_NARROW_PR_BUDGET.maxChangedLines;
  return { maxFiles, maxChangedLines };
}

function normalizeOptionalToken(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeInline(value: string, maxChars: number): string {
  const cleaned = value
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\[SECURITY\s+FENCE/gi, '[SECURITY_FENCE')
    .replace(/<(\/?)\s*(rocketx_[a-z0-9_]+)\b/gi, (_m, slash: string, tag: string) =>
      slash ? `<\\/${tag}` : `&lt;${tag}`,
    )
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Evaluates a diffstat against narrow-PR file and line budgets and returns a
 * concrete stacking split hint when exceeded.
 */
export function evaluateNarrowPrBudget(
  input: EvaluateNarrowPrBudgetInput,
): NarrowPrBudgetEvaluation {
  const budget = resolveBudget(input.budget);
  const changedFiles = nonNegInt(input.changedFiles);
  const changedLines = nonNegInt(input.insertions) + nonNegInt(input.deletions);

  const violations: NarrowPrBudgetViolation[] = [];
  if (changedFiles > budget.maxFiles) {
    violations.push('too_many_files');
  }
  if (changedLines > budget.maxChangedLines) {
    violations.push('too_many_lines');
  }

  if (violations.length === 0) {
    return {
      withinBudget: true,
      changedFiles,
      changedLines,
      maxFiles: budget.maxFiles,
      maxChangedLines: budget.maxChangedLines,
      violations: [],
      splitHint: null,
    };
  }

  const slicesByFiles = Math.ceil(changedFiles / budget.maxFiles);
  const slicesByLines = Math.ceil(changedLines / budget.maxChangedLines);
  const suggestedSlices = Math.max(2, slicesByFiles, slicesByLines);

  const reasons: string[] = [];
  if (violations.includes('too_many_files')) {
    reasons.push(`${changedFiles} files > max ${budget.maxFiles}`);
  }
  if (violations.includes('too_many_lines')) {
    reasons.push(`${changedLines} changed lines > max ${budget.maxChangedLines}`);
  }

  const splitHint =
    `Diff exceeds narrow-PR budget (${reasons.join('; ')}). ` +
    `Split into ~${suggestedSlices} stacked PRs: isolate pure contracts/refactors first, ` +
    `then land the minimal behavioral patch with its targeted regression test.`;

  return {
    withinBudget: false,
    changedFiles,
    changedLines,
    maxFiles: budget.maxFiles,
    maxChangedLines: budget.maxChangedLines,
    violations,
    splitHint,
  };
}

/**
 * Selects an enabled reviewer agent with a different preset (preferred) or ID
 * from the coder agent (`heterogeneous: true`), falling back cleanly to the
 * coder agent (`heterogeneous: false`) when no distinct enabled peer exists.
 */
export function selectHeterogeneousReviewer(
  input: SelectHeterogeneousReviewerInput,
): HeterogeneousReviewerSelection {
  const coderId = input.coderAgentId.trim();
  const coderIdLower = coderId.toLowerCase();

  const normalizedAgents = (Array.isArray(input.availableAgents) ? input.availableAgents : [])
    .filter((agent): agent is NarrowPrAgentCandidate => Boolean(agent && typeof agent.id === 'string' && agent.id.trim().length > 0))
    .map((agent) => ({
      id: agent.id.trim(),
      idLower: agent.id.trim().toLowerCase(),
      name: normalizeOptionalToken(agent.name),
      preset: normalizeOptionalToken(agent.preset),
      presetLower: normalizeOptionalToken(agent.preset)?.toLowerCase() ?? null,
      enabled: agent.enabled !== false,
    }));

  const coderRecord = normalizedAgents.find((agent) => agent.idLower === coderIdLower) ?? null;
  const coderPreset = coderRecord?.preset ?? null;
  const coderPresetLower = coderRecord?.presetLower ?? null;

  const enabledPeers = normalizedAgents.filter(
    (agent) => agent.enabled && agent.idLower !== coderIdLower,
  );

  // Prefer a peer running a genuinely different agent preset / engine family.
  if (coderPresetLower !== null) {
    const distinctPresetPeer = enabledPeers.find(
      (agent) => agent.presetLower !== null && agent.presetLower !== coderPresetLower,
    );
    if (distinctPresetPeer) {
      return {
        coderAgentId: coderId,
        reviewerAgentId: distinctPresetPeer.id,
        reviewerName: distinctPresetPeer.name,
        reviewerPreset: distinctPresetPeer.preset,
        coderPreset,
        heterogeneous: true,
        reason: 'different_preset',
      };
    }
  } else {
    const presetPeer = enabledPeers.find(
      (agent) => agent.presetLower !== null && agent.presetLower !== coderIdLower,
    );
    if (presetPeer) {
      return {
        coderAgentId: coderId,
        reviewerAgentId: presetPeer.id,
        reviewerName: presetPeer.name,
        reviewerPreset: presetPeer.preset,
        coderPreset,
        heterogeneous: true,
        reason: 'different_preset',
      };
    }
  }

  // Otherwise fall back to any distinct enabled agent profile ID.
  if (enabledPeers.length > 0) {
    const peer = enabledPeers[0];
    return {
      coderAgentId: coderId,
      reviewerAgentId: peer.id,
      reviewerName: peer.name,
      reviewerPreset: peer.preset,
      coderPreset,
      heterogeneous: true,
      reason: 'different_id',
    };
  }

  return {
    coderAgentId: coderId,
    reviewerAgentId: coderId,
    reviewerName: coderRecord?.name ?? null,
    reviewerPreset: coderPreset,
    coderPreset,
    heterogeneous: false,
    reason: 'fallback_same_coder',
  };
}

/**
 * Builds a structured 4-stage `pstack`-inspired narrow-PR verification plan
 * with deterministic stage prompts, reviewer assignment, diff budget, and veto
 * delay window.
 */
export function buildNarrowPrPipelinePlan(
  input: BuildNarrowPrPipelinePlanInput,
): NarrowPrPipelinePlan {
  const title = sanitizeInline(input.title || 'Untitled narrow PR', 160);
  const goal = sanitizeInline(input.goal || title, 1200);
  const workspaceRoot = sanitizeInline(input.workspaceRoot || '.', 512);
  const coderAgentId = input.coderAgentId.trim();
  const budget = resolveBudget(input.budget);
  const vetoDelaySeconds =
    input.vetoDelaySeconds === undefined
      ? DEFAULT_VETO_DELAY_SECONDS
      : clampVetoDelaySeconds(input.vetoDelaySeconds);

  const reviewer = selectHeterogeneousReviewer({
    coderAgentId,
    availableAgents: input.availableAgents,
  });

  const stage1: NarrowPrStageSpec = {
    id: 'repro_red_test',
    order: 1,
    title: 'Reproduce with Failing Red Test',
    assignedAgentId: coderAgentId,
    role: 'coder',
    readOnly: false,
    prompt: [
      `[Stage 1/4: repro_red_test]`,
      `PR: ${title}`,
      `Workspace: ${workspaceRoot}`,
      `Goal: ${goal}`,
      '',
      'Instructions:',
      '1. Inspect the relevant code paths and existing tests without modifying production logic yet.',
      '2. Write the smallest deterministic test that reproduces the defect or missing behavior.',
      '3. Run the targeted test command and record the exact failing (RED) output and non-zero exit code.',
      '4. Do NOT implement the production fix in this stage.',
    ].join('\n'),
    acceptance: [
      'A targeted automated test reproduces the issue deterministically without flaky timers or network calls.',
      'Exact test command, failing assertion excerpt, and non-zero exit code are captured (RED proof).',
      'Zero production files modified during reproduction stage.',
    ],
  };

  const stage2: NarrowPrStageSpec = {
    id: 'minimal_patch',
    order: 2,
    title: 'Apply Minimal Budgeted Patch',
    assignedAgentId: coderAgentId,
    role: 'coder',
    readOnly: false,
    prompt: [
      `[Stage 2/4: minimal_patch]`,
      `PR: ${title}`,
      `Workspace: ${workspaceRoot}`,
      `Goal: ${goal}`,
      `Narrow-PR Budget: <= ${budget.maxFiles} files, <= ${budget.maxChangedLines} changed lines (insertions + deletions).`,
      '',
      'Instructions:',
      '1. Apply the smallest possible production change to turn the Stage 1 RED test GREEN.',
      '2. Avoid drive-by refactors, formatting churn, or unrelated file edits.',
      `3. Stay strictly within the narrow-PR budget (<= ${budget.maxFiles} files, <= ${budget.maxChangedLines} lines); if exceeded, stop and propose stacked PR slices.`,
      '4. Run the targeted test, typecheck, and architecture boundary checks and record exact exit codes.',
    ].join('\n'),
    acceptance: [
      'Stage 1 regression test now passes (GREEN) with exit code 0.',
      `Diffstat satisfies changedFiles <= ${budget.maxFiles} and (insertions + deletions) <= ${budget.maxChangedLines}.`,
      'No unrelated refactors, leaked secrets, or DSM boundary violations introduced.',
    ],
  };

  const reviewModeNote = reviewer.heterogeneous
    ? `Heterogeneous reviewer "${reviewer.reviewerAgentId}" (${reviewer.reviewerPreset ?? 'distinct-id'}) auditing coder "${coderAgentId}" (${reviewer.coderPreset ?? 'unknown'}).`
    : `No distinct enabled reviewer available; fallback self-review by "${reviewer.reviewerAgentId}". Apply strict adversarial scrutiny to every changed line.`;

  const stage3: NarrowPrStageSpec = {
    id: 'heterogeneous_review',
    order: 3,
    title: reviewer.heterogeneous
      ? 'Heterogeneous Peer Diff Review'
      : 'Adversarial Diff Review (Self-Fallback)',
    assignedAgentId: reviewer.reviewerAgentId,
    role: 'reviewer',
    readOnly: true,
    prompt: [
      `[Stage 3/4: heterogeneous_review]`,
      `PR: ${title}`,
      `Workspace: ${workspaceRoot}`,
      `Reviewer Mode: ${reviewModeNote}`,
      `Narrow-PR Budget: <= ${budget.maxFiles} files, <= ${budget.maxChangedLines} changed lines.`,
      '',
      'Instructions (READ-ONLY — do NOT edit workspace files):',
      '1. Inspect `git diff` and `git diff --stat` line-by-line.',
      '2. Verify correctness, edge cases, cross-platform safety, error handling, and secret/injection hygiene.',
      '3. Verify DSM architecture boundaries and narrow-PR budget compliance.',
      '4. Emit ranked findings (P0 blocker / P1 high / P2 minor) with file:line references and an explicit PASS or REQUEST_CHANGES verdict.',
    ].join('\n'),
    acceptance: [
      'Diff reviewed read-only with zero workspace mutations during review.',
      'All P0/P1 findings (correctness, security, cross-platform, DSM boundaries) explicitly checked.',
      'Explicit verdict recorded (`PASS` or `REQUEST_CHANGES`) with `heterogeneous` flag in evidence.',
    ],
  };

  const stage4: NarrowPrStageSpec = {
    id: 'evidence_gate_veto',
    order: 4,
    title: 'Evidence Gate & Veto Window Enqueue',
    assignedAgentId: coderAgentId,
    role: 'gatekeeper',
    readOnly: true,
    prompt: [
      `[Stage 4/4: evidence_gate_veto]`,
      `PR: ${title}`,
      `Workspace: ${workspaceRoot}`,
      `Veto Window Delay: ${vetoDelaySeconds}s`,
      '',
      'Instructions:',
      '1. Confirm Stage 1 RED proof, Stage 2 GREEN verification outputs, narrow-PR budget check, and Stage 3 PASS verdict are all attached.',
      '2. Confirm no secrets, credentials, or untracked scratch artifacts are staged.',
      `3. Enqueue a \`git_push_pr\` veto action with \`delaySeconds = ${vetoDelaySeconds}\` and full structured \`evidenceJson\`.`,
      '4. End turn and await either human veto, early approval (`approve_now`), or automatic expiry promotion (`butler-bot-veto-ready`).',
    ].join('\n'),
    acceptance: [
      'Structured evidence bundle contains RED->GREEN command logs, diffstat vs budget, and Stage 3 PASS verdict.',
      `Veto action of kind \`git_push_pr\` is queued with delaySeconds=${vetoDelaySeconds} (no unvetted direct push).`,
      'Title and summary contain zero secret patterns and pass payload size limits.',
    ],
  };

  return {
    title,
    goal,
    workspaceRoot,
    coderAgentId,
    reviewer,
    budget,
    vetoDelaySeconds,
    stages: [stage1, stage2, stage3, stage4],
  };
}
