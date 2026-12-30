import { expect, test } from '@playwright/test';
import { bootAuthenticated, openNavModule } from './support/rocket-chat-mock';

test('精简三空间架构：NavRail 仅保留工作/消息/员工，日历与 ADO 归入工作，自动巡逻/权限红线归入员工，Webhook 归入设置高级扩展，通讯录归入消息头', async ({ page }) => {
  const { pageErrors } = await bootAuthenticated(page);

  const rail = page.getByRole('navigation', { name: 'RocketX 主导航' });
  const modules = rail.locator('[data-module]');
  await expect(modules).toHaveCount(3);
  await expect(modules.nth(0)).toHaveAttribute('data-module', 'work-panel');
  await expect(modules.nth(1)).toHaveAttribute('data-module', 'messages');
  await expect(modules.nth(2)).toHaveAttribute('data-module', 'team');

  // 不再使用「更多」二次折叠，搜索与专注直接平铺在导航底栏
  await expect(rail.locator('[data-rail-more-tools]')).toHaveCount(0);
  await expect(rail.locator('[data-rail-search]')).toHaveCount(1);
  await expect(rail.locator('[data-rail-focus]')).toHaveCount(1);

  // 1. 消息空间 -> 通讯录 -> 返回消息
  const contactsBtn = page.getByRole('button', { name: '通讯录', exact: true });
  await expect(contactsBtn).toBeVisible();
  await contactsBtn.click();
  const contactsMain = page.locator('main.organizer-contacts');
  await expect(contactsMain.getByRole('heading', { name: '通讯录' })).toBeVisible();
  await contactsMain.getByRole('button', { name: '消息', exact: true }).click();
  await expect(page.locator('[data-chat-entry]').filter({ hasText: 'General' }).first()).toBeVisible();

  // 2. 工作空间：创建一张带今日截止日期的工作卡，验证日历月视图格子直接呈现 + Azure DevOps 视图可切换
  const todayStr = await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const [{ useWorkLedger }, { todayKey }] = await Promise.all([
      load('/src/stores/workLedger.ts'),
      load('/src/stores/todos.ts'),
    ]);
    const due = todayKey();
    const created = await useWorkLedger.getState().createCard({
      title: '核对三空间发布清单',
      summary: '验证日历总览与工作卡截止日期同步',
    });
    if (created?.id) {
      await useWorkLedger.getState().updateCard(created.id, { due });
    }
    return due;
  });

  await openNavModule(page, 'work-panel');
  const workNav = page.getByRole('navigation', { name: '工作导航' });
  await expect(workNav).toBeVisible();

  // 切换到日历总览，确认工作卡直接出现在月视图中
  await workNav.getByRole('button', { name: '日历', exact: true }).click();
  await expect(page.getByRole('button', { name: '月', exact: true })).toBeVisible();
  await expect(page.locator(`[data-calendar-date="${todayStr}"]`)).toBeVisible();
  await expect(page.getByText('核对三空间发布清单').first()).toBeVisible();

  // 切换到外部数据源 · Azure DevOps
  await page.getByRole('button', { name: /Azure DevOps/ }).first().click();
  await expect(page.locator('.rcx-app-stage[data-module="work-panel"]')).toBeVisible();

  // 3. 员工空间：四个合并子视图 + 跳转「设置 → 高级扩展（Webhook）」
  await openNavModule(page, 'team');
  const teamNav = page.getByRole('navigation', { name: '员工导航' });
  await expect(teamNav).toBeVisible();
  await expect(teamNav.getByRole('button', { name: /员工与引擎/ })).toBeVisible();

  await teamNav.getByRole('button', { name: /自动巡逻/ }).click();
  await expect(page.getByText('ADO / GitHub 零 Token 雷达').first()).toBeVisible();

  await teamNav.getByRole('button', { name: /权限红线/ }).click();
  await expect(page.getByTestId('harness-surface')).toBeVisible();

  await teamNav.getByRole('button', { name: /技能与插件/ }).click();

  // 从员工侧栏直接跳转至设置 → 高级扩展（Webhook 入口）
  await page.getByRole('button', { name: '高级扩展（Webhook）' }).click();
  await expect(page.getByRole('heading', { name: '高级扩展' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /近期 Webhook 投递日志/ })).toBeVisible();

  expect(pageErrors).toEqual([]);
});
