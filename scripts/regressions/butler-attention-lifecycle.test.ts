import assert from 'node:assert/strict';
import test from 'node:test';
import { vetoDecisionItemWithReason } from '../../apps/web/src/agent/ketchupActions';
import {
  dispatchRocketChatMessageToBot,
  setRoomRemoteCommandReplyDriverForTests,
} from '../../apps/web/src/agent/roomAiParticipantRuntime';
import { createDefaultLocalButlerBot } from '../../apps/web/src/lib/botProfiles';
import { buildKetchupFeed, type BuildKetchupFeedInput } from '../../apps/web/src/lib/ketchupFeed';
import { useAuth } from '../../apps/web/src/stores/auth';
import { selectSuggestionHistoryForBot, useBotLookAround } from '../../apps/web/src/stores/botLookAround';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { useBotTrust } from '../../apps/web/src/stores/botTrust';
import { useButlerCognition, type ButlerProactiveInsight } from '../../apps/web/src/stores/butlerCognition';
import { useChat } from '../../apps/web/src/stores/chat';
import { useVetoFeedback } from '../../apps/web/src/stores/vetoFeedback';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';

const scope = 'local-user@local';
const bot = createDefaultLocalButlerBot(scope);
const now = 1_800_000_000_000;
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
test.beforeEach(() => {
  storage.clear();
  useBotLookAround.setState({ accountScope: scope, hydrated: true, suggestions: [], dismissedKeys: {}, dismissedTitleKeys: {} });
  useVetoFeedback.setState({ accountScope: scope, hydrated: true, records: [] });
});

const feed = (extra: Partial<BuildKetchupFeedInput>) => buildKetchupFeed({
  nowMs: now, bots: [bot], vetoActions: [], suggestions: [], insights: [], ...extra,
});

function question(title: string, ref?: ButlerProactiveInsight['ref']): ButlerProactiveInsight {
  return { id: title, kind: 'decision', level: 'inbox', status: 'unread', title, summary: title, ref, createdAt: now };
}

test('已知悉的问题不再挡住同卡新问题，关闭卡仍保留真正的授权和独立跟进', () => {
  const result = feed({
    closedCardIds: new Set(['closed']),
    insights: [
      { ...question('旧问题', { todoId: 'open' }), status: 'acknowledged' },
      question('新问题', { todoId: 'open' }),
      question('早已解决', { todoId: 'closed' }),
    ],
    attentionItems: [{
      id: 'auth', title: '允许操作吗', summary: '', sourceKind: 'hook_permission', bucket: 'needs_you',
      severity: 'high', requestId: 'req', cardId: 'closed', stateStartedAt: now, updatedAt: now,
    }],
    awayNeedsDecision: [
      { id: 'card', cardId: 'closed', title: '无需再问', detail: '', updatedAt: now },
      { id: 'follow', recordKey: 'room:msg', cardId: 'closed', title: '继续回报吗', detail: '', updatedAt: now },
    ],
  });
  assert.deepEqual(result.decisions.map(d => d.id).sort(), ['attention:auth', 'away:follow', 'insight:新问题']);
  assert.equal(result.counts.unseen, 3);
});

test('同名的不同房间、同张卡的不同待回复记录互不遮挡', () => {
  const result = feed({
    insights: ['one', 'two'].map(rid => ({ ...question('验收人选', { rid }), id: rid })),
    awayNeedsDecision: ['a', 'b'].map(id => ({
      id, recordKey: 'msg:' + id, title: '验收时间', cardId: 'shared', detail: id, updatedAt: now,
    })),
  });
  assert.deepEqual(result.decisions.map(d => d.id).sort(), ['away:a', 'away:b', 'insight:one', 'insight:two']);
});

test('同题不同事件各自保留，跳过只去重本条，不影响后续环顾或用户偏好', async () => {
  const look = useBotLookAround.getState();
  const title = '验收时间改到周五吗？';
  const add = (id: string) => look.upsertSuggestions(scope, bot.id, [{
    dedupeKey: 'ledger:decision:' + id, source: 'look_around', kind: 'work_blocked',
    severity: 'high', title, why: title, ask: '请核实原会话', ref: { todoId: id },
  }], now);
  add('a');
  add('b');
  const current = () => feed({ suggestions: useBotLookAround.getState().suggestions }).decisions;
  assert.deepEqual(current().map(d => d.cardId).sort(), ['a', 'b']);
  const item = current().find(d => d.cardId === 'a')!;
  assert.ok((await vetoDecisionItemWithReason({ accountScope: scope, item, reasonTag: 'skip_only' })).ok);
  look.hydrate(scope, true);
  assert.deepEqual(current().map(d => d.cardId), ['b']);
  assert.equal(add('a').length, 0);
  assert.equal(add('c').length, 1);
  assert.deepEqual(selectSuggestionHistoryForBot(useBotLookAround.getState().suggestions, bot.id).dismissed, []);
  assert.equal(useVetoFeedback.getState().records.length, 0);
});

test('旧卡片上的跳过不能关闭后来关联的倒计时，也不能处置授权', async () => {
  const look = useBotLookAround.getState();
  const suggestions = look.upsertSuggestions(scope, bot.id, [{
    dedupeKey: 'ci:1', source: 'look_around', kind: 'ci_failed',
    severity: 'high', title: '检查失败', why: '缺少依赖', ask: '检查构建',
  }], now);
  const [old] = feed({ suggestions }).decisions;
  look.attachVetoToSuggestion(scope, suggestions[0].id, 'v1', now + 1);
  const [permission] = feed({ attentionItems: [{
    id: 'ask', sourceKind: 'hook_permission', bucket: 'needs_you', severity: 'high', title: '批准吗',
    summary: '', stateStartedAt: now, updatedAt: now,
  }] }).decisions;
  for (const item of [permission, old]) {
    const result = await vetoDecisionItemWithReason({ accountScope: scope, item, reasonTag: 'skip_only' });
    assert.equal(result.ok, false);
  }
  assert.equal(useBotLookAround.getState().suggestions[0].status, 'open');
  assert.equal(useVetoFeedback.getState().records.length, 0);
});

test('跳过洞察仅知悉，不应误变成否决或自动进入负面学习', async () => {
  const insights = [question('需要补发吗')];
  useButlerCognition.setState({ accountScope: scope, hydrated: true, insights });
  const [item] = feed({ insights }).decisions;
  assert.ok((await vetoDecisionItemWithReason({ accountScope: scope, item, reasonTag: 'skip_only' })).ok);
  const [updated] = useButlerCognition.getState().insights;
  assert.equal(updated.status, 'acknowledged');
  assert.equal(updated.userFeedback, undefined);
  assert.equal(useVetoFeedback.getState().records.length, 0);
  assert.equal(feed({ insights: [updated] }).counts.total, 0);
});

test('群聊简报限本群、本人自聊可看个人事项，两者都排除已解决或其他账号的事项', async t => {
  useAuth.setState({ user: { _id: 'local-user' } as never, localMode: false });
  useChat.setState({ rooms: { self: { _id: 'self', t: 'd', uids: ['local-user'] } } });
  useBotProfiles.setState({ accountScope: scope, hydrated: true, bots: [bot], activeBotId: bot.id });
  useBotTrust.setState({ accountScope: scope, vetoActions: [], refreshVetoActions: async () => [] });
  useWorkLedger.setState({ hydrated: true, cards: [
    { id: 'done', rid: 'team', done: true, state: { stage: 'done', visibility: 'room_shared' } },
    { id: 'open', rid: 'team', done: false, state: { stage: 'in_progress', visibility: 'room_shared' } },
  ] as never });
  useButlerCognition.setState({ accountScope: scope, hydrated: true, insights: [
    question('已完成问题', { todoId: 'done' }), question('待确认交期', { todoId: 'open' }),
    { ...question('已读问题', { rid: 'team' }), status: 'acknowledged' },
    question('别群问题', { rid: 'elsewhere' }), question('私人问题'),
  ] });
  let reply = '';
  setRoomRemoteCommandReplyDriverForTests(async msg => { reply = msg.text; });
  t.after(() => setRoomRemoteCommandReplyDriverForTests(null));
  const digest = (roomId: string, messageId: string) => dispatchRocketChatMessageToBot({
    roomId, messageId, accountScope: scope, text: '@butler /ketchup', senderUserId: 'local-user', nowMs: now,
  });
  await digest('team', 'digest');
  assert.match(reply, /待确认交期/);
  assert.doesNotMatch(reply, /已完成问题|已读问题|别群问题|私人问题/);
  await digest('self', 'mine');
  assert.match(reply, /私人问题/);
  assert.doesNotMatch(reply, /已完成问题|已读问题/);
  storage.set('rcx-owner', 'someone-else');
  await digest('self', 'switched');
  assert.doesNotMatch(reply, /待确认交期|私人问题/);
});
