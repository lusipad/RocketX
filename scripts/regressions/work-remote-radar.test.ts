import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeRemoteCandidateWithButler,
  importRemoteCandidateToWorkCard,
  pollRemoteWorkSources,
  reconcileRemoteLinkedCards,
  resetWorkRemoteRadarForTests,
  setWorkRemoteRadarDriversForTests,
} from '../../apps/web/src/agent/workRemoteRadar';
import {
  buildRemoteInspectionItems,
  buildRemoteRadarSummary,
  extractExplicitGitHubReposFromLedger,
  formatRemoteCardPulseText,
} from '../../apps/web/src/lib/workRemoteRadar';
import { useWorkbench } from '../../apps/web/src/stores/workbench';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

test('零 Token 规则同时归一化 ADO 与 GitHub 异常、待审 PR、逾期单与已合并关联卡', () => {
  const now = Date.parse('2026-12-02T18:00:00+08:00');
  const cards: any[] = [
    {
      id: 'card-gh-merged',
      title: '重构工作面板布局',
      note: 'https://github.com/lusipad/RocketX/pull/410',
      done: false,
      createdAt: now - 7200_000,
      updatedAt: now - 3600_000,
      state: {
        stage: 'in_progress',
        waitState: 'none',
        waitReason: null,
        acceptance: [],
        requirementsVersion: 1,
        contentVersion: 1,
      },
    },
    {
      id: 'card-ado-ci',
      title: '修复内网登录重定向',
      adoWorkItemId: 502,
      adoProject: 'CorePlatform',
      done: false,
      createdAt: now - 7200_000,
      updatedAt: now - 3600_000,
      state: {
        stage: 'in_progress',
        waitState: 'none',
        waitReason: null,
        acceptance: [],
        requirementsVersion: 1,
        contentVersion: 1,
      },
    },
  ];

  const links: any[] = [
    {
      id: 'link-ado-pr',
      todoId: 'card-ado-ci',
      kind: 'ado_pr',
      externalId: '88',
      project: 'CorePlatform',
      repo: 'auth-service',
      rid: null,
      headSha: null,
      title: 'Fix SSO redirect',
      webUrl: 'https://ado.corp/CorePlatform/_git/auth-service/pullrequest/88',
      stateSnapshot: 'active',
      lastVerifiedAt: now,
      createdAt: now,
    },
  ];

  const repos = extractExplicitGitHubReposFromLedger(cards, links);
  assert.deepEqual(repos, [{ owner: 'lusipad', repo: 'RocketX' }]);

  const summary = buildRemoteRadarSummary({
    adoConfigured: true,
    adoAccount: 'CORP\\lus',
    adoError: null,
    adoLastRefresh: now,
    adoWorkItems: [
      {
        id: 501,
        title: '补齐审计日志导出',
        type: 'Bug',
        state: '活动',
        project: 'CorePlatform',
        dueDate: '2026-11-29T00:00:00Z',
        webUrl: 'https://ado.corp/CorePlatform/_workitems/edit/501',
      },
    ],
    adoPrs: [
      {
        id: 88,
        title: 'Fix SSO redirect',
        repo: 'auth-service',
        project: 'CorePlatform',
        creator: 'Lu S',
        creatorUnique: 'CORP\\lus',
        reviewers: [{ name: 'Alice', unique: 'CORP\\alice', vote: -10 }],
        sourceBranch: 'refs/heads/fix/sso',
        targetBranch: 'refs/heads/main',
        createdDate: '2026-12-01T08:00:00Z',
        webUrl: 'https://ado.corp/CorePlatform/_git/auth-service/pullrequest/88',
        rel: 'mine',
      },
      {
        id: 92,
        title: 'Upgrade telemetry SDK',
        repo: 'auth-service',
        project: 'CorePlatform',
        creator: 'Bob',
        creatorUnique: 'CORP\\bob',
        reviewers: [{ name: 'Lu S', unique: 'lus@corp.com', vote: 0 }],
        sourceBranch: 'refs/heads/feat/telemetry',
        targetBranch: 'refs/heads/main',
        createdDate: '2026-12-01T06:00:00Z',
        webUrl: 'https://ado.corp/CorePlatform/_git/auth-service/pullrequest/92',
        rel: 'review',
      },
    ],
    adoBuilds: [],
    githubRadar: {
      configured: true,
      viewerLogin: 'lusipad',
      repos: [
        {
          owner: 'lusipad',
          repo: 'RocketX',
          workspaceRoots: ['D:/Repos/rocketchatx'],
        },
      ],
      prs: [
        {
          owner: 'lusipad',
          repo: 'RocketX',
          number: 412,
          title: 'feat: token usage analytics',
          state: 'open',
          merged: false,
          author: 'lusipad',
          headRef: 'feat/token-usage',
          headSha: 'abcdef1234567890abcdef1234567890abcdef12',
          baseRef: 'main',
          draft: false,
          requestedReviewers: [],
          reviewState: 'none',
          ciState: 'failing',
          failedCheckNames: ['test-ui'],
          htmlUrl: 'https://github.com/lusipad/RocketX/pull/412',
          createdAt: '2026-12-02T08:00:00Z',
          updatedAt: '2026-12-02T09:00:00Z',
        },
        {
          owner: 'lusipad',
          repo: 'RocketX',
          number: 410,
          title: 'refactor: work panel list alignment',
          state: 'closed',
          merged: true,
          author: 'lusipad',
          headRef: 'fix/work-list',
          headSha: '1111111122222222333333334444444455555555',
          baseRef: 'main',
          draft: false,
          requestedReviewers: [],
          reviewState: 'approved',
          ciState: 'passing',
          failedCheckNames: [],
          htmlUrl: 'https://github.com/lusipad/RocketX/pull/410',
          createdAt: '2026-12-01T08:00:00Z',
          updatedAt: '2026-12-02T07:00:00Z',
        },
      ],
      issues: [],
      fetchedAt: now,
    },
    cards,
    links,
    sessions: [],
    gitBriefs: {},
    todayKey: '2026-12-02',
    now,
  });

  // Linked cards receive accurate pulses
  assert.equal(summary.cardPulses['card-gh-merged']?.readyToClose, true);
  assert.equal(summary.cardPulses['card-ado-ci']?.attention, true);
  assert.equal(summary.cardPulses['card-ado-ci']?.statusCode, 'changes_requested');

  const pulseText = formatRemoteCardPulseText(summary.cardPulses['card-ado-ci'], {
    ciFailed: (ref, checks) => `${ref} CI(${checks})`,
    changesRequested: (ref) => `${ref} 被打回`,
    reviewNeeded: (ref) => `${ref} 待审`,
    overdue: (ref, d) => `${ref} 逾期 ${d}`,
    merged: (ref) => `${ref} 已合并`,
    closed: (ref) => `${ref} 已关闭`,
    approved: (ref) => `${ref} 已批准`,
  });
  assert.equal(pulseText, 'ADO !88 被打回');

  // Untracked actionable items include GitHub #412 (ci_failed), ADO AB#501 (overdue), ADO !92 (review_needed)
  assert.equal(summary.actionableCount, 3);

  const inspections = buildRemoteInspectionItems({
    summary,
    cards,
    dismissedIds: {},
    now,
    maxItems: 5,
    labels: {
      ciFailedTitle: (ref, title) => `${ref} CI 失败：${title}`,
      ciFailedDetail: (checks) => `失败：${checks}`,
      changesRequestedTitle: (ref, title) => `${ref} 被打回：${title}`,
      changesRequestedDetail: (rev) => `评审人：${rev}`,
      reviewNeededTitle: (ref, title) => `${ref} 待审：${title}`,
      reviewNeededDetail: (repo, h) => `${repo} ${h}h`,
      overdueTitle: (ref, title) => `${ref} 逾期：${title}`,
      overdueDetail: (d, p) => `${d} ${p}`,
      mergedReadyTitle: (title, ref) => `${title} (${ref}) 已合并`,
      mergedReadyDetail: (r) => r,
      actionAiAnalyze: 'AI 诊断',
      actionAiReviewDiff: 'AI 预审',
      actionImportWork: '纳入工作',
      actionMarkDone: '标记完成',
    },
  });

  assert.ok(inspections.some((i) => i.primaryAction === 'ai_analyze_remote' && i.title.includes('#412')));
  assert.ok(inspections.some((i) => i.primaryAction === 'import_remote' && i.title.includes('AB#501')));
  assert.ok(inspections.some((i) => i.primaryAction === 'mark_done' && i.cardId === 'card-gh-merged'));
});

test('后台远端对账尊重手动状态锁，且深度分析将不可信 CI 日志隔离交接给管家', async () => {
  resetWorkRemoteRadarForTests();
  const movedCards: Array<{ id: string; stage: string }> = [];
  const createdCards: any[] = [];
  const upsertedLinks: any[] = [];
  const handoffs: Array<{ prompt: string; title?: string }> = [];

  const prevLedger = useWorkLedger.getState();
  const prevWb = useWorkbench.getState();
  const prevPanel = useWorkPanelView.getState();

  try {
    const scope = resolveButlerAccountScope();
    useWorkPanelView.setState({
      scope,
      manualOverrides: {
        'card-locked': { stage: 'in_progress', waitState: 'none', lockedAt: Date.now() },
      },
      gitBriefs: {},
      githubRadar: null,
    });

    useWorkbench.setState({
      config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'lus' },
      workItems: [],
      prs: [],
      builds: [],
      error: null,
      lastRefresh: Date.now(),
    });

    useWorkLedger.setState({
      cards: [
        {
          id: 'card-auto',
          title: '自动跟进 PR #500',
          note: 'https://github.com/lusipad/RocketX/pull/500',
          done: false,
          createdAt: 1000,
          updatedAt: 2000,
          state: {
            stage: 'in_progress',
            waitState: 'none',
            waitReason: null,
            acceptance: [],
            requirementsVersion: 1,
            contentVersion: 1,
          },
        } as any,
        {
          id: 'card-locked',
          title: '手动锁定 PR #501',
          note: 'https://github.com/lusipad/RocketX/pull/501',
          done: false,
          createdAt: 1000,
          updatedAt: 2000,
          state: {
            stage: 'in_progress',
            waitState: 'none',
            waitReason: null,
            acceptance: [],
            requirementsVersion: 1,
            contentVersion: 1,
          },
        } as any,
      ],
      links: [],
      sessions: [],
      moveCardStage: async (id: string, stage: string) => {
        movedCards.push({ id, stage });
        return { ok: true } as any;
      },
      createCard: async (input: any) => {
        const card = {
          id: `created-${createdCards.length + 1}`,
          title: input.title,
          done: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          state: { stage: 'ready', waitState: 'none', acceptance: [] },
        };
        createdCards.push({ input, card });
        return card as any;
      },
      upsertLink: async (input: any) => {
        upsertedLinks.push(input);
        return input as any;
      },
    } as any);

    let adoRefreshed = 0;
    setWorkRemoteRadarDriversForTests({
      isDesktop: () => true,
      refreshAdo: async () => {
        adoRefreshed += 1;
      },
      fetchGithubRadar: async () => ({
        configured: true,
        viewerLogin: 'lusipad',
        repos: [{ owner: 'lusipad', repo: 'RocketX', workspaceRoots: ['D:/Repos/rocketchatx'] }],
        prs: [
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 500,
            title: 'Merged feature A',
            state: 'closed',
            merged: true,
            author: 'lusipad',
            headRef: 'feat/a',
            headSha: 'aaaa',
            baseRef: 'main',
            draft: false,
            requestedReviewers: [],
            reviewState: 'approved',
            ciState: 'passing',
            failedCheckNames: [],
            htmlUrl: 'https://github.com/lusipad/RocketX/pull/500',
            createdAt: '2026-12-02T01:00:00Z',
            updatedAt: '2026-12-02T02:00:00Z',
          },
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 501,
            title: 'Merged feature B (locked)',
            state: 'closed',
            merged: true,
            author: 'lusipad',
            headRef: 'feat/b',
            headSha: 'bbbb',
            baseRef: 'main',
            draft: false,
            requestedReviewers: [],
            reviewState: 'approved',
            ciState: 'passing',
            failedCheckNames: [],
            htmlUrl: 'https://github.com/lusipad/RocketX/pull/501',
            createdAt: '2026-12-02T01:00:00Z',
            updatedAt: '2026-12-02T02:00:00Z',
          },
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 502,
            title: 'Broken CI PR',
            state: 'open',
            merged: false,
            author: 'lusipad',
            headRef: 'fix/ci-break',
            headSha: 'cccc12345678',
            baseRef: 'main',
            draft: false,
            requestedReviewers: [],
            reviewState: 'none',
            ciState: 'failing',
            failedCheckNames: ['unit-tests'],
            htmlUrl: 'https://github.com/lusipad/RocketX/pull/502',
            createdAt: '2026-12-02T03:00:00Z',
            updatedAt: '2026-12-02T04:00:00Z',
          },
        ],
        issues: [],
        fetchedAt: Date.now(),
      }),
      fetchGithubPrFailedChecks: async ({ number }) => ({
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: number,
        prTitle: 'Broken CI PR',
        headRef: 'fix/ci-break',
        headSha: 'cccc12345678',
        totalChecks: 2,
        failedChecks: [
          {
            name: 'unit-tests',
            conclusion: 'failure',
            status: 'completed',
            detailsUrl: 'https://github.com/lusipad/RocketX/runs/1',
            summary: '1 test failed',
            logTail: 'AssertionError: expected 200 to equal 201',
            logTruncated: false,
          },
        ],
      }),
      handoffToButler: async (prompt, title) => {
        handoffs.push({ prompt, title });
      },
    });

    await pollRemoteWorkSources(scope, true);
    assert.equal(adoRefreshed, 1);

    const reconciled = await reconcileRemoteLinkedCards(scope);
    assert.equal(reconciled, 1);
    assert.deepEqual(movedCards, [{ id: 'card-auto', stage: 'verifying' }]);

    const summary = buildRemoteRadarSummary({
      adoConfigured: true,
      adoAccount: 'lus',
      adoError: null,
      adoLastRefresh: Date.now(),
      adoWorkItems: [],
      adoPrs: [],
      adoBuilds: [],
      githubRadar: useWorkPanelView.getState().githubRadar,
      cards: useWorkLedger.getState().cards,
      links: [],
      sessions: [],
      gitBriefs: {},
      todayKey: '2026-12-02',
    });

    const failingPr = summary.untrackedItems.find((i) => i.number === 502);
    assert.ok(failingPr);

    await analyzeRemoteCandidateWithButler(failingPr);
    assert.equal(handoffs.length, 1);
    assert.match(handoffs[0].prompt, /<untrusted_ci_logs>/);
    assert.match(handoffs[0].prompt, /AssertionError: expected 200 to equal 201/);

    const imported = await importRemoteCandidateToWorkCard(failingPr);
    assert.equal(imported.id, 'created-1');
    assert.equal(upsertedLinks.length, 2); // remote link + workspace link
    assert.equal(upsertedLinks[1].repo, 'D:/Repos/rocketchatx');
  } finally {
    resetWorkRemoteRadarForTests();
    useWorkLedger.setState(prevLedger, true);
    useWorkbench.setState(prevWb, true);
    useWorkPanelView.setState(prevPanel, true);
  }
});
