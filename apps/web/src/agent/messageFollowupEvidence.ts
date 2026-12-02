import { loadWorkbenchConfig } from '../lib/ado';
import { getServerBase } from '../lib/client';
import type { NativeWorkEvidence } from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { captureWorkLedgerAccount, useWorkLedger } from '../stores/workLedger';
import type { MessageFollowupSource } from './messageFollowupRoom';

export type FollowupWorkEvidence = { id: string; url: string; passed: boolean; verifiedAt: number };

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
  const cards = new Map(ledger.cards.filter(card => card.rid === source.rid && card.state.visibility === 'room_shared'
    && (card.mid === source.sourceId || linked.has(card.id))).map(card => [card.id, card]));
  if (!cards.size) return [];
  const config = loadWorkbenchConfig();
  if (!config?.adoBase) return [];
  const results: FollowupWorkEvidence[] = [];
  for (const evidence of ledger.evidences) {
    const card = cards.get(evidence.todoId);
    if (!card || evidence.kind !== 'ci_build' || evidence.sessionId !== null || evidence.stale !== false || evidence.passed !== true
      || !evidence.id || !(evidence.verifiedAt > 0) || !Number.isSafeInteger(evidence.verifiedAt)
      || !Number.isSafeInteger(evidence.requirementsVersion) || evidence.requirementsVersion !== card.state.requirementsVersion
      || !Number.isSafeInteger(evidence.contentVersion) || evidence.contentVersion !== card.state.contentVersion) continue;
    const url = verifiedBuildUrl(evidence, auth.user._id, config.adoBase, config.account);
    if (url) results.push({ id: 'ci:' + evidence.id, url, passed: true, verifiedAt: evidence.verifiedAt });
  }
  return results.sort((a, b) => a.verifiedAt - b.verifiedAt || a.id.localeCompare(b.id, 'en'));
}
