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
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('客户验收');
    await expect(card).not.toContainText('修复');
    await expect(card).not.toContainText('批准推荐');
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
  await ci.getByRole('button', { name: /查看任务/ }).click();
  await page.screenshot({ path: testInfo.outputPath('ci-brief.png') });
  await expect(ci).toContainText('实际收到 2 条');
  await expect(ci).toContainText('重新检查');
  await expect(ci).not.toContainText(/最小改动|否决并教它|证据指针/);
  expect(await ci.innerText()).not.toContain('narrow-PR');
  await ci.getByText('查看原始任务说明', { exact: true }).click();
  await expect(ci.getByText(/narrow-PR/)).toBeVisible();
  const permission = page.locator('[data-decision-id="attention:permission"]');
  await expect(permission).toContainText('没有说明');
  await expect(permission).toContainText('不会授权');
  await expect(permission.getByRole('button', { name: /稍后|不采纳|批准推荐/ })).toHaveCount(0);
  const receipt = page.getByTestId('ketchup-shipped-card').first();
  expect(await receipt.innerText()).not.toMatch(/已验证|Dispatched worker|一键回滚/);
  await expect(receipt).toContainText('已交给助手');
  expect(state.pageErrors).toEqual([]);
});
