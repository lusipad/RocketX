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
  resetAutoBoardedSessionsForTests,
  setSuperAgentRuntimeDriversForTests,
} from '../../apps/web/src/agent/superAgentBridge';
import {
  manualTransitionWorkCard,
  reconcileAutoTrackedCardStages,
  resetWorkPanelTrackerForTests,
  runWorkPanelSyncCycle,
} from '../../apps/web/src/agent/workPanelTracker';
import {
  analyzeWorkInspection,
  distillWorkCardDigest,
  extractConciseSentences,
  resolveQuickStatusFromCard,
} from '../../apps/web/src/lib/workCardDigest';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';
import { useSharedAgent } from '../../apps/web/src/stores/sharedAgent';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useUI } from '../../apps/web/src/stores/ui';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

function resetAll() {
  localStorage.clear();
  resetAutoBoardedSessionsForTests();
  resetWorkPanelTrackerForTests();
  useTodos.setState({ todos: [] });
  useSharedAgent.setState({ sessions: {} });
  useAcpAgents.setState({ sessions: {}, activeSessionKey: null });
  useCodexWorkspace.setState({
    threads: [],
    activeThreadId: null,
    threadStates: {},
    workspaceRoot: '',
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
    scope: 'default',
    viewMode: 'list',
    collapsedGroups: { history: true },
    manualOverrides: {},
    customSummaries: {},
    dismissedInspectionIds: {},
    gitBriefs: {},
    syncing: false,
    lastSyncedAt: null,
    focusWorkId: null,
  });
}

test('精炼摘要提炼：剥离大片 Markdown、代码块和寒暄废话，稳定输出 1-2 句进展概括', () => {
  const wallOfMarkdown = `
### 调查分析报告

好的，我已经帮你检查了整个仓库的消息投递链路！

\`\`\`ts
export function deduplicateMessages(items: string[]) {
  return [...new Set(items)];
}
\`\`\`

- **核心根因**：断线重连时客户端未对比本地已确认回执，导致队列重放重复发送。
- **修复建议**：在发送网关按 clientMsgId 幂等拦截，并补充三次重连回归单测。
- 另外还顺便检查了日志格式、指标上报和十几个无关紧要的细节说明文字……
`;

  const distilled = distillWorkCardDigest({
    title: '排查断线重连消息重复',
    latestReplyText: wallOfMarkdown,
  });

  assert.doesNotMatch(distilled, /```|###|\*\*/);
  assert.doesNotMatch(distilled, /^好的/);
  assert.match(distilled, /核心根因/);
  assert.ok(distilled.length <= 95, `摘要应控制在简短 1-2 句内，实际长度=${distilled.length}: ${distilled}`);

  // 仅有标题而无 AI 回复时，自动利用会话与 Git 上下文生成精炼说明，不再只剩干巴巴的标题
  const metadataFallback = distillWorkCardDigest({
    title: '重构导航栏',
    providerLabel: 'Codex',
    stepCount: 12,
    gitBrief: {
      workspaceRoot: 'D:/Repos/RocketX',
      branch: 'feat/work-panel',
      dirtyCount: 3,
      ahead: 1,
      behind: 0,
      headSha: 'abc1234',
      updatedAt: Date.now(),
    },
  });
  assert.match(metadataFallback, /Codex · 12 steps/);
  assert.match(metadataFallback, /feat\/work-panel/);
  assert.match(metadataFallback, /3 uncommitted/);

  // 用户手动编辑的一句话说明优先展示
  const custom = distillWorkCardDigest({
    title: '重构导航栏',
    customSummary: '已完成一级入口改造，等下午联调确认。',
    latestReplyText: wallOfMarkdown,
  });
  assert.equal(custom, '已完成一级入口改造，等下午联调确认。');

  // 已是简短一句话的验收摘要完整保留
  assert.equal(
    extractConciseSentences('三次重连没有重复投递。'),
    '三次重连没有重复投递。',
  );
});

test('手动修改状态与自动同步优先级：受跟进/受阻卡片支持一键完成，且手动锁定的状态不被后台覆盖', async () => {
  resetAll();

  const card = await useWorkLedger.getState().createCard({
    title: '跟进接口限流改造',
    goal: '补齐网关限流配置与压测验证',
    stage: 'in_progress',
    acceptance: ['压测无 500 错误'],
    enroll: true,
    priority: 2,
  });

  // 模拟卡片处于受阻状态，用户手动一键改为「已完成」应平滑完成（自动清理阻塞并记录人工确认）
  await useWorkLedger.getState().setCardWaitState(card.id, 'blocked', '等待测试环境恢复');
  await manualTransitionWorkCard(card.id, 'done');

  let updated = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
  assert.equal(updated.done, true);
  assert.equal(updated.state.stage, 'done');
  assert.equal(updated.state.waitState, 'none');
  assert.ok(useWorkPanelView.getState().manualOverrides[card.id], '手动操作后应记录状态固定锁');

  // 用户手动改回「待开始」，此时即使绑定了 running 会话，后台对账也绝不覆盖用户手动设定的状态
  await manualTransitionWorkCard(card.id, 'ready');
  await useWorkLedger.getState().upsertSession({
    todoId: card.id,
    visibility: 'private',
    runtime: 'acp',
    origin: 'native_cli',
    nativeSessionId: 'sess-running-lock-test',
    title: '限流改造会话',
    workspaceRoot: 'D:/Repos/RocketX',
    environmentId: null,
    accountScope: null,
    controlEndpoint: null,
    controlMode: 'readonly',
    controlReason: 'active_external_writer',
    hostDeviceId: 'local',
    writerLeaseOwner: 'external:codex',
    writerLeaseExpiresAt: null,
    runtimeStatus: 'running',
    configSnapshotJson: null,
    lastEventSeq: 4,
    lastTurnId: null,
  });

  await reconcileAutoTrackedCardStages();
  updated = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
  assert.equal(updated.state.stage, 'ready', '手动固定的待开始状态不得被后台自动改写为进行中');

  // 用户主动选择「恢复后台自动同步」后，后台对账立即将其推进到 in_progress
  await manualTransitionWorkCard(card.id, 'unlock_auto');
  assert.equal(useWorkPanelView.getState().manualOverrides[card.id], undefined);
  await reconcileAutoTrackedCardStages();
  updated = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
  assert.equal(updated.state.stage, 'in_progress', '解除手动固定后自动同步恢复生效');

  // 未锁定的「待开始」分组卡片，即使旧账本 stage=in_progress，状态胶囊也与分组保持一致显示 ready，避免视觉自相矛盾
  assert.equal(
    resolveQuickStatusFromCard(updated, { group: 'saved', isManualLocked: false }),
    'ready',
  );
  assert.equal(
    resolveQuickStatusFromCard(updated, { group: 'active', isManualLocked: true }),
    'in_progress',
  );
});

test('后台自动跟踪与主动巡检：自动纳管近期活跃会话、同步 Git 脏文件并识别停滞与待收尾工作', async () => {
  resetAll();
  const now = Date.now();
  const HOUR = 3_600_000;

  // 预置一张超 3 小时无推进的进行中卡片
  const stalledCard = await useWorkLedger.getState().createCard({
    title: '迁移旧配置脚本',
    stage: 'in_progress',
    priority: 3,
  });
  useTodos.setState((s) => ({
    todos: s.todos.map((todo) =>
      todo.id === stalledCard.id
        ? { ...todo, createdAt: now - 4 * HOUR, updatedAt: now - 4 * HOUR }
        : todo,
    ),
  }));
  useWorkLedger.setState((s) => ({
    cards: s.cards.map((c) =>
      c.id === stalledCard.id
        ? { ...c, createdAt: now - 4 * HOUR, updatedAt: now - 4 * HOUR, state: { ...c.state, updatedAt: now - 4 * HOUR } }
        : c,
    ),
  }));

  const restore = setSuperAgentRuntimeDriversForTests({
    isDesktop: () => true,
    discoverLocalSessions: async () => [
      {
        provider: 'codex',
        preset: 'codex-acp',
        nativeSessionId: 'bg-auto-1',
        title: '优化工作面板交互',
        preview: '已完成列表视图与状态胶囊组件',
        workspaceRoot: 'D:/Repos/RocketX',
        runtimeStatus: 'running',
        createdAt: now - 1800_000,
        updatedAt: now - 30_000,
        stepCount: 9,
        sourcePath: null,
      },
      {
        provider: 'claude',
        preset: 'claude-code',
        nativeSessionId: 'idle-dirty-repo',
        title: '整理构建脚本',
        preview: '修改了打包参数',
        workspaceRoot: 'D:/Repos/BuildTools',
        runtimeStatus: 'idle',
        createdAt: now - 7200_000,
        updatedAt: now - 3600_000,
        stepCount: 5,
        sourcePath: null,
      },
    ],
    inspectWorkspaceGit: async (root) => ({
      contentFingerprint: 'fp-1',
      workspaceRoot: root,
      repoTopLevel: root,
      branch: root.includes('BuildTools') ? 'chore/build' : 'main',
      headSha: '12345678',
      isWorktree: false,
      dirtyFiles: root.includes('BuildTools') ? ['scripts/build.mjs', 'package.json'] : [],
      diffStat: null,
      recentCommits: [],
      unpushedCommits: 0,
    }),
  });

  try {
    await runWorkPanelSyncCycle({ forceGit: true, autoPromoteRecent: true });

    const ledger = useWorkLedger.getState();
    const view = useWorkPanelView.getState();
    assert.ok(view.lastSyncedAt, '后台同步应记录最新同步时间戳');
    assert.ok(
      ledger.cards.some((c) => c.title === '优化工作面板交互' && c.state.stage === 'in_progress'),
      '运行中的本机会话应自动建卡并进入进行中',
    );
    assert.equal(view.gitBriefs['d:/repos/buildtools']?.dirtyCount, 2);

    const findings = analyzeWorkInspection({
      cards: ledger.cards,
      sessions: ledger.sessions,
      evidences: ledger.evidences,
      actions: ledger.actions,
      todos: [
        {
          id: 'todo-overdue-1',
          rid: 'r1',
          mid: 'm1',
          roomName: '研发群',
          author: 'alice',
          excerpt: '周五前补齐压测报告',
          due: '2026-11-30',
          done: false,
          createdAt: now - 24 * HOUR,
        },
      ],
      gitBriefs: {
        ...view.gitBriefs,
        'd:/repos/old-worktree': {
          workspaceRoot: 'D:/Repos/old-worktree',
          branch: 'wt/legacy',
          dirtyCount: 5,
          ahead: 0,
          behind: 0,
          headSha: '99999999',
          isWorktree: true,
          updatedAt: now,
        },
      },
      dismissedIds: view.dismissedInspectionIds,
      todayKey: '2026-12-01',
      now,
      labels: {
        needsDecisionTitle: (title) => `${title} 待确认`,
        needsDecisionAction: '处理',
        uncommittedTitle: (repo, count) => `${repo} 有 ${count} 个未提交改动`,
        uncommittedDetail: (branch) => `分支 ${branch}`,
        uncommittedOpenCardAction: '查看工作',
        uncommittedAskButlerAction: '检查改动',
        stalledTitle: (title) => `${title} 已停滞`,
        stalledDetail: (hours) => `${hours}h 未推进`,
        stalledAction: '转待验收',
        readyToCloseTitle: (title) => `${title} 可收尾`,
        readyToCloseDetail: '已验证',
        readyToCloseAction: '标完成',
        untrackedSessionTitle: (title) => `活动 ${title}`,
        untrackedSessionDetail: (p) => p,
        untrackedSessionAction: '纳入',
        overdueTodoTitle: (count) => `${count} 项逾期待办`,
        overdueTodoDetail: (s) => s,
        overdueTodoAction: '查看',
      },
    });

    assert.ok(findings.some((f) => f.kind === 'uncommitted_changes' && f.title.includes('BuildTools')));
    assert.ok(!findings.some((f) => f.title.includes('old-worktree')), '未绑卡的旧 Worktree 脏文件不得误报');
    assert.ok(!findings.some((f) => f.kind === 'stalled_work'), '闲置数小时的卡片不得机械误报已停滞');
    assert.ok(findings.some((f) => f.kind === 'untracked_activity' && f.primaryAction === 'open_todos'));
  } finally {
    restore();
  }

  // 一级入口跳转 API 验证
  useUI.getState().openWorkPanel(stalledCard.id);
  assert.equal(useUI.getState().module, 'work-panel');
  assert.equal(useUI.getState().consumePendingWorkTarget(), stalledCard.id);
  assert.equal(useUI.getState().pendingWorkTargetId, null);
});
