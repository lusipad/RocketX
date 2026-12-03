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

import { linkFollowupMessageToWorkCard } from '../../apps/web/src/agent/messageFollowup';
import { readFollowupWorkEvidence } from '../../apps/web/src/agent/messageFollowupEvidence';
import {
  resetAutoBoardedSessionsForTests,
  setSuperAgentRuntimeDriversForTests,
} from '../../apps/web/src/agent/superAgentBridge';
import { evaluateCardCompletionGate } from '../../apps/web/src/agent/workCoordinator';
import { verifyWorkGithubCheckEvidence } from '../../apps/web/src/agent/workGithubEvidence';
import {
  dispatchPreparedWorkBrief,
  evaluateAndAutoDispatchPreparedBrief,
  resetWorkIntelligenceForTests,
  runWorkDraftPreInvestigator,
  runWorkIntelligenceTriage,
  setWorkIntelligenceModelRunnerForTests,
} from '../../apps/web/src/agent/workIntelligenceRuntime';
import {
  reconcileAutoTrackedCardStages,
  resetWorkPanelTrackerForTests,
} from '../../apps/web/src/agent/workPanelTracker';
import {
  resetWorkRemoteRadarForTests,
  setWorkRemoteRadarDriversForTests,
} from '../../apps/web/src/agent/workRemoteRadar';
import { recordVerifiedClientRetestEvidence } from '../../apps/web/src/agent/workRetestEvidence';
import { beginButlerAccountSelection } from '../../apps/web/src/platform/butlerAccountReady';
import { useAuth } from '../../apps/web/src/stores/auth';
import { resolveButlerAccountScope, useButlerMemory } from '../../apps/web/src/stores/butlerMemory';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useWorkbench } from '../../apps/web/src/stores/workbench';
import { beginWorkLedgerAccount, useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

let testAccountGen = 0;

function switchTestAccount(userId: string, username: string) {
  useAuth.setState({
    status: 'authed',
    user: { _id: userId, username } as never,
    localMode: false,
    needsReauth: false,
  });
  const scope = resolveButlerAccountScope();
  localStorage.setItem('rcx-owner', scope);
  const sel = beginButlerAccountSelection(scope);
  sel.activate({ accountScope: scope, generation: ++testAccountGen });
  beginWorkLedgerAccount(scope)();
  useWorkPanelView.getState().hydrateScope(scope);
  useButlerMemory.getState().setAccountScope(scope);
  return scope;
}

function resetAll(userId = 'user-a', username = 'alice') {
  localStorage.clear();
  resetAutoBoardedSessionsForTests();
  resetWorkPanelTrackerForTests();
  resetWorkRemoteRadarForTests();
  resetWorkIntelligenceForTests();
  const scope = switchTestAccount(userId, username);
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
  useTodos.setState({ todos: [] });
  useWorkbench.setState({
    config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\alice' },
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
  return scope;
}

test('基础风险1：执行器空闲+旧Git快照不得写入虚假证据，且本地diff_check绝不越权点亮CI或人工复测验收条件', async () => {
  const scope = resetAll();
  const card = await useWorkLedger.getState().createCard({
    title: '修复通知丢失问题',
    goal: '补齐通知投递并通过 CI 与客户端复测',
    stage: 'in_progress',
    enroll: true,
    acceptance: ['CI 全绿', '桌面端复测通过'],
    projectKey: 'rocketchatx',
  });
  await useWorkLedger.getState().upsertLink({
    todoId: card.id,
    kind: 'git_branch',
    externalId: 'main',
    project: 'rocketchatx',
    repo: 'D:/Repos/rocketchatx',
    rid: null,
    headSha: 'oldhead1111',
    title: 'main',
    webUrl: null,
    stateSnapshot: 'clean',
  });
  await useWorkLedger.getState().upsertSession({
    todoId: card.id,
    visibility: 'private',
    runtime: 'codex',
    origin: 'rocketx_managed',
    nativeSessionId: 'sess-idle-1',
    title: '排查通知',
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
    configSnapshotJson: '{}',
    lastEventSeq: 2,
    lastTurnId: 'turn-1',
  });

  // 1) 无脏改动、无 diffStat、无未推送提交且 headSha 未变化（旧 Git 快照）-> 绝不入账虚假证据！
  let restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    inspectWorkspaceGit: async (root) => ({
      contentFingerprint: 'fp-old',
      workspaceRoot: root,
      repoTopLevel: root,
      branch: 'main',
      headSha: 'oldhead1111',
      isWorktree: false,
      dirtyFiles: [],
      diffStat: '',
      recentCommits: ['oldhead1111 (HEAD -> main) 3 days ago | chore: unrelated old commit'],
      unpushedCommits: 0,
    }),
  });
  try {
    await reconcileAutoTrackedCardStages(scope);
    const evAfterOldSnap = useWorkLedger.getState().evidences.filter((e) => e.todoId === card.id);
    assert.equal(evAfterOldSnap.length, 0, '旧 Git 快照无实际改动时不得伪造 passed diff_check 证据');
  } finally {
    restoreSa();
  }

  // 2) 产生真实本地提交后，写入 diff_check 证据，但 criterionIds 必须为空，绝不能点亮 CI 或桌面端复测！
  await useWorkLedger.getState().moveCardStage(card.id, 'in_progress');
  restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    inspectWorkspaceGit: async (root) => ({
      contentFingerprint: 'fp-new-commit',
      workspaceRoot: root,
      repoTopLevel: root,
      branch: 'fix/notify',
      headSha: 'newhead2222',
      isWorktree: true,
      dirtyFiles: [],
      diffStat: ' src/notify.ts | 10 +++++++---',
      recentCommits: ['newhead2222 (HEAD -> fix/notify) 1 minute ago | fix(notify): restore delivery'],
      unpushedCommits: 1,
    }),
  });
  try {
    await reconcileAutoTrackedCardStages(scope);
    const latestCard = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
    const evidences = useWorkLedger.getState().evidences.filter((e) => e.todoId === card.id);
    assert.equal(evidences.length, 1);
    assert.deepEqual(evidences[0].criterionIds ?? [], [], '本地 diff_check 不得代为勾选 CI/复测等验收项');
    const gate = evaluateCardCompletionGate(latestCard, evidences);
    assert.equal(gate.canMarkDone, false, '仅有本地 diff_check 时完成门禁必须拦截');
    assert.match(gate.reason, /CI 全绿/);
    assert.match(gate.reason, /桌面端复测通过/);
  } finally {
    restoreSa();
  }
});

test('基础风险2：分拣与预调查请求中途从账号A切到账号B时，不发生跨账号落草稿、落分拣或派工', async () => {
  const scopeA = resetAll('user-a', 'alice');
  const spawnedWorkers: string[] = [];

  const cardA = await useWorkLedger.getState().createCard({
    title: '账号 A 的自动修复卡片',
    goal: '验证切换账号时彻底中止落盘和自动派工',
    stage: 'ready',
    autonomyMode: 'autonomous',
    enroll: true,
    acceptance: ['CI 全绿'],
    projectKey: 'rocketchatx',
  });
  await useWorkLedger.getState().upsertLink({
    todoId: cardA.id,
    kind: 'kanban_card',
    externalId: cardA.id,
    project: 'rocketchatx',
    repo: 'D:/Repos/rocketchatx',
    rid: null,
    headSha: null,
    title: '工作目录',
    webUrl: null,
    stateSnapshot: 'workspace',
  });

  const restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    prepareWorktree: async ({ repoRoot, branchName }) => ({
      repoRoot,
      worktreePath: `${repoRoot}/.worktrees/${branchName}`,
      branch: branchName,
      headSha: 'aaaa1111',
      createdNewBranch: true,
    }),
    startCodexWorkerTask: async ({ specText }) => {
      spawnedWorkers.push(specText);
      return { threadId: 'should-not-spawn' };
    },
  });

  try {
    setWorkIntelligenceModelRunnerForTests(async ({ purpose }) => {
      // 模拟模型响应返回前，用户已切换到账号 B！
      switchTestAccount('user-b', 'bob');
      if (purpose === 'draft_brief') {
        return JSON.stringify({
          headline: '来自账号 A 的迟到草稿',
          rootCause: '不应写入账号 A 或账号 B',
          draftPlan: ['步骤 1'],
          executionPrompt: '不应派发',
        });
      }
      return JSON.stringify({
        decisions: [
          {
            key: 'remote:ado:wi:Demo:1',
            recommendation: 'accept_new',
            confidence: 'high',
            suggestedCardId: null,
            reason: '迟到的分拣结论',
          },
        ],
        shippedCards: [],
      });
    });

    await runWorkDraftPreInvestigator(scopeA);

    // 校验当前账号 B 的内存中无草稿，且 localStorage 中账号 A 与账号 B 均未被写入迟到草稿
    assert.equal(useWorkPanelView.getState().preparedBriefs[cardA.id], undefined);
    assert.equal(spawnedWorkers.length, 0, '切账号后严禁自动拉起隔离分支 Worker');
    const rawA = localStorage.getItem(`rcx-work-panel-v1:${scopeA}`);
    const parsedA = rawA ? JSON.parse(rawA) : {};
    assert.equal(parsedA.preparedBriefs?.[cardA.id], undefined, '不得把迟到草稿回写到旧账号 A 存储');

    // 再测一次分拣请求中途切换账号
    const scopeB = resolveButlerAccountScope();
    useWorkbench.setState({
      config: { adoBase: 'https://ado.corp/DefaultCollection', account: 'CORP\\bob' },
      workItems: [
        {
          id: 1,
          title: '账号 B 待分拣事项',
          type: 'Task',
          state: 'Active',
          project: 'Demo',
          changedDate: new Date().toISOString(),
          webUrl: 'https://ado.corp/Demo/_workitems/edit/1',
        },
      ],
      prs: [],
      builds: [],
      error: null,
      lastRefresh: Date.now(),
    });
    setWorkIntelligenceModelRunnerForTests(async () => {
      switchTestAccount('user-c', 'carol');
      return JSON.stringify({
        decisions: [
          {
            key: 'remote:ado:wi:Demo:1',
            recommendation: 'ignore_resolved',
            confidence: 'high',
            suggestedCardId: null,
            reason: '来自旧账号 B 的迟到分拣',
          },
        ],
        shippedCards: [],
      });
    });

    await runWorkIntelligenceTriage({ force: true, accountScope: scopeB });
    const rawB = localStorage.getItem(`rcx-work-panel-v1:${scopeB}`);
    const parsedB = rawB ? JSON.parse(rawB) : {};
    assert.equal(
      parsedB.triageAnnotations?.['remote:ado:wi:Demo:1'],
      undefined,
      '分拣中途切账号后不得写入旧账号 B 的分拣注解',
    );
  } finally {
    restoreSa();
  }
});

test('基础风险3：共享工作卡在预调查召回前裁剪个人长期记忆，模型输入和Worker指令均零私人记忆泄露', async () => {
  const scope = resetAll();
  const draftInputs: string[] = [];
  const spawnedSpecs: string[] = [];

  const personalMem = await useButlerMemory.getState().upsertMemory({
    accountScope: scope,
    category: 'preference',
    title: '个人隐私汇报偏好',
    content: 'PRIVATE_SECRET_PREF: 我私下更关注内部性能指标而非客户可见文案。',
    tags: ['private'],
    workspaceRoot: 'D:/Repos/rocketchatx',
    pinned: true,
    sourceKind: 'manual',
    confidence: 1,
    enabled: true,
  });

  const sharedCard = await useWorkLedger.getState().createCard({
    title: '客户群共享故障排查：升级后收不到通知',
    goal: '核实升级后通知投递并在客户群回报结果',
    stage: 'ready',
    visibility: 'room_shared',
    rid: 'customer-room',
    mid: 'msg-100',
    projectKey: 'rocketchatx',
  });
  await useWorkLedger.getState().upsertLink({
    todoId: sharedCard.id,
    kind: 'kanban_card',
    externalId: sharedCard.id,
    project: 'rocketchatx',
    repo: 'D:/Repos/rocketchatx',
    rid: 'customer-room',
    headSha: null,
    title: '工作目录',
    webUrl: null,
    stateSnapshot: 'workspace',
  });

  const restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    prepareWorktree: async ({ repoRoot, branchName }) => ({
      repoRoot,
      worktreePath: `${repoRoot}/.worktrees/${branchName}`,
      branch: branchName,
      headSha: 'aaaa2222',
      createdNewBranch: true,
    }),
    startCodexWorkerTask: async ({ specText }) => {
      spawnedSpecs.push(specText);
      return { threadId: 'shared-worker-1' };
    },
  });

  try {
    setWorkIntelligenceModelRunnerForTests(async ({ purpose, input }) => {
      if (purpose === 'draft_brief') {
        draftInputs.push(input);
        return JSON.stringify({
          headline: '定位共享工单通知链路问题',
          rootCause: '推送订阅未在新版本重注册。',
          draftPlan: ['检查推送注册入口'],
          executionPrompt: '请修复新版本通知注册问题。',
        });
      }
      return JSON.stringify({ decisions: [], shippedCards: [] });
    });

    await runWorkDraftPreInvestigator(scope);

    assert.equal(draftInputs.length, 1);
    assert.doesNotMatch(draftInputs[0], /PRIVATE_SECRET_PREF/, '共享卡模型输入中严禁出现个人长期记忆');
    assert.doesNotMatch(draftInputs[0], /recalledProjectMemories/, '共享卡不得携带个人记忆字段');

    const memAfter = useButlerMemory.getState().memories.find((m) => m.id === personalMem.id)!;
    assert.equal(memAfter.recallCount, 0, '共享卡应在召回前裁剪，不应触发个人记忆召回计数');

    const sharedBrief = useWorkPanelView.getState().preparedBriefs[sharedCard.id]!;
    assert.ok(sharedBrief);
    assert.equal(sharedBrief.recalledMemoryTitles, undefined);
    assert.doesNotMatch(sharedBrief.executionPrompt, /<rocketx_long_term_memory>/);

    // 纵深防御：即使外部传入带私人记忆块的草稿，对共享卡派发时也必须剥离
    await dispatchPreparedWorkBrief(sharedCard, {
      ...sharedBrief,
      executionPrompt: `${sharedBrief.executionPrompt}\n<rocketx_long_term_memory>PRIVATE_SECRET_PREF</rocketx_long_term_memory>`,
    });
    assert.equal(spawnedSpecs.length, 1);
    assert.doesNotMatch(spawnedSpecs[0], /PRIVATE_SECRET_PREF/, '共享卡 Worker 指令不得包含个人长期记忆');
  } finally {
    restoreSa();
  }
});

test('面板交互闭环：已生成方案后开启受控自动执行时立即检查授权与额度，符合条件即启动、超预算则给出明确缺口', async () => {
  const scope = resetAll();
  const spawned: string[] = [];

  const restoreSa = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    prepareWorktree: async ({ repoRoot, branchName }) => ({
      repoRoot,
      worktreePath: `${repoRoot}/.worktrees/${branchName}`,
      branch: branchName,
      headSha: 'bbbb1111',
      createdNewBranch: true,
    }),
    startCodexWorkerTask: async ({ specText }) => {
      spawned.push(specText);
      return { threadId: `auto-toggle-${spawned.length}` };
    },
  });

  try {
    const card = await useWorkLedger.getState().createCard({
      title: '已有方案草稿的工作卡',
      goal: '测试开启受控自动闭环后的即时检查与派发',
      stage: 'ready',
      autonomyMode: 'confirm',
      enroll: true,
      acceptance: ['CI 全绿'],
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

    useWorkPanelView.getState().setPreparedBrief(
      card.id,
      {
        cardId: card.id,
        incidentKey: `${card.id}:kickoff:1`,
        anomaly: 'kickoff',
        sourceRef: 'Local',
        workspaceRoot: 'D:/Repos/rocketchatx',
        headline: '已备好推进方案',
        rootCause: '待执行',
        draftPlan: ['步骤 1'],
        executionPrompt: '开始执行方案',
        createdAt: Date.now(),
      },
      scope,
    );

    // 预算用尽时应返回 budget_exhausted
    await useWorkLedger.getState().updateCard(card.id, {
      autonomyMode: 'autonomous',
      maxAutoTurns: 1,
      autoTurnsUsed: 1,
    });
    const blockedRes = await evaluateAndAutoDispatchPreparedBrief(card.id, scope);
    assert.deepEqual(blockedRes, { status: 'ineligible', reason: 'budget_exhausted' });
    assert.equal(spawned.length, 0);

    // 放宽额度后立即派发执行
    await useWorkLedger.getState().updateCard(card.id, { maxAutoTurns: 3 });
    const startedRes = await evaluateAndAutoDispatchPreparedBrief(card.id, scope);
    assert.equal(startedRes.status, 'dispatched');
    assert.equal(spawned.length, 1);
  } finally {
    restoreSa();
  }
});

test('首期跨来源证据闭环：群反馈关联既有工作卡 -> 核验GitHub检查与带版本客户端复测 -> 拦截跨仓同号/旧构建A/矛盾结果', async () => {
  const scope = resetAll('owner-1', 'alice');
  const headShaB = 'b'.repeat(40);
  const source = {
    accountScope: scope,
    rid: 'customer-feedback',
    sourceId: 'msg-notify-1',
    rootId: 'msg-notify-1',
  };

  // 1) 面板中已有一张发布修复工作卡（初始为个人卡、rid 为空，显式关联 lusipad/RocketX#418）
  const releaseCard = await useWorkLedger.getState().createCard({
    title: '修复升级后收不到通知',
    goal: '核实 v0.55.1 升级通知修复并完成客户端复测',
    stage: 'in_progress',
    visibility: 'private',
    enroll: true,
    acceptance: ['GitHub CI unit-tests 通过', '移动端复测通过'],
    projectKey: 'rocketchatx',
  });
  await useWorkLedger.getState().upsertLink({
    todoId: releaseCard.id,
    kind: 'kanban_card',
    externalId: 'github_pr:lusipad/RocketX#418',
    project: 'lusipad/RocketX',
    repo: 'RocketX',
    rid: null,
    headSha: headShaB,
    title: 'fix: notification delivery after upgrade',
    webUrl: 'https://github.com/lusipad/RocketX/pull/418',
    stateSnapshot: 'github_pr:merged',
  });

  // 2) 将客户群反馈消息显式关联到已有发布卡（升级为 room_shared 并绑定精确 message link）
  await linkFollowupMessageToWorkCard(
    { _id: source.sourceId, rid: source.rid, msg: '升级后收不到通知，帮我跟到有结论回这里' },
    releaseCard.id,
  );
  const cardNow = useWorkLedger.getState().cards.find((c) => c.id === releaseCard.id)!;
  assert.equal(cardNow.state.visibility, 'room_shared');
  const reqVer = cardNow.state.requirementsVersion;
  const contentVer = cardNow.state.contentVersion;

  // 负例 A：另一仓同号 PR #418 严禁误挂进当前卡！
  await assert.rejects(
    verifyWorkGithubCheckEvidence(
      {
        workId: releaseCard.id,
        owner: 'other-org',
        repo: 'other-repo',
        prNumber: 418,
        checkName: 'unit-tests',
        expectedHeadSha: headShaB,
        requirementsVersion: reqVer,
        contentVersion: contentVer,
        criterionIds: ['GitHub CI unit-tests 通过'],
      },
      async () => ({
        apiBaseUrl: 'https://api.github.com',
        owner: 'other-org',
        repo: 'other-repo',
        prNumber: 418,
        prTitle: 'unrelated PR #418',
        prState: 'open',
        merged: false,
        htmlUrl: 'https://github.com/other-org/other-repo/pull/418',
        headRef: 'feat/other',
        headSha: headShaB,
        totalChecks: 1,
        checks: [
          {
            id: 1,
            name: 'unit-tests',
            status: 'completed',
            conclusion: 'success',
            htmlUrl: 'https://github.com/other-org/other-repo/runs/1',
            headSha: headShaB,
            completedAt: '2026-12-03T01:00:00Z',
          },
        ],
      }),
    ),
    /未显式关联/,
  );

  // 负例 B：同一 headSha 上旧运行绿灯(id=10)、最新重跑失败(id=11) -> 必须以最新有效运行为准，拒绝入账！
  await assert.rejects(
    verifyWorkGithubCheckEvidence(
      {
        workId: releaseCard.id,
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 418,
        checkName: 'unit-tests',
        expectedHeadSha: headShaB,
        requirementsVersion: reqVer,
        contentVersion: contentVer,
        criterionIds: ['GitHub CI unit-tests 通过'],
      },
      async () => ({
        apiBaseUrl: 'https://api.github.com',
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 418,
        prTitle: 'fix: notification delivery',
        prState: 'closed',
        merged: true,
        htmlUrl: 'https://github.com/lusipad/RocketX/pull/418',
        headRef: 'fix/notify',
        headSha: headShaB,
        totalChecks: 2,
        checks: [
          {
            id: 10,
            name: 'unit-tests',
            status: 'completed',
            conclusion: 'success',
            htmlUrl: 'https://github.com/lusipad/RocketX/runs/10',
            headSha: headShaB,
            completedAt: '2026-12-03T01:00:00Z',
          },
          {
            id: 11,
            name: 'unit-tests',
            status: 'completed',
            conclusion: 'failure',
            htmlUrl: 'https://github.com/lusipad/RocketX/runs/11',
            headSha: headShaB,
            completedAt: '2026-12-03T01:10:00Z',
          },
        ],
      }),
    ),
    /最新运行未通过/,
  );

  // 负例 C：GitHub 检查通过不能顺带覆盖「移动端复测通过」
  await assert.rejects(
    verifyWorkGithubCheckEvidence(
      {
        workId: releaseCard.id,
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 418,
        checkName: 'unit-tests',
        expectedHeadSha: headShaB,
        requirementsVersion: reqVer,
        contentVersion: contentVer,
        criterionIds: ['移动端复测通过'],
      },
      async () => ({
        apiBaseUrl: 'https://api.github.com',
        owner: 'lusipad',
        repo: 'RocketX',
        prNumber: 418,
        prTitle: 'fix: notification delivery',
        prState: 'closed',
        merged: true,
        htmlUrl: 'https://github.com/lusipad/RocketX/pull/418',
        headRef: 'fix/notify',
        headSha: headShaB,
        totalChecks: 1,
        checks: [
          {
            id: 12,
            name: 'unit-tests',
            status: 'completed',
            conclusion: 'success',
            htmlUrl: 'https://github.com/lusipad/RocketX/runs/12',
            headSha: headShaB,
            completedAt: '2026-12-03T01:20:00Z',
          },
        ],
      }),
    ),
    /不能覆盖人工复测或客户端验收条件/,
  );

  // 正例 1：核验 GitHub 最新有效运行通过 -> 仅满足 CI 条件，移动端复测仍缺！
  const ghEvidence = await verifyWorkGithubCheckEvidence(
    {
      workId: releaseCard.id,
      owner: 'lusipad',
      repo: 'RocketX',
      prNumber: 418,
      checkName: 'unit-tests',
      expectedHeadSha: headShaB,
      requirementsVersion: reqVer,
      contentVersion: contentVer,
      criterionIds: ['GitHub CI unit-tests 通过'],
    },
    async () => ({
      apiBaseUrl: 'https://api.github.com',
      owner: 'lusipad',
      repo: 'RocketX',
      prNumber: 418,
      prTitle: 'fix: notification delivery',
      prState: 'closed',
      merged: true,
      htmlUrl: 'https://github.com/lusipad/RocketX/pull/418',
      headRef: 'fix/notify',
      headSha: headShaB,
      totalChecks: 1,
      checks: [
        {
          id: 12,
          name: 'unit-tests',
          status: 'completed',
          conclusion: 'success',
          htmlUrl: 'https://github.com/lusipad/RocketX/runs/12',
          headSha: headShaB,
          completedAt: '2026-12-03T01:20:00Z',
        },
      ],
    }),
  );
  assert.equal(ghEvidence.passed, true);

  let gate = evaluateCardCompletionGate(
    useWorkLedger.getState().cards.find((c) => c.id === releaseCard.id)!,
    useWorkLedger.getState().evidences,
  );
  assert.equal(gate.canMarkDone, false, '仅有 GitHub 检查绿灯时不得宣布完成，移动端复测尚缺');
  assert.match(gate.reason, /移动端复测通过/);

  // 负例 D：把上一构建 A (v0.55.0) 的复测报告提交给当前构建 B (v0.55.1) -> 拒绝！
  await assert.rejects(
    recordVerifiedClientRetestEvidence({
      workId: releaseCard.id,
      clientPlatform: 'mobile',
      releaseVersion: 'v0.55.0',
      expectedReleaseVersion: 'v0.55.1',
      checkName: '升级后推送复测',
      outcome: 'passed',
      passedCount: 4,
      failedCount: 0,
      sourceKind: 'external_report',
      sourceRef: 'qa-report-A',
      sourceUrl: 'https://qa.corp/reports/v0.55.0-mobile',
      requirementsVersion: reqVer,
      contentVersion: contentVer,
      criterionIds: ['移动端复测通过'],
    }),
    /不能将旧构建结果计入当前版本/,
  );

  // 负例 E：桌面端复测不能顶替「移动端复测通过」
  await assert.rejects(
    recordVerifiedClientRetestEvidence({
      workId: releaseCard.id,
      clientPlatform: 'desktop',
      releaseVersion: 'v0.55.1',
      expectedReleaseVersion: 'v0.55.1',
      checkName: '升级后推送复测',
      outcome: 'passed',
      passedCount: 4,
      failedCount: 0,
      sourceKind: 'external_report',
      sourceRef: 'qa-report-desktop',
      sourceUrl: 'https://qa.corp/reports/v0.55.1-desktop',
      requirementsVersion: reqVer,
      contentVersion: contentVer,
      criterionIds: ['移动端复测通过'],
    }),
    /不能覆盖不匹配的平台/,
  );

  // 正例 2：本版本 v0.55.1 移动端复测通过 -> 全部条件齐备，且群跟进证据自动可读到 GitHub 检查 + 客户端复测！
  await recordVerifiedClientRetestEvidence({
    workId: releaseCard.id,
    clientPlatform: 'mobile',
    releaseVersion: 'v0.55.1',
    expectedReleaseVersion: 'v0.55.1',
    headSha: headShaB,
    expectedHeadSha: headShaB,
    checkName: '升级后推送复测',
    outcome: 'passed',
    passedCount: 4,
    failedCount: 0,
    sourceKind: 'external_report',
    sourceRef: 'qa-report-B-mobile',
    sourceUrl: 'https://qa.corp/reports/v0.55.1-mobile',
    requirementsVersion: reqVer,
    contentVersion: contentVer,
    criterionIds: ['移动端复测通过'],
  });

  gate = evaluateCardCompletionGate(
    useWorkLedger.getState().cards.find((c) => c.id === releaseCard.id)!,
    useWorkLedger.getState().evidences,
  );
  assert.equal(gate.canMarkDone, true, 'GitHub 检查与对应版本移动端复测双双齐备后完成门禁放行');

  const followupEv = readFollowupWorkEvidence(source);
  assert.equal(followupEv.length, 2);
  const ghOut = followupEv.find((e) => e.source === 'github_check')!;
  const retestOut = followupEv.find((e) => e.source === 'client_retest')!;
  assert.equal(ghOut.url, 'https://github.com/lusipad/RocketX/runs/12');
  assert.equal(ghOut.passed, true);
  assert.equal(retestOut.url, 'https://qa.corp/reports/v0.55.1-mobile');
  assert.equal(retestOut.passed, true);
  assert.equal(retestOut.version, 'v0.55.1');
  assert.equal(retestOut.clientPlatform, 'mobile');
  assert.equal(retestOut.passedCount, 4);
  assert.equal(retestOut.failedCount, 0);
  assert.equal(retestOut.conflict, undefined);

  // 负例 F（矛盾结果并列保留）：另一来源对同一版本 v0.55.1 移动端报复测失败 -> 并列保留且双双标 conflict=true！
  await recordVerifiedClientRetestEvidence({
    workId: releaseCard.id,
    clientPlatform: 'mobile',
    releaseVersion: 'v0.55.1',
    expectedReleaseVersion: 'v0.55.1',
    headSha: headShaB,
    checkName: '升级后推送复测',
    outcome: 'failed',
    passedCount: 3,
    failedCount: 1,
    sourceKind: 'external_report',
    sourceRef: 'qa-report-B-mobile-2',
    sourceUrl: 'https://qa.corp/reports/v0.55.1-mobile-2',
    requirementsVersion: reqVer,
    contentVersion: contentVer,
    criterionIds: ['移动端复测通过'],
  });

  const followupAfterConflict = readFollowupWorkEvidence(source).filter(
    (e) => e.source === 'client_retest',
  );
  assert.equal(followupAfterConflict.length, 2, '同一版本矛盾复测结果必须并列保留，不能互相覆盖');
  assert.ok(
    followupAfterConflict.every((e) => e.conflict === true),
    '存在通过与失败并存时必须显式标记 conflict=true，防止旧绿灯掩盖新失败',
  );
  assert.ok(followupAfterConflict.some((e) => e.passed === false));
});
