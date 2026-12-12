/**
 * Strict DP1 pure module: Poteto Phase 1 Ketchup Home Feed snapshot builder,
 * trust-tier badge mapping, veto-to-`/correct` teaching feedback contracts &
 * recurrent clusterer, Goal Bar prompt builder, safe evidence summary extractor,
 * and Harness Rule <-> Enforcer baseline catalog.
 *
 * ZERO runtime imports from stores/, agent/, kernel/, lan/, platform/,
 * lib/client.ts, or direct Tauri runtime APIs.
 */

import {
  containsAnySecret,
  isSafeSuggestionLinkUrl,
  normalizeSuggestionTitleKey,
  type BotProactiveSuggestion,
} from './botLookAround';
import {
  BUILTIN_BUTLER_BOT_ID,
  DEFAULT_BUILTIN_BUTLER_NAME,
  type BotPermissionMode,
  type BotProfileRecord,
} from './botProfiles';
import type {
  BotTrustStats,
  BotTrustTier,
  BotVetoActionRecord,
  VetoActionKind,
} from './botTrustLadder';

// ---------------------------------------------------------------------------
// Internal sanitization & redaction helpers
// ---------------------------------------------------------------------------

const REDACTED_TEXT = '[redacted]';
const ALL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;
const ZERO_WIDTH_CHAR_RE = /[\u00ad\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g;
const GOAL_FENCE_TAG_RE =
  /(?:<|\uff1c)\s*(\/|\uff0f)?\s*(user_goal|exit_predicate|untrusted_[a-z0-9_]+|rocketx_[a-z0-9_]+)\b/gi;

const SHIPPED_WINDOW_MS = 24 * 3_600_000;
const SHIPPED_MAX_ITEMS = 12;
const MAX_CLUSTER_SAMPLE_TITLES = 5;
const MAX_QUICK_OPTIONS = 4;
const MAX_TITLE_CHARS = 200;
const MAX_SUMMARY_CHARS = 400;
const MAX_EVIDENCE_LINE_CHARS = 240;
const MAX_EVIDENCE_DETAIL_CHARS = 800;
const MAX_ASK_PROMPT_CHARS = 2000;
const MAX_WORKSPACE_ROOT_CHARS = 512;
const MAX_ID_CHARS = 160;
const MAX_MEMORY_RULE_CHARS = 180;

const FORBIDDEN_MAP_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isSafeMapKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_MAP_KEYS.has(key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeSingleLine(value: string, maxLength: number): string {
  return value
    .replace(WHITESPACE_CONTROL_RE, ' ')
    .replace(ALL_CONTROL_CHAR_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function sanitizeMultiline(value: string, maxLength: number): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeMultilineUnbounded(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .trim();
}

function sanitizeAndRedact(
  value: string | null | undefined,
  maxLength: number,
  multiline = false,
): string {
  if (typeof value !== 'string') return '';
  if (containsAnySecret(value)) return REDACTED_TEXT;
  const cleaned = multiline
    ? sanitizeMultiline(value, maxLength)
    : sanitizeSingleLine(value, maxLength);
  if (!cleaned) return '';
  if (containsAnySecret(cleaned)) return REDACTED_TEXT;
  return cleaned;
}

function sanitizeOptionalSecretDrop(
  value: string | null | undefined,
  maxLength: number,
  multiline = false,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (containsAnySecret(value)) return undefined;
  const cleaned = multiline
    ? sanitizeMultiline(value, maxLength)
    : sanitizeSingleLine(value, maxLength);
  if (!cleaned || containsAnySecret(cleaned)) return undefined;
  return cleaned;
}

function pickSafeLinkUrl(...candidates: Array<string | null | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (containsAnySecret(candidate) || containsAnySecret(trimmed)) continue;
    if (isSafeSuggestionLinkUrl(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

function normalizeOptionalId(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = sanitizeSingleLine(value, MAX_ID_CHARS);
  if (!cleaned || containsAnySecret(value) || containsAnySecret(cleaned)) return undefined;
  return cleaned;
}

// Use the same bound as persisted suggestion references. A prefix could open a different session.
export function ketchupSessionKey(value?: string | null): string | undefined {
  if (!value || typeof value !== 'string' || value.length > 256 || containsAnySecret(value)
    || ['__proto__', 'prototype', 'constructor'].includes(value)) return undefined;
  return value === sanitizeSingleLine(value, 256) ? value : undefined;
}

function safeTimestamp(value: number | null | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function safeNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

function safeUnredactedTitleKey(rawTitle: string | null | undefined, rid?: string | null): string {
  if (typeof rawTitle !== 'string') return '';
  if (containsAnySecret(rawTitle)) return '';
  const cleaned = sanitizeSingleLine(rawTitle, MAX_TITLE_CHARS);
  if (!cleaned || containsAnySecret(cleaned)) return '';
  const key = normalizeSuggestionTitleKey(cleaned);
  return key && rid ? JSON.stringify([rid, key]) : key;
}

function escapeGoalFenceTags(value: string): string {
  return value
    .replace(ZERO_WIDTH_CHAR_RE, '')
    .replace(GOAL_FENCE_TAG_RE, (_match, slash: string | undefined, tag: string) =>
      slash ? `<\\/${tag}` : `&lt;${tag}`,
    )
    .replace(/\[SECURITY\s+FENCE/gi, '[SECURITY_FENCE');
}

// ---------------------------------------------------------------------------
// 1. Trust tier display helper
// ---------------------------------------------------------------------------

export type BotTrustBadgeCode = 'L1' | 'L2' | 'L3' | 'L4';

export const BOT_ACTION_MODES = {
  L1: { label: 'agent.bots.permission.readonly', hint: 'agent.bots.permission.readonlyDesc' },
  L2: { label: 'agent.bots.permission.confirm', hint: 'agent.bots.permission.confirmDesc' },
  L3: { label: 'agent.bots.trust.tier.optimistic_veto', hint: 'agent.bots.trust.optimisticToggleHint' },
  L4: { label: 'agent.bots.permission.autonomous', hint: 'agent.bots.permission.autonomousDesc' },
} as const;

export function trustTierToBadgeCode(tier: BotTrustTier): BotTrustBadgeCode {
  switch (tier) {
    case 'readonly':
      return 'L1';
    case 'confirm':
      return 'L2';
    case 'optimistic_veto':
      return 'L3';
    case 'autonomous':
      return 'L4';
  }
}

export function deriveBotTrustTier(
  permissionMode: BotPermissionMode,
  optimisticMode = false,
): BotTrustTier {
  if (permissionMode === 'readonly') return 'readonly';
  if (permissionMode === 'autonomous') return 'autonomous';
  return optimisticMode ? 'optimistic_veto' : 'confirm';
}

// ---------------------------------------------------------------------------
// 2. Veto-to-`/correct` teaching contract
// ---------------------------------------------------------------------------

export const VETO_REASON_TAGS = [
  'scope_too_wide',
  'no_red_repro',
  'wrong_module',
  'false_positive',
  'style_mismatch',
  'skip_only',
] as const;

export type VetoReasonTag = (typeof VETO_REASON_TAGS)[number];
export type ActionableVetoReasonTag = Exclude<VetoReasonTag, 'skip_only'>;

export const RECURRENT_VETO_THRESHOLD = 2;

export type HarnessEnforcementLayer = 'architecture' | 'type_lint' | 'test';

export interface VetoFeedbackRecord {
  id: string;
  accountScope: string;
  botId: string;
  reasonTag: VetoReasonTag;
  note?: string;
  targetTitle: string;
  vetoActionId?: string;
  suggestionId?: string;
  createdAt: number;
}

export interface RecurrentVetoCluster {
  reasonTag: Exclude<VetoReasonTag, 'skip_only'>;
  count: number;
  latestAt: number;
  sampleTitles: string[];
  botIds: string[];
  suggestedLayer: HarnessEnforcementLayer;
  escalatedRuleId?: string;
  dismissedAt?: number;
}

export interface ClusterRecurrentVetoOptions {
  threshold?: number;
  escalatedByTag?: Record<string, string>;
  dismissedAtByTag?: Record<string, number>;
}

const VALID_VETO_REASON_TAGS: ReadonlySet<string> = new Set<VetoReasonTag>(VETO_REASON_TAGS);

export function isVetoReasonTag(v: unknown): v is VetoReasonTag {
  return typeof v === 'string' && VALID_VETO_REASON_TAGS.has(v);
}

export function suggestedLayerForVetoTag(
  tag: Exclude<VetoReasonTag, 'skip_only'>,
): HarnessEnforcementLayer {
  switch (tag) {
    case 'wrong_module':
      return 'architecture';
    case 'scope_too_wide':
    case 'style_mismatch':
      return 'type_lint';
    case 'no_red_repro':
    case 'false_positive':
      return 'test';
  }
}

export function clusterRecurrentVetoReasons(
  records: readonly VetoFeedbackRecord[],
  options?: ClusterRecurrentVetoOptions,
): RecurrentVetoCluster[] {
  const threshold =
    typeof options?.threshold === 'number' && Number.isFinite(options.threshold)
      ? Math.max(1, Math.floor(options.threshold))
      : RECURRENT_VETO_THRESHOLD;
  const escalatedByTag = options?.escalatedByTag;
  const dismissedAtByTag = options?.dismissedAtByTag;

  const grouped = new Map<ActionableVetoReasonTag, VetoFeedbackRecord[]>();

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!rec || !isVetoReasonTag(rec.reasonTag) || rec.reasonTag === 'skip_only') {
      continue;
    }
    if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) {
      continue;
    }

    const tag = rec.reasonTag;
    let dismissedAt: number | undefined;
    if (dismissedAtByTag && hasOwn(dismissedAtByTag, tag)) {
      const candidate = dismissedAtByTag[tag];
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        dismissedAt = Math.floor(candidate);
      }
    }

    const createdAt = Math.floor(rec.createdAt);
    if (dismissedAt !== undefined && createdAt <= dismissedAt) {
      continue;
    }

    const bucket = grouped.get(tag);
    if (bucket) {
      bucket.push(rec);
    } else {
      grouped.set(tag, [rec]);
    }
  }

  const clusters: RecurrentVetoCluster[] = [];

  for (const [reasonTag, items] of grouped.entries()) {
    if (items.length < threshold) continue;

    const sortedItems = [...items].sort((a, b) => Math.floor(b.createdAt) - Math.floor(a.createdAt));
    const latestAt = Math.floor(sortedItems[0].createdAt);

    const sampleTitles: string[] = [];
    const seenTitleSet = new Set<string>();
    const botIds: string[] = [];
    const seenBotSet = new Set<string>();

    for (const item of sortedItems) {
      if (sampleTitles.length < MAX_CLUSTER_SAMPLE_TITLES) {
        const safeTitle = sanitizeAndRedact(item.targetTitle, MAX_TITLE_CHARS);
        if (safeTitle && !seenTitleSet.has(safeTitle)) {
          seenTitleSet.add(safeTitle);
          sampleTitles.push(safeTitle);
        }
      }
      const safeBotId = normalizeOptionalId(item.botId);
      if (safeBotId && !seenBotSet.has(safeBotId)) {
        seenBotSet.add(safeBotId);
        botIds.push(safeBotId);
      }
    }

    let escalatedRuleId: string | undefined;
    if (escalatedByTag && hasOwn(escalatedByTag, reasonTag)) {
      escalatedRuleId = sanitizeOptionalSecretDrop(escalatedByTag[reasonTag], MAX_ID_CHARS);
    }

    let dismissedAt: number | undefined;
    if (dismissedAtByTag && hasOwn(dismissedAtByTag, reasonTag)) {
      const candidate = dismissedAtByTag[reasonTag];
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        dismissedAt = Math.floor(candidate);
      }
    }

    clusters.push({
      reasonTag,
      count: items.length,
      latestAt,
      sampleTitles,
      botIds,
      suggestedLayer: suggestedLayerForVetoTag(reasonTag),
      ...(escalatedRuleId !== undefined ? { escalatedRuleId } : {}),
      ...(dismissedAt !== undefined ? { dismissedAt } : {}),
    });
  }

  return clusters.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    if (a.latestAt !== b.latestAt) return b.latestAt - a.latestAt;
    return a.reasonTag.localeCompare(b.reasonTag);
  });
}

// ---------------------------------------------------------------------------
// 3. Goal Bar prompt builder
// ---------------------------------------------------------------------------

export const GOAL_LAUNCH_MODES = ['autonomous', 'interview', 'confirm'] as const;
export type GoalLaunchMode = (typeof GOAL_LAUNCH_MODES)[number];

export const POTETO_GOAL_MAX_CHARS = 4000;
export const POTETO_PREDICATE_MAX_CHARS = 400;

export interface BuildPotetoGoalPromptInput {
  goal: string;
  predicate?: string | null;
  mode: GoalLaunchMode;
}

export type BuildPotetoGoalPromptResult =
  | { ok: true; prompt: string }
  | { ok: false; reason: 'empty_goal' | 'contains_secret' | 'too_long' };

const VALID_GOAL_LAUNCH_MODES: ReadonlySet<string> = new Set<GoalLaunchMode>(GOAL_LAUNCH_MODES);

export function buildPotetoGoalPrompt(
  input: BuildPotetoGoalPromptInput,
): BuildPotetoGoalPromptResult {
  const rawGoal = typeof input?.goal === 'string' ? input.goal : '';
  const rawPredicate = typeof input?.predicate === 'string' ? input.predicate : '';

  // Scan raw inputs BEFORE control-character stripping so obfuscated secrets are caught.
  if (containsAnySecret(rawGoal) || containsAnySecret(rawPredicate)) {
    return { ok: false, reason: 'contains_secret' };
  }

  const sanitizedGoal = sanitizeMultilineUnbounded(rawGoal);
  const sanitizedPredicate = sanitizeMultilineUnbounded(rawPredicate);

  if (sanitizedGoal.length === 0) {
    return { ok: false, reason: 'empty_goal' };
  }

  // Re-scan AFTER sanitization in case stripped control characters reassembled a token.
  if (containsAnySecret(sanitizedGoal) || containsAnySecret(sanitizedPredicate)) {
    return { ok: false, reason: 'contains_secret' };
  }

  if (
    sanitizedGoal.length > POTETO_GOAL_MAX_CHARS ||
    sanitizedPredicate.length > POTETO_PREDICATE_MAX_CHARS
  ) {
    return { ok: false, reason: 'too_long' };
  }

  const fencedGoal = escapeGoalFenceTags(sanitizedGoal);
  const fencedPredicate = sanitizedPredicate ? escapeGoalFenceTags(sanitizedPredicate) : '';
  const mode: GoalLaunchMode = VALID_GOAL_LAUNCH_MODES.has(input.mode) ? input.mode : 'confirm';

  const sections: string[] = [
    '<user_goal>',
    fencedGoal,
    '</user_goal>',
  ];

  if (fencedPredicate) {
    sections.push('', '<exit_predicate>', fencedPredicate, '</exit_predicate>');
  }

  if (mode === 'autonomous') {
    sections.push(
      '',
      'Execution mode: autonomous.',
      fencedPredicate
        ? 'Verify completion against the checkable <exit_predicate> above.'
        : 'No exit predicate was supplied — state a concrete, checkable exit predicate (commands or observable assertions) before taking your first step.',
      'Follow the 4-stage narrow-PR pipeline: RED repro -> minimal fix -> independent review -> proof.',
      'Proceed without blocking on reversible local work (inspection, isolated worktree edits, tests). Pause or queue approval/veto only before irreversible external actions (push/PR, external reply, destructive changes).',
    );
  } else if (mode === 'interview') {
    sections.push(
      '',
      'Execution mode: interview.',
      'Before modifying any files or running side-effecting commands, ask 1-2 concise multiple-choice questions to resolve key ambiguities. Place the `(Recommended)` option first on each question.',
      fencedPredicate
        ? 'Keep the <exit_predicate> above in mind when proposing options.'
        : 'Also propose a concrete checkable exit predicate to confirm with the owner.',
    );
  } else {
    sections.push(
      '',
      'Execution mode: confirm.',
      'Before modifying any files or running side-effecting commands, restate the request in your own words covering: goal / exit predicate / blast radius / non-goals.',
      'Pause after the restatement and wait for explicit approval before executing.',
    );
  }

  return { ok: true, prompt: sections.join('\n') };
}

// ---------------------------------------------------------------------------
// 4. Canonical deduplicated KetchupFeedSnapshot
// ---------------------------------------------------------------------------

export type DecisionSourceKind = 'veto' | 'suggestion' | 'insight' | 'away_decision' | 'attention';
export type DecisionCategory =
  | 'irreversible_call'
  | 'permission'
  | 'veto_countdown'
  | 'suggestion'
  | 'followup';
export type DecisionRiskLevel = 'high' | 'medium' | 'low';
export type DecisionRiskReasonCode =
  | 'external_push_or_reply'
  | 'permission_approval'
  | 'worktree_auto_fix'
  | 'readonly_suggestion'
  | 'followup_decision'
  | 'insight_review';
export type DecisionRecommendationCode =
  | 'approve_execute'
  | 'run_now'
  | 'start_fix'
  | 'review_draft'
  | 'answer_decision'
  | 'open_origin';

export interface DecisionItem {
  id: string;
  dedupeKey: string;
  sourceKind: DecisionSourceKind;
  category: DecisionCategory;
  isIrreversible: boolean;
  riskLevel: DecisionRiskLevel;
  riskReasonCode: DecisionRiskReasonCode;
  botId: string;
  botName: string;
  botEmoji: string;
  botTrustBadge: BotTrustBadgeCode;
  title: string;
  summary: string;
  recommendationCode: DecisionRecommendationCode;
  evidenceLine: string;
  evidenceDetail?: string;
  linkUrl?: string;
  vetoActionId?: string;
  vetoKind?: VetoActionKind;
  vetoStatus?: 'pending' | 'ready_to_execute';
  expiresAt?: number;
  suggestionId?: string;
  suggestionKind?: string;
  insightId?: string;
  followupKey?: string;
  quickOptions?: string[];
  attentionId?: string;
  sessionKey?: string;
  cardId?: string;
  rid?: string;
  rootId?: string;
  askPrompt?: string;
  workspaceRoot?: string;
  createdAt: number;
  seen: boolean;
}

export type PredicateStageId = 'repro' | 'minimal_fix' | 'review' | 'verify';
export type PredicateStageState = 'done' | 'active' | 'pending';

export const PREDICATE_STAGE_ORDER: readonly PredicateStageId[] = [
  'repro',
  'minimal_fix',
  'review',
  'verify',
] as const;

export interface RunningPredicateItem {
  id: string;
  botId: string;
  botEmoji: string;
  title: string;
  predicateText: string;
  stages: Array<{ id: PredicateStageId; state: PredicateStageState }>;
  sessionKey?: string;
  cardId?: string;
  startedAt: number;
  source: 'acp' | 'codex' | 'work_card';
}

export interface ShippedOutcomeItem {
  id: string;
  title: string;
  summary: string;
  completedAt: number;
  botId?: string;
  botEmoji?: string;
  diffFiles?: number;
  diffAdded?: number;
  diffRemoved?: number;
  reviewerLabel?: string;
  canRollback: boolean;
  source: 'veto_executed' | 'away_delivered' | 'work_card_done' | 'ci_handoff' | 'ci_passed';
  sessionKey?: string;
  linkUrl?: string;
  vetoKind?: VetoActionKind;
  vetoActionId?: string;
  cardId?: string;
  rid?: string;
  rootId?: string;
}

export interface KetchupInsightInput {
  id: string;
  createdAt: number;
  level: 'silent_log' | 'inbox' | 'interrupt';
  kind: 'decision' | 'progress' | 'risk' | 'draft';
  title: string;
  summary: string;
  status: 'unread' | 'acknowledged' | 'dismissed' | 'acted';
  botId?: string | null;
  actionId?: string | null;
  suggestedActions?: ReadonlyArray<{
    label?: string;
    prompt?: string;
    sessionKey?: string;
    actionId?: string;
  }>;
  ref?: {
    rid?: string;
    mid?: string;
    todoId?: string;
    sessionKey?: string;
    actionId?: string;
    watchpointId?: string;
    vetoActionId?: string;
    suggestionId?: string;
    rootId?: string;
  };
  linkUrl?: string | null;
  workspaceRoot?: string | null;
}

export interface KetchupAwayEntryInput {
  id: string;
  title: string;
  sourceLabel?: string;
  detail: string;
  cardId?: string | null;
  recordKey?: string | null;
  botId?: string | null;
  sessionKey?: string | null;
  vetoActionId?: string | null;
  suggestionId?: string | null;
  quickOptions?: readonly string[];
  seen?: boolean;
  canRollback?: boolean;
  diffFiles?: number;
  diffAdded?: number;
  diffRemoved?: number;
  reviewerLabel?: string | null;
  origin?: {
    rid?: string | null;
    sourceId?: string | null;
    rootId?: string | null;
  } | null;
  updatedAt: number;
}

export interface KetchupAttentionInput {
  id: string;
  sourceKind: string;
  bucket: 'needs_you' | 'working' | 'done' | 'idle';
  severity: 'high' | 'medium' | 'info';
  title: string;
  summary: string;
  workspaceRoot?: string | null;
  provider?: string | null;
  targetView?: string;
  targetId?: string | null;
  requestId?: string | null;
  botId?: string | null;
  sessionKey?: string | null;
  cardId?: string | null;
  vetoActionId?: string | null;
  suggestionId?: string | null;
  stateStartedAt: number;
  updatedAt: number;
  manualUnread?: boolean;
  readAt?: number | null;
}

export interface KetchupRunningInput {
  id: string;
  botId?: string | null;
  botEmoji?: string | null;
  title: string;
  predicateText?: string | null;
  activeStage?: PredicateStageId | null;
  completedStages?: readonly PredicateStageId[];
  stages?: ReadonlyArray<{ id: PredicateStageId; state: PredicateStageState }>;
  sessionKey?: string | null;
  cardId?: string | null;
  startedAt: number;
  source: 'acp' | 'codex' | 'work_card';
}

export interface KetchupCompletedCardInput {
  id: string;
  title: string;
  summary?: string | null;
  completedAt: number;
  botId?: string | null;
  botEmoji?: string | null;
  evidenceJson?: string | null;
  diffFiles?: number;
  diffAdded?: number;
  diffRemoved?: number;
  reviewerLabel?: string | null;
  canRollback?: boolean;
  vetoActionId?: string | null;
  rid?: string | null;
  rootId?: string | null;
}

export type KetchupBotInput = Pick<
  BotProfileRecord,
  'id' | 'name' | 'avatarEmoji' | 'permissionMode' | 'isBuiltin'
>;

export interface BuildKetchupFeedInput {
  nowMs: number;
  bots: readonly KetchupBotInput[];
  trustStatsByBotId?: Record<string, BotTrustStats>;
  optimisticModeByBotId?: Record<string, boolean>;
  vetoActions: readonly BotVetoActionRecord[];
  suggestions: readonly BotProactiveSuggestion[];
  insights: readonly KetchupInsightInput[];
  awayNeedsDecision?: readonly KetchupAwayEntryInput[];
  awayDelivered?: readonly KetchupAwayEntryInput[];
  attentionItems?: readonly KetchupAttentionInput[];
  runningSessions?: readonly KetchupRunningInput[];
  completedCards?: readonly KetchupCompletedCardInput[];
  closedCardIds?: ReadonlySet<string>;
  deferredUntil?: ReadonlyMap<string, number>;
}

export interface KetchupFeedCounts {
  total: number;
  calls: number;
  vetos: number;
  suggestions: number;
  unseen: number;
  running: number;
  shipped: number;
}

export interface KetchupFeedSnapshot {
  decisions: DecisionItem[];
  updates: DecisionItem[];
  deferred: DecisionItem[];
  running: RunningPredicateItem[];
  shipped: ShippedOutcomeItem[];
  counts: KetchupFeedCounts;
}

export interface ExtractedEvidenceSummary {
  line: string;
  detail?: string;
  linkUrl?: string;
  reviewerLabel?: string;
  diffFiles?: number;
  diffAdded?: number;
  diffRemoved?: number;
}

const IRREVERSIBLE_VETO_KINDS: ReadonlySet<VetoActionKind> = new Set<VetoActionKind>([
  'git_push_pr',
  'external_reply',
  'rule_promotion',
]);

const PERMISSION_ATTENTION_SOURCES: ReadonlySet<string> = new Set([
  'butler_approval',
  'acp_permission',
  'hook_permission',
]);

const VALID_STAGE_STATES: ReadonlySet<string> = new Set<PredicateStageState>([
  'done',
  'active',
  'pending',
]);

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    if (!hasOwn(obj, key)) continue;
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return undefined;
}

function readIntField(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    if (!hasOwn(obj, key)) continue;
    const parsed = safeNonNegativeInt(obj[key]);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function extractReviewerLabel(obj: Record<string, unknown>): string | undefined {
  const direct = readStringField(obj, ['reviewerLabel', 'reviewerName', 'reviewerAgent']);
  if (direct) {
    return sanitizeOptionalSecretDrop(direct, 64);
  }
  if (hasOwn(obj, 'reviewer')) {
    const rev = obj.reviewer;
    if (typeof rev === 'string') {
      return sanitizeOptionalSecretDrop(rev, 64);
    }
    if (isPlainRecord(rev)) {
      const nested = readStringField(rev, [
        'reviewerName',
        'name',
        'reviewerPreset',
        'preset',
        'reviewerAgentId',
        'id',
      ]);
      if (nested) {
        return sanitizeOptionalSecretDrop(nested, 64);
      }
    }
  }
  return undefined;
}

/**
 * Safely parses structured `evidenceJson` into displayable summary fields.
 * Catches malformed JSON and redacts any secret-bearing text.
 */
export function extractEvidenceSummary(
  evidenceJson?: string | null,
): ExtractedEvidenceSummary {
  if (typeof evidenceJson !== 'string' || !evidenceJson.trim()) {
    return { line: '' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(evidenceJson);
  } catch {
    return { line: '' };
  }

  const rawHasSecret = containsAnySecret(evidenceJson);

  if (typeof parsed === 'string') {
    const line = rawHasSecret
      ? REDACTED_TEXT
      : sanitizeAndRedact(parsed, MAX_EVIDENCE_LINE_CHARS);
    return { line };
  }

  if (!isPlainRecord(parsed)) {
    return { line: rawHasSecret ? REDACTED_TEXT : '' };
  }

  const linkCandidate = readStringField(parsed, [
    'linkUrl',
    'webUrl',
    'prUrl',
    'htmlUrl',
    'url',
  ]);
  const linkUrl = pickSafeLinkUrl(linkCandidate);
  const reviewerLabel = extractReviewerLabel(parsed);

  const nestedDiff = hasOwn(parsed, 'diff') && isPlainRecord(parsed.diff) ? parsed.diff : null;
  const diffFiles =
    readIntField(parsed, ['diffFiles', 'changedFiles', 'filesChanged']) ??
    (nestedDiff ? readIntField(nestedDiff, ['files', 'changedFiles', 'diffFiles']) : undefined);
  const diffAdded =
    readIntField(parsed, ['diffAdded', 'insertions', 'additions', 'added']) ??
    (nestedDiff ? readIntField(nestedDiff, ['added', 'insertions', 'additions']) : undefined);
  const diffRemoved =
    readIntField(parsed, ['diffRemoved', 'deletions', 'removed']) ??
    (nestedDiff ? readIntField(nestedDiff, ['removed', 'deletions']) : undefined);

  const primaryLineRaw = readStringField(parsed, [
    'line',
    'summary',
    'checksSummary',
    'verdict',
    'predicate',
    'reason',
    'topic',
  ]);

  let line = '';
  if (primaryLineRaw !== undefined) {
    line = sanitizeAndRedact(primaryLineRaw, MAX_EVIDENCE_LINE_CHARS);
  } else {
    const parts: string[] = [];
    const repo = sanitizeOptionalSecretDrop(readStringField(parsed, ['repo']), 80);
    const prNumber = readIntField(parsed, ['prNumber']);
    if (repo && prNumber !== undefined) {
      parts.push(`${repo}#${prNumber}`);
    } else if (repo) {
      parts.push(repo);
    } else if (prNumber !== undefined) {
      parts.push(`PR #${prNumber}`);
    }

    const pipeline = sanitizeOptionalSecretDrop(readStringField(parsed, ['pipeline']), 48);
    const stageId = sanitizeOptionalSecretDrop(readStringField(parsed, ['stageId']), 48);
    if (pipeline && stageId) {
      parts.push(`${pipeline}:${stageId}`);
    } else if (stageId) {
      parts.push(stageId);
    }

    if (diffFiles !== undefined) {
      const delta =
        diffAdded !== undefined || diffRemoved !== undefined
          ? ` (+${diffAdded ?? 0}/-${diffRemoved ?? 0})`
          : '';
      parts.push(`${diffFiles} files${delta}`);
    }

    if (reviewerLabel) {
      parts.push(`reviewed by ${reviewerLabel}`);
    }

    if (parts.length === 0) {
      const kind = sanitizeOptionalSecretDrop(
        readStringField(parsed, ['kind', 'suggestionSource', 'source', 'fingerprint']),
        64,
      );
      if (kind) parts.push(kind);
    }

    line = parts.length > 0 ? sanitizeAndRedact(parts.join(' · '), MAX_EVIDENCE_LINE_CHARS) : '';
  }

  const rawDetail = readStringField(parsed, ['detail', 'details', 'proof', 'output', 'notes']);
  let detail: string | undefined;
  if (rawDetail !== undefined) {
    detail = sanitizeAndRedact(rawDetail, MAX_EVIDENCE_DETAIL_CHARS, true) || undefined;
  } else if (rawHasSecret) {
    detail = REDACTED_TEXT;
  }

  if (rawHasSecret && !line) {
    line = REDACTED_TEXT;
  }

  return {
    line,
    ...(detail !== undefined ? { detail } : {}),
    ...(linkUrl !== undefined ? { linkUrl } : {}),
    ...(reviewerLabel !== undefined ? { reviewerLabel } : {}),
    ...(diffFiles !== undefined ? { diffFiles } : {}),
    ...(diffAdded !== undefined ? { diffAdded } : {}),
    ...(diffRemoved !== undefined ? { diffRemoved } : {}),
  };
}

interface ParsedVetoMetadata {
  suggestionId?: string;
  sessionKey?: string;
  cardId?: string;
  rid?: string;
  rootId?: string;
  workspaceRoot?: string;
  linkUrl?: string;
}

function parseVetoMetadata(record: BotVetoActionRecord): ParsedVetoMetadata {
  const meta: ParsedVetoMetadata = {};
  const sources = [record.evidenceJson, record.payloadJson];
  for (const raw of sources) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isPlainRecord(parsed)) continue;
    meta.suggestionId ??= normalizeOptionalId(readStringField(parsed, ['suggestionId']));
    meta.sessionKey ??= ketchupSessionKey(readStringField(parsed, ['sessionKey']));
    meta.cardId ??= normalizeOptionalId(readStringField(parsed, ['cardId', 'todoId']));
    meta.rid ??= normalizeOptionalId(readStringField(parsed, ['rid']));
    meta.rootId ??= normalizeOptionalId(readStringField(parsed, ['rootId']));
    meta.workspaceRoot ??= sanitizeOptionalSecretDrop(
      readStringField(parsed, ['workspaceRoot']),
      MAX_WORKSPACE_ROOT_CHARS,
    );
    meta.linkUrl ??= pickSafeLinkUrl(
      readStringField(parsed, ['linkUrl', 'webUrl', 'prUrl', 'url']),
    );
  }
  return meta;
}

interface ResolvedBotInfo {
  botId: string;
  botName: string;
  botEmoji: string;
  botTrustBadge: BotTrustBadgeCode;
}

function createBotResolver(
  bots: readonly KetchupBotInput[],
  optimisticModeByBotId?: Record<string, boolean>,
): (rawBotId?: string | null, fallbackEmoji?: string | null) => ResolvedBotInfo {
  const botsById = new Map<string, KetchupBotInput>();
  let defaultBot: KetchupBotInput | undefined;

  for (const bot of bots) {
    if (!bot || typeof bot.id !== 'string' || !isSafeMapKey(bot.id)) continue;
    botsById.set(bot.id, bot);
    if (!defaultBot && (bot.isBuiltin || bot.id === BUILTIN_BUTLER_BOT_ID)) {
      defaultBot = bot;
    }
  }
  if (!defaultBot && bots.length > 0) {
    defaultBot = bots[0];
  }

  const resolveOptimistic = (botId: string): boolean => {
    if (!optimisticModeByBotId || !isSafeMapKey(botId) || !hasOwn(optimisticModeByBotId, botId)) {
      return false;
    }
    return optimisticModeByBotId[botId] === true;
  };

  return (rawBotId, fallbackEmoji) => {
    const requestedId = normalizeOptionalId(rawBotId);
    const matched = requestedId ? botsById.get(requestedId) : defaultBot;

    if (matched) {
      const safeName =
        sanitizeOptionalSecretDrop(matched.name, 80) || DEFAULT_BUILTIN_BUTLER_NAME;
      const safeEmoji =
        sanitizeOptionalSecretDrop(matched.avatarEmoji, 16) ||
        sanitizeOptionalSecretDrop(fallbackEmoji, 16) ||
        '🤖';
      const tier = deriveBotTrustTier(matched.permissionMode, resolveOptimistic(matched.id));
      return {
        botId: matched.id,
        botName: safeName,
        botEmoji: safeEmoji,
        botTrustBadge: trustTierToBadgeCode(tier),
      };
    }

    const fallbackId = requestedId || BUILTIN_BUTLER_BOT_ID;
    const safeEmoji =
      sanitizeOptionalSecretDrop(fallbackEmoji, 16) ||
      (fallbackId === BUILTIN_BUTLER_BOT_ID ? '🎩' : '🤖');
    const tier = deriveBotTrustTier('confirm', resolveOptimistic(fallbackId));
    return {
      botId: fallbackId,
      botName: fallbackId === BUILTIN_BUTLER_BOT_ID ? DEFAULT_BUILTIN_BUTLER_NAME : fallbackId,
      botEmoji: safeEmoji,
      botTrustBadge: trustTierToBadgeCode(tier),
    };
  };
}

function decisionBucketRank(category: DecisionCategory): number {
  switch (category) {
    case 'irreversible_call':
    case 'permission':
      return 0;
    case 'veto_countdown':
      return 1;
    case 'suggestion':
    case 'followup':
      return 2;
  }
}

function riskRank(risk: DecisionRiskLevel): number {
  switch (risk) {
    case 'high':
      return 0;
    case 'medium':
      return 1;
    case 'low':
      return 2;
  }
}

function compareDecisions(a: DecisionItem, b: DecisionItem): number {
  const bucketDiff = decisionBucketRank(a.category) - decisionBucketRank(b.category);
  if (bucketDiff !== 0) return bucketDiff;

  if (a.category === 'veto_countdown' && b.category === 'veto_countdown') {
    const aExp =
      typeof a.expiresAt === 'number' && Number.isFinite(a.expiresAt)
        ? a.expiresAt
        : Number.POSITIVE_INFINITY;
    const bExp =
      typeof b.expiresAt === 'number' && Number.isFinite(b.expiresAt)
        ? b.expiresAt
        : Number.POSITIVE_INFINITY;
    if (aExp !== bExp) return aExp - bExp;
  }

  const riskDiff = riskRank(a.riskLevel) - riskRank(b.riskLevel);
  if (riskDiff !== 0) return riskDiff;

  if (a.category !== b.category) {
    if (a.category === 'irreversible_call') return -1;
    if (b.category === 'irreversible_call') return 1;
  }

  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return a.id.localeCompare(b.id);
}

function mapSuggestionRecommendation(
  kind: BotProactiveSuggestion['kind'],
  hasAsk: boolean,
): DecisionRecommendationCode {
  switch (kind) {
    case 'review_needed':
    case 'room_followup':
      return 'review_draft';
    case 'work_blocked':
      return 'answer_decision';
    case 'ci_failed':
    case 'changes_requested':
      return hasAsk ? 'start_fix' : 'open_origin';
    case 'ready_to_close':
    case 'overdue':
    case 'unowned_worktree':
    case 'next_step':
      return 'open_origin';
  }
}

function mapSeverityToRisk(severity: 'high' | 'medium' | 'info'): DecisionRiskLevel {
  if (severity === 'high') return 'high';
  if (severity === 'medium') return 'medium';
  return 'low';
}

function buildPredicateStages(
  input: KetchupRunningInput,
): Array<{ id: PredicateStageId; state: PredicateStageState }> {
  if (Array.isArray(input.stages) && input.stages.length > 0) {
    const byId = new Map<PredicateStageId, PredicateStageState>();
    for (const stage of input.stages) {
      if (
        stage &&
        PREDICATE_STAGE_ORDER.includes(stage.id) &&
        VALID_STAGE_STATES.has(stage.state)
      ) {
        byId.set(stage.id, stage.state);
      }
    }
    return PREDICATE_STAGE_ORDER.map((id) => ({
      id,
      state: byId.get(id) ?? 'pending',
    }));
  }

  const completedSet = new Set<PredicateStageId>(input.completedStages ?? []);
  const activeIdx =
    input.activeStage && PREDICATE_STAGE_ORDER.includes(input.activeStage)
      ? PREDICATE_STAGE_ORDER.indexOf(input.activeStage)
      : completedSet.size === 0
        ? 0
        : -1;

  return PREDICATE_STAGE_ORDER.map((id, idx) => {
    if (completedSet.has(id)) {
      return { id, state: 'done' };
    }
    if (activeIdx >= 0) {
      if (idx < activeIdx) return { id, state: 'done' };
      if (idx === activeIdx) return { id, state: 'active' };
    }
    return { id, state: 'pending' };
  });
}

function sanitizeQuickOptions(raw?: readonly string[]): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const label of raw) {
    const clean = sanitizeOptionalSecretDrop(label, 80);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_QUICK_OPTIONS) break;
  }
  return out.length > 0 ? out : undefined;
}

export function closedKetchupCardIds(
  cards: readonly { id: string; done: boolean; state: { stage: string; waitState: string } }[],
): Set<string> {
  return new Set(cards.filter(c => c.done || c.state.stage === 'done' || c.state.waitState === 'canceled').map(c => c.id));
}

export function canDeferKetchupItem(item: DecisionItem): boolean {
  return !item.isIrreversible && !item.vetoActionId &&
    (item.sourceKind === 'suggestion' || item.sourceKind === 'insight' || item.sourceKind === 'away_decision');
}

export function canReplyToDecision(item: DecisionItem): boolean {
  return item.category === 'followup' && canDeferKetchupItem(item) &&
    ((item.sourceKind === 'insight' && !!item.insightId) || (item.sourceKind === 'away_decision' && !!item.followupKey));
}

export function ketchupDeferralKey(item: Pick<DecisionItem, 'id' | 'createdAt'>): string {
  return JSON.stringify([item.id, item.createdAt]);
}

/**
 * Builds the canonical deduplicated, secret-redacted `KetchupFeedSnapshot`
 * from plain structural domain slices.
 */
export function buildKetchupFeed(input: BuildKetchupFeedInput): KetchupFeedSnapshot {
  const safeNow =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) && input.nowMs >= 0
      ? Math.floor(input.nowMs)
      : 0;
  // Accepted as part of the canonical input contract for trust badge consumers.
  void input.trustStatsByBotId;

  const resolveBot = createBotResolver(input.bots ?? [], input.optimisticModeByBotId);

  const openSuggestions = (input.suggestions ?? []).filter((s) => s && s.status === 'open');
  const openSuggestionsByVetoId = new Map<string, BotProactiveSuggestion[]>();
  const openSuggestionsById = new Map<string, BotProactiveSuggestion>();
  for (const s of openSuggestions) {
    openSuggestionsById.set(s.id, s);
    if (s.vetoActionId) {
      const list = openSuggestionsByVetoId.get(s.vetoActionId);
      if (list) list.push(s);
      else openSuggestionsByVetoId.set(s.vetoActionId, [s]);
    }
  }

  let decisions: DecisionItem[] = [];
  const updates: DecisionItem[] = [];
  const deferred: DecisionItem[] = [];
  const closed = new Set(input.closedCardIds);
  for (const card of input.completedCards ?? []) closed.add(card.id);
  const seenDecisionIds = new Set<string>();
  const seenDedupeKeys = new Set<string>();
  const seenPermissionRequestIds = new Set<string>();
  const seenVetoIds = new Set<string>();
  const seenSuggestionIds = new Set<string>();
  const seenSessionKeys = new Set<string>();
  const seenCardIds = new Set<string>();
  const seenTitleKeys = new Set<string>();

  const registerDecisionKeys = (keys: {
    id: string;
    dedupeKey: string;
    vetoActionId?: string;
    suggestionId?: string;
    sessionKey?: string;
    cardId?: string;
    titleKeys?: string[];
  }): void => {
    seenDecisionIds.add(keys.id);
    seenDedupeKeys.add(keys.dedupeKey);
    if (keys.vetoActionId) seenVetoIds.add(keys.vetoActionId);
    if (keys.suggestionId) seenSuggestionIds.add(keys.suggestionId);
    if (keys.sessionKey) seenSessionKeys.add(keys.sessionKey);
    if (keys.cardId) seenCardIds.add(keys.cardId);
    if (keys.titleKeys) {
      for (const tk of keys.titleKeys) {
        if (tk) seenTitleKeys.add(tk);
      }
    }
  };

  const hasDuplicateKey = (keys: {
    id?: string;
    dedupeKey?: string;
    vetoActionId?: string;
    suggestionId?: string;
    sessionKey?: string;
    cardId?: string;
    titleKey?: string;
  }): boolean => {
    if (keys.id && seenDecisionIds.has(keys.id)) return true;
    if (keys.dedupeKey && seenDedupeKeys.has(keys.dedupeKey)) return true;
    if (keys.vetoActionId && seenVetoIds.has(keys.vetoActionId)) return true;
    if (keys.suggestionId && seenSuggestionIds.has(keys.suggestionId)) return true;
    if (keys.sessionKey && seenSessionKeys.has(keys.sessionKey)) return true;
    if (keys.cardId && seenCardIds.has(keys.cardId)) return true;
    if (!keys.cardId && !keys.sessionKey && keys.titleKey && seenTitleKeys.has(keys.titleKey)) return true;
    return false;
  };

  // 1. Live veto actions (`pending` | `ready_to_execute`) absorb matching open suggestions.
  for (const v of input.vetoActions ?? []) {
    if (!v || (v.status !== 'pending' && v.status !== 'ready_to_execute')) continue;
    if (!v.id || seenVetoIds.has(v.id)) continue;

    const meta = parseVetoMetadata(v);
    const linkedByVeto = openSuggestionsByVetoId.get(v.id) ?? [];
    const linkedByEvidence =
      meta.suggestionId && !linkedByVeto.some((s) => s.id === meta.suggestionId)
        ? openSuggestionsById.get(meta.suggestionId)
        : undefined;
    const absorbedList: BotProactiveSuggestion[] = linkedByEvidence
      ? [...linkedByVeto, linkedByEvidence]
      : linkedByVeto;
    const primarySuggestion = absorbedList[0];

    const evidence = extractEvidenceSummary(v.evidenceJson);
    const bot = resolveBot(v.botId || primarySuggestion?.botId);
    const isIrreversible = IRREVERSIBLE_VETO_KINDS.has(v.kind);

    const vetoTitle = sanitizeAndRedact(v.title, MAX_TITLE_CHARS);
    const suggestionTitle = primarySuggestion
      ? sanitizeAndRedact(primarySuggestion.title, MAX_TITLE_CHARS)
      : '';
    const title = vetoTitle || suggestionTitle || v.kind;

    const vetoSummary = sanitizeAndRedact(v.summary, MAX_SUMMARY_CHARS);
    const suggestionWhy = primarySuggestion
      ? sanitizeAndRedact(primarySuggestion.why, MAX_SUMMARY_CHARS)
      : '';
    const summary = vetoSummary || suggestionWhy;

    const evidenceLine = evidence.line || suggestionWhy || summary;
    const evidenceDetail =
      evidence.detail ??
      (suggestionWhy && suggestionWhy !== summary && suggestionWhy !== evidenceLine
        ? suggestionWhy
        : undefined);

    const linkUrl = pickSafeLinkUrl(primarySuggestion?.linkUrl, evidence.linkUrl, meta.linkUrl);
    const sessionKey = ketchupSessionKey(primarySuggestion?.ref?.sessionKey ?? meta.sessionKey);
    const cardId = normalizeOptionalId(primarySuggestion?.ref?.todoId ?? meta.cardId);
    const rid = normalizeOptionalId(primarySuggestion?.ref?.rid ?? meta.rid);
    const rootId = normalizeOptionalId(meta.rootId);
    const askPrompt = sanitizeOptionalSecretDrop(primarySuggestion?.ask, MAX_ASK_PROMPT_CHARS, true);
    const workspaceRoot = sanitizeOptionalSecretDrop(
      primarySuggestion?.workspaceRoot ?? meta.workspaceRoot,
      MAX_WORKSPACE_ROOT_CHARS,
    );
    const seen = absorbedList.some(
      (s) => typeof s.seenAt === 'number' && Number.isFinite(s.seenAt),
    );

    const id = `veto:${v.id}`;
    const dedupeKey = `veto:${v.id}`;
    const item: DecisionItem = {
      id,
      dedupeKey,
      sourceKind: 'veto',
      category: isIrreversible ? 'irreversible_call' : 'veto_countdown',
      isIrreversible,
      riskLevel: isIrreversible ? 'high' : 'low',
      riskReasonCode: isIrreversible ? 'external_push_or_reply' : 'worktree_auto_fix',
      botId: bot.botId,
      botName: bot.botName,
      botEmoji: bot.botEmoji,
      botTrustBadge: bot.botTrustBadge,
      title,
      summary,
      recommendationCode: isIrreversible ? 'approve_execute' : 'run_now',
      evidenceLine,
      ...(evidenceDetail !== undefined ? { evidenceDetail } : {}),
      ...(linkUrl !== undefined ? { linkUrl } : {}),
      vetoActionId: v.id,
      vetoKind: v.kind,
      vetoStatus: v.status,
      expiresAt: safeTimestamp(v.expiresAt, safeNow),
      ...(primarySuggestion
        ? { suggestionId: primarySuggestion.id, suggestionKind: primarySuggestion.kind }
        : meta.suggestionId
          ? { suggestionId: meta.suggestionId }
          : {}),
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      ...(rid !== undefined ? { rid } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
      ...(askPrompt !== undefined ? { askPrompt } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      createdAt: safeTimestamp(v.createdAt, safeNow),
      seen,
    };

    decisions.push(item);

    const titleKeys = [safeUnredactedTitleKey(v.title, rid)];
    for (const absorbed of absorbedList) {
      seenSuggestionIds.add(absorbed.id);
      if (absorbed.dedupeKey) seenDedupeKeys.add(absorbed.dedupeKey);
      const absorbedTitleKey = safeUnredactedTitleKey(absorbed.title, absorbed.ref?.rid);
      if (absorbedTitleKey) titleKeys.push(absorbedTitleKey);
      const absorbedSession = ketchupSessionKey(absorbed.ref?.sessionKey);
      if (absorbedSession) seenSessionKeys.add(absorbedSession);
      const absorbedCard = normalizeOptionalId(absorbed.ref?.todoId);
      if (absorbedCard) seenCardIds.add(absorbedCard);
    }

    registerDecisionKeys({
      id,
      dedupeKey,
      vetoActionId: v.id,
      suggestionId: item.suggestionId,
      sessionKey,
      cardId,
      titleKeys,
    });
  }

  // 2. Remaining open proactive suggestions.
  for (const s of openSuggestions) {
    if (!s.id || (s.ref?.todoId && closed.has(s.ref.todoId))) continue;
    const titleKey = safeUnredactedTitleKey(s.title, s.ref?.rid);
    const vetoActionId = normalizeOptionalId(s.vetoActionId);
    const id = `suggestion:${s.id}`;
    const dedupeKey = s.dedupeKey ? `suggestion:${s.dedupeKey}` : id;
    if (
      hasDuplicateKey({
        id,
        dedupeKey,
        vetoActionId,
        suggestionId: s.id,
        titleKey: s.dedupeKey ? undefined : titleKey,
      }) ||
      (s.dedupeKey ? seenDedupeKeys.has(s.dedupeKey) : false)
    ) {
      continue;
    }

    const bot = resolveBot(s.botId);
    const title = sanitizeAndRedact(s.title, MAX_TITLE_CHARS) || s.kind;
    const summary = sanitizeAndRedact(s.why, MAX_SUMMARY_CHARS);
    const isQuestion = s.kind === 'work_blocked';
    const evidenceLine = isQuestion ? '' : summary;
    const linkUrl = pickSafeLinkUrl(s.linkUrl);
    const askPrompt = sanitizeOptionalSecretDrop(s.ask, MAX_ASK_PROMPT_CHARS, true);
    const workspaceRoot = sanitizeOptionalSecretDrop(s.workspaceRoot, MAX_WORKSPACE_ROOT_CHARS);
    const sessionKey = ketchupSessionKey(s.ref?.sessionKey);
    const cardId = normalizeOptionalId(s.ref?.todoId);
    const rid = normalizeOptionalId(s.ref?.rid);

    decisions.push({
      id,
      dedupeKey,
      sourceKind: 'suggestion',
      category: isQuestion ? 'followup' : 'suggestion',
      isIrreversible: false,
      riskLevel: mapSeverityToRisk(s.severity),
      riskReasonCode: isQuestion ? 'followup_decision' : 'readonly_suggestion',
      botId: bot.botId,
      botName: bot.botName,
      botEmoji: bot.botEmoji,
      botTrustBadge: bot.botTrustBadge,
      title,
      summary,
      recommendationCode: mapSuggestionRecommendation(s.kind, askPrompt !== undefined),
      evidenceLine,
      ...(linkUrl !== undefined ? { linkUrl } : {}),
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
      suggestionId: s.id,
      suggestionKind: s.kind,
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      ...(rid !== undefined ? { rid } : {}),
      ...(askPrompt !== undefined ? { askPrompt } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      createdAt: safeTimestamp(s.createdAt, safeNow),
      seen: typeof s.seenAt === 'number' && Number.isFinite(s.seenAt),
    });

    if (s.dedupeKey) seenDedupeKeys.add(s.dedupeKey);
    registerDecisionKeys({
      id,
      dedupeKey,
      vetoActionId,
      suggestionId: s.id,
      sessionKey,
      cardId,
      titleKeys: [titleKey],
    });
  }

  // 3. Attention items needing user action (`bucket === 'needs_you'`).
  for (const a of input.attentionItems ?? []) {
    if (!a || a.bucket !== 'needs_you' || !a.id) continue;
    const isPermission = PERMISSION_ATTENTION_SOURCES.has(a.sourceKind);
    const requestId = normalizeOptionalId(a.requestId);
    const vetoActionId = normalizeOptionalId(a.vetoActionId);
    const suggestionId = normalizeOptionalId(a.suggestionId);
    const sessionKey = ketchupSessionKey(
      a.sessionKey ??
        (a.targetView === 'acp-hub' || a.targetView === 'conversation' ? a.targetId : undefined),
    );
    const cardId = normalizeOptionalId(
      a.cardId ?? (a.targetView === 'kanban' || a.sourceKind === 'work_card' ? a.targetId : undefined),
    );
    if (!isPermission && cardId && closed.has(cardId)) continue;
    const titleKey = safeUnredactedTitleKey(a.title);
    const id = `attention:${a.id}`;
    const dedupeKey = isPermission && requestId ? `permission:${requestId}` : id;

    if (isPermission) {
      // High-severity permission prompts dedupe strictly by id / requestId so a shared
      // sessionKey, cardId, or title never drops a live approval request.
      if (
        seenDecisionIds.has(id) ||
        seenDedupeKeys.has(dedupeKey) ||
        (requestId !== undefined && seenPermissionRequestIds.has(requestId))
      ) {
        continue;
      }
    } else if (
      hasDuplicateKey({
        id,
        dedupeKey,
        vetoActionId,
        suggestionId,
        sessionKey,
        cardId,
        titleKey,
      })
    ) {
      continue;
    }

    const bot = resolveBot(a.botId);
    const title = sanitizeAndRedact(a.title, MAX_TITLE_CHARS) || a.sourceKind;
    const summary = sanitizeAndRedact(a.summary, MAX_SUMMARY_CHARS);
    const providerLabel = sanitizeOptionalSecretDrop(a.provider, 48);
    const evidenceLine =
      providerLabel && summary
        ? sanitizeAndRedact(`${providerLabel} · ${summary}`, MAX_EVIDENCE_LINE_CHARS)
        : summary || providerLabel || '';
    const workspaceRoot = sanitizeOptionalSecretDrop(a.workspaceRoot, MAX_WORKSPACE_ROOT_CHARS);
    const seen =
      !a.manualUnread &&
      typeof a.readAt === 'number' &&
      Number.isFinite(a.readAt) &&
      a.readAt >= a.stateStartedAt;

    decisions.push({
      id,
      dedupeKey,
      sourceKind: 'attention',
      category: isPermission ? 'permission' : 'followup',
      isIrreversible: false,
      riskLevel: mapSeverityToRisk(a.severity),
      riskReasonCode: isPermission ? 'permission_approval' : 'followup_decision',
      botId: bot.botId,
      botName: bot.botName,
      botEmoji: bot.botEmoji,
      botTrustBadge: bot.botTrustBadge,
      title,
      summary,
      recommendationCode: isPermission ? 'approve_execute' : 'open_origin',
      evidenceLine,
      attentionId: a.id,
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      createdAt: safeTimestamp(a.updatedAt ?? a.stateStartedAt, safeNow),
      seen,
    });

    if (isPermission) {
      seenDecisionIds.add(id);
      seenDedupeKeys.add(dedupeKey);
      if (requestId) seenPermissionRequestIds.add(requestId);
    } else {
      registerDecisionKeys({
        id,
        dedupeKey,
        vetoActionId,
        suggestionId,
        sessionKey,
        cardId,
        titleKeys: [titleKey],
      });
    }
  }

  // 4. Away-digest decisions (`needsDecision`).
  for (const entry of input.awayNeedsDecision ?? []) {
    if (!entry || !entry.id) continue;
    const vetoActionId = normalizeOptionalId(entry.vetoActionId);
    const suggestionId = normalizeOptionalId(entry.suggestionId);
    const sessionKey = ketchupSessionKey(entry.sessionKey);
    const cardId = normalizeOptionalId(entry.cardId);
    const titleKey = safeUnredactedTitleKey(entry.title, entry.origin?.rid);
    const followupKey = normalizeOptionalId(entry.recordKey);
    if (!followupKey && cardId && closed.has(cardId)) continue;
    const id = `away:${entry.id}`;
    const dedupeKey = followupKey ? `followup:${followupKey}` : id;

    // Each unanswered follow-up has its own identity, even on a shared card.
    if (hasDuplicateKey({
      id, dedupeKey, vetoActionId, suggestionId,
      ...(followupKey ? {} : { sessionKey, cardId, titleKey }),
    })) {
      continue;
    }

    const bot = resolveBot(entry.botId);
    const title = sanitizeAndRedact(entry.title, MAX_TITLE_CHARS);
    if (!title) continue;
    const summary = sanitizeAndRedact(entry.detail, MAX_SUMMARY_CHARS);
    const sourceLabel = sanitizeAndRedact(entry.sourceLabel, 80);
    const evidenceLine =
      sourceLabel && summary
        ? sanitizeAndRedact(`${sourceLabel} · ${summary}`, MAX_EVIDENCE_LINE_CHARS)
        : sourceLabel || summary;
    const rid = normalizeOptionalId(entry.origin?.rid);
    const rootId = normalizeOptionalId(entry.origin?.rootId);
    const quickOptions = sanitizeQuickOptions(entry.quickOptions);

    decisions.push({
      id,
      dedupeKey,
      sourceKind: 'away_decision',
      category: 'followup',
      isIrreversible: false,
      riskLevel: 'medium',
      riskReasonCode: 'followup_decision',
      botId: bot.botId,
      botName: bot.botName,
      botEmoji: bot.botEmoji,
      botTrustBadge: bot.botTrustBadge,
      title,
      summary,
      recommendationCode: 'answer_decision',
      evidenceLine,
      ...(followupKey !== undefined ? { followupKey } : {}),
      ...(quickOptions !== undefined ? { quickOptions } : {}),
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      ...(rid !== undefined ? { rid } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
      createdAt: safeTimestamp(entry.updatedAt, safeNow),
      seen: Boolean(entry.seen),
    });

    registerDecisionKeys({
      id,
      dedupeKey,
      vetoActionId,
      suggestionId,
      sessionKey,
      cardId,
      titleKeys: [titleKey],
    });
  }

  // 5. Only outstanding insights may occupy a decision slot or suppress a newer request.
  for (const ins of input.insights ?? []) {
    if (!ins?.id || ins.level === 'silent_log' || ins.status !== 'unread') continue;

    const firstActionSession = ins.suggestedActions?.find((act) => act.sessionKey)?.sessionKey;
    const refVetoActionId = normalizeOptionalId(ins.ref?.vetoActionId);
    const refActionId = normalizeOptionalId(ins.ref?.actionId);
    const topActionId = normalizeOptionalId(ins.actionId);
    const vetoActionId = refVetoActionId ?? refActionId ?? topActionId;
    const suggestedActionMatchesVeto =
      ins.suggestedActions?.some((act) => {
        const actId = normalizeOptionalId(act?.actionId);
        return actId !== undefined && seenVetoIds.has(actId);
      }) ?? false;
    const matchesLinkedVeto =
      (refVetoActionId !== undefined && seenVetoIds.has(refVetoActionId)) ||
      (refActionId !== undefined && seenVetoIds.has(refActionId)) ||
      (topActionId !== undefined && seenVetoIds.has(topActionId)) ||
      suggestedActionMatchesVeto;
    const suggestionId = normalizeOptionalId(ins.ref?.suggestionId);
    const sessionKey = ketchupSessionKey(ins.ref?.sessionKey ?? firstActionSession);
    const cardId = normalizeOptionalId(ins.ref?.todoId);
    if (cardId && closed.has(cardId)) continue;
    const titleKey = safeUnredactedTitleKey(ins.title, ins.ref?.rid);
    const id = `insight:${ins.id}`;
    const dedupeKey = id;

    if (
      matchesLinkedVeto ||
      hasDuplicateKey({
        id,
        dedupeKey,
        vetoActionId,
        suggestionId,
        sessionKey,
        cardId,
        titleKey,
      })
    ) {
      continue;
    }

    const bot = resolveBot(ins.botId);
    const title = sanitizeAndRedact(ins.title, MAX_TITLE_CHARS);
    if (!title) continue;
    const summary = sanitizeAndRedact(ins.summary, MAX_SUMMARY_CHARS);
    const linkUrl = pickSafeLinkUrl(ins.linkUrl);
    const workspaceRoot = sanitizeOptionalSecretDrop(ins.workspaceRoot, MAX_WORKSPACE_ROOT_CHARS);
    const rid = normalizeOptionalId(ins.ref?.rid);
    const rootId = normalizeOptionalId(ins.ref?.rootId);
    const actionLabels = ins.suggestedActions
      ?.map((act) => act.label)
      .filter((label): label is string => typeof label === 'string');
    const quickOptions = sanitizeQuickOptions(actionLabels);
    const firstPrompt = ins.suggestedActions?.find(
      (act) => typeof act.prompt === 'string' && act.prompt.trim().length > 0,
    )?.prompt;
    const askPrompt = sanitizeOptionalSecretDrop(firstPrompt, MAX_ASK_PROMPT_CHARS, true);

    const isDecisionKind = ins.kind === 'decision';
    const riskLevel: DecisionRiskLevel =
      ins.level === 'interrupt' || ins.kind === 'risk'
        ? 'high'
        : ins.kind === 'decision' || ins.kind === 'draft'
          ? 'medium'
          : 'low';
    const recommendationCode: DecisionRecommendationCode = isDecisionKind
      ? 'answer_decision'
      : ins.kind === 'draft'
        ? 'review_draft'
        : 'open_origin';

    const target = isDecisionKind ? decisions : updates;
    target.push({
      id,
      dedupeKey,
      sourceKind: 'insight',
      category: isDecisionKind ? 'followup' : 'suggestion',
      isIrreversible: false,
      riskLevel,
      riskReasonCode: isDecisionKind ? 'followup_decision' : 'insight_review',
      botId: bot.botId,
      botName: bot.botName,
      botEmoji: bot.botEmoji,
      botTrustBadge: bot.botTrustBadge,
      title,
      summary,
      recommendationCode,
      evidenceLine: '',
      ...(linkUrl !== undefined ? { linkUrl } : {}),
      insightId: ins.id,
      ...(quickOptions !== undefined ? { quickOptions } : {}),
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      ...(rid !== undefined ? { rid } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
      ...(askPrompt !== undefined ? { askPrompt } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      createdAt: safeTimestamp(ins.createdAt, safeNow),
      seen: false,
    });

    if (isDecisionKind) registerDecisionKeys({
      id,
      dedupeKey,
      vetoActionId,
      suggestionId,
      sessionKey,
      cardId,
      titleKeys: [titleKey],
    });
  }

  const deferredUntil = input.deferredUntil;
  if (deferredUntil?.size) {
    decisions = decisions.filter(item => {
      if (!canDeferKetchupItem(item) || (deferredUntil.get(ketchupDeferralKey(item)) ?? 0) <= safeNow) return true;
      deferred.push(item);
      return false;
    });
  }
  decisions.sort(compareDecisions);
  updates.sort(compareDecisions);

  // 6. Running predicates (deduplicated by id, sessionKey, cardId, unredacted titleKey).
  const running: RunningPredicateItem[] = [];
  const seenRunIds = new Set<string>();
  const seenRunSessions = new Set<string>();
  const seenRunCards = new Set<string>();
  const seenRunTitles = new Set<string>();

  for (const r of input.runningSessions ?? []) {
    if (!r || !r.id) continue;
    const sessionKey = ketchupSessionKey(r.sessionKey);
    const cardId = normalizeOptionalId(r.cardId);
    const titleKey = safeUnredactedTitleKey(r.title);
    if (
      seenRunIds.has(r.id) ||
      (sessionKey && seenRunSessions.has(sessionKey)) ||
      (cardId && seenRunCards.has(cardId)) ||
      (titleKey && seenRunTitles.has(titleKey))
    ) {
      continue;
    }

    const bot = resolveBot(r.botId, r.botEmoji);
    const title = sanitizeAndRedact(r.title, MAX_TITLE_CHARS);
    if (!title) continue;
    const predicateText = sanitizeAndRedact(r.predicateText, MAX_SUMMARY_CHARS);

    running.push({
      id: r.id,
      botId: bot.botId,
      botEmoji: bot.botEmoji,
      title,
      predicateText,
      stages: buildPredicateStages(r),
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      startedAt: safeTimestamp(r.startedAt, safeNow),
      source: r.source,
    });

    seenRunIds.add(r.id);
    if (sessionKey) seenRunSessions.add(sessionKey);
    if (cardId) seenRunCards.add(cardId);
    if (titleKey) seenRunTitles.add(titleKey);
  }

  running.sort((a, b) => {
    if (a.startedAt !== b.startedAt) return b.startedAt - a.startedAt;
    return a.id.localeCompare(b.id);
  });

  // 7. Shipped outcomes (last 24h, deduplicated, newest first, capped at 12).
  const shippedCutoff = safeNow - SHIPPED_WINDOW_MS;
  const shipped: ShippedOutcomeItem[] = [];
  const seenShippedVetoIds = new Set<string>();
  const seenShippedCardIds = new Set<string>();
  const seenShippedTitleKeys = new Set<string>();
  const seenShippedIds = new Set<string>();

  // A handoff records where work went. Only a later matching check can turn it green.
  for (const s of input.suggestions ?? []) {
    if (s?.kind !== 'ci_failed' || s.status !== 'started') continue;
    const sessionKey = ketchupSessionKey(s.ref?.sessionKey);
    const passedAt = safeTimestamp(s.ref?.ciPassedAt, 0);
    const passed = passedAt > Math.max(s.ref?.ciObservedAt ?? s.createdAt, s.resolvedAt ?? 0) && passedAt <= safeNow;
    const completedAt = passed ? passedAt : safeTimestamp(s.resolvedAt, 0);
    if (completedAt < shippedCutoff || !completedAt || (!passed && (!sessionKey || seenRunSessions.has(sessionKey)))) continue;
    const id = `shipped:ci:${s.id}`;
    if (seenShippedIds.has(id) || (s.vetoActionId && seenShippedVetoIds.has(s.vetoActionId))) continue;
    const bot = resolveBot(s.botId);
    const title = sanitizeAndRedact(s.title, MAX_TITLE_CHARS);
    if (!title) continue;
    shipped.push({
      id, title, summary: '', completedAt, botId: bot.botId, botEmoji: bot.botEmoji,
      source: passed ? 'ci_passed' : 'ci_handoff', canRollback: false,
      sessionKey, linkUrl: pickSafeLinkUrl(s.linkUrl),
    });
    seenShippedIds.add(id);
    if (s.vetoActionId) seenShippedVetoIds.add(s.vetoActionId);
  }

  for (const v of input.vetoActions ?? []) {
    if (!v || v.status !== 'executed' || !v.id) continue;
    const completedAt = safeTimestamp(v.resolvedAt ?? v.updatedAt ?? v.createdAt, 0);
    if (completedAt < shippedCutoff) continue;

    const meta = parseVetoMetadata(v);
    const titleKey = safeUnredactedTitleKey(v.title);
    const id = `shipped:veto:${v.id}`;
    if (
      seenShippedIds.has(id) ||
      seenShippedVetoIds.has(v.id) ||
      (meta.cardId && seenShippedCardIds.has(meta.cardId)) ||
      (titleKey && seenShippedTitleKeys.has(titleKey))
    ) {
      continue;
    }

    const bot = resolveBot(v.botId);
    const evidence = extractEvidenceSummary(v.evidenceJson);
    const title = sanitizeAndRedact(v.title, MAX_TITLE_CHARS) || v.kind;
    const summary =
      sanitizeAndRedact(v.resolvedReason, MAX_SUMMARY_CHARS) ||
      sanitizeAndRedact(v.summary, MAX_SUMMARY_CHARS) ||
      evidence.line;

    shipped.push({
      id,
      title,
      summary,
      completedAt,
      botId: bot.botId,
      botEmoji: bot.botEmoji,
      ...(evidence.diffFiles !== undefined ? { diffFiles: evidence.diffFiles } : {}),
      ...(evidence.diffAdded !== undefined ? { diffAdded: evidence.diffAdded } : {}),
      ...(evidence.diffRemoved !== undefined ? { diffRemoved: evidence.diffRemoved } : {}),
      ...(evidence.reviewerLabel !== undefined ? { reviewerLabel: evidence.reviewerLabel } : {}),
      canRollback: !IRREVERSIBLE_VETO_KINDS.has(v.kind),
      source: 'veto_executed',
      vetoKind: v.kind,
      vetoActionId: v.id,
      ...(meta.cardId !== undefined ? { cardId: meta.cardId } : {}),
      ...(meta.rid !== undefined ? { rid: meta.rid } : {}),
      ...(meta.rootId !== undefined ? { rootId: meta.rootId } : {}),
    });

    seenShippedIds.add(id);
    seenShippedVetoIds.add(v.id);
    if (meta.cardId) seenShippedCardIds.add(meta.cardId);
    if (titleKey) seenShippedTitleKeys.add(titleKey);
  }

  for (const c of input.completedCards ?? []) {
    if (!c || !c.id) continue;
    const completedAt = safeTimestamp(c.completedAt, 0);
    if (completedAt < shippedCutoff) continue;

    const vetoActionId = normalizeOptionalId(c.vetoActionId);
    const titleKey = safeUnredactedTitleKey(c.title);
    const id = `shipped:card:${c.id}`;
    if (
      seenShippedIds.has(id) ||
      seenShippedCardIds.has(c.id) ||
      (vetoActionId && seenShippedVetoIds.has(vetoActionId)) ||
      (titleKey && seenShippedTitleKeys.has(titleKey))
    ) {
      continue;
    }

    const bot = c.botId ? resolveBot(c.botId, c.botEmoji) : undefined;
    const evidence = extractEvidenceSummary(c.evidenceJson);
    const title = sanitizeAndRedact(c.title, MAX_TITLE_CHARS);
    if (!title) continue;
    const summary = sanitizeAndRedact(c.summary, MAX_SUMMARY_CHARS) || evidence.line;
    const diffFiles = safeNonNegativeInt(c.diffFiles) ?? evidence.diffFiles;
    const diffAdded = safeNonNegativeInt(c.diffAdded) ?? evidence.diffAdded;
    const diffRemoved = safeNonNegativeInt(c.diffRemoved) ?? evidence.diffRemoved;
    const reviewerLabel =
      sanitizeOptionalSecretDrop(c.reviewerLabel, 64) ?? evidence.reviewerLabel;
    const rid = normalizeOptionalId(c.rid);
    const rootId = normalizeOptionalId(c.rootId);
    const botEmoji = bot?.botEmoji ?? sanitizeOptionalSecretDrop(c.botEmoji, 16);

    shipped.push({
      id,
      title,
      summary,
      completedAt,
      ...(bot ? { botId: bot.botId } : {}),
      ...(botEmoji !== undefined ? { botEmoji } : {}),
      ...(diffFiles !== undefined ? { diffFiles } : {}),
      ...(diffAdded !== undefined ? { diffAdded } : {}),
      ...(diffRemoved !== undefined ? { diffRemoved } : {}),
      ...(reviewerLabel !== undefined ? { reviewerLabel } : {}),
      canRollback: Boolean(c.canRollback),
      source: 'work_card_done',
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
      cardId: c.id,
      ...(rid !== undefined ? { rid } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
    });

    seenShippedIds.add(id);
    seenShippedCardIds.add(c.id);
    if (vetoActionId) seenShippedVetoIds.add(vetoActionId);
    if (titleKey) seenShippedTitleKeys.add(titleKey);
  }

  for (const e of input.awayDelivered ?? []) {
    if (!e || !e.id) continue;
    const completedAt = safeTimestamp(e.updatedAt, 0);
    if (completedAt < shippedCutoff) continue;

    const vetoActionId = normalizeOptionalId(e.vetoActionId);
    const cardId = normalizeOptionalId(e.cardId);
    const titleKey = safeUnredactedTitleKey(e.title);
    const id = `shipped:away:${e.id}`;
    if (
      seenShippedIds.has(id) ||
      (vetoActionId && seenShippedVetoIds.has(vetoActionId)) ||
      (cardId && seenShippedCardIds.has(cardId)) ||
      (titleKey && seenShippedTitleKeys.has(titleKey))
    ) {
      continue;
    }

    const bot = e.botId ? resolveBot(e.botId) : undefined;
    const title = sanitizeAndRedact(e.title, MAX_TITLE_CHARS);
    if (!title) continue;
    const summary =
      sanitizeAndRedact(e.detail, MAX_SUMMARY_CHARS) ||
      sanitizeAndRedact(e.sourceLabel, MAX_SUMMARY_CHARS);
    const diffFiles = safeNonNegativeInt(e.diffFiles);
    const diffAdded = safeNonNegativeInt(e.diffAdded);
    const diffRemoved = safeNonNegativeInt(e.diffRemoved);
    const reviewerLabel = sanitizeOptionalSecretDrop(e.reviewerLabel, 64);
    const rid = normalizeOptionalId(e.origin?.rid);
    const rootId = normalizeOptionalId(e.origin?.rootId);

    shipped.push({
      id,
      title,
      summary,
      completedAt,
      ...(bot ? { botId: bot.botId, botEmoji: bot.botEmoji } : {}),
      ...(diffFiles !== undefined ? { diffFiles } : {}),
      ...(diffAdded !== undefined ? { diffAdded } : {}),
      ...(diffRemoved !== undefined ? { diffRemoved } : {}),
      ...(reviewerLabel !== undefined ? { reviewerLabel } : {}),
      canRollback: Boolean(e.canRollback),
      source: 'away_delivered',
      ...(vetoActionId !== undefined ? { vetoActionId } : {}),
      ...(cardId !== undefined ? { cardId } : {}),
      ...(rid !== undefined ? { rid } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
    });

    seenShippedIds.add(id);
    if (vetoActionId) seenShippedVetoIds.add(vetoActionId);
    if (cardId) seenShippedCardIds.add(cardId);
    if (titleKey) seenShippedTitleKeys.add(titleKey);
  }

  shipped.sort((a, b) => {
    if (a.completedAt !== b.completedAt) return b.completedAt - a.completedAt;
    return a.id.localeCompare(b.id);
  });
  const cappedShipped = shipped.slice(0, SHIPPED_MAX_ITEMS);

  let calls = 0;
  let vetos = 0;
  let suggestionsCount = 0;
  let unseen = 0;
  for (const d of decisions) {
    if (d.category === 'irreversible_call' || d.category === 'permission' || d.category === 'followup') {
      calls += 1;
    } else if (d.category === 'veto_countdown') {
      vetos += 1;
    } else {
      suggestionsCount += 1;
    }
    if (!d.seen) unseen += 1;
  }

  return {
    decisions,
    updates,
    deferred,
    running,
    shipped: cappedShipped,
    counts: {
      total: decisions.length,
      calls,
      vetos,
      suggestions: suggestionsCount,
      unseen,
      running: running.length,
      shipped: cappedShipped.length,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Rule <-> Enforcer baseline catalog helper
// ---------------------------------------------------------------------------

export interface HarnessRuleEntry {
  id: string;
  layer: 'architecture' | 'type' | 'lint' | 'test' | 'memory';
  titleKey: string;
  enforcer: string | null;
  enforced: boolean;
}

export interface MemoryOnlyHarnessRuleEntry extends HarnessRuleEntry {
  layer: 'memory';
  enforcer: null;
  enforced: false;
  text: string;
}

export const BUILTIN_HARNESS_RULES: readonly HarnessRuleEntry[] = [
  {
    id: 'arch-dsm-boundaries',
    layer: 'architecture',
    titleKey: 'agent.harness.rules.dsmBoundaries',
    enforcer: 'scripts/check-architecture-boundaries.mjs',
    enforced: true,
  },
  {
    id: 'arch-rust-async-blocking',
    layer: 'architecture',
    titleKey: 'agent.harness.rules.rustAsyncBlocking',
    enforcer: 'scripts/check-architecture-boundaries.mjs#scanRustAsyncCommandBlocking',
    enforced: true,
  },
  {
    id: 'arch-component-line-budgets',
    layer: 'architecture',
    titleKey: 'agent.harness.rules.componentLineBudgets',
    enforcer: 'scripts/check-architecture-boundaries.mjs#scanComponentLineBudgets',
    enforced: true,
  },
  {
    id: 'arch-look-around-readonly-tools',
    layer: 'architecture',
    titleKey: 'agent.harness.rules.lookAroundReadonlyTools',
    enforcer: 'apps/web/src/agent/botLookAroundRuntime.ts#LOOK_AROUND_ALLOWED_DYNAMIC_TOOLS',
    enforced: true,
  },
  {
    id: 'type-ts-strict',
    layer: 'type',
    titleKey: 'agent.harness.rules.tsStrict',
    enforcer: 'pnpm typecheck',
    enforced: true,
  },
  {
    id: 'lint-rustfmt',
    layer: 'lint',
    titleKey: 'agent.harness.rules.rustfmt',
    enforcer: 'cargo fmt --check',
    enforced: true,
  },
  {
    id: 'test-i18n-wording',
    layer: 'test',
    titleKey: 'agent.harness.rules.i18nWording',
    enforcer: 'scripts/regressions/i18n.test.ts',
    enforced: true,
  },
  {
    id: 'test-pure-contracts',
    layer: 'test',
    titleKey: 'agent.harness.rules.pureContracts',
    enforcer: 'scripts/test-pure.ts',
    enforced: true,
  },
] as const;

function stripHtmlCommentsFromLine(
  line: string,
  inHtmlComment: boolean,
): { text: string; inHtmlComment: boolean } {
  let working = line;
  let inside = inHtmlComment;
  let out = '';

  while (working.length > 0) {
    if (inside) {
      const closeIdx = working.indexOf('-->');
      if (closeIdx < 0) {
        return { text: out, inHtmlComment: true };
      }
      working = working.slice(closeIdx + 3);
      inside = false;
      continue;
    }

    const openIdx = working.indexOf('<!--');
    if (openIdx < 0) {
      out += working;
      break;
    }

    out += working.slice(0, openIdx);
    const closeIdx = working.indexOf('-->', openIdx + 4);
    if (closeIdx < 0) {
      return { text: out, inHtmlComment: true };
    }
    out += ' ';
    working = working.slice(closeIdx + 3);
  }

  return { text: out, inHtmlComment: inside };
}

/**
 * Extracts prose-only bullet lines from a Bot's `MEMORY.md` as unenforced
 * (`layer: 'memory'`, `enforcer: null`, `enforced: false`) harness indicators.
 * Skips fenced code blocks and single/multi-line HTML comments (`<!-- ... -->`),
 * and drops lines containing single-line or cross-line split secrets.
 */
export function buildMemoryOnlyHarnessRules(
  memoryMarkdown: string,
  maxEntries = 12,
): MemoryOnlyHarnessRuleEntry[] {
  if (typeof memoryMarkdown !== 'string' || !memoryMarkdown.trim()) return [];
  const cap = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : 12;
  if (cap === 0) return [];

  interface CandidateBullet {
    raw: string;
    body: string;
    cleaned: string;
    continuations: string[];
  }

  const candidates: CandidateBullet[] = [];
  const rawLines = memoryMarkdown.split(/\r?\n/);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inHtmlComment = false;
  let lastBullet: CandidateBullet | null = null;

  for (const raw of rawLines) {
    if (inFence) {
      const trimmedFence = raw.trim();
      const closeRe = new RegExp(`^${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmedFence)) {
        inFence = false;
      }
      lastBullet = null;
      continue;
    }

    const stripped = stripHtmlCommentsFromLine(raw, inHtmlComment);
    inHtmlComment = stripped.inHtmlComment;
    const trimmed = stripped.text.trim();
    if (!trimmed) {
      lastBullet = null;
      continue;
    }

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      lastBullet = null;
      continue;
    }

    if (trimmed.startsWith('#') || trimmed.startsWith('>')) {
      lastBullet = null;
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const body = trimmed.replace(/^[-*+]\s+/, '').trim();
      if (!body) {
        lastBullet = null;
        continue;
      }
      const cleaned = sanitizeSingleLine(body, MAX_MEMORY_RULE_CHARS);
      const entry: CandidateBullet = {
        raw: trimmed,
        body,
        cleaned,
        continuations: [],
      };
      candidates.push(entry);
      lastBullet = entry;
      continue;
    }

    if (lastBullet) {
      lastBullet.continuations.push(trimmed);
    }
  }

  const poisoned = new Set<number>();
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (
      !c.cleaned ||
      containsAnySecret(c.raw) ||
      containsAnySecret(c.body) ||
      containsAnySecret(c.cleaned)
    ) {
      poisoned.add(i);
      continue;
    }
    if (c.continuations.length > 0) {
      const joinedLines = [c.body, ...c.continuations];
      if (
        containsAnySecret(joinedLines.join('')) ||
        containsAnySecret(joinedLines.join(' ')) ||
        containsAnySecret(joinedLines.join('\n'))
      ) {
        poisoned.add(i);
      }
    }
  }

  // Reject cross-line split secrets spanning 2 or 3 consecutive bullets without
  // poisoning innocent neighbors next to an already individually flagged bullet.
  for (const windowSize of [2, 3]) {
    for (let start = 0; start + windowSize <= candidates.length; start += 1) {
      let alreadyPoisoned = false;
      for (let offset = 0; offset < windowSize; offset += 1) {
        if (poisoned.has(start + offset)) {
          alreadyPoisoned = true;
          break;
        }
      }
      if (alreadyPoisoned) continue;

      const slice = candidates.slice(start, start + windowSize).map((c) => c.body);
      if (
        containsAnySecret(slice.join('')) ||
        containsAnySecret(slice.join(' ')) ||
        containsAnySecret(slice.join('\n'))
      ) {
        for (let offset = 0; offset < windowSize; offset += 1) {
          poisoned.add(start + offset);
        }
      }
    }
  }

  const entries: MemoryOnlyHarnessRuleEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < candidates.length; i += 1) {
    if (entries.length >= cap) break;
    if (poisoned.has(i)) continue;
    const cleaned = candidates[i].cleaned;
    const norm = normalizeSuggestionTitleKey(cleaned) || cleaned.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);

    entries.push({
      id: `memory-only-${entries.length + 1}`,
      layer: 'memory',
      titleKey: 'agent.harness.rules.memoryOnlyLine',
      enforcer: null,
      enforced: false,
      text: cleaned,
    });
  }

  return entries;
}
