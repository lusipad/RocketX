import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  executeBotSuggestion, resetBotLookAroundRuntimeForTests, runBotLookAround, setBotLookAroundDriversForTests,
  syncRemoteRadarToProactiveLoop,
} from '../../apps/web/src/agent/botLookAroundRuntime';
import { createDefaultLocalButlerBot } from '../../apps/web/src/lib/botProfiles';
import type { RemoteWorkItemCandidate } from '../../apps/web/src/lib/workRemoteRadar';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useAuth } from '../../apps/web/src/stores/auth';
import { useBotLookAround } from '../../apps/web/src/stores/botLookAround';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { useBotTrust } from '../../apps/web/src/stores/botTrust';
import { useProactiveChecks } from '../../apps/web/src/stores/proactiveChecks';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';

const scope = 'local-user@local';
const root = 'D:/fixtures/chatdemo';
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

afterEach(() => {
  resetBotLookAroundRuntimeForTests();
  useAcpAgents.setState({ sessions: {} });
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

function fixture() {
  const memory = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  } });
  const chief = { ...createDefaultLocalButlerBot(scope), linkedWorkspaces: [root] };
  const other = { ...chief, id: 'other', slug: 'other', isBuiltin: false, linkedWorkspaces: ['D:/fixtures/other'] };
  useAuth.setState({ user: null, localMode: true });
  useBotProfiles.setState({ accountScope: scope, bots: [chief, other], activeBotId: chief.id, homeByBotId: {} });
  useWorkLedger.setState({ hydrated: true, cards: [], sessions: [], evidences: [], actions: [], links: [] });
  useBotTrust.getState().resetForScope(scope);
  useBotLookAround.getState().resetForScope(scope);
  useBotLookAround.getState().hydrate(scope);
  useProactiveChecks.getState().update(scope, { enabled: true });
  useBotLookAround.getState().updateSetting(scope, chief.id, { autoVetoEnabled: true });
  const now = Date.now();
  const pr: RemoteWorkItemCandidate = {
    key: 'github:pr:org/chatdemo#42', externalId: 'github_pr:org/chatdemo#42', displayRef: '#42',
    provider: 'github', owner: 'org', repoName: 'chatdemo', projectOrRepo: 'org/chatdemo', number: 42,
    title: '修复重连', kind: 'pr', severity: 'high', state: 'open', relation: 'mine', anomaly: 'ci_failed',
    isClosed: false, isMerged: false, isDraft: false, headSha: 'a'.repeat(40), branch: null, targetBranch: null,
    failedCheckNames: ['test-win'], ciChecks: ['github:pr:org/chatdemo#42'], ciObservedAt: now,
    dueDate: null, reviewerNotice: null, workspaceRoot: root, linkedCardId: null, updatedAt: now,
    webUrl: 'https://github.com/org/chatdemo/pull/42',
  };
  const notices: string[] = [];
  const prompts: string[] = [];
  const passes: { key: string; at: number }[] = [];
  let reads = 0;
  let failQueue = false;
  let duringScan: (() => Promise<void>) | undefined;
  setBotLookAroundDriversForTests({
    isDesktop: () => true, isWindowFocused: () => false, getQuietHours: () => null, now: () => now,
    readRemoteRadar: () => ({
      githubConnected: true, githubViewerLogin: 'alice', githubRepoCount: 1, adoConnected: false, adoError: null,
      items: [{ ...pr }], untrackedItems: [], cardPulses: {}, actionableCount: 1, fetchedAt: now,
      passedCiChecks: passes.length ? passes : pr.anomaly === null ? [{ key: pr.key, at: now + 1 }] : [],
    }),
    startBotSession: async ({ botId }) => ({
      botId, engineKind: chief.engineKind, targetKind: 'codex_thread', sessionRef: 'thread:ci-42', homeDir: root,
    }),
    runCodexAutomation: async ({ text }) => { prompts.push(text); await duringScan?.(); return { text: 'NOOP' }; },
    notify: async ({ title, body }) => { notices.push(title + ' ' + body); return true; },
    scheduleVeto: async (input) => {
      if (failQueue) { failQueue = false; throw new Error('SQLITE_BUSY'); }
      return useBotTrust.getState().enqueueVeto(scope, input);
    },
    fetchGithubPrFailedChecks: async ({ owner, repo, number }) => {
      reads++;
      return { owner, repo, prNumber: number, prTitle: pr.title, headRef: 'fix/chat', headSha: pr.headSha!,
        totalChecks: 1, failedChecks: [{ name: 'test-win', conclusion: 'failure', status: 'completed',
          logTail: 'FAIL reconnect.test.ts:42 expected 1 notification, received 2', logTruncated: false }] };
    },
  });
  return {
    chief, other, pr, notices, prompts, now, passes, reads: () => reads,
    failOnce: () => { failQueue = true; },
    duringScan: (fn: () => Promise<void>) => { duringScan = fn; },
    poll: (at = now) => syncRemoteRadarToProactiveLoop(scope, at),
    scan: (bot = chief) => runBotLookAround({ accountScope: scope, botId: bot.id, trigger: 'schedule', nowMs: now }),
  };
}

test('巡检生成摘要期间雷达已重试成功，只通知可取消的修复，不再重复报告故障', async () => {
  const f = fixture();
  f.failOnce();
  f.duringScan(async () => { await f.poll(); });
  await f.scan();
  await f.poll();
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /取消|cancel/);
  assert.equal(useBotTrust.getState().vetoActions.length, 1);
  assert.equal(f.prompts.length, 1);
});

test('仅建议模式下，巡检生成摘要期间被雷达收回的 CI 不再打扰，下一提交仍能提醒', async () => {
  const f = fixture();
  useBotLookAround.getState().updateSetting(scope, f.chief.id, { autoVetoEnabled: false });
  f.duringScan(async () => { f.pr.anomaly = null; await f.poll(); });
  const first = await f.scan();
  assert.equal(f.notices.length, 0);
  assert.equal(first.suggestionsAdded, 0);
  f.duringScan(async () => {});
  f.pr.anomaly = 'ci_failed';
  f.pr.headSha = 'b'.repeat(40);
  await f.scan();
  await f.poll();
  assert.equal(f.notices.length, 1);
  assert.equal(f.reads(), 2);
});

test('CI 自动修复通知不遮住同批次中需要人授权的独立工作', async () => {
  const f = fixture();
  useAcpAgents.setState({ sessions: { review: {
    sessionKey: 'review', agentName: 'Claude', status: 'waiting_approval', title: '检查发版包',
    pendingPermissions: [{ toolCall: { title: '读取报告' } }], updatedAt: Date.now(),
  } as never } });
  await f.scan();
  await f.scan();
  assert.equal(f.notices.length, 2);
  assert.match(f.notices[0], /取消|cancel/);
  assert.match(f.notices[1], /读取报告/);
  assert.doesNotMatch(f.notices[1], /修复重连/);
});

test('切换到只绑定其他仓库的 Bot，不把当前仓库的 CI 转给它处理或写进巡检提示', async () => {
  const f = fixture();
  useBotProfiles.setState({ activeBotId: f.other.id });
  await f.poll();
  await f.scan(f.other);
  await f.scan();
  assert.equal(f.reads(), 1);
  assert.equal(f.notices.length, 1);
  assert.deepEqual(useBotLookAround.getState().suggestions.map((item) => item.botId), [f.chief.id]);
  assert.doesNotMatch(f.prompts[0], /修复重连/);
});

test('手动接手 CI 保留原会话与检查来源，较新的全部通过回执只记一次，刷新后可追溯', async () => {
  const f = fixture();
  const store = useBotLookAround.getState();
  store.updateSetting(scope, f.chief.id, { autoVetoEnabled: false });
  f.pr.linkedCardId = 'task-42';
  f.pr.ciChecks = ['build:win', 'build:mac'];
  f.pr.ciObservedAt = f.now - 100;
  await f.poll();
  const first = () => useBotLookAround.getState().suggestions[0];
  const original = first();
  const started = await executeBotSuggestion({ accountScope: scope, suggestionId: original.id, mode: 'send_now' });
  assert.equal(started.ok, true);
  store.hydrate(scope, true);
  const ref = { ...original.ref, sessionKey: 'thread:ci-42' };
  assert.deepEqual(first().ref, ref);
  assert.equal(first().status, 'started');
  const resolvedAt = first().resolvedAt;
  f.pr.anomaly = null;
  f.pr.failedCheckNames = [];
  f.passes.push({ key: 'build:win', at: f.now + 1 }, { key: 'unrelated', at: f.now + 3 });
  await f.poll();
  assert.equal(first().ref?.ciPassedAt, undefined);
  f.passes.push({ key: 'build:mac', at: f.now });
  await f.poll();
  assert.equal(first().ref?.ciPassedAt, undefined);
  f.passes[2].at = f.now + 2;
  await f.poll(f.now + 4);
  const checked = first();
  f.passes[2].at = f.now + 5;
  await f.poll(f.now + 6);
  assert.deepEqual(first(), checked);
  store.hydrate(scope, true);
  assert.deepEqual(first().ref, { ...ref, ciPassedAt: f.now + 2 });
  assert.equal(first().status, 'started');
  assert.equal(first().resolvedAt, resolvedAt);
  assert.equal(f.reads(), 1);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.notices.length, 0);
});

test('接手后没有通过证据就保持等待，新版失败让旧版退役且不会把新版回执贴给旧版', async () => {
  const f = fixture();
  const store = useBotLookAround.getState();
  store.updateSetting(scope, f.chief.id, { autoVetoEnabled: false });
  await f.poll();
  const id = useBotLookAround.getState().suggestions[0].id;
  const original = () => useBotLookAround.getState().suggestions.find((s) => s.id === id)!;
  await executeBotSuggestion({ accountScope: scope, suggestionId: id, mode: 'send_now' });
  f.pr.anomaly = null;
  f.passes.push({ key: 'other', at: f.now + 1 });
  await f.poll();
  assert.equal(original().status, 'started');
  assert.equal(original().ref?.ciPassedAt, undefined);
  f.pr.anomaly = 'ci_failed';
  f.pr.ciObservedAt = f.now + 3;
  f.pr.headSha = 'b'.repeat(40);
  f.passes.push({ key: f.pr.key, at: f.now + 2 });
  await f.poll();
  assert.equal(original().status, 'expired');
  assert.equal(original().ref?.ciPassedAt, undefined);
  assert.equal(useBotLookAround.getState().suggestions.find((s) => s.status === 'open')?.ref?.headSha, f.pr.headSha);
});

test('接手 CI 不将含控制字符、截断后会指向他处的会话键落盘', async () => {
  const f = fixture();
  const store = useBotLookAround.getState();
  store.updateSetting(scope, f.chief.id, { autoVetoEnabled: false });
  await f.poll();
  const [item] = useBotLookAround.getState().suggestions;
  for (const sessionKey of ['thread\nwrong', 'x'.repeat(257), '__proto__']) {
    store.markSuggestionStatus(scope, item.id, 'started', { sessionKey });
    store.hydrate(scope, true);
    assert.deepEqual(useBotLookAround.getState().suggestions[0].ref, item.ref);
  }
});
