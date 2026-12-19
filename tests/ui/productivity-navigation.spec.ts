import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test('待办支持按承诺对象筛选，键盘进入结果，筛选时不提供全量清空', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('rcx-todos', JSON.stringify([
      { id: 'review', note: '复核工艺参数', committedTo: '林工', done: false, createdAt: 1 },
      { id: 'meeting', note: '准备周会', done: false, createdAt: 2 },
      { id: 'release', note: '记录发布版本', done: true, createdAt: 3 },
    ]));
  });
  const { pageErrors } = await bootAuthenticated(page);
  await page.getByRole('navigation').getByRole('button', { name: /^待办/ }).click();
  const main = page.getByRole('main');
  const search = main.getByRole('textbox', { name: '搜索待办或联系人' });
  await search.fill('林工');
  await expect(main.getByText('准备周会')).toHaveCount(0);
  await expect(main.getByText('复核工艺参数')).toBeVisible();
  await search.press('ArrowDown');
  await expect(main.getByRole('button', { name: '标记为完成' })).toBeFocused();
  await page.keyboard.press('Space');
  await main.getByRole('button', { name: /^已完成/ }).click();
  await expect(main.getByText('复核工艺参数')).toBeVisible();
  await expect(main.getByRole('button', { name: '清空已完成' })).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(main.getByText('记录发布版本')).toBeVisible();
  await expect(main.getByRole('button', { name: '清空已完成' })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('日历翻月保留月末选择，方向键与日程、日视图使用同一日期', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2028-01-31T04:00:00Z'));
  const { pageErrors } = await bootAuthenticated(page);
  await page.getByRole('navigation').getByRole('button', { name: /^日历/ }).click();
  await page.getByRole('button', { name: '下一个月' }).click();
  const selected = page.locator('[data-calendar-date][aria-pressed="true"]');
  await expect(selected).toHaveAttribute('data-calendar-date', '2028-02-29');
  await selected.press('ArrowRight');
  await expect(selected).toHaveAttribute('data-calendar-date', '2028-03-01');
  await expect(selected).toBeFocused();
  await selected.press('PageUp');
  await expect(selected).toHaveAttribute('data-calendar-date', '2028-02-01');
  await expect(page.locator('#calendar-agenda')).toContainText('2月1日');
  await page.getByRole('button', { name: '收起日程列表' }).click();
  await expect(page.locator('#calendar-agenda')).toBeHidden();
  await page.getByRole('button', { name: '显示日程列表' }).click();
  await page.getByRole('button', { name: '日', exact: true }).click();
  await expect(page.getByRole('heading', { name: '2028 年 2 月 1 日' })).toBeVisible();
  expect(pageErrors).toEqual([]);
});
