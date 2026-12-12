import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

for (const width of [1320, 390]) {
  test(`管家只显示需要决定的事项，暂缓和追问都不算批准 ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 870 });
    await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
    const state = await bootAuthenticated(page);
    await page.getByRole('navigation', { name: 'RocketX 主导航' }).getByRole('button', { name: /^管家$/ }).click();
    await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
    await page.evaluate(async () => {
      const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
      const { useUI } = await load('/src/stores/ui.ts');
      useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false });
      const { useButlerCognition } = await load('/src/stores/butlerCognition.ts');
      const cog = useButlerCognition.getState();
      cog.surfaceInsight({ level: 'inbox', kind: 'progress', title: '周报已整理', summary: '需要时可以查看。' });
      cog.surfaceInsight({ level: 'inbox', kind: 'risk', title: 'Windows 构建重试中', summary: '正在等新的结果，暂时无需处理。' });
      cog.surfaceInsight({ level: 'inbox', kind: 'decision', title: '客户验收要改到周五吗？', summary: '周四的测试环境已被预约，需要确认新的验收时间。' });
    });
    const card = page.getByTestId('ketchup-decision-card');
    const launch = page.getByTestId('ketchup-goal-bar');
    const options = launch.getByRole('button', { name: /任务设置/ });
    await expect(launch.getByTestId('ketchup-predicate-input')).toBeHidden();
    await options.click();
    await launch.getByRole('radio', { name: '先确认方案' }).click();
    await launch.getByTestId('ketchup-predicate-input').fill('都确认后再安排');
    await options.click();
    await expect(options).toContainText('先确认方案');
    await options.click();
    await expect(launch.getByTestId('ketchup-predicate-input')).toHaveValue('都确认后再安排');
    await options.click();
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('客户验收');
    await expect(card).not.toContainText('修复');
    await expect(card).not.toContainText('批准推荐');
    await expect(card.getByRole('button', { name: '跳过这次' })).toBeVisible();
    await card.getByRole('button', { name: '我来回答' }).click();
    const answer = card.getByRole('textbox', { name: '你的决定' });
    await expect(answer).toBeFocused();
    await expect(card.getByRole('button', { name: '发给管家' })).toBeDisabled();
    await answer.fill('改到周五下午，先别通知客户。');
    await expect(card.getByRole('button', { name: '发给管家' })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('reply.png') });
    await page.keyboard.press('Escape');
    await expect(answer).toBeHidden();
    await expect(card).not.toContainText(/已选中|会有什么影响|下一步/);
    expect((await card.boundingBox())?.height).toBeLessThan(width < 500 ? 265 : 185);
    await expect(page.getByTestId('ketchup-updates')).toContainText('草稿 · 2');
    await page.getByTestId('ketchup-updates').locator('summary').click();
    await expect(page.getByText('Windows 构建重试中')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('decisions.png') });
    await card.getByRole('button', { name: '稍后 1 小时' }).click();
    await expect(card).toHaveCount(0);
    await page.locator('summary').filter({ hasText: '稍后处理' }).click();
    await page.getByRole('button', { name: '现在处理' }).click();
    await expect(card).toHaveCount(1);
    await card.getByRole('button', { name: /追问管家/ }).click();
    await expect(page.locator('textarea[data-work-composer="pi"]')).toHaveValue(/客户验收/);
    await page.screenshot({ path: testInfo.outputPath('question.png') });
    await expect(page.locator('textarea[data-work-composer="pi"]')).not.toHaveValue(/untrusted_ketchup/);
    await expect(page.getByTestId('ketchup-conversation-banner')).toContainText('1 项需要关注');
    expect(state.pageErrors).toEqual([]);
  });
}

test('CI 建议、权限和委派回执分别说清点击结果，原始任务只在主动展开后可见', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1380, height: 1050 });
  const state = await bootAuthenticated(page);
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).getByRole('button', { name: /^管家$/ }).click();
  await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const { useUI } = await load('/src/stores/ui.ts');
    const { useBotLookAround } = await load('/src/stores/botLookAround.ts');
    const { useBotTrust } = await load('/src/stores/botTrust.ts');
    const { useAgentAttention } = await load('/src/stores/agentAttention.ts');
    const { resolveButlerAccountScope } = await load('/src/stores/butlerMemory.ts');
    const { BUILTIN_BUTLER_BOT_ID } = await load('/src/lib/botProfiles.ts');
    const scope = resolveButlerAccountScope();
    useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false });
    useBotLookAround.getState().upsertSuggestions(scope, BUILTIN_BUTLER_BOT_ID, [{
      dedupeKey: 'ci:42', source: 'github', kind: 'ci_failed', severity: 'high',
      title: 'RocketX #42 未通过检查 · 修复重连', why: '测试预期收到 1 条通知，实际收到 2 条。',
      ask: 'Follow a narrow-PR workflow. Reproduce the issue (RED).',
    }]);
    const now = Date.now();
    useAgentAttention.setState({ liveSignals: { permission: {
      id: 'permission', sourceKind: 'hook_permission', bucket: 'needs_you', severity: 'high',
      title: '查看 Windows 测试日志', requestId: 'one', summary: '', stateStartedAt: now, updatedAt: now,
    } } });
    useBotTrust.setState({ accountScope: scope, vetoActions: [{
      accountScope: scope, botId: BUILTIN_BUTLER_BOT_ID, id: 'job-1', kind: 'delegate_worker',
      title: '整理导出的问题清单', summary: '读取本周客服记录，整理成表格。',
      status: 'executed', resolvedAt: now, resolvedReason: 'Dispatched worker dispatch-001 (autonomy=confirm)',
    }] });
  });
  const ci = page.locator('[data-decision-id^="suggestion:"]').first();
  await expect(ci).toBeVisible();
  await expect(ci).toContainText('可能修改代码');
  await expect(ci.getByRole('button', { name: '让管家修复' })).toBeVisible();
  await expect(ci.getByTestId('ketchup-evidence-drawer')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('brief-overview.png') });
  await ci.getByRole('button', { name: /查看任务/ }).click();
  await page.screenshot({ path: testInfo.outputPath('ci-brief.png') });
  await expect(ci).toContainText('实际收到 2 条');
  await expect(ci).toContainText('重新检查');
  await expect(ci).not.toContainText(/最小改动|否决并教它|证据指针|信任等级|\bL[1-4]\b/);
  expect(await ci.innerText()).not.toContain('narrow-PR');
  await ci.getByText('查看原始任务说明', { exact: true }).click();
  await expect(ci.getByText(/narrow-PR/)).toBeVisible();
  const permission = page.locator('[data-decision-id="attention:permission"]');
  await expect(permission).toContainText('需要你授权');
  await expect(permission).not.toContainText(/信任等级|\bL[1-4]\b/);
  await expect(permission.getByRole('button', { name: '跳过这次' })).toHaveCount(0);
  await expect(permission.getByRole('button', { name: '我来回答' })).toHaveCount(0);
  await expect(permission).toContainText('没有说明');
  await expect(permission).toContainText('不会授权');
  await expect(permission.getByRole('button', { name: /稍后|不采纳|批准推荐/ })).toHaveCount(0);
  const receipt = page.getByTestId('ketchup-shipped-card').first();
  expect(await receipt.innerText()).not.toMatch(/已验证|Dispatched worker|一键回滚/);
  await expect(receipt).toContainText('已交给助手');
  await expect(receipt.locator('.lucide-circle-check')).toHaveCount(0);
  await ci.getByRole('button', { name: '跳过这次' }).click();
  await expect(ci).toHaveCount(0);
  await expect(permission).toBeVisible();
  const stateAfterSkip = await page.evaluate(async () => {
    const { useBotLookAround } = await new Function('return import("/src/stores/botLookAround.ts")')();
    const { useVetoFeedback } = await new Function('return import("/src/stores/vetoFeedback.ts")')();
    return { status: useBotLookAround.getState().suggestions[0].status, feedback: useVetoFeedback.getState().records.length };
  });
  expect(stateAfterSkip).toEqual({ status: 'skipped', feedback: 0 });
  expect(state.pageErrors).toEqual([]);
});

test('普通工作只展示实际在做的事，不按工具次数猜测已复现或正在复核', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 810 });
  const state = await bootAuthenticated(page);
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).getByRole('button', { name: /^管家$/ }).click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
  await page.evaluate(async () => {
    const { useAcpAgents } = await new Function('return import("/src/stores/acpAgents.ts")')();
    const { resolveButlerAccountScope } = await new Function('return import("/src/stores/butlerMemory.ts")')();
    const common = { accountScope: resolveButlerAccountScope(), agentName: '助手', pendingPermissions: [],
      toolCalls: [{}, {}, {}, {}], updatedAt: Date.now(), messages: [], events: [] };
    useAcpAgents.setState({ sessions: {
      progress: { ...common, sessionKey: 'progress', status: 'running', title: '准备客户演示',
        plan: [{ content: '汇总反馈', status: 'completed' }, { content: '核对周五参会名单', status: 'in_progress' }] },
      connecting: { ...common, sessionKey: 'connecting', status: 'connecting', title: '整理售后记录', plan: [] },
    } });
  });
  const progress = page.getByTestId('ketchup-running-row');
  await expect(progress).toHaveCount(2);
  await expect(progress.filter({ hasText: '准备客户演示' })).toContainText('核对周五参会名单');
  await expect(progress.filter({ hasText: '整理售后记录' })).toContainText('正在连接');
  expect((await progress.allInnerTexts()).join(' ')).not.toMatch(/复现|处理问题|检查改动|确认结果|完成条件/);
  await expect(page.getByText('待办与建议', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('progress.png') });
  expect(state.pageErrors).toEqual([]);
});

test('修复请求在助手忙时保留，只发一次；只有后续检查通过才显示通过', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 760 });
  await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
  const state = await bootAuthenticated(page);
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).getByRole('button', { name: /^管家$/ }).click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const { useAcpAgents } = await load('/src/stores/acpAgents.ts');
    const { useBotProfiles } = await load('/src/stores/botProfiles.ts');
    const { useUI } = await load('/src/stores/ui.ts');
    const { useBotLookAround } = await load('/src/stores/botLookAround.ts');
    const { resolveButlerAccountScope } = await load('/src/stores/butlerMemory.ts');
    const scope = resolveButlerAccountScope();
    const bot = useBotProfiles.getState().bots[0];
    await useBotProfiles.getState().updateBot(scope, {
      botId: bot.id, engineKind: 'acp', engineAgentId: 'agent', activeAcpSessionKey: 'assigned',
    });
    useAcpAgents.setState({
      agents: [{ id: 'agent', name: '测试助手', enabled: true }],
      sessions: { assigned: { sessionKey: 'assigned', accountScope: scope, agentId: 'agent', title: '整理会议纪要',
        status: 'running', createdAt: Date.now(), pendingPermissions: [], queuedPrompts: [], messages: [], plan: [], toolCalls: [] } },
      sendPrompt: async () => {
        document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1);
        await new Promise(resolve => window.addEventListener('test:assistant-ready', resolve, { once: true }));
      },
    });
    useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false, openAcpHub: () => {
      document.body.dataset.opened = useAcpAgents.getState().activeSessionKey;
    } });
    useBotLookAround.getState().upsertSuggestions(scope, bot.id, [{
      source: 'github', kind: 'ci_failed', severity: 'high', title: '重连后弹出两次通知', why: '本应只收到一次通知。',
      ask: '修复重连后的重复通知。', dedupeKey: 'radar:ci_failed:github:pr:demo#42:abc1234',
      ref: { provider: 'github', ciChecks: ['github:pr:demo#42'], ciObservedAt: Date.now() - 1000 },
    }]);
  });
  const repair = page.getByRole('button', { name: '让管家修复' });
  await repair.click();
  await expect(page.getByText(/助手还在忙/).first()).toBeVisible();
  await expect(repair).toBeEnabled();
  await expect(page.locator('body')).not.toHaveAttribute('data-sent', /.+/);
  await page.evaluate(async () => {
    const { useAcpAgents } = await new Function('return import("/src/stores/acpAgents.ts")')();
    useAcpAgents.setState({ sessions: { assigned: { ...useAcpAgents.getState().sessions.assigned, status: 'ready' } } });
  });
  await repair.click();
  await expect(page.locator('body')).toHaveAttribute('data-sent', '1');
  await expect(repair).toBeDisabled();
  await expect(page.getByText(/助手还在忙/)).toHaveCount(0);
  await page.evaluate(async () => {
    const { useButlerCognition } = await new Function('return import("/src/stores/butlerCognition.ts")')();
    useButlerCognition.getState().surfaceInsight({ level: 'inbox', kind: 'decision', title: '调整会议时间吗？', summary: '周会时间冲突。' });
  });
  const meeting = page.getByTestId('ketchup-decision-card').filter({ hasText: '调整会议时间吗' });
  await meeting.getByRole('button', { name: '跳过这次' }).click();
  await expect(meeting).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('test:assistant-ready')));
  await expect(repair).toHaveCount(0);
  const receipt = page.getByTestId('ketchup-shipped-card');
  await expect(receipt).toContainText('已交给助手');
  await expect(receipt).not.toContainText('后续检查已通过');
  await expect(page.locator('body')).toHaveAttribute('data-opened', 'assigned');
  await page.evaluate(async () => {
    const { setBotLookAroundDriversForTests, syncRemoteRadarToProactiveLoop } = await new Function('return import("/src/agent/botLookAroundRuntime.ts")')();
    const { resolveButlerAccountScope } = await new Function('return import("/src/stores/butlerMemory.ts")')();
    setBotLookAroundDriversForTests({ readRemoteRadar: () => ({
      items: [], passedCiChecks: [{ key: 'github:pr:demo#42', at: Date.now() }],
    }) });
    await syncRemoteRadarToProactiveLoop(resolveButlerAccountScope());
  });
  await expect(receipt).toContainText('后续检查已通过');
  await expect(receipt).toContainText('重连后弹出两次通知');
  await expect(page.getByText('已把任务交给管家', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/已跳过这次，不影响/)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('verified.png') });
  await receipt.getByRole('button', { name: '查看处理对话' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-sent', '1');
  expect(state.pageErrors).toEqual([]);
});
