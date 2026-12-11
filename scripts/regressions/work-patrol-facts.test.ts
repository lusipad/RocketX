import assert from 'node:assert/strict';
import test from 'node:test';
import type { NativeWorkCard, NativeWorkEvidence, NativeWorkSessionRecord } from '../../apps/web/src/platform/desktopCommands';
import { readWorkPatrolFacts } from '../../apps/web/src/agent/workPatrolFacts';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useAuth } from '../../apps/web/src/stores/auth';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';

const scope = resolveButlerAccountScope();
const card = { id: 'card', done: false, state: { stage: 'verifying', waitState: 'none', requirementsVersion: 2, contentVersion: 3,
  goal: '核对交付', acceptance: ['构建成功', '现场复测', '人工验收', '交付报告'] } } as NativeWorkCard;
const session = { id: 'session', todoId: card.id, runtime: 'acp', nativeSessionId: 'original', sourceScope: 'default',
  workspaceRoot: 'D:/fixture', accountScope: scope, runtimeStatus: 'idle', configSnapshotJson: '{"provider":"antigravity"}' } as NativeWorkSessionRecord;
const question = { id: 'q', role: 'assistant', text: '请确认：\n- 现在发布吗？\n- 是否同时升级官网？', timestamp: 1 };
const base = { id: 'ok', todoId: card.id, kind: 'test_run', title: '构建', passed: true, stale: false, verifiedAt: 1,
  requirementsVersion: 2, contentVersion: 3, criterionIds: ['构建成功', '现场复测'] } as NativeWorkEvidence;
function seed() {
  useAcpAgents.setState({sessions: {}});
  useWorkLedger.setState({ cards: [card], sessions: [session], evidences: [base,
    { ...base, id: 'fail', passed: false, verifiedAt: 2, criterionIds: ['现场复测'] },
    { ...base, id: 'old-version', verifiedAt: 3, requirementsVersion: 1 },
    { ...base, id: 'stale', verifiedAt: 4, stale: true },
    { ...base, id: 'human', kind: 'manual_ack', verifiedAt: 5, criterionIds: ['人工验收', '交付报告'], acceptanceScope: ['人工验收'], acceptedBy: 'operator' },
    { ...base, id: 'self-report', kind: 'agent_report', verifiedAt: 6, criterionIds: ['交付报告'] },
  ] });
}

test('巡检从同一在办卡的最后公开提问取决策，逐项反映最新有效证据', async () => {
  seed();
  const result = await readWorkPatrolFacts(card.id, scope, async (input) => {
    assert.deepEqual(input, { provider: 'antigravity', sessionId: 'original', sourceScope: 'default', limit: 1 });
    return [question];
  });
  assert.deepEqual(result?.decision, { sessionId: session.id, question: '现在发布吗？ 是否同时升级官网？' });
  assert.equal(result.historyStatus, 'read');
  assert.deepEqual(result.acceptance, [
    { criterion: '构建成功', status: 'passed', evidenceId: 'ok' }, { criterion: '现场复测', status: 'failed', evidenceId: 'fail' },
    { criterion: '人工验收', status: 'passed', evidenceId: 'human' }, { criterion: '交付报告', status: 'missing', evidenceId: null },
  ]);
});

test('用户已答、原会话运行中、暂停或不同来源时不产生待决提醒', async () => {
  seed();
  assert.equal((await readWorkPatrolFacts(card.id, scope, async () => [question, { ...question, role: 'user', text: '做第一步。' }]))?.decision, null);
  useWorkLedger.setState({ sessions: [{ ...session, runtimeStatus: 'running' }] });
  assert.equal((await readWorkPatrolFacts(card.id, scope, async () => [question]))?.decision, null);
  useWorkLedger.setState({ sessions: [session], cards: [{ ...card, state: { ...card.state, waitState: 'paused' } }] });
  assert.equal((await readWorkPatrolFacts(card.id, scope, async () => [question]))?.decision, null);
  seed();
  useWorkLedger.setState({ sessions: [session, { ...session, id: 'second', nativeSessionId: 'different' }] });
  let reads = 0;
  const result = await readWorkPatrolFacts(card.id, scope, async () => { reads++; return [question]; });
  assert.equal(reads, 0);
  assert.equal(result?.historyStatus, 'ambiguous');
  assert.equal(result?.decision, null);
});

test('原文中的示例、自查问题、自答保持安静，真实停工说明随待定范围显示', async () => {
  seed();
  for (const text of [
    '为什么构建失败了？', '是否发布成功？', '请确认：要不要我先检查发布日志？',
    '示例：\n请你确认：\n是否批准部署？', '是否批准发布？\n答案是：不需要发布。',
    '是否先部署？\n我会自行核对日志。', '是否批准发布？\n不用你回复。',
  ]) assert.equal((await readWorkPatrolFacts(card.id, scope, async () => [{ ...question, text }]))?.decision, null, text);
  const text = '服务已中断，正在等待后续安排。\n需要你确认：\n- 现在开始改第一步吗？内容是：改为扫码续看。\n- 第二步（网页登录）要一起做吗？\n你确认后我开始改。';
  const facts = await readWorkPatrolFacts(card.id, scope, async () => [{ ...question, text }]);
  assert.deepEqual(facts?.decision, { sessionId: session.id, reason: '服务已中断，正在等待后续安排。', question: '改为扫码续看，现在开始改第一步吗？ 第二步（网页登录）要一起做吗？' });
  const deadline = await readWorkPatrolFacts(card.id, scope, async () => [{ ...question, text: '请你拍板：\n截止日期定在周五吗？' }]);
  assert.equal(deadline?.decision?.question, '截止日期定在周五吗？');
});

test('真实未答权限请求优先于正在运行标记，较新 diff 失败推翻旧通过证据', async () => {
  seed();
  useWorkLedger.setState((state) => ({ sessions: [{ ...session, runtimeStatus: 'running' }], evidences: [
    ...state.evidences, { ...base, id: 'diff-fail', kind: 'diff_check', passed: false, verifiedAt: 7, criterionIds: ['构建成功'] },
  ] }));
  useAcpAgents.setState({ sessions: { live: { linkedTodoId: card.id, sessionKey: 'live', acpSessionId: 'rpc', nativeSessionId: session.nativeSessionId,
    sourceScope: session.sourceScope, workspaceRoot: session.workspaceRoot, accountScope: scope, agentId: 'antigravity', connectionReady: true, status: 'running',
    pendingPermissions: [{ sessionId: 'rpc', requestId: 'request', toolCall: { title: 'Deploy release 1.2' } }], messages: [],
  } as never } });
  const facts = await readWorkPatrolFacts(card.id, scope, async () => { throw Error('不应读取历史'); });
  assert.match(facts?.decision?.question ?? '', /Deploy release 1.2/);
  assert.deepEqual(facts?.acceptance[0], { criterion: '构建成功', status: 'failed', evidenceId: 'diff-fail' });
});

test('巡检读取中换绑、推进轮次、修订目标或切换账号，旧问题不落回执', async () => {
  seed();
  const moved = await readWorkPatrolFacts(card.id, scope, async () => {
    useWorkLedger.setState({ sessions: [{ ...session, todoId: null }] }); return [question];
  });
  assert.equal(moved?.decision, null);
  seed();
  const answered = await readWorkPatrolFacts(card.id, scope, async () => {
    useWorkLedger.setState({ sessions: [{ ...session, lastTurnId: 'newer' }] }); return [question];
  });
  assert.equal(answered?.decision, null);
  seed();
  assert.equal(await readWorkPatrolFacts(card.id, scope, async () => {
    useWorkLedger.setState({ cards: [{ ...card, state: { ...card.state, requirementsVersion: 3 } }] }); return [question];
  }), null);
  seed();
  const originalUser = useAuth.getState().user;
  try {
    assert.equal(await readWorkPatrolFacts(card.id, scope, async () => {
      useAuth.setState({ user: { _id: 'someone-else' } as never }); return [question];
    }), null);
  } finally { useAuth.setState({ user: originalUser }); }
});
