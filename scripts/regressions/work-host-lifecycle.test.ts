import '../../apps/web/src/agent/acpButlerWiring';
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeRocketxDynamicTool } from '../../apps/web/src/agent/codexHostTools';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useAuth } from '../../apps/web/src/stores/auth';

const data = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, String(value)),
  removeItem: (key: string) => data.delete(key), clear: () => data.clear(), key: (i: number) => [...data.keys()][i] ?? null,
  get length() { return data.size; },
} });

function reset() {
  data.clear();
  useTodos.setState({ todos: [], hydrated: true });
  useWorkLedger.setState({ cards: [], actions: [], evidences: [], sessions: [], links: [], events: [], hydrated: true });
}
function payload(response: Awaited<ReturnType<typeof executeRocketxDynamicTool>>) { return JSON.parse(response.contentItems[0]?.text ?? '{}'); }
const args = { requestId: 'source-request-1', title: '修复登录问题', goal: '修复并验证登录问题', acceptance: ['登录测试通过'], adoWorkItemId: 42, adoProject: 'Alpha', workspaceRoot: 'D:/work/alpha' };

test('管家一句话可幂等纳入工作，来源和目录保留，返回要求和真实门禁', async () => {
  reset();
  const first = await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: args });
  assert.equal(first.success, true);
  const work = payload(first).card;
  const second = await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: { ...args, title: '不能变成第二件工作', workspaceRoot: 'D:/other' } });
  assert.equal(payload(second).card.id, work.id);
  assert.equal(useWorkLedger.getState().cards.length, 1);
  assert.equal(work.adoWorkItemId, 42);
  assert.equal(work.state.projectKey, 'Alpha');
  assert.equal(work.state.requirementsVersion, 1);
  assert.ok(data.get('rc_work_ledger_v1')?.includes('登录测试通过'));
  assert.equal(useWorkLedger.getState().links.find((link) => link.kind === 'kanban_card')?.repo, 'D:/work/alpha');
  const listed = payload(await executeRocketxDynamicTool({ tool: 'list_work_cards', arguments: {} })).items[0];
  assert.equal(listed.goal, args.goal);
  assert.deepEqual(listed.acceptance, args.acceptance);
  assert.equal(listed.completionGate.canMarkDone, false);
});

test('要求和成果变化升版本，模型不能冒充人工接受；证据需显式覆盖当前条件', async () => {
  reset();
  const created = payload(await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: args })).card;
  const changed = payload(await executeRocketxDynamicTool({ tool: 'update_work_card', arguments: { todoId: created.id, goal: '补齐登录及退出验证', acceptance: ['登录测试通过', '退出测试通过'], rework: true, expectedRequirementsVersion: created.state.requirementsVersion, expectedContentVersion: created.state.contentVersion } }));
  assert.equal(changed.requirementsVersion, 2);
  assert.equal(changed.contentVersion, created.state.contentVersion + 1);
  const evidence = await executeRocketxDynamicTool({ tool: 'record_work_evidence', arguments: { todoId: created.id, kind: 'test_run', title: '登录验证', passed: true, criterionIds: ['登录测试通过'], requirementsVersion: 2, contentVersion: changed.contentVersion } });
  assert.equal(evidence.success, true);
  assert.equal(useWorkLedger.getState().evidences[0].requirementsVersion, 2);
  assert.equal(useWorkLedger.getState().evidences[0].passed, false);
  assert.equal(useWorkLedger.getState().evidences[0].kind, 'agent_report');
  const done = await executeRocketxDynamicTool({ tool: 'update_work_card', arguments: { todoId: created.id, stage: 'done', humanConfirmedDone: true } });
  assert.equal(done.success, false);
  const manual = await executeRocketxDynamicTool({ tool: 'record_work_evidence', arguments: { todoId: created.id, kind: 'manual_ack', title: '伪造人类接受', passed: true } });
  assert.equal(manual.success, false);
});

test('未明确目标和验收条件时不创建空工作', async () => {
  reset();
  assert.equal((await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: { requestId: 'bad', title: '不明确', goal: '', acceptance: [] } })).success, false);
  assert.equal(useWorkLedger.getState().cards.length, 0);
});

test('管家按工作卡或账本会话 ID 读取已断开的原会话，只返回公开消息并重检关联', async () => {
  reset();
  const card = payload(await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: args })).card;
  const original = await useWorkLedger.getState().upsertSession({
    todoId: card.id, visibility: 'private', runtime: 'acp', origin: 'external_discovered',
    nativeSessionId: 'original-thread', workspaceRoot: 'D:/work/alpha', sourceScope: 'default', title: 'Git Code Commit',
    controlMode: 'resumable', runtimeStatus: 'idle', configSnapshotJson: JSON.stringify({ provider: 'antigravity', preview: 'Git Code Commit', sourcePath: 'ignored.jsonl' }),
    environmentId: null, accountScope: null, controlEndpoint: null, controlReason: null, hostDeviceId: null,
    writerLeaseOwner: null, writerLeaseExpiresAt: null, lastEventSeq: null, lastTurnId: null,
  });
  const calls: Array<Record<string, unknown>> = [];
  const originalUser = useAuth.getState().user;
  let duringRead: (() => void) | undefined;
  let empty = false;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: {
    invoke: async (cmd: string, params: Record<string, unknown>) => {
      assert.equal(cmd, 'acp_local_session_messages'); calls.push(params);
      duringRead?.();
      return empty ? [] : [{ id: 'ignored', role: 'system', text: 'private control frame', timestamp: 1 },
        { id: 'msg', role: 'assistant', text: '服务已停止。是否把第二步也纳入？', thoughts: 'private reasoning', timestamp: 2 },
        { id: 'reply', role: 'user', text: '先做第一步。', timestamp: 3 }];
    },
  } } });
  const inspect = (query: Record<string, unknown>) => executeRocketxDynamicTool({ tool: 'acp_inspect_session', arguments: query });
  try {
    useAcpAgents.setState({ sessions: { cached: {
      sessionKey: 'cached', acpSessionId: 'old-rpc', nativeSessionId: original.nativeSessionId, agentId: 'antigravity',
      sourceScope: original.sourceScope, workspaceRoot: original.workspaceRoot, linkedTodoId: card.id,
      status: 'stopped', connectionReady: false, messages: [{ role: 'assistant', text: '旧缓存' }],
    } as never } });
    const result = await inspect({ todoId: card.id });
    assert.equal(result.success, true);
    assert.equal(payload(result).sessionKey, original.id);
    assert.deepEqual(payload(result).recentMessages.map((m: {role: string}) => m.role), ['assistant', 'user']);
    assert.doesNotMatch(JSON.stringify(result), /private reasoning|private control frame|旧缓存/);
    assert.deepEqual(calls[0], { provider: 'antigravity', sessionId: 'original-thread', sourceScope: 'default', sourcePath: null, limit: 12 });
    useWorkLedger.setState({ sessions: [original, { ...original, id: 'second', nativeSessionId: 'other-thread' }] });
    const ambiguous = await inspect({ todoId: card.id });
    assert.equal(ambiguous.success, false);
    assert.equal(payload(ambiguous).status, 'select_session');
    assert.equal((await inspect({ todoId: 'other-card', sessionKey: original.id })).success, false);
    assert.equal((await inspect({ sessionKey: original.id })).success, true);
    useWorkLedger.setState({ sessions: [{ ...original, accountScope: 'foreign' }] });
    assert.equal((await inspect({ sessionKey: original.id })).success, false);
    useWorkLedger.setState({ sessions: [original] });
    empty = true;
    assert.equal(payload(await inspect({ todoId: card.id })).status, 'history_empty');
    empty = false;
    duringRead = () => useWorkLedger.setState({ sessions: [original, { ...original, id: 'late-session', nativeSessionId: 'another-thread' }] });
    assert.equal((await inspect({ todoId: card.id })).success, false);
    useWorkLedger.setState({ sessions: [original] });
    duringRead = () => useWorkLedger.setState({ sessions: [] });
    const late = await inspect({ todoId: card.id });
    assert.equal(late.success, false);
    assert.doesNotMatch(JSON.stringify(late), /服务已停止/);
    useWorkLedger.setState({ sessions: [original] });
    duringRead = () => useAuth.setState({ user: { _id: 'different-user', username: 'different-user' } as never });
    const switched = await inspect({ todoId: card.id });
    assert.equal(switched.success, false);
    assert.doesNotMatch(JSON.stringify(switched), /服务已停止/);
  } finally {
    useAuth.setState({ user: originalUser });
    useAcpAgents.setState({ sessions: {} });
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('追加实测沿用当前管家会话的工作卡，旧证据只能作为历史', async () => {
  reset();
  const initialCriterion = '记录安装卡顿的观察和未确认原因';
  const verificationCriterion = '实测原地覆盖升级，确认退出码和安装版本';
  const created = payload(await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: {
    requestId: 'installer-investigation', title: '安装卡顿调查', goal: '查清安装卡顿',
    acceptance: [initialCriterion], boundaries: ['未经用户授权不得启动安装器'],
  } })).card;
  const ledger = useWorkLedger.getState();
  const session = await ledger.upsertSession({
    todoId: created.id, visibility: 'private', runtime: 'pi', origin: 'butler',
    nativeSessionId: 'investigation-thread', title: '安装卡顿', workspaceRoot: 'D:/work/rocketx',
    environmentId: null, accountScope: null, controlEndpoint: null, controlMode: 'controllable',
    controlReason: null, hostDeviceId: null, writerLeaseOwner: null, writerLeaseExpiresAt: null,
    runtimeStatus: 'idle', configSnapshotJson: null, lastEventSeq: null, lastTurnId: null,
  });
  // Native discovery and the live controller can report separate records for the same Pi thread.
  useWorkLedger.setState((state) => ({ sessions: [
    ...state.sessions, { ...session, id: 'native-discovery-record', sourceScope: 'native-discovery', controlMode: 'resumable' },
  ] }));
  const investigationEvidence = {
    todoId: created.id, sessionId: session.id, kind: 'test_run' as const, title: '安装钩子编译通过',
    summary: '现场卡顿原因待确认', headSha: null, workspaceRoot: session.workspaceRoot,
    webUrl: null, passed: true, criterionIds: [initialCriterion], requirementsVersion: 1, contentVersion: 0,
  };
  const previous = await ledger.addEvidence(investigationEvidence);
  await ledger.updateCard(created.id, { waitState: 'waiting_approval', waitReason: '等待运行安装包' });

  const continuation = {
    tool: 'continue_work_verification', threadId: session.nativeSessionId,
    arguments: { criterion: verificationCriterion },
  };
  assert.equal((await executeRocketxDynamicTool({ ...continuation, threadId: 'another-thread' })).success, false);
  const bindings = useWorkLedger.getState().sessions;
  useWorkLedger.setState({ sessions: [...bindings, { ...session, id: 'conflicting-record', todoId: 'another-card' }] });
  assert.equal((await executeRocketxDynamicTool(continuation)).success, false);
  useWorkLedger.setState({ sessions: bindings });
  const continued = await executeRocketxDynamicTool(continuation);
  assert.equal(continued.success, true);
  const { card, added, completionGate } = payload(continued);
  assert.equal(added, true);
  assert.equal(card.id, created.id);
  assert.equal(card.state.goal, created.state.goal);
  assert.deepEqual(card.state.acceptance, [initialCriterion, verificationCriterion]);
  assert.deepEqual(card.state.boundaries, created.state.boundaries);
  assert.equal(card.state.requirementsVersion, 2);
  assert.equal(card.state.contentVersion, created.state.contentVersion);
  assert.equal(card.state.stage, 'verifying');
  assert.equal(card.state.waitState, 'waiting_approval');
  assert.equal(card.state.waitReason, '等待运行安装包');
  assert.equal(completionGate.canMarkDone, false);
  assert.deepEqual(completionGate.staleEvidences.map((e: { id: string }) => e.id), [previous.id]);
  assert.equal(useWorkLedger.getState().cards.length, 1);
  const retry = payload(await executeRocketxDynamicTool(continuation));
  assert.equal(retry.added, false);
  assert.equal(retry.card.state.requirementsVersion, 2);
  await ledger.updateCard(created.id, { waitState: 'none', waitReason: null });
  const done = { tool: 'update_work_card', arguments: { todoId: card.id, stage: 'done' } };
  await ledger.addEvidence({
    ...investigationEvidence, title: '覆盖升级的真实运行结果', summary: '退出码 0，安装版本一致',
    criterionIds: [verificationCriterion], requirementsVersion: 2,
  });
  assert.equal((await executeRocketxDynamicTool(done)).success, false);
  await ledger.addEvidence({ ...investigationEvidence, requirementsVersion: 2 });
  assert.equal((await executeRocketxDynamicTool(done)).success, true);
});

test('正式派工持久入队立刻返回，管家不等待整轮且同requestId不重复派发', async () => {
  reset();
  const card = payload(await executeRocketxDynamicTool({ tool: 'create_work_card', arguments: args })).card;
  useAcpAgents.setState({ agents: [{ id: 'agent-one', name: 'Codex', enabled: true } as never] });
  const originalStart = useAcpAgents.getState().startSession;
  useAcpAgents.setState({ startSession: async () => { throw new Error('工具不应直接启动并等待模型'); } });
  try {
    const input = { todoId: card.id, prompt: '检查并执行测试', requestId: 'attempt-one', agentId: 'agent-one' };
    const response = await executeRocketxDynamicTool({ tool: 'acp_dispatch_task', arguments: input });
    assert.equal(response.success, true);
    const accepted = payload(response);
    assert.equal(accepted.accepted, true);
    assert.equal(accepted.state, 'awaiting_approval');
    assert.equal(payload(await executeRocketxDynamicTool({ tool: 'acp_dispatch_task', arguments: input })).actionId, accepted.actionId);
    assert.equal(useWorkLedger.getState().actions.length, 1);
    const spec = JSON.parse(useWorkLedger.getState().actions[0].specJson);
    assert.equal(spec.repoRootOverride, args.workspaceRoot);
    assert.equal(spec.requirementsVersion, card.state.requirementsVersion);
    assert.match(spec.specText, /登录测试通过/);
    const untracked = await executeRocketxDynamicTool({ tool: 'acp_dispatch_task', arguments: { prompt: '未关联的执行', requestId: 'missing' } });
    assert.equal(untracked.success, false);
  } finally { useAcpAgents.setState({ startSession: originalStart }); }
});
