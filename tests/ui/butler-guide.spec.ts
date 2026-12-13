import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

const CJK_RE = /[\u4e00-\u9fff]/;

test('首次进入管家展示引导页，默认关闭后台检查且可按需切换低频模式或重开引导', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 840 });
  await page.addInitScript(() => {
    localStorage.setItem('rcx-locale', 'zh-CN');
  });

  const { pageErrors } = await bootAuthenticated(page, { butlerGuideCompleted: false });
  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const { useUI } = await load('/src/stores/ui.ts');
    useUI.setState({
      aiRuntimeProvider: 'pi',
      aiRuntimeProbing: false,
      navRailCollapsed: false,
      butlerSidebarCollapsed: false,
    });
  });

  const nav = page.getByRole('navigation', { name: 'RocketX 主导航' });
  await nav.getByRole('button', { name: /^管家/ }).click();

  // First visit opens the Butler guide page with proactive checks disabled by default
  const guide = page.getByTestId('butler-guide-surface');
  await expect(guide).toBeVisible();
  await expect(guide.getByTestId('butler-guide-mode-off')).toHaveAttribute('aria-checked', 'true');
  await expect(guide.getByTestId('butler-guide-mode-low')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('proactive-checks')).toHaveAttribute('data-enabled', 'false');

  // Keeping default off completes guide and enters briefing with proactive checks still off
  await guide.getByTestId('butler-guide-start-btn').click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
  await expect(page.getByTestId('proactive-checks')).toHaveAttribute('data-enabled', 'false');

  // Navigating away and back to Butler goes straight to briefing (guide is not shown again)
  await nav.getByRole('button', { name: /^消息/ }).click();
  await nav.getByRole('button', { name: /^管家/ }).click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();

  // Reopen guide from sidebar header, switch to low-frequency mode, and save
  await page.getByTestId('butler-open-guide-btn').click();
  await expect(guide).toBeVisible();
  await guide.getByTestId('butler-guide-mode-low').click();
  await expect(guide.getByTestId('butler-guide-low-options')).toBeVisible();
  await guide.getByTestId('butler-guide-start-btn').click();

  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
  const proactiveCard = page.getByTestId('proactive-checks');
  await expect(proactiveCard).toHaveAttribute('data-enabled', 'true');
  await expect(page.getByTestId('proactive-checks-summary')).toContainText('每天一次 · 09:00 · 仅工作日');

  // Verify background awareness & daily tidy-up remain OFF to avoid hidden token consumption
  const cognition = await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const { useButlerCognition } = await load('/src/stores/butlerCognition.ts');
    const state = useButlerCognition.getState();
    return { ambientEnabled: state.ambientEnabled, dreamEnabled: state.dreamEnabled };
  });
  expect(cognition).toEqual({ ambientEnabled: false, dreamEnabled: false });
  expect(pageErrors).toEqual([]);
});

test('Butler guide renders cleanly in en-US without CJK leakage', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 840 });
  await page.addInitScript(() => {
    localStorage.setItem('rcx-locale', 'en-US');
  });

  const { pageErrors } = await bootAuthenticated(page, { butlerGuideCompleted: false });
  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const { useUI } = await load('/src/stores/ui.ts');
    useUI.setState({
      aiRuntimeProvider: 'pi',
      aiRuntimeProbing: false,
      navRailCollapsed: false,
      butlerSidebarCollapsed: false,
    });
  });

  await page
    .getByRole('navigation', { name: 'RocketX Primary Navigation' })
    .getByRole('button', { name: /^Butler/ })
    .click();

  const guide = page.getByTestId('butler-guide-surface');
  await expect(guide).toBeVisible();
  expect(await guide.innerText()).not.toMatch(CJK_RE);
  await guide.getByTestId('butler-guide-mode-low').click();
  await expect(guide.getByTestId('butler-guide-low-options')).toBeVisible();
  expect(await guide.innerText()).not.toMatch(CJK_RE);
  expect(pageErrors).toEqual([]);
});
