import assert from 'node:assert/strict';
import test from 'node:test';
import { searchWorkContext, type WorkContextSearchInput } from '../../apps/web/src/lib/workSearch';

const data = {
  accountScope: 'alice',
  cards: [
    { id: 'open', title: '周五交付', updatedAt: 10, state: {
      projectKey: 'RocketX', waitState: 'blocked', waitReason: '验收环境离线', nextStep: '检查 VPN', goal: '导出方案',
    } },
    { id: 'removed', title: '已撤回工作', updatedAt: 11, state: { waitState: 'canceled' } },
    { id: 'history', title: '已交付的工作', updatedAt: 12, state: { waitState: 'none' } },
  ],
  sessions: [
    { id: 's1', todoId: 'removed', accountScope: 'alice', runtime: 'acp', nativeSessionId: '撤回会话', workspaceRoot: '/repo', updatedAt: 12 },
    { id: 's2', todoId: 'open', accountScope: 'bob', runtime: 'acp', nativeSessionId: '跨账号会话', workspaceRoot: '/repo', updatedAt: 12 },
  ],
  links: [{ id: 'ref', todoId: 'removed', externalId: '撤回链接', lastVerifiedAt: 12 }],
  evidences: [{ id: 'proof', todoId: 'removed', title: '撤回验证结果', verifiedAt: 12 }],
  digests: [
    { id: 'd1', accountScope: 'alice', relatedTodoId: 'removed', title: '撤回摘要', summaryMd: '', createdAt: 12 },
    { id: 'd2', accountScope: 'bob', relatedTodoId: 'open', title: '跨账号摘要', summaryMd: '', createdAt: 12 },
  ],
} satisfies Omit<WorkContextSearchInput, 'query'>;

test('search all work omits canceled cards and every linked result, preserving history and scope checks', () => {
  for (const query of ['撤回', '跨账号']) {
    assert.deepEqual(searchWorkContext({ ...data, query }), []);
  }
  assert.equal(searchWorkContext({ ...data, query: '已交付' })[0]?.workId, 'history');
  assert.deepEqual(searchWorkContext({ ...data, query: '验收', workspaceRoot: '/other' }), []);
  assert.deepEqual(searchWorkContext({ ...data, query: '验收', projectKey: 'other' }), []);
});

test('matches visible work details with the original title and enough context to explain the hit', () => {
  for (const query of ['RocketX', '环境离线', 'VPN', '导出方案']) {
    const hits = searchWorkContext({ ...data, query });
    assert.equal(hits.length, 1, query);
    assert.equal(hits[0].workId, 'open');
    assert.equal(hits[0].title, '周五交付');
    assert.ok(hits[0].snippet.includes(query));
  }
});

test('secret-bearing fields are excluded from matching and result snippets even if another field matches', () => {
  const card = data.cards[0];
  const cards = [{ ...card, state: { ...card.state, waitReason: 'private-fragment sk-proj-1234567890abcdef1234' } }];
  assert.deepEqual(searchWorkContext({ ...data, cards, query: 'private-fragment' }), []);
  const [hit] = searchWorkContext({ ...data, cards, query: '周五交付' });
  assert.doesNotMatch(hit.snippet, /private-fragment|sk-proj-/);
  assert.match(hit.snippet, /检查 VPN/);
});
