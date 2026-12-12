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

import { executeButlerDreamCycle } from '../../apps/web/src/agent/butlerDream';
import {
  resetAutoBoardedSessionsForTests,
  setSuperAgentRuntimeDriversForTests,
} from '../../apps/web/src/agent/superAgentBridge';
import {
  acceptTriageItem,
  declineTriageItem,
  dispatchPreparedWorkBrief,
  distillWorkEpisodicToLongTermMemory,
  readCurrentTriageInboxItems,
  resetWorkIntelligenceForTests,
  runWorkIntelligencePipeline,
  setWorkIntelligenceModelRunnerForTests,
} from '../../apps/web/src/agent/workIntelligenceRuntime';
import {
  manualTransitionWorkCard,
  reconcileAutoTrackedCardStages,
  resetWorkPanelTrackerForTests,
} from '../../apps/web/src/agent/workPanelTracker';
import {
  pollRemoteWorkSources,
  resetWorkRemoteRadarForTests,
  setWorkRemoteRadarDriversForTests,
} from '../../apps/web/src/agent/workRemoteRadar';
import { MUTED_TRIAGE_SCOPE_TAG } from '../../apps/web/src/lib/workIntelligence';
import {
  resolveButlerAccountScope,
  useButlerMemory,
} from '../../apps/web/src/stores/butlerMemory';
import { useButlerSkills } from '../../apps/web/src/stores/butlerSkills';
import { useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useWorkbench } from '../../apps/web/src/stores/workbench';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

function resetEnvironment() {
  localStorage.clear();
  resetAutoBoardedSessionsForTests();
  resetWorkPanelTrackerForTests();
  resetWorkRemoteRadarForTests();
  resetWorkIntelligenceForTests();
  const scope = resolveButlerAccountScope();
  useButlerMemory.setState({
    accountScope: scope,
    memories: [],
    digests: [],
    markdownVaultByScope: {},
    memoryPaused: false,
    hydrated: true,
    loading: false,
    lastError: null,
  });
  useButlerSkills.setState({
    skills: [],
    hydrated: true,
    loading: false,
    lastError: null,
  });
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
    viewMode: 'list',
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

test('场景一（接纳外部单 -> 静默预研方案 -> 隔离 Worktree 绑卡执行 -> 自动收割成果转结果待看 -> 人工确认完成）', async () => {
  resetEnvironment();
  const now = Date.now();
  const scope = resolveButlerAccountScope();

  const preparedWorktrees: Array<{ root: string; branch: string }> = [];
  const spawnedWorkers: Array<{ workspaceRoot: string; specText: string }> = [];
  const chatHandoffs: string[] = [];

  const restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    discoverLocalSessions: async () => [],
    prepareWorktree: async ({ repoRoot, branchName }) => {
      const wtPath = `${repoRoot}/.worktrees/${branchName.replace(/\//gu, '-')}`;
      preparedWorktrees.push({ root: repoRoot, branch: branchName });
      return {
        repoRoot,
        worktreePath: wtPath,
        branch: branchName,
        headSha: 'base1111',
        createdNewBranch: true,
      };
    },
    startCodexWorkerTask: async ({ workspaceRoot, specText }) => {
      spawnedWorkers.push({ workspaceRoot, specText });
      return { threadId: `worker-thread-${spawnedWorkers.length}` };
    },
    inspectWorkspaceGit: async (root) => ({
      contentFingerprint: root.includes('.worktrees') ? 'fp-after-fix' : 'fp-main',
      workspaceRoot: root,
      repoTopLevel: root,
      branch: root.includes('.worktrees') ? 'ai/card-fix-431' : 'main',
      headSha: root.includes('.worktrees') ? '99887766' : 'base1111',
      isWorktree: root.includes('.worktrees'),
      dirtyFiles: [],
      diffStat: ' src/auth/ssoRefresh.ts | 18 +++++++++++++++---',
      recentCommits: [
        '99887766 (HEAD -> ai/card-fix-431) 1 minute ago | fix(auth): refresh expired SSO token gracefully (#431)',
      ],
      unpushedCommits: 1,
    }),
  });

  try {
    setWorkRemoteRadarDriversForTests({
      isDesktop: () => true,
      refreshAdo: async () => {},
      fetchGithubRadar: async () => ({
        configured: true,
        viewerLogin: 'lusipad',
        repos: [{ owner: 'lusipad', repo: 'RocketX', workspaceRoots: ['D:/Repos/rocketchatx'] }],
        prs: [],
        issues: [
          {
            owner: 'lusipad',
            repo: 'RocketX',
            number: 431,
            title: 'SSO token expiry drops draft message silently',
            state: 'open',
            author: 'alice',
            assignees: ['lusipad'],
            labels: ['bug'],
            htmlUrl: 'https://github.com/lusipad/RocketX/issues/431',
            createdAt: new Date(now - 7200_000).toISOString(),
            updatedAt: new Date(now - 1200_000).toISOString(),
          },
        ],
        fetchedAt: now,
      }),
      fetchGithubIssueDetail: async () => ({
        owner: 'lusipad',
        repo: 'RocketX',
        number: 431,
        title: 'SSO token expiry drops draft message silently',
        state: 'open',
        author: 'alice',
        labels: ['bug'],
        assignees: ['lusipad'],
        body: 'When SSO token expires after 8h, clicking Send clears composer draft before 401 retry.',
        htmlUrl: 'https://github.com/lusipad/RocketX/issues/431',
        comments: [
          {
            id: 1,
            author: 'bob',
            body: 'Check src/auth/ssoRefresh.ts around queuePendingSend.',
            createdAt: new Date(now - 600_000).toISOString(),
          },
        ],
      }),
      handoffToButler: async (prompt) => {
        chatHandoffs.push(prompt);
      },
    });

    setWorkIntelligenceModelRunnerForTests(async ({ purpose, input }) => {
      if (purpose === 'draft_brief') {
        assert.match(input, /queuePendingSend/, '预研应自动读取 Issue 评论上下文');
        return JSON.stringify({
          headline: '定位到 ssoRefresh.ts 在 401 重试前提前清空了输入框草稿',
          rootCause: '发送链路在拿到服务端 ack 前调用了 clearDraft，导致令牌过期重试失败时草稿丢失。',
          draftPlan: [
            '调整 queuePendingSend 仅在收到消息落库回执后再清空草稿',
            '补充 401 令牌刷新期间保留输入框文本的回归测试',
          ],
          executionPrompt: '请修复 Issue #431：确保收到发送成功回执前保留草稿，并补充单测。',
        });
      }
      return JSON.stringify({ decisions: [], shippedCards: [] });
    });

    // Step 1: 外部 Issue 先安静躺在「待分拣」，「我的工作」0 张卡、0 打扰
    await pollRemoteWorkSources(scope, true);
    await runWorkIntelligencePipeline({ force: true, accountScope: scope });
    assert.equal(useWorkLedger.getState().cards.length, 0);
    const inbox = readCurrentTriageInboxItems(scope);
    assert.equal(inbox.length, 1);

    // Step 2: 用户从「待分拣」点击「接纳为工作」-> 卡片进入「待开始」(ready)
    const card = await acceptTriageItem(inbox[0]);
    assert.equal(card.state.stage, 'ready');

    // Step 3: 后台幕僚自动对新接纳的待开始卡片做只读预研（0 代码改动、0 弹窗），挂上 kickoff 推进方案！
    await runWorkIntelligencePipeline({ force: true, accountScope: scope });
    assert.equal(spawnedWorkers.length, 0, '未开启自动闭环前，后台预研绝不擅自启动写操作');
    const kickoffBrief = useWorkPanelView.getState().preparedBriefs[card.id];
    assert.ok(kickoffBrief, '待开始卡片应自动备好推进方案草稿');
    assert.equal(kickoffBrief.anomaly, 'kickoff');
    assert.match(kickoffBrief.headline, /ssoRefresh\.ts/);

    // Step 4: 用户点击「交由管家执行方案」-> 直接在隔离 Worktree 启动绑定到该卡的受管 Worker，绝不跳去无关聊天窗！
    const dispatchRes = await dispatchPreparedWorkBrief(card, kickoffBrief);
    assert.equal(dispatchRes.mode, 'isolated_worker');
    assert.equal(chatHandoffs.length, 0, '绑定本地仓库的卡片应走受管隔离 Worktree，而非跳出到散装聊天');
    assert.equal(preparedWorktrees.length, 1);
    assert.equal(spawnedWorkers.length, 1);

    let runningCard = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
    let boundSessions = useWorkLedger.getState().sessions.filter((s) => s.todoId === card.id);
    assert.equal(runningCard.state.stage, 'in_progress');
    assert.equal(boundSessions.length, 1);
    assert.equal(boundSessions[0].runtimeStatus, 'running');

    // Step 5: 模拟 Worker 完成修复提交并转为 idle -> 后台追踪器自动采集 Git 提交证据并推进至「结果待看」
    await useWorkLedger.getState().upsertSession({
      ...boundSessions[0],
      runtimeStatus: 'idle',
      lastEventSeq: 6,
      lastTurnId: 'turn-done-1',
    });
    await reconcileAutoTrackedCardStages(scope);

    const verifyingCard = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
    assert.equal(verifyingCard.state.stage, 'verifying', '执行收敛后应自动进入结果待看');
    assert.equal(verifyingCard.done, false, '未获人工确认前绝不越权标为已完成');

    const cardEvidences = useWorkLedger.getState().evidences.filter((e) => e.todoId === card.id);
    assert.equal(cardEvidences.length, 1, '应自动采集并落盘真实的 Git 提交/Diff 验证证据');
    assert.equal(cardEvidences[0].passed, true);
    assert.match(cardEvidences[0].summary ?? '', /fix\(auth\): refresh expired SSO token/);
    assert.match(useWorkPanelView.getState().cardCompletionNotes[card.id] ?? '', /ai\/card-fix-431 的任务已结束，请核对结果/);

    // Step 6: 用户核看无误后一键勾选「确认已完成」-> 真正闭环归档，并沉淀 30 天工作成果长期记忆！
    await manualTransitionWorkCard(card.id, 'done');
    const finishedCard = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
    assert.equal(finishedCard.done, true);
    assert.equal(finishedCard.state.stage, 'done');

    const completedMem = useButlerMemory
      .getState()
      .memories.find((m) => m.sourceRef === `work-card:${card.id}`);
    assert.ok(completedMem, '确认完成后应自动向 ButlerMemory 沉淀一条 30 天滚动成果记忆');
    assert.equal(completedMem.category, 'episodic_summary');
    assert.ok(completedMem.tags.includes('work-completed'));
    assert.ok((completedMem.expiresAt ?? 0) > Date.now() + 29 * 24 * 3_600_000);
  } finally {
    restoreSa();
  }
});

test('场景二（「受控自动闭环」模式：遇 CI 失败零点击自愈推进，且在轮次额度耗尽时严格熔断防失控）', async () => {
  resetEnvironment();
  const now = Date.now();
  const scope = resolveButlerAccountScope();
  const spawnedTurns: string[] = [];

  const restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    discoverLocalSessions: async () => [],
    prepareWorktree: async ({ repoRoot, branchName }) => ({
      repoRoot,
      worktreePath: `${repoRoot}/.worktrees/${branchName.replace(/\//gu, '-')}`,
      branch: branchName,
      headSha: 'aaaa0000',
      createdNewBranch: true,
    }),
    startCodexWorkerTask: async ({ specText }) => {
      spawnedTurns.push(specText);
      return { threadId: `auto-worker-${spawnedTurns.length}` };
    },
  });

  try {
    // 创建一张用户显式开启了 `autonomous`（受控自动闭环，最多自动 1 轮）的在办卡片
    const autoCard = await useWorkLedger.getState().createCard({
      title: '完成网关重连抖动治理',
      goal: '消除弱网重连风暴并通过全部单测',
      note: 'https://github.com/lusipad/RocketX/pull/440',
      stage: 'in_progress',
      autonomyMode: 'autonomous',
      acceptance: ['CI 全绿'],
      enroll: true,
      priority: 1,
      projectKey: 'rocketchatx',
    });
    await useWorkLedger.getState().updateCard(autoCard.id, { maxAutoTurns: 1 });
    await useWorkLedger.getState().upsertLink({
      todoId: autoCard.id,
      kind: 'kanban_card',
      externalId: autoCard.id,
      project: 'rocketchatx',
      repo: 'D:/Repos/rocketchatx',
      rid: null,
      headSha: null,
      title: '工作目录',
      webUrl: null,
      stateSnapshot: 'workspace',
    });

    let currentHeadSha = 'sha-fail-1';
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
            number: 440,
            title: 'fix: exponential jitter on reconnect',
            state: 'open',
            merged: false,
            author: 'lusipad',
            headRef: 'fix/reconnect-jitter',
            headSha: currentHeadSha,
            baseRef: 'main',
            draft: false,
            requestedReviewers: [],
            reviewState: 'none',
            ciState: 'failing',
            failedCheckNames: ['reconnect-suite'],
            htmlUrl: 'https://github.com/lusipad/RocketX/pull/440',
            createdAt: new Date(now - 3600_000).toISOString(),
            updatedAt: new Date(now - 300_000).toISOString(),
          },
        ],
        issues: [],
        fetchedAt: Date.now(),
      }),
      fetchGithubPrFailedChecks: async () => ({
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 440,
        prTitle: 'fix: exponential jitter on reconnect',
        headRef: 'fix/reconnect-jitter',
        headSha: currentHeadSha,
        totalChecks: 2,
        failedChecks: [
          {
            name: 'reconnect-suite',
            conclusion: 'failure',
            status: 'completed',
            detailsUrl: 'https://github.com/lusipad/RocketX/runs/440',
            summary: 'Jitter upper bound exceeded 30000ms',
            logTail: 'AssertionError: 31200 <= 30000',
            logTruncated: false,
          },
        ],
      }),
    });

    setWorkIntelligenceModelRunnerForTests(async ({ purpose }) => {
      if (purpose === 'draft_brief') {
        return JSON.stringify({
          headline: '重连退避上限未钳制导致单测超 30000ms 断言失败',
          rootCause: '随机抖动叠加在 cap 之后，偶发突破 30s 上限。',
          draftPlan: ['将 Math.min(30000, delay + jitter) 置于抖动叠加之后'],
          executionPrompt: '请钳制重连退避上限至 <= 30000ms 并复跑 reconnect-suite。',
        });
      }
      return JSON.stringify({ decisions: [], shippedCards: [] });
    });

    // 第 1 次 CI 失败：零人工点击，自动完成预诊 + 自动在隔离分支派发修复 Worker，额度 0 -> 1！
    await pollRemoteWorkSources(scope, true);
    await runWorkIntelligencePipeline({ force: true, accountScope: scope });

    assert.equal(spawnedTurns.length, 1, '开启受控自动闭环后应自动拉起第一轮修复 Worker');
    const afterTurn1 = useWorkLedger.getState().cards.find((c) => c.id === autoCard.id)!;
    assert.equal(afterTurn1.state.autoTurnsUsed, 1);
    assert.equal(useWorkPanelView.getState().preparedBriefs[autoCard.id]?.autoDispatched, true);

    // 模拟第一轮会话结束，但新提交 sha-fail-2 再次失败：此时已达 maxAutoTurns=1 额度上限，必须严格熔断！
    const s1 = useWorkLedger.getState().sessions.find((s) => s.todoId === autoCard.id)!;
    await useWorkLedger.getState().upsertSession({ ...s1, runtimeStatus: 'idle', lastEventSeq: 3 });
    currentHeadSha = 'sha-fail-2';

    await pollRemoteWorkSources(scope, true);
    await runWorkIntelligencePipeline({ force: true, accountScope: scope });

    assert.equal(
      spawnedTurns.length,
      1,
      '达到 maxAutoTurns 预算上限后严禁继续无限自跑，必须停下交由人工确认',
    );
    const brief2 = useWorkPanelView.getState().preparedBriefs[autoCard.id]!;
    assert.equal(brief2.incidentKey, `${autoCard.id}:ci_failed:sha-fail-2`);
    assert.equal(
      Boolean(brief2.dispatchedAt),
      false,
      '熔断后仍静默备好最新根因草稿，但等待用户拍板',
    );
  } finally {
    restoreSa();
  }
});

test('场景三（长期记忆召回闭环：按仓库精准召回项目门禁与习惯注入预研及隔离 Worker，且受 memoryPaused 隐私总闸严格控制）', async () => {
  resetEnvironment();
  const scope = resolveButlerAccountScope();
  const spawnedWorkerSpecs: string[] = [];
  const draftInputs: string[] = [];

  const restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    discoverLocalSessions: async () => [],
    prepareWorktree: async ({ repoRoot, branchName }) => ({
      repoRoot,
      worktreePath: `${repoRoot}/.worktrees/${branchName.replace(/\//gu, '-')}`,
      branch: branchName,
      headSha: '1234abcd',
      createdNewBranch: true,
    }),
    startCodexWorkerTask: async ({ specText }) => {
      spawnedWorkerSpecs.push(specText);
      return { threadId: `mem-worker-${spawnedWorkerSpecs.length}` };
    },
  });

  try {
    const repoMem = await useButlerMemory.getState().upsertMemory({
      accountScope: scope,
      category: 'project_fact',
      title: '工作台行数门禁与状态选择器规范',
      content: '修改 WorkKanbanBoard.tsx 后必须运行 pnpm check:architecture，严禁在渲染期使用 JSON.stringify。',
      tags: ['architecture', 'work-panel'],
      workspaceRoot: 'D:/Repos/rocketchatx',
      sourceKind: 'manual',
      confidence: 1,
      enabled: true,
    });
    const globalMem = await useButlerMemory.getState().upsertMemory({
      accountScope: scope,
      category: 'preference',
      title: '回归单测护栏偏好',
      content: '每次改动工作台推进逻辑都必须补齐 scripts/regressions 闭环测试。',
      tags: ['testing'],
      workspaceRoot: null,
      pinned: true,
      sourceKind: 'manual',
      confidence: 1,
      enabled: true,
    });
    const unrelatedRepoMem = await useButlerMemory.getState().upsertMemory({
      accountScope: scope,
      category: 'project_fact',
      title: 'iOS 签名证书约定',
      content: '移动端发版必须通过 Fastlane Match 拉取 Provisioning Profile。',
      tags: ['ios'],
      workspaceRoot: 'D:/Repos/other-mobile-app',
      pinned: true,
      sourceKind: 'manual',
      confidence: 1,
      enabled: true,
    });

    const card = await useWorkLedger.getState().createCard({
      title: '优化工作台看板筛选器渲染性能',
      goal: '重构 WorkKanbanBoard 状态选择器避免无效重绘',
      stage: 'ready',
      priority: 2,
      projectKey: 'rocketchatx',
    });
    await useWorkLedger.getState().upsertLink({
      todoId: card.id,
      kind: 'kanban_card',
      externalId: card.id,
      project: 'rocketchatx',
      repo: 'D:/Repos/rocketchatx',
      rid: null,
      headSha: null,
      title: '工作目录',
      webUrl: null,
      stateSnapshot: 'workspace',
    });

    setWorkIntelligenceModelRunnerForTests(async ({ purpose, input }) => {
      if (purpose === 'draft_brief') {
        draftInputs.push(input);
        return JSON.stringify({
          headline: '按仓库门禁约束拆分选择器并校验架构边界',
          rootCause: '渲染期聚合未拆分 selector 易引发整板重绘。',
          draftPlan: [
            '使用独立 Zustand selector 替代复合对象计算',
            '执行 pnpm check:architecture 与回归单测验证',
          ],
          executionPrompt: '请优化 WorkKanbanBoard 状态选择器并确保零多余重渲染。',
        });
      }
      return JSON.stringify({ decisions: [], shippedCards: [] });
    });

    await runWorkIntelligencePipeline({ force: true, accountScope: scope });

    assert.equal(draftInputs.length, 1);
    assert.match(draftInputs[0], /工作台行数门禁与状态选择器规范/, '应召回当前绑定仓库的项目事实记忆');
    assert.match(draftInputs[0], /回归单测护栏偏好/, '应召回全局置顶偏好记忆');
    assert.doesNotMatch(draftInputs[0], /iOS 签名证书约定/, '严禁跨仓库串味召回其他项目的记忆');

    const brief = useWorkPanelView.getState().preparedBriefs[card.id]!;
    assert.ok(brief);
    assert.deepEqual(
      new Set(brief.recalledMemoryTitles),
      new Set([repoMem.title, globalMem.title]),
    );
    assert.match(brief.executionPrompt, /<rocketx_long_term_memory>/);
    assert.match(brief.executionPrompt, /pnpm check:architecture/);
    assert.doesNotMatch(brief.executionPrompt, /Fastlane Match/);

    // 派发到隔离 Worktree Worker 时，Worker spec 原生携带这批长期记忆护栏
    await dispatchPreparedWorkBrief(card, brief);
    assert.equal(spawnedWorkerSpecs.length, 1);
    assert.match(spawnedWorkerSpecs[0], /<rocketx_long_term_memory>/);
    assert.match(spawnedWorkerSpecs[0], /pnpm check:architecture/);

    // 命中召回计数递增，无关仓库记忆保持 0
    const updatedRepoMem = useButlerMemory.getState().memories.find((m) => m.id === repoMem.id)!;
    const updatedOtherMem = useButlerMemory.getState().memories.find((m) => m.id === unrelatedRepoMem.id)!;
    assert.ok(updatedRepoMem.recallCount >= 1);
    assert.equal(updatedOtherMem.recallCount, 0);

    // 开启 memoryPaused 隐私总闸后：预研零召回、完成卡片零写入
    useButlerMemory.getState().setMemoryPaused(true);
    const pausedCard = await useWorkLedger.getState().createCard({
      title: '隐私暂停期临时调研工作台样式',
      goal: '验证 memoryPaused 期间不读取也不写入长期记忆',
      stage: 'ready',
      priority: 2,
      projectKey: 'rocketchatx',
    });
    await useWorkLedger.getState().upsertLink({
      todoId: pausedCard.id,
      kind: 'kanban_card',
      externalId: pausedCard.id,
      project: 'rocketchatx',
      repo: 'D:/Repos/rocketchatx',
      rid: null,
      headSha: null,
      title: '工作目录',
      webUrl: null,
      stateSnapshot: 'workspace',
    });

    await runWorkIntelligencePipeline({ force: true, accountScope: scope });
    const pausedBrief = useWorkPanelView.getState().preparedBriefs[pausedCard.id]!;
    assert.ok(pausedBrief);
    assert.equal(pausedBrief.recalledMemoryTitles, undefined, '暂停记忆时不得附加任何长期记忆标签');
    assert.doesNotMatch(pausedBrief.executionPrompt, /<rocketx_long_term_memory>/);

    const memCountBeforeDone = useButlerMemory.getState().memories.length;
    await manualTransitionWorkCard(pausedCard.id, 'done');
    assert.equal(
      useButlerMemory.getState().memories.length,
      memCountBeforeDone,
      '暂停记忆时确认完成不得向 ButlerMemory 写入任何新条目',
    );
  } finally {
    restoreSa();
  }
});

test('场景四（短期分拣轨迹向长期偏好与 ButlerDream 沉淀：自动静默无关外部项目且绝不误伤活跃自研仓库）', async () => {
  resetEnvironment();
  const now = Date.now();
  const scope = resolveButlerAccountScope();

  // 用户在 rocketchatx / lusipad/RocketX 下有一张正在推进的活跃卡片
  const activeCard = await useWorkLedger.getState().createCard({
    title: '推进 RocketX 工作面板长期记忆演进',
    goal: '打通双向记忆桥接',
    stage: 'in_progress',
    priority: 1,
    projectKey: 'rocketchatx',
  });
  await useWorkLedger.getState().upsertLink({
    todoId: activeCard.id,
    kind: 'github_pr',
    externalId: 'lusipad/RocketX#450',
    project: 'RocketX',
    repo: 'lusipad/RocketX',
    rid: null,
    headSha: 'abc111',
    title: 'feat: work memory bridge',
    webUrl: 'https://github.com/lusipad/RocketX/pull/450',
    stateSnapshot: 'open',
  });

  // 第一批外部信号：3 条外部无关项目 LegacyReport 的陈旧工单 + 3 条活跃仓库 lusipad/RocketX 的旧 Issue
  useWorkbench.setState({
    config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\lus' },
    workItems: [901, 902, 903].map((id) => ({
      id,
      title: `LegacyReport quarterly export bug #${id}`,
      state: 'Active',
      type: 'Bug',
      assignedTo: 'CORP\\lus',
      project: 'LegacyReport',
      changedDate: new Date(now - 3600_000).toISOString(),
      url: `https://ado.corp/DefaultCollection/LegacyReport/_workitems/edit/${id}`,
    })),
    prs: [],
    builds: [],
    error: null,
    lastRefresh: now,
  });

  setWorkRemoteRadarDriversForTests({
    isDesktop: () => true,
    refreshAdo: async () => {},
    fetchGithubRadar: async () => ({
      configured: true,
      viewerLogin: 'lusipad',
      repos: [{ owner: 'lusipad', repo: 'RocketX', workspaceRoots: ['D:/Repos/rocketchatx'] }],
      prs: [],
      issues: [301, 302, 303].map((num) => ({
        owner: 'lusipad',
        repo: 'RocketX',
        number: num,
        title: `Historical RocketX discussion #${num}`,
        state: 'open',
        author: 'contributor',
        assignees: ['lusipad'],
        labels: [],
        htmlUrl: `https://github.com/lusipad/RocketX/issues/${num}`,
        createdAt: new Date(now - 7200_000).toISOString(),
        updatedAt: new Date(now - 1800_000).toISOString(),
      })),
      fetchedAt: now,
    }),
  });

  await pollRemoteWorkSources(scope, true);
  const initialInbox = readCurrentTriageInboxItems(scope);
  assert.equal(initialInbox.length, 6);

  // 用户在待分拣里依次将这 6 条全部标记「无关忽略」
  for (const item of initialInbox) {
    declineTriageItem(item);
  }
  await distillWorkEpisodicToLongTermMemory(scope);

  const mutedMemories = useButlerMemory
    .getState()
    .memories.filter((m) => m.tags.includes(MUTED_TRIAGE_SCOPE_TAG));
  assert.equal(mutedMemories.length, 1, '仅无关外部项目 LegacyReport 应被提炼为长期静默偏好');
  assert.ok(mutedMemories[0].tags.includes('scope:legacyreport'));
  assert.equal(
    mutedMemories.some(
      (m) => m.tags.includes('scope:lusipad/rocketx') || m.tags.includes('scope:rocketchatx'),
    ),
    false,
    '存在活跃在办卡片的自研仓库绝不能因忽略几条旧单而被误拉黑',
  );

  // 第二批新信号到来：LegacyReport 新冒出普通工单 AB#904，以及一条直接点名找我评审的 PR #905
  useWorkbench.setState({
    config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\lus' },
    workItems: [
      {
        id: 904,
        title: 'LegacyReport font alignment tweak',
        state: 'Active',
        type: 'Task',
        assignedTo: 'CORP\\lus',
        project: 'LegacyReport',
        changedDate: new Date(now).toISOString(),
        webUrl: 'https://ado.corp/DefaultCollection/LegacyReport/_workitems/edit/904',
      },
    ],
    prs: [
      {
        id: 905,
        title: 'Hotfix: cross-team auth contract touching RocketX',
        repo: 'LegacyReport',
        project: 'LegacyReport',
        creator: 'Teammate',
        creatorUnique: 'CORP\\teammate',
        reviewers: [{ name: 'Lu S', unique: 'CORP\\lus', vote: 0 }],
        sourceBranch: 'refs/heads/hotfix/auth',
        targetBranch: 'refs/heads/main',
        createdDate: new Date(now - 600_000).toISOString(),
        webUrl: 'https://ado.corp/DefaultCollection/LegacyReport/_git/LegacyReport/pullrequest/905',
        rel: 'review',
      },
    ],
    builds: [],
    error: null,
    lastRefresh: now + 1000,
  });

  let llmCalls = 0;
  setWorkIntelligenceModelRunnerForTests(async () => {
    llmCalls += 1;
    return JSON.stringify({ decisions: [], shippedCards: [] });
  });

  await pollRemoteWorkSources(scope, true);
  const nextInbox = readCurrentTriageInboxItems(scope);
  const ab904 = nextInbox.find((i) => i.displayRef === 'AB#904')!;
  const pr905 = nextInbox.find((i) => i.displayRef.includes('905'))!;
  assert.equal(llmCalls, 0, '长期记忆优先执行零 Token 确定性预折叠，无需调大模型');
  assert.equal(
    ab904.recommendation,
    'ignore_resolved',
    '已沉淀静默偏好的外部项目普通工单应自动归入建议忽略，不再增加待处理角标噪音',
  );
  assert.equal(
    pr905.recommendation,
    'review_pr',
    '即便是已静默的外部项目，直接点名请我 Review 的 PR 仍必须保留提醒防漏单',
  );

  // 夜间 ButlerDream 睡眠整合：自动纳入工作面板今日分拣轨迹复盘
  let dreamPrompt = '';
  const prevWorkspaceRoot = useCodexWorkspace.getState().workspaceRoot;
  useCodexWorkspace.setState({ workspaceRoot: 'D:/Repos/test-workspace' });
  let journal;
  try {
    journal = await executeButlerDreamCycle({
      now: now + 5_000,
      trigger: 'manual',
      observations: [],
      insights: [],
      pruneExpiredWatchpoints: () => 0,
      runner: async ({ text }) => {
        dreamPrompt = text;
        return { text: '- 已复盘今日工作分拣轨迹并巩固 LegacyReport 降噪偏好。' };
      },
    });
  } finally {
    useCodexWorkspace.setState({ workspaceRoot: prevWorkspaceRoot });
  }

  assert.ok(journal.episodesReviewed >= 6, 'Dream 日志应统计今日工作面板的分拣决策轨迹数');
  assert.match(dreamPrompt, /Work Panel Triage & Decision Trajectory Today:/);
  assert.match(dreamPrompt, /LegacyReport quarterly export bug #901/);
});
