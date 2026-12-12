import '../../apps/web/src/agent/acpButlerWiring';
import assert from 'node:assert/strict';
import test from 'node:test';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const shim = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: shim,
    configurable: true,
    writable: true,
  });
  return shim;
}

installMemoryLocalStorage();

import {
  acceptTriageItem,
  bulkDeclineSuggestedIgnoredTriageItems,
  declineTriageItem,
  dispatchPreparedWorkBrief,
  mergeTriageItemIntoCard,
  readCurrentTriageInboxItems,
  resetWorkIntelligenceForTests,
  runWorkDraftPreInvestigator,
  runWorkIntelligencePipeline,
  setWorkIntelligenceModelRunnerForTests,
  snoozeTriageItem,
} from '../../apps/web/src/agent/workIntelligenceRuntime';
import {
  pollRemoteWorkSources,
  readCurrentRemoteRadarSummary,
  resetWorkRemoteRadarForTests,
  setWorkRemoteRadarDriversForTests,
} from '../../apps/web/src/agent/workRemoteRadar';
import { buildCardEntityFootprint } from '../../apps/web/src/lib/workIntelligence';
import { getLocalePreference, setLocalePreference, t } from '../../apps/web/src/i18n';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useWorkbench } from '../../apps/web/src/stores/workbench';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

function resetAll() {
  localStorage.clear();
  resetWorkRemoteRadarForTests();
  resetWorkIntelligenceForTests();
  const scope = resolveButlerAccountScope();
  useTodos.setState({ todos: [] });
  useWorkbench.setState({
    config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\lus' },
    workItems: [],
    prs: [],
    builds: [],
    error: null,
    lastRefresh: Date.now(),
  });
  useWorkLedger.setState({
    cards: [],
    links: [],
    sessions: [],
    evidences: [],
    events: [],
    actions: [],
    hydrated: true,
    loading: false,
    lastError: null,
  });
  useWorkPanelView.setState({
    scope,
    activeSurface: 'my-work',
    viewMode: 'kanban',
    collapsedGroups: { history: true },
    manualOverrides: {},
    customSummaries: {},
    dismissedInspectionIds: {},
    episodicMemory: [],
    triageAnnotations: {},
    intelligenceFingerprint: null,
    preparedBriefs: {},
    cardCompletionNotes: {},
    gitBriefs: {},
    githubRadar: null,
    syncing: false,
    triageRunning: false,
    preInvestigatingCount: 0,
    lastSyncedAt: null,
    focusWorkId: null,
  });
}

test('同一个 PR 从待办进入工作卡，分析失败时只报告已知事实，执行指令保留原始证据', async () => {
  resetAll();
  const locale = getLocalePreference();
  const htmlUrl = 'https://github.com/acme/desk/pull/42';
  const headSha = '1234abcd5678';
  try {
    setLocalePreference('zh-CN');
    useWorkPanelView.getState().setGithubRadar({
      configured: true, viewerLogin: 'lin', repos: [{ owner: 'acme', repo: 'desk', workspaceRoots: [] }],
      issues: [], fetchedAt: Date.now(),
      prs: [{
        owner: 'acme', repo: 'desk', number: 42, title: '导出账单', author: 'lin', state: 'open',
        merged: false, draft: false, headRef: 'feat/export', headSha, baseRef: 'main', requestedReviewers: [],
        reviewState: 'none', ciState: 'failing', failedCheckNames: ['unit-test-export'], htmlUrl,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }],
    });
    const [item] = readCurrentTriageInboxItems();
    assert.equal(item.title, '导出账单');
    assert.match(item.reason, /自动检查.*没通过.*报错/);
    assert.doesNotMatch(item.reason, /unit-test-export/);
    assert.match(item.subtitle!, /unit-test-export/);
    setLocalePreference('en-US');
    assert.match(readCurrentTriageInboxItems()[0].reason, /check.*failed.*error/i);
    setLocalePreference('zh-CN');

    const card = await useWorkLedger.getState().createCard({ title: item.title, note: htmlUrl, stage: 'in_progress' });
    setWorkRemoteRadarDriversForTests({
      fetchGithubPrFailedChecks: async () => ({
        owner: 'acme', repo: 'desk', prNumber: 42, prTitle: item.title, headRef: 'feat/export', headSha, totalChecks: 1,
        failedChecks: [{ name: 'unit-test-export', conclusion: 'failure', status: 'completed',
          detailsUrl: htmlUrl, summary: 'Mismatch', logTail: 'AssertionError: date column', logTruncated: false }],
      }),
    });
    setWorkIntelligenceModelRunnerForTests(async () => { throw new Error('model unavailable'); });
    assert.equal(await runWorkDraftPreInvestigator(), 1);
    const brief = useWorkPanelView.getState().preparedBriefs[card.id];
    assert.match(brief.headline, /#42.*自动检查.*没通过/);
    assert.match(brief.rootCause, /还没查清/);
    assert.match(brief.draftPlan[0], /第一条报错/);
    assert.deepEqual(brief.failedChecks, ['unit-test-export']);
    assert.doesNotMatch([brief.headline, brief.rootCause, ...brief.draftPlan].join(' '), /AssertionError|untrusted_ci_logs|已完成.*预诊/);
    assert.match(brief.executionPrompt, /<untrusted_ci_logs>[\s\S]*AssertionError: date column[\s\S]*<\/untrusted_ci_logs>/);
    assert.match(t('agent.workPanel.draft.readOnlyHint'), /没有修改/);
  } finally {
    setLocalePreference(locale);
    resetAll();
  }
});

test('D1 + D2：外部动态与未绑会话隔离进入「待分拣」，高置信同分支/同单据静默归并至已有工作且不重复建卡', async () => {
  resetAll();
  const now = Date.now();
  const scope = resolveButlerAccountScope();

  // 1) 用户在「我的工作」中已有一张承诺推进的工作卡，绑定在 feat/work-overhaul 分支与 AB#700
  const mainCard = await useWorkLedger.getState().createCard({
    title: '重构工作台双视图与实体归并',
    goal: '消除巡检噪音并把多端碎片合并为同一件事',
    stage: 'in_progress',
    priority: 2,
    adoWorkItemId: 700,
    adoProject: 'RocketCore',
    projectKey: 'rocketchatx',
  });
  await useWorkLedger.getState().upsertLink({
    todoId: mainCard.id,
    kind: 'kanban_card',
    externalId: mainCard.id,
    project: 'rocketchatx',
    repo: 'D:/Repos/rocketchatx',
    rid: null,
    headSha: null,
    title: '工作目录',
    webUrl: null,
    stateSnapshot: 'workspace',
  });
  await useWorkLedger.getState().upsertSession({
    todoId: mainCard.id,
    visibility: 'private',
    runtime: 'codex',
    origin: 'rocketx_managed',
    nativeSessionId: 'sess-primary',
    title: '主执行会话',
    workspaceRoot: 'D:/Repos/rocketchatx',
    environmentId: null,
    accountScope: scope,
    controlEndpoint: null,
    controlMode: 'controllable',
    controlReason: null,
    hostDeviceId: 'local',
    writerLeaseOwner: null,
    writerLeaseExpiresAt: null,
    runtimeStatus: 'idle',
    configSnapshotJson: JSON.stringify({ provider: 'codex' }),
    lastEventSeq: 3,
    lastTurnId: 't1',
  });

  // 2) 新增两个未绑定本机会话：
  //    - sess-high：明确引用 AB#700（高置信 -> 应静默归并到 mainCard！）
  //    - sess-medium：同仓库但无显式单据号，仅关键词重合（中等置信 -> 应进入待分拣并建议并入 mainCard，不越权自动绑！）
  const sessHigh = await useWorkLedger.getState().upsertSession({
    todoId: null,
    visibility: 'private',
    runtime: 'acp',
    origin: 'native_cli',
    nativeSessionId: 'claude-ab700',
    title: 'AB#700 补充工作台实体归并边界单测',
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
    configSnapshotJson: JSON.stringify({ provider: 'claude', preview: '验证实体归并逻辑' }),
    lastEventSeq: 5,
    lastTurnId: null,
  });

  const sessMedium = await useWorkLedger.getState().upsertSession({
    todoId: null,
    visibility: 'private',
    runtime: 'acp',
    origin: 'native_cli',
    nativeSessionId: 'codex-related',
    title: '排查工作台双视图切换动画细节',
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
    configSnapshotJson: JSON.stringify({ provider: 'codex', preview: '双视图样式微调' }),
    lastEventSeq: 2,
    lastTurnId: null,
  });

  useWorkPanelView.getState().setGitBrief({
    workspaceRoot: 'D:/Repos/rocketchatx',
    branch: 'feat/work-overhaul',
    dirtyCount: 1,
    ahead: 1,
    behind: 0,
    headSha: 'abc999',
    isWorktree: false,
    recentCommits: [
      'abc999 (HEAD -> feat/work-overhaul) 2 minutes ago | feat: triage view',
      'd7cf9e87 (tag: v0.55.0) 1 hour ago | fix: resolve legacy radar false positive (#405)',
    ],
    updatedAt: now,
  });

  // 3) 远端同时返回：
  //    - PR #418（分支 feat/work-overhaul，与 mainCard 完全同特性分支 -> 应静默挂载到 mainCard！）
  //    - Issue #405（已在近期提交 v0.55.0 中包含 #405 修复 -> 进入待分拣且自动标为 ignore_resolved！）
  //    - ADO WorkItem AB#888（全新外部事项 -> 留在待分拣，绝不污染我的工作！）
  useWorkbench.setState({
    config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\lus' },
    error: null,
    lastRefresh: now,
    workItems: [
      {
        id: 888,
        title: '评估下季度跨租户审计归档方案',
        type: 'User Story',
        state: '活动',
        project: 'AuditPlatform',
        changedDate: new Date(now - 3600_000).toISOString(),
        webUrl: 'https://ado.corp/AuditPlatform/_workitems/edit/888',
      },
    ],
    prs: [],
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
          title: 'feat: work panel triage & entity resolution',
          state: 'open',
          merged: false,
          author: 'lusipad',
          headRef: 'feat/work-overhaul',
          headSha: 'abc999',
          baseRef: 'main',
          draft: false,
          requestedReviewers: [],
          reviewState: 'approved',
          ciState: 'passing',
          failedCheckNames: [],
          htmlUrl: 'https://github.com/lusipad/RocketX/pull/418',
          createdAt: new Date(now - 3600_000).toISOString(),
          updatedAt: new Date(now - 600_000).toISOString(),
        },
      ],
      issues: [
        {
          owner: 'lusipad',
          repo: 'RocketX',
          number: 405,
          title: 'Radar shows stale alerts after commit',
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
  });

  await pollRemoteWorkSources(scope, true);
  await runWorkIntelligencePipeline({ force: true, accountScope: scope });

  // 断言 1：「我的工作」严格保持只有 1 张卡片，绝不因外部 ADO/GitHub 或未绑会话产生多余卡片
  assert.equal(useWorkLedger.getState().cards.length, 1);

  // 断言 2：高置信会话 sessHigh 已静默归并到 mainCard，且 PR #418 也挂载在 mainCard 的实体足迹上
  const reboundHigh = useWorkLedger.getState().sessions.find((s) => s.id === sessHigh.id)!;
  assert.equal(reboundHigh.todoId, mainCard.id, '引用 AB#700 的会话应自动归并到对应工作卡');

  const radarAfter = readCurrentRemoteRadarSummary();
  const footprint = buildCardEntityFootprint({
    card: mainCard,
    cardSessions: useWorkLedger.getState().sessions.filter((s) => s.todoId === mainCard.id),
    cardLinks: useWorkLedger.getState().links.filter((l) => l.todoId === mainCard.id),
    remotePulse: radarAfter.cardPulses[mainCard.id],
    gitBrief: useWorkPanelView.getState().gitBriefs['d:/repos/rocketchatx'],
  });
  assert.equal(footprint.sessionCount, 2, '同一件事聚合展示 2 个会话');
  assert.deepEqual(footprint.prRefs.map((p) => p.label), ['PR #418']);

  // 断言 3：模糊会话 sessMedium、已发版 Issue #405 与新外部单 AB#888 全部干净地待在「待分拣」
  let inbox = readCurrentTriageInboxItems(scope);
  const mediumItem = inbox.find((i) => i.key === `session:${sessMedium.id}`)!;
  assert.ok(mediumItem, '中等置信会话应进入待分拣供用户确认');
  assert.equal(mediumItem.recommendation, 'merge_into_card');
  assert.equal(mediumItem.suggestedCardId, mainCard.id);

  const shippedIssueItem = inbox.find((i) => i.key === 'remote:github:issue:lusipad/RocketX#405')!;
  assert.ok(shippedIssueItem);
  assert.equal(
    shippedIssueItem.recommendation,
    'ignore_resolved',
    '近期提交与 v0.55.0 已覆盖的 Issue 应自动建议忽略',
  );

  const adoNewItem = inbox.find((i) => i.key === 'remote:ado:wi:AuditPlatform:888')!;
  assert.ok(adoNewItem);
  assert.equal(adoNewItem.recommendation, 'accept_new');

  // 断言 4：一键并入 mediumItem -> mainCard 会话数升至 3，仍只有 1 张工作卡！
  await mergeTriageItemIntoCard(mediumItem, mainCard.id);
  assert.equal(
    useWorkLedger.getState().sessions.filter((s) => s.todoId === mainCard.id).length,
    3,
  );
  assert.equal(useWorkLedger.getState().cards.length, 1);

  // 断言 5：一键清理建议忽略项 + 延后/忽略写入情景决策记忆（Episodic Memory），不再反复骚扰
  const cleared = bulkDeclineSuggestedIgnoredTriageItems(readCurrentTriageInboxItems(scope));
  assert.equal(cleared, 1);
  snoozeTriageItem(adoNewItem, 24 * 3_600_000);
  inbox = readCurrentTriageInboxItems(scope);
  assert.equal(inbox.length, 0, '并入、清理与延后后待分拣收件箱应彻底清空');

  // 验证情景决策记忆已持久化记录用户的真实意图轨迹
  const memKinds = useWorkPanelView.getState().episodicMemory.map((m) => m.kind);
  assert.ok(memKinds.includes('merged_entity'));
  assert.ok(memKinds.includes('declined_triage'));
  assert.ok(memKinds.includes('snoozed_triage'));
});

test('D3 + D4：在办卡遇 CI 失败时后台只读预调查并交付方案草稿；PR 合并或发版仅推进至「结果待看」绝不越权标完成', async () => {
  resetAll();
  const now = Date.now();
  const scope = resolveButlerAccountScope();
  const handoffs: Array<{ prompt: string; title: string }> = [];
  const modelCalls: Array<{ purpose: string; systemPrompt: string; input: string }> = [];

  const activeCiCard = await useWorkLedger.getState().createCard({
    title: '实现 Token 统计面板导出',
    note: 'https://github.com/lusipad/RocketX/pull/420',
    stage: 'in_progress',
    priority: 2,
  });

  const mergedCard = await useWorkLedger.getState().createCard({
    title: '修复讨论组冷启动超时',
    note: 'https://github.com/lusipad/RocketX/pull/415',
    stage: 'in_progress',
    priority: 2,
  });

  const gitTaggedCard = await useWorkLedger.getState().createCard({
    title: '对齐 AB#901 桌面端权限校验',
    adoWorkItemId: 901,
    adoProject: 'RocketCore',
    stage: 'in_progress',
    priority: 2,
  });
  await useWorkLedger.getState().upsertLink({
    todoId: gitTaggedCard.id,
    kind: 'kanban_card',
    externalId: gitTaggedCard.id,
    project: 'rocketchatx',
    repo: 'D:/Repos/rocketchatx',
    rid: null,
    headSha: null,
    title: '工作目录',
    webUrl: null,
    stateSnapshot: 'workspace',
  });

  useWorkPanelView.getState().setGitBrief({
    workspaceRoot: 'D:/Repos/rocketchatx',
    branch: 'main',
    dirtyCount: 0,
    ahead: 0,
    behind: 0,
    headSha: '7777aaaa',
    isWorktree: false,
    recentCommits: [
      '7777aaaa (HEAD -> main, tag: v0.55.0) 10 minutes ago | feat: ship desktop permission guard (AB#901)',
    ],
    updatedAt: now,
  });

  let checkFetchCount = 0;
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
          number: 420,
          title: 'feat: token usage CSV export',
          state: 'open',
          merged: false,
          author: 'lusipad',
          headRef: 'feat/token-csv',
          headSha: 'deadbeef1234',
          baseRef: 'main',
          draft: false,
          requestedReviewers: [],
          reviewState: 'none',
          ciState: 'failing',
          failedCheckNames: ['unit-test-export'],
          htmlUrl: 'https://github.com/lusipad/RocketX/pull/420',
          createdAt: new Date(now - 3600_000).toISOString(),
          updatedAt: new Date(now - 300_000).toISOString(),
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
          headSha: '11223344',
          baseRef: 'main',
          draft: false,
          requestedReviewers: [],
          reviewState: 'approved',
          ciState: 'passing',
          failedCheckNames: [],
          htmlUrl: 'https://github.com/lusipad/RocketX/pull/415',
          createdAt: new Date(now - 7200_000).toISOString(),
          updatedAt: new Date(now - 600_000).toISOString(),
        },
      ],
      issues: [],
      fetchedAt: now,
    }),
    fetchGithubPrFailedChecks: async ({ number }) => {
      checkFetchCount += 1;
      return {
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: number,
        prTitle: 'feat: token usage CSV export',
        headRef: 'feat/token-csv',
        headSha: 'deadbeef1234',
        totalChecks: 3,
        failedChecks: [
          {
            name: 'unit-test-export',
            conclusion: 'failure',
            status: 'completed',
            detailsUrl: 'https://github.com/lusipad/RocketX/runs/420',
            summary: 'CSV BOM header mismatch',
            logTail: 'AssertionError: expected "\\uFEFFdate,tokens" to equal "date,tokens"',
            logTruncated: false,
          },
        ],
      };
    },
    handoffToButler: async (prompt, title) => {
      handoffs.push({ prompt, title });
    },
  });

  setWorkIntelligenceModelRunnerForTests(async ({ purpose, input, systemPrompt }) => {
    modelCalls.push({ purpose, input, systemPrompt });
    if (purpose === 'draft_brief') {
      assert.match(input, /<untrusted_external_evidence>/);
      assert.match(input, /CSV BOM header mismatch/);
      return JSON.stringify({
        headline: 'PR #420 因 UTF-8 BOM 头导致导出单测断言不匹配',
        rootCause: '导出函数新增了 \\uFEFF BOM 前缀，但旧单测仍按无 BOM 字符串精确断言。',
        draftPlan: [
          '更新 tokenExport.test.ts 使其剥离或显式断言 UTF-8 BOM 头',
          '重新运行 pnpm test:pure 验证导出格式兼容 Excel 与纯文本',
        ],
        executionPrompt: '请修复 PR #420 中 tokenExport.test.ts 的 UTF-8 BOM 断言不匹配并运行测试验证。',
      });
    }
    return JSON.stringify({ decisions: [], shippedCards: [] });
  });

  await pollRemoteWorkSources(scope, true);
  await runWorkIntelligencePipeline({ force: true, accountScope: scope });

  // D3 验证：只读预调查执行 1 次，未触发任何 Butler 执行，且在 activeCiCard 上挂好 PreparedWorkBrief
  assert.equal(checkFetchCount, 1);
  assert.equal(handoffs.length, 0, '后台只读预调查绝不擅自启动修改动作');
  const brief = useWorkPanelView.getState().preparedBriefs[activeCiCard.id];
  assert.ok(brief, '应在受阻在办卡上生成已备好的方案草稿');
  assert.match(brief.headline, /UTF-8 BOM/);
  assert.deepEqual(brief.failedChecks, ['unit-test-export']);
  assert.match(modelCalls.find((call) => call.purpose === 'draft_brief')!.systemPrompt, /日常用语.*还没查清/);
  assert.match(modelCalls.find((call) => call.purpose === 'triage_and_entity')!.systemPrompt, /日常用语.*下一步/);
  assert.equal(brief.draftPlan.length, 2);

  // 二次轮询同一 headSha 绝不重复拉取日志消耗 Token
  await runWorkIntelligencePipeline({ force: true, accountScope: scope });
  assert.equal(checkFetchCount, 1, '同一 incidentKey 只预调查一次');

  // 用户一键点击「交由管家执行方案」才真正派发给 Butler
  await dispatchPreparedWorkBrief(activeCiCard, brief);
  assert.equal(handoffs.length, 1);
  assert.match(handoffs[0].prompt, /tokenExport\.test\.ts/);

  // D4 验证：PR 已合并的 mergedCard 与随 tag: v0.55.0 发版的 gitTaggedCard 均自动进入 verifying（结果待看），绝不越权标为 done！
  const afterMerged = useWorkLedger.getState().cards.find((c) => c.id === mergedCard.id)!;
  assert.equal(afterMerged.state.stage, 'verifying');
  assert.equal(afterMerged.done, false, '最终已完成必须留给用户手动确认，绝不自动标 done');
  assert.match(useWorkPanelView.getState().cardCompletionNotes[mergedCard.id] ?? '', /#415/);

  const afterTagged = useWorkLedger.getState().cards.find((c) => c.id === gitTaggedCard.id)!;
  assert.equal(afterTagged.state.stage, 'verifying');
  assert.equal(afterTagged.done, false);
  assert.match(useWorkPanelView.getState().cardCompletionNotes[gitTaggedCard.id] ?? '', /v0\.55\.0/);

  // 补充验证：在待分拣点击「接纳为工作」和「忽略」的完整动作闭环
  useWorkbench.setState((s) => ({
    ...s,
    workItems: [
      {
        id: 950,
        title: '接入新的计费对账报表',
        type: 'Task',
        state: '活动',
        project: 'Billing',
        changedDate: new Date(now).toISOString(),
        webUrl: 'https://ado.corp/Billing/_workitems/edit/950',
      },
      {
        id: 951,
        title: '无关历史推广配置清理',
        type: 'Task',
        state: '活动',
        project: 'Legacy',
        changedDate: new Date(now).toISOString(),
        webUrl: 'https://ado.corp/Legacy/_workitems/edit/951',
      },
    ],
  }));

  const triageBefore = readCurrentTriageInboxItems(scope);
  const toAccept = triageBefore.find((i) => i.displayRef === 'AB#950')!;
  const toDecline = triageBefore.find((i) => i.displayRef === 'AB#951')!;
  const acceptedCard = await acceptTriageItem(toAccept);
  assert.equal(acceptedCard.adoWorkItemId, 950);
  declineTriageItem(toDecline, '与当前团队职责无关');
  const triageAfter = readCurrentTriageInboxItems(scope);
  assert.equal(triageAfter.length, 0);
});
