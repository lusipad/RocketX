import assert from 'node:assert/strict';
import test from 'node:test';
import { readFollowupWorkEvidence } from '../../apps/web/src/agent/messageFollowupEvidence';
import { verifyWorkCiEvidence } from '../../apps/web/src/agent/workCiEvidence';
import { getServerBase } from '../../apps/web/src/lib/client';
import type { NativeWorkCard, NativeWorkEvidence, NativeWorkLink } from '../../apps/web/src/platform/desktopCommands';
import { useAuth } from '../../apps/web/src/stores/auth';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import { beginWorkLedgerAccount, useWorkLedger } from '../../apps/web/src/stores/workLedger';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
} });
const adoBase = 'https://ado.test/collection';
const buildUrl = adoBase + '/Alpha/_build/results?buildId=123';
const sha = 'a'.repeat(40);
const owner = 'owner';
const source = { rid: 'support', sourceId: 'reply', rootId: 'root', accountScope: '' };
const card = { id: 'work', rid: source.rid, mid: source.sourceId, state: {
  visibility: 'room_shared', requirementsVersion: 1, contentVersion: 2,
} } as NativeWorkCard;

function receipt(changes = {}) {
  return '仅用于工作详情的私有说明\n' + JSON.stringify({
    source: 'ado_build_api', actorId: owner, account: 'alice', server: getServerBase(), adoBase,
    sourceVersion: sha, status: 'completed', result: 'succeeded', project: 'Alpha',
    definitionId: 7, buildId: 123, requirementsVersion: 1, contentVersion: 2, ...changes,
  });
}

function setup() {
  useAuth.setState({ status: 'authed', user: { _id: owner, username: 'alice' } as never, localMode: false, needsReauth: false });
  source.accountScope = resolveButlerAccountScope();
  storage.set('rcx-owner', source.accountScope);
  storage.set('rcx-workbench', JSON.stringify({ adoBase, account: 'alice', auth: 'none' }));
  beginWorkLedgerAccount(source.accountScope)();
  const evidence: NativeWorkEvidence = {
    id: 'e2', todoId: card.id, sessionId: null, kind: 'ci_build', title: '私有路径和本地日志',
    summary: receipt(), webUrl: buildUrl + '&view=logs', headSha: sha, workspaceRoot: 'D:/secret',
    passed: true, stale: false, staleReason: null, verifiedAt: 400, createdAt: 400, requirementsVersion: 1, contentVersion: 2,
  };
  useWorkLedger.setState({ cards: [card], links: [], evidences: [evidence], hydrated: true, lastError: null });
  return evidence;
}

test('显式共享的原消息或同群 message link 只导出 CI 编号、构建链接和时间，不携带私有自由文本', () => {
  const evidence = setup();
  const item = { id: 'ci:e2', url: buildUrl, passed: true, verifiedAt: 400 };
  assert.deepEqual(readFollowupWorkEvidence(source), [item]);
  const link = { todoId: card.id, kind: 'message', rid: source.rid, externalId: source.sourceId } as NativeWorkLink;
  useWorkLedger.setState({ cards: [{ ...card, mid: 'elsewhere' }], links: [link], evidences: [evidence, { ...evidence, id: 'e1' }] });
  assert.deepEqual(readFollowupWorkEvidence(source), [{ ...item, id: 'ci:e1' }, item]);
  useWorkLedger.setState({ links: [{ ...link, externalId: source.rootId }] });
  assert.deepEqual(readFollowupWorkEvidence(source), []);
  useWorkLedger.setState({ links: [{ ...link, rid: 'another-room' }] });
  assert.deepEqual(readFollowupWorkEvidence(source), []);
});

test('跳过人工标注、私有会话、旧版本、伪造来源和含凭据或错误构建编号的链接', () => {
  const evidence = setup();
  const rejected: Partial<NativeWorkEvidence>[] = [
    { summary: 'manual' }, { summary: receipt({ source: 'local' }) }, { summary: receipt({ actorId: 'other' }) },
    { summary: receipt({ account: 'another-ado-user' }) }, { summary: receipt({ sourceVersion: 'b'.repeat(40) }) },
    { stale: true }, { contentVersion: 7 }, { requirementsVersion: 3 }, { passed: false }, { kind: 'agent_report' },
    { sessionId: 'private-session' }, { webUrl: null }, { webUrl: buildUrl + '&token=pat' }, { webUrl: buildUrl.replace('123', '124') },
    { webUrl: buildUrl.replace('https://', 'https://user:password@') }, { webUrl: buildUrl.replace('ado.test', 'unknown.test') },
    { webUrl: buildUrl.replace('https:', 'file:') }, { webUrl: buildUrl.replace('/Alpha/', '/Other/') },
  ];
  useWorkLedger.setState({ evidences: rejected.map((override, i) => ({ ...evidence, id: String(i), ...override })) });
  assert.deepEqual(readFollowupWorkEvidence(source), []);
});

test('账本、用户、群或卡片共享范围不匹配时没有可自动发布的证据', () => {
  setup();
  for (const replacement of [{ ...card, rid: 'elsewhere' }, { ...card, state: { ...card.state, visibility: 'private' as const } }]) {
    useWorkLedger.setState({ cards: [replacement] });
    assert.deepEqual(readFollowupWorkEvidence(source), []);
  }
  useWorkLedger.setState({ cards: [card] });
  assert.deepEqual(readFollowupWorkEvidence({ ...source, accountScope: 'another' }), []);
  storage.set('rcx-owner', 'another');
  assert.deepEqual(readFollowupWorkEvidence(source), []);
  storage.set('rcx-owner', source.accountScope);
  const activate = beginWorkLedgerAccount(source.accountScope);
  assert.deepEqual(readFollowupWorkEvidence(source), []);
  activate();
  useAuth.setState({ needsReauth: true });
  assert.deepEqual(readFollowupWorkEvidence(source), []);
});

test('共享卡经正常 ADO 验证入口产生证据后无需群里补发消息或再次读取 CI', async () => {
  setup();
  useWorkLedger.setState({ cards: [{ ...card, adoProject: 'Alpha', state: { ...card.state, acceptance: ['CI 构建通过'] } }],
    evidences: [], sessions: [], links: [{ todoId: card.id, kind: 'git_branch', headSha: sha, lastVerifiedAt: 10 } as NativeWorkLink] });
  assert.deepEqual(readFollowupWorkEvidence(source), []);
  let reads = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    reads++;
    return Response.json({ id: 123, project: { name: 'Alpha' }, status: 'completed', result: 'succeeded',
      sourceVersion: sha, buildNumber: '123', definition: { id: 7, name: 'CI' } });
  };
  try {
    const ev = await verifyWorkCiEvidence({ workId: card.id, project: 'Alpha', buildId: 123,
      requirementsVersion: 1, contentVersion: 2, criterionIds: ['CI 构建通过'] });
    assert.deepEqual(readFollowupWorkEvidence(source), [{ id: 'ci:' + ev.id, url: buildUrl, passed: true, verifiedAt: ev.verifiedAt }]);
    assert.equal(reads, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
