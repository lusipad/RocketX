import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { enUS } from '../../apps/web/src/i18n/locales/en-US';
import { zhCN } from '../../apps/web/src/i18n/locales/zh-CN';
import {
  buildTokenUsageDashboardView,
  computeCacheHitPercent,
  formatCompactTokens,
  workspaceShortName,
  type TokenUsageReport,
} from '../../apps/web/src/lib/tokenUsage';
import {
  setTokenUsageFetcherForTests,
  useTokenUsage,
} from '../../apps/web/src/stores/tokenUsage';

test('Token 用量投影引擎：跨时间窗口、引擎筛选、缓存命中省流率与模型/场景/会话聚合精确一致', () => {
  const nowMs = new Date(2026, 11, 2, 16, 0, 0, 0).getTime();
  const DAY = 86_400_000;

  const sampleReport: TokenUsageReport = {
    generatedAt: nowMs,
    scannedFiles: 12,
    slices: [
      {
        timestampMs: nowMs - 30 * 60_000,
        engine: 'pi',
        scene: 'ai_discussion',
        provider: 'deepseek',
        model: 'deepseek-v4-flash',
        sessionId: 'pi-disc-1',
        sessionTitle: 'AI 讨论 · 系统架构 · 核心改造群',
        workspaceRoot: 'D:/Repos/rocketchatx',
        turnCount: 4,
        inputTokens: 8_000,
        cacheReadTokens: 32_000,
        cacheWriteTokens: 0,
        outputTokens: 2_500,
        totalTokens: 42_500,
      },
      {
        timestampMs: nowMs - 2 * DAY,
        engine: 'pi',
        scene: 'message_followup',
        provider: 'deepseek',
        model: 'deepseek-v4-flash',
        sessionId: 'pi-message-followup',
        sessionTitle: '群消息自动跟进',
        workspaceRoot: '',
        turnCount: 6,
        inputTokens: 3_000,
        cacheReadTokens: 2_000,
        cacheWriteTokens: 0,
        outputTokens: 900,
        totalTokens: 5_900,
      },
      {
        timestampMs: nowMs - 4 * DAY,
        engine: 'codex',
        scene: 'codex_cli',
        provider: 'openai',
        model: 'gpt-5.4',
        sessionId: 'codex-1',
        sessionTitle: '重构桌面端打包脚本',
        workspaceRoot: 'D:/Repos/rocketchatx',
        turnCount: 10,
        inputTokens: 15_000,
        cacheReadTokens: 85_000,
        cacheWriteTokens: 0,
        outputTokens: 6_000,
        totalTokens: 106_000,
      },
      {
        timestampMs: nowMs - 18 * DAY,
        engine: 'claude',
        scene: 'claude_code',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        sessionId: 'claude-1',
        sessionTitle: '排查权限网关缓存竞态',
        workspaceRoot: '/Users/dev/gateway',
        turnCount: 5,
        inputTokens: 4_000,
        cacheReadTokens: 20_000,
        cacheWriteTokens: 6_000,
        outputTokens: 3_000,
        totalTokens: 33_000,
      },
    ],
  };

  // 1) 1d 仅包含今日圆桌记录
  const view1d = buildTokenUsageDashboardView(sampleReport, {
    range: '1d',
    engine: 'all',
    nowMs,
  });
  assert.equal(view1d.totals.totalTokens, 42_500);
  assert.equal(view1d.totals.turnCount, 4);
  assert.equal(view1d.totals.sessionCount, 1);
  assert.equal(view1d.totals.cacheHitPercent, 80);

  // 2) 7d 全部引擎包含 Pi 圆桌 + 群消息跟进 + Codex，不含 18 天前的 Claude
  const view7d = buildTokenUsageDashboardView(sampleReport, {
    range: '7d',
    engine: 'all',
    nowMs,
  });
  assert.equal(view7d.totals.totalTokens, 42_500 + 5_900 + 106_000);
  assert.equal(view7d.byModel[0]?.model, 'gpt-5.4');
  assert.equal(view7d.topSessions[0]?.sessionId, 'codex-1');
  assert.equal(view7d.topSessions[0]?.workspaceLabel, 'rocketchatx');

  // 3) 7d + 筛选 Pi 管家引擎：仅聚出 ai_discussion 与 message_followup 两个场景
  const view7dPi = buildTokenUsageDashboardView(sampleReport, {
    range: '7d',
    engine: 'pi',
    nowMs,
  });
  assert.equal(view7dPi.totals.totalTokens, 48_400);
  assert.deepEqual(
    view7dPi.byScene.map((s) => s.scene),
    ['ai_discussion', 'message_followup'],
  );

  // 4) 30d 包含 18 天前的 Claude 会话
  const view30d = buildTokenUsageDashboardView(sampleReport, {
    range: '30d',
    engine: 'all',
    nowMs,
  });
  assert.equal(view30d.totals.totalTokens, 187_400);
  assert.equal(view30d.totals.sessionCount, 4);
  assert.equal(view30d.dailyBuckets.length, 30);

  // 5) 紧凑数值与路径辅助函数
  assert.equal(formatCompactTokens(9_850), '9,850');
  assert.equal(formatCompactTokens(42_500), '42.5K');
  assert.equal(formatCompactTokens(1_250_000), '1.25M');
  assert.equal(computeCacheHitPercent(2000, 6000, 2000), 60);
  assert.equal(workspaceShortName('D:\\Repos\\rocketchatx\\'), 'rocketchatx');
});

test('useTokenUsage 状态库并发刷新去重且 UI 入口与双语契约完整对齐', async () => {
  let fetchCount = 0;
  setTokenUsageFetcherForTests(async () => {
    fetchCount += 1;
    await new Promise((r) => setTimeout(r, 20));
    return {
      generatedAt: Date.now(),
      scannedFiles: 3,
      slices: [],
    };
  });

  try {
    await Promise.all([
      useTokenUsage.getState().refresh(),
      useTokenUsage.getState().refresh(),
    ]);
    assert.equal(fetchCount, 1, '并发 refresh 调用应合并为单次底层扫描');
    assert.equal(useTokenUsage.getState().report?.scannedFiles, 3);
  } finally {
    setTokenUsageFetcherForTests(null);
    useTokenUsage.getState().setReportForTests(null);
  }

  const butlerPage = readFileSync('apps/web/src/pages/ButlerPage.tsx', 'utf8');
  const history = readFileSync('apps/web/src/components/ButlerConversationHistory.tsx', 'utf8');
  const aiSettings = readFileSync('apps/web/src/components/AiSettings.tsx', 'utf8');
  const panel = readFileSync('apps/web/src/components/ButlerTokenUsagePanel.tsx', 'utf8');

  assert.match(butlerPage, /activeView === 'token-usage'/);
  assert.match(history, /setButlerView\('token-usage'\)/);
  assert.match(aiSettings, /<ButlerTokenUsagePanel compact \/>/);
  assert.match(panel, /h-\[52px\] min-h-\[52px\]/);

  assert.equal(zhCN['butler.history.navTokenUsage'], 'Token 用量');
  assert.equal(enUS['butler.history.navTokenUsage'], 'Token Usage');
  assert.equal(zhCN['butler.tokenUsage.title'], 'Token 消耗统计');
  assert.ok(enUS['butler.tokenUsage.title'].length > 0);
});
