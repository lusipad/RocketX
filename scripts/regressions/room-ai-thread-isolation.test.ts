import assert from 'node:assert/strict';
import test from 'node:test';
import { startBotSession } from '../../apps/web/src/agent/botOrchestrationRuntime';
import { BUILTIN_BUTLER_BOT_ID as chief } from '../../apps/web/src/lib/botProfiles';
import { isRoomAiThreadId, setRoomAiThreadId } from '../../apps/web/src/lib/roomAiThreads';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { resolveButlerAccountScope, useButlerMemory } from '../../apps/web/src/stores/butlerMemory';
import { usePartners } from '../../apps/web/src/stores/partners';
import { resetCodexWorkspaceForTests, setCodexWorkspaceControllerFactory, useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';

const scope = resolveButlerAccountScope();
const root = 'D:/Butler';
const project = 'D:/Repos/project';

interface SentTurn { threadId: string; text: string }

function installRuntime(ctx: { after: (fn: () => void) => void }) {
  const turns: SentTurn[] = [];
  let next = 0;
  const restore = setCodexWorkspaceControllerFactory(() => ({
    currentWorkspaceRoot: root,
    switchWorkspaceRoot() { return true; },
    connect: async () => ({ models: [{ model: 'test', isDefault: true, supportedReasoningEfforts: [] }], skills: [] }),
    startThread: async (_selection: unknown, _name: string, cwd: string) => ({ id: `thread-${++next}`, cwd }),
    resumeThread: async (id: string, _selection: unknown, cwd: string) => ({ id, cwd }),
    readThread: async () => ({ turns: [] }),
    listThreads: async () => [],
    startTurn: async (threadId: string, input: { text: string }[]) => { turns.push({ threadId, text: input[0].text }); return `turn-${turns.length}`; },
    steerTurn: async (threadId: string, _turn: string, input: { text: string }[]) => { turns.push({ threadId, text: input[0].text }); },
    stop: async () => undefined,
  }) as never);
  ctx.after(restore);
  return turns;
}

test.beforeEach(async ctx => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } });
  ctx.after(async () => {
    usePartners.setState({ shelves: {} });
    await resetCodexWorkspaceForTests();
    useBotProfiles.getState().resetForScope(scope);
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  useButlerMemory.getState().setAccountScope(scope);
  await useBotProfiles.getState().hydrateBots(scope);
  useBotProfiles.getState().selectBot(chief);
  useCodexWorkspace.setState({ scope, workspaceRoot: root, butlerWorkspaceRoot: root, defaultWorkspaceRoot: root });
});

const chiefThread = () => useBotProfiles.getState().bots.find(bot => bot.id === chief)?.activeChatThreadId ?? null;

test('私人房间 AI 新建和恢复会话都不接管主对话，也不成为总管家的默认会话', async ctx => {
  const turns = installRuntime(ctx);
  const ws = useCodexWorkspace.getState();
  await ws.connect({ refreshThreads: false });
  const main = await ws.startThread('总管家');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(useCodexWorkspace.getState().activeThreadId, main);
  assert.equal(chiefThread(), main);

  const room = await useCodexWorkspace.getState().startThread('General · 房间 AI', undefined, { roomPrivate: true, workspaceRoot: root });
  setRoomAiThreadId(scope, 'room-general', room);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.notEqual(room, main);
  assert.equal(useCodexWorkspace.getState().activeThreadId, main, '房间 AI 不应切走主对话');
  assert.equal(chiefThread(), main, '房间 AI 不应改写总管家的默认会话');
  assert.equal(useCodexWorkspace.getState().threadStates[room]?.roomPrivate, true);

  await useCodexWorkspace.getState().resumeThread(room, { workspaceRoot: root, background: false, roomPrivate: true });
  assert.equal(useCodexWorkspace.getState().activeThreadId, main, '恢复房间 AI 也不应切走主对话');

  await useCodexWorkspace.getState().send('只问房间里的事', [], undefined, { threadId: room, workspaceRoot: root, scope });
  assert.equal(turns.at(-1)?.threadId, room);
  await useCodexWorkspace.getState().send('交给管家的事');
  assert.equal(turns.at(-1)?.threadId, main, '主对话发送仍落在总管家会话');
});

test('房间 AI 运行在管家目录时，不会改变用户当前选中的项目目录', async ctx => {
  installRuntime(ctx);
  useCodexWorkspace.setState({ workspaceRoot: project, workspaceRoots: [project] });
  const ws = useCodexWorkspace.getState();
  await ws.connect({ refreshThreads: false });
  const room = await ws.startThread('General · 房间 AI', undefined, { roomPrivate: true, workspaceRoot: root });
  assert.equal(useCodexWorkspace.getState().workspaceRoot, project);
  assert.equal(useCodexWorkspace.getState().threadStates[room]?.workspaceRoot, root);
  assert.equal(useCodexWorkspace.getState().activeThreadId, undefined);
});

test('旧版本已把房间 AI 记成默认会话时，派活会新开管家会话而不是发进房间', async ctx => {
  const turns = installRuntime(ctx);
  await useCodexWorkspace.getState().connect({ refreshThreads: false });
  const room = await useCodexWorkspace.getState().startThread('General · 房间 AI', undefined, { roomPrivate: true, workspaceRoot: root });
  setRoomAiThreadId(scope, 'room-general', room);
  // Simulate the polluted record written by older builds.
  await useBotProfiles.getState().updateBot(scope, { botId: chief, activeChatThreadId: room });
  assert.ok(isRoomAiThreadId(chiefThread()));

  const started = await startBotSession({ accountScope: scope, botId: chief, requireIdle: true, initialPrompt: '帮我整理今天的发布说明' });
  assert.notEqual(started.sessionRef, room);
  assert.equal(turns.at(-1)?.threadId, started.sessionRef);
  assert.ok(turns.every(turn => turn.threadId !== room), '任务不能发进房间 AI 会话');
  assert.equal(chiefThread(), started.sessionRef, '默认会话自动修正为新的管家会话');
});
