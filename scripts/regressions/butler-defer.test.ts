import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BotRosterStrip } from '../../apps/web/src/components/BotRosterStrip';
import { createDefaultLocalButlerBot } from '../../apps/web/src/lib/botProfiles';
import { buildKetchupFeed, ketchupDeferralKey } from '../../apps/web/src/lib/ketchupFeed';
import { useBotLookAround } from '../../apps/web/src/stores/botLookAround';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { useBotTrust } from '../../apps/web/src/stores/botTrust';
import { useKetchupLater } from '../../apps/web/src/stores/ketchupLater';

const now = 1_800_000_000_000;
const hour = 3_600_000;
const scope = 'local-user@local';
const bot = createDefaultLocalButlerBot(scope);
const question = { id: 'm', title: '验收安排', detail: '客户要求周五验收', updatedAt: now };
const feed = (deferredUntil?: ReadonlyMap<string, number>, updatedAt = now) => buildKetchupFeed({
  nowMs: Date.now(), bots: [bot], insights: [], suggestions: [], vetoActions: [],
  awayNeedsDecision: [{ ...question, updatedAt }], deferredUntil,
});

let instance = 0;
function setup(t: TestContext) {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
    removeItem: (key: string) => { records.delete(key); },
  };
  const original = ['window', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  t.after(() => {
    for (const [key, desc] of original) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
    t.mock.timers.reset();
  });
  const restart = async (time = now): Promise<typeof useKetchupLater> => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: time });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { setTimeout, clearTimeout }) });
    const mod = await import(`../../apps/web/src/stores/ketchupLater.ts?restart=${++instance}`);
    return mod.useKetchupLater;
  };
  return { records, storage, restart };
}

test('刷新沿用原到期时间，切换账号或同题新事件不受影响，到期主动更新订阅', async t => {
  const { restart, records } = setup(t);
  const original = await restart();
  const [item] = feed().decisions;
  original.getState().defer(scope, item);
  assert.ok(records.size);
  assert.doesNotMatch(JSON.stringify([...records]), /验收|客户/);
  const store = await restart(now + 20 * 60_000);
  assert.notEqual(store, original);
  const current = () => store.getState().byScope.get(scope);
  assert.equal(current()?.get(ketchupDeferralKey(item)), now + hour);
  assert.equal(feed(current()).deferred.length, 1);
  assert.equal(feed(store.getState().byScope.get('other')).counts.total, 1);
  assert.equal(feed(current(), now + 1).counts.total, 1);
  let notified = 0;
  store.subscribe(() => { notified++; });
  t.mock.timers.tick(40 * 60_000 - 1);
  assert.equal(notified, 0);
  t.mock.timers.tick(1);
  assert.equal(notified, 1);
  assert.equal(current(), undefined);
  assert.equal((await restart(now + hour + 1)).getState().byScope.size, 0);
});

test('手动恢复只清当前账号同一条记录，再启动不会再次隐藏', async t => {
  const { restart } = setup(t);
  const store = await restart();
  const [item] = feed().decisions;
  store.getState().defer(scope, item);
  store.getState().defer('other', item);
  const loaded = await restart(now + 100);
  loaded.getState().restore(scope, ketchupDeferralKey(item));
  const restored = await restart(now + 200);
  assert.equal(restored.getState().byScope.has(scope), false);
  assert.equal(feed(restored.getState().byScope.get('other')).deferred.length, 1);
  assert.equal((await restart(now + hour + 50)).getState().byScope.size, 0);
});

test('另一窗口手动恢复后本页同步移除，再次暂缓不被旧计时器提前唤醒', async t => {
  const { restart, records } = setup(t);
  const store = await restart();
  const [item] = feed().decisions;
  store.getState().defer(scope, item);
  const [key] = records.keys();
  t.mock.timers.tick(60_000);
  records.delete(key);
  window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  assert.equal(store.getState().byScope.size, 0);
  store.getState().defer(scope, item);
  t.mock.timers.tick(hour - 60_000);
  assert.equal(feed(store.getState().byScope.get(scope)).deferred.length, 1);
  t.mock.timers.tick(60_000);
  assert.equal(store.getState().byScope.size, 0);
});

test('另一个账号新写入的暂缓尚未触发 storage 通知时，手动恢复不会覆盖它', async t => {
  const { restart, records } = setup(t);
  const store = await restart();
  const [item] = feed().decisions;
  store.getState().defer(scope, item);
  const [[key, raw]] = records;
  records.set(key, JSON.stringify([...JSON.parse(raw), ['other', ketchupDeferralKey(item), now + hour]]));
  store.getState().restore(scope, ketchupDeferralKey(item));
  const loaded = await restart(now + 10);
  assert.equal(feed(loaded.getState().byScope.get('other')).deferred.length, 1);
});

test('损坏、过期或异常延长的暂缓记录不隐藏待办', async t => {
  const { restart, records } = setup(t);
  const store = await restart();
  const [item] = feed().decisions;
  store.getState().defer(scope, item);
  const [key] = records.keys();
  records.set(key, '{');
  assert.equal((await restart()).getState().byScope.size, 0);
  records.set(key, JSON.stringify([null, [scope, ketchupDeferralKey(item), now + 2 * hour], [scope, ketchupDeferralKey(item), now - 1]]));
  assert.equal((await restart()).getState().byScope.size, 0);
  assert.equal(records.size, 0);
});

test('权限、倒计时和不可撤销操作无法被暂缓，存储不可用时普通待办仍可暂缓', async t => {
  const { storage, restart } = setup(t);
  storage.getItem = () => { throw Error('unavailable'); };
  storage.setItem = () => { throw Error('quota'); };
  storage.removeItem = () => { throw Error('denied'); };
  const store = await restart();
  const [item] = feed().decisions;
  store.getState().defer(scope, { ...item, sourceKind: 'attention', category: 'permission' });
  store.getState().defer(scope, { ...item, sourceKind: 'veto', category: 'veto_countdown' });
  store.getState().defer(scope, { ...item, isIrreversible: true });
  assert.equal(store.getState().byScope.size, 0);
  store.getState().defer(scope, item);
  assert.equal(feed(store.getState().byScope.get(scope)).deferred.length, 1);
  t.mock.timers.tick(hour);
  assert.equal(store.getState().byScope.size, 0);
});

test('助手列表角标忽略暂缓的建议，保留新事件与实际倒计时', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.assign(globalThis, { React });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'React', previous);
    else Reflect.deleteProperty(globalThis, 'React');
  });
  const suggestion = { botId: bot.id, id: 's1', status: 'open', createdAt: now, updatedAt: now };
  const key = ketchupDeferralKey({ id: 'suggestion:s1', createdAt: now });
  const initial = (store: { getInitialState(): object }, patch: object) => {
    const state = store.getInitialState();
    const before = { ...state };
    t.after(() => { Object.assign(state, before); });
    Object.assign(state, patch);
  };
  initial(useBotProfiles, { accountScope: scope, bots: [bot, { ...bot, id: 'more', name: '资料助手' }], activeBotId: bot.id });
  initial(useBotLookAround, { accountScope: scope, suggestions: [suggestion, { ...suggestion, id: 's2' }] });
  initial(useBotTrust, { accountScope: scope, vetoActions: [{ id: 'v', botId: bot.id, accountScope: scope, status: 'pending' }] });
  initial(useKetchupLater, { byScope: new Map([[scope, new Map([[key, Date.now() + hour]])]]) });
  const html = renderToStaticMarkup(React.createElement(BotRosterStrip, { accountScope: scope, onOpenStudio() {} }));
  assert.match(html, /data-testid="bot-roster-proactive-badge"[^>]*>2<\/span>/);
});
