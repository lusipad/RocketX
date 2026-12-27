import { expect, test } from '@playwright/test';
import { bootAuthenticated, installRocketChatMock, openButlerFromNav } from './support/rocket-chat-mock';

const CJK_RE = /[\u4e00-\u9fff]/;

test('窄窗引导页的任务列表入口不遮挡跳过操作，重开引导后关闭抽屉', async ({ page }) => {
  await bootAuthenticated(page, { butlerGuideCompleted: false });
  const nav = page.getByRole('navigation', { name: 'RocketX 主导航' });
  await openButlerFromNav(page);
  const guide = page.getByTestId('butler-guide-surface');
  await expect(guide).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toHaveAttribute('data-frame', 'mobile');
  const toggle = page.getByRole('button', { name: '打开任务列表' });
  const skip = guide.getByTestId('butler-guide-skip-btn');
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(skip).toBeInViewport({ ratio: 1 });
  const toggleBox = await toggle.boundingBox();
  const skipBox = await skip.boundingBox();
  expect(toggleBox!.x + toggleBox!.width).toBeLessThanOrEqual(skipBox!.x);

  await toggle.click();
  const drawer = page.getByRole('dialog', { name: '任务列表' });
  await drawer.getByTestId('butler-open-guide-btn').click();
  await expect(drawer).toBeHidden();
  await skip.click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
});

test('常用笔记本高度下，本地管家引导的确认按钮可直接点击', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installRocketChatMock(page);
  await page.goto('/');
  await page.getByTestId('butler-open-guide-btn').click();
  const start = page.getByTestId('butler-guide-start-btn');
  await expect(start).toBeInViewport({ ratio: 1 });
  await start.click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
});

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
  await openButlerFromNav(page);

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
  await openButlerFromNav(page);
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

  await openButlerFromNav(page);

  const guide = page.getByTestId('butler-guide-surface');
  await expect(guide).toBeVisible();
  expect(await guide.innerText()).not.toMatch(CJK_RE);
  await guide.getByTestId('butler-guide-mode-low').click();
  await expect(guide.getByTestId('butler-guide-low-options')).toBeVisible();
  expect(await guide.innerText()).not.toMatch(CJK_RE);
  expect(pageErrors).toEqual([]);
});
