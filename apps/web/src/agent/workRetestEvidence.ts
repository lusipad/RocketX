import { getServerBase } from '../lib/client';
import type { NativeWorkEvidence } from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { useWorkLedger } from '../stores/workLedger';
import { createWorkAccountGuard } from './workAccountGuard';

export const CLIENT_RETEST_RECEIPT_SOURCE = 'client_retest_record';

const SHA_RE = /^(?:[a-f0-9]{7,64})$/iu;
const DESKTOP_RE = /桌面|desktop|windows|macos|linux|electron|tauri/iu;
const MOBILE_RE = /移动|手机|mobile|ios|android/iu;
const WEB_RE = /\bweb\b|网页|浏览器/iu;
const CI_ONLY_RE = /\b(?:ci|pipeline|github\s*actions?)\b|流水线/iu;
const RETEST_HINT_RE = /复测|实测|验收|测试|桌面|移动|手机|客户端|\b(?:qa|retest|uat|verify|client|desktop|mobile|web)\b/iu;

export type ClientRetestPlatform = 'desktop' | 'mobile' | 'web' | (string & {});

export interface ClientRetestEvidenceReceipt {
  source: typeof CLIENT_RETEST_RECEIPT_SOURCE;
  actorId: string;
  server: string;
  clientPlatform: string;
  releaseVersion: string;
  headSha: string | null;
  checkName: string;
  outcome: 'passed' | 'failed';
  passedCount: number | null;
  failedCount: number | null;
  sourceKind: 'room_message' | 'external_report';
  sourceRef: string;
  sourceUrl: string;
  requirementsVersion: number;
  contentVersion: number;
  recordedAt: number;
}

export interface RecordClientRetestEvidenceInput {
  workId: string;
  clientPlatform: ClientRetestPlatform;
  releaseVersion: string;
  expectedReleaseVersion?: string | null;
  headSha?: string | null;
  expectedHeadSha?: string | null;
  checkName: string;
  outcome: 'passed' | 'failed';
  passedCount?: number | null;
  failedCount?: number | null;
  sourceKind: 'room_message' | 'external_report';
  sourceRef: string;
  sourceUrl: string;
  requirementsVersion: number;
  contentVersion: number;
  criterionIds: string[];
}

export function normalizeClientPlatform(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean) return '';
  if (/^(?:desktop|win|windows|mac|macos|linux|桌面|桌面端)$/iu.test(clean)) return 'desktop';
  if (/^(?:mobile|ios|android|phone|移动|移动端|手机|手机端)$/iu.test(clean)) return 'mobile';
  if (/^(?:web|browser|网页|网页端)$/iu.test(clean)) return 'web';
  return clean;
}

export function validateRetestSourceUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function isCriterionCompatibleWithRetest(criterion: string, platform: string): boolean {
  if (CI_ONLY_RE.test(criterion) && !RETEST_HINT_RE.test(criterion)) {
    return false;
  }
  const mentionsDesktop = DESKTOP_RE.test(criterion);
  const mentionsMobile = MOBILE_RE.test(criterion);
  const mentionsWeb = WEB_RE.test(criterion);

  if (platform === 'desktop' && mentionsMobile && !mentionsDesktop) return false;
  if (platform === 'mobile' && mentionsDesktop && !mentionsMobile) return false;
  if (platform === 'web' && (mentionsDesktop || mentionsMobile) && !mentionsWeb) return false;
  return true;
}

/**
 * Records a version-bound client retest result into the work ledger.
 * - Rejects reports whose releaseVersion or headSha does not match the current target build/version.
 * - Rejects cross-platform criterion mismatches (e.g., desktop retest cannot satisfy mobile retest).
 * - Preserves failed retest records side-by-side so contradictory outcomes are never hidden.
 */
export async function recordVerifiedClientRetestEvidence(
  input: RecordClientRetestEvidenceInput,
): Promise<NativeWorkEvidence> {
  const guard = createWorkAccountGuard();
  guard.assertCurrent();

  const ledger = useWorkLedger.getState();
  const actorId = useAuth.getState().user?._id ?? 'local-user';
  const server = getServerBase();
  const card = ledger.cards.find((item) => item.id === input.workId);
  if (!card) throw new Error('工作卡片不存在，无法登记客户端复测记录。');

  if (
    input.requirementsVersion !== (card.state.requirementsVersion ?? 0) ||
    input.contentVersion !== (card.state.contentVersion ?? 0)
  ) {
    throw new Error('工作需求或内容版本已变化，请基于当前版本重新登记复测记录。');
  }

  const platform = normalizeClientPlatform(input.clientPlatform);
  const releaseVersion = input.releaseVersion.trim();
  const checkName = input.checkName.trim();
  const sourceRef = input.sourceRef.trim();
  const sourceUrl = validateRetestSourceUrl(input.sourceUrl);
  if (!platform || !releaseVersion || !checkName || !sourceRef || !sourceUrl) {
    throw new Error('客户端复测记录必须包含客户端类型、发布版本、检查项以及可打开的实测来源链接。');
  }

  const expectedVersion = input.expectedReleaseVersion?.trim() || null;
  if (expectedVersion && releaseVersion.toLowerCase() !== expectedVersion.toLowerCase()) {
    throw new Error(
      `复测版本 (${releaseVersion}) 与当前待验证版本 (${expectedVersion}) 不一致，不能将旧构建结果计入当前版本。`,
    );
  }

  const headSha = input.headSha?.trim().toLowerCase() || null;
  if (headSha && !SHA_RE.test(headSha)) {
    throw new Error('复测记录的提交哈希格式无效。');
  }
  const expectedHeadSha = input.expectedHeadSha?.trim().toLowerCase() || null;
  if (expectedHeadSha && (!headSha || headSha !== expectedHeadSha)) {
    throw new Error('复测记录对应的提交与当前构建提交不一致，拒绝入账。');
  }

  const passedCount =
    typeof input.passedCount === 'number' && Number.isInteger(input.passedCount) && input.passedCount >= 0
      ? input.passedCount
      : null;
  const failedCount =
    typeof input.failedCount === 'number' && Number.isInteger(input.failedCount) && input.failedCount >= 0
      ? input.failedCount
      : null;
  if (input.outcome === 'passed' && failedCount !== null && failedCount > 0) {
    throw new Error('存在失败项的复测记录不能标记为通过。');
  }

  const criteria = [...new Set(input.criterionIds.map((c) => c.trim()).filter(Boolean))];
  if (criteria.length === 0 || criteria.some((c) => !card.state.acceptance.includes(c))) {
    throw new Error('请指定卡片中真实存在的验收条件后再登记客户端复测记录。');
  }
  if (criteria.some((c) => !isCriterionCompatibleWithRetest(c, platform))) {
    throw new Error(`客户端「${platform}」的复测记录不能覆盖不匹配的平台或纯 CI 验收条件。`);
  }

  guard.assertCurrent();
  const receipt: ClientRetestEvidenceReceipt = {
    source: CLIENT_RETEST_RECEIPT_SOURCE,
    actorId,
    server,
    clientPlatform: platform,
    releaseVersion,
    headSha,
    checkName,
    outcome: input.outcome,
    passedCount,
    failedCount,
    sourceKind: input.sourceKind,
    sourceRef,
    sourceUrl,
    requirementsVersion: input.requirementsVersion,
    contentVersion: input.contentVersion,
    recordedAt: Date.now(),
  };

  const countText =
    passedCount !== null && failedCount !== null
      ? `（${passedCount} 项通过，${failedCount} 项失败）`
      : '';
  const summaryLine = `${platform} · ${releaseVersion} · ${checkName}: ${input.outcome}${countText}`;

  return useWorkLedger.getState().addEvidence({
    todoId: card.id,
    sessionId: null,
    kind: 'test_run',
    title: `客户端复测 · ${platform} · ${releaseVersion} · ${checkName}`,
    summary: `${summaryLine}\n${JSON.stringify(receipt)}`,
    headSha,
    workspaceRoot: null,
    webUrl: sourceUrl,
    passed: input.outcome === 'passed',
    criterionIds: criteria,
    requirementsVersion: input.requirementsVersion,
    contentVersion: input.contentVersion,
  });
}
