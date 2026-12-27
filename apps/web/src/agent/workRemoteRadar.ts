import { t } from '../i18n';
import { loadWorkbenchConfig } from '../lib/ado';
import {
  directGetBuild,
  directGetWorkItem,
  directGetWorkItemCommentsPage,
} from '../lib/adoDirect';
import { handoffToButlerTask } from '../lib/butlerTaskHandoff';
import { isTauriRuntime } from '../lib/http';
import { buildPrChecksFixPrompt } from '../lib/prChecksFixPrompt';
import {
  buildRemoteRadarSummary,
  extractExplicitGitHubReposFromLedger,
  type RemoteRadarSummary,
  type RemoteWorkItemCandidate,
} from '../lib/workRemoteRadar';
import {
  butlerGithubGetIssueDetail,
  butlerGithubGetPrDiff,
  butlerGithubGetPrFailedChecks,
  butlerGithubWorkRadar,
  type GitHubIssueDetail,
  type GitHubPrDiffResult,
  type GitHubPrFailedChecksResult,
  type GitHubRadarRepoInput,
  type GitHubWorkRadarSnapshot,
  type NativeWorkCard,
} from '../platform/desktopCommands';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { todayKey } from '../stores/todos';
import { useWorkbench } from '../stores/workbench';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';
import { readProactiveChecks } from '../stores/proactiveChecks';
import { createWorkAccountGuard } from './workAccountGuard';

export const REMOTE_RADAR_THROTTLE_MS = 120_000;

export interface WorkRemoteRadarDrivers {
  isDesktop: () => boolean;
  refreshAdo: () => Promise<void>;
  fetchGithubRadar: (input: {
    workspaceRoots: string[];
    explicitRepos: GitHubRadarRepoInput[];
  }) => Promise<GitHubWorkRadarSnapshot>;
  fetchGithubPrFailedChecks: (input: {
    owner: string;
    repo: string;
    number: number;
  }) => Promise<GitHubPrFailedChecksResult>;
  fetchGithubPrDiff: (input: {
    owner: string;
    repo: string;
    number: number;
  }) => Promise<GitHubPrDiffResult>;
  fetchGithubIssueDetail: (input: {
    owner: string;
    repo: string;
    number: number;
    commentLimit?: number;
  }) => Promise<GitHubIssueDetail>;
  handoffToButler: (prompt: string, title: string) => Promise<unknown>;
}

const DEFAULT_DRIVERS: WorkRemoteRadarDrivers = {
  isDesktop: isTauriRuntime,
  refreshAdo: () => useWorkbench.getState().refresh(),
  fetchGithubRadar: (input) => butlerGithubWorkRadar(input),
  fetchGithubPrFailedChecks: butlerGithubGetPrFailedChecks,
  fetchGithubPrDiff: butlerGithubGetPrDiff,
  fetchGithubIssueDetail: butlerGithubGetIssueDetail,
  handoffToButler: (prompt, title) => handoffToButlerTask(prompt, title),
};

let customDrivers: Partial<WorkRemoteRadarDrivers> | null = null;
const lastRemotePolledAtByScope = new Map<string, number>();

export function setWorkRemoteRadarDriversForTests(
  drivers: Partial<WorkRemoteRadarDrivers> | null,
): void {
  customDrivers = drivers;
}

export function resetWorkRemoteRadarForTests(): void {
  lastRemotePolledAtByScope.clear();
  customDrivers = null;
}

export function getWorkRemoteRadarDrivers(): WorkRemoteRadarDrivers {
  return customDrivers ? { ...DEFAULT_DRIVERS, ...customDrivers } : DEFAULT_DRIVERS;
}

function getDrivers(): WorkRemoteRadarDrivers {
  return getWorkRemoteRadarDrivers();
}

function collectKnownWorkspaceRoots(accountScope: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: string | null) => {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed === '~') return;
    const norm = trimmed.replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push(trimmed);
  };

  const ledger = useWorkLedger.getState();
  for (const sess of ledger.sessions) {
    if (sess.accountScope && sess.accountScope !== accountScope) continue;
    push(sess.workspaceRoot);
  }
  for (const link of ledger.links) {
    if (link.kind === 'kanban_card' && link.stateSnapshot === 'workspace') {
      push(link.repo);
    }
  }
  const codex = useCodexWorkspace.getState();
  push(codex.workspaceRoot);
  for (const root of codex.workspaceRoots) {
    push(root);
  }
  return out.slice(0, 8);
}

export function readCurrentRemoteRadarSummary(): RemoteRadarSummary {
  const wb = useWorkbench.getState();
  const ledger = useWorkLedger.getState();
  const panelView = useWorkPanelView.getState();
  return buildRemoteRadarSummary({
    adoConfigured: Boolean(wb.config?.adoBase),
    adoAccount: wb.config?.account ?? '',
    adoError: wb.error,
    adoLastRefresh: wb.lastRefresh,
    adoWorkItems: wb.workItems,
    adoPrs: wb.prs,
    adoBuilds: wb.builds,
    githubRadar: panelView.githubRadar,
    cards: ledger.cards,
    links: ledger.links,
    sessions: ledger.sessions,
    gitBriefs: panelView.gitBriefs,
    todayKey: todayKey(),
  });
}

export async function pollRemoteWorkSources(
  accountScope = resolveButlerAccountScope(),
  force = false,
): Promise<void> {
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return;
  const now = Date.now();
  const lastAt = lastRemotePolledAtByScope.get(guard.scope) ?? 0;
  // Explicit refreshes always run; background zero-token radar (pure GitHub/ADO REST APIs,
  // zero LLM cost) follows `proactive.radar` and `radarIntervalMinutes` directly.
  const proactive = readProactiveChecks(guard.scope);
  if (!force && !proactive.radar) return;
  const throttleMs = Math.max(REMOTE_RADAR_THROTTLE_MS, proactive.radarIntervalMinutes * 60_000);
  if (!force && now - lastAt < throttleMs) {
    return;
  }
  lastRemotePolledAtByScope.set(guard.scope, now);

  const drivers = getDrivers();
  const wbConfig = useWorkbench.getState().config;
  const ledger = useWorkLedger.getState();
  const workspaceRoots = collectKnownWorkspaceRoots(guard.scope);
  const explicitRepos = extractExplicitGitHubReposFromLedger(ledger.cards, ledger.links);

  const adoTask = wbConfig?.adoBase
    ? drivers.refreshAdo().catch(() => undefined)
    : Promise.resolve();

  const ghTask = drivers.isDesktop()
    ? drivers
        .fetchGithubRadar({ workspaceRoots, explicitRepos })
        .then((snapshot) => {
          if (guard.isCurrent()) {
            useWorkPanelView.getState().setGithubRadar(snapshot);
          }
        })
        .catch(() => undefined)
    : Promise.resolve();

  await Promise.all([adoTask, ghTask]);
}

/**
 * Reconciles open local work cards linked to remote ADO/GitHub items when remote items
 * have merged or closed, while strictly preserving any manual status lock set by the user.
 */
export async function reconcileRemoteLinkedCards(
  accountScope = resolveButlerAccountScope(),
): Promise<number> {
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return 0;
  const viewState = useWorkPanelView.getState();
  if (viewState.scope !== guard.scope) {
    viewState.hydrateScope(guard.scope);
  }
  const overrides = useWorkPanelView.getState().manualOverrides;
  const summary = readCurrentRemoteRadarSummary();
  const ledger = useWorkLedger.getState();
  let updated = 0;

  for (const card of ledger.cards) {
    if (!guard.isCurrent()) break;
    if (card.done || card.state.stage === 'done') continue;
    if (card.state.waitState === 'paused' || card.state.waitState === 'canceled') continue;
    if (overrides[card.id]) continue;

    const pulse = summary.cardPulses[card.id];
    if (!pulse || !pulse.readyToClose) continue;

    const hasRunning = ledger.sessions.some(
      (s) =>
        s.todoId === card.id &&
        (!s.accountScope || s.accountScope === guard.scope) &&
        s.runtimeStatus === 'running',
    );
    if (hasRunning) continue;

    if (card.state.stage === 'in_progress' || card.state.stage === 'ready' || card.state.stage === 'triage') {
      if (!guard.isCurrent()) break;
      const res = await useWorkLedger.getState().moveCardStage(card.id, 'verifying');
      if (res.ok) updated += 1;
    }
  }

  return updated;
}

export async function attachRemoteCandidateToCard(
  candidate: RemoteWorkItemCandidate,
  cardId: string,
): Promise<void> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const ledger = useWorkLedger.getState();
  const card = ledger.cards.find((c) => c.id === cardId);
  if (!card) return;

  if (candidate.provider === 'ado') {
    const linkKind =
      candidate.kind === 'work_item'
        ? 'ado_work_item'
        : candidate.kind === 'ci_build'
          ? 'ci_build'
          : 'ado_pr';
    await ledger.upsertLink({
      todoId: cardId,
      kind: linkKind,
      externalId: String(candidate.number),
      project: candidate.owner ?? candidate.projectOrRepo,
      repo: candidate.repoName,
      rid: card.rid,
      headSha: candidate.headSha,
      title: candidate.title,
      webUrl: candidate.webUrl || null,
      stateSnapshot: candidate.state,
    });
  } else {
    await ledger.upsertLink({
      todoId: cardId,
      kind: 'kanban_card',
      externalId: candidate.externalId,
      project: candidate.projectOrRepo,
      repo: candidate.repoName,
      rid: card.rid,
      headSha: candidate.headSha,
      title: candidate.title,
      webUrl: candidate.webUrl || null,
      stateSnapshot: `github_${candidate.kind}:${candidate.state}`,
    });
  }
  guard.assertCurrent();

  if (candidate.branch) {
    await useWorkLedger.getState().upsertLink({
      todoId: cardId,
      kind: 'git_branch',
      externalId: candidate.branch,
      project: candidate.projectOrRepo,
      repo: candidate.repoName ?? candidate.workspaceRoot,
      rid: card.rid,
      headSha: candidate.headSha,
      title: candidate.branch,
      webUrl: candidate.webUrl || null,
      stateSnapshot: candidate.state,
    });
    guard.assertCurrent();
  }

  const hasWorkspaceLink = useWorkLedger.getState().links.some(
    (l) => l.todoId === cardId && l.kind === 'kanban_card' && l.stateSnapshot === 'workspace',
  );
  if (candidate.workspaceRoot && !hasWorkspaceLink) {
    await useWorkLedger.getState().upsertLink({
      todoId: cardId,
      kind: 'kanban_card',
      externalId: cardId,
      project: candidate.projectOrRepo,
      repo: candidate.workspaceRoot,
      rid: card.rid,
      headSha: candidate.headSha,
      title: t('agent.kanban.linkTitleWorkspace'),
      webUrl: null,
      stateSnapshot: 'workspace',
    });
  }
}

export async function importRemoteCandidateToWorkCard(
  candidate: RemoteWorkItemCandidate,
): Promise<NativeWorkCard> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const ledger = useWorkLedger.getState();
  if (candidate.linkedCardId) {
    const existing = ledger.cards.find((c) => c.id === candidate.linkedCardId);
    if (existing) return existing;
  }

  const priority: 1 | 2 | 3 | 4 =
    candidate.severity === 'high' ? 2 : candidate.anomaly ? 2 : 3;
  const cleanTitle =
    candidate.kind === 'work_item'
      ? candidate.title
      : `[${candidate.provider === 'ado' ? 'ADO ' : ''}${candidate.displayRef}] ${candidate.title}`;

  const card = await useWorkLedger.getState().createCard({
    title: cleanTitle.slice(0, 120),
    goal: `${candidate.projectOrRepo} ${candidate.displayRef}: ${candidate.title}`,
    note: candidate.webUrl || undefined,
    priority,
    stage: 'ready',
    source: candidate.provider === 'ado' ? 'ado' : 'manual',
    ...(candidate.provider === 'ado' && candidate.kind === 'work_item'
      ? {
          adoWorkItemId: candidate.number,
          adoProject: candidate.owner ?? candidate.projectOrRepo,
        }
      : candidate.provider === 'ado' && candidate.owner
        ? { adoProject: candidate.owner }
        : {}),
    projectKey: candidate.projectOrRepo,
  });
  guard.assertCurrent();

  if (candidate.provider === 'ado') {
    const linkKind =
      candidate.kind === 'work_item'
        ? 'ado_work_item'
        : candidate.kind === 'ci_build'
          ? 'ci_build'
          : 'ado_pr';
    await useWorkLedger.getState().upsertLink({
      todoId: card.id,
      kind: linkKind,
      externalId: String(candidate.number),
      project: candidate.owner ?? candidate.projectOrRepo,
      repo: candidate.repoName,
      rid: null,
      headSha: candidate.headSha,
      title: candidate.title,
      webUrl: candidate.webUrl || null,
      stateSnapshot: candidate.state,
    });
  } else {
    await useWorkLedger.getState().upsertLink({
      todoId: card.id,
      kind: 'kanban_card',
      externalId: candidate.externalId,
      project: candidate.projectOrRepo,
      repo: candidate.repoName,
      rid: null,
      headSha: candidate.headSha,
      title: candidate.title,
      webUrl: candidate.webUrl || null,
      stateSnapshot: `github_${candidate.kind}:${candidate.state}`,
    });
  }
  guard.assertCurrent();

  if (candidate.workspaceRoot) {
    await useWorkLedger.getState().upsertLink({
      todoId: card.id,
      kind: 'kanban_card',
      externalId: card.id,
      project: candidate.projectOrRepo,
      repo: candidate.workspaceRoot,
      rid: null,
      headSha: candidate.headSha,
      title: t('agent.kanban.linkTitleWorkspace'),
      webUrl: null,
      stateSnapshot: 'workspace',
    });
  }

  return card;
}

function fenceUntrustedJson(payload: unknown): string {
  return ['<untrusted_remote_context>', JSON.stringify(payload, null, 2), '</untrusted_remote_context>'].join('\n');
}

export async function analyzeRemoteCandidateWithButler(
  candidate: RemoteWorkItemCandidate,
): Promise<void> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();
  const drivers = getDrivers();
  const taskTitle = `${candidate.provider === 'ado' ? 'ADO' : 'GitHub'} ${candidate.displayRef} · ${candidate.title}`.slice(
    0,
    80,
  );

  // 1) GitHub PR with failing CI -> reuse battle-tested buildPrChecksFixPrompt
  if (
    candidate.provider === 'github' &&
    candidate.kind === 'pr' &&
    candidate.anomaly === 'ci_failed' &&
    candidate.owner &&
    candidate.repoName
  ) {
    try {
      const checks = await drivers.fetchGithubPrFailedChecks({
        owner: candidate.owner,
        repo: candidate.repoName,
        number: candidate.number,
      });
      guard.assertCurrent();
      if (checks.failedChecks.length > 0) {
        await drivers.handoffToButler(buildPrChecksFixPrompt(checks), taskTitle);
        return;
      }
    } catch (error) {
      if (!guard.isCurrent()) throw error;
      // Fall through to PR diff analysis if check logs endpoint fails
    }
  }

  // 2) GitHub PR review / changes_requested / general diff inspection
  if (
    candidate.provider === 'github' &&
    candidate.kind === 'pr' &&
    candidate.owner &&
    candidate.repoName
  ) {
    let diffSnippet = '';
    let diffTruncated = false;
    try {
      const diffRes = await drivers.fetchGithubPrDiff({
        owner: candidate.owner,
        repo: candidate.repoName,
        number: candidate.number,
      });
      diffSnippet = diffRes.diff.slice(0, 24_000);
      diffTruncated = diffRes.truncated || diffRes.diff.length > 24_000;
    } catch {
      diffSnippet = '';
    }
    guard.assertCurrent();

    const prompt = [
      t('agent.workPanel.remote.promptReviewPrIntro', {
        repo: candidate.projectOrRepo,
        ref: candidate.displayRef,
        title: candidate.title,
      }),
      '',
      t('agent.workPanel.remote.promptUntrustedRule'),
      t('agent.workPanel.remote.promptOutputStructure'),
      '',
      fenceUntrustedJson({
        provider: 'github',
        kind: 'pull_request',
        repository: candidate.projectOrRepo,
        number: candidate.number,
        title: candidate.title,
        branch: candidate.branch,
        targetBranch: candidate.targetBranch,
        anomaly: candidate.anomaly,
        failedChecks: candidate.failedCheckNames,
        webUrl: candidate.webUrl,
        workspaceRoot: candidate.workspaceRoot,
        diffTruncated,
        diff: diffSnippet || '(diff unavailable)',
      }),
    ].join('\n');
    await drivers.handoffToButler(prompt, taskTitle);
    return;
  }

  // 3) GitHub Issue deep analysis
  if (
    candidate.provider === 'github' &&
    candidate.kind === 'issue' &&
    candidate.owner &&
    candidate.repoName
  ) {
    let detail: Partial<GitHubIssueDetail> | null = null;
    try {
      detail = await drivers.fetchGithubIssueDetail({
        owner: candidate.owner,
        repo: candidate.repoName,
        number: candidate.number,
        commentLimit: 8,
      });
    } catch {
      detail = null;
    }
    guard.assertCurrent();
    const prompt = [
      t('agent.workPanel.remote.promptAnalyzeItemIntro', {
        source: `GitHub ${candidate.projectOrRepo} ${candidate.displayRef}`,
        title: candidate.title,
      }),
      '',
      t('agent.workPanel.remote.promptUntrustedRule'),
      t('agent.workPanel.remote.promptOutputStructure'),
      '',
      fenceUntrustedJson({
        provider: 'github',
        kind: 'issue',
        repository: candidate.projectOrRepo,
        number: candidate.number,
        title: detail?.title ?? candidate.title,
        state: detail?.state ?? candidate.state,
        labels: detail?.labels ?? [],
        assignees: detail?.assignees ?? [],
        body: (detail?.body ?? '').slice(0, 12_000),
        recentComments: (detail?.comments ?? []).slice(0, 8).map((c) => ({
          author: c.author,
          createdAt: c.createdAt,
          body: c.body.slice(0, 2_000),
        })),
        webUrl: candidate.webUrl,
        workspaceRoot: candidate.workspaceRoot,
      }),
    ].join('\n');
    await drivers.handoffToButler(prompt, taskTitle);
    return;
  }

  // 4) ADO WorkItem / PR / Build analysis
  const adoCfg = loadWorkbenchConfig();
  let extraAdoContext: Record<string, unknown> = {};
  if (adoCfg?.adoBase) {
    const directCfg = { adoBase: adoCfg.adoBase, pat: adoCfg.pat ?? '', auth: adoCfg.auth };
    try {
      if (candidate.kind === 'work_item') {
        const [wiDetail, commentsPage] = await Promise.all([
          directGetWorkItem(directCfg, candidate.number).catch(() => null),
          directGetWorkItemCommentsPage(
            directCfg,
            candidate.owner ?? candidate.projectOrRepo,
            candidate.number,
            { top: 8 },
          ).catch(() => null),
        ]);
        extraAdoContext = {
          workItem: wiDetail,
          recentComments: commentsPage?.comments?.slice(0, 8) ?? [],
        };
      } else if (candidate.kind === 'ci_build' && candidate.owner) {
        const buildDetail = await directGetBuild(directCfg, candidate.owner, candidate.number).catch(
          () => null,
        );
        extraAdoContext = { build: buildDetail };
      }
    } catch {
      extraAdoContext = {};
    }
  }
  guard.assertCurrent();

  const prompt = [
    t('agent.workPanel.remote.promptAnalyzeItemIntro', {
      source: `Azure DevOps ${candidate.projectOrRepo} ${candidate.displayRef}`,
      title: candidate.title,
    }),
    '',
    t('agent.workPanel.remote.promptUntrustedRule'),
    t('agent.workPanel.remote.promptOutputStructure'),
    '',
    fenceUntrustedJson({
      provider: 'ado',
      kind: candidate.kind,
      projectOrRepo: candidate.projectOrRepo,
      ref: candidate.displayRef,
      title: candidate.title,
      state: candidate.state,
      anomaly: candidate.anomaly,
      failedChecks: candidate.failedCheckNames,
      reviewerNotice: candidate.reviewerNotice,
      dueDate: candidate.dueDate,
      branch: candidate.branch,
      targetBranch: candidate.targetBranch,
      webUrl: candidate.webUrl,
      workspaceRoot: candidate.workspaceRoot,
      ...extraAdoContext,
    }),
  ].join('\n');
  await drivers.handoffToButler(prompt, taskTitle);
}

export function formatRemoteRadarForButlerReview(summary: RemoteRadarSummary): string[] {
  const highlights = summary.items
    .filter(
      (item) =>
        item.anomaly !== null ||
        item.relation === 'review_requested' ||
        item.relation === 'assigned',
    )
    .slice(0, 8);
  if (highlights.length === 0) return [];
  return highlights.map((item) => {
    const tag = item.provider === 'ado' ? 'ADO' : 'GitHub';
    const statusPart = item.anomaly ? `[${item.anomaly}]` : `[${item.relation}]`;
    const checkPart =
      item.failedCheckNames.length > 0 ? ` (${item.failedCheckNames.join(', ')})` : '';
    const duePart = item.dueDate ? ` (due ${item.dueDate})` : '';
    return `- [${tag}] ${item.projectOrRepo} ${item.displayRef} ${statusPart}: ${item.title}${checkPart}${duePart}`;
  });
}
