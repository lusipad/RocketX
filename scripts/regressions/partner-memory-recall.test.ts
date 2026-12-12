import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { extractMemoryCandidates, mergePartnerPreference, recallForPrompt } from '../../apps/web/src/agent/memoryAutoRecall';
import { beginButlerAccountSelection } from '../../apps/web/src/platform/butlerAccountReady';
import { useAuth } from '../../apps/web/src/stores/auth';
import {
  formatMemoryRecallPromptBlock,
  getActiveButlerSoulMemoryPreamble,
  resolveButlerAccountScope,
  useButlerMemory,
} from '../../apps/web/src/stores/butlerMemory';

const store = useButlerMemory.getState;
const question = '客户验收需要找谁确认？';
const fact = { title: '客户验收偏好', content: '验收之前必须先拿到王经理书面答复' };

function signIn(id: string) {
  useAuth.setState({ status: 'authed', user: { _id: id, username: id } as never, localMode: false });
}

beforeEach(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } });
  signIn('alice');
  useButlerMemory.setState({ accountScope: resolveButlerAccountScope(), memories: [], digests: [],
    memoryPaused: false, hydrated: true, loading: false, markdownVaultByScope: {} });
});

test('Chinese questions retrieve the matching preference without using filler words or unrelated local preferences', async () => {
  const match = await store().upsertMemory({ ...fact, category: 'preference', sourceKind: 'manual' });
  await store().upsertMemory({ title: '周报偏好', content: '需要先确认一下篇幅', category: 'preference', sourceKind: 'manual', workspaceRoot: 'D:/test' });
  await store().upsertMemory({ ...fact, category: 'preference', workspaceRoot: 'D:/other', pinned: true, sourceKind: 'manual' });
  for (const query of ['客户验收', question, '请问，客户验收要找谁？']) {
    const result = await recallForPrompt(query, 'D:/test');
    assert.deepEqual(result.memories.map((m) => m.id), [match.id]);
    assert.match(result.promptBlock, /王经理书面答复/);
  }
  assert.equal((await recallForPrompt('我需要确认一下，可以吗？', 'D:/test')).promptBlock, '');
  assert.equal((await recallForPrompt('今天食堂吃什么？', 'D:/test')).promptBlock, '');
  store().setMemoryPaused(true);
  assert.equal((await recallForPrompt(question)).promptBlock, '');
});

test('specific matches precede weaker matches regardless of storage order, and Chinese-English input retains technical identifiers', async () => {
  await store().upsertMemory({ ...fact, category: 'preference', sourceKind: 'manual' });
  await store().upsertMemory({ title: '验收时间', content: '周一上午', category: 'project_fact', sourceKind: 'manual' });
  const results = await recallForPrompt('客户 验收');
  assert.equal(results.memories[0]?.title, fact.title);
  await store().upsertMemory({ title: '构建工具', content: '使用 pnpm', category: 'preference', sourceKind: 'manual' });
  assert.match((await recallForPrompt('请问用pnpm怎么打包？')).promptBlock, /使用 pnpm/);
});

test('no stale data or recall counters leak through a pending account change', async () => {
  const item = await store().upsertMemory({ ...fact, category: 'preference', sourceKind: 'manual' });
  store().setMarkdownVaultSnapshot(store().accountScope, 'private identity', 'private memory');
  signIn('bob');
  assert.deepEqual(await recallForPrompt('客户验收'), { memories: [], promptBlock: '' });
  assert.deepEqual(await store().recallRelevantMemories({ query: '客户验收' }), []);
  assert.equal(store().memories[0].recallCount, 0);
  assert.equal(getActiveButlerSoulMemoryPreamble(), '');
  assert.equal(formatMemoryRecallPromptBlock([item]), '');
});

test('the query result is discarded on account change, even across an A-B-A generation change', async (ctx) => {
  const item = await store().upsertMemory({ ...fact, category: 'preference', sourceKind: 'manual' });
  const original = store().recallRelevantMemories;
  ctx.after(() => useButlerMemory.setState({ recallRelevantMemories: original }));
  useButlerMemory.setState({ recallRelevantMemories: async () => {
    signIn('bob');
    return [item];
  } });
  assert.equal((await recallForPrompt('客户验收')).promptBlock, '');
  signIn('alice');
  useButlerMemory.setState({ recallRelevantMemories: async () => {
    beginButlerAccountSelection('bob@same-origin');
    beginButlerAccountSelection(store().accountScope);
    return [item];
  } });
  assert.equal((await recallForPrompt('客户验收')).promptBlock, '');
});

test('an explicit short name preference is offered once and can only be recalled after confirmation', async () => {
  const candidates = extractMemoryCandidates('请叫我老王', '');
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].content, '请叫我老王');
  assert.equal(candidates[0].category, 'preference');
  assert.deepEqual(extractMemoryCandidates('请叫我老王', '', [{ content: '请叫我老王' } as never]), []);
  assert.deepEqual(extractMemoryCandidates('你为什么叫我老王？', ''), []);
  assert.deepEqual(extractMemoryCandidates('请叫我起床', ''), []);
  assert.deepEqual(extractMemoryCandidates('叫我起床', ''), []);
  assert.equal(extractMemoryCandidates('叫我主人', '')[0]?.content, '叫我主人');
  const correction = extractMemoryCandidates('测试用的不要叫我老王，叫我主人', '');
  assert.deepEqual(correction.map(item => item.content), ['叫我主人']);
  assert.equal(mergePartnerPreference('请叫我老王。回答短一点。\n先说影响', correction[0]), '叫我主人\n回答短一点。\n先说影响');
  assert.equal(extractMemoryCandidates('请叫我老王，回答短一点。', '')[0]?.content, '请叫我老王');
  assert.equal(extractMemoryCandidates('Call me Sam.', '')[0]?.content, 'Call me Sam');
  assert.deepEqual(extractMemoryCandidates('Please call me tomorrow.', ''), []);
  assert.deepEqual(store().memories, []);
  await store().upsertMemory({ ...candidates[0], sourceKind: 'conversation' });
  assert.match((await recallForPrompt('你怎么称呼我？')).promptBlock, /请叫我老王/);
  assert.equal((await recallForPrompt('客户验收需要找谁确认？')).promptBlock, '');
});

test('auto recall respects both the number of memories and the character budget', async () => {
  for (let i = 0; i < 8; i++) {
    await store().upsertMemory({ title: '验证' + i, content: '确认结果', category: 'project_fact', sourceKind: 'manual' });
  }
  assert.equal((await recallForPrompt('怎么验证？', undefined, 15)).memories.length, 5);
  await store().upsertMemory({ ...fact, content: '验收'.repeat(1000), sourceKind: 'manual', category: 'preference' });
  const { promptBlock } = await recallForPrompt(question);
  assert.ok(promptBlock.length <= 1500);
  assert.ok(promptBlock.endsWith('</recalled_memory>'));
});
