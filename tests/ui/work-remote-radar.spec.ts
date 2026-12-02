import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test('一级工作面板主动巡检 ADO 与 GitHub 异常，支持一键 AI 诊断修复与纳入工作列表', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  await bootAuthenticated(page);

  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const [
      { useWorkbench },
      { useWorkLedger },
      { useWorkPanelView },
      { setWorkRemoteRadarDriversForTests, pollRemoteWorkSources },
    ] = await Promise.all([
      load('/src/stores/workbench.ts'),
      load('/src/stores/workLedger.ts'),
      load('/src/stores/workPanelView.ts'),
      load('/src/agent/workRemoteRadar.ts'),
    ]);

    const runtime = window as any;
    runtime.__remoteButlerHandoffs = [];

    const now = Date.now();
    useWorkbench.setState({
      config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\lus' },
      error: null,
      lastRefresh: now,
      workItems: [
        {
          id: 608,
          title: '补齐内网 SSO 证书轮换校验',
          type: 'Task',
          state: '活动',
          project: 'IdentityCore',
          dueDate: '2020-01-01T00:00:00Z',
          webUrl: 'https://ado.corp/IdentityCore/_workitems/edit/608',
        },
      ],
      prs: [
        {
          id: 77,
          title: '支持跨域令牌静默续期',
          repo: 'identity-gateway',
          project: 'IdentityCore',
          creator: 'Alice',
          creatorUnique: 'CORP\\alice',
          reviewers: [{ name: 'Lu S', unique: 'CORP\\lus', vote: 0 }],
          sourceBranch: 'refs/heads/feat/silent-refresh',
          targetBranch: 'refs/heads/main',
          createdDate: new Date(now - 30 * 3_600_000).toISOString(),
          webUrl: 'https://ado.corp/IdentityCore/_git/identity-gateway/pullrequest/77',
          rel: 'review',
        },
      ],
      builds: [],
    });

    setWorkRemoteRadarDriversForTests({
      isDesktop: () => true,
      refreshAdo: async () => {},
      fetchGithubRadar: async () => ({
        configured: true,
        viewerLogin: 'lusipad',
        repos: [{ owner: 'lusipad', repo: 'RocketX', workspaceRoots: ['D:/Repos/rocketchatx'] }],
        prs: [
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 418,
            title: 'feat: work panel remote radar',
            state: 'open',
            merged: false,
            author: 'lusipad',
            headRef: 'feat/remote-radar',
            headSha: '9999888877776666555544443333222211110000',
            baseRef: 'main',
            draft: false,
            requestedReviewers: [],
            reviewState: 'none',
            ciState: 'failing',
            failedCheckNames: ['playwright-smoke'],
            htmlUrl: 'https://github.com/lusipad/RocketX/pull/418',
            createdAt: new Date(now - 7200_000).toISOString(),
            updatedAt: new Date(now - 1800_000).toISOString(),
          },
        ],
        issues: [],
        fetchedAt: now,
      }),
      fetchGithubPrFailedChecks: async () => ({
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 418,
        prTitle: 'feat: work panel remote radar',
        headRef: 'feat/remote-radar',
        headSha: '9999888877776666555544443333222211110000',
        totalChecks: 3,
        failedChecks: [
          {
            name: 'playwright-smoke',
            conclusion: 'failure',
            status: 'completed',
            detailsUrl: 'https://github.com/lusipad/RocketX/runs/418',
            summary: '1 test failed',
            logTail: 'Error: Timeout 5000ms exceeded waiting for locator',
            logTruncated: false,
          },
        ],
      }),
      handoffToButler: async (prompt: string, title?: string) => {
        runtime.__remoteButlerHandoffs.push({ prompt, title });
      },
    });

    await useWorkLedger.getState().hydrate();
    useWorkPanelView.getState().hydrateScope();
    await pollRemoteWorkSources(undefined, true);
  });

  // 1) 从左侧一级导航进入「工作」面板
  await page.getByRole('button', { name: /^工作/ }).first().click();

  // 2) 顶部巡检条零 Token 自动浮出 GitHub 失败 CI、ADO 逾期工作项与待审 PR
  const strip = page.getByRole('region', { name: /简报|巡检|Briefing/i }).or(page.locator('.work-control-brief'));
  await expect(strip).toBeVisible();
  await expect(strip).toContainText('#418 CI 失败');
  await expect(strip).toContainText('AB#608 已逾期');

  // 3) 点击右上角「ADO / GitHub」按钮（带未纳管待处理数字角标 3）进入远端动态抽屉
  const remoteBtn = page.getByRole('button', { name: '查看 ADO 与 GitHub 远端动态' });
  await expect(remoteBtn).toContainText('3');
  await remoteBtn.click();

  const drawer = page.getByRole('region', { name: 'ADO / GitHub 远端动态与待办' });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('ADO 已连接');
  await expect(drawer).toContainText('GitHub 已连接（1 个仓库）');

  // 4) 对 GitHub 失败 PR 一键触发「AI 诊断修复」，确认读取真实失败日志并带防注入围栏交接管家
  const ghRow = drawer.locator('[data-remote-key="github:pr:lusipad/RocketX#418"]');
  await expect(ghRow).toContainText('playwright-smoke');
  await ghRow.getByRole('button', { name: 'AI 诊断修复' }).click();

  const handoffs = await page.evaluate(() => (window as any).__remoteButlerHandoffs);
  expect(handoffs).toHaveLength(1);
  expect(handoffs[0].prompt).toContain('<untrusted_ci_logs>');
  expect(handoffs[0].prompt).toContain('Timeout 5000ms exceeded');

  // 5) 切换到「待我评审」筛选，把 ADO PR !77 一键「纳入工作」并自动回到工作详情
  await drawer.getByRole('button', { name: /待我评审/ }).click();
  const adoPrRow = drawer.locator('[data-remote-key="ado:pr:IdentityCore:77"]');
  await expect(adoPrRow).toContainText('支持跨域令牌静默续期');
  await adoPrRow.getByRole('button', { name: '纳入工作' }).click();

  // 抽屉关闭并选中新纳入的工作卡片
  await expect(drawer).toHaveCount(0);
  await expect(page.getByText('[ADO !77] 支持跨域令牌静默续期').first()).toBeVisible();
});
