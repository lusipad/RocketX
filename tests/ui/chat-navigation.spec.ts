import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test('会话筛选只移动焦点，回车打开，Esc 可退出并还原列表', async ({ page }) => {
  const { pageErrors } = await bootAuthenticated(page);
  const toggle = page.getByTitle('筛选当前列表');
  const input = page.getByRole('textbox', { name: '筛选当前列表' });
  const room = page.locator('[data-chat-entry]').filter({ hasText: 'General' }).first();
  await expect(room).toBeVisible();
  await toggle.click();
  await expect(input).toBeFocused();
  await input.fill('not-a-room');
  await expect(page.getByText('没有匹配的会话')).toBeVisible();
  await input.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(room).toBeVisible();
  await toggle.press('Enter');
  await input.fill('gen');
  await input.press('ArrowDown');
  await expect(room).toBeFocused();
  await expect(room).not.toHaveAttribute('aria-current', 'true');
  await room.press('Enter');
  await expect(page.locator('[data-composer-input]')).toBeFocused();
  await expect(room).toHaveAttribute('aria-current', 'true');
  await expect(toggle).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('消息操作可用键盘访问，关闭工具不会发送或清除草稿', async ({ page }) => {
  const { pageErrors, sentMessages } = await bootAuthenticated(page);
  await page.locator('[data-chat-entry]').filter({ hasText: 'General' }).first().click();
  const text = page.locator('[data-composer-input]');
  await text.fill('Review pending');
  const tools = page.getByTitle('更多消息工具');
  const menu = page.locator('[data-context-menu]');
  await tools.click();
  await expect(menu.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('button').last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(tools).toBeFocused();

  const history = page.getByTestId('message-scroll');
  const message = history.locator('[data-message-id="general-release"]');
  await history.press('ArrowUp');
  await expect(message).toBeFocused();
  await page.keyboard.press('Enter');
  await menu.getByRole('button', { name: '回复', exact: true }).click();
  await expect(text).toBeFocused();
  await expect(page.getByText(/回复 Alice/)).toBeVisible();
  await text.press('Escape');
  await expect(page.getByText(/回复 Alice/)).toHaveCount(0);
  await expect(text).toHaveValue('Review pending');
  expect(sentMessages).toEqual([]);
  expect(pageErrors).toEqual([]);
});
