import assert from 'node:assert/strict';
import test from 'node:test';
import type { RcMessage } from '@rcx/rc-client';
import { choicePassages, followupContext, isFollowupModelConfigError, parseChoiceResolution, parseFollowupDecision } from '../../apps/web/src/agent/messageFollowupDecision';

function message(_id: string, msg: string, tmid?: string, rid = 'feedback'): RcMessage {
  return { _id, rid, tmid, msg, ts: { $date: 1 }, u: { _id: 'u1', username: 'alice' } };
}

const source = message('issue', '请跟进通知问题', 'discussion');
const context = followupContext({
  source, ownerId: 'owner',
  messages: [
    message('discussion', '关于客户端通知'),
    message('in-progress', '已经开始排查。', 'discussion'),
    message('evidence', '桌面和手机复测都已通过。', 'discussion'),
    message('other', '其他项目的结果', 'unrelated'),
    message('foreign', '其他房间的结果', 'discussion', 'different-room'),
  ],
});

test('模型配置报错透过本地化 RPC 包装可辨认，临时网络错误保留重试', () => {
  assert.ok(isFollowupModelConfigError(new Error('请求失败 -32000: FOLLOWUP_MODEL_CONFIG: 缺少凭据')));
  assert.equal(isFollowupModelConfigError(new Error('Pi 请求超时')), false);
});

test('跟进只把选中消息和同一群的原话题交给模型，结论只能引用该话题内可见内容', () => {
  assert.deepEqual(context.messages.map((m) => m.id), ['issue', 'discussion', 'in-progress', 'evidence']);
  const decision = { kind: 'conclusion', text: '桌面和手机均复测通过。', evidenceIds: ['evidence'] };
  assert.deepEqual(parseFollowupDecision(JSON.stringify(decision), context), decision);
  for (const evidenceIds of [[], ['unknown'], ['other'], ['foreign'], ['evidence', 'other']]) {
    assert.throws(() => parseFollowupDecision(JSON.stringify({ ...decision, evidenceIds }), context));
  }
  assert.throws(() => parseFollowupDecision('not json', context));
});

test('普通进展保持安静；需要本人决定才提问，相同问题不会重复发布', () => {
  const silent = { kind: 'wait' };
  const ask = { kind: 'decision', text: '两组方案你选哪一个？', evidenceIds: ['issue'] };
  assert.deepEqual(parseFollowupDecision(JSON.stringify(silent), context), silent);
  assert.deepEqual(parseFollowupDecision(JSON.stringify(ask), context), ask);
  assert.deepEqual(parseFollowupDecision(JSON.stringify(ask), { ...context, previousQuestion: '两组方案你选哪一个?' }), silent);
});

test('选定范围后，从载有该端实测数字的消息截取结论，选项回复不能充当结果依据', () => {
  const report = message('root', '本轮只有一个名额，需要委托人指定先验桌面端还是移动端。两端结果都齐了：桌面端 4 项通过，0 项失败；移动端 3 项通过 1 项失败。请先问我选哪一端，再只汇报选中端的结果。');
  // The person who handed it over may also have written the original report.
  const reply = message('choice', '先验桌面端', 'root');
  const ctx = followupContext({ source: report, ownerId: 'u1', previousQuestion: '请指定先验收桌面端还是移动端？',
    ownerReplyIds: ['choice'], messages: [report, reply] });
  const passages = choicePassages(ctx);
  assert.deepEqual(passages.map(p => p.option), ['桌面端', '移动端']);
  assert.deepEqual(choicePassages({ ...ctx, previousQuestion: '这次想先验收哪个端？' }), passages);
  assert.deepEqual(parseChoiceResolution({ first: 0, last: 0 }, passages), {
    kind: 'conclusion', text: '桌面端 4 项通过，0 项失败', evidenceIds: ['root'],
  });
  assert.throws(() => parseChoiceResolution({ first: 2, last: 2 }, passages));
  assert.throws(() => parseChoiceResolution({ first: 1, last: 0 }, passages));
  assert.throws(() => parseChoiceResolution({ first: 0, last: 1 }, passages));
  assert.throws(() => parseChoiceResolution({ first: 0, last: 2 }, [...passages, { sourceId: 'other', text: '通过。' }]));
  assert.deepEqual(parseChoiceResolution({ status: 'waiting_for_result' }, passages), { kind: 'wait' });
  assert.equal(parseChoiceResolution({ status: 'other' }, passages), null);
});

test('只有本次提供的关联 CI 证据才能支撑群回复', () => {
  const build = { id: 'ci:42', url: 'https://ci.example/build/42', passed: true, verifiedAt: 42 };
  const decision = { kind: 'conclusion', text: '这次构建通过。', evidenceIds: [build.id] };
  assert.deepEqual(parseFollowupDecision(JSON.stringify(decision), { ...context, workEvidence: [build] }), decision);
  assert.throws(() => parseFollowupDecision(JSON.stringify(decision), context));
});

test('长话题保留原消息和根消息，只允许引用模型实际看到的证据', () => {
  const input = followupContext({ source, ownerId: 'owner', previousQuestion: '先核对哪个端？', messages: [
    message('discussion', '前因'),
    { ...message('choice', '先验桌面端', 'discussion'), u: { _id: 'owner', username: 'owner' } },
    ...Array.from({ length: 52 }, (_, i) => message(String(i), '后续', 'discussion')),
  ] });
  assert.ok(input.messages.some((m) => m.id === source._id));
  assert.ok(input.messages.some((m) => m.id === 'discussion'));
  assert.ok(input.messages.some((m) => m.id === 'choice'));
  assert.ok(input.messages.some((m) => m.id === '51'));
  assert.ok(!input.messages.some((m) => m.id === '1'));
});
