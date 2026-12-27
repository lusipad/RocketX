import { expect, test } from '@playwright/test';
import { bootAuthenticated, openButlerFromNav } from './support/rocket-chat-mock';

test('搭档头像、画风与名字跟随总管家，普通助手和实际配置保持独立', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1360, height: 880 });
  await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
  const state = await bootAuthenticated(page);
  await openButlerFromNav(page);
  const tools = page.locator('summary').filter({ hasText: '常用工具' });
  await tools.click();
  const roster = page.getByRole('region', { name: '我的助手列表' });
  const chief = roster.getByRole('listitem').filter({ has: page.locator('[data-portrait]') });
  await expect(chief.locator('[data-portrait="robot"]')).toBeVisible();
  await expect(chief).toContainText('总管家');
  const original = await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const { useBotProfiles } = await load('/src/stores/botProfiles.ts');
    const { useButlerCognition } = await load('/src/stores/butlerCognition.ts');
    const profiles = useBotProfiles.getState();
    const { name, avatarEmoji, permissionMode, id } = profiles.bots[0];
    await profiles.createBot(profiles.accountScope, { name: '资料助手', avatarEmoji: '🎩' });
    profiles.selectBot(id);
    useButlerCognition.getState().surfaceInsight({
      kind: 'decision', level: 'inbox', title: '是否调整交付时间？', summary: '请确定交付日期。',
    });
    return { name, avatarEmoji, permissionMode };
  });
  const card = page.getByTestId('ketchup-decision-card');
  await expect(card.locator('[data-portrait="robot"]')).toBeVisible();
  await page.getByTestId('partner-chooser').click();
  const chooser = page.getByRole('dialog', { name: '选择你的搭档' });
  await chooser.getByTestId('partner-style-pixel').click();
  await chooser.getByTestId('partner-option').filter({ hasText: '麦问' }).click();
  await chooser.getByRole('button', { name: '选为搭档' }).click();
  const portrait = '[data-portrait="matt"][data-portrait-style="pixel"]';
  await tools.click();
  await expect(chief.locator(portrait)).toBeVisible();
  await expect(card.locator(portrait)).toBeVisible();
  await expect(card).toContainText('麦问');
  await expect(page.getByRole('option', { name: '麦问', exact: true })).toBeAttached();
  const other = roster.getByRole('listitem').filter({ hasText: '资料助手' });
  await expect(other).toContainText('🎩');
  await expect(other.locator('[data-portrait]')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('brief.png') });
  await roster.getByRole('button', { name: '配置助手 麦问' }).click();
  const studio = page.getByRole('dialog', { name: '管理助手' });
  await expect(studio.getByRole('heading', { name: '麦问', exact: true })).toBeVisible();
  await expect(studio).toContainText('总管家当前的搭档');
  await expect(studio).toContainText('新建独立助手');
  await expect(studio).toContainText('日常助手');
  await expect(studio).toContainText('未选搭档时的名称');
  await expect(studio).toContainText('未选搭档时的头像');
  await expect(studio.locator(portrait)).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath('studio.png') });
  await studio.getByRole('tab', { name: '主页与记忆' }).click();
  await expect(studio).toContainText('助手目录中的技能');
  await expect(studio).toContainText('还能用已启用的共用技能');
  await studio.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: /^权限与规则/ }).click();
  await expect(page.getByTestId('harness-surface').locator(portrait)).toBeVisible();
  const saved = await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const { useUI } = await load('/src/stores/ui.ts');
    const { useBotProfiles } = await load('/src/stores/botProfiles.ts');
    const { name, avatarEmoji, permissionMode } = useBotProfiles.getState().bots[0];
    useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false, butlerView: 'conversation' });
    return { name, avatarEmoji, permissionMode };
  });
  expect(saved).toEqual(original);
  const welcomePortrait = page.locator('.conversation-canvas[data-web] .codex-native-landing').locator(portrait);
  await expect(welcomePortrait).toBeVisible();
  await expect(page.locator('#butler-composer-target')).toContainText('麦问');
  await page.screenshot({ path: testInfo.outputPath('conversation.png') });
  await tools.click();
  await other.getByRole('button', { name: /^资料助手/ }).click();
  await expect(welcomePortrait).toHaveCount(0);
  await page.evaluate(async () => {
    const { useCodexWorkspace } = await new Function('return import("/src/stores/codexWorkspace.ts")')();
    useCodexWorkspace.setState({ activeThreadId: 'pinned', threadStates: { pinned: { ownerBotId: 'bot:butler' } } });
  });
  await expect(welcomePortrait).toBeVisible();
  await page.evaluate(async () => {
    const { useCodexWorkspace } = await new Function('return import("/src/stores/codexWorkspace.ts")')();
    useCodexWorkspace.setState({ threadStates: { pinned: { ownerBotId: 'bot:butler', backgroundWorker: true } } });
  });
  await expect(welcomePortrait).toHaveCount(0);
  expect(state.pageErrors).toEqual([]);
});
