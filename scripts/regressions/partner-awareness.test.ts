import '../../apps/web/src/agent/acpButlerWiring';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { generatePersonalAssistantBrief } from '../../apps/web/src/agent/personalAssistant';
import { resetProactiveLifecycleWatermarksForTests, syncProactiveSignalsSnapshot } from '../../apps/web/src/agent/proactiveLifecycle';
import { t } from '../../apps/web/src/i18n';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useAuth } from '../../apps/web/src/stores/auth';
import { buildAmbientCognitionPrompt, setButlerCognitionRunner, useButlerCognition } from '../../apps/web/src/stores/butlerCognition';
import { useButlerMemory } from '../../apps/web/src/stores/butlerMemory';
import { useChat } from '../../apps/web/src/stores/chat';
import { useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

const state = useButlerCognition.getState;
const now = 1_800_000_000_000;

beforeEach(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  useAuth.setState({ user: null, localMode: true });
  resetProactiveLifecycleWatermarksForTests();
  useChat.setState({ subscriptions: {}, rooms: {}, messages: {} });
  useCodexWorkspace.setState({ workspaceRoot: process.cwd(), status: 'ready' });
  useWorkLedger.setState({ cards: [], sessions: [] });
  useWorkPanelView.setState({ scope: 'local-user@local', episodicMemory: [] });
  useAcpAgents.setState({ sessions: {} });
  useButlerMemory.setState({ memoryPaused: false, memories: [] });
  state().hydrate(true);
  state().setAmbientEnabled(true);
});

function observe(summary: string, salience: 'low' | 'high' = 'high', rid = 'release') {
  state().ingestObservation({ source: 'chat', kind: 'room_message', salience, summary, at: now, ref: { rid } });
}

test('background batch retains a pending decision across noisy rooms and consumes only what was sent', async (ctx) => {
  let prompt = '';
  ctx.after(setButlerCognitionRunner(async ({ text }) => {
    prompt = text;
    observe('arrived-during-call');
    return { text: 'NOOP' };
  }));
  observe('review-before-ship');
  for (let i = 0; i < 160; i++) observe(`FYI-${i}!`, 'low', 'social');
  assert.equal(await state().evaluatePulse(now), true);
  assert.match(prompt, /review-before-ship/);
  assert.doesNotMatch(prompt, /arrived-during-call/);
  assert.ok(state().observations.some(o => o.summary === 'review-before-ship' && o.consumedAt));
  for (const obs of state().observations) {
    assert.equal(Boolean(obs.consumedAt), prompt.includes(obs.summary), obs.summary);
  }
});

test('ordinary chatter does not wake the model, a matching watchpoint does', async (ctx) => {
  let calls = 0;
  ctx.after(setButlerCognitionRunner(async ({ text }) => {
    calls++;
    assert.match(text, /watchpoint_fired/);
    return { text: 'NOOP' };
  }));
  for (let i = 0; i < 30; i++) observe(`FYI-${i}`, 'low');
  assert.equal(await state().evaluatePulse(now), false);
  state().addWatchpoint({ reason: 'Wait for QA', condition: { kind: 'room_activity', rid: 'release', contains: 'QA' } });
  observe('QA passed', 'low');
  assert.equal(await state().evaluatePulse(now), true);
  assert.equal(calls, 1);
});

test('a prompt includes at most 25 unhandled items and defers the rest until a successful later batch', async (ctx) => {
  ctx.after(setButlerCognitionRunner(async () => ({ text: 'NOOP' })));
  for (let i = 0; i < 27; i++) observe(`choice-${i}!`);
  const prompt = () => buildAmbientCognitionPrompt({ ...state(), now, trigger: 'pulse' });
  assert.equal(prompt().match(/choice-/g)?.length, 25);
  assert.equal(await state().evaluatePulse(now), true);
  assert.equal(prompt().match(/choice-/g)?.length, 2);
  assert.equal(await state().evaluatePulse(now + 15 * 60_000), true);
  assert.doesNotMatch(prompt(), /choice-/);
});

test('an unchanged open insight for the same work is not posted twice', () => {
  const input = { title: 'Tests failed', summary: 'Release blocked', ref: { todoId: 'build' }, level: 'inbox' as const };
  const item = state().surfaceInsight(input);
  assert.equal(state().surfaceInsight(input).id, item.id);
  assert.notEqual(state().surfaceInsight({ ...input, ref: { todoId: 'other' } }).id, item.id);
  assert.notEqual(state().surfaceInsight({ ...input, summary: 'New regression' }).id, item.id);
});

test('only the exact expected thread can raise an unmentioned reply on a waiting work card', () => {
  useAuth.setState({ user: { _id: 'me' } as never, localMode: false });
  useWorkLedger.setState({ hydrated: true, cards: [{
    id: 'delivery', rid: 'release', mid: 'acceptance', done: false,
    state: { stage: 'verifying', waitState: 'waiting_external' },
  } as never] });
  const post = (minute: number, tmid: string, user: string) => {
    const at = now + minute * 60_000;
    const ts = new Date(at).toISOString();
    useChat.setState({
      subscriptions: { release: { rid: 'release', name: 'release', open: true } as never },
      rooms: { release: { _id: 'release', lm: ts, lastMessage: {
        _id: 'reply' + minute, tmid, u: { _id: user }, ts, msg: 'QA result',
      } } as never },
    });
    return syncProactiveSignalsSnapshot(at);
  };
  assert.equal(post(0, 'noise', 'other'), false);
  assert.equal(post(1, 'unrelated', 'other'), false);
  assert.equal(post(2, 'acceptance', 'me'), false);
  assert.equal(post(3, 'acceptance', 'other'), true);
  assert.deepEqual(state().observations[0].ref, { rid: 'release', mid: 'reply3', todoId: 'delivery' });
});

test('failed background calls retain observations, back off across hydration and retry without losing the successful wake budget', async (ctx) => {
  let calls = 0;
  ctx.after(setButlerCognitionRunner(async () => {
    if (++calls <= 2) throw new Error('offline');
    return { text: 'NOOP' };
  }));
  observe('actionable');
  assert.equal(await state().evaluatePulse(now), false);
  assert.equal(state().observations[0].consumedAt, undefined);
  assert.equal(state().autoWakeTimestamps.length, 0);
  state().hydrate(true);
  await state().evaluatePulse(now + 5 * 60_000);
  assert.equal(calls, 1);
  await state().evaluatePulse(now + 15 * 60_000);
  assert.equal(calls, 2);
  await state().evaluatePulse(now + 30 * 60_000);
  assert.equal(calls, 2);
  assert.equal(await state().evaluatePulse(now + 60 * 60_000), true);
  assert.equal(state().autoWakeTimestamps.length, 1);
  assert.ok(state().observations[0].consumedAt);
  assert.equal(await state().evaluatePulse(now + 7_200_000), false);
});

test('an account change interrupts an in-flight turn and late replies cannot surface in the next account', async (ctx) => {
  let signal: AbortSignal | undefined;
  ctx.after(setButlerCognitionRunner(async (input) => {
    signal = input.signal;
    useAuth.setState({ user: { _id: 'other' } as never, localMode: false });
    state().hydrate();
    return { text: 'private reply from account A' };
  }));
  const result = await state().runAmbientTurn('manual', now);
  assert.equal(signal?.aborted, true);
  assert.equal(result.ran, false);
  assert.equal(result.output, '');
  assert.equal(state().ambientRunning, false);
  assert.equal(state().lastOutputPreview, null);
  assert.equal(state().insights.length, 0);
});

test('a daily review that finishes after an account switch cannot write the previous account’s journal', async (ctx) => {
  ctx.after(setButlerCognitionRunner(async () => {
    useAuth.setState({ user: { _id: 'other' } as never, localMode: false });
    state().hydrate();
    return { text: 'private notes from previous account' };
  }));
  await assert.rejects(state().runDreamNow(now));
  assert.equal(state().dreamRunning, false);
  assert.equal(state().dreamJournal.length, 0);
  assert.equal(state().lastError, null);
});

test('a review uses the active account even when the memory cache still holds the previous account', async (ctx) => {
  useButlerMemory.setState({ accountScope: 'previous@same-origin' });
  await useButlerMemory.getState().upsertMemory({
    title: 'private previous-account note', content: 'previous', category: 'project_fact',
    sourceKind: 'conversation', enabled: true,
  });
  useWorkPanelView.setState({ scope: 'previous@same-origin', episodicMemory: [
    { title: 'private previous-account decision', createdAt: now, kind: 'accepted_triage' } as never,
  ] });
  useAcpAgents.setState({ sessions: { previous: {
    accountScope: 'previous@same-origin', status: 'error', error: 'private previous-account error',
  } as never } });
  let prompt = '';
  ctx.after(setButlerCognitionRunner(async ({ text }) => {
    prompt = text;
    return { text: 'NOOP' };
  }));
  await state().runDreamNow(now);
  assert.match(prompt, /Butler Daily Dream/);
  assert.doesNotMatch(prompt, /private previous-account/);
});

test('acknowledging a suggestion does not teach the assistant that it was useful', () => {
  const item = state().surfaceInsight({ title: 'FYI', summary: 'release', level: 'inbox' });
  state().markInsightFeedback(item.id, 'acknowledged');
  state().hydrate(true);
  assert.equal(state().insights[0].status, 'acknowledged');
  assert.equal(state().insights[0].userFeedback, undefined);
  state().markInsightFeedback(item.id, 'acted');
  assert.equal(state().insights[0].userFeedback, 'accepted');
});

test('a blocked delivery in an otherwise empty brief explains what is stuck', () => {
  useWorkLedger.setState({
    cards: [{ id: 'card', title: 'Demo package', done: false, state: { waitState: 'blocked', waitReason: 'QA offline' } } as never],
  });
  const brief = generatePersonalAssistantBrief('morning_brief', new Date(now));
  assert.equal(brief.metrics.blockedCount, 1);
  assert.match(brief.actionItems.join(' '), /Demo package.*QA offline/);
  assert.ok(!brief.actionItems.includes(t('agent.assistant.action.steady')));
});
