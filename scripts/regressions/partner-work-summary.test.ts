import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChangesSinceAwayDigest, resolveDelegationQuery } from '../../apps/web/src/agent/workDelegationContinuity';
import { buildWorkflowExecutionReport } from '../../apps/web/src/agent/workflowReport';
import { setLocalePreference } from '../../apps/web/src/i18n';
import type { NativeWorkCard, NativeWorkEvidence, WorkCardWaitState } from '../../apps/web/src/platform/desktopCommands';
import type { AcpManagedSessionState } from '../../apps/web/src/stores/acpAgents';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';

function card(waitState: WorkCardWaitState, waitReason: string | null = null, nextStep: string | null = null) {
  return { id: 'w', title: '重连后消息重复', done: false, updatedAt: 1,
    state: { waitState, waitReason, nextStep, stage: 'in_progress', goal: '只提示一次',
      requirementsVersion: 2, contentVersion: 1, acceptance: ['桌面端复测', '移动端复测'], consecutiveFailures: 0 } } as NativeWorkCard;
}

const desktop = { id: 't', kind: 'test_run', todoId: 'w', title: '桌面端通过', criterionIds: ['桌面端复测'],
  requirementsVersion: 2, contentVersion: 1, passed: true, stale: false, verifiedAt: 3 } as NativeWorkEvidence;

function inspect(work: NativeWorkCard, evidences = [desktop]) {
  useWorkLedger.setState({ cards: [work], actions: [], sessions: [], links: [], evidences });
  const result = resolveDelegationQuery('重连');
  assert.equal(result.kind, 'matched');
  const digest = buildChangesSinceAwayDigest(0);
  const report = buildWorkflowExecutionReport({ card: work, evidences });
  return [report.summary, result.summary.detail, [...digest.needsDecision, ...digest.waitingExternal, ...digest.delivered][0]?.detail];
}

test('报告、进度追问和离开摘要都给出卡住的原因、下一步及缺少的具体结果', () => {
  for (const text of inspect(card('blocked', '验收环境不可用。', '请测试组恢复环境后再复测'))) {
    assert.match(text, /验收环境不可用/);
    assert.match(text, /请测试组恢复环境后再复测/);
    assert.doesNotMatch(text, /。。|有效验证证据|结构化|阶段产物/);
  }
  for (const text of inspect(card('waiting_external', '测试组明早发结果'))) {
    assert.match(text, /测试组明早发结果/);
    assert.match(text, /移动端复测/);
    assert.doesNotMatch(text, /桌面端复测|拍板|审批/);
  }
  for (const text of inspect(card('waiting_approval', null, '向客户群发送结果'))) {
    assert.match(text, /确认|允许/);
    assert.match(text, /向客户群发送结果/);
  }
  for (const text of inspect(card('waiting_input', '先验桌面端还是移动端？'))) {
    assert.match(text, /先验桌面端还是移动端？/);
    assert.doesNotMatch(text, /？。/);
  }
});

test('只采用当前版本的最新检查，不把工作卡完成等同于交付、归档或验证通过', () => {
  const work = card('none');
  work.done = true;
  work.state.stage = 'done';
  const records = [desktop, { ...desktop, verifiedAt: 4, id: 'fail', passed: false, title: '桌面端失败' },
    { ...desktop, id: 'old', criterionIds: ['移动端复测'], contentVersion: 0 }];
  for (const text of inspect(work, records)) {
    assert.match(text, /桌面端复测/);
    assert.match(text, /未通过|没通过/);
    assert.doesNotMatch(text, /已确认完成归档|已交付|全部通过/);
  }
});

test('暂停、取消和一轮对话结束时不暗示仍在执行或已经交付', () => {
  for (const waitState of ['paused', 'canceled'] as const) {
    const report = buildWorkflowExecutionReport({ card: card(waitState) });
    assert.match(report.summary, waitState === 'paused' ? /暂停/ : /取消/);
    assert.doesNotMatch(report.summary + report.nextActions.join(''), /推进中|运行测试/);
  }
  const acpSession = { title: '确认退货', status: 'ready', turnCount: 1, plan: [], toolCalls: [], pendingPermissions: [],
    messages: [{ role: 'assistant', text: '还没收到回执。' }] } as unknown as AcpManagedSessionState;
  const report = buildWorkflowExecutionReport({ acpSession });
  assert.match(report.summary, /还没收到回执。/);
  assert.doesNotMatch(report.summary + report.nextActions.join(''), /。。|已完成|归档|最终结果/);
});

test('英文进度汇报和离开摘要使用当前语言，保留具体原因和动作', () => {
  setLocalePreference('en-US');
  try {
    const work = card('blocked', 'The test device is offline.', 'Reconnect the test device.');
    work.title = 'Reconnect';
    work.state.acceptance = [];
    const report = buildWorkflowExecutionReport({ card: work });
    useWorkLedger.setState({ cards: [work], actions: [], sessions: [], links: [], evidences: [] });
    for (const text of [report.summary, buildChangesSinceAwayDigest(0).needsDecision[0].detail]) {
      assert.match(text, /test device is offline/);
      assert.match(text, /Reconnect the test device/);
      assert.doesNotMatch(text, /[\u4e00-\u9fff]|\.\./);
    }
  } finally {
    setLocalePreference('zh-CN');
  }
});
