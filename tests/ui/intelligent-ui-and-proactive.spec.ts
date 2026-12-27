import { expect, test, type Page } from '@playwright/test';

async function prepareCleanHost(page: Page) {
  await page.route('**/src/main.tsx', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear();
    localStorage.setItem('rcx-owner', 'local-user@local');
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    await load('/src/styles.css');
    const [{ useAuth }, accounts] = await Promise.all([
      load('/src/stores/auth.ts'),
      load('/src/platform/butlerAccountReady.ts'),
    ]);
    useAuth.setState({ localMode: true, user: { _id: 'u1', username: 'lusipad', name: 'Lusipad' } });
    accounts.beginButlerAccountSelection('local-user@local').activate({
      accountScope: 'local-user@local',
      generation: 1,
    });
    document.querySelector<HTMLElement>('#root')!.style.display = 'none';
    const host = document.createElement('div');
    host.id = 'iui-test-host';
    host.style.cssText = 'height:100vh;width:100vw;display:flex;flex-direction:column;min-width:0;overflow:auto;';
    document.body.append(host);
  });
}

test('Intelligent UI Tier 1 + Tier 2 render interactively in Butler chat with strict iframe sandbox', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await prepareCleanHost(page);

  await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const [react, dom, { BotAssistantMessageBody }] = await Promise.all([
      load('/node_modules/.vite/deps/react.js'),
      load('/node_modules/.vite/deps/react-dom_client.js'),
      load('/src/components/BotStructuredMessageCards.tsx'),
    ]);
    const React = react.default ?? react;
    const sampleMsg = [
      '已为你汇总 lusipad 的 GitHub 进度：',
      '```rocketx-ui',
      JSON.stringify({
        id: 'lusipad-progress',
        title: 'GitHub 实时进度与查漏（lusipad）',
        subtitle: '已扫描 3 个仓库',
        nodes: [
          {
            type: 'grid',
            columns: 3,
            children: [
              { type: 'stat', label: '进行中 PR', value: '2', tone: 'primary' },
              { type: 'stat', label: 'CI 异常', value: '1', tone: 'danger' },
              { type: 'stat', label: '开放 Issue', value: '1', tone: 'neutral' },
            ],
          },
          {
            type: 'table',
            title: '活跃仓库状态',
            searchable: true,
            columns: [
              { key: 'repo', label: '仓库' },
              { key: 'status', label: '状态' },
            ],
            rows: [
              { repo: 'lusipad/RocketX', status: 'CI 失败 #50540998283' },
              { repo: 'lusipad/Axiom', status: 'PR #21 通过' },
              { repo: 'lusipad/ClawHarness', status: 'PR #8 开放' },
              { repo: 'lusipad/Demo', status: '健康' },
            ],
          },
        ],
      }),
      '```',
      '```rocketx-widget 并发耗时模拟器',
      '<div id="calc"><h3>并发模拟</h3><button onclick="window.rocketx.sendReply(\'采用 4 并发\')">采用</button></div>',
      '```',
    ].join('\n');

    (window as any).__replies = [];
    const host = document.getElementById('iui-test-host')!;
    (dom.default ?? dom).createRoot(host).render(
      React.createElement(
        'div',
        { className: 'p-4 max-w-2xl' },
        React.createElement(BotAssistantMessageBody, {
          text: sampleMsg,
          streaming: false,
          renderProse: (prose: string) => React.createElement('p', { 'data-testid': 'prose' }, prose),
          onSendReply: (reply: string) => {
            (window as any).__replies.push(reply);
            return true;
          },
        }),
      ),
    );
  });

  // Tier 1 card rendered cleanly and raw fence stripped
  const card = page.getByTestId('intelligent-ui-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('GitHub 实时进度与查漏（lusipad）');
  await expect(page.getByTestId('prose')).not.toContainText('rocketx-ui');
  await expect(page.getByTestId('prose')).not.toContainText('rocketx-widget');

  // Interactive table search works
  const searchInput = card.getByPlaceholder('筛选...');
  await searchInput.fill('Axiom');
  await expect(card).toContainText('lusipad/Axiom');
  await expect(card).not.toContainText('lusipad/ClawHarness');

  // Tier 2 sandboxed widget renders with strict sandbox="allow-scripts" (NO allow-same-origin)
  const widget = page.getByTestId('intelligent-widget-frame');
  await expect(widget).toBeVisible();
  await expect(widget).toContainText('并发耗时模拟器');
  const iframe = widget.locator('iframe');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');

  // Verify real bidirectional postMessage callback from inside the sandboxed iframe
  await widget.frameLocator('iframe').getByRole('button', { name: '采用' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__replies)).toEqual(['采用 4 并发']);

  // Source toggle works
  await widget.getByRole('button', { name: '源码' }).click();
  await expect(widget).toContainText('window.rocketx.sendReply');
  const appErrors = errors.filter((msg) => !msg.includes('Service worker is disabled'));
  expect(appErrors).toEqual([]);
});

test('Work Inbox shows proactive discovery + Floating Chief Chat shows glance & quick actions + Autopilots enables zero-token radar by default', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await prepareCleanHost(page);

  await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const [
      react,
      dom,
      inboxMod,
      chiefMod,
      autopilotsMod,
      { useUI },
      { useWorkLedger },
      { useBotLookAround },
      { useBotProfiles },
      { useProactiveChecks },
      { useCodexWorkspace },
      { resolveButlerAccountScope },
    ] = await Promise.all([
      load('/node_modules/.vite/deps/react.js'),
      load('/node_modules/.vite/deps/react-dom_client.js'),
      load('/src/components/work/WorkInboxView.tsx'),
      load('/src/components/FloatingChiefChat.tsx'),
      load('/src/pages/AutopilotsPage.tsx'),
      load('/src/stores/ui.ts'),
      load('/src/stores/workLedger.ts'),
      load('/src/stores/botLookAround.ts'),
      load('/src/stores/botProfiles.ts'),
      load('/src/stores/proactiveChecks.ts'),
      load('/src/stores/codexWorkspace.ts'),
      load('/src/stores/butlerMemory.ts'),
    ]);

    const scope = resolveButlerAccountScope();
    useProactiveChecks.getState().hydrate(scope);
    useBotProfiles.setState({
      accountScope: scope,
      hydrated: true,
      activeBotId: 'builtin-butler',
      bots: [{ id: 'builtin-butler', slug: 'butler', name: '总管家', role: 'chief', engineKind: 'pi_butler', permissionMode: 'confirm', linkedWorkspaces: [], paused: false }],
    });
    useCodexWorkspace.setState({
      scope: 'test',
      status: 'ready',
      threads: [],
      messages: [],
      send: async (text: string) => { (window as any).__sentPrompt = text; },
    });
    useWorkLedger.setState({
      cards: [],
      runs: [],
      comments: [],
      links: [],
      sessions: [],
      evidences: [],
      actions: [],
      events: [],
      hydrated: true,
      loading: false,
      hydrate: async () => {},
    });
    useBotLookAround.getState().hydrate(scope);
    useBotLookAround.getState().upsertSuggestions(scope, 'builtin-butler', [{
      dedupeKey: 'gh-ci-50540998283',
      source: 'github',
      kind: 'ci_failed',
      severity: 'high',
      title: 'RocketX #400 未通过检查 · CI (#50540998283)',
      why: 'main 分支 UI 渲染冒烟步骤失败',
      ask: '检查 CI #50540998283 日志并定位 UI 冒烟失败原因',
      ref: { repo: 'lusipad/RocketX' },
    }]);
    useUI.setState({ module: 'work', floatingChatOpen: true, autopilotsTab: 'autopilots' });

    const React = react.default ?? react;
    const host = document.getElementById('iui-test-host')!;
    (dom.default ?? dom).createRoot(host).render(
      React.createElement(
        'div',
        { className: 'flex flex-col gap-6 p-4' },
        React.createElement('div', { id: 'inbox-box', className: 'h-[360px] border border-line' },
          React.createElement(inboxMod.default, { viewSwitcher: null, onSelectWork: () => {} }),
        ),
        React.createElement('div', { id: 'autopilots-box', className: 'h-[320px] border border-line' },
          React.createElement(autopilotsMod.default),
        ),
        React.createElement(chiefMod.default),
      ),
    );
  });

  // 1. Work Inbox proactive controls + real GitHub suggestion visible
  const inbox = page.locator('#inbox-box');
  await expect(inbox.getByRole('button', { name: '开启主动巡逻' })).toBeVisible();
  await expect(inbox.getByRole('button', { name: '立即巡逻' })).toBeVisible();
  await expect(inbox).toContainText('RocketX #400 未通过检查 · CI (#50540998283)');
  await expect(inbox.getByRole('button', { name: '转工作卡并开跑' })).toBeVisible();

  // 2. Autopilots zero-token radar enabled by default even under 省 Token 模式
  const autopilots = page.locator('#autopilots-box');
  await expect(autopilots).toContainText('省 Token 模式（零后台 LLM）');
  await expect(autopilots).toContainText('默认开启 · 纯 API 轮询（每 30 分钟，0 LLM Token）');

  // 3. Floating Chief Chat quick action bar + zero-token 「进度速览」 Intelligent UI tab
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const quickBar = dialog.getByTestId('chief-quick-action-bar');
  await expect(quickBar).toBeVisible();
  await expect(quickBar.getByRole('button', { name: '进度体检' })).toBeVisible();
  await expect(quickBar.getByRole('button', { name: '查漏补缺' })).toBeVisible();
  await expect(quickBar.getByRole('button', { name: '帮我分担' })).toBeVisible();

  await dialog.getByRole('button', { name: '进度速览' }).click();
  const glanceCard = dialog.getByTestId('intelligent-ui-card');
  await expect(glanceCard).toBeVisible();
  await expect(glanceCard).toContainText('实时工作进度与查漏速览');
  await glanceCard.getByRole('button', { name: /^查漏补缺/ }).click();
  await expect(glanceCard).toContainText('RocketX #400 未通过检查 · CI (#50540998283)');
  expect(errors).toEqual([]);
});

test('Rocket.Chat group message renders rcx-ui attachment interactively and replies to thread on click', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await prepareCleanHost(page);

  await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const [react, dom, msgMod, { intelligentUiAttachment }, { useChat }] = await Promise.all([
      load('/node_modules/.vite/deps/react.js'),
      load('/node_modules/.vite/deps/react-dom_client.js'),
      load('/src/components/MessageItem.tsx'),
      load('/src/lib/intelligentUi.ts'),
      load('/src/stores/chat.ts'),
    ]);

    (window as any).__roomSends = [];
    useChat.setState({
      subscriptions: { r1: { rid: 'r1', name: 'RocketX 发布群', t: 'p' } },
      send: async (text: string, opts: unknown) => {
        (window as any).__roomSends.push({ text, opts });
      },
    });

    const att = intelligentUiAttachment({
      id: 'room-ci-check',
      title: 'RocketX 发布前检查',
      nodes: [
        { type: 'progress', label: '自动化门禁', value: 90, detail: '仅剩 UI 冒烟待复测' },
        {
          type: 'actions',
          buttons: [
            { id: 'confirm-go', label: '确认继续发版', kind: 'send_reply', replyText: '确认继续发版', variant: 'primary' },
          ],
        },
      ],
    });

    const message = {
      _id: 'msg-ui-1',
      rid: 'r1',
      msg: '🤖 **总管家**\n已拉取最新检查状态：',
      ts: new Date().toISOString(),
      u: { _id: 'bot1', username: 'rocketx-bot', name: '总管家' },
      attachments: [att],
    };

    const React = react.default ?? react;
    const host = document.getElementById('iui-test-host')!;
    (dom.default ?? dom).createRoot(host).render(
      React.createElement('div', { className: 'p-4 max-w-2xl' },
        React.createElement(msgMod.default, { message, mine: false, grouped: false }),
      ),
    );
  });

  const card = page.getByTestId('intelligent-ui-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('RocketX 发布前检查');
  await expect(card).toContainText('协作交互');
  await expect(card).toContainText('自动化门禁');

  await card.getByRole('button', { name: '确认继续发版' }).click();
  const sends = await page.evaluate(() => (window as any).__roomSends);
  expect(sends).toHaveLength(1);
  expect(sends[0].text).toBe('确认继续发版');
  expect(sends[0].opts.tmid).toBe('msg-ui-1');
  expect(errors).toEqual([]);
});
