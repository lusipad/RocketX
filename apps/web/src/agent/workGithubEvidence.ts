import { getServerBase } from '../lib/client';
import {
  butlerGithubGetPrChecks,
  type GitHubPrCheckRunItem,
  type GitHubPrChecksResult,
  type NativeWorkCard,
  type NativeWorkEvidence,
  type NativeWorkLink,
} from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { useWorkLedger } from '../stores/workLedger';
import { createWorkAccountGuard } from './workAccountGuard';

export const GITHUB_CHECK_RECEIPT_SOURCE = 'github_check_runs_api';

const SHA_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const CI_CHECK_CRITERION_RE =
  /\b(?:ci|github|check|checks|actions|workflow|build|pipeline|test|unit|e2e|lint|typecheck)\b|构建|检查|流水线|单测|自动测试/iu;
const NON_CI_MANUAL_CRITERION_RE =
  /复测|人工|手动|客户端|桌面端|移动端|\b(?:qa|manual|retest|uat|signoff|human)\b/iu;

export interface GitHubCheckEvidenceReceipt {
  source: typeof GITHUB_CHECK_RECEIPT_SOURCE;
  apiBaseUrl: string;
  owner: string;
  repo: string;
  prNumber: number;
  prState: string;
  merged: boolean;
  headSha: string;
  checkRunId: number;
  checkName: string;
  status: string;
  conclusion: string;
  htmlUrl: string;
  actorId: string;
  server: string;
  requirementsVersion: number;
  contentVersion: number;
  observedAt: number;
}

export interface VerifyWorkGithubCheckInput {
  workId: string;
  owner: string;
  repo: string;
  prNumber: number;
  checkName: string;
  expectedHeadSha?: string | null;
  requirementsVersion: number;
  contentVersion: number;
  criterionIds: string[];
}

export function deriveGithubWebOriginFromApiBase(apiBaseUrl: string): string | null {
  try {
    const parsed = new URL(apiBaseUrl);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      return null;
    }
    if (parsed.hostname.toLowerCase() === 'api.github.com') {
      return 'https://github.com';
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function validateGithubCheckRunUrl(
  rawUrl: string | null | undefined,
  apiBaseUrl: string,
  owner: string,
  repo: string,
): string | null {
  if (!rawUrl?.trim()) return null;
  const expectedOrigin = deriveGithubWebOriginFromApiBase(apiBaseUrl);
  if (!expectedOrigin) return null;
  try {
    const url = new URL(rawUrl.trim());
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.origin.toLowerCase() !== expectedOrigin.toLowerCase() ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    const prefix = `/${owner.toLowerCase()}/${repo.toLowerCase()}/`;
    if (!url.pathname.toLowerCase().startsWith(prefix)) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function isGithubPrExplicitlyLinkedToCard(
  card: NativeWorkCard,
  links: readonly NativeWorkLink[],
  owner: string,
  repo: string,
  prNumber: number,
): boolean {
  const slugLower = `${owner.trim().toLowerCase()}/${repo.trim().toLowerCase()}`;
  const exactExternalId = `github_pr:${slugLower}#${prNumber}`;
  const exactPathSuffix = `/${slugLower}/pull/${prNumber}`;

  for (const link of links) {
    if (link.todoId !== card.id) continue;
    if (link.externalId.trim().toLowerCase() === exactExternalId) return true;
    if (link.webUrl) {
      try {
        const u = new URL(link.webUrl);
        if (u.pathname.replace(/\/+$/u, '').toLowerCase() === exactPathSuffix) return true;
      } catch {
        // Ignore malformed URLs
      }
    }
  }

  const cardText = `${card.title} ${card.note ?? ''} ${card.state.goal ?? ''}`.toLowerCase();
  return cardText.includes(`${slugLower}/pull/${prNumber}`);
}

function parseIsoMs(raw?: string | null): number {
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Picks the latest effective check run for `checkName` on `headSha`.
 * Never falls back to an older passing run when a newer re-run is failing or in progress.
 */
export function selectLatestEffectiveGithubCheckRun(
  checks: readonly GitHubPrCheckRunItem[],
  checkName: string,
  headSha: string,
): GitHubPrCheckRunItem | null {
  const targetName = checkName.trim().toLowerCase();
  const targetSha = headSha.trim().toLowerCase();
  const matched = checks.filter(
    (run) =>
      run.name.trim().toLowerCase() === targetName &&
      run.headSha.trim().toLowerCase() === targetSha &&
      Number.isSafeInteger(run.id) &&
      run.id > 0,
  );
  if (matched.length === 0) return null;

  matched.sort((a, b) => {
    const aTime = Math.max(parseIsoMs(a.completedAt), parseIsoMs(a.startedAt));
    const bTime = Math.max(parseIsoMs(b.completedAt), parseIsoMs(b.startedAt));
    return bTime - aTime || b.id - a.id;
  });
  return matched[0] ?? null;
}

/**
 * Verifies a GitHub PR check run directly from the GitHub Check Runs API and writes
 * a verifiable receipt into the work ledger. Strictly checks instance, repo, PR,
 * head SHA, latest effective run, and CI-only acceptance criteria.
 */
export async function verifyWorkGithubCheckEvidence(
  input: VerifyWorkGithubCheckInput,
  fetchChecks: (args: {
    owner: string;
    repo: string;
    number: number;
  }) => Promise<GitHubPrChecksResult> = butlerGithubGetPrChecks,
): Promise<NativeWorkEvidence> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();

  const ledger = useWorkLedger.getState();
  const actorId = useAuth.getState().user?._id ?? 'local-user';
  const server = getServerBase();
  const card = ledger.cards.find((item) => item.id === input.workId);
  if (!card) throw new Error('工作卡片不存在，无法核验 GitHub 检查证据。');

  const owner = input.owner.trim();
  const repo = input.repo.trim();
  const checkName = input.checkName.trim();
  if (!owner || !repo || !Number.isInteger(input.prNumber) || input.prNumber <= 0 || !checkName) {
    throw new Error('GitHub 仓库、PR 编号和检查名称不能为空。');
  }
  if (!isGithubPrExplicitlyLinkedToCard(card, ledger.links, owner, repo, input.prNumber)) {
    throw new Error(`工作卡片未显式关联 ${owner}/${repo}#${input.prNumber}，拒绝跨仓库/未确认归属的检查证据。`);
  }
  if (
    input.requirementsVersion !== (card.state.requirementsVersion ?? 0) ||
    input.contentVersion !== (card.state.contentVersion ?? 0)
  ) {
    throw new Error('工作需求或内容版本已变化，请基于最新版本重新核验 GitHub 检查。');
  }

  const criteria = [...new Set(input.criterionIds.map((item) => item.trim()).filter(Boolean))];
  if (criteria.length === 0 || criteria.some((c) => !card.state.acceptance.includes(c))) {
    throw new Error('请指定卡片中真实存在的验收条件后再登记 GitHub 检查证据。');
  }
  if (
    criteria.some((c) => !CI_CHECK_CRITERION_RE.test(c) || NON_CI_MANUAL_CRITERION_RE.test(c))
  ) {
    throw new Error('GitHub 检查通过仅能证明对应 CI/自动检查条件，不能覆盖人工复测或客户端验收条件。');
  }

  const expectedSha = input.expectedHeadSha?.trim().toLowerCase() || null;
  if (expectedSha && !SHA_RE.test(expectedSha)) {
    throw new Error('期望的 head SHA 格式无效，必须为完整提交哈希。');
  }

  const prChecks = await fetchChecks({ owner, repo, number: input.prNumber });
  guard.assertCurrent();

  if (
    prChecks.owner.trim().toLowerCase() !== owner.toLowerCase() ||
    prChecks.repo.trim().toLowerCase() !== repo.toLowerCase() ||
    prChecks.prNumber !== input.prNumber
  ) {
    throw new Error('GitHub 返回的仓库或 PR 编号与请求不一致，拒绝入账。');
  }

  const liveHeadSha = prChecks.headSha.trim().toLowerCase();
  if (!SHA_RE.test(liveHeadSha)) {
    throw new Error('PR 缺少有效的完整 head SHA，无法核验检查运行。');
  }
  if (expectedSha && liveHeadSha !== expectedSha) {
    throw new Error(`PR 当前 head SHA (${liveHeadSha.slice(0, 8)}) 与目标提交 (${expectedSha.slice(0, 8)}) 不一致。`);
  }

  const latestRun = selectLatestEffectiveGithubCheckRun(prChecks.checks, checkName, liveHeadSha);
  if (!latestRun) {
    throw new Error(`在提交 ${liveHeadSha.slice(0, 8)} 上未找到检查「${checkName}」的有效运行记录。`);
  }
  if (latestRun.status.toLowerCase() !== 'completed' || (latestRun.conclusion || '').toLowerCase() !== 'success') {
    throw new Error(
      `检查「${latestRun.name}」最新运行未通过（status=${latestRun.status}, conclusion=${latestRun.conclusion ?? 'none'}）。`,
    );
  }

  const verifiedUrl =
    validateGithubCheckRunUrl(latestRun.htmlUrl, prChecks.apiBaseUrl, owner, repo) ??
    validateGithubCheckRunUrl(latestRun.detailsUrl, prChecks.apiBaseUrl, owner, repo) ??
    validateGithubCheckRunUrl(prChecks.htmlUrl, prChecks.apiBaseUrl, owner, repo);
  if (!verifiedUrl) {
    throw new Error('GitHub 检查缺少可信的同实例原始链接，拒绝写入可共享证据。');
  }

  // Re-verify account, card version, and link integrity before persistence
  guard.assertCurrent();
  const latestLedger = useWorkLedger.getState();
  const latestCard = latestLedger.cards.find((item) => item.id === card.id);
  if (
    !latestCard ||
    (latestCard.state.requirementsVersion ?? 0) !== input.requirementsVersion ||
    (latestCard.state.contentVersion ?? 0) !== input.contentVersion ||
    !isGithubPrExplicitlyLinkedToCard(latestCard, latestLedger.links, owner, repo, input.prNumber) ||
    (useAuth.getState().user?._id ?? 'local-user') !== actorId ||
    getServerBase() !== server
  ) {
    throw new Error('核验期间工作状态或当前账号已发生变化，已中止入账。');
  }

  const duplicate = latestLedger.evidences.find(
    (ev) =>
      ev.todoId === card.id &&
      ev.kind === 'ci_build' &&
      !ev.stale &&
      ev.passed &&
      ev.headSha?.toLowerCase() === liveHeadSha &&
      ev.webUrl === verifiedUrl &&
      ev.requirementsVersion === input.requirementsVersion &&
      ev.contentVersion === input.contentVersion &&
      criteria.length === ev.criterionIds?.length &&
      criteria.every((c) => ev.criterionIds?.includes(c)),
  );
  if (duplicate) return duplicate;

  const receipt: GitHubCheckEvidenceReceipt = {
    source: GITHUB_CHECK_RECEIPT_SOURCE,
    apiBaseUrl: prChecks.apiBaseUrl,
    owner: prChecks.owner,
    repo: prChecks.repo,
    prNumber: prChecks.prNumber,
    prState: prChecks.prState,
    merged: prChecks.merged,
    headSha: liveHeadSha,
    checkRunId: latestRun.id,
    checkName: latestRun.name,
    status: 'completed',
    conclusion: 'success',
    htmlUrl: verifiedUrl,
    actorId,
    server,
    requirementsVersion: input.requirementsVersion,
    contentVersion: input.contentVersion,
    observedAt: Date.now(),
  };

  return latestLedger.addEvidence({
    todoId: card.id,
    sessionId: null,
    kind: 'ci_build',
    title: `GitHub Check · ${prChecks.owner}/${prChecks.repo}#${prChecks.prNumber} · ${latestRun.name}`,
    summary: `GitHub Check ${latestRun.name} passed on ${liveHeadSha.slice(0, 8)}\n${JSON.stringify(receipt)}`,
    headSha: liveHeadSha,
    workspaceRoot: null,
    webUrl: verifiedUrl,
    passed: true,
    criterionIds: criteria,
    requirementsVersion: input.requirementsVersion,
    contentVersion: input.contentVersion,
  });
}
