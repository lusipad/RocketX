import { expect, test } from '@playwright/test';
import { bootAuthenticated, installRocketChatMock } from './support/rocket-chat-mock';

test('设置搜索只在确认后切换分区，定位选项并支持 Esc 与方向键', async ({ page }) => {
  const { pageErrors } = await bootAuthenticated(page);
  await page.getByRole('navigation', { name: 'RocketX 主导航' })
    .getByRole('button', { name: '设置', exact: true }).click();
  const sidebar = page.getByRole('complementary', { name: '设置' });
  const search = sidebar.getByRole('searchbox', { name: '查找设置' });

  await search.fill('不匹配的设置项');
  await expect(sidebar.getByRole('status')).toHaveText('没有匹配的设置');
  await search.press('Escape');
  await expect(search).toHaveValue('');

  await search.fill('音量');
  await expect(page.getByRole('heading', { name: '账号与状态' })).toBeVisible();
  await search.press('ArrowDown');
  await expect(sidebar.getByRole('button', { name: /通知/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search).toHaveValue('');
  await expect(page.getByRole('slider', { name: '提示音音量' })).toBeInViewport();
  await expect(sidebar.getByRole('button', { name: '通知', exact: true })).toBeFocused();

  await search.fill('主题');
  await search.press('Enter');
  const dark = page.getByRole('button', { name: '深色', exact: true });
  await dark.click();
  await expect(dark).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(pageErrors).toEqual([]);
});

test('主题选择会保留，只有跟随系统时才响应系统配色变化', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const { pageErrors } = await bootAuthenticated(page);
  const root = page.locator('html');
  const rail = page.getByRole('navigation', { name: 'RocketX 主导航' });
  await rail.getByRole('button', { name: '设置', exact: true }).click();
  const search = page.getByRole('searchbox', { name: '查找设置' });
  await search.fill('主题');
  await search.press('Enter');
  await page.getByRole('button', { name: '深色', exact: true }).click();
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(rail).toBeVisible();
  await expect(root).toHaveAttribute('data-theme', 'dark');

  await rail.getByRole('button', { name: '设置', exact: true }).click();
  await search.fill('主题');
  await search.press('Enter');
  await page.getByRole('button', { name: '跟随系统', exact: true }).click();
  await expect(root).toHaveCSS('color-scheme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('color-scheme', 'light');
  expect(pageErrors).toEqual([]);
});

test('账号密码修改面板收起后清空未提交的敏感输入', async ({ page }) => {
  const { pageErrors } = await bootAuthenticated(page);
  await page.getByRole('navigation', { name: 'RocketX 主导航' })
    .getByRole('button', { name: '设置', exact: true }).click();
  const disclosure = page.getByRole('button', { name: '修改密码', exact: true });
  const current = page.getByPlaceholder('当前密码', { exact: true });
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await disclosure.click();
  await expect(current).toBeFocused();
  await current.fill('test-only');
  await disclosure.click();
  await expect(current).toHaveCount(0);
  await disclosure.click();
  await expect(current).toHaveValue('');
  expect(pageErrors).toEqual([]);
});

test('连接页可以检查输入，提交时重新隐藏密码并定位无效的服务器地址', async ({ page }) => {
  const { pageErrors } = await installRocketChatMock(page);
  await page.goto('/');
  await page.getByRole('button', { name: '连接 Rocket.Chat', exact: true }).click();
  const server = page.getByLabel('服务器地址', { exact: true });
  const password = page.getByLabel('密码', { exact: true });
  await server.fill('example.invalid');
  await page.getByLabel('用户名 / 邮箱').fill('tester');
  await password.fill('test-only');
  await page.getByRole('button', { name: '显示密码' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: '连接并登录 Rocket.Chat' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(server).toBeFocused();
  await expect(server).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toContainText('服务器地址无效');
  await server.fill('');
  await expect(page.getByText(/服务器地址无效/)).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
