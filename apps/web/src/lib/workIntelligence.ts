import { t } from '../i18n';
import type {
  ButlerMemoryEntry,
  NativeWorkCard,
  NativeWorkLink,
  NativeWorkSessionRecord,
} from '../platform/desktopCommands';
import type { Todo } from '../stores/todos';
import { workContextPathKey } from './workContext';
import type { WorkspaceGitBrief } from './workCardDigest';
import type {
  RemoteCardPulse,
  RemoteRadarSummary,
  RemoteWorkAnomaly,
  RemoteWorkItemCandidate,
} from './workRemoteRadar';

export type WorkBoardSurface = 'my-work' | 'triage';

export type EpisodicDecisionKind =
  | 'declined_triage'
  | 'snoozed_triage'
  | 'merged_entity'
  | 'accepted_triage'
  | 'completed_card'
  | 'paused_card'
  | 'dismissed_draft';

export interface EpisodicDecisionRecord {
  id: string;
  kind: EpisodicDecisionKind;
  targetKey: string;
  title: string;
  reason?: string | null;
  linkedCardId?: string | null;
  linkedCardTitle?: string | null;
  projectOrRepo?: string | null;
  snoozeUntil?: number | null;
  createdAt: number;
}

export interface EntityMatchResult {
  cardId: string;
  cardTitle: string;
  confidence: 'high' | 'medium';
  matchBasis:
    | 'explicit_link'
    | 'branch_match'
    | 'issue_ref'
    | 'workspace_affinity'
    | 'ai_semantic';
  reason: string;
}

export interface CardEntityFootprint {
  sessionCount: number;
  providerLabels: string[];
  prRefs: Array<{ label: string; webUrl?: string | null; state?: string }>;
  ticketRefs: Array<{ label: string; webUrl?: string | null }>;
  branch: string | null;
  completionBasis: string | null;
}

export type TriageItemSourceKind =
  | 'ado_pr'
  | 'ado_work_item'
  | 'ado_build'
  | 'github_pr'
  | 'github_issue'
  | 'local_session'
  | 'chat_todo';

export type TriageRecommendation =
  | 'merge_into_card'
  | 'review_pr'
  | 'accept_new'
  | 'ignore_resolved';

export interface TriageAIAnnotation {
  targetKey: string;
  recommendation: TriageRecommendation;
  confidence: 'high' | 'medium' | 'low';
  suggestedCardId?: string | null;
  reason: string;
  evaluatedAt: number;
}

export interface TriageInboxItem {
  key: string;
  sourceKind: TriageItemSourceKind;
  sourceBadge: string;
  displayRef: string | null;
  title: string;
  subtitle: string | null;
  projectOrRepo: string | null;
  branch: string | null;
  workspaceRoot: string | null;
  webUrl: string | null;
  severity: 'high' | 'medium' | 'info';
  anomaly: RemoteWorkAnomaly;
  updatedAt: number;
  recommendation: TriageRecommendation;
  confidence: 'high' | 'medium' | 'low';
  suggestedCardId: string | null;
  suggestedCardTitle: string | null;
  reason: string;
  remoteCandidate?: RemoteWorkItemCandidate;
  session?: NativeWorkSessionRecord;
  todo?: Todo;
}

export interface PreparedWorkBrief {
  cardId: string;
  incidentKey: string;
  anomaly: 'kickoff' | 'ci_failed' | 'changes_requested' | 'review_needed';
  sourceRef: string;
  workspaceRoot?: string | null;
  webUrl?: string | null;
  headline: string;
  rootCause: string;
  failedChecks?: string[];
  draftPlan: string[];
  executionPrompt: string;
  recalledMemoryTitles?: string[];
  createdAt: number;
  dispatchedAt?: number | null;
  autoDispatched?: boolean;
  dismissedAt?: number | null;
}

export function remoteWorkIncidentKey(cardId: string, item: RemoteWorkItemCandidate): string {
  const version = item.headSha || String(item.updatedAt || item.number);
  return `${cardId}:${item.anomaly}:${version}`;
}

export interface GitCompletionProof {
  readyForVerifying: boolean;
  code: 'pr_merged' | 'remote_closed' | 'git_tag_shipped' | 'git_commit_landed';
  ref: string;
}

const PRIMARY_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk', 'head']);
const SYSTEM_SESSION_NOISE_RE =
  /^(?:\[(?:自动化|圆桌|群巡检|Routine|System)|Ambient\b|Butler Dream\b|work-intent-|work-intel-)/iu;
const STOP_TOKENS = new Set([
  'fix',
  'feat',
  'chore',
  'docs',
  'test',
  'refactor',
  'build',
  'update',
  'add',
  'remove',
  'with',
  'from',
  'into',
  'that',
  'this',
  'work',
  'card',
  'task',
  'issue',
  'pull',
  'request',
  '修复',
  '优化',
  '调整',
  '新增',
  '更新',
  '处理',
  '检查',
  '问题',
  '工作',
  '功能',
  '支持',
]);

function normalizeBranch(raw?: string | null): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^refs\/heads\//iu, '');
  return clean || null;
}

export function isFeatureBranch(raw?: string | null): boolean {
  const norm = normalizeBranch(raw);
  if (!norm) return false;
  return !PRIMARY_BRANCHES.has(norm.toLowerCase());
}

function basenameOfPath(raw?: string | null): string {
  if (!raw) return '';
  const clean = raw.trim().replace(/\\/gu, '/').replace(/\/+$/u, '');
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function extractDomainTokens(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z][a-z0-9_-]{2,24}/gu)) {
    const tok = m[0];
    if (!STOP_TOKENS.has(tok)) out.add(tok);
  }
  for (const m of lower.matchAll(/[\p{Script=Han}]{2,8}/gu)) {
    const chunk = m[0];
    if (chunk.length <= 4) {
      if (!STOP_TOKENS.has(chunk)) out.add(chunk);
    } else {
      for (let i = 0; i <= chunk.length - 2; i += 1) {
        const bi = chunk.slice(i, i + 2);
        if (!STOP_TOKENS.has(bi)) out.add(bi);
      }
    }
  }
  return out;
}

function countSharedTokens(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const tok of a) {
    if (b.has(tok)) shared += 1;
  }
  return shared;
}

function extractExplicitNumbers(text: string): {
  adoIds: Set<number>;
  hashNumbers: Set<number>;
} {
  const adoIds = new Set<number>();
  const hashNumbers = new Set<number>();
  for (const m of text.matchAll(/\bAB#(\d+)\b/giu)) {
    adoIds.add(Number(m[1]));
  }
  for (const m of text.matchAll(/(?:^|[\s([:/#])#(\d{1,7})\b/gu)) {
    hashNumbers.add(Number(m[1]));
  }
  for (const m of text.matchAll(/\b(?:issue|pr|pull)[/-](\d{1,7})\b/giu)) {
    hashNumbers.add(Number(m[1]));
  }
  return { adoIds, hashNumbers };
}

function parseSessionSnapshotMeta(session: NativeWorkSessionRecord): {
  provider: string;
  label: string;
  preview: string;
  stepCount: number;
} {
  let provider = session.runtime === 'codex' ? 'codex' : 'acp';
  let preview = '';
  let stepCount = 0;
  try {
    const cfg = JSON.parse(session.configSnapshotJson ?? '{}') as Record<string, unknown>;
    if (typeof cfg.provider === 'string' && cfg.provider.trim()) {
      provider = cfg.provider.trim().toLowerCase();
    }
    if (typeof cfg.preview === 'string') preview = cfg.preview.trim();
    if (typeof cfg.stepCount === 'number' && Number.isFinite(cfg.stepCount)) {
      stepCount = cfg.stepCount;
    }
  } catch {
    // Ignore malformed snapshot JSON
  }
  const label =
    provider === 'claude'
      ? 'Claude Code'
      : provider === 'codex'
        ? 'Codex'
        : provider === 'antigravity'
          ? 'Antigravity'
          : provider === 'pi'
            ? 'Butler'
            : provider.toUpperCase();
  return { provider, label, preview, stepCount };
}

export function isTargetSuppressedByMemory(
  targetKey: string,
  records: readonly EpisodicDecisionRecord[],
  now = Date.now(),
): boolean {
  for (const rec of records) {
    if (rec.targetKey !== targetKey) continue;
    if (rec.kind === 'accepted_triage' || rec.kind === 'merged_entity') {
      return false;
    }
    if (rec.kind === 'declined_triage' || rec.kind === 'dismissed_draft') {
      return true;
    }
    if (rec.kind === 'snoozed_triage' && rec.snoozeUntil && rec.snoozeUntil > now) {
      return true;
    }
  }
  return false;
}

function collectOpenCardsMeta(
  cards: readonly NativeWorkCard[],
  links: readonly NativeWorkLink[],
  sessions: readonly NativeWorkSessionRecord[],
  gitBriefs: Record<string, WorkspaceGitBrief>,
) {
  const openCards = cards.filter(
    (c) => !c.done && c.state.stage !== 'done' && c.state.waitState !== 'canceled',
  );
  return openCards.map((card) => {
    const cardLinks = links.filter((l) => l.todoId === card.id);
    const cardSessions = sessions.filter((s) => s.todoId === card.id);
    const rootKeys = new Set<string>();
    const repoNames = new Set<string>();
    const nonPrimaryBranches = new Set<string>();
    const adoIds = new Set<number>();
    const prOrIssueNums = new Set<number>();

    if (card.adoWorkItemId) adoIds.add(card.adoWorkItemId);
    if (card.adoProject) repoNames.add(card.adoProject.toLowerCase());
    if (card.state.projectKey) repoNames.add(card.state.projectKey.toLowerCase());

    const cardText = `${card.title} ${card.state.goal ?? ''} ${card.note ?? ''}`;
    const cardRefs = extractExplicitNumbers(cardText);
    for (const id of cardRefs.adoIds) adoIds.add(id);
    for (const num of cardRefs.hashNumbers) prOrIssueNums.add(num);

    for (const link of cardLinks) {
      if (link.kind === 'kanban_card' && link.stateSnapshot === 'workspace' && link.repo) {
        const rk = workContextPathKey(link.repo);
        if (rk) rootKeys.add(rk);
        const base = basenameOfPath(link.repo).toLowerCase();
        if (base) repoNames.add(base);
      }
      if (link.kind === 'git_branch' && isFeatureBranch(link.externalId)) {
        nonPrimaryBranches.add(normalizeBranch(link.externalId)!.toLowerCase());
      }
      if (link.kind === 'ado_work_item') {
        const n = Number(link.externalId);
        if (Number.isFinite(n)) adoIds.add(n);
      }
      if (link.kind === 'ado_pr') {
        const n = Number(link.externalId);
        if (Number.isFinite(n)) prOrIssueNums.add(n);
      }
      const ghMatch = /^github_(?:pr|issue):[^#]+#(\d+)$/iu.exec(link.externalId);
      if (ghMatch) {
        prOrIssueNums.add(Number(ghMatch[1]));
      }
      if (link.repo) {
        repoNames.add(basenameOfPath(link.repo).toLowerCase());
      }
    }

    for (const sess of cardSessions) {
      if (sess.workspaceRoot) {
        const rk = workContextPathKey(sess.workspaceRoot);
        if (rk) rootKeys.add(rk);
        const base = basenameOfPath(sess.workspaceRoot).toLowerCase();
        if (base) repoNames.add(base);
      }
      const sRefs = extractExplicitNumbers(sess.title || '');
      for (const id of sRefs.adoIds) adoIds.add(id);
      for (const num of sRefs.hashNumbers) prOrIssueNums.add(num);
    }

    for (const rk of rootKeys) {
      const brief = gitBriefs[rk];
      if (brief && isFeatureBranch(brief.branch)) {
        nonPrimaryBranches.add(normalizeBranch(brief.branch)!.toLowerCase());
      }
    }

    const tokens = extractDomainTokens(`${card.title} ${card.state.goal ?? ''}`);

    return {
      card,
      rootKeys,
      repoNames,
      nonPrimaryBranches,
      adoIds,
      prOrIssueNums,
      tokens,
    };
  });
}

/**
 * Deterministic entity resolution for an unbound local/Butler session against committed cards.
 * - High confidence: explicit AB#id / #PR / non-primary feature branch uniquely owned by 1 open card.
 * - Medium confidence: unique open card in the same workspace with >= 2 shared domain keywords.
 */
export function resolveDeterministicSessionEntityMatch(input: {
  session: NativeWorkSessionRecord;
  cards: readonly NativeWorkCard[];
  links: readonly NativeWorkLink[];
  sessions: readonly NativeWorkSessionRecord[];
  gitBriefs: Record<string, WorkspaceGitBrief>;
}): EntityMatchResult | null {
  const { session } = input;
  if (session.todoId) return null;
  const title = (session.title || '').trim();
  if (SYSTEM_SESSION_NOISE_RE.test(title)) return null;

  const meta = parseSessionSnapshotMeta(session);
  const combinedText = `${title} ${meta.preview}`;
  const refs = extractExplicitNumbers(combinedText);
  const sessRootKey = workContextPathKey(session.workspaceRoot);
  const sessBrief = sessRootKey ? input.gitBriefs[sessRootKey] : undefined;
  const sessFeatureBranch =
    sessBrief && isFeatureBranch(sessBrief.branch)
      ? normalizeBranch(sessBrief.branch)!.toLowerCase()
      : null;

  const openMetas = collectOpenCardsMeta(
    input.cards,
    input.links,
    input.sessions,
    input.gitBriefs,
  );
  if (openMetas.length === 0) return null;

  // 1) Explicit ADO AB#id match
  for (const id of refs.adoIds) {
    const matched = openMetas.filter((m) => m.adoIds.has(id));
    if (matched.length === 1) {
      return {
        cardId: matched[0].card.id,
        cardTitle: matched[0].card.title,
        confidence: 'high',
        matchBasis: 'issue_ref',
        reason: t('agent.workPanel.triage.sameTicket', { ref: `AB#${id}` }),
      };
    }
  }

  // 2) Explicit #number match within same workspace/repo
  if (sessRootKey && refs.hashNumbers.size > 0) {
    for (const num of refs.hashNumbers) {
      const matched = openMetas.filter(
        (m) => m.rootKeys.has(sessRootKey) && m.prOrIssueNums.has(num),
      );
      if (matched.length === 1) {
        return {
          cardId: matched[0].card.id,
          cardTitle: matched[0].card.title,
          confidence: 'high',
          matchBasis: 'issue_ref',
          reason: t('agent.workPanel.triage.sameRepoRef', { ref: `#${num}` }),
        };
      }
    }
  }

  // 3) Same non-primary feature branch in the same workspace, uniquely owned by 1 open card.
  // Only a live running session is guaranteed to share the workspace's currently checked-out branch;
  // idle historical sessions without explicit ticket/PR refs go to Triage as medium-confidence suggestions.
  const sessTokens = extractDomainTokens(combinedText);
  if (sessRootKey && sessFeatureBranch && session.runtimeStatus === 'running') {
    const branchOwners = openMetas.filter(
      (m) => m.rootKeys.has(sessRootKey) && m.nonPrimaryBranches.has(sessFeatureBranch),
    );
    if (branchOwners.length === 1) {
      const owner = branchOwners[0];
      const branchTokenHits = countSharedTokens(
        sessTokens,
        extractDomainTokens(`${owner.card.title} ${owner.card.state.goal ?? ''} ${sessFeatureBranch}`),
      );
      if (branchTokenHits >= 1) {
        return {
          cardId: owner.card.id,
          cardTitle: owner.card.title,
          confidence: 'high',
          matchBasis: 'branch_match',
          reason: t('agent.workPanel.triage.sameBranch', { branch: sessBrief?.branch || sessFeatureBranch }),
        };
      }
    }
  }

  // 4) Medium confidence: same workspace + strong keyword overlap -> suggest in Triage (do NOT auto-merge!)
  if (sessRootKey && sessTokens.size > 0) {
    const sameRepo = openMetas
      .filter((m) => m.rootKeys.has(sessRootKey))
      .map((m) => ({ meta: m, shared: countSharedTokens(sessTokens, m.tokens) }))
      .filter((entry) => entry.shared >= 2)
      .sort((a, b) => b.shared - a.shared);
    if (sameRepo.length > 0) {
      return {
        cardId: sameRepo[0].meta.card.id,
        cardTitle: sameRepo[0].meta.card.title,
        confidence: 'medium',
        matchBasis: 'workspace_affinity',
        reason: t('agent.workPanel.triage.similarSession'),
      };
    }
  }

  return null;
}

/**
 * Deterministic entity resolution for a remote ADO/GitHub item against committed cards.
 */
export function resolveDeterministicRemoteEntityMatch(input: {
  candidate: RemoteWorkItemCandidate;
  cards: readonly NativeWorkCard[];
  links: readonly NativeWorkLink[];
  sessions: readonly NativeWorkSessionRecord[];
  gitBriefs: Record<string, WorkspaceGitBrief>;
}): EntityMatchResult | null {
  const { candidate } = input;
  if (candidate.linkedCardId) {
    const card = input.cards.find((c) => c.id === candidate.linkedCardId);
    if (card) {
      return {
        cardId: card.id,
        cardTitle: card.title,
        confidence: 'high',
        matchBasis: 'explicit_link',
        reason: t('agent.workPanel.triage.linked', { ref: candidate.displayRef }),
      };
    }
  }

  const openMetas = collectOpenCardsMeta(
    input.cards,
    input.links,
    input.sessions,
    input.gitBriefs,
  );
  if (openMetas.length === 0) return null;

  const candRootKey = workContextPathKey(candidate.workspaceRoot ?? '');
  const candRepoLower = (candidate.repoName || basenameOfPath(candidate.projectOrRepo)).toLowerCase();
  const candBranch = isFeatureBranch(candidate.branch)
    ? normalizeBranch(candidate.branch)!.toLowerCase()
    : null;
  const candRefs = extractExplicitNumbers(`${candidate.title} ${candidate.branch ?? ''}`);

  // 1) Explicit ticket/PR cross-reference
  if (candidate.provider === 'ado' && candidate.kind === 'work_item') {
    const matched = openMetas.filter((m) => m.adoIds.has(candidate.number));
    if (matched.length === 1) {
      return {
        cardId: matched[0].card.id,
        cardTitle: matched[0].card.title,
        confidence: 'high',
        matchBasis: 'issue_ref',
        reason: t('agent.workPanel.triage.sameTicket', { ref: `AB#${candidate.number}` }),
      };
    }
  }
  for (const adoId of candRefs.adoIds) {
    const matched = openMetas.filter((m) => m.adoIds.has(adoId));
    if (matched.length === 1) {
      return {
        cardId: matched[0].card.id,
        cardTitle: matched[0].card.title,
        confidence: 'high',
        matchBasis: 'issue_ref',
        reason: t('agent.workPanel.triage.linkedTicket', { ref: candidate.displayRef, id: adoId }),
      };
    }
  }

  // 2) Same non-primary branch in matching repo
  if (candBranch) {
    const branchOwners = openMetas.filter(
      (m) =>
        m.nonPrimaryBranches.has(candBranch) &&
        ((candRootKey && m.rootKeys.has(candRootKey)) ||
          (candRepoLower && m.repoNames.has(candRepoLower))),
    );
    if (branchOwners.length === 1) {
      return {
        cardId: branchOwners[0].card.id,
        cardTitle: branchOwners[0].card.title,
        confidence: 'high',
        matchBasis: 'branch_match',
        reason: t('agent.workPanel.triage.sameBranch', { branch: candidate.branch || candBranch }),
      };
    }
  }

  // 3) Medium confidence: same repo + strong domain keyword overlap
  const candTokens = extractDomainTokens(candidate.title);
  if (candTokens.size > 0) {
    const scored = openMetas
      .filter(
        (m) =>
          (candRootKey && m.rootKeys.has(candRootKey)) ||
          (candRepoLower && m.repoNames.has(candRepoLower)),
      )
      .map((m) => ({ meta: m, shared: countSharedTokens(candTokens, m.tokens) }))
      .filter((entry) => entry.shared >= 2)
      .sort((a, b) => b.shared - a.shared);
    if (scored.length > 0) {
      return {
        cardId: scored[0].meta.card.id,
        cardTitle: scored[0].meta.card.title,
        confidence: 'medium',
        matchBasis: 'workspace_affinity',
        reason: t('agent.workPanel.triage.similarItem'),
      };
    }
  }

  return null;
}

/**
 * Checks whether an unlinked remote item or committed card already has deterministic completion
 * proof in recent Git commits / release tags or remote PR merge state.
 */
export function detectCardGitCompletionProof(input: {
  card: NativeWorkCard;
  links: readonly NativeWorkLink[];
  pulse?: RemoteCardPulse;
  gitBrief?: WorkspaceGitBrief | null;
}): GitCompletionProof | null {
  const { card, links, pulse, gitBrief } = input;

  if (pulse?.readyToClose) {
    const mergedPr = pulse.allItems.find((i) => i.kind === 'pr' && i.isMerged);
    if (mergedPr) {
      return {
        readyForVerifying: true,
        code: 'pr_merged',
        ref: `${mergedPr.projectOrRepo} ${mergedPr.displayRef}`,
      };
    }
    const closedItem = pulse.allItems.find((i) => i.isClosed);
    if (closedItem) {
      return {
        readyForVerifying: true,
        code: 'remote_closed',
        ref: `${closedItem.projectOrRepo} ${closedItem.displayRef}`,
      };
    }
  }

  const commits = gitBrief?.recentCommits ?? [];
  if (commits.length === 0) return null;

  const targetRefs: string[] = [];
  if (card.adoWorkItemId) targetRefs.push(`ab#${card.adoWorkItemId}`);
  for (const link of links) {
    if (link.todoId !== card.id) continue;
    if (link.kind === 'ado_work_item') targetRefs.push(`ab#${link.externalId}`);
    if (link.kind === 'ado_pr') targetRefs.push(`!${link.externalId}`, `#${link.externalId}`);
    const ghMatch = /^github_(?:pr|issue):[^#]+#(\d+)$/iu.exec(link.externalId);
    if (ghMatch) targetRefs.push(`#${ghMatch[1]}`);
  }
  const explicitFromCard = extractExplicitNumbers(`${card.title} ${card.state.goal ?? ''}`);
  for (const id of explicitFromCard.adoIds) targetRefs.push(`ab#${id}`);
  for (const num of explicitFromCard.hashNumbers) targetRefs.push(`#${num}`);

  if (targetRefs.length === 0) return null;

  let newestReleaseTag: string | null = null;
  for (const line of commits) {
    const tagMatch = /\btag:\s*(v[0-9]+\.[0-9]+[^\s,)]*)/iu.exec(line);
    if (tagMatch && !newestReleaseTag) {
      newestReleaseTag = tagMatch[1];
    }
    const lower = line.toLowerCase();
    const hitRef = targetRefs.find((ref) => {
      const escaped = ref.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?:^|[\\s([:])${escaped}\\b`, 'iu').test(lower);
    });
    if (hitRef) {
      if (newestReleaseTag) {
        return {
          readyForVerifying: true,
          code: 'git_tag_shipped',
          ref: `${newestReleaseTag} (${hitRef.toUpperCase()})`,
        };
      }
      return {
        readyForVerifying: true,
        code: 'git_commit_landed',
        ref: hitRef.toUpperCase(),
      };
    }
  }

  return null;
}

function checkRemoteItemShippedInGit(
  candidate: RemoteWorkItemCandidate,
  gitBriefs: Record<string, WorkspaceGitBrief>,
): string | null {
  const rootKey = workContextPathKey(candidate.workspaceRoot ?? '');
  const brief = rootKey ? gitBriefs[rootKey] : undefined;
  const commits = brief?.recentCommits ?? [];
  if (commits.length === 0) return null;

  const refNeedle =
    candidate.provider === 'ado' && candidate.kind === 'work_item'
      ? `ab#${candidate.number}`
      : `#${candidate.number}`;
  const escaped = refNeedle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const refRe = new RegExp(`(?:^|[\\s([:])${escaped}\\b`, 'iu');

  let newestTag: string | null = null;
  for (const line of commits) {
    const tagMatch = /\btag:\s*(v[0-9]+\.[0-9]+[^\s,)]*)/iu.exec(line);
    if (tagMatch && !newestTag) newestTag = tagMatch[1];
    if (refRe.test(line)) {
      return newestTag
        ? t('agent.workPanel.triage.tagged', { ref: candidate.displayRef, tag: newestTag })
        : t('agent.workPanel.triage.mentioned', { ref: candidate.displayRef });
    }
  }
  return null;
}

/**
 * Builds the unified Cross-Source Entity Footprint for a committed Work Card on `我的工作`.
 */
export function buildCardEntityFootprint(input: {
  card: NativeWorkCard;
  cardSessions: readonly NativeWorkSessionRecord[];
  cardLinks: readonly NativeWorkLink[];
  remotePulse?: RemoteCardPulse;
  gitBrief?: WorkspaceGitBrief | null;
  completionNote?: string | null;
}): CardEntityFootprint {
  const providerLabels: string[] = [];
  const seenProviders = new Set<string>();
  for (const s of input.cardSessions) {
    const meta = parseSessionSnapshotMeta(s);
    if (!seenProviders.has(meta.label)) {
      seenProviders.add(meta.label);
      providerLabels.push(meta.label);
    }
  }

  const prRefs: Array<{ label: string; webUrl?: string | null; state?: string }> = [];
  const seenPrs = new Set<string>();
  const ticketRefs: Array<{ label: string; webUrl?: string | null }> = [];
  const seenTickets = new Set<string>();

  if (input.remotePulse) {
    for (const item of input.remotePulse.allItems) {
      if (item.kind === 'pr') {
        const label = item.provider === 'ado' ? `ADO ${item.displayRef}` : `PR ${item.displayRef}`;
        if (!seenPrs.has(label)) {
          seenPrs.add(label);
          prRefs.push({ label, webUrl: item.webUrl, state: item.state });
        }
      } else if (item.kind === 'work_item' || item.kind === 'issue') {
        const label = item.displayRef;
        if (!seenTickets.has(label)) {
          seenTickets.add(label);
          ticketRefs.push({ label, webUrl: item.webUrl });
        }
      }
    }
  }

  for (const link of input.cardLinks) {
    if (link.kind === 'ado_pr') {
      const label = `ADO !${link.externalId}`;
      if (!seenPrs.has(label)) {
        seenPrs.add(label);
        prRefs.push({ label, webUrl: link.webUrl, state: link.stateSnapshot ?? undefined });
      }
    } else if (link.kind === 'ado_work_item') {
      const label = `AB#${link.externalId}`;
      if (!seenTickets.has(label)) {
        seenTickets.add(label);
        ticketRefs.push({ label, webUrl: link.webUrl });
      }
    } else if (link.kind === 'kanban_card') {
      const ghPr = /^github_pr:[^#]+#(\d+)$/iu.exec(link.externalId);
      if (ghPr) {
        const label = `PR #${ghPr[1]}`;
        if (!seenPrs.has(label)) {
          seenPrs.add(label);
          prRefs.push({ label, webUrl: link.webUrl });
        }
      }
      const ghIssue = /^github_issue:[^#]+#(\d+)$/iu.exec(link.externalId);
      if (ghIssue) {
        const label = `#${ghIssue[1]}`;
        if (!seenTickets.has(label)) {
          seenTickets.add(label);
          ticketRefs.push({ label, webUrl: link.webUrl });
        }
      }
    }
  }

  const branchCandidate =
    input.remotePulse?.primaryItem.branch ||
    input.gitBrief?.branch ||
    input.cardLinks.find((l) => l.kind === 'git_branch')?.externalId ||
    null;

  return {
    sessionCount: input.cardSessions.length,
    providerLabels,
    prRefs: prRefs.slice(0, 3),
    ticketRefs: ticketRefs.slice(0, 3),
    branch: normalizeBranch(branchCandidate),
    completionBasis: input.completionNote ?? null,
  };
}

function recommendationSortRank(rec: TriageRecommendation): number {
  switch (rec) {
    case 'merge_into_card':
      return 0;
    case 'review_pr':
      return 1;
    case 'accept_new':
      return 2;
    case 'ignore_resolved':
      return 3;
  }
}

function severitySortRank(sev: 'high' | 'medium' | 'info'): number {
  if (sev === 'high') return 0;
  if (sev === 'medium') return 1;
  return 2;
}

/**
 * Builds the unified `待分拣 Triage` Inbox queue from ALL unbound / external signals:
 * 1) Unlinked remote ADO WorkItems / PRs / failed builds & GitHub PRs / Issues
 * 2) Unbound meaningful local Codex / Claude / Butler sessions (last 14 days)
 * 3) Unlinked chat commitments / Todos without a Work Card
 */
export const MUTED_TRIAGE_SCOPE_TAG = 'work-triage-muted-scope';

export function extractMutedTriageScopesFromMemories(
  memories: readonly ButlerMemoryEntry[] | undefined,
  now = Date.now(),
): Map<string, string> {
  const out = new Map<string, string>();
  if (!memories) return out;
  for (const m of memories) {
    if (!m.enabled || m.supersededBy || (m.expiresAt != null && m.expiresAt <= now)) continue;
    if (!m.tags.includes(MUTED_TRIAGE_SCOPE_TAG)) continue;
    for (const tag of m.tags) {
      if (tag.startsWith('scope:') && tag.length > 6) {
        out.set(tag.slice(6).toLowerCase(), m.title);
      }
    }
  }
  return out;
}

export function buildTriageInboxItems(input: {
  remoteSummary: RemoteRadarSummary;
  cards: readonly NativeWorkCard[];
  links: readonly NativeWorkLink[];
  sessions: readonly NativeWorkSessionRecord[];
  todos: readonly Todo[];
  gitBriefs: Record<string, WorkspaceGitBrief>;
  episodicMemory: readonly EpisodicDecisionRecord[];
  aiAnnotations: Record<string, TriageAIAnnotation>;
  longTermMemories?: readonly ButlerMemoryEntry[];
  accountScope?: string;
  now?: number;
}): TriageInboxItem[] {
  const now = input.now ?? Date.now();
  const cardById = new Map(input.cards.map((c) => [c.id, c]));
  const mutedScopes = extractMutedTriageScopesFromMemories(input.longTermMemories, now);
  const items: TriageInboxItem[] = [];

  // 1) Unlinked Remote ADO / GitHub Items
  for (const cand of input.remoteSummary.untrackedItems) {
    const key = `remote:${cand.key}`;
    if (isTargetSuppressedByMemory(key, input.episodicMemory, now)) continue;

    const ai = input.aiAnnotations[key];
    const shippedReason = checkRemoteItemShippedInGit(cand, input.gitBriefs);
    const mutedRuleTitle =
      cand.relation !== 'review_requested' && cand.anomaly !== 'ci_failed' && cand.anomaly !== 'changes_requested'
        ? mutedScopes.get((cand.projectOrRepo || '').trim().toLowerCase()) ??
          (cand.owner ? mutedScopes.get(cand.owner.trim().toLowerCase()) : undefined)
        : undefined;
    const detMatch = resolveDeterministicRemoteEntityMatch({
      candidate: cand,
      cards: input.cards,
      links: input.links,
      sessions: input.sessions,
      gitBriefs: input.gitBriefs,
    });

    let recommendation: TriageRecommendation = 'accept_new';
    let confidence: 'high' | 'medium' | 'low' = 'medium';
    let suggestedCardId: string | null = null;
    let suggestedCardTitle: string | null = null;
    let reason = '';

    if (shippedReason) {
      recommendation = 'ignore_resolved';
      confidence = 'high';
      reason = shippedReason;
    } else if (mutedRuleTitle && !detMatch) {
      recommendation = 'ignore_resolved';
      confidence = 'high';
      reason = t('agent.workPanel.triage.muted', { scope: cand.projectOrRepo });
    } else if (ai) {
      recommendation = ai.recommendation;
      confidence = ai.confidence;
      if (ai.suggestedCardId && cardById.has(ai.suggestedCardId)) {
        const target = cardById.get(ai.suggestedCardId)!;
        if (!target.done && target.state.stage !== 'done') {
          suggestedCardId = target.id;
          suggestedCardTitle = target.title;
        }
      }
      if (recommendation === 'merge_into_card' && !suggestedCardId) {
        recommendation = cand.relation === 'review_requested' ? 'review_pr' : 'accept_new';
      }
      reason = ai.reason || (cand.anomaly === 'ci_failed' ? t('agent.workPanel.triage.checkFailed') : '');
    } else if (detMatch) {
      recommendation = 'merge_into_card';
      confidence = detMatch.confidence;
      suggestedCardId = detMatch.cardId;
      suggestedCardTitle = detMatch.cardTitle;
      reason = detMatch.reason;
    } else if (cand.relation === 'review_requested') {
      recommendation = 'review_pr';
      confidence = 'high';
      reason = t('agent.workPanel.triage.review');
    } else if (cand.anomaly === 'ci_failed') {
      recommendation = 'accept_new';
      confidence = 'high';
      reason = t('agent.workPanel.triage.checkFailed');
    } else if (cand.anomaly === 'changes_requested') {
      recommendation = 'accept_new';
      confidence = 'high';
      reason = t('agent.workPanel.triage.changesRequested');
    } else if (cand.anomaly === 'overdue') {
      recommendation = 'accept_new';
      confidence = 'high';
      reason = t('agent.workPanel.triage.overdue', { date: cand.dueDate ?? '' });
    } else {
      recommendation = 'accept_new';
      confidence = 'medium';
      reason = cand.relation === 'assigned'
        ? t('agent.workPanel.triage.assigned')
        : cand.relation === 'mine'
          ? t('agent.workPanel.triage.mine')
          : t('agent.workPanel.triage.repoActivity');
    }

    const sourceKind: TriageItemSourceKind =
      cand.provider === 'ado'
        ? cand.kind === 'pr'
          ? 'ado_pr'
          : cand.kind === 'ci_build'
            ? 'ado_build'
            : 'ado_work_item'
        : cand.kind === 'pr'
          ? 'github_pr'
          : 'github_issue';

    items.push({
      key,
      sourceKind,
      sourceBadge: cand.provider === 'ado' ? 'ADO' : 'GitHub',
      displayRef: cand.displayRef,
      title: cand.title,
      subtitle:
        cand.failedCheckNames.length > 0
          ? cand.failedCheckNames.join(', ')
          : cand.reviewerNotice
            ? t('agent.workPanel.triage.reviewer', { name: cand.reviewerNotice })
            : null,
      projectOrRepo: cand.projectOrRepo,
      branch: cand.branch,
      workspaceRoot: cand.workspaceRoot,
      webUrl: cand.webUrl,
      severity: recommendation === 'ignore_resolved' ? 'info' : cand.severity,
      anomaly: cand.anomaly,
      updatedAt: cand.updatedAt,
      recommendation,
      confidence,
      suggestedCardId,
      suggestedCardTitle,
      reason,
      remoteCandidate: cand,
    });
  }

  // 2) Unbound Local / Butler Sessions (recent 14 days, non-noise)
  const FOURTEEN_DAYS_MS = 14 * 24 * 3_600_000;
  for (const sess of input.sessions) {
    if (sess.todoId) continue;
    if (input.accountScope && sess.accountScope && sess.accountScope !== input.accountScope) {
      continue;
    }
    if (now - (sess.updatedAt || sess.createdAt || 0) > FOURTEEN_DAYS_MS) continue;
    const title = (sess.title || '').trim();
    if (!title || SYSTEM_SESSION_NOISE_RE.test(title)) continue;

    const key = `session:${sess.id}`;
    if (isTargetSuppressedByMemory(key, input.episodicMemory, now)) continue;

    const meta = parseSessionSnapshotMeta(sess);
    const ai = input.aiAnnotations[key];
    const detMatch = resolveDeterministicSessionEntityMatch({
      session: sess,
      cards: input.cards,
      links: input.links,
      sessions: input.sessions,
      gitBriefs: input.gitBriefs,
    });

    let recommendation: TriageRecommendation = 'accept_new';
    let confidence: 'high' | 'medium' | 'low' = 'medium';
    let suggestedCardId: string | null = null;
    let suggestedCardTitle: string | null = null;
    let reason = t('agent.workPanel.triage.unlinkedSession', { name: meta.label });

    if (ai) {
      recommendation = ai.recommendation;
      confidence = ai.confidence;
      if (ai.suggestedCardId && cardById.has(ai.suggestedCardId)) {
        const target = cardById.get(ai.suggestedCardId)!;
        if (!target.done && target.state.stage !== 'done') {
          suggestedCardId = target.id;
          suggestedCardTitle = target.title;
        }
      }
      if (recommendation === 'merge_into_card' && !suggestedCardId) {
        recommendation = 'accept_new';
      }
      reason = ai.reason || reason;
    } else if (detMatch) {
      recommendation = 'merge_into_card';
      confidence = detMatch.confidence;
      suggestedCardId = detMatch.cardId;
      suggestedCardTitle = detMatch.cardTitle;
      reason = detMatch.reason;
    } else if (sess.runtimeStatus === 'running') {
      recommendation = 'accept_new';
      confidence = 'high';
      reason = t('agent.workPanel.triage.runningSession', { name: meta.label });
    }

    const sessRootKey = workContextPathKey(sess.workspaceRoot);
    const sessBrief = sessRootKey ? input.gitBriefs[sessRootKey] : undefined;

    items.push({
      key,
      sourceKind: 'local_session',
      sourceBadge: meta.label,
      displayRef: null,
      title,
      subtitle: meta.preview && meta.preview !== title ? meta.preview : null,
      projectOrRepo: basenameOfPath(sess.workspaceRoot) || null,
      branch: normalizeBranch(sessBrief?.branch),
      workspaceRoot: sess.workspaceRoot || null,
      webUrl: null,
      severity: sess.runtimeStatus === 'running' ? 'medium' : 'info',
      anomaly: null,
      updatedAt: sess.updatedAt || sess.createdAt,
      recommendation,
      confidence,
      suggestedCardId,
      suggestedCardTitle,
      reason,
      session: sess,
    });
  }

  // 3) Unlinked Chat Commitments / Todos (without an existing Work Card)
  for (const todo of input.todos) {
    if (todo.done) continue;
    if (cardById.has(todo.id)) continue;
    const excerpt = (todo.excerpt || '').trim();
    if (!excerpt) continue;

    const key = `todo:${todo.id}`;
    if (isTargetSuppressedByMemory(key, input.episodicMemory, now)) continue;

    const ai = input.aiAnnotations[key];
    let recommendation: TriageRecommendation = 'accept_new';
    let confidence: 'high' | 'medium' | 'low' = 'medium';
    let suggestedCardId: string | null = null;
    let suggestedCardTitle: string | null = null;
    let reason = todo.roomName
      ? t('agent.workPanel.triage.roomTodo', { room: todo.roomName })
      : t('agent.workPanel.triage.chatTodo');

    if (ai) {
      recommendation = ai.recommendation;
      confidence = ai.confidence;
      if (ai.suggestedCardId && cardById.has(ai.suggestedCardId)) {
        const target = cardById.get(ai.suggestedCardId)!;
        if (!target.done && target.state.stage !== 'done') {
          suggestedCardId = target.id;
          suggestedCardTitle = target.title;
        }
      }
      if (recommendation === 'merge_into_card' && !suggestedCardId) {
        recommendation = 'accept_new';
      }
      reason = ai.reason || reason;
    }

    items.push({
      key,
      sourceKind: 'chat_todo',
      sourceBadge: t('agent.kanban.sourceMessage'),
      displayRef: todo.due ? t('agent.workPanel.triage.due', { date: todo.due }) : null,
      title: excerpt.slice(0, 120),
      subtitle: todo.author ? `@${todo.author}` : null,
      projectOrRepo: todo.roomName || null,
      branch: null,
      workspaceRoot: null,
      webUrl: null,
      severity: todo.due ? 'medium' : 'info',
      anomaly: null,
      updatedAt: todo.createdAt,
      recommendation,
      confidence,
      suggestedCardId,
      suggestedCardTitle,
      reason,
      todo,
    });
  }

  items.sort(
    (a, b) =>
      recommendationSortRank(a.recommendation) - recommendationSortRank(b.recommendation) ||
      severitySortRank(a.severity) - severitySortRank(b.severity) ||
      b.updatedAt - a.updatedAt,
  );

  return items;
}

export function computeWorkIntelligenceFingerprint(input: {
  openCards: ReadonlyArray<{ id: string; title: string; stage: string }>;
  inboundKeys: readonly string[];
  recentCommitHeads: readonly string[];
  memoryCount: number;
}): string {
  const cardsSig = input.openCards
    .slice(0, 20)
    .map((c) => `${c.id}:${c.stage}:${c.title.slice(0, 24)}`)
    .join('|');
  const inSig = [...input.inboundKeys].sort().slice(0, 30).join('|');
  const gitSig = [...input.recentCommitHeads].sort().join('|');
  return `${cardsSig}::${inSig}::${gitSig}::m${input.memoryCount}`;
}

export interface ParsedIntelligenceDecision {
  key: string;
  recommendation: TriageRecommendation;
  confidence: 'high' | 'medium' | 'low';
  suggestedCardId: string | null;
  reason: string;
}

export interface ParsedIntelligenceOutput {
  decisions: ParsedIntelligenceDecision[];
  shippedCardProofs: Array<{ cardId: string; basis: string }>;
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const body = fenced ? fenced[1].trim() : trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseWorkIntelligenceModelOutput(raw: string): ParsedIntelligenceOutput | null {
  const obj = extractFirstJsonObject(raw);
  if (!obj) return null;

  const decisions: ParsedIntelligenceDecision[] = [];
  if (Array.isArray(obj.decisions)) {
    for (const item of obj.decisions) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const key = typeof rec.key === 'string' ? rec.key.trim() : '';
      if (!key) continue;
      const rawRec = typeof rec.recommendation === 'string' ? rec.recommendation.trim() : '';
      const recommendation: TriageRecommendation =
        rawRec === 'merge_into_card' ||
        rawRec === 'review_pr' ||
        rawRec === 'ignore_resolved' ||
        rawRec === 'accept_new'
          ? rawRec
          : 'accept_new';
      const rawConf = typeof rec.confidence === 'string' ? rec.confidence.trim() : '';
      const confidence: 'high' | 'medium' | 'low' =
        rawConf === 'high' || rawConf === 'medium' || rawConf === 'low' ? rawConf : 'medium';
      const suggestedCardId =
        typeof rec.suggestedCardId === 'string' && rec.suggestedCardId.trim()
          ? rec.suggestedCardId.trim()
          : null;
      const reason =
        typeof rec.reason === 'string' && rec.reason.trim()
          ? rec.reason.trim().slice(0, 120)
          : '';
      decisions.push({ key, recommendation, confidence, suggestedCardId, reason });
    }
  }

  const shippedCardProofs: Array<{ cardId: string; basis: string }> = [];
  if (Array.isArray(obj.shippedCards)) {
    for (const entry of obj.shippedCards) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const cardId = typeof rec.cardId === 'string' ? rec.cardId.trim() : '';
      const basis = typeof rec.basis === 'string' ? rec.basis.trim().slice(0, 120) : '';
      if (cardId && basis) {
        shippedCardProofs.push({ cardId, basis });
      }
    }
  }

  return { decisions, shippedCardProofs };
}

export function parsePreparedWorkBriefOutput(raw: string): {
  headline: string;
  rootCause: string;
  draftPlan: string[];
  executionPrompt?: string;
} | null {
  const obj = extractFirstJsonObject(raw);
  if (!obj) return null;
  const headline = typeof obj.headline === 'string' ? obj.headline.trim().slice(0, 120) : '';
  const rootCause = typeof obj.rootCause === 'string' ? obj.rootCause.trim().slice(0, 280) : '';
  const draftPlan = Array.isArray(obj.draftPlan)
    ? obj.draftPlan
        .filter((step): step is string => typeof step === 'string' && Boolean(step.trim()))
        .map((step) => step.trim().slice(0, 160))
        .slice(0, 4)
    : [];
  const executionPrompt =
    typeof obj.executionPrompt === 'string' && obj.executionPrompt.trim()
      ? obj.executionPrompt.trim().slice(0, 4_000)
      : undefined;
  if (!headline && !rootCause) return null;
  return {
    headline: headline || rootCause.slice(0, 80),
    rootCause: rootCause || headline,
    draftPlan,
    executionPrompt,
  };
}
