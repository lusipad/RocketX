import { loadWorkbenchConfig } from '../lib/ado';
import { getServerBase } from '../lib/client';
import type { NativeWorkEvidence } from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { captureWorkLedgerAccount, useWorkLedger } from '../stores/workLedger';
import type { MessageFollowupSource } from './messageFollowupRoom';
import {
  GITHUB_CHECK_RECEIPT_SOURCE,
  validateGithubCheckRunUrl,
} from './workGithubEvidence';
import {
  CLIENT_RETEST_RECEIPT_SOURCE,
  validateRetestSourceUrl,
} from './workRetestEvidence';

export type FollowupWorkEvidence = {
  id: string;
  url: string;
  passed: boolean;
  verifiedAt: number;
  source?: 'github_check' | 'client_retest';
  label?: string;
  version?: string;
  clientPlatform?: string;
  checkName?: string;
  passedCount?: number | null;
  failedCount?: number | null;
  conflict?: boolean;
};

// verifyWorkCiEvidence stores the ADO API receipt after the human-readable summary.
// Manual evidence can have the same kind; never send its free-form text to the room.
function verifiedBuildUrl(evidence: NativeWorkEvidence, actorId: string, adoBase: string, account: string): string | null {
  if (!evidence.webUrl || !evidence.summary || !evidence.headSha || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(evidence.headSha)) return null;
  try {
    const receipt = JSON.parse(evidence.summary.slice(evidence.summary.lastIndexOf('\n') + 1));
    if (receipt?.source !== 'ado_build_api' || receipt.actorId !== actorId || receipt.server !== getServerBase()
      || receipt.adoBase !== adoBase || receipt.account !== account || receipt.status !== 'completed' || receipt.result !== 'succeeded'
      || receipt.sourceVersion?.toLowerCase() !== evidence.headSha.toLowerCase() || !Number.isSafeInteger(receipt.definitionId)
      || receipt.requirementsVersion !== evidence.requirementsVersion || receipt.contentVersion !== evidence.contentVersion
      || !Number.isSafeInteger(receipt.buildId) || receipt.buildId < 1 || typeof receipt.project !== 'string') return null;
    const base = new URL(adoBase);
    const url = new URL(evidence.webUrl);
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash
      || url.origin !== base.origin || url.username || url.password || url.hash
      || [...url.searchParams.keys()].some((key) => !['buildId', 'view', '_a'].includes(key))
      || url.searchParams.getAll('buildId').length !== 1 || url.searchParams.get('buildId') !== String(receipt.buildId)) return null;
    // Azure DevOps may return the project GUID in its web link instead of the project name.
    const prefix = base.pathname.replace(/\/+$/, '') + '/';
    if (!url.pathname.startsWith(prefix)) return null;
    const match = /^([^/]+)\/_build\/results\/?$/i.exec(url.pathname.slice(prefix.length));
    if (!match) return null;
    const project = decodeURIComponent(match[1]);
    if (project.toLowerCase() !== receipt.project.toLowerCase() && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(project)) return null;
    url.search = 'buildId=' + receipt.buildId;
    return url.href;
  } catch {
    return null;
  }
}

function parseVerifiedGithubCheckEvidence(
  evidence: NativeWorkEvidence,
  actorId: string,
): FollowupWorkEvidence | null {
  if (
    evidence.kind !== 'ci_build' ||
    evidence.passed !== true ||
    !evidence.webUrl ||
    !evidence.summary ||
    !evidence.headSha ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(evidence.headSha)
  ) {
    return null;
  }
  try {
    const receipt = JSON.parse(evidence.summary.slice(evidence.summary.lastIndexOf('\n') + 1));
    if (
      receipt?.source !== GITHUB_CHECK_RECEIPT_SOURCE ||
      receipt.actorId !== actorId ||
      receipt.server !== getServerBase() ||
      receipt.status !== 'completed' ||
      receipt.conclusion !== 'success' ||
      typeof receipt.apiBaseUrl !== 'string' ||
      typeof receipt.owner !== 'string' ||
      typeof receipt.repo !== 'string' ||
      typeof receipt.checkName !== 'string' ||
      !receipt.checkName.trim() ||
      !Number.isSafeInteger(receipt.prNumber) ||
      receipt.prNumber < 1 ||
      !Number.isSafeInteger(receipt.checkRunId) ||
      receipt.checkRunId < 1 ||
      typeof receipt.headSha !== 'string' ||
      receipt.headSha.toLowerCase() !== evidence.headSha.toLowerCase() ||
      receipt.requirementsVersion !== evidence.requirementsVersion ||
      receipt.contentVersion !== evidence.contentVersion
    ) {
      return null;
    }
    const safeUrl = validateGithubCheckRunUrl(
      evidence.webUrl,
      receipt.apiBaseUrl,
      receipt.owner,
      receipt.repo,
    );
    if (!safeUrl || (typeof receipt.htmlUrl === 'string' && receipt.htmlUrl !== safeUrl)) {
      return null;
    }
    return {
      id: 'gh:' + evidence.id,
      url: safeUrl,
      passed: true,
      verifiedAt: evidence.verifiedAt,
      source: 'github_check',
      label: `${receipt.owner}/${receipt.repo}#${receipt.prNumber} · ${receipt.checkName}`,
      version: receipt.headSha.toLowerCase(),
      checkName: receipt.checkName,
    };
  } catch {
    return null;
  }
}

function parseVerifiedClientRetestEvidence(
  evidence: NativeWorkEvidence,
  actorId: string,
): { item: FollowupWorkEvidence; slotKey: string } | null {
  if (evidence.kind !== 'test_run' || !evidence.webUrl || !evidence.summary) {
    return null;
  }
  try {
    const receipt = JSON.parse(evidence.summary.slice(evidence.summary.lastIndexOf('\n') + 1));
    if (
      receipt?.source !== CLIENT_RETEST_RECEIPT_SOURCE ||
      receipt.actorId !== actorId ||
      receipt.server !== getServerBase() ||
      typeof receipt.clientPlatform !== 'string' ||
      !receipt.clientPlatform.trim() ||
      typeof receipt.releaseVersion !== 'string' ||
      !receipt.releaseVersion.trim() ||
      typeof receipt.checkName !== 'string' ||
      !receipt.checkName.trim() ||
      (receipt.outcome !== 'passed' && receipt.outcome !== 'failed') ||
      (receipt.outcome === 'passed') !== evidence.passed ||
      receipt.requirementsVersion !== evidence.requirementsVersion ||
      receipt.contentVersion !== evidence.contentVersion
    ) {
      return null;
    }
    const safeUrl = validateRetestSourceUrl(evidence.webUrl);
    if (!safeUrl || (typeof receipt.sourceUrl === 'string' && receipt.sourceUrl !== safeUrl)) {
      return null;
    }
    const passedCount =
      typeof receipt.passedCount === 'number' && Number.isInteger(receipt.passedCount) && receipt.passedCount >= 0
        ? receipt.passedCount
        : null;
    const failedCount =
      typeof receipt.failedCount === 'number' && Number.isInteger(receipt.failedCount) && receipt.failedCount >= 0
        ? receipt.failedCount
        : null;
    if (receipt.outcome === 'passed' && failedCount !== null && failedCount > 0) {
      return null;
    }
    const slotKey = `${evidence.todoId}::${receipt.releaseVersion.trim().toLowerCase()}::${receipt.clientPlatform.trim().toLowerCase()}::${receipt.checkName.trim().toLowerCase()}`;
    return {
      slotKey,
      item: {
        id: 'retest:' + evidence.id,
        url: safeUrl,
        passed: receipt.outcome === 'passed',
        verifiedAt: evidence.verifiedAt,
        source: 'client_retest',
        label: `${receipt.clientPlatform} · ${receipt.releaseVersion} · ${receipt.checkName}`,
        version: receipt.releaseVersion,
        clientPlatform: receipt.clientPlatform,
        checkName: receipt.checkName,
        ...(passedCount !== null ? { passedCount } : {}),
        ...(failedCount !== null ? { failedCount } : {}),
      },
    };
  } catch {
    return null;
  }
}

export function readFollowupWorkEvidence(source: MessageFollowupSource): FollowupWorkEvidence[] {
  const auth = useAuth.getState();
  if (auth.status !== 'authed' || auth.localMode || auth.needsReauth || !auth.user
    || resolveButlerAccountScope() !== source.accountScope) return [];
  try {
    if (localStorage.getItem('rcx-owner') !== source.accountScope) return [];
    captureWorkLedgerAccount();
  } catch {
    return [];
  }
  const ledger = useWorkLedger.getState();
  if (!ledger.hydrated || ledger.lastError) return [];
  const linked = new Set(ledger.links.filter(link => link.kind === 'message' && link.rid === source.rid
    && link.externalId === source.sourceId).map(link => link.todoId));
  const cards = new Map(ledger.cards.filter(card => card.state.visibility === 'room_shared'
    && ((card.rid === source.rid && card.mid === source.sourceId)
      || ((!card.rid || card.rid === source.rid) && linked.has(card.id)))).map(card => [card.id, card]));
  if (!cards.size) return [];
  const config = loadWorkbenchConfig();
  const results: FollowupWorkEvidence[] = [];
  const retestBuckets = new Map<string, FollowupWorkEvidence[]>();

  for (const evidence of ledger.evidences) {
    const card = cards.get(evidence.todoId);
    if (!card || evidence.sessionId !== null || evidence.stale !== false
      || !evidence.id || !(evidence.verifiedAt > 0) || !Number.isSafeInteger(evidence.verifiedAt)
      || !Number.isSafeInteger(evidence.requirementsVersion) || evidence.requirementsVersion !== card.state.requirementsVersion
      || !Number.isSafeInteger(evidence.contentVersion) || evidence.contentVersion !== card.state.contentVersion) continue;

    if (evidence.kind === 'ci_build' && evidence.passed === true) {
      if (config?.adoBase) {
        const adoUrl = verifiedBuildUrl(evidence, auth.user._id, config.adoBase, config.account);
        if (adoUrl) {
          results.push({ id: 'ci:' + evidence.id, url: adoUrl, passed: true, verifiedAt: evidence.verifiedAt });
          continue;
        }
      }
      const ghItem = parseVerifiedGithubCheckEvidence(evidence, auth.user._id);
      if (ghItem) {
        results.push(ghItem);
      }
      continue;
    }

    if (evidence.kind === 'test_run') {
      const parsedRetest = parseVerifiedClientRetestEvidence(evidence, auth.user._id);
      if (parsedRetest) {
        const bucket = retestBuckets.get(parsedRetest.slotKey) ?? [];
        bucket.push(parsedRetest.item);
        retestBuckets.set(parsedRetest.slotKey, bucket);
      }
    }
  }

  for (const bucket of retestBuckets.values()) {
    const hasPassed = bucket.some((entry) => entry.passed);
    const hasFailed = bucket.some((entry) => !entry.passed);
    const hasConflict = hasPassed && hasFailed;
    for (const entry of bucket) {
      results.push(hasConflict ? { ...entry, conflict: true } : entry);
    }
  }

  return results.sort((a, b) => a.verifiedAt - b.verifiedAt || a.id.localeCompare(b.id, 'en'));
}
