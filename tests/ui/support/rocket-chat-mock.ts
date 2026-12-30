import type { Page, Route } from '@playwright/test';

export const TEST_SERVER = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173';

const ME = {
  _id: 'user-me',
  username: 'tester',
  name: 'Test User',
  status: 'online',
  roles: ['admin'],
};
const ALICE = { _id: 'user-alice', username: 'alice', name: 'Alice', status: 'online' };
const NOW = '2026-07-21T08:00:00.000Z';

const subscriptions = [{
  _id: 'sub-general',
  rid: 'room-general',
  t: 'c',
  name: 'general',
  fname: 'General',
  open: true,
  unread: 1,
  alert: true,
  ls: NOW,
}];

const rooms = [{
  _id: 'room-general',
  t: 'c',
  name: 'general',
  fname: 'General',
  usersCount: 2,
  lm: NOW,
  lastMessage: {
    _id: 'general-release',
    rid: 'room-general',
    msg: 'Release checklist ready',
    ts: NOW,
    u: ALICE,
  },
}];

const messages = [{
  _id: 'general-release',
  rid: 'room-general',
  msg: 'Release checklist ready',
  ts: NOW,
  u: ALICE,
}];

function fulfillJson(route: Route, json: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', json });
}

export interface RocketChatMockState {
  sentMessages: Record<string, unknown>[];
  pageErrors: string[];
  publish: (stream: string, eventName: string, args: unknown[]) => boolean;
}

export async function installRocketChatMock(page: Page): Promise<RocketChatMockState> {
  const sentMessages: Record<string, unknown>[] = [];
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.route('**/avatar/**', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/info', (route) => fulfillJson(route, { version: '8.6.1' }));
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const endpoint = url.pathname.split('/api/v1/')[1] ?? '';

    if (endpoint === 'login') {
      return fulfillJson(route, {
        status: 'success',
        data: { authToken: 'test-token', userId: ME._id, me: ME },
      });
    }
    if (endpoint === 'settings.public') {
      const id = url.searchParams.get('_id');
      return fulfillJson(route, {
        settings: [{ _id: id, value: id === 'Site_Url' ? TEST_SERVER : false }],
      });
    }
    if (endpoint === 'subscriptions.get') return fulfillJson(route, { update: subscriptions });
    if (endpoint === 'rooms.get') return fulfillJson(route, { update: rooms });
    if (endpoint === 'commands.list') return fulfillJson(route, { commands: [] });
    if (endpoint === 'users.info') {
      return fulfillJson(route, { user: { ...ME, settings: { preferences: {} } } });
    }
    if (endpoint === 'users.presence') return fulfillJson(route, { users: [ME, ALICE] });
    if (endpoint === 'channels.members') return fulfillJson(route, { members: [ME, ALICE], total: 2 });
    if (endpoint === 'channels.history' || endpoint === 'groups.history') {
      return fulfillJson(route, { messages });
    }
    if (endpoint === 'chat.sendMessage') {
      const body = request.postDataJSON() as { message: Record<string, unknown> };
      sentMessages.push(body.message);
      return fulfillJson(route, { message: { ...body.message, ts: NOW, u: ME } });
    }
    if (endpoint === 'chat.getMessage') {
      const message = messages.find((item) => item._id === url.searchParams.get('msgId'));
      return message ? fulfillJson(route, { message }) : fulfillJson(route, { message: null }, 404);
    }
    if (endpoint.endsWith('.roles')) return fulfillJson(route, { roles: [] });
    return fulfillJson(route, { success: true });
  });

  let publish: RocketChatMockState['publish'] = () => false;
  await page.routeWebSocket('**/websocket', (socket) => {
    const subscribed = new Map<string, string>();
    publish = (stream, eventName, args) => {
      if (![...subscribed.values()].includes(`${stream}:${eventName}`)) return false;
      socket.send(JSON.stringify({ msg: 'changed', collection: stream, fields: { eventName, args } }));
      return true;
    };
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as { msg?: string; id?: string; name?: string; params?: string[] };
      if (message.msg === 'sub' && message.id) subscribed.set(message.id, `${message.name}:${message.params?.[0]}`);
      if (message.msg === 'unsub' && message.id) subscribed.delete(message.id);
      if (message.msg === 'connect') socket.send(JSON.stringify({ msg: 'connected', session: 'butler-ui' }));
      if (message.msg === 'method' && message.id) {
        socket.send(JSON.stringify({ msg: 'result', id: message.id, result: {} }));
      }
    });
  });

  return { sentMessages, pageErrors, publish: (stream, eventName, args) => publish(stream, eventName, args) };
}

export async function bootAuthenticated(
  page: Page,
  options: { butlerGuideCompleted?: boolean } = {},
): Promise<RocketChatMockState> {
  const { butlerGuideCompleted = true } = options;
  const state = await installRocketChatMock(page);
  await page.addInitScript(({ server, userId, guideDone }) => {
    localStorage.setItem('rcx-server', server);
    localStorage.setItem('rcx-auth', JSON.stringify({ authToken: 'test-token', userId }));
    const owner = `${userId}@${server}`;
    localStorage.setItem('rcx-owner', owner);
    if (guideDone) {
      localStorage.setItem(
        `rcx-butler-guide-v1:${owner}`,
        JSON.stringify({ completed: true, selectedMode: 'off' }),
      );
    }
    localStorage.setItem(
      `rcx-onboarding-v1:${encodeURIComponent(server)}:${userId}`,
      JSON.stringify({
        version: 1,
        ado: 'skipped',
        checklist: {
          startedConversation: true,
          sentMessage: true,
          notificationsEnabled: true,
          dismissed: true,
        },
      }),
    );
  }, { server: TEST_SERVER, userId: ME._id, guideDone: butlerGuideCompleted });
  await page.goto('/');
  await page.getByRole('navigation', { name: /^(?:RocketX 主导航|RocketX Primary Navigation)$/ }).waitFor();
  await page.waitForFunction(async () => {
    const load = new Function('return import("/src/stores/ui.ts")');
    const { useUI } = await load();
    return useUI.getState().startupStage === 'background-ready';
  });
  return state;
}

const PRIMARY_RAIL_MODULES = new Set(['work-panel', 'messages', 'team']);

export async function openNavModule(page: Page, moduleId: string) {
  const nav = page.getByRole('navigation', { name: /^(?:RocketX 主导航|RocketX Primary Navigation)$/ });
  if (PRIMARY_RAIL_MODULES.has(moduleId)) {
    const direct = nav.locator(`[data-module="${moduleId}"]`).first();
    if (!(await direct.isVisible())) {
      const mobileLaunch = nav.locator('.workspace-chrome button.mobile-launch, .workspace-chrome button.workspace-switch').first();
      if (await mobileLaunch.isVisible()) {
        await mobileLaunch.click();
      } else {
        const expand = nav.getByRole('button', { name: /^(?:展开主导航|Expand navigation)$/ });
        if (await expand.isVisible()) await expand.click();
      }
    }
    if (await direct.isVisible()) {
      await direct.click();
      return;
    }
  }
  // 精简后 NavRail 仅保留 3 个核心空间（工作 / 消息 / 员工），
  // 二级/内部路由（contacts / downloads / butler-view / todos / calendar / workbench）直接通过消息页入口或 store 路由直达。
  if (moduleId === 'contacts') {
    const contactsBtn = page.getByRole('button', { name: /^(?:通讯录|Contacts)$/ }).first();
    if (await contactsBtn.isVisible()) {
      await contactsBtn.click();
      return;
    }
  }
  if (moduleId === 'downloads') {
    const downloadsBtn = page.getByRole('button', { name: /^(?:下载|Downloads)$/ }).first();
    if (await downloadsBtn.isVisible()) {
      await downloadsBtn.click();
      return;
    }
  }
  await page.evaluate(async (target) => {
    const load = new Function('return import("/src/stores/ui.ts")') as () => Promise<{
      useUI: { getState: () => { setModule: (module: string) => void } };
    }>;
    const { useUI } = await load();
    useUI.getState().setModule(target);
  }, moduleId);
}

export async function openButlerFromNav(page: Page) {
  await openNavModule(page, 'butler-view');
}

export async function openButlerKanbanFromNav(page: Page) {
  await openButlerFromNav(page);
  await page.evaluate(async () => {
    const load = new Function('return import("/src/stores/ui.ts")') as () => Promise<{
      useUI: { getState: () => { setButlerView: (view: string) => void } };
    }>;
    const { useUI } = await load();
    useUI.getState().setButlerView('kanban');
  });
}

/** 组件级桌面场景在 Web 测试壳启动后显式选择本轮执行引擎。 */
export async function activateAiRuntimeForTest(
  page: Page,
  provider: 'codex' | 'deepseek' | 'none',
): Promise<void> {
  await page.evaluate(async (nextProvider) => {
    const loadRuntime = new Function('return import("/src/lib/runtimeMode.ts")') as () => Promise<{
      activateAiRuntimeProvider: (provider: typeof nextProvider) => void;
    }>;
    const loadUi = new Function('return import("/src/stores/ui.ts")') as () => Promise<{
      useUI: { setState: (state: { aiRuntimeProvider: typeof nextProvider }) => void };
    }>;
    const [{ activateAiRuntimeProvider }, { useUI }] = await Promise.all([loadRuntime(), loadUi()]);
    activateAiRuntimeProvider(nextProvider);
    useUI.setState({ aiRuntimeProvider: nextProvider });
  }, provider);
}
