import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateWorkCommentTriggers,
  evaluateWorkStatusTrigger,
  renderAgentAnswerMarkdown,
  renderAgentQuestionMarkdown,
  type TriggerCandidateAgent,
} from '../../apps/web/src/lib/workTriggers';
import {
  appendTurnContextDelta,
  buildPerTurnContextDelta,
} from '../../apps/web/src/lib/promptContextDelta';
import {
  evaluateSquadHandoff,
  SQUAD_HANDOFF_DAILY_LIMIT,
  SQUAD_HANDOFF_ROUND_LIMIT,
  type SquadDefinition,
  type SquadHandoffRecord,
} from '../../apps/web/src/lib/squads';

const AGENTS: TriggerCandidateAgent[] = [
  { id: 'bot:butler', slug: 'butler', name: '小土豆', runtimeLabel: 'Pi 内置' },
  { id: 'bot:arch', slug: 'arch', name: '架构师', runtimeLabel: 'Codex' },
  { id: 'bot:critic', slug: 'critic', name: '挑刺官', runtimeLabel: 'Claude Code' },
];

test('workTriggers: backlog parks silently and promoting wakes assignee', () => {
  const parked = evaluateWorkStatusTrigger({
    prevStage: 'triage',
    nextStage: 'ready',
    assigneeAgent: AGENTS[1],
    assigneeChanged: true,
  });
  assert.equal(parked, null);

  const promoted = evaluateWorkStatusTrigger({
    prevStage: 'ready',
    nextStage: 'in_progress',
    assigneeAgent: AGENTS[1],
  });
  assert.equal(promoted?.agentId, 'bot:arch');
  assert.equal(promoted?.source, 'status');
});

test('workTriggers: /note wakes nobody, @mention wakes target, steer wakes running agent', () => {
  assert.deepEqual(
    evaluateWorkCommentTriggers({
      body: '/note @架构师 just logging a reminder',
      stage: 'in_progress',
      noteMode: false,
      steerMode: false,
      agents: AGENTS,
      assigneeAgent: AGENTS[1],
      runningAgent: AGENTS[2],
    }),
    [],
  );

  const mentioned = evaluateWorkCommentTriggers({
    body: '请 @挑刺官 单独看下 Diff',
    stage: 'ready',
    noteMode: false,
    steerMode: false,
    agents: AGENTS,
    assigneeAgent: AGENTS[1],
    runningAgent: null,
  });
  assert.equal(mentioned.length, 1);
  assert.equal(mentioned[0].agentId, 'bot:critic');
  assert.equal(mentioned[0].source, 'mention');

  const steered = evaluateWorkCommentTriggers({
    body: '先别改旧接口签名',
    stage: 'in_progress',
    noteMode: false,
    steerMode: true,
    agents: AGENTS,
    assigneeAgent: AGENTS[1],
    runningAgent: AGENTS[2],
  });
  assert.equal(steered.length, 1);
  assert.equal(steered[0].agentId, 'bot:critic');
  assert.equal(steered[0].source, 'steer');
});

test('workTriggers: AgentQuestion markdown & mention-escaped answer rendering', () => {
  const payload = {
    text: '发现 2 处旧调用',
    questions: [
      {
        id: 'compat',
        type: 'single' as const,
        title: '是否保留 resendRaw()？',
        options: [
          { id: 'keep', label: '保留 @deprecated 包装', recommended: true },
          { id: 'drop', label: '直接移除' },
        ],
      },
    ],
  };
  const md = renderAgentQuestionMarkdown(payload);
  assert.match(md, /是否保留 resendRaw\(\)？/);
  assert.match(md, /推荐/);

  const ans = renderAgentAnswerMarkdown(payload, { compat: ['keep'] });
  assert.ok(!ans.includes('@deprecated'), 'raw @mention token should be escaped with ZWSP');
  assert.match(ans, /@\u200Bdeprecated/);
});

test('promptContextDelta: emits on first turn, stays empty when unchanged, emits only diff on change', () => {
  const turn1 = buildPerTurnContextDelta({
    initiatorName: '陆思',
    worktreeBranch: 'agent/codex/rcx-412',
    workCardId: 'RCX-412',
    workCardStage: 'in_progress',
    connectedApps: ['github', 'ado'],
  });
  assert.equal(turn1.changed, true);
  assert.match(turn1.deltaBlock, /agent\/codex\/rcx-412/);
  assert.match(appendTurnContextDelta('修复这个问题', turn1.deltaBlock), /修复这个问题\n\n<rocketx_turn_context>/);

  const turn2 = buildPerTurnContextDelta(
    {
      initiatorName: '陆思',
      worktreeBranch: 'agent/codex/rcx-412',
      workCardId: 'RCX-412',
      workCardStage: 'in_progress',
      connectedApps: ['ado', 'github'],
    },
    turn1.nextSnapshot,
  );
  assert.equal(turn2.changed, false);
  assert.equal(turn2.deltaBlock, '');

  const turn3 = buildPerTurnContextDelta(
    {
      initiatorName: '陆思',
      worktreeBranch: null,
      workCardId: 'RCX-412',
      workCardStage: 'verifying',
      connectedApps: ['ado', 'github'],
    },
    turn2.nextSnapshot,
  );
  assert.equal(turn3.changed, true);
  assert.match(turn3.deltaBlock, /No isolated worktree branch/);
  assert.match(turn3.deltaBlock, /Stage: verifying/);
  assert.doesNotMatch(turn3.deltaBlock, /On Behalf Of/);
});

test('squads: direct handoff enforces round limit, daily limit, and failure escalation', () => {
  const squad: SquadDefinition = {
    id: 'sq-1',
    name: '核心交付小队',
    description: 'test',
    mode: 'direct',
    leaderBotId: 'bot:butler',
    memberBotIds: ['bot:arch', 'bot:critic'],
    workflowStage: 'verifying',
  };

  const now = 1_700_000_000_000;
  const roundHistory: SquadHandoffRecord[] = Array.from({ length: SQUAD_HANDOFF_ROUND_LIMIT }, (_, idx) => ({
    issueId: 'RCX-1',
    squadId: 'sq-1',
    fromBotId: idx % 2 === 0 ? 'bot:arch' : 'bot:critic',
    toBotId: idx % 2 === 0 ? 'bot:critic' : 'bot:arch',
    reason: 'mention',
    timestamp: now - (SQUAD_HANDOFF_ROUND_LIMIT - idx) * 1000,
  }));

  const blockedByRound = evaluateSquadHandoff({
    squad,
    issueId: 'RCX-1',
    fromBotId: 'bot:arch',
    requestedToBotId: 'bot:critic',
    history: roundHistory,
    now,
  });
  assert.equal(blockedByRound.declineReason, 'round_limit');
  assert.equal(blockedByRound.escalatedToLeader, true);
  assert.equal(blockedByRound.targetBotId, 'bot:butler');

  const failedRun = evaluateSquadHandoff({
    squad,
    issueId: 'RCX-1',
    fromBotId: 'bot:critic',
    runFailed: true,
    history: [],
    now,
  });
  assert.equal(failedRun.allowed, true);
  assert.equal(failedRun.escalatedToLeader, true);
  assert.equal(failedRun.targetBotId, 'bot:butler');

  const dailyHistory: SquadHandoffRecord[] = Array.from({ length: SQUAD_HANDOFF_DAILY_LIMIT }, (_, idx) => ({
    issueId: 'RCX-2',
    squadId: 'sq-1',
    fromBotId: 'bot:butler',
    toBotId: 'bot:arch',
    reason: 'leader_dispatch',
    timestamp: now - idx * 1000,
  }));
  const blockedByDaily = evaluateSquadHandoff({
    squad,
    issueId: 'RCX-2',
    fromBotId: 'bot:arch',
    requestedToBotId: 'bot:critic',
    history: dailyHistory,
    now,
  });
  assert.equal(blockedByDaily.declineReason, 'daily_limit');
  assert.equal(blockedByDaily.escalatedToLeader, true);
});

function ensureLocalStorageShim(): void {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem('__rcx_probe__', '1');
      globalThis.localStorage.removeItem('__rcx_probe__');
      return;
    }
  } catch {
    // Node's built-in localStorage throws without --localstorage-file; install an in-memory shim.
  }
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      get length() { return store.size; },
    },
  });
}

test('workRunExecutor: extracts structured AgentQuestion, routes steer, preserves Prompt Cache delta, and escalates failed squad runs', async () => {
  ensureLocalStorageShim();
  const {
    dispatchWorkCardRun,
    extractAgentQuestionFromReply,
    findMentionedBotIds,
    resetSquadHandoffHistoryForTests,
    setWorkRunExecutorDriversForTests,
  } = await import('../../apps/web/src/agent/workRunExecutor');
  const { clearTurnContextSnapshot } = await import('../../apps/web/src/agent/partnerTurn');
  const { saveSquads } = await import('../../apps/web/src/lib/squads');
  const { useBotProfiles } = await import('../../apps/web/src/stores/botProfiles');
  const { resolveButlerAccountScope } = await import('../../apps/web/src/stores/butlerMemory');
  const { useWorkLedger } = await import('../../apps/web/src/stores/workLedger');

  // 1. Pure helpers
  const extracted = extractAgentQuestionFromReply(
    '请确认接口兼容策略：\n<rocketx_question>{"text":"保留旧方法？","questions":[{"id":"q1","type":"single","title":"策略","options":[{"id":"keep","label":"保留","recommended":true},{"id":"drop","label":"移除"}]}]}</rocketx_question>',
  );
  assert.equal(extracted.question?.questions.length, 1);
  assert.equal(extracted.cleanText, '请确认接口兼容策略：');

  const mentions = findMentionedBotIds('已修改完毕，请 @critic 帮忙审阅，```ts\n// @arch ignored\n```', AGENTS);
  assert.deepEqual(mentions, ['bot:critic']);

  // 2. Setup store & squads
  const scope = resolveButlerAccountScope();
  resetSquadHandoffHistoryForTests();
  useWorkLedger.setState({ runs: [], comments: [], sessions: [], links: [] });
  useBotProfiles.setState({
    accountScope: scope,
    bots: [
      {
        id: 'bot:butler',
        slug: 'butler',
        name: '总管家',
        engineKind: 'pi_butler',
        paused: false,
        builtin: true,
      } as never,
      {
        id: 'bot:arch',
        slug: 'arch',
        name: '架构师',
        engineKind: 'pi_butler',
        paused: false,
      } as never,
      {
        id: 'bot:critic',
        slug: 'critic',
        name: '挑刺官',
        engineKind: 'acp',
        engineAgentId: 'claude-code',
        paused: false,
      } as never,
    ],
  });
  saveSquads(scope, [
    {
      id: 'sq-exec',
      name: '核心交付小队',
      description: 'test',
      mode: 'direct',
      leaderBotId: 'bot:butler',
      memberBotIds: ['bot:arch', 'bot:critic'],
      workflowStage: 'verifying',
    },
  ]);

  const card = {
    id: 'todo-exec-1',
    title: '重构消息发送重试逻辑',
    done: false,
    note: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    state: {
      stage: 'in_progress' as const,
      waitState: 'none' as const,
      ownerKind: 'ai_dispatched' as const,
      autonomyMode: 'confirm' as const,
      goal: '避免重复发送',
      acceptance: ['通过单测'],
      boundaries: ['不改外部 API'],
    },
  } as never;

  const piPrompts: string[] = [];
  const acpSteers: string[] = [];
  clearTurnContextSnapshot('work:todo-exec-1:bot:arch');

  const restore = setWorkRunExecutorDriversForTests({
    isDesktop: () => true,
    resolveWorkspaceRoot: () => 'D:/Repos/demo',
    runPiCodex: async ({ prompt, name }) => {
      piPrompts.push(prompt);
      if (piPrompts.length === 1) {
        return { text: '初版改动完成，请 @挑刺官 审阅。', threadId: 'th-1' };
      }
      if (name === 'question-turn') {
        return {
          text: '<rocketx_question>{"text":"需要拍板","questions":[{"id":"c1","type":"single","title":"是否合并？","options":[{"id":"y","label":"是"}]}]}</rocketx_question>',
          threadId: 'th-1',
        };
      }
      return { text: `主理人已接手处理（${name}）`, threadId: 'th-2' };
    },
    runAcp: async () => {
      // Simulate ACP member failure -> must escalate back to squad leader (`bot:butler`)!
      throw new Error('ACP worker crashed');
    },
    steerAcp: async ({ instruction }) => {
      acpSteers.push(instruction);
      return { text: '已按纠偏指令调整审阅重点' };
    },
  });

  try {
    // Turn 1: arch finishes and @mentions critic -> critic (ACP) fails -> auto-escalates to butler!
    const res1 = await dispatchWorkCardRun({
      card,
      agentId: 'bot:arch',
      agentName: '架构师',
      triggerSource: 'status',
      instruction: '开始实现重构',
      initiatorName: '陆思',
      squadId: 'sq-exec',
      gitBranch: 'feat/retry-fix',
    });
    assert.equal(res1.status, 'completed');
    assert.equal(res1.handoffTargetBotId, 'bot:critic');
    assert.match(piPrompts[0], /<rocketx_turn_context>/);
    assert.match(piPrompts[0], /feat\/retry-fix/);

    const runsAfter1 = useWorkLedger.getState().runs;
    assert.equal(runsAfter1.length, 3, 'should have arch (completed), critic (failed), butler (escalated completed)');
    assert.equal(runsAfter1[0].agentId, 'bot:arch');
    assert.equal(runsAfter1[0].status, 'completed');
    assert.equal(runsAfter1[1].agentId, 'bot:critic');
    assert.equal(runsAfter1[1].status, 'failed');
    assert.equal(runsAfter1[2].agentId, 'bot:butler');
    assert.equal(runsAfter1[2].status, 'completed');

    // Turn 2 on same arch session with identical context -> Prompt Cache delta omitted!
    const res2 = await dispatchWorkCardRun({
      card: { ...(card as object), title: 'question-turn' } as never,
      agentId: 'bot:arch',
      agentName: '架构师',
      triggerSource: 'mention',
      instruction: '继续检查',
      initiatorName: '陆思',
      squadId: 'sq-exec',
      gitBranch: 'feat/retry-fix',
    });
    assert.equal(res2.status, 'blocked');
    assert.doesNotMatch(piPrompts[piPrompts.length - 1], /<rocketx_turn_context>/);
    const qComment = useWorkLedger.getState().comments.find((c) => c.kind === 'question');
    assert.ok(qComment?.questionJson, 'should persist structured question comment');

    // Steer ACP agent directly
    const steerRes = await dispatchWorkCardRun({
      card,
      agentId: 'bot:critic',
      agentName: '挑刺官',
      triggerSource: 'steer',
      instruction: '重点检查幂等性',
      steer: true,
    });
    assert.equal(steerRes.status, 'completed');
    assert.equal(acpSteers.length, 1);
    assert.match(acpSteers[0], /重点检查幂等性/);
  } finally {
    restore();
  }
});

test('workRemoteRadar: suppresses self -5 vote on own PR and coalesces consecutive pipeline failures onto existing card', async () => {
  const { buildRemoteRadarSummary } = await import('../../apps/web/src/lib/workRemoteRadar');
  const now = Date.parse('2026-12-24T08:00:00Z');
  const existingCiCard = {
    id: 'card-i18n-old',
    title: 'CI failed: ADO #i18n-workflow.261211.2 · i18nWorkFlow (i18n-workflow.261211.2)',
    done: false,
    note: '',
    adoProject: 'Kylin',
    createdAt: now - 86_400_000,
    updatedAt: now - 86_400_000,
    state: {
      stage: 'in_progress' as const,
      waitState: 'none' as const,
      ownerKind: 'ai_dispatched' as const,
      autonomyMode: 'confirm' as const,
      projectKey: 'Kylin',
      goal: '',
      acceptance: [],
      boundaries: [],
    },
  } as never;

  const summary = buildRemoteRadarSummary({
    adoConfigured: true,
    adoAccount: 'CORP\\helloworld',
    adoError: null,
    adoLastRefresh: now,
    adoWorkItems: [],
    adoPrs: [
      {
        id: 36134,
        title: 'refactor: 移除 Product 自定义迁移扩展层',
        project: 'Kylin',
        repo: 'Product',
        creator: 'helloworld',
        creatorUnique: 'CORP\\helloworld',
        rel: 'mine',
        sourceBranch: 'refs/heads/feat/clean',
        targetBranch: 'refs/heads/main',
        createdDate: '2026-12-11T08:00:00Z',
        webUrl: 'http://ado/pr/36134',
        reviewers: [
          { name: 'helloworld', unique: 'CORP\\helloworld', vote: -5 },
        ],
      } as never,
    ],
    adoBuilds: [
      {
        id: 9002,
        buildNumber: 'i18n-workflow.261212.2',
        definition: 'i18nWorkFlow',
        project: 'Kylin',
        repository: 'Kylin',
        sourceBranch: 'refs/heads/main',
        status: 'completed',
        result: 'failed',
        requestedFor: 'CORP\\helloworld',
        finishTime: '2026-12-24T07:00:00Z',
        webUrl: 'http://ado/build/9002',
      } as never,
    ],
    githubRadar: null,
    cards: [existingCiCard],
    links: [],
    sessions: [],
    gitBriefs: {},
    todayKey: '2026-12-24',
    now,
  });

  const prCand = summary.items.find((i) => i.kind === 'pr' && i.number === 36134);
  assert.ok(prCand);
  assert.equal(prCand.anomaly, null, 'self -5 vote on own PR must not raise changes_requested');

  const buildCand = summary.items.find((i) => i.kind === 'ci_build' && i.number === 9002);
  assert.ok(buildCand);
  assert.equal(buildCand.linkedCardId, 'card-i18n-old', 'next-day failure of same pipeline should coalesce onto existing open card');
  assert.equal(
    summary.untrackedItems.some((i) => i.kind === 'ci_build' && i.number === 9002),
    false,
    'coalesced pipeline build must not become an untracked duplicate card',
  );
});

test('workRunExecutor: auto-closes redundant card via <rocketx_resolution> and bypasses legacy nativeHost lock', async () => {
  ensureLocalStorageShim();
  const {
    dispatchWorkCardRun,
    extractWorkResolutionFromReply,
    setWorkRunExecutorDriversForTests,
  } = await import('../../apps/web/src/agent/workRunExecutor');
  const { useBotProfiles } = await import('../../apps/web/src/stores/botProfiles');
  const { resolveButlerAccountScope } = await import('../../apps/web/src/stores/butlerMemory');
  const { useTodos } = await import('../../apps/web/src/stores/todos');
  const { useWorkLedger } = await import('../../apps/web/src/stores/workLedger');

  const parsed = extractWorkResolutionFromReply(
    '已核实主线 PR 55469 已修复。\n<rocketx_resolution>{"action":"auto_close","reason":"PR 55469 已合入主线，本卡冗余"}</rocketx_resolution>',
  );
  assert.equal(parsed.resolution?.action, 'auto_close');
  assert.match(parsed.resolution?.reason ?? '', /PR 55469/);

  const scope = resolveButlerAccountScope();
  const todoId = 'todo-redundant-1';
  useTodos.setState({
    todos: [
      {
        id: todoId,
        source: 'manual',
        title: 'CI failed: kylin-daily-build',
        done: false,
        priority: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never,
    ],
  });
  useWorkLedger.setState({
    cards: [
      {
        id: todoId,
        title: 'CI failed: kylin-daily-build',
        done: false,
        note: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        state: {
          stage: 'in_progress',
          waitState: 'waiting_approval',
          waitReason: '需确认',
          ownerKind: 'ai_dispatched',
          autonomyMode: 'confirm',
          goal: '',
          acceptance: [],
          boundaries: [],
        },
      } as never,
    ],
    runs: [],
    comments: [],
    // Simulate legacy nativeHost session that previously deadlocked the card!
    sessions: [
      {
        id: 'sess-legacy-native',
        todoId,
        runtime: 'codex',
        nativeSessionId: 'legacy-1',
        workspaceRoot: 'D:/Repos/demo',
        configSnapshotJson: JSON.stringify({ nativeHost: { provider: 'codex' } }),
      } as never,
    ],
    links: [],
  });
  useBotProfiles.setState({
    accountScope: scope,
    bots: [
      {
        id: 'bot:critic',
        slug: 'critic',
        name: '挑刺官',
        engineKind: 'acp',
        engineAgentId: 'codex-acp',
        paused: false,
      } as never,
    ],
  });

  let piCalled = false;
  let acpCalled = false;
  const restore = setWorkRunExecutorDriversForTests({
    isDesktop: () => true,
    resolveWorkspaceRoot: () => 'D:/Repos/demo',
    runAcp: async () => {
      acpCalled = true;
      return { text: 'should not be called when nativeHost lock exists' };
    },
    runPiCodex: async ({ prompt }) => {
      piCalled = true;
      assert.match(prompt, /自主收尾准则/);
      return {
        text: '经核实，PR 55469 已修复主线。\n<rocketx_resolution>{"action":"auto_close","reason":"PR 55469 已修复，本卡补丁冗余"}</rocketx_resolution>',
      };
    },
  });

  try {
    const card = useWorkLedger.getState().cards[0];
    const res = await dispatchWorkCardRun({
      card,
      agentId: 'bot:critic',
      agentName: '挑刺官',
      triggerSource: 'manual',
      instruction: '复查并收尾',
    });
    assert.equal(piCalled, true, 'should seamlessly route around legacy nativeHost lock to Pi/Codex runner');
    assert.equal(acpCalled, false);
    assert.equal(res.autoClosed, true);
    assert.equal(res.status, 'completed');
    const updatedCard = useWorkLedger.getState().cards.find((c) => c.id === todoId);
    assert.ok(
      updatedCard?.state.stage === 'done' || updatedCard?.state.waitState === 'canceled',
      'auto-closed redundant card should leave active board via done or canceled',
    );
  } finally {
    restore();
  }
});

test('workRunQueue: enforces per-card serial lock, coalesces same (todoId, agentId), and computes cache hit %', async () => {
  const {
    WorkRunCoordinatorQueue,
    buildFreshFallbackPrompt,
    computeCacheHitPct,
    mergeCoalescedInstructions,
  } = await import('../../apps/web/src/lib/workRunQueue');

  const queue = new WorkRunCoordinatorQueue<{ tag: string }>();
  const r1 = queue.acquireOrEnqueue({ todoId: 'card-1', agentId: 'bot:arch', instruction: 'first', payload: { tag: '1' }, enqueuedAt: 1 });
  assert.equal(r1.status, 'run_now');
  const r2 = queue.acquireOrEnqueue({ todoId: 'card-1', agentId: 'bot:arch', instruction: 'second', commentId: 'c-2', payload: { tag: '2' }, enqueuedAt: 2 });
  assert.equal(r2.status, 'queued');
  const r3 = queue.acquireOrEnqueue({ todoId: 'card-1', agentId: 'bot:arch', instruction: 'third', commentId: 'c-3', payload: { tag: '3' }, enqueuedAt: 3 });
  assert.equal(r3.status, 'coalesced');
  const r4 = queue.acquireOrEnqueue({ todoId: 'card-1', agentId: 'bot:critic', instruction: 'review', commentId: 'c-4', payload: { tag: '4' }, enqueuedAt: 4 });
  assert.equal(r4.status, 'queued');
  assert.equal(queue.isCardActive('card-1'), true);
  assert.equal(queue.pendingCount('card-1'), 2);

  const next1 = queue.releaseAndPopNext('card-1');
  assert.equal(next1?.agentId, 'bot:arch');
  assert.equal(next1?.instructions.length, 2);
  assert.deepEqual(next1?.commentIds, ['c-2', 'c-3']);
  assert.match(mergeCoalescedInstructions(next1!.instructions), /合并的 2 条连续指令/);

  const next2 = queue.releaseAndPopNext('card-1');
  assert.equal(next2?.agentId, 'bot:critic');
  assert.equal(next2?.instructions.length, 1);

  assert.equal(queue.releaseAndPopNext('card-1'), null);
  assert.equal(queue.isCardActive('card-1'), false);

  const fallback = buildFreshFallbackPrompt({
    cardTitle: '修复缓存失效',
    goal: '确保断电后重连',
    recentComments: [{ authorName: '陆思', body: '优先保留接口兼容' }],
    turnPrompt: '继续完成单测',
  });
  assert.match(fallback, /会话续跑回退提示/);
  assert.match(fallback, /修复缓存失效/);
  assert.match(fallback, /继续完成单测/);

  assert.equal(computeCacheHitPct(2_500, 7_500), 75);
  assert.equal(computeCacheHitPct(0, 0), null);
});

test('workRunExecutor M0-3: persists threadId/tokens/events, enforces readonly guardrail, supports cancel & orphan reconciliation', async () => {
  ensureLocalStorageShim();
  const {
    cancelWorkCardRun,
    dispatchWorkCardRun,
    reconcileOrphanWorkRuns,
    setWorkRunExecutorDriversForTests,
  } = await import('../../apps/web/src/agent/workRunExecutor');
  const { useBotProfiles } = await import('../../apps/web/src/stores/botProfiles');
  const { resolveButlerAccountScope } = await import('../../apps/web/src/stores/butlerMemory');
  const { useTodos } = await import('../../apps/web/src/stores/todos');
  const { useWorkLedger } = await import('../../apps/web/src/stores/workLedger');

  const scope = resolveButlerAccountScope();
  useTodos.setState({ todos: [] });
  useWorkLedger.setState({
    cards: [],
    runs: [],
    runEventsByRunId: {},
    comments: [],
    sessions: [],
    links: [],
    evidences: [],
    hydrated: true,
  });
  useBotProfiles.setState({
    accountScope: scope,
    bots: [
      {
        id: 'bot:arch',
        slug: 'arch',
        name: '架构师',
        engineKind: 'pi_butler',
        paused: false,
      } as never,
    ],
  });

  // 1. Default priority is 3 (medium) and assigneeType/assigneeId persist across updateCard
  const created = await useWorkLedger.getState().createCard({
    title: 'M0 持久化验证',
    goal: '验证 M0 全链路持久化',
    acceptance: ['单测通过'],
  });
  assert.equal(created.priority, 3, 'new card default priority must be 3 (medium)');
  const assigned = await useWorkLedger.getState().updateCard(created.id, {
    ownerKind: 'ai_dispatched',
    assigneeType: 'agent',
    assigneeId: 'bot:arch',
  });
  assert.equal(assigned.state.assigneeType, 'agent');
  assert.equal(assigned.state.assigneeId, 'bot:arch');

  // 2. Readonly guardrail blocks execution cleanly
  const readonlyCard = await useWorkLedger.getState().updateCard(created.id, {
    autonomyMode: 'readonly',
  });
  const blockedRes = await dispatchWorkCardRun({
    card: readonlyCard,
    agentId: 'bot:arch',
    agentName: '架构师',
    triggerSource: 'manual',
    instruction: '尝试修改代码',
  });
  assert.equal(blockedRes.status, 'blocked');
  assert.match(blockedRes.run.summary || '', /只读/);

  // 3. Real threadId + tokenCount + cacheHitPct + structured events persistence
  const activeCard = await useWorkLedger.getState().updateCard(created.id, {
    autonomyMode: 'autonomous',
    stage: 'in_progress',
  });

  const restore = setWorkRunExecutorDriversForTests({
    isDesktop: () => true,
    resolveWorkspaceRoot: () => 'D:/Repos/demo',
    runPiCodex: async ({ onEvent, signal }) => {
      onEvent?.({ type: 'tool_call', toolName: 'shell', title: 'pnpm test' });
      if (useWorkLedger.getState().runs.some((r) => r.summary?.includes('CANCEL_ME'))) {
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        });
      }
      return {
        text: '单测全部通过，已准备交付。',
        threadId: 'thread-m0-real-42',
        usage: {
          inputTokens: 2000,
          outputTokens: 1200,
          cacheReadTokens: 6000,
          cacheWriteTokens: 500,
          totalTokens: 9700,
        },
      };
    },
  });

  try {
    const okRes = await dispatchWorkCardRun({
      card: activeCard,
      agentId: 'bot:arch',
      agentName: '架构师',
      triggerSource: 'manual',
      instruction: '跑一遍验证',
    });
    assert.equal(okRes.status, 'completed');
    assert.equal(okRes.run.tokenCount, 9700);
    assert.equal(okRes.run.cacheHitPct, 75);
    const persistedSession = useWorkLedger.getState().sessions.find(
      (s) => s.todoId === activeCard.id && s.nativeSessionId === 'thread-m0-real-42',
    );
    assert.ok(persistedSession, 'should persist returned threadId into work_sessions');
    assert.equal(okRes.run.sessionId, persistedSession!.id);

    // 4. Live cancelWorkCardRun aborts running run
    const pendingPromise = dispatchWorkCardRun({
      card: activeCard,
      agentId: 'bot:arch',
      agentName: '架构师',
      triggerSource: 'manual',
      instruction: '长耗时任务',
      reason: 'CANCEL_ME',
    });
    await new Promise((r) => setTimeout(r, 15));
    const running = useWorkLedger.getState().runs.find((r) => r.status === 'running');
    assert.ok(running, 'expected an active running run before cancel');
    await cancelWorkCardRun(running!.id);
    const cancelRes = await pendingPromise;
    assert.equal(cancelRes.status, 'canceled');

    // 5. Orphan reconciliation on startup marks stale running runs as failed
    const orphan = await useWorkLedger.getState().createRun({
      todoId: activeCard.id,
      agentId: 'bot:arch',
      agentName: '架构师',
      triggerSource: 'manual',
      status: 'running',
      summary: 'orphan before crash',
    });
    const reconciled = await reconcileOrphanWorkRuns();
    assert.ok(reconciled.length >= 1);
    const updatedOrphan = useWorkLedger.getState().runs.find((r) => r.id === orphan.id);
    assert.equal(updatedOrphan?.status, 'failed');
    assert.equal(updatedOrphan?.errorCode, 'app_restarted');
  } finally {
    restore();
  }
});

test('routines M0-6: auto-pauses after 3 consecutive failures, resets on re-enable, and records skipped prechecks silently', async () => {
  ensureLocalStorageShim();
  const {
    ROUTINE_FAILURES_TO_PAUSE,
    evaluateNotificationPolicy,
    setRoutineCodexRunner,
    useRoutines,
  } = await import('../../apps/web/src/stores/routines');
  const { useAuth } = await import('../../apps/web/src/stores/auth');

  assert.equal(ROUTINE_FAILURES_TO_PAUSE, 3);
  useAuth.setState({ user: { _id: 'u-test', username: 'test' } as never });

  const routineId = 'routine-circuit-test';
  useRoutines.setState({
    routines: [
      {
        id: routineId,
        name: '每日构建巡检',
        prompt: '检查构建状态',
        trigger: { kind: 'interval', everyMinutes: 30 },
        enabled: true,
        createdAt: Date.now(),
        runs: [],
      },
    ],
    runningIds: [],
    hydrated: true,
  });

  const restoreRunner = setRoutineCodexRunner(async () => {
    throw new Error('simulated upstream 500');
  });

  try {
    await useRoutines.getState().runNow(routineId, { triggerReason: 'manual' });
    assert.equal(useRoutines.getState().routines[0].consecutiveFailures, 1);
    assert.equal(useRoutines.getState().routines[0].enabled, true);

    await useRoutines.getState().runNow(routineId, { triggerReason: 'manual' });
    assert.equal(useRoutines.getState().routines[0].consecutiveFailures, 2);
    assert.equal(useRoutines.getState().routines[0].enabled, true);

    await useRoutines.getState().runNow(routineId, { triggerReason: 'manual' });
    const paused = useRoutines.getState().routines[0];
    assert.equal(paused.consecutiveFailures, 3);
    assert.equal(paused.enabled, false, 'should auto-pause on 3rd consecutive failure');
    assert.equal(paused.pausedByFailures, true);

    // Re-enabling resets circuit breaker
    useRoutines.getState().setEnabled(routineId, true);
    const resumed = useRoutines.getState().routines[0];
    assert.equal(resumed.enabled, true);
    assert.equal(resumed.consecutiveFailures, 0);
    assert.equal(resumed.pausedByFailures, false);

    // Skipped runs never trigger desktop notifications
    const skipDecision = evaluateNotificationPolicy(
      { notificationPolicy: 'all_runs' },
      { status: 'skipped', text: '无新增变更，已跳过' },
    );
    assert.equal(skipDecision.shouldNotifyDesktop, false);
    assert.equal(skipDecision.reason, 'skipped_run');
  } finally {
    restoreRunner();
  }
});

test('workFiltering M1: multi-dimensional filters, sorting, and snooze preset math', async () => {
  const {
    computeSnoozeUntil,
    DEFAULT_WORK_FILTER_STATE,
    filterWorkCards,
    sortWorkCards,
  } = await import('../../apps/web/src/lib/workFiltering');

  const cards = [
    {
      id: 'c-1',
      title: '修复 i18n 构建失败',
      priority: 1,
      done: false,
      due: '2026-12-26',
      createdAt: 100,
      updatedAt: 300,
      state: {
        stage: 'in_progress',
        waitState: 'none',
        ownerKind: 'ai_dispatched',
        assigneeType: 'agent',
        assigneeId: 'bot:arch',
        projectKey: 'Kylin',
        labels: ['CI/构建'],
        position: 20,
      },
    },
    {
      id: 'c-2',
      title: '补齐收件箱快捷键',
      priority: 3,
      done: false,
      due: '2026-12-25',
      createdAt: 200,
      updatedAt: 200,
      state: {
        stage: 'ready',
        waitState: 'none',
        ownerKind: 'human',
        assigneeType: 'human',
        assigneeId: null,
        projectKey: 'RocketX',
        labels: ['功能'],
        position: 10,
      },
    },
    {
      id: 'c-3',
      title: '已取消冗余任务',
      priority: 2,
      done: false,
      createdAt: 50,
      updatedAt: 50,
      state: { stage: 'ready', waitState: 'canceled', ownerKind: 'human' },
    },
  ] as never[];

  const byLabel = filterWorkCards(cards, { ...DEFAULT_WORK_FILTER_STATE, label: 'CI/构建' });
  assert.equal(byLabel.length, 1);
  assert.equal(byLabel[0].id, 'c-1');

  const byAssignee = filterWorkCards(cards, { ...DEFAULT_WORK_FILTER_STATE, assignee: 'human' });
  assert.equal(byAssignee.length, 1);
  assert.equal(byAssignee[0].id, 'c-2');

  const byRunning = filterWorkCards(
    cards,
    { ...DEFAULT_WORK_FILTER_STATE, runningOnly: true },
    { runningCardIds: new Set(['c-1']) },
  );
  assert.equal(byRunning.length, 1);
  assert.equal(byRunning[0].id, 'c-1');

  const sortedByDue = sortWorkCards([cards[0], cards[1]], 'due', 'asc');
  assert.equal(sortedByDue[0].id, 'c-2');

  const sortedByPos = sortWorkCards([cards[0], cards[1]], 'position', 'asc');
  assert.equal(sortedByPos[0].id, 'c-2');

  const now = Date.parse('2026-12-24T10:00:00+08:00');
  assert.equal(computeSnoozeUntil('1h', now), now + 3_600_000);
  assert.equal(computeSnoozeUntil('3h', now), now + 3 * 3_600_000);
  assert.ok(computeSnoozeUntil('tomorrow', now) > now);
  assert.ok(computeSnoozeUntil('next_week', now) > computeSnoozeUntil('tomorrow', now));
});

test('workInbox M1: decoupled notification archive, snooze/restore tabs, archiveAll, and Undo stack', async () => {
  ensureLocalStorageShim();
  const { classifyNotificationTab, useWorkInbox } = await import('../../apps/web/src/stores/workInbox');
  const { useWorkLedger } = await import('../../apps/web/src/stores/workLedger');

  useWorkInbox.setState({ notifications: [], undoStack: [], hydrated: true });
  const card = await useWorkLedger.getState().createCard({
    title: '保持活跃的工作卡',
    stage: 'in_progress',
  });

  const n1 = await useWorkInbox.getState().upsertNotification({
    id: 'n-1',
    todoId: card.id,
    kind: 'question',
    title: '需要决策',
    body: '请确认方案 A/B',
    actorName: '架构师',
  });
  assert.equal(classifyNotificationTab(n1), 'live');
  assert.equal(n1.readAt, null);

  // Archiving notification MUST NOT alter the underlying work card!
  await useWorkInbox.getState().archive(n1.id);
  const archivedN1 = useWorkInbox.getState().notifications.find((n) => n.id === n1.id)!;
  assert.equal(classifyNotificationTab(archivedN1), 'archived');
  const untouchedCard = useWorkLedger.getState().cards.find((c) => c.id === card.id)!;
  assert.equal(untouchedCard.state.stage, 'in_progress');
  assert.equal(untouchedCard.state.waitState, 'none');

  // Undo restores notification back to live
  const undoneLabel = await useWorkInbox.getState().undoLast();
  assert.ok(undoneLabel);
  assert.equal(classifyNotificationTab(useWorkInbox.getState().notifications[0]), 'live');

  // Snooze places it into snoozed tab until timestamp elapses
  const future = Date.now() + 3_600_000;
  await useWorkInbox.getState().snooze(n1.id, future);
  assert.equal(classifyNotificationTab(useWorkInbox.getState().notifications[0]), 'snoozed');
  assert.equal(classifyNotificationTab(useWorkInbox.getState().notifications[0], future + 1000), 'live');

  // Wake & archiveAllLive
  await useWorkInbox.getState().snooze(n1.id, null);
  const count = await useWorkInbox.getState().archiveAllLive();
  assert.equal(count, 1);
  assert.equal(classifyNotificationTab(useWorkInbox.getState().notifications[0]), 'archived');
});

test('commandPaletteRegistry M1: cross-space search unifies commands, cards, agents, squads, and routines', async () => {
  const { searchCommandPalette } = await import('../../apps/web/src/lib/commandPaletteRegistry');

  const sources = {
    cards: [
      {
        id: 'card-alpha',
        title: '重构支付回调重试',
        state: { stage: 'in_progress', waitState: 'none', projectKey: 'Payments', labels: ['重构'] },
      } as never,
    ],
    agents: [{ id: 'bot:reviewer', name: '挑刺官', slug: 'critic', paused: false, engineKind: 'acp' }],
    squads: [
      {
        id: 'sq-core',
        name: '核心交付小队',
        description: 'PR 审阅与交付',
        mode: 'direct' as const,
        leaderBotId: 'bot:butler',
        memberBotIds: ['bot:butler', 'bot:reviewer'],
        workflowStage: 'verifying' as const,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    routines: [{ id: 'r-1', name: '早间站会汇总', enabled: true, prompt: '汇总昨日进度' }],
  };

  assert.ok(searchCommandPalette('', sources).some((i) => i.commandAction === 'create_work'));
  assert.equal(searchCommandPalette('支付回调', sources)[0]?.kind, 'work_card');
  assert.equal(searchCommandPalette('挑刺官', sources)[0]?.kind, 'agent');
  assert.equal(searchCommandPalette('核心交付', sources)[0]?.kind, 'squad');
  assert.equal(searchCommandPalette('站会', sources)[0]?.kind, 'routine');
});

test('workDependencies & workWakeups M2: DFS cycle guard, subtask progress, wakeup eval, and batch join', async () => {
  const {
    evaluateSubtasksProgress,
    isCardUnblocked,
    wouldCreateDependencyCycle,
  } = await import('../../apps/web/src/lib/workDependencies');
  const {
    evaluateDueWakeups,
    joinWaitingWakeups,
  } = await import('../../apps/web/src/lib/workWakeups');

  const edges = [
    { todoId: 'B', dependsOnId: 'A' },
    { todoId: 'C', dependsOnId: 'B' },
  ];
  assert.equal(wouldCreateDependencyCycle(edges, 'A', 'C'), true, 'A->C would create A->C->B->A cycle');
  assert.equal(wouldCreateDependencyCycle(edges, 'D', 'C'), false);
  assert.equal(wouldCreateDependencyCycle(edges, 'A', 'A'), true);

  const cards = [
    { id: 'A', title: '前置 A', done: true, createdAt: 1, state: { stage: 'done', waitState: 'none' } },
    { id: 'B', title: '主任务 B', done: false, createdAt: 2, state: { stage: 'in_progress', waitState: 'none', dependsOn: ['A'] } },
    { id: 'S1', title: '子任务 1', done: true, createdAt: 3, state: { stage: 'done', waitState: 'none', parentTodoId: 'B', subtaskPhase: 1 } },
    { id: 'S2', title: '子任务 2', done: true, createdAt: 4, state: { stage: 'done', waitState: 'none', parentTodoId: 'B', subtaskPhase: 2 } },
  ] as never[];

  assert.equal(isCardUnblocked(cards[1], new Map(cards.map((c: { id: string }) => [c.id, c])), edges), true);
  const prog = evaluateSubtasksProgress('B', cards);
  assert.equal(prog.allDone, true);
  assert.deepEqual(prog.completedPhases, [1, 2]);

  const now = Date.now();
  const wakeups = [
    { id: 'w1', todoId: 'B', kind: 'blockers_done', instruction: '前置已完成', targetAgentId: 'bot:arch', enabled: true, maxFires: 1, fireCount: 0, cronExpr: null, fireAt: null, conditionJson: null, nextFireAt: null, lastFiredAt: null, lastOutcome: null, createdAt: 1, updatedAt: 1 },
    { id: 'w2', todoId: 'B', kind: 'children_done', instruction: '子任务已合流', targetAgentId: 'bot:arch', enabled: true, maxFires: 1, fireCount: 0, cronExpr: null, fireAt: null, conditionJson: null, nextFireAt: null, lastFiredAt: null, lastOutcome: null, createdAt: 1, updatedAt: 1 },
    { id: 'w3', todoId: 'B', kind: 'schedule', instruction: '定时检查', targetAgentId: 'bot:arch', enabled: true, maxFires: 1, fireCount: 0, cronExpr: null, fireAt: now - 1000, conditionJson: null, nextFireAt: now - 1000, lastFiredAt: null, lastOutcome: null, createdAt: 1, updatedAt: 1 },
  ] as never[];

  const due = evaluateDueWakeups(wakeups, { nowMs: now, cards, dependencies: edges });
  assert.equal(due.length, 3);
  const joined = joinWaitingWakeups(due);
  assert.equal(joined.length, 1, 'same (todoId, targetAgentId) wakeups must join into 1 run batch');
  assert.equal(joined[0].wakeupIds.length, 3);
  assert.match(joined[0].mergedInstruction, /3 条唤醒条件/);
});

test('projectCheckin & workDocs & workWorkflows M2+M3: zero-token hash, 5-day idle pause, OCC rollback, and workflow handoff safety', async () => {
  ensureLocalStorageShim();
  const {
    computeProjectChangeFingerprint,
    evaluateProjectCheckin,
    PROJECT_IDLE_PAUSE_DAYS,
  } = await import('../../apps/web/src/lib/projectCheckin');
  const { useWorkDocs } = await import('../../apps/web/src/stores/workDocs');
  const {
    DEFAULT_WORKFLOW_CONFIG,
    resolveWorkflowStageHandoff,
  } = await import('../../apps/web/src/lib/workWorkflows');

  const now = Date.parse('2026-12-24T12:00:00Z');
  const projCards = [
    { id: 'p1', title: '任务 1', done: false, createdAt: now - 1000, updatedAt: now - 1000, state: { stage: 'in_progress', waitState: 'blocked', assigneeId: 'bot:arch' } },
  ] as never[];
  const fp = computeProjectChangeFingerprint(projCards);

  const unchanged = evaluateProjectCheckin(
    { id: 'pr1', projectKey: 'K', title: 'K', description: '', status: 'active', priority: 3, leadAgentId: null, repoUrl: null, localDir: null, executionMode: 'worktree', checkinEnabled: true, checkinIntervalSec: 3600, checkinLastAt: now - 7200_000, checkinLastHash: fp, checkinIdlePaused: false, archivedAt: null, createdAt: now - 10_000, updatedAt: now - 1000 },
    projCards,
    now,
  );
  assert.equal(unchanged.action, 'skip_unchanged');

  const idlePaused = evaluateProjectCheckin(
    { id: 'pr1', projectKey: 'K', title: 'K', description: '', status: 'active', priority: 3, leadAgentId: null, repoUrl: null, localDir: null, executionMode: 'worktree', checkinEnabled: true, checkinIntervalSec: 3600, checkinLastAt: null, checkinLastHash: null, checkinIdlePaused: false, archivedAt: null, createdAt: now - (PROJECT_IDLE_PAUSE_DAYS + 2) * 86_400_000, updatedAt: now - (PROJECT_IDLE_PAUSE_DAYS + 1) * 86_400_000 },
    [{ id: 'old', title: '旧卡', done: false, createdAt: now - 10 * 86_400_000, updatedAt: now - 6 * 86_400_000, state: { stage: 'ready', waitState: 'none' } } as never],
    now,
  );
  assert.equal(idlePaused.action, 'pause_idle');

  // WorkDocs OCC + rollback
  useWorkDocs.setState({ docs: [], revisionsByDocId: {}, hydrated: true });
  const doc1 = await useWorkDocs.getState().upsertDoc({ title: '发布手册', content: 'v1 内容', updatedBy: '陆思' });
  assert.equal(doc1.revision, 1);
  const doc2 = await useWorkDocs.getState().upsertDoc({ id: doc1.id, title: '发布手册', content: 'v2 内容', expectedRevision: 1, updatedBy: '陆思' });
  assert.equal(doc2.revision, 2);
  await assert.rejects(
    () => useWorkDocs.getState().upsertDoc({ id: doc1.id, title: '发布手册', content: '过期覆盖', expectedRevision: 1 }),
    /版本冲突/,
  );
  const rolled = await useWorkDocs.getState().rollbackDoc(doc1.id, 1, '陆思');
  assert.equal(rolled.content, 'v1 内容');
  assert.equal(rolled.revision, 3);

  // Workflow stage handoff respects parksAgent & historical card protection
  const wf = {
    ...DEFAULT_WORKFLOW_CONFIG,
    rules: DEFAULT_WORKFLOW_CONFIG.rules.map((r) =>
      r.stage === 'verifying'
        ? { ...r, parksAgent: false, parksAgentDisabledAt: now, handlerType: 'agent' as const, handlerId: 'bot:critic', instructions: '严格验收' }
        : r,
    ),
  };
  const handoff = resolveWorkflowStageHandoff({ workflow: wf, prevStage: 'in_progress', nextStage: 'verifying', cardUpdatedAt: now + 100 });
  assert.equal(handoff.shouldTrigger, true);
  assert.equal(handoff.handlerId, 'bot:critic');

  const protectedHistorical = resolveWorkflowStageHandoff({ workflow: wf, prevStage: 'verifying', nextStage: 'verifying', cardUpdatedAt: now - 5000 });
  assert.equal(protectedHistorical.shouldTrigger, false);
  assert.equal(protectedHistorical.reason, 'historical_card_protected');
});
