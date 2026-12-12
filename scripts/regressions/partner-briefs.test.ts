import '../../apps/web/src/agent/acpButlerWiring';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { ROCKETX_DYNAMIC_TOOLS } from '../../apps/web/src/agent/codexHostTools';
import { extractMessageAction, toTodoPrefill } from '../../apps/web/src/agent/messageActionExtraction';
import { buildAssistantAiSynthesisPrompt, generatePersonalAssistantBrief } from '../../apps/web/src/agent/personalAssistant';
import { t, useI18nStore } from '../../apps/web/src/i18n';
import { findButlerAbilityTemplate } from '../../apps/web/src/lib/butlerAbilityTemplates';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useCalendar } from '../../apps/web/src/stores/calendar';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';

const now = new Date(2026, 11, 14, 10);
const text = '王琳，今天请把 Windows 验收包发到交付群，QA 还差重连复测记录。';
const title = '把 Windows 验收包发到交付群';
const description = '王琳负责，等 QA 补齐重连复测记录。';
const source = { rid: 'room', mid: 'msg', author: '李工', roomName: '交付群' };

beforeEach(() => {
  useI18nStore.setState({ locale: 'zh-CN' });
  useTodos.setState({ todos: [] });
  useCalendar.setState({ events: [] });
  useWorkLedger.setState({ cards: [], sessions: [] });
  useAcpAgents.setState({ sessions: {} });
});

test('the message extraction prompt asks for plain tasks, and the editable note retains distinct supporting detail once', async () => {
  let prompt = '';
  const draft = await extractMessageAction({ ...source, text, now }, {
    async *chat(_, request) {
      prompt = request.messages[0].content;
      yield { content: JSON.stringify({ title, description, due: '2026-12-14', tags: [] }), finishReason: 'stop' };
    },
  });
  assert.match(prompt, /动作.*对象/);
  assert.match(prompt, /负责人/);
  assert.match(prompt, /description.*原文.*时间/);
  assert.match(prompt, /不.*补.*时区/);
  assert.match(prompt, /不要重复标题/);
  assert.deepEqual(toTodoPrefill(draft, text), {
    ...source, excerpt: text, note: title + '\n' + description, due: '2026-12-14',
  });
  for (const duplicate of [undefined, '', title]) {
    assert.equal(toTodoPrefill({ ...draft, description: duplicate }, text).note, title);
  }
  assert.equal(toTodoPrefill({ ...draft, description: title + '。' + description }, text).note, title + '\n' + description);
});

test('relative times in a generated note do not move the deadline when it is read the next day', async () => {
  const message = '明天下午三点前把结果发回群里。';
  const make = (due: string | null) => extractMessageAction({ ...source, text: message, now }, {
    async *chat() {
      yield { content: JSON.stringify({ title: '回复检查结果', description: message, due, tags: [] }), finishReason: 'stop' };
    },
  });
  const draft = await make('2026-12-15');
  const prefill = toTodoPrefill(draft, message);
  assert.equal(prefill.note, '回复检查结果\n下午三点前把结果发回群里。');
  assert.equal(prefill.excerpt, message);
  assert.equal((await make(null)).description, message);
  assert.equal((await make('2026-12-18')).description, message);
});

test('keeps the time and audience restrictions that a date alone cannot express', () => {
  const action = '确认 Windows 重连时通知只弹一次';
  const detail = '下午三点前完成，结果回到这个群，先别发给客户。';
  const original = '明天下午三点前用 Windows 断网再重连，确认同一条通知只弹一次，把结果回到这个群。客户那边先别发。';
  const prefill = toTodoPrefill({ source, title: action, description: detail, due: '2026-12-14', tags: [] }, original);
  const copied = toTodoPrefill({ source, title: action, description: original, due: '2026-12-14', tags: [] }, original);
  assert.match(copied.note ?? '', /下午三点前.*回到这个群.*客户那边先别发/);
  useTodos.setState({ todos: [{ ...prefill, title: original, id: 'windows', done: false, createdAt: +now }] });
  const brief = generatePersonalAssistantBrief('morning_brief', now);
  assert.equal(prefill.due, '2026-12-14');
  assert.match(brief.actionItems[0], /下午三点前.*这个群.*先别发给客户/);
  assert.doesNotMatch(brief.actionItems[0], / · |。。/);
  assert.equal(brief.markdown.split(action).length - 1, 1);
  useTodos.setState({ todos: [{ ...copied, title: original, id: 'windows', done: false, createdAt: +now }] });
  assert.match(generatePersonalAssistantBrief('morning_brief', now).actionItems[0], /今天截止.*原消息.*明天下午三点前/);
});

test('the actual work tools ask for an actionable title, evidence and next step in both languages', () => {
  const tool = (name: string) => ROCKETX_DYNAMIC_TOOLS.find((entry) => entry.name === name)!.description;
  assert.match(tool('create_work_card'), /动作.*对象/);
  assert.match(tool('update_work_card'), /缺.*下一步/);
  useI18nStore.setState({ locale: 'en-US' });
  assert.match(tool('create_work_card'), /verb.*object/i);
  assert.match(tool('update_work_card'), /missing.*next/i);
});

test('a blocked task due today appears once with a person, the specific missing input and the source', () => {
  const todo = { ...source, id: 'a', title: text, excerpt: text, note: title + '\n' + description,
    due: '2026-12-14', waitingFor: '赵工', done: false, createdAt: +now };
  useTodos.setState({ todos: [todo] });
  useWorkLedger.setState({ cards: [{ ...todo, state: {
    stage: 'verifying', waitState: 'blocked', waitReason: '缺少复测截图',
  } } as never] });
  for (const kind of ['morning_brief', 'focus_digest', 'evening_review'] as const) {
    const snapshot = generatePersonalAssistantBrief(kind, now);
    const actions = snapshot.actionItems.filter(a => a.includes(title));
    assert.equal(actions.length, 1);
    assert.match(actions[0], /赵工/);
    assert.match(actions[0], /缺少复测截图/);
    assert.match(actions[0], /今天|2026-12-14/);
    assert.ok(snapshot.markdown.includes('王琳负责'));
    assert.equal(snapshot.markdown.split(title).length - 1, 1);
    assert.ok(snapshot.markdown.includes('交付群'));
    assert.doesNotMatch(snapshot.markdown, /锁定今日到期|首轮执行|等待回复 <-|王琳，今天请/);
    assert.match(buildAssistantAiSynthesisPrompt(snapshot), /不要.*编造|不编造/);
  }
  assert.equal(todo.title, text);
  assert.equal(todo.note, title + '\n' + description);
});

test('briefs name the actual request and overdue commitment without leaking internal status codes', () => {
  useTodos.setState({ todos: [{ id: 'b', title: '确认客户试用名单', due: '2026-12-13', committedTo: '小林', done: false, createdAt: +now }] });
  useAcpAgents.setState({ sessions: { qa: { sessionKey: 'qa', title: '检查客户端', preset: 'claude-code',
    pendingPermissions: [{ reason: '核对现场截图', toolCall: { title: '读取重连截图' } }], status: 'waiting_approval' } as never } });
  const morning = generatePersonalAssistantBrief('morning_brief', now);
  assert.ok(morning.actionItems.some(a => a.includes('读取重连截图') && a.includes('检查客户端')));
  assert.ok(morning.actionItems.some(a => a.includes('确认客户试用名单') && a.includes('小林') && a.includes('2026-12-13')));
  assert.doesNotMatch(morning.markdown, /waiting_approval|acp:claude-code|清点并重新排期/);
  assert.match(t('agent.assistant.ask.action', { item: '核对名单' }), /核对名单/);
  useI18nStore.setState({ locale: 'en-US' });
  const english = generatePersonalAssistantBrief('morning_brief', now);
  assert.match(english.markdown, /读取重连截图/);
  assert.doesNotMatch(english.markdown, /waiting_approval|acp:claude-code|Pace is steady/);
});

test('an empty day does not create a fake task for the user to perform', () => {
  for (const kind of ['morning_brief', 'focus_digest', 'evening_review'] as const) {
    const brief = generatePersonalAssistantBrief(kind, now);
    assert.deepEqual(brief.actionItems, []);
    assert.ok(brief.markdown.includes(t('agent.assistant.action.steady')));
  }
});

test('a work card waiting for the user surfaces the actual question even without a due date', () => {
  useWorkLedger.setState({ cards: [{ id: 'approval', title: '客户验收', done: false,
    state: { stage: 'in_progress', waitState: 'waiting_input', waitReason: '是否改到周五？' } } as never] });
  const brief = generatePersonalAssistantBrief('focus_digest', now);
  assert.match(brief.actionItems[0], /客户验收.*是否改到周五？$/);
});

test('scheduled briefs also include concrete deadlines, decisions and evidence in both languages', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    useI18nStore.setState({ locale });
    for (const id of ['morning-brief', 'evening-review'] as const) {
      const prompt = findButlerAbilityTemplate(id)?.prompt ?? '';
      assert.match(prompt, /同一件事只写一次|each item once/i);
      assert.match(prompt, /截止时间|deadline/i);
      assert.match(prompt, /来源链接|source link/i);
    }
  }
});
