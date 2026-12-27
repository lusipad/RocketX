import assert from 'node:assert/strict';
import test from 'node:test';
import '../../apps/web/src/agent/acpButlerWiring';
import { approveDecisionItem, dispatchPotetoGoal, openDecisionOrigin } from '../../apps/web/src/agent/ketchupActions';
import { startBotSession } from '../../apps/web/src/agent/botOrchestrationRuntime';
import { BUILTIN_BUTLER_BOT_ID as chief } from '../../apps/web/src/lib/botProfiles';
import { buildKetchupFeed } from '../../apps/web/src/lib/ketchupFeed';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useBotLookAround } from '../../apps/web/src/stores/botLookAround';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { useButlerCognition } from '../../apps/web/src/stores/butlerCognition';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import { resetCodexWorkspaceForTests, setCodexWorkspaceControllerFactory, useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';
import { useUI } from '../../apps/web/src/stores/ui';

const scope = resolveButlerAccountScope();
const ask = '请排查重连后重复通知的原因，修复后复测。';

test.beforeEach(async ctx => {
  const storage = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  const acp = useAcpAgents.getState();
  const ui = useUI.getState();
  ctx.after(async () => {
    useAcpAgents.setState(acp);
    useUI.setState(ui);
    await resetCodexWorkspaceForTests();
    useBotProfiles.getState().resetForScope(scope);
    useBotLookAround.getState().resetForScope(scope);
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  await useBotProfiles.getState().hydrateBots(scope);
  useUI.setState({ module: 'butler-view', butlerView: 'ketchup' });
  useButlerCognition.getState().hydrate(true);
  useBotLookAround.getState().hydrate(scope);
  useBotLookAround.getState().upsertSuggestions(scope, chief, [{
    dedupeKey: 'radar:ci_failed:github:pr:demo#42:abc1234',
    source: 'github', kind: 'ci_failed', severity: 'high',
    title: '重连检查未通过', why: '同一条通知收到了两次', ask,
  }]);
});

function decisions() {
  return buildKetchupFeed({ nowMs: Date.now(), bots: useBotProfiles.getState().bots,
    suggestions: useBotLookAround.getState().suggestions, insights: useButlerCognition.getState().insights }).decisions;
}

async function bindAcp(status: 'waiting_approval' | 'running' | 'ready') {
  const sent: string[] = [];
  await useBotProfiles.getState().updateBot(scope, { botId: chief, engineKind: 'acp', engineAgentId: 'agent', activeAcpSessionKey: 'assigned' });
  useAcpAgents.setState({
    agents: [{ id: 'agent', enabled: true } as never],
    sessions: { assigned: { sessionKey: 'assigned', accountScope: scope, agentId: 'agent',
      status, pendingPermissions: [], queuedPrompts: [] } as never },
    sendPrompt: async (_key, text) => { sent.push(text); return { stopReason: 'end_turn' }; },
  });
  return sent;
}

test('ACP 已在等授权时，修复保留在简报，空闲重试只发送一次并打开对应会话', async () => {
  const sent = await bindAcp('waiting_approval');
  const item = decisions()[0];
  const approve = () => approveDecisionItem({ accountScope: scope, item });
  assert.deepEqual(await approve(), { ok: false, reason: 'session_busy' });
  assert.equal(useUI.getState().butlerView, 'ketchup');
  assert.equal(useAcpAgents.getState().sessions.assigned.queuedPrompts?.length, 0);
  assert.equal(decisions()[0].id, item.id);
  assert.equal(sent.length, 0);
  useAcpAgents.setState(s => ({ sessions: { assigned: { ...s.sessions.assigned, status: 'ready' } } }));
  const results = await Promise.all([approve(), approve()]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].endsWith(ask));
  assert.equal(useUI.getState().module, 'team');
  assert.equal(useUI.getState().teamTab, 'runtimes');
  assert.equal(useAcpAgents.getState().activeSessionKey, 'assigned');
  assert.equal(decisions().length, 0);
  const [suggestion] = useBotLookAround.getState().suggestions;
  const nowMs = Date.now();
  const feed = buildKetchupFeed({ nowMs, suggestions: [suggestion] });
  assert.equal(feed.shipped[0]?.source, 'ci_handoff');
  assert.equal(feed.shipped[0].sessionKey, 'assigned');
  const longKey = 'session-' + 'q'.repeat(192);
  const withKey = (sessionKey: string) => buildKetchupFeed({ nowMs, suggestions: [{ ...suggestion, ref: { sessionKey } }] });
  assert.equal(withKey(longKey).shipped[0].sessionKey, longKey);
  assert.equal(withKey('z'.repeat(257)).shipped.length, 0);
  useUI.setState({ module: 'butler-view', butlerView: 'ketchup' });
  await openDecisionOrigin({ accountScope: scope, item: feed.shipped[0] });
  assert.equal(useUI.getState().module, 'team');
  assert.equal(useUI.getState().teamTab, 'runtimes');
  assert.equal(sent.length, 1);
  const checked = { ...suggestion, ref: { ...suggestion.ref, ciPassedAt: nowMs + 100 } };
  const result = buildKetchupFeed({ nowMs: nowMs + 200, suggestions: [checked] });
  assert.equal(result.shipped[0]?.source, 'ci_passed');
  assert.equal(result.shipped[0].canRollback, false);
  assert.equal(buildKetchupFeed({ nowMs: nowMs + 26 * 3600000, suggestions: [checked] }).shipped.length, 0);
});

test('洞察快捷选项同样不打断现有任务，忙时不写草稿、不记已处理', async () => {
  const sent = await bindAcp('running');
  useButlerCognition.getState().surfaceInsight({ title: '是否先验桌面端？', kind: 'decision', summary: '仅有一台设备',
    suggestedActions: [{ label: '先验桌面端', prompt: '请先验证桌面端' }] });
  const item = decisions().find(d => d.sourceKind === 'insight')!;
  const approve = () => approveDecisionItem({ accountScope: scope, item, quickChoice: '先验桌面端' });
  assert.deepEqual(await approve(), { ok: false, reason: 'session_busy' });
  assert.equal(useUI.getState().butlerView, 'ketchup');
  assert.equal(useButlerCognition.getState().insights[0].status, 'unread');
  assert.equal(useCodexWorkspace.getState().composerDraft, '');
  useAcpAgents.setState(s => ({ sessions: { assigned: { ...s.sessions.assigned, status: 'ready' } } }));
  assert.ok((await approve()).ok);
  assert.equal(useUI.getState().module, 'team');
  assert.equal(useUI.getState().teamTab, 'runtimes');
  assert.equal(useButlerCognition.getState().insights[0].status, 'acted');
  assert.ok(sent[0].endsWith('请先验证桌面端'));
});

test('手写回答保留问题上下文，不能被同名快捷操作替换，成功前不消单', async () => {
  const sent = await bindAcp('running');
  const title = '周五可以验收吗？';
  useButlerCognition.getState().surfaceInsight({ title, kind: 'decision', summary: '周四会议室已被预订。',
    suggestedActions: [{ label: '改到周五', prompt: '直接发给全体人员' }] });
  const item = decisions().find(d => d.sourceKind === 'insight')!;
  const reply = (replyText: string) => approveDecisionItem({ accountScope: scope, item, replyText });
  assert.equal((await reply(' ')).ok, false);
  assert.equal((await reply('password=Abcd1234_xyz123456')).ok, false);
  assert.equal((await reply('改到周五')).reason, 'session_busy');
  assert.equal(useButlerCognition.getState().insights[0].status, 'unread');
  useAcpAgents.setState(s => ({ sessions: { assigned: { ...s.sessions.assigned, status: 'ready' } } }));
  assert.equal((await reply('改到周五')).ok, true);
  assert.equal(useButlerCognition.getState().insights[0].status, 'acted');
  assert.ok(sent[0].includes(title));
  assert.match(sent[0], /周四会议室已被预订/);
  assert.match(sent[0], /改到周五/);
  assert.doesNotMatch(sent[0], /直接发给全体人员/);
  assert.equal((await reply('再答一次')).ok, false);
  assert.equal(sent.length, 1);
});

test('简报底部的新目标在助手忙时原地待重试，成功后进入正确的 ACP 会话', async () => {
  const sent = await bindAcp('running');
  const submit = () => dispatchPotetoGoal({ accountScope: scope, botId: chief, goal: ask, mode: 'confirm' });
  assert.deepEqual(await submit(), { ok: false, reason: 'session_busy' });
  assert.equal(useUI.getState().butlerView, 'ketchup');
  assert.equal(useAcpAgents.getState().sessions.assigned.queuedPrompts?.length, 0);
  useAcpAgents.setState(s => ({ sessions: { assigned: { ...s.sessions.assigned, status: 'ready' } } }));
  assert.ok((await submit()).ok);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes(ask));
  assert.equal(useUI.getState().module, 'team');
  assert.equal(useUI.getState().teamTab, 'runtimes');
  assert.equal(useAcpAgents.getState().activeSessionKey, 'assigned');
});

test('简报不会把 CI 修复插入无关的 Pi 任务，既有对话追问仍按原策略执行', async ctx => {
  const root = 'D:/butler-home';
  const sent: string[] = [];
  const restore = setCodexWorkspaceControllerFactory(() => ({
    currentWorkspaceRoot: root,
    connect: async () => ({ models: [{ model: 'test', isDefault: true, supportedReasoningEfforts: [] }], skills: [] }),
    startThread: async () => ({ id: 'meeting', cwd: root }),
    listThreads: async () => [], readThread: async () => ({ turns: [] }),
    startTurn: async () => 'turn',
    steerTurn: async (_id: string, _turn: string, input: { text: string }[]) => { sent.push(input[0].text); },
    stop: async () => undefined,
  } as never));
  ctx.after(restore);
  useCodexWorkspace.setState({ scope, workspaceRoot: root, butlerWorkspaceRoot: root });
  const ws = useCodexWorkspace.getState();
  await ws.connect({ refreshThreads: false });
  await ws.startThread('会议');
  await ws.send('准备明天的会议议程');
  const result = await approveDecisionItem({ accountScope: scope, item: decisions()[0] });
  assert.deepEqual(result, { ok: false, reason: 'session_busy' });
  assert.equal(sent.length, 0);
  assert.equal(decisions().length, 1);
  assert.equal(useUI.getState().butlerView, 'ketchup');
  await startBotSession({ accountScope: scope, botId: chief, initialPrompt: '会议改到下午' });
  assert.ok(sent[0].endsWith('会议改到下午'));
});
