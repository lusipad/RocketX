import { expect, test } from '@playwright/test';
import * as path from 'node:path';
import { bootAuthenticated } from './support/rocket-chat-mock';

const SCRATCH_DIR = process.env.RCX_TOKEN_USAGE_SCREENSHOT_DIR || '';

test('管家侧栏一键直达 Token 消耗统计面板，支持时间/引擎交叉筛选并与设置 → AI 互通', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 840 });
  const { pageErrors } = await bootAuthenticated(page);

  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const [{ setTokenUsageFetcherForTests, useTokenUsage }, { useUI }] = await Promise.all([
      load('/src/stores/tokenUsage.ts'),
      load('/src/stores/ui.ts'),
    ]);
    useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false });

    const now = Date.now();
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const startOfTodayMs = startOfToday.getTime();
    const pastDayNoon = (daysAgo: number) => startOfTodayMs - daysAgo * DAY + 12 * HOUR;
    setTokenUsageFetcherForTests(async () => ({
      generatedAt: now,
      scannedFiles: 18,
      slices: [
        {
          timestampMs: Math.max(startOfTodayMs, now - HOUR),
          engine: 'pi',
          scene: 'ai_discussion',
          provider: 'deepseek',
          model: 'deepseek-v4-flash',
          sessionId: 'pi-rt-01',
          sessionTitle: 'AI 讨论 · 系统架构 · 发布门禁评审',
          workspaceRoot: 'D:/Repos/rocketchatx',
          turnCount: 8,
          inputTokens: 24_000,
          cacheReadTokens: 96_000,
          cacheWriteTokens: 0,
          outputTokens: 7_200,
          totalTokens: 127_200,
        },
        {
          timestampMs: pastDayNoon(1),
          engine: 'pi',
          scene: 'butler_chat',
          provider: 'deepseek',
          model: 'deepseek-v4-pro',
          sessionId: 'pi-chat-02',
          sessionTitle: '重构一级工作面板与盲区巡检',
          workspaceRoot: 'D:/Repos/rocketchatx',
          turnCount: 12,
          inputTokens: 42_000,
          cacheReadTokens: 158_000,
          cacheWriteTokens: 4_000,
          outputTokens: 16_000,
          totalTokens: 220_000,
        },
        {
          timestampMs: pastDayNoon(2),
          engine: 'pi',
          scene: 'message_followup',
          provider: 'deepseek',
          model: 'deepseek-v4-flash',
          sessionId: 'pi-message-followup',
          sessionTitle: '群消息自动跟进',
          workspaceRoot: '',
          turnCount: 9,
          inputTokens: 6_500,
          cacheReadTokens: 11_000,
          cacheWriteTokens: 0,
          outputTokens: 2_100,
          totalTokens: 19_600,
        },
        {
          timestampMs: pastDayNoon(3),
          engine: 'codex',
          scene: 'codex_cli',
          provider: 'openai',
          model: 'gpt-5.4',
          sessionId: 'codex-cli-01',
          sessionTitle: '验证 Tauri 三端签名与 SHA256 账本',
          workspaceRoot: 'D:/Repos/rocketchatx',
          turnCount: 15,
          inputTokens: 35_000,
          cacheReadTokens: 210_000,
          cacheWriteTokens: 0,
          outputTokens: 14_500,
          totalTokens: 259_500,
        },
        {
          timestampMs: pastDayNoon(5),
          engine: 'claude',
          scene: 'claude_code',
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
          sessionId: 'claude-cli-01',
          sessionTitle: '审查多 Bot 工坊唤醒循环上限',
          workspaceRoot: 'D:/Repos/rocketchatx',
          turnCount: 7,
          inputTokens: 18_000,
          cacheReadTokens: 84_000,
          cacheWriteTokens: 8_000,
          outputTokens: 9_400,
          totalTokens: 119_400,
        },
      ],
    }));
    await useTokenUsage.getState().refresh();
  });

  // 1) 进入 AI 管家并从侧栏一键点击「Token 用量」
  await page.evaluate(async () => {
    const { useUI } = await new Function('return import("/src/stores/ui.ts")')();
    useUI.getState().setModule('butler-view');
  });

  await page.locator('details.work-first-more-features > summary').click();
  const navBtn = page.getByRole('button', { name: 'Token 用量' });
  await expect(navBtn).toBeVisible();
  await navBtn.click();

  const panel = page.getByTestId('token-usage-page');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Token 消耗统计' })).toBeVisible();

  // 默认近 7 天总计：127.2K + 220K + 19.6K + 259.5K + 119.4K = 745.7K (745,700)
  await expect(panel.getByTestId('token-usage-kpi-total')).toHaveText('745.7K');
  await expect(panel.getByText('AI 讨论组 / 圆桌').first()).toBeVisible();
  await expect(panel.getByText('群消息自动跟进').first()).toBeVisible();
  await expect(panel.getByText('验证 Tauri 三端签名与 SHA256 账本')).toBeVisible();

  if (SCRATCH_DIR) {
    await page.screenshot({ path: path.join(SCRATCH_DIR, 'token-usage-full.png') });
  }

  // 2) 切换引擎筛选为「Pi 管家」：127.2K + 220K + 19.6K = 366.8K
  await panel.getByRole('button', { name: 'Pi 管家' }).click();
  await expect(panel.getByTestId('token-usage-kpi-total')).toHaveText('366.8K');

  // 3) 切换时间窗口为「今日」：仅今日圆桌 127.2K
  await panel.getByRole('button', { name: '今日' }).click();
  await expect(panel.getByTestId('token-usage-kpi-total')).toHaveText('127.2K');

  // 重置为近 7 天 + 全部引擎，并检查无横向溢出
  await panel.getByRole('button', { name: '近 7 天' }).click();
  await panel.getByRole('button', { name: '全部引擎' }).click();
  const hasOverflow = await panel.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
  expect(hasOverflow).toBe(false);

  // 4) 进入「设置 → AI」确认内嵌面板渲染，且点击「打开完整面板」可一键跳回管家统计面
  await page.evaluate(async () => {
    const { useUI } = await new Function('return import("/src/stores/ui.ts")')();
    useUI.getState().setButlerView('conversation');
    useUI.getState().setModule('settings');
  });
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const embedded = page.getByTestId('token-usage-embedded');
  await expect(embedded).toBeVisible();
  await expect(embedded.getByTestId('token-usage-kpi-total')).toHaveText('745.7K');

  if (SCRATCH_DIR) {
    await embedded.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SCRATCH_DIR, 'token-usage-settings.png') });
  }

  await embedded.getByRole('button', { name: '打开完整面板' }).click();
  await expect(page.getByTestId('token-usage-page')).toBeVisible();

  expect(pageErrors).toEqual([]);
});
