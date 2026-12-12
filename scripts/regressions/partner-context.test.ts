import assert from 'node:assert/strict';
import test from 'node:test';
import '../../apps/web/src/agent/acpButlerWiring';
import { getAcpHostBridge } from '../../apps/web/src/agent/acp/acpHostBridge';
import type { AcpController } from '../../apps/web/src/agent/acp/AcpController';
import { buildActiveBotTurnContext } from '../../apps/web/src/agent/botOrchestrationRuntime';
import { runBotLookAround, setBotLookAroundDriversForTests } from '../../apps/web/src/agent/botLookAroundRuntime';
import { BUILTIN_BUTLER_BOT_ID as chief, visibleButlerPrompt } from '../../apps/web/src/lib/botProfiles';
import { useAuth } from '../../apps/web/src/stores/auth';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { resolveButlerAccountScope, useButlerMemory } from '../../apps/web/src/stores/butlerMemory';
import { usePartners } from '../../apps/web/src/stores/partners';
import { resetCodexWorkspaceForTests, setCodexWorkspaceControllerFactory, useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';

const scope = resolveButlerAccountScope();
const root = 'D:/Butler';
const soul = 'Always check the release date.';
const note = 'Private note for this test.';

test.beforeEach(async ctx => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } });
  ctx.after(async () => {
    setBotLookAroundDriversForTests(null);
    usePartners.setState({ shelves: {} });
    await resetCodexWorkspaceForTests();
    useBotProfiles.getState().resetForScope(scope);
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  useButlerMemory.getState().setAccountScope(scope);
  await useBotProfiles.getState().hydrateBots(scope);
  await useBotProfiles.getState().saveBotHome(scope, { botId: chief, soulContent: soul, memoryContent: note });
  useBotProfiles.setState({ homeByBotId: {} });
  useCodexWorkspace.setState({ scope, workspaceRoot: root, butlerWorkspaceRoot: root });
});

test('默认总管家冷启动加载协作约定，暂停、恢复和改名会更新原会话', async ctx => {
  const prompts: string[] = [];
  let finishTurn: () => void;
  const restore = setCodexWorkspaceControllerFactory(({ onNotification }) => {
    finishTurn = () => onNotification?.('turn/completed', { threadId: 'chief', turn: { id: 'turn', status: 'completed' } });
    return {
      currentWorkspaceRoot: root,
      connect: async () => ({ models: [{ model: 'test', isDefault: true, supportedReasoningEfforts: [] }], skills: [] }),
      startThread: async () => ({ id: 'chief', cwd: root }),
      listThreads: async () => [],
      startTurn: async (_id: string, input: { text: string }[]) => { prompts.push(input[0].text); return 'turn'; },
      steerTurn: async (_id: string, _turn: string, input: { text: string }[]) => prompts.push(input[0].text),
      stop: async () => undefined,
    } as never;
  });
  ctx.after(restore);
  const ws = useCodexWorkspace.getState();
  await ws.connect({ refreshThreads: false });
  await ws.startThread('测试');
  await ws.send('第一条');
  assert.ok(prompts.at(-1)?.includes(soul));
  assert.ok(prompts.at(-1)?.includes(note));
  assert.equal(visibleButlerPrompt(prompts.at(-1)!), '第一条');
  useButlerMemory.getState().setMemoryPaused(true);
  await ws.send('暂停后', [], 'steer');
  assert.ok(prompts.at(-1)?.includes(soul));
  assert.ok(!prompts.at(-1)?.includes(note));
  assert.match(prompts.at(-1)!, /memory is paused/i);
  useButlerMemory.getState().setMemoryPaused(false);
  await ws.send('恢复后', [], 'steer');
  assert.ok(prompts.at(-1)?.includes(note));
  const custom = usePartners.getState().save(scope, { name: '飞鸟', avatar: 'matt', soul: '回答精练', skills: [] });
  usePartners.getState().setChatPreference(scope, custom.id, '叫我主人');
  await ws.send('改名后', [], 'steer');
  assert.match(prompts.at(-1)!, /^name: 飞鸟$/mu);
  assert.ok(prompts.at(-1)?.includes(soul));
  assert.doesNotMatch(prompts.at(-1)!, /叫我主人/u);
  const chat = () => ws.send('私聊', [], 'steer', { scope, workspaceRoot: root, threadId: 'chief', privateChat: true });
  await chat();
  assert.match(prompts.at(-1)!, /叫我主人/u);
  assert.equal(visibleButlerPrompt(prompts.at(-1)!), '私聊');
  await chat();
  assert.equal(prompts.at(-1), '私聊');
  await ws.send('房间里的提问', [], 'steer');
  assert.doesNotMatch(prompts.at(-1)!, /叫我主人/u);
  assert.match(prompts.at(-1)!, /previous partner/iu);
  await ws.send('<recalled_memory>原本准备发送的记忆</recalled_memory>\n\n排队的问题', [], 'queue',
    { scope, workspaceRoot: root, threadId: 'chief', privateChat: true });
  useButlerMemory.getState().setMemoryPaused(true);
  finishTurn!();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(visibleButlerPrompt(prompts.at(-1)!), '排队的问题');
  assert.doesNotMatch(prompts.at(-1)!, /叫我主人|Private note|原本准备发送的记忆/u);
  useButlerMemory.getState().setMemoryPaused(false);
  await chat();
  assert.match(prompts.at(-1)!, /叫我主人/u);
  usePartners.getState().setChatPreference(scope, custom.id, '');
  await chat();
  assert.doesNotMatch(prompts.at(-1)!, /叫我主人/u);
  assert.match(prompts.at(-1)!, /previous partner/iu);
  usePartners.getState().remove(scope, custom.id);
  await ws.send('回到默认', [], 'steer');
  assert.doesNotMatch(prompts.at(-1)!, /飞鸟|回答精练/u);
  assert.match(prompts.at(-1)!, /previous partner/iu);
  const originalUser = useAuth.getState().user;
  try {
    useAuth.setState({ user: { _id: 'another-user' } as never });
    await assert.rejects(chat());
  } finally {
    useAuth.setState({ user: originalUser });
  }
});

test('总管家后台、巡检及 ACP 使用搭档名字，暂停时没有个人笔记，其他 Bot 保留自己的身份', async () => {
  const custom = usePartners.getState().save(scope, { name: '飞鸟', avatar: 'matt', soul: '回答精练', skills: [] });
  usePartners.getState().setChatPreference(scope, custom.id, '叫我主人');
  useButlerMemory.getState().setMemoryPaused(true);
  const bots = useBotProfiles.getState();
  const specialist = await bots.createBotFromTemplate(scope, 'pr-reviewer');
  await bots.saveBotHome(scope, { botId: specialist.id, memoryContent: 'Independent bot note.' });
  const specialistContext = await buildActiveBotTurnContext(scope, specialist.id);
  assert.match(specialistContext.preamble, /Independent bot note/);
  assert.doesNotMatch(specialistContext.preamble, /飞鸟|回答精练/u);
  bots.selectBot(chief);
  const prompts: string[] = [];
  setBotLookAroundDriversForTests({
    isDesktop: () => false,
    readRemoteRadar: () => ({ items: [] } as never),
    runCodexAutomation: async ({ text }) => { prompts.push(text); return { text: 'NOOP' }; },
  });
  await runBotLookAround({ accountScope: scope, botId: chief, trigger: 'manual' });
  assert.equal(prompts.length, 1);
  prompts.push((await buildActiveBotTurnContext(scope, chief, 'ambient')).preamble);
  await bots.updateBot(scope, { botId: chief, engineKind: 'acp', activeAcpSessionKey: 'acp' });
  prompts.push((await buildActiveBotTurnContext(scope, chief)).preamble);
  for (const prompt of prompts) {
    assert.match(prompt, /^(?:bot_)?name: 飞鸟$/mu);
    assert.ok(prompt.includes(soul));
    assert.ok(!prompt.includes(note));
  }
  const method = getAcpHostBridge().butlerMethodForSession!;
  assert.match((await method('acp', scope))!, /memory is paused/i);
  useButlerMemory.getState().setMemoryPaused(false);
  assert.doesNotMatch((await method('acp', scope))!, /memory is paused/i);
  const chatMethod = await method('acp', scope, true, true);
  assert.match(chatMethod!, /叫我主人/u);
  assert.match(chatMethod!, /^name: 飞鸟$/mu);
  assert.ok(chatMethod?.includes(soul));
  assert.ok(chatMethod?.includes(note));
  assert.doesNotMatch((await method('acp', scope))!, /叫我主人/u);
  assert.doesNotMatch((await buildActiveBotTurnContext(scope, chief, 'ambient')).preamble, /叫我主人/u);
  assert.ok((await buildActiveBotTurnContext(scope, chief)).preamble.includes(note));
});

test('ACP 输入和排队分开保存私聊来源，前一轮的偏好不会带到后台任务', async ctx => {
  const prompts: string[] = [];
  const acp = useAcpAgents.getState();
  const agent = { id: 'partner-acp', name: 'Personal test', preset: 'custom' as const, command: 'test', args: [],
    cwd: null, envKeys: [], enabled: true, autoApproveSafeReads: false, description: null, createdAt: 1, updatedAt: 1 };
  useAcpAgents.setState({ agents: [agent] });
  const { sessionKey } = await acp.startSession({
    agentId: agent.id, workspaceRoot: root, controllerFactory: () => ({
      setHostHandlers: () => {}, stop: async () => {},
      newSession: async () => ({ sessionId: 'direct-acp' }),
      prompt: async (text: string) => { prompts.push(text); return { stopReason: 'end_turn' }; },
    } as unknown as AcpController),
  });
  ctx.after(async () => { await acp.stopSession(sessionKey); });
  await useBotProfiles.getState().updateBot(scope, { botId: chief, engineKind: 'acp', activeAcpSessionKey: sessionKey });
  usePartners.getState().select(scope, 'matt');
  usePartners.getState().setChatPreference(scope, 'matt', '叫我主人');
  const options = { privateChat: true, injectMemory: true };
  acp.enqueuePrompt(sessionKey, '后台轮次');
  acp.enqueuePrompt(sessionKey, '私聊排队', options);
  await acp.sendPrompt(sessionKey, '第一句', options);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(prompts[0], /叫我主人/u);
  assert.doesNotMatch(prompts[1], /叫我主人/u);
  assert.match(prompts[2], /叫我主人/u);
  assert.equal(visibleButlerPrompt(prompts[2]), '私聊排队');
  await useBotProfiles.getState().saveBotHome(scope, { botId: chief, soulContent: '核对演示安排。' });
  await acp.sendPrompt(sessionKey, '更改约定后', options);
  assert.match(prompts.at(-1)!, /核对演示安排/u);
});
