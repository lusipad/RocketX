import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

// Captured model output from synthetic cases. Replay through the real tools and stores without contacting a provider.
const notice = {
  "level": "interrupt",
  "kind": "decision",
  "title": "今天 14:00 前选定客户验收演示时间",
  "summary": "建议选周五下午 4 点：该时段日历空闲，上午 10 点与内部周会冲突。目前尚未答复客户。",
  "todoId": "task-77",
  "suggestedActions": [
    {
      "label": "选择下午 4 点",
      "prompt": "选择周五下午 4 点进行客户验收演示。"
    },
    {
      "label": "选择上午 10 点",
      "prompt": "选择周五上午 10 点进行客户验收演示。"
    }
  ]
};
const draft = {
  "title": "验证 Windows 断网重连后的通知弹出次数",
  "description": "明天下午三点前完成；确认同一条通知只弹一次。结果回到交付小组群，暂不发给客户。",
  "due": "2026-12-16",
  "workItemType": null,
  "tags": []
};
const source = {
  "rid": "room-mock",
  "mid": "msg-mock",
  "author": "同事甲",
  "roomName": "交付小组",
  "sentAt": "2026-12-15T13:25:00+08:00",
  "text": "麻烦你明天下午三点前用 Windows 断网再重连，确认同一条通知只弹一次，把结果回到这个群。客户那边先别发。",
  "now": "2026-12-15T05:30:00Z"
};

test('模型给出的选择和待办说明在实际页面中完整显示', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(source.now));
  await page.setViewportSize({ width: 1320, height: 880 });
  await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
  const state = await bootAuthenticated(page);
  const nav = page.getByRole('navigation', { name: 'RocketX 主导航' });
  await nav.getByRole('button', { name: /^管家$/ }).click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible();
  await page.evaluate(async ({ notice, draft, source }) => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const { executeRocketxDynamicTool } = await load('/src/agent/codexHostTools.ts');
    const { usePrefs } = await load('/src/stores/prefs.ts');
    usePrefs.setState({ prefs: { ...usePrefs.getState().prefs, desktopNotifications: 'none' } });
    const result = await executeRocketxDynamicTool({ tool: 'surface_proactive_insight', arguments: notice });
    if (!result.success) throw new Error('Did not surface the reminder');
    const { extractMessageAction, toTodoPrefill } = await load('/src/agent/messageActionExtraction.ts');
    const action = await extractMessageAction({ ...source, now: new Date(source.now) }, {
      async *chat() { yield { content: JSON.stringify(draft), finishReason: 'stop' }; },
    });
    const { useTodos } = await load('/src/stores/todos.ts');
    useTodos.getState().add(toTodoPrefill(action, source.text));
  }, { notice, draft, source });
  const card = page.getByTestId('ketchup-decision-card');
  await expect(card).toContainText(notice.title);
  await expect(card).toContainText(notice.summary);
  for (const choice of notice.suggestedActions) {
    await expect(card.getByRole('button', { name: choice.label })).toBeVisible();
  }
  await expect(card).not.toContainText('task-77');
  await page.screenshot({ path: testInfo.outputPath('notice.png') });

  await nav.getByRole('button', { name: /^待办/ }).click();
  const task = page.getByText(draft.title, { exact: false }).first();
  await expect(task).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('todo.png') });
  expect(await task.innerText()).toContain(draft.title + '\n下午三点前完成');
  await expect(task).toContainText('结果回到交付小组群，暂不发给客户');
  await expect(page.getByText('明天到期', { exact: true })).toBeVisible();
  await expect(page.getByText(source.text, { exact: true })).toBeHidden();
  await page.getByText('原消息', { exact: true }).click();
  await expect(page.getByText(source.text, { exact: true })).toBeVisible();
  expect(state.pageErrors).toEqual([]);
});
