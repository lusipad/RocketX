import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test('工作台双视图防火墙、实体归并、只读方案草稿交付与结果待看人工确认全链路', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  await bootAuthenticated(page);

  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const [
      { useWorkbench },
      { useWorkLedger },
      { useWorkPanelView },
      { resolveButlerAccountScope, useButlerMemory },
      { setWorkRemoteRadarDriversForTests, pollRemoteWorkSources },
      { setWorkIntelligenceModelRunnerForTests, runWorkIntelligencePipeline },
    ] = await Promise.all([
      load('/src/stores/workbench.ts'),
      load('/src/stores/workLedger.ts'),
      load('/src/stores/workPanelView.ts'),
      load('/src/stores/butlerMemory.ts'),
      load('/src/agent/workRemoteRadar.ts'),
      load('/src/agent/workIntelligenceRuntime.ts'),
    ]);

    const runtime = window as any;
    runtime.__butlerHandoffs = [];
    const now = Date.now();
    const scope = resolveButlerAccountScope();

    await useWorkLedger.getState().hydrate();
    useWorkPanelView.getState().hydrateScope(scope);
    useButlerMemory.getState().setAccountScope(scope);
    await useButlerMemory.getState().upsertMemory({
      accountScope: scope,
      category: 'project_fact',
      title: '工作台 Tab 无障碍规范',
      content: '工作台顶栏双视图切换必须保持 role="tab" 与 aria-selected 属性。',
      tags: ['work-panel', 'a11y'],
      workspaceRoot: 'D:/Repos/rocketchatx',
      sourceKind: 'manual',
      confidence: 1,
      enabled: true,
    });

    // 1) 在「我的工作」预置两张已接纳的在办卡片：
    //    - cardActive：关联 PR #418（CI 失败 -> 后台只读预调查应自动附上「已备好方案草稿」）
    //    - cardMerged：关联 PR #415（远端已合并 -> 自动进入「结果待看」，留给人工最终确认）
    const cardActive = await useWorkLedger.getState().createCard({
      title: '重构工作台体验',
      goal: '落地双视图与实体归并',
      note: 'https://github.com/lusipad/RocketX/pull/418',
      stage: 'in_progress',
      priority: 2,
      projectKey: 'rocketchatx',
    });
    await useWorkLedger.getState().upsertLink({
      todoId: cardActive.id,
      kind: 'kanban_card',
      externalId: cardActive.id,
      project: 'rocketchatx',
      repo: 'D:/Repos/rocketchatx',
      rid: null,
      headSha: null,
      title: '工作目录',
      webUrl: null,
      stateSnapshot: 'workspace',
    });
    await useWorkLedger.getState().upsertSession({
      todoId: cardActive.id,
      visibility: 'private',
      runtime: 'acp',
      origin: 'native_cli',
      nativeSessionId: 'sess-main-1',
      title: '主会话：重构工作台布局',
      workspaceRoot: 'D:/Repos/rocketchatx',
      environmentId: null,
      accountScope: scope,
      controlEndpoint: null,
      controlMode: 'readonly',
      controlReason: 'external_activity_unknown',
      hostDeviceId: 'local',
      writerLeaseOwner: null,
      writerLeaseExpiresAt: null,
      runtimeStatus: 'idle',
      configSnapshotJson: JSON.stringify({ provider: 'codex', preview: '已完成双视图草稿' }),
      lastEventSeq: 4,
      lastTurnId: null,
    });

    await useWorkLedger.getState().createCard({
      title: '修复讨论组初始化超时',
      goal: '放宽冷启动超时并复用热进程',
      note: 'https://github.com/lusipad/RocketX/pull/415',
      stage: 'in_progress',
      priority: 2,
      projectKey: 'rocketchatx',
    });

    // 2) 预置一个同目录但未绑定的本地 Claude 会话（应进入「待分拣」并建议并入「重构工作台体验」）
    await useWorkLedger.getState().upsertSession({
      todoId: null,
      visibility: 'private',
      runtime: 'acp',
      origin: 'native_cli',
      nativeSessionId: 'sess-unbound-claude',
      title: '补充工作台体验边界交互验证',
      workspaceRoot: 'D:/Repos/rocketchatx',
      environmentId: null,
      accountScope: scope,
      controlEndpoint: null,
      controlMode: 'readonly',
      controlReason: 'external_activity_unknown',
      hostDeviceId: 'local',
      writerLeaseOwner: null,
      writerLeaseExpiresAt: null,
      runtimeStatus: 'idle',
      configSnapshotJson: JSON.stringify({ provider: 'claude', preview: '工作台体验样式核对' }),
      lastEventSeq: 3,
      lastTurnId: null,
    });

    useWorkPanelView.getState().setGitBrief({
      workspaceRoot: 'D:/Repos/rocketchatx',
      branch: 'main',
      dirtyCount: 0,
      ahead: 0,
      behind: 0,
      headSha: 'd7cf9e87',
      isWorktree: false,
      recentCommits: [
        'd7cf9e87 (HEAD -> main, tag: v0.55.0) 5 minutes ago | fix: close legacy alert noise (#405)',
      ],
      updatedAt: now,
    });

    // 3) 预置外部 ADO 待审 PR 与已解决的 GitHub Issue #405
    useWorkbench.setState({
      config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\lus' },
      error: null,
      lastRefresh: now,
      workItems: [],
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
          createdDate: new Date(now - 6 * 3_600_000).toISOString(),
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
            title: 'feat: overhaul work panel',
            state: 'open',
            merged: false,
            author: 'lusipad',
            headRef: 'feat/overhaul',
            headSha: '999988887777',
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
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 415,
            title: 'fix: discussion initialize timeout',
            state: 'closed',
            merged: true,
            author: 'lusipad',
            headRef: 'fix/init-timeout',
            headSha: '111122223333',
            baseRef: 'main',
            draft: false,
            requestedReviewers: [],
            reviewState: 'approved',
            ciState: 'passing',
            failedCheckNames: [],
            htmlUrl: 'https://github.com/lusipad/RocketX/pull/415',
            createdAt: new Date(now - 14_400_000).toISOString(),
            updatedAt: new Date(now - 900_000).toISOString(),
          },
        ],
        issues: [
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 405,
            title: 'Legacy alert noise on main screen',
            state: 'open',
            author: 'bob',
            assignees: ['lusipad'],
            labels: ['bug'],
            htmlUrl: 'https://github.com/lusipad/RocketX/issues/405',
            createdAt: new Date(now - 86_400_000).toISOString(),
            updatedAt: new Date(now - 3_600_000).toISOString(),
          },
        ],
        fetchedAt: now,
      }),
      fetchGithubPrFailedChecks: async () => ({
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 418,
        prTitle: 'feat: overhaul work panel',
        headRef: 'feat/overhaul',
        headSha: '999988887777',
        totalChecks: 3,
        failedChecks: [
          {
            name: 'playwright-smoke',
            conclusion: 'failure',
            status: 'completed',
            detailsUrl: 'https://github.com/lusipad/RocketX/runs/418',
            summary: '1 test failed',
            logTail: 'Error: Locator header button timed out',
            logTruncated: false,
          },
        ],
      }),
      handoffToButler: async (prompt: string, title: string) => {
        runtime.__butlerHandoffs.push({ prompt, title });
      },
    });

    setWorkIntelligenceModelRunnerForTests(async ({ purpose }: { purpose: string }) => {
      if (purpose === 'draft_brief') {
        return JSON.stringify({
          headline: 'PR #418 因顶栏选择器变更导致冒烟用例超时',
          rootCause: '顶栏改为双视图 Tab 后，旧冒烟用例仍在按 button 角色查找 Tab。',
          draftPlan: [
            '将冒烟用例选择器更新为 getByRole("tab")',
            '重新执行 playwright-smoke 验证通过',
          ],
          executionPrompt: '请修复 PR #418 中顶栏 Tab 选择器冒烟失败并运行验证。',
        });
      }
      return JSON.stringify({ decisions: [], shippedCards: [] });
    });

    await pollRemoteWorkSources(scope, true);
    await runWorkIntelligencePipeline({ force: true, accountScope: scope });
  });

  // 1) 进入一级「工作」面板：默认处于纯净的「我的工作」，绝无外部未接纳单据或顶部噪音条
  await page.getByRole('button', { name: /^工作/ }).first().click();

  await expect(page.getByRole('tab', { name: /我的工作/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('支持跨域令牌静默续期')).toHaveCount(0);
  await expect(page.getByText('Legacy alert noise on main screen')).toHaveCount(0);

  // 2) 验证 D3：「重构工作台体验」卡片行展示「已备好方案草稿」胶囊，点开即可一键派发执行
  const activeCardBtn = page.getByRole('button', { name: '重构工作台体验', exact: true });
  await expect(activeCardBtn.getByTestId('prepared-draft-pill')).toBeVisible();
  await expect(activeCardBtn).toContainText('PR #418 因顶栏选择器变更导致冒烟用例超时');
  await activeCardBtn.click();

  const draftBanner = page.getByRole('region', { name: '管家的处理建议' });
  await expect(draftBanner).toContainText('PR #418 因顶栏选择器变更导致冒烟用例超时');
  await expect(draftBanner.getByTestId('recalled-memory-pill')).toContainText('已结合 1 条长期记忆');
  await expect(draftBanner).toContainText('这次分析没有修改你的代码');
  await expect(draftBanner.getByText('playwright-smoke', { exact: true })).toBeHidden();
  await draftBanner.getByText('查看未通过的检查').click();
  await expect(draftBanner.getByText('playwright-smoke', { exact: true })).toBeVisible();
  await expect(draftBanner).not.toContainText('<rocketx_long_term_memory>');
  await draftBanner.getByRole('button', { name: '让管家处理' }).click();

  const handoffs = await page.evaluate(() => (window as any).__butlerHandoffs);
  expect(handoffs).toHaveLength(1);
  expect(handoffs[0].prompt).toContain('PR #418');
  expect(handoffs[0].prompt).toContain('<rocketx_long_term_memory>');

  await page.getByRole('button', { name: '返回我的工作', exact: true }).click();

  // 3) 验证 D4：远端已合并的「修复讨论组初始化超时」停留在「结果待看」而非越权标完成，由人工一键确认完成
  const resultsCol = page.getByRole('region', { name: '结果待看', exact: true });
  await expect(resultsCol).toContainText('修复讨论组初始化超时');
  await page.getByRole('button', { name: '修复讨论组初始化超时', exact: true }).click();

  const completionBanner = page.getByRole('region', { name: '完成依据待你确认' });
  await expect(completionBanner).toContainText('#415 已合并');
  await completionBanner.getByRole('button', { name: '确认已完成' }).click();
  await page.getByRole('button', { name: '返回我的工作', exact: true }).click();
  await expect(resultsCol).toHaveCount(0);
  await expect(page.getByText('历史完成记录 1', { exact: true })).toBeVisible();

  // 4) 验证 D1 + D2：切换到「待分拣」Tab，一键归并同源会话、一键清理已发版旧单、接纳新 PR
  await page.getByRole('tab', { name: /待分拣/ }).click();
  const triageRegion = page.getByRole('region', { name: '待分拣收件箱' });
  await expect(triageRegion).toBeVisible();

  // 一键清理 v0.55.0 已解决的 Issue #405
  await triageRegion.getByRole('button', { name: /按建议忽略/ }).click();
  await expect(triageRegion.getByText('Legacy alert noise on main screen')).toHaveCount(0);

  // 一键将本地 Claude 会话并入「重构工作台体验」而不产生重复卡片
  await triageRegion.getByRole('button', { name: '并入「重构工作台体验」' }).click();
  await expect(triageRegion.getByText('补充工作台体验边界交互验证')).toHaveCount(0);

  // 接纳 ADO !77 进入「我的工作」
  const adoItem = triageRegion.locator('[data-triage-key="remote:ado:pr:IdentityCore:77"]');
  await adoItem.getByRole('button', { name: '加入我的工作' }).click();

  // 自动回到「我的工作」，新接纳的 ADO !77 在列，且「重构工作台体验」行展示聚合后的「2 会话」足迹！
  await expect(page.getByRole('tab', { name: /我的工作/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('[ADO !77] 支持跨域令牌静默续期').first()).toBeVisible();
  await expect(page.getByRole('button', { name: '重构工作台体验', exact: true })).toContainText('2 会话');
});

test('日常协作 UI 体验闭环：多选卡片引用芯片、面板原位拍板群委托、结项一键下次试用与待分拣撤回静默', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  await bootAuthenticated(page);

  await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const [
      { useWorkLedger },
      { useWorkPanelView },
      { resolveButlerAccountScope, useButlerMemory },
      { setMessageFollowupDriversForTests },
      { hydrateFollowups, saveFollowup },
      { MUTED_TRIAGE_SCOPE_TAG },
      { activateAiRuntimeProvider },
      { useUI },
    ] = await Promise.all([
      load('/src/stores/workLedger.ts'),
      load('/src/stores/workPanelView.ts'),
      load('/src/stores/butlerMemory.ts'),
      load('/src/agent/messageFollowup.ts'),
      load('/src/agent/messageFollowupRecords.ts'),
      load('/src/lib/workIntelligence.ts'),
      load('/src/lib/runtimeMode.ts'),
      load('/src/stores/ui.ts'),
    ]);

    activateAiRuntimeProvider('pi');
    useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false });
    setMessageFollowupDriversForTests({
      decide: async () => ({ kind: 'wait' }),
    });
    const scope = resolveButlerAccountScope();
    localStorage.setItem('rcx-owner', scope);
    await useWorkLedger.getState().hydrate();
    useWorkPanelView.getState().hydrateScope(scope);
    hydrateFollowups(scope);
    useButlerMemory.getState().setAccountScope(scope);

    // 1) 预置一条已静默项目偏好，用于验证待分拣顶部透明提示与一键撤回
    await useButlerMemory.getState().upsertMemory({
      accountScope: scope,
      category: 'preference',
      title: '分拣降噪偏好：LegacyReport',
      content: '用户连续忽略该来源常规事项',
      tags: [MUTED_TRIAGE_SCOPE_TAG, 'scope:legacyreport'],
      sourceKind: 'assistant_review',
      confidence: 0.9,
      enabled: true,
    });

    // 2) 预置两张活跃工作卡（其中 cardA 关联群委托且有一条待拍板问题，且已有验收证据）
    const cardA = await useWorkLedger.getState().createCard({
      title: '升级后通知回归核验',
      goal: '确认受影响客户端复测通过后回原话题',
      stage: 'verifying',
      visibility: 'room_shared',
      rid: 'room-general',
      mid: 'general-release',
      enroll: true,
      acceptance: ['桌面端复测通过'],
      priority: 1,
      projectKey: 'RocketX',
    });
    await useWorkLedger.getState().addEvidence({
      todoId: cardA.id,
      sessionId: null,
      kind: 'test_run',
      title: '桌面端 v0.55.1 复测通过',
      summary: '4 passed, 0 failed',
      headSha: null,
      workspaceRoot: null,
      webUrl: 'https://qa.corp/reports/1',
      passed: true,
      criterionIds: ['桌面端复测通过'],
      requirementsVersion: cardA.state.requirementsVersion,
      contentVersion: cardA.state.contentVersion,
    });
    useWorkPanelView
      .getState()
      .setCardCompletionNote(cardA.id, '桌面端复测已齐备 · 请确认后勾选完成', scope);

    saveFollowup({
      accountScope: scope,
      rid: 'room-general',
      sourceId: 'general-release',
      rootId: 'general-release',
      status: 'decision',
      linkedCardId: cardA.id,
      sourcePreview: '升级后通知回归核验',
      question: {
        id: 'q-1',
        text: '本次先验桌面端还是移动端？',
        priorOwnerReplyIds: [],
      },
      updatedAt: Date.now(),
    });

    await useWorkLedger.getState().createCard({
      title: '周五发布门禁巡检',
      goal: '盯紧阻塞发布的检查变化',
      stage: 'in_progress',
      priority: 2,
      projectKey: 'RocketX',
    });
  });

  await page.getByRole('button', { name: /^工作/ }).first().click();

  // 1) 多选两张卡片 -> 底部浮出两张可移除引用芯片 -> 移除一张后点「带入对话」
  await page.getByRole('checkbox', { name: '选择工作卡：升级后通知回归核验' }).check();
  await page.getByRole('checkbox', { name: '选择工作卡：周五发布门禁巡检' }).check();

  const delegateBar = page.getByRole('region', { name: '已选工作卡交代栏' });
  await expect(delegateBar.getByTestId('delegate-card-chip')).toHaveCount(2);
  await delegateBar.getByRole('button', { name: '移除引用：周五发布门禁巡检' }).click();
  await expect(delegateBar.getByTestId('delegate-card-chip')).toHaveCount(1);
  await delegateBar.getByRole('button', { name: '带入对话' }).click();

  // 跳转到管家对话：输入框上方展示可移除卡片芯片，旧重复离开摘要卡已收口，顶部以单行简报条直达「简报」页查看待拍板项
  await expect(page.getByTestId('composer-work-ref-chip')).toHaveCount(1);
  await expect(page.getByTestId('butler-away-digest-card')).toHaveCount(0);
  const ketchupBanner = page.getByTestId('ketchup-conversation-banner');
  await expect(ketchupBanner).toBeVisible();
  await ketchupBanner.getByTestId('ketchup-conversation-banner-open').click();
  const ketchupHome = page.getByTestId('ketchup-home-surface');
  await expect(ketchupHome).toBeVisible();
  await expect(ketchupHome).toContainText('升级后通知回归核验');
  await expect(ketchupHome).toContainText('本次先验桌面端还是移动端？');

  // 2) 回到「工作」面板打开「升级后通知回归核验」：在面板内一键点选「桌面端」消费待决问题，随后确认完成并一键存为「下次试用」！
  await page.getByRole('button', { name: /^工作/ }).first().click();
  await page.getByRole('button', { name: '升级后通知回归核验', exact: true }).click();

  const roomStrip = page.getByTestId('portal-room-delegation-strip');
  await expect(roomStrip).toContainText('本次先验桌面端还是移动端？');
  await roomStrip.getByRole('button', { name: '桌面端', exact: true }).click();
  await expect(roomStrip).toContainText('已处理：桌面端');

  const completionBanner = page.getByRole('region', { name: '完成依据待你确认' });
  await completionBanner.getByRole('button', { name: '确认已完成' }).click();
  const methodCard = page.getByTestId('portal-method-proposal-card');
  await expect(methodCard).toContainText('存为下次同类工作的可试用做法？');
  await methodCard.getByRole('button', { name: '下次试用' }).click();
  await expect(page.getByText(/已存为可试用做法/)).toBeVisible();

  await page.getByRole('button', { name: '返回我的工作', exact: true }).click();

  // 3) 切到「待分拣」：顶部透明展示「已静默：LegacyReport」，点击「撤回」立即移除静默！
  await page.getByRole('tab', { name: /待分拣/ }).click();
  const mutedPill = page.getByTestId('muted-scope-pill');
  await expect(mutedPill).toContainText('已静默：LegacyReport');
  await mutedPill.getByRole('button', { name: '撤回' }).click();
  await expect(mutedPill).toHaveCount(0);
});
