import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

for (const mode of ['list', 'kanban', 'touch'] as const) {
  test.describe(mode, () => {
    test.use({ viewport: { width: mode === 'touch' ? 390 : 1320, height: 820 }, hasTouch: mode === 'touch' });
    test('工作行能单独选择、处理和切换状态，操作不相互触发', async ({ page }, testInfo) => {
      const { pageErrors } = await bootAuthenticated(page);
      await page.evaluate(async (mode) => {
        const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
        const [React, ReactDOM, { default: Board }, { useWorkLedger }, { useWorkPanelView }, { resolveButlerAccountScope }] = await Promise.all([
          load('/node_modules/.vite/deps/react.js'), load('/node_modules/.vite/deps/react-dom_client.js'),
          load('/src/components/WorkKanbanBoard.tsx'), load('/src/stores/workLedger.ts'),
          load('/src/stores/workPanelView.ts'), load('/src/stores/butlerMemory.ts'),
        ]);
        const state = useWorkLedger.getState();
        const wait = await state.createCard({ title: '确定账单发送范围', priority: 1, projectKey: '账单' });
        await state.updateCard(wait.id, { waitState: 'waiting_input', waitReason: '只发给财务，还是也发给项目经理？' });
        const result = await state.createCard({ title: '检查导出文件在 Excel 中的显示', priority: 3, stage: 'verifying', projectKey: '账单' });
        const live = await state.createCard({ title: '核对手机端通知', priority: 2, stage: 'in_progress', goal: '正在检查重连后有没有重复通知。', projectKey: 'RocketX' });
        const saved = await state.createCard({ title: '补充新成员指南', priority: 3, projectKey: 'RocketX' });
        useWorkLedger.setState({
          evidences: [{ id: 'check-1', todoId: result.id, kind: 'test_run', passed: true, stale: false, verifiedAt: Date.now(),
            title: '导出测试', summary: '已用三份账单复测，日期和金额都正确。' }],
          sessions: [{ id: 'live', todoId: live.id, runtime: 'acp', runtimeStatus: 'running', controlMode: 'readonly',
            configSnapshotJson: JSON.stringify({ provider: 'codex' }), workspaceRoot: 'D:/Repos/RocketX', updatedAt: Date.now() }],
          hydrate: async () => {},
        });
        const view = useWorkPanelView.getState();
        view.hydrateScope(resolveButlerAccountScope());
        view.setCustomSummary(saved.id, saved.title);
        view.setViewMode(mode === 'kanban' ? 'kanban' : 'list');
        document.querySelector<HTMLElement>('#root')!.style.display = 'none';
        const host = document.createElement('div');
        host.style.cssText = 'height:100vh;display:flex';
        document.body.append(host);
        (ReactDOM.default ?? ReactDOM).createRoot(host).render((React.default ?? React).createElement(Board));
      }, mode);
      const row = page.locator('article[data-card-id]').filter({ hasText: '确定账单发送范围' });
      const title = row.getByRole('button', { name: '确定账单发送范围', exact: true });
      const status = row.locator('[aria-haspopup="menu"]');
      await expect(row).toHaveAttribute('data-view-mode', mode === 'kanban' ? 'kanban' : 'list');
      await page.screenshot({ path: testInfo.outputPath('board.png') });
      await expect(row.getByRole('button', { name: /标记工作已完成/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /标记工作已完成：补充新成员指南/ })).toHaveText('标为完成');
      await expect(page.getByRole('button', { name: /标记工作已完成：核对手机端通知/ })).toHaveCount(0);
      await expect(title).toContainText('查看并处理');
      await expect(title).toHaveAccessibleDescription(/只发给财务，还是也发给项目经理？.*查看并处理/);
      await expect(page.locator('article[data-card-id]').filter({ hasText: '补充新成员指南' }).locator('.work-first-row-summary')).toHaveCount(0);
      await expect(row).toHaveJSProperty('draggable', mode === 'kanban');
      if (mode === 'kanban') {
        expect(await row.evaluate((element) => {
          const dataTransfer = new DataTransfer();
          element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
          return dataTransfer.getData('application/x-rcx-work-card-id') === element.getAttribute('data-card-id');
        })).toBe(true);
      }
      await row.getByRole('button', { name: /编辑进展说明/ }).click();
      const editor = row.getByRole('textbox');
      await editor.fill('不保存这次修改');
      await editor.press('Escape');
      await expect(title).toContainText('只发给财务，还是也发给项目经理？');
      const checkbox = row.getByRole('checkbox');
      if (mode === 'touch') await checkbox.tap();
      else await checkbox.check();
      await expect(checkbox).toBeChecked();
      await expect(title).toHaveAttribute('aria-pressed', 'false');
      await expect(status).toHaveAttribute('aria-expanded', 'false');
      await checkbox.uncheck();
      await status.focus();
      await page.keyboard.press('ArrowDown');
      const menu = page.getByRole('menu', { name: '工作状态与优先级菜单' });
      await expect(menu.getByRole('menuitem').first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath('menu.png') });
      const menuRect = (await menu.boundingBox())!;
      expect(menuRect.x).toBeGreaterThanOrEqual(0);
      expect(menuRect.x + menuRect.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(menuRect.y + menuRect.height).toBeLessThanOrEqual(page.viewportSize()!.height);
      await page.keyboard.press('Escape');
      await expect(status).toBeFocused();
      if (mode === 'touch') await title.tap();
      else {
        await status.press('Enter');
        await menu.getByRole('menuitem', { name: '先核对，再完成' }).click();
      }
      await expect(page.getByRole('heading', { name: '确定账单发送范围', exact: true })).toBeVisible();
      const wait = await page.evaluate(async () => {
        const { useWorkLedger } = await new Function('return import("/src/stores/workLedger.ts")')();
        const card = useWorkLedger.getState().cards.find((item: any) => item.title === '确定账单发送范围');
        return { done: card.done, waiting: card.state.waitState };
      });
      expect(wait).toEqual({ done: false, waiting: 'waiting_input' });
      expect(pageErrors).toEqual([]);
    });
  });
}
