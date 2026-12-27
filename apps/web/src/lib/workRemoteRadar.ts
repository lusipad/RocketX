import type {
  GitHubRadarRepoInput,
  GitHubWorkRadarSnapshot,
  NativeWorkCard,
  NativeWorkLink,
  NativeWorkSessionRecord,
} from '../platform/desktopCommands';
import type { Build, PullRequest, WorkItem } from '../stores/workbench';
import { workContextPathKey } from './workContext';
import {
  isInspectionItemDismissed,
  type WorkInspectionItem,
  type WorkspaceGitBrief,
} from './workCardDigest';

export type RemoteWorkProvider = 'ado' | 'github';
export type RemoteWorkKind = 'pr' | 'work_item' | 'issue' | 'ci_build';
export type RemoteWorkRelation = 'mine' | 'review_requested' | 'assigned' | 'repo_active';
export type RemoteWorkAnomaly =
  | 'ci_failed'
  | 'changes_requested'
  | 'review_needed'
  | 'overdue'
  | 'merged_ready_to_close'
  | 'closed_ready_to_close'
  | 'approved_ready_to_merge'
  | null;

export interface RemoteWorkItemCandidate {
  key: string;
  provider: RemoteWorkProvider;
  kind: RemoteWorkKind;
  externalId: string;
  number: number;
  displayRef: string;
  title: string;
  projectOrRepo: string;
  owner: string | null;
  repoName: string | null;
  state: string;
  isClosed: boolean;
  isMerged: boolean;
  isDraft: boolean;
  relation: RemoteWorkRelation;
  anomaly: RemoteWorkAnomaly;
  severity: 'high' | 'medium' | 'info';
  failedCheckNames: string[];
  ciChecks?: string[];
  ciObservedAt?: number;
  reviewerNotice: string | null;
  dueDate: string | null;
  branch: string | null;
  targetBranch: string | null;
  headSha: string | null;
  webUrl: string;
  updatedAt: number;
  workspaceRoot: string | null;
  linkedCardId: string | null;
}

export interface RemoteCardPulse {
  cardId: string;
  provider: RemoteWorkProvider;
  sourceLabel: 'ADO' | 'GitHub' | 'ADO / GitHub';
  attention: boolean;
  readyToClose: boolean;
  statusCode: NonNullable<RemoteWorkAnomaly> | 'active';
  primaryItem: RemoteWorkItemCandidate;
  allItems: RemoteWorkItemCandidate[];
}

export interface RemoteRadarSummary {
  adoConnected: boolean;
  adoError: string | null;
  githubConnected: boolean;
  githubViewerLogin: string | null;
  githubRepoCount: number;
  items: RemoteWorkItemCandidate[];
  untrackedItems: RemoteWorkItemCandidate[];
  cardPulses: Record<string, RemoteCardPulse>;
  actionableCount: number;
  fetchedAt: number | null;
  passedCiChecks?: { key: string; at: number }[];
}

export interface RemoteInspectionLabels {
  ciFailedTitle: (ref: string, title: string) => string;
  ciFailedDetail: (checksOrBranch: string) => string;
  changesRequestedTitle: (ref: string, title: string) => string;
  changesRequestedDetail: (reviewerOrRepo: string) => string;
  reviewNeededTitle: (ref: string, title: string) => string;
  reviewNeededDetail: (repo: string, hours: number) => string;
  overdueTitle: (ref: string, title: string) => string;
  overdueDetail: (dueDate: string, project: string) => string;
  mergedReadyTitle: (cardTitle: string, ref: string) => string;
  mergedReadyDetail: (projectOrRepo: string) => string;
  actionAiAnalyze: string;
  actionAiReviewDiff: string;
  actionImportWork: string;
  actionMarkDone: string;
}

const PRIMARY_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk', 'head']);

function normalizeBranch(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^refs\/heads\//i, '');
  return trimmed || null;
}

function isNonPrimaryBranch(branch: string | null): boolean {
  if (!branch) return false;
  return !PRIMARY_BRANCHES.has(branch.toLowerCase());
}

function bareAccount(raw: string): string {
  let val = raw.trim().toLowerCase();
  const bs = val.lastIndexOf('\\');
  if (bs >= 0) val = val.slice(bs + 1);
  const at = val.indexOf('@');
  if (at >= 0) val = val.slice(0, at);
  return val;
}

function matchIdentity(account: string, unique: string | undefined, display = ''): boolean {
  const q = (account ?? '').trim().toLowerCase();
  if (!q) return false;
  const u = (unique ?? '').trim();
  const d = (display ?? '').trim();
  if (u.toLowerCase() === q || d.toLowerCase() === q) return true;
  const qb = bareAccount(account ?? '');
  return Boolean(qb && ((u && bareAccount(u) === qb) || (d && bareAccount(d) === qb)));
}

const DONE_STATES = new Set([
  'resolved',
  'in review',
  '已解决',
  '评审中',
  '已修复',
  'closed',
  'done',
  'completed',
  'removed',
  '已关闭',
  '已完成',
  '已删除',
  '已移除',
  '关闭',
  '完成',
]);

function isAdoStateDone(state: string): boolean {
  return DONE_STATES.has(state.trim().toLowerCase());
}

function isoToLocalDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

function parseTimestamp(iso?: string | null, fallback = 0): number {
  if (!iso) return fallback;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : fallback;
}

function basenameOfRoot(raw: string): string {
  const clean = raw.trim().replace(/\\/gu, '/').replace(/\/+$/u, '');
  const segs = clean.split('/').filter(Boolean);
  return segs[segs.length - 1] || clean;
}

const GITHUB_URL_REPO_RE = /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/giu;
const GITHUB_EXTERNAL_ID_RE = /^github_(?:pr|issue):([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/iu;

export function extractExplicitGitHubReposFromLedger(
  cards: readonly NativeWorkCard[],
  links: readonly NativeWorkLink[],
): GitHubRadarRepoInput[] {
  const seen = new Set<string>();
  const out: GitHubRadarRepoInput[] = [];
  const push = (owner: string, repoRaw: string) => {
    const repo = repoRaw.replace(/\.git$/iu, '');
    if (!owner || !repo) return;
    const key = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ owner, repo });
  };

  for (const link of links) {
    const extMatch = GITHUB_EXTERNAL_ID_RE.exec(link.externalId.trim());
    if (extMatch) {
      push(extMatch[1], extMatch[2]);
    }
    if (link.webUrl) {
      for (const m of link.webUrl.matchAll(GITHUB_URL_REPO_RE)) {
        push(m[1], m[2]);
      }
    }
  }

  for (const card of cards) {
    if (card.done || card.state.stage === 'done') continue;
    const text = [card.title, card.note ?? '', card.state.goal ?? ''].join(' ');
    for (const m of text.matchAll(GITHUB_URL_REPO_RE)) {
      push(m[1], m[2]);
    }
  }

  return out.slice(0, 6);
}

function anomalyWeight(anomaly: RemoteWorkAnomaly): number {
  switch (anomaly) {
    case 'ci_failed':
      return 60;
    case 'changes_requested':
      return 55;
    case 'overdue':
      return 50;
    case 'review_needed':
      return 45;
    case 'merged_ready_to_close':
    case 'closed_ready_to_close':
      return 35;
    case 'approved_ready_to_merge':
      return 25;
    default:
      return 10;
  }
}

function relationWeight(relation: RemoteWorkRelation): number {
  switch (relation) {
    case 'review_requested':
      return 4;
    case 'mine':
      return 3;
    case 'assigned':
      return 3;
    default:
      return 1;
  }
}

export function buildRemoteRadarSummary(input: {
  adoConfigured: boolean;
  adoAccount: string;
  adoError: string | null;
  adoLastRefresh: number | null;
  adoWorkItems: readonly WorkItem[];
  adoPrs: readonly PullRequest[];
  adoBuilds: readonly Build[];
  githubRadar: GitHubWorkRadarSnapshot | null;
  cards: readonly NativeWorkCard[];
  links: readonly NativeWorkLink[];
  sessions: readonly NativeWorkSessionRecord[];
  gitBriefs: Record<string, WorkspaceGitBrief>;
  todayKey: string;
  now?: number;
}): RemoteRadarSummary {
  const now = input.now ?? Date.now();
  const openCards = input.cards.filter(
    (card) => !card.done && card.state.stage !== 'done' && card.state.waitState !== 'canceled',
  );

  // Map cardId -> workspace roots & current branches
  const cardRootsMap = new Map<string, string[]>();
  const cardBranchesMap = new Map<string, Set<string>>();
  for (const card of openCards) {
    const boundRoots = input.links
      .filter((l) => l.todoId === card.id && l.kind === 'kanban_card' && l.stateSnapshot === 'workspace' && l.repo)
      .map((l) => l.repo!);
    const sessionRoots = input.sessions
      .filter((s) => s.todoId === card.id && s.workspaceRoot)
      .map((s) => s.workspaceRoot);
    const roots = [...new Set([...boundRoots, ...sessionRoots])];
    cardRootsMap.set(card.id, roots);
    const branches = new Set<string>();
    for (const root of roots) {
      const brief = input.gitBriefs[workContextPathKey(root)];
      const norm = normalizeBranch(brief?.branch);
      if (norm && isNonPrimaryBranch(norm)) branches.add(norm.toLowerCase());
    }
    for (const link of input.links) {
      if (link.todoId === card.id && link.kind === 'git_branch') {
        const norm = normalizeBranch(link.externalId);
        if (norm && isNonPrimaryBranch(norm)) branches.add(norm.toLowerCase());
      }
    }
    cardBranchesMap.set(card.id, branches);
  }

  // Known local workspace roots by repo basename (for ADO repo matching)
  const allLocalRoots = new Set<string>();
  for (const brief of Object.values(input.gitBriefs)) {
    if (brief.workspaceRoot) allLocalRoots.add(brief.workspaceRoot);
  }
  for (const sess of input.sessions) {
    if (sess.workspaceRoot) allLocalRoots.add(sess.workspaceRoot);
  }

  const findWorkspaceForRepoName = (repoName: string | null): string | null => {
    if (!repoName) return null;
    const target = repoName.trim().toLowerCase();
    for (const root of allLocalRoots) {
      if (basenameOfRoot(root).toLowerCase() === target) return root;
    }
    return null;
  };

  // A new build number still belongs to the same pipeline, but a different repo does not.
  const buildSlot = (b: Build) => JSON.stringify([
    'ado',
    (b.project || '').trim().toLowerCase(),
    (b.repository || '').trim().toLowerCase(),
    (b.definition || '').trim().toLowerCase(),
    b.pullRequestId || (normalizeBranch(b.sourceBranch) || '').toLowerCase(),
  ]);
  const latestAdoBuildsMap = new Map<string, Build>();
  for (const b of input.adoBuilds) {
    const slotKey = buildSlot(b);
    const prev = latestAdoBuildsMap.get(slotKey);
    const bTs = parseTimestamp(b.finishTime || b.queueTime, 0);
    const prevTs = prev ? parseTimestamp(prev.finishTime || prev.queueTime, 0) : -1;
    if (!prev || bTs > prevTs || (bTs === prevTs && b.id > prev.id)) {
      latestAdoBuildsMap.set(slotKey, b);
    }
  }
  const latestAdoBuilds = [...latestAdoBuildsMap.values()];
  const passedCiChecks: { key: string; at: number }[] = [];
  if (input.adoConfigured && !input.adoError) {
    for (const b of latestAdoBuilds) {
      if (b.result?.toLowerCase() === 'succeeded' && b.project && b.repository && b.definition
        && (b.pullRequestId || normalizeBranch(b.sourceBranch))) {
        passedCiChecks.push({ key: buildSlot(b), at: parseTimestamp(b.finishTime, 0) });
      }
    }
  }

  const candidates: RemoteWorkItemCandidate[] = [];
  const consumedAdoBuildIds = new Set<number>();

  // 1) Normalize ADO PRs + attach failed ADO builds
  for (const pr of input.adoPrs) {
    const branch = normalizeBranch(pr.sourceBranch);
    const targetBranch = normalizeBranch(pr.targetBranch);
    const isMine = pr.rel
      ? pr.rel === 'mine' || pr.rel === 'both'
      : matchIdentity(input.adoAccount, pr.creatorUnique, pr.creator);
    const isReview = pr.rel
      ? pr.rel === 'review'
      : !isMine && pr.reviewers.some((r) => matchIdentity(input.adoAccount, r.unique, r.name));
    const myVote = pr.reviewers.find((r) => matchIdentity(input.adoAccount, r.unique, r.name))?.vote ?? 0;

    const matchingBuilds = latestAdoBuilds.filter((b) => {
      if (b.project && pr.project && b.project.toLowerCase() !== pr.project.toLowerCase()) return false;
      if (b.repository && pr.repo && b.repository.toLowerCase() !== pr.repo.toLowerCase()) return false;
      if (b.pullRequestId) return b.pullRequestId === pr.id;
      return Boolean(branch && normalizeBranch(b.sourceBranch) === branch);
    });
    for (const mb of matchingBuilds) consumedAdoBuildIds.add(mb.id);
    const failedBuilds = matchingBuilds.filter((b) => {
      const res = (b.result || '').toLowerCase();
      return res === 'failed' || res === 'partiallysucceeded';
    });

    // Exclude the PR author's own `-5` self-vote (e.g. pausing their own PR) so it does not
    // spawn a false high-priority `changes_requested` alarm.
    const rejectingReviewer = pr.reviewers.find(
      (r) => r.vote <= -5 && (!isMine || !matchIdentity(input.adoAccount, r.unique, r.name)),
    );
    const voted = pr.reviewers.filter((r) => r.vote !== 0);
    const allApproved = voted.length > 0 && voted.every((r) => r.vote >= 5);
    const createdAtMs = parseTimestamp(pr.createdDate, now);

    let anomaly: RemoteWorkAnomaly = null;
    let severity: 'high' | 'medium' | 'info' = 'info';
    if (failedBuilds.length > 0 && (isMine || isReview)) {
      anomaly = 'ci_failed';
      severity = 'high';
    } else if (isMine && rejectingReviewer) {
      anomaly = 'changes_requested';
      severity = 'high';
    } else if (isReview && myVote === 0) {
      anomaly = 'review_needed';
      severity = now - createdAtMs >= 24 * 3_600_000 ? 'high' : 'medium';
    } else if (isMine && allApproved) {
      anomaly = 'approved_ready_to_merge';
      severity = 'info';
    }

    const projectLabel = pr.project ? `${pr.project}/${pr.repo}` : pr.repo;
    const workspaceRoot = findWorkspaceForRepoName(pr.repo);
    const linkedCard = openCards.find((card) => {
      if (
        input.links.some(
          (l) =>
            l.todoId === card.id &&
            ((l.kind === 'ado_pr' && l.externalId === String(pr.id)) ||
              (l.webUrl && pr.webUrl && l.webUrl === pr.webUrl)),
        )
      ) {
        return true;
      }
      if (branch && isNonPrimaryBranch(branch) && cardBranchesMap.get(card.id)?.has(branch.toLowerCase())) {
        const roots = cardRootsMap.get(card.id) ?? [];
        if (roots.some((r) => basenameOfRoot(r).toLowerCase() === pr.repo.trim().toLowerCase())) {
          return true;
        }
      }
      return false;
    });

    candidates.push({
      key: `ado:pr:${pr.project || pr.repo}:${pr.id}`,
      provider: 'ado',
      kind: 'pr',
      externalId: String(pr.id),
      number: pr.id,
      displayRef: `!${pr.id}`,
      title: pr.title,
      projectOrRepo: projectLabel,
      owner: pr.project ?? null,
      repoName: pr.repo,
      state: 'open',
      isClosed: false,
      isMerged: false,
      isDraft: false,
      relation: isReview ? 'review_requested' : isMine ? 'mine' : 'repo_active',
      anomaly,
      severity,
      failedCheckNames: failedBuilds.map((b) => b.definition || b.buildNumber).slice(0, 3),
      ...(failedBuilds.length ? {
        ciChecks: failedBuilds.map(buildSlot),
        ciObservedAt: Math.max(...failedBuilds.map((b) => parseTimestamp(b.finishTime || b.queueTime, now))),
      } : {}),
      reviewerNotice: rejectingReviewer?.name ?? null,
      dueDate: null,
      branch,
      targetBranch,
      headSha: null,
      webUrl: pr.webUrl,
      updatedAt: createdAtMs,
      workspaceRoot,
      linkedCardId: linkedCard?.id ?? null,
    });
  }

  // 2) Normalize ADO WorkItems
  for (const wi of input.adoWorkItems) {
    const closed = isAdoStateDone(wi.state);
    const localDue = isoToLocalDate(wi.dueDate);
    const linkedCard = openCards.find(
      (card) =>
        (card.adoWorkItemId === wi.id &&
          (!card.adoProject || card.adoProject.toLowerCase() === wi.project.toLowerCase())) ||
        input.links.some(
          (l) =>
            l.todoId === card.id &&
            ((l.kind === 'ado_work_item' && l.externalId === String(wi.id)) ||
              (l.webUrl && wi.webUrl && l.webUrl === wi.webUrl)),
        ),
    );

    // Closed remote ADO items are only relevant when linked to a still-open local card
    if (closed && !linkedCard) continue;

    const changedAtMs = parseTimestamp(wi.changedDate, now);
    const isStaleBacklog = Boolean(
      wi.changedDate && !linkedCard && now - changedAtMs > 14 * 24 * 3_600_000,
    );

    let anomaly: RemoteWorkAnomaly = null;
    let severity: 'high' | 'medium' | 'info' = 'info';
    if (closed && linkedCard) {
      anomaly = 'closed_ready_to_close';
      severity = 'info';
    } else if (!closed && !isStaleBacklog && localDue && localDue < input.todayKey) {
      anomaly = 'overdue';
      severity = 'high';
    }

    candidates.push({
      key: `ado:wi:${wi.project}:${wi.id}`,
      provider: 'ado',
      kind: 'work_item',
      externalId: String(wi.id),
      number: wi.id,
      displayRef: `AB#${wi.id}`,
      title: wi.title,
      projectOrRepo: wi.project,
      owner: wi.project,
      repoName: null,
      state: wi.state,
      isClosed: closed,
      isMerged: false,
      isDraft: false,
      relation: 'assigned',
      anomaly,
      severity,
      failedCheckNames: [],
      reviewerNotice: null,
      dueDate: localDue,
      branch: null,
      targetBranch: null,
      headSha: null,
      webUrl: wi.webUrl,
      updatedAt: changedAtMs,
      workspaceRoot: findWorkspaceForRepoName(wi.project),
      linkedCardId: linkedCard?.id ?? null,
    });
  }

  // 3) Normalize standalone latest failed ADO builds requested for me or matching a local card branch
  for (const b of latestAdoBuilds) {
    if (consumedAdoBuildIds.has(b.id)) continue;
    const res = (b.result || '').toLowerCase();
    if (res !== 'failed') continue;
    const buildTs = parseTimestamp(b.finishTime || b.queueTime, now);
    if (now - buildTs > 7 * 24 * 3_600_000) continue;
    const branch = normalizeBranch(b.sourceBranch);
    const mine = input.adoAccount ? matchIdentity(input.adoAccount, b.requestedFor, b.requestedFor) : true;
    const defLower = (b.definition || '').trim().toLowerCase();
    const projectLower = (b.project || '').trim().toLowerCase();
    const repoLower = (b.repository || '').trim().toLowerCase();
    const linkedCard = openCards.find((card) => {
      if (
        input.links.some(
          (l) => l.todoId === card.id && l.kind === 'ci_build' && l.externalId === String(b.id),
        )
      ) {
        return true;
      }
      if (branch && isNonPrimaryBranch(branch) && cardBranchesMap.get(card.id)?.has(branch.toLowerCase())) {
        return true;
      }
      // Coalesce consecutive failed runs of the same CI pipeline (e.g. daily builds 261211.2 -> 261212.2)
      // onto the existing open card instead of spawning duplicate high-priority cards every day.
      if (defLower && defLower.length >= 3) {
        const titleLower = card.title.toLowerCase();
        const isCiCard =
          titleLower.includes('ci failed')
          || titleLower.includes('未通过检查')
          || titleLower.includes(defLower)
          || input.links.some((l) => l.todoId === card.id && l.kind === 'ci_build');
        if (isCiCard && titleLower.includes(defLower)) {
          const cardProj = (card.adoProject || card.state.projectKey || '').trim().toLowerCase();
          const projectMatches = !cardProj || !projectLower || cardProj === projectLower;
          const hasBoundRepo =
            (cardRootsMap.get(card.id)?.length ?? 0) > 0
            || input.links.some((l) => l.todoId === card.id && Boolean(l.repo?.trim()));
          const repoMatches =
            !repoLower
            || !hasBoundRepo
            || cardProj === repoLower
            || titleLower.includes(repoLower)
            || (cardRootsMap.get(card.id) ?? []).some((r) => basenameOfRoot(r).toLowerCase() === repoLower)
            || input.links.some((l) => l.todoId === card.id && (l.repo || '').trim().toLowerCase() === repoLower);
          if (projectMatches && repoMatches) return true;
        }
      }
      return false;
    });
    if (!mine && !linkedCard) continue;

    candidates.push({
      key: `ado:build:${b.project}:${b.id}`,
      provider: 'ado',
      kind: 'ci_build',
      externalId: String(b.id),
      number: b.id,
      displayRef: `#${b.buildNumber || b.id}`,
      title: `${b.definition} (${b.buildNumber || b.id})`,
      projectOrRepo: b.project,
      owner: b.project,
      repoName: b.repository ?? null,
      state: b.result || b.status,
      isClosed: false,
      isMerged: false,
      isDraft: false,
      relation: 'mine',
      anomaly: 'ci_failed',
      severity: 'high',
      failedCheckNames: [b.definition || b.buildNumber],
      ...(b.project && b.repository && b.definition && (b.pullRequestId || branch)
        ? { ciChecks: [buildSlot(b)], ciObservedAt: buildTs } : {}),
      reviewerNotice: null,
      dueDate: null,
      branch,
      targetBranch: null,
      headSha: null,
      webUrl: b.webUrl,
      updatedAt: parseTimestamp(b.finishTime || b.queueTime, now),
      workspaceRoot: findWorkspaceForRepoName(b.repository ?? b.project),
      linkedCardId: linkedCard?.id ?? null,
    });
  }

  // 4) Normalize GitHub PRs & Issues
  const gh = input.githubRadar;
  if (gh) {
    const viewer = gh.viewerLogin?.trim().toLowerCase() || '';
    const repoRootsMap = new Map<string, string[]>();
    for (const binding of gh.repos) {
      repoRootsMap.set(
        `${binding.owner.toLowerCase()}/${binding.repo.toLowerCase()}`,
        binding.workspaceRoots,
      );
    }

    for (const pr of gh.prs) {
      const slug = `${pr.owner}/${pr.repo}`;
      const slugLower = slug.toLowerCase();
      const repoRoots = repoRootsMap.get(slugLower) ?? [];
      const workspaceRoot = repoRoots[0] ?? findWorkspaceForRepoName(pr.repo);
      const branch = normalizeBranch(pr.headRef);
      const extKey = `github_pr:${slug}#${pr.number}`.toLowerCase();

      const linkedCard = openCards.find((card) => {
        if (
          input.links.some(
            (l) =>
              l.todoId === card.id &&
              (l.externalId.toLowerCase() === extKey ||
                (l.webUrl && pr.htmlUrl && l.webUrl.toLowerCase() === pr.htmlUrl.toLowerCase())),
          )
        ) {
          return true;
        }
        const cardText = `${card.title} ${card.note ?? ''} ${card.state.goal ?? ''}`.toLowerCase();
        if (cardText.includes(`${slugLower}#${pr.number}`) || (pr.htmlUrl && cardText.includes(pr.htmlUrl.toLowerCase()))) {
          return true;
        }
        if (branch && isNonPrimaryBranch(branch) && cardBranchesMap.get(card.id)?.has(branch.toLowerCase())) {
          const cardRoots = cardRootsMap.get(card.id) ?? [];
          if (
            repoRoots.length === 0 ||
            cardRoots.some((r) => repoRoots.some((rr) => workContextPathKey(r) === workContextPathKey(rr)))
          ) {
            return true;
          }
        }
        return false;
      });

      const isClosed = pr.state !== 'open';
      if (isClosed && !pr.merged) continue;
      if (isClosed && pr.merged && !linkedCard) continue;

      const isMine = Boolean(viewer && pr.author.toLowerCase() === viewer);
      const isReview = Boolean(
        viewer && pr.requestedReviewers.some((r) => r.toLowerCase() === viewer),
      );
      const updatedMs = parseTimestamp(pr.updatedAt || pr.createdAt, now);
      const createdMs = parseTimestamp(pr.createdAt || pr.updatedAt, now);

      let anomaly: RemoteWorkAnomaly = null;
      let severity: 'high' | 'medium' | 'info' = 'info';
      if (pr.merged && linkedCard) {
        anomaly = 'merged_ready_to_close';
        severity = 'info';
      } else if (!isClosed) {
        if (pr.ciState === 'failing' && (isMine || linkedCard || !viewer)) {
          anomaly = 'ci_failed';
          severity = 'high';
        } else if (pr.reviewState === 'changes_requested' && (isMine || linkedCard)) {
          anomaly = 'changes_requested';
          severity = 'high';
        } else if (isReview) {
          anomaly = 'review_needed';
          severity = now - createdMs >= 24 * 3_600_000 ? 'high' : 'medium';
        } else if (pr.reviewState === 'approved' && pr.ciState !== 'pending' && (isMine || linkedCard)) {
          anomaly = 'approved_ready_to_merge';
          severity = 'info';
        }
      }

      const key = `github:pr:${slug}#${pr.number}`;
      if (gh.configured && pr.headSha && pr.ciState === 'passing' && !pr.failedCheckNames.length) {
        passedCiChecks.push({ key, at: gh.fetchedAt });
      }
      candidates.push({
        key,
        provider: 'github',
        kind: 'pr',
        externalId: `github_pr:${slug}#${pr.number}`,
        number: pr.number,
        displayRef: `#${pr.number}`,
        title: pr.title,
        projectOrRepo: slug,
        owner: pr.owner,
        repoName: pr.repo,
        state: pr.merged ? 'merged' : pr.state,
        isClosed,
        isMerged: pr.merged,
        isDraft: pr.draft,
        relation: isReview ? 'review_requested' : isMine ? 'mine' : 'repo_active',
        anomaly,
        severity,
        failedCheckNames: pr.failedCheckNames,
        ...(gh.configured && pr.headSha ? { ciChecks: [key], ciObservedAt: gh.fetchedAt } : {}),
        reviewerNotice: null,
        dueDate: null,
        branch,
        targetBranch: normalizeBranch(pr.baseRef),
        headSha: pr.headSha || null,
        webUrl: pr.htmlUrl,
        updatedAt: updatedMs,
        workspaceRoot,
        linkedCardId: linkedCard?.id ?? null,
      });
    }

    for (const issue of gh.issues) {
      const slug = `${issue.owner}/${issue.repo}`;
      const slugLower = slug.toLowerCase();
      const repoRoots = repoRootsMap.get(slugLower) ?? [];
      const workspaceRoot = repoRoots[0] ?? findWorkspaceForRepoName(issue.repo);
      const extKey = `github_issue:${slug}#${issue.number}`.toLowerCase();
      const issueBranchCandidates = [`fix/issue-${issue.number}`, `issue-${issue.number}`];

      const linkedCard = openCards.find((card) => {
        if (
          input.links.some(
            (l) =>
              l.todoId === card.id &&
              (l.externalId.toLowerCase() === extKey ||
                (l.webUrl && issue.htmlUrl && l.webUrl.toLowerCase() === issue.htmlUrl.toLowerCase())),
          )
        ) {
          return true;
        }
        const cardText = `${card.title} ${card.note ?? ''} ${card.state.goal ?? ''}`.toLowerCase();
        if (
          cardText.includes(`${slugLower}#${issue.number}`) ||
          (issue.htmlUrl && cardText.includes(issue.htmlUrl.toLowerCase()))
        ) {
          return true;
        }
        const branches = cardBranchesMap.get(card.id);
        if (branches && issueBranchCandidates.some((b) => branches.has(b))) {
          return true;
        }
        return false;
      });

      const isClosed = issue.state !== 'open';
      if (isClosed && !linkedCard) continue;

      const isAssigned = Boolean(
        viewer && issue.assignees.some((a) => a.toLowerCase() === viewer),
      );
      const isMine = Boolean(viewer && issue.author.toLowerCase() === viewer);

      candidates.push({
        key: `github:issue:${slug}#${issue.number}`,
        provider: 'github',
        kind: 'issue',
        externalId: `github_issue:${slug}#${issue.number}`,
        number: issue.number,
        displayRef: `#${issue.number}`,
        title: issue.title,
        projectOrRepo: slug,
        owner: issue.owner,
        repoName: issue.repo,
        state: issue.state,
        isClosed,
        isMerged: false,
        isDraft: false,
        relation: isAssigned ? 'assigned' : isMine ? 'mine' : 'repo_active',
        anomaly: isClosed && linkedCard ? 'closed_ready_to_close' : null,
        severity: 'info',
        failedCheckNames: [],
        reviewerNotice: null,
        dueDate: null,
        branch: null,
        targetBranch: null,
        headSha: null,
        webUrl: issue.htmlUrl,
        updatedAt: parseTimestamp(issue.updatedAt || issue.createdAt, now),
        workspaceRoot,
        linkedCardId: linkedCard?.id ?? null,
      });
    }
  }

  // Sort: highest anomaly weight -> relation -> newest updatedAt
  candidates.sort(
    (a, b) =>
      anomalyWeight(b.anomaly) - anomalyWeight(a.anomaly) ||
      relationWeight(b.relation) - relationWeight(a.relation) ||
      b.updatedAt - a.updatedAt,
  );

  // Build per-card pulses
  const cardItemsMap = new Map<string, RemoteWorkItemCandidate[]>();
  for (const item of candidates) {
    if (!item.linkedCardId) continue;
    const arr = cardItemsMap.get(item.linkedCardId) ?? [];
    arr.push(item);
    cardItemsMap.set(item.linkedCardId, arr);
  }

  const cardPulses: Record<string, RemoteCardPulse> = {};
  for (const [cardId, list] of cardItemsMap.entries()) {
    const primary = list[0];
    const hasAdo = list.some((i) => i.provider === 'ado');
    const hasGh = list.some((i) => i.provider === 'github');
    const sourceLabel = hasAdo && hasGh ? 'ADO / GitHub' : hasGh ? 'GitHub' : 'ADO';
    const attention = list.some(
      (i) =>
        i.anomaly === 'ci_failed' ||
        i.anomaly === 'changes_requested' ||
        i.anomaly === 'overdue',
    );
    const readyToClose =
      !attention &&
      list.every(
        (i) =>
          i.anomaly === 'merged_ready_to_close' || i.anomaly === 'closed_ready_to_close',
      );
    cardPulses[cardId] = {
      cardId,
      provider: primary.provider,
      sourceLabel,
      attention,
      readyToClose,
      statusCode: primary.anomaly ?? 'active',
      primaryItem: primary,
      allItems: list,
    };
  }

  const untrackedItems = candidates.filter((item) => !item.linkedCardId && !item.isClosed);
  const actionableCount = untrackedItems.filter(
    (item) =>
      item.anomaly !== null ||
      item.relation === 'review_requested' ||
      item.relation === 'assigned' ||
      item.relation === 'mine',
  ).length;

  const fetchedAtCandidates = [
    input.adoLastRefresh ?? 0,
    gh?.fetchedAt ?? 0,
  ].filter((t) => t > 0);

  return {
    adoConnected: input.adoConfigured,
    adoError: input.adoError,
    githubConnected: Boolean(gh?.configured),
    githubViewerLogin: gh?.viewerLogin ?? null,
    githubRepoCount: gh?.repos.length ?? 0,
    items: candidates,
    untrackedItems,
    cardPulses,
    actionableCount,
    fetchedAt: fetchedAtCandidates.length > 0 ? Math.max(...fetchedAtCandidates) : null,
    passedCiChecks,
  };
}

export function buildRemoteInspectionItems(input: {
  summary: RemoteRadarSummary;
  cards: readonly NativeWorkCard[];
  dismissedIds: Record<string, number>;
  now?: number;
  maxItems?: number;
  labels: RemoteInspectionLabels;
}): WorkInspectionItem[] {
  const now = input.now ?? Date.now();
  const maxItems = input.maxItems ?? 3;
  const items: WorkInspectionItem[] = [];
  const cardTitleById = new Map(input.cards.map((c) => [c.id, c.title]));

  for (const cand of input.summary.items) {
    if (!cand.anomaly) continue;
    if (cand.isDraft && !cand.linkedCardId) continue;
    if (cand.relation === 'repo_active' && !cand.linkedCardId) continue;
    if (!cand.linkedCardId && now - cand.updatedAt > 14 * 24 * 3_600_000) continue;

    let item: WorkInspectionItem | null = null;
    if (cand.anomaly === 'ci_failed') {
      const checkInfo =
        cand.failedCheckNames.length > 0
          ? cand.failedCheckNames.join(', ')
          : cand.branch || cand.projectOrRepo;
      item = {
        id: `remote-ci:${cand.key}`,
        kind: 'remote_risk',
        severity: 'high',
        title: input.labels.ciFailedTitle(
          `${cand.provider === 'ado' ? 'ADO ' : ''}${cand.displayRef}`,
          cand.title,
        ),
        detail: input.labels.ciFailedDetail(checkInfo),
        actionLabel: input.labels.actionAiAnalyze,
        primaryAction: 'ai_analyze_remote',
        cardId: cand.linkedCardId ?? undefined,
        workspaceRoot: cand.workspaceRoot ?? undefined,
        remoteKey: cand.key,
      };
    } else if (cand.anomaly === 'changes_requested') {
      item = {
        id: `remote-changes:${cand.key}`,
        kind: 'remote_risk',
        severity: 'high',
        title: input.labels.changesRequestedTitle(
          `${cand.provider === 'ado' ? 'ADO ' : ''}${cand.displayRef}`,
          cand.title,
        ),
        detail: input.labels.changesRequestedDetail(cand.reviewerNotice || cand.projectOrRepo),
        actionLabel: input.labels.actionAiAnalyze,
        primaryAction: 'ai_analyze_remote',
        cardId: cand.linkedCardId ?? undefined,
        workspaceRoot: cand.workspaceRoot ?? undefined,
        remoteKey: cand.key,
      };
    } else if (cand.anomaly === 'review_needed') {
      const hours = Math.max(1, Math.floor(Math.max(0, now - cand.updatedAt) / 3_600_000));
      item = {
        id: `remote-review:${cand.key}`,
        kind: 'remote_risk',
        severity: cand.severity,
        title: input.labels.reviewNeededTitle(
          `${cand.provider === 'ado' ? 'ADO ' : ''}${cand.displayRef}`,
          cand.title,
        ),
        detail: input.labels.reviewNeededDetail(cand.projectOrRepo, hours),
        actionLabel: input.labels.actionAiReviewDiff,
        primaryAction: 'ai_analyze_remote',
        cardId: cand.linkedCardId ?? undefined,
        workspaceRoot: cand.workspaceRoot ?? undefined,
        remoteKey: cand.key,
      };
    } else if (cand.anomaly === 'overdue' && !cand.linkedCardId) {
      item = {
        id: `remote-overdue:${cand.key}`,
        kind: 'remote_risk',
        severity: 'high',
        title: input.labels.overdueTitle(cand.displayRef, cand.title),
        detail: input.labels.overdueDetail(cand.dueDate ?? '', cand.projectOrRepo),
        actionLabel: input.labels.actionImportWork,
        primaryAction: 'import_remote',
        remoteKey: cand.key,
      };
    } else if (
      (cand.anomaly === 'merged_ready_to_close' || cand.anomaly === 'closed_ready_to_close') &&
      cand.linkedCardId
    ) {
      const cardTitle = cardTitleById.get(cand.linkedCardId) || cand.title;
      item = {
        id: `remote-merged:${cand.linkedCardId}:${cand.key}`,
        kind: 'ready_to_close',
        severity: 'info',
        title: input.labels.mergedReadyTitle(cardTitle, cand.displayRef),
        detail: input.labels.mergedReadyDetail(cand.projectOrRepo),
        actionLabel: input.labels.actionMarkDone,
        primaryAction: 'mark_done',
        cardId: cand.linkedCardId,
        remoteKey: cand.key,
      };
    }

    if (item && !isInspectionItemDismissed(input.dismissedIds, item)) {
      items.push(item);
    }
    if (items.length >= maxItems) break;
  }

  return items;
}

export function formatRemoteCardPulseText(
  pulse: RemoteCardPulse | undefined,
  labels: {
    ciFailed: (ref: string, checks: string) => string;
    changesRequested: (ref: string) => string;
    reviewNeeded: (ref: string) => string;
    overdue: (ref: string, date: string) => string;
    merged: (ref: string) => string;
    closed: (ref: string) => string;
    approved: (ref: string) => string;
  },
): string | null {
  if (!pulse) return null;
  const item = pulse.primaryItem;
  const ref = `${item.provider === 'ado' ? 'ADO ' : ''}${item.displayRef}`;
  switch (pulse.statusCode) {
    case 'ci_failed':
      return labels.ciFailed(
        ref,
        item.failedCheckNames.length > 0 ? item.failedCheckNames.join(', ') : item.projectOrRepo,
      );
    case 'changes_requested':
      return labels.changesRequested(ref);
    case 'review_needed':
      return labels.reviewNeeded(ref);
    case 'overdue':
      return labels.overdue(ref, item.dueDate ?? '');
    case 'merged_ready_to_close':
      return labels.merged(ref);
    case 'closed_ready_to_close':
      return labels.closed(ref);
    case 'approved_ready_to_merge':
      return labels.approved(ref);
    default:
      return null;
  }
}
