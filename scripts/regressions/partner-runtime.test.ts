import assert from 'node:assert/strict';
import test from 'node:test';
import '../../apps/web/src/agent/acpButlerWiring';
import { getAcpHostBridge } from '../../apps/web/src/agent/acp/acpHostBridge';
import type { AcpController } from '../../apps/web/src/agent/acp/AcpController';
import {
  installMultiEngineAmbientRunner,
  runBotLookAround,
  setBotLookAroundDriversForTests,
} from '../../apps/web/src/agent/botLookAroundRuntime';
import { buildActiveBotTurnContext } from '../../apps/web/src/agent/botOrchestrationRuntime';
import { butlerTurnPolicy } from '../../apps/web/src/agent/partnerTurn';
import { BUILTIN_BUTLER_BOT_ID as chief, visibleButlerPrompt } from '../../apps/web/src/lib/botProfiles';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { getButlerCognitionRunner } from '../../apps/web/src/stores/butlerCognition';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import {
  resetCodexWorkspaceForTests,
  setCodexWorkspaceControllerFactory,
  useCodexWorkspace,
} from '../../apps/web/src/stores/codexWorkspace';
import { usePartners } from '../../apps/web/src/stores/partners';
import { buildUiLanguageInstruction, setLocalePreference } from '../../apps/web/src/i18n';

const scope = resolveButlerAccountScope();
const root = 'D:/Butler';
const entry = { path: 'D:/RocketX/pstack/skills/poteto-mode/SKILL.md', enabled: true };

test.beforeEach(async (ctx) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  ctx.after(async () => {
    usePartners.setState({ shelves: {} });
    await resetCodexWorkspaceForTests();
    useBotProfiles.getState().resetForScope(scope);
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  useBotProfiles.getState().resetForScope(scope);
  await useBotProfiles.getState().hydrateBots(scope);
  useCodexWorkspace.setState({ scope, workspaceRoot: root, butlerWorkspaceRoot: root });
});

test('总管家单独切换搭档，追问只在搭档变化时重发，普通 Bot 与后台 Worker 不继承', async (ctx) => {
  const received: string[] = [];
  let seq = 0;
  const restore = setCodexWorkspaceControllerFactory(() => ({
    currentWorkspaceRoot: root, bundledPstackEntry: entry,
    connect: async () => ({ models: [{ model: 'test', isDefault: true, supportedReasoningEfforts: [] }], skills: [] }),
    startThread: async () => ({ id: 'test-' + ++seq, cwd: root }),
    listThreads: async () => [],
    startTurn: async (_id: string, input: Array<{ text: string }>) => { received.push(input[0].text); return 'turn-1'; },
    steerTurn: async (_id: string, _turn: string, input: Array<{ text: string }>) => { received.push(input[0].text); },
    stop: async () => undefined,
  } as never));
  ctx.after(restore);
  const ws = useCodexWorkspace.getState();
  const partners = usePartners.getState();
  await ws.connect({ refreshThreads: false });
  const id = await ws.startThread('调查');
  await useBotProfiles.getState().saveBotHome(scope, { botId: chief, soulContent: '项目约定使用短句。' });
  useBotProfiles.setState({ homeByBotId: {} });
  partners.select(scope, 'matt');
  await ws.send('给我建议');
  assert.match(received.at(-1)!, /麦问|\bMatt\b/iu);
  assert.match(received.at(-1)!, /项目约定使用短句/u);
  assert.ok(!received.at(-1)!.includes(entry.path));
  assert.equal(visibleButlerPrompt(received.at(-1)!), '给我建议');
  await ws.send('再核对一次', [], 'steer');
  assert.equal(received.at(-1), '再核对一次');

  // Old conversations may no longer be the Bot's most recent binding.
  useCodexWorkspace.setState((s) => ({ threadStates: { ...s.threadStates,
    [id]: { ...s.threadStates[id], ownerBotId: undefined } } }));
  useBotProfiles.setState((s) => ({ bots: s.bots.map((b) => ({ ...b, activeChatThreadId: null })) }));
  const custom = partners.save(scope, { name: '阿岚', avatar: 'matt', soul: '先核实天气再作答', skills: ['matt/grilling'] });
  await ws.send('继续', [], 'steer');
  assert.match(received.at(-1)!, /先核实天气再作答/u);
  partners.save(scope, { ...custom, soul: '先核实收件人再作答' });
  await ws.send('再次追问', [], 'steer');
  assert.match(received.at(-1)!, /先核实收件人再作答/u);
  assert.equal(visibleButlerPrompt(received.at(-1)!), '再次追问');
  partners.select(scope, null);
  await ws.send('继续按默认方法', [], 'steer');
  assert.ok(received.at(-1)!.includes(entry.path));
  assert.ok(!received.at(-1)!.includes('收件人'));
  partners.select(scope, 'matt');
  const worker = await ws.startTask('后台工作', '', { workspaceRoot: root, background: true });
  await ws.send('后台追问', [], 'steer', { scope, threadId: worker, workspaceRoot: root });
  assert.deepEqual(received.slice(-2), ['后台工作', '后台追问']);
  const reviewer = await useBotProfiles.getState().createBotFromTemplate(scope, 'pr-reviewer');
  useBotProfiles.getState().selectBot(reviewer.id);
  await ws.startThread('审查');
  await ws.send('请审查');
  assert.doesNotMatch(received.at(-1)!, /麦问|\bMatt\b/iu);
});

test('搭档切换期间的异步方法回执不能带入下一次请求', async () => {
  const shelf = usePartners.getState();
  shelf.select(scope, 'matt');
  const pending = butlerTurnPolicy(scope, entry);
  shelf.select(scope, 'garry');
  await assert.rejects(pending);
  assert.doesNotMatch(await butlerTurnPolicy(scope, entry), /麦问|\bMatt\b/iu);
});

test('ACP、环顾与后台感知遵循同一份自定义 SOUL，专业 Bot 保持独立', async (ctx) => {
  const soul = '专注月末验收进展';
  usePartners.getState().save(scope, { name: '阿岚', avatar: 'matt', soul, skills: [] });
  const bots = useBotProfiles.getState();
  const reviewer = await bots.createBotFromTemplate(scope, 'pr-reviewer');
  const prompts: string[] = [];
  const restore = installMultiEngineAmbientRunner();
  ctx.after(() => { restore(); setBotLookAroundDriversForTests(null); });
  setBotLookAroundDriversForTests({
    isDesktop: () => false,
    readRemoteRadar: () => ({ items: [] } as never),
    runCodexAutomation: async ({ text }) => { prompts.push(text); return { text: 'NOOP' }; },
  });
  bots.selectBot(chief);
  await getButlerCognitionRunner()({ text: '有什么进展', name: '观察', workspaceRoot: root });
  await runBotLookAround({ accountScope: scope, botId: chief, trigger: 'manual' });
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.equal(prompt.split(soul).length, 2);
  assert.ok(!(await buildActiveBotTurnContext(scope, reviewer.id)).preamble.includes(soul));
  await bots.updateBot(scope, { botId: chief, engineKind: 'acp', activeAcpSessionKey: 'main' });
  assert.ok((await buildActiveBotTurnContext(scope, chief)).preamble.includes(soul));
  const method = getAcpHostBridge().butlerMethodForSession!;
  assert.ok((await method('main', scope))?.includes(soul));
  assert.ok((await method('main', scope))?.includes(buildUiLanguageInstruction()));
  assert.equal(await method('main', 'unrelated'), undefined);
  assert.equal(await method('worker', scope), undefined);
});

test('普通对话和没有指定搭档的 ACP 也要说清影响与行动，保留机器输出格式', async () => {
  setLocalePreference('zh-CN');
  const guidance = buildUiLanguageInstruction();
  assert.match(guidance, /是否需要|需不需要/);
  assert.match(guidance, /影响/);
  assert.match(guidance, /JSON/);
  assert.match(buildUiLanguageInstruction('en-US'), /JSON/);
  await useBotProfiles.getState().updateBot(scope, { botId: chief, engineKind: 'acp', activeAcpSessionKey: 'chief-only' });
  const context = await buildActiveBotTurnContext(scope, chief);
  assert.equal(context.preamble.split(guidance).length, 2);
  const method = getAcpHostBridge().butlerMethodForSession!;
  assert.ok((await method('chief-only', scope))?.includes(guidance));
  assert.equal(await method('worker', scope), undefined);
});

test('ACP 已绑定的对话只在搭档实际变化时注入协作偏好，恢复默认时明确撤销', async (ctx) => {
  const prompts: string[] = [];
  const agent = { id: 'partner-test', name: 'Partner test', preset: 'custom' as const, command: 'test', args: [],
    cwd: null, envKeys: [], enabled: true, autoApproveSafeReads: false, description: null, createdAt: 1, updatedAt: 1 };
  useAcpAgents.setState({ agents: [agent] });
  const { sessionKey } = await useAcpAgents.getState().startSession({
    agentId: agent.id, workspaceRoot: root, controllerFactory: () => ({
      setHostHandlers: () => {}, stop: async () => {},
      newSession: async () => ({ sessionId: 'direct' }),
      prompt: async (text: string) => { prompts.push(text); return { stopReason: 'end_turn' }; },
    } as unknown as AcpController),
  });
  ctx.after(async () => { await useAcpAgents.getState().stopSession(sessionKey); });
  await useBotProfiles.getState().updateBot(scope, { botId: chief, engineKind: 'acp', activeAcpSessionKey: sessionKey });
  const send = (text: string) => useAcpAgents.getState().sendPrompt(sessionKey, text);
  usePartners.getState().select(scope, 'matt');
  const context = await buildActiveBotTurnContext(scope, chief);
  await send(context.preamble + '\n\n开始');
  await send('继续');
  assert.equal(prompts.at(-1), '继续');
  usePartners.getState().save(scope, { name: '远山', avatar: 'matt', soul: '重点汇报受阻原因', skills: [] });
  await send('换个方式');
  assert.match(prompts.at(-1)!, /重点汇报受阻原因/u);
  usePartners.getState().select(scope, null);
  await send('恢复');
  assert.match(prompts.at(-1)!, /previous partner/iu);
  assert.deepEqual(useAcpAgents.getState().sessions[sessionKey]?.messages.filter(m => m.role === 'user').map(m => m.text),
    ['开始', '继续', '换个方式', '恢复']);
});
