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

import type { RcMessage } from '@rcx/rc-client';
import {
  linkFollowupMessageToWorkCard,
  refreshMessageFollowups,
  setMessageFollowupDriversForTests,
} from '../../apps/web/src/agent/messageFollowup';
import {
  choicePassages,
  followupContext,
  parseChoiceResolution,
} from '../../apps/web/src/agent/messageFollowupDecision';
import {
  hydrateFollowups,
  readRecord,
  recordKey,
  saveFollowup,
  type FollowupRecord,
} from '../../apps/web/src/agent/messageFollowupRecords';
import {
  answerFollowupDecision,
  buildChangesSinceAwayDigest,
  extractDecisionQuickOptions,
  freezeDelegatedDelivery,
  resolveDelegationQuery,
  resumeDelegatedDelivery,
} from '../../apps/web/src/agent/workDelegationContinuity';
import {
  listMutedTriageScopeRules,
  unmuteTriageScopeMemory,
} from '../../apps/web/src/agent/workMemoryBridge';
import { MUTED_TRIAGE_SCOPE_TAG } from '../../apps/web/src/lib/workIntelligence';
import { useButlerMemory } from '../../apps/web/src/stores/butlerMemory';
import {
  applyWorkMethodChoice,
  authorizedFollowupMethod,
  authorizeWorkMethodAsRoutine,
  createWorkFromSavedMethod,
  pauseWorkMethodRoutine,
  proposeWorkMethodFromCorrection,
  revokeWorkMethodRoutine,
} from '../../apps/web/src/agent/workMethods';
import { recordVerifiedClientRetestEvidence } from '../../apps/web/src/agent/workRetestEvidence';
import {
  buildMultiCardDelegationPrompt,
  filterActiveWatchFocusCards,
} from '../../apps/web/src/lib/workDelegationPrompt';
import { beginButlerAccountSelection } from '../../apps/web/src/platform/butlerAccountReady';
import { useAuth } from '../../apps/web/src/stores/auth';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import { useRoutines } from '../../apps/web/src/stores/routines';
import { useTodos } from '../../apps/web/src/stores/todos';
import { useUI } from '../../apps/web/src/stores/ui';
import { beginWorkLedgerAccount, useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';

let testAccountGen = 0;

function setupAccount(userId = 'owner-1', username = 'alice') {
  localStorage.clear();
  useTodos.setState({ todos: [] });
  useAuth.setState({
    status: 'authed',
    user: { _id: userId, username } as never,
    localMode: false,
    needsReauth: false,
  });
  useUI.setState({ aiRuntimeProvider: 'pi', aiRuntimeProbing: false });
  const scope = resolveButlerAccountScope();
  localStorage.setItem('rcx-owner', scope);
  const sel = beginButlerAccountSelection(scope);
  sel.activate({ accountScope: scope, generation: ++testAccountGen });
  beginWorkLedgerAccount(scope)();
  useWorkPanelView.getState().hydrateScope(scope);
  hydrateFollowups(scope);
  useRoutines.setState({ routines: [], eventCards: [] });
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
  return scope;
}

test('跨入口待决问题单次消费：指定决定人在私聊答复后群和面板同步收起，非决定人代答被拒，私聊理由不泄露进群', async () => {
  const scope = setupAccount('owner-1', 'alice');
  const sourceMsg: RcMessage = {
    _id: 'root-notify',
    rid: 'customer-room',
    msg: '周五只有一个验收名额。两端结果都齐了：桌面端 4 项通过，0 项失败；移动端 3 项通过 1 项失败。请问本次先报哪一端？',
    ts: { $date: 1000 },
    u: { _id: 'qa-bot', username: 'qa' },
  };
  const baseRecord: FollowupRecord = {
    accountScope: scope,
    rid: 'customer-room',
    sourceId: 'root-notify',
    rootId: 'root-notify',
    status: 'decision',
    sourcePreview: '周五只有一个验收名额',
    question: {
      id: 'q-slot-1',
      text: '本次先验桌面端还是移动端？',
      deciderId: 'owner-1',
      priorOwnerReplyIds: [],
    },
    updatedAt: Date.now(),
  };
  saveFollowup(baseRecord);
  const key = recordKey(baseRecord);

  // 负例：同事（非指定决定人）在群里点选「先验移动端」必须被拒绝！
  const colleagueAttempt = answerFollowupDecision({
    key,
    answer: '先验移动端',
    actorId: 'colleague-2',
    channel: 'room',
  });
  assert.equal(colleagueAttempt.ok, false);
  assert.equal(colleagueAttempt.reason, 'unauthorized_decider');

  // 正例：指定决定人 owner-1 在私聊回答「先验桌面端」-> 单次消费成功
  const ownerAnswer = answerFollowupDecision({
    key,
    answer: '先验桌面端',
    actorId: 'owner-1',
    channel: 'dm',
  });
  assert.equal(ownerAnswer.ok, true);
  assert.equal(ownerAnswer.resolution.channel, 'dm');

  // 二次点击（例如群里或面板里的旧按钮）必须返回 already_resolved 并指向已生效答复，不重复消费！
  const secondAttempt = answerFollowupDecision({
    key,
    answer: '先验移动端',
    actorId: 'owner-1',
    channel: 'panel',
  });
  assert.equal(secondAttempt.ok, false);
  assert.equal(secondAttempt.reason, 'already_resolved');
  assert.equal(secondAttempt.resolution?.answer, '先验桌面端');

  // 校验私聊选择进入判定链路后，结论只截取载有桌面端实测数字的原记录，绝不引用私聊消息或泄露私聊理由
  const published: Array<{ id: string; text: string }> = [];
  const restore = setMessageFollowupDriversForTests({
    read: async () => ({
      source: sourceMsg,
      root: sourceMsg,
      replies: [],
      room: { _id: 'customer-room', t: 'p', name: 'customer-room' } as never,
    }),
    decide: async (input) => {
      assert.equal(input.ownerDecisionChoice, '先验桌面端');
      const ctx = followupContext(input);
      const passages = choicePassages(ctx);
      const resolved = parseChoiceResolution({ first: 0, last: 0 }, passages);
      assert.ok(resolved && resolved.kind === 'conclusion');
      return resolved;
    },
    publish: async (_target, id, text) => {
      published.push({ id, text });
      return { _id: id, rid: 'customer-room', tmid: 'root-notify', msg: text, ts: { $date: 2000 }, u: { _id: 'owner-1', username: 'alice' } };
    },
  });

  try {
    await refreshMessageFollowups();
    assert.equal(published.length, 1);
    assert.match(published[0].text, /桌面端 4 项通过，0 项失败/);
    assert.doesNotMatch(published[0].text, /移动端/);

    const finished = readRecord(key)!;
    assert.equal(finished.status, 'done');
    assert.ok(finished.deliveredReceipt, '成功送达后应保留真实回执供私聊查询');
    assert.equal(finished.deliveredReceipt?.messageId, published[0].id);
  } finally {
    restore();
  }
});

test('先别发给客户：冻结尚未投递的群回报并阻止外发；已送达时返回实际回执', async () => {
  const scope = setupAccount('owner-1', 'alice');
  const card = await useWorkLedger.getState().createCard({
    title: '客户群通知故障回报',
    goal: '核实后回报客户群',
    stage: 'in_progress',
    visibility: 'room_shared',
    rid: 'vip-room',
    mid: 'vip-msg-1',
  });
  const rec: FollowupRecord = {
    accountScope: scope,
    rid: 'vip-room',
    sourceId: 'vip-msg-1',
    rootId: 'vip-msg-1',
    status: 'following',
    linkedCardId: card.id,
    pending: { id: 'draft-1', text: '🤖 结论 · 待发给客户的草稿', reviewed: 'hash-1' },
    updatedAt: Date.now(),
  };
  saveFollowup(rec);
  const key = recordKey(rec);

  // 1) 在发送前说「先别发给客户」-> 立即冻结并清空未发草稿，同时暂停关联卡片自动推进
  const freezeRes = await freezeDelegatedDelivery({
    cardId: card.id,
    reason: '先别发给客户，等我核对文案',
    channel: 'dm',
  });
  assert.equal(freezeRes.status, 'frozen');
  assert.equal(readRecord(key)?.pending, undefined);
  assert.ok(readRecord(key)?.frozen);
  assert.equal(useWorkLedger.getState().cards.find((c) => c.id === card.id)?.state.waitState, 'paused');

  // 冻结期间即使刷新跟进，也绝不允许向客户群发送消息！
  let publishCount = 0;
  const restore = setMessageFollowupDriversForTests({
    read: async () => ({
      source: { _id: 'vip-msg-1', rid: 'vip-room', msg: '反馈', ts: { $date: 1 }, u: { _id: 'c1', username: 'cust' } },
      root: { _id: 'vip-msg-1', rid: 'vip-room', msg: '反馈', ts: { $date: 1 }, u: { _id: 'c1', username: 'cust' } },
      replies: [],
      room: { _id: 'vip-room', t: 'p', name: 'vip-room' } as never,
    }),
    decide: async () => ({ kind: 'conclusion', text: '已修复', evidenceIds: ['vip-msg-1'] }),
    publish: async (_t, id, text) => {
      publishCount += 1;
      return { _id: id, rid: 'vip-room', tmid: 'vip-msg-1', msg: text, ts: { $date: 2 }, u: { _id: 'owner-1', username: 'alice' } };
    },
  });

  try {
    await refreshMessageFollowups();
    assert.equal(publishCount, 0, '冻结期间严禁对外投递');

    // 解冻后正常送达；再次尝试冻结时应返回真实送达回执！
    resumeDelegatedDelivery(key);
    await refreshMessageFollowups();
    assert.equal(publishCount, 1);

    const lateFreeze = await freezeDelegatedDelivery({
      key,
      reason: '先别发了',
      channel: 'dm',
    });
    assert.equal(lateFreeze.status, 'already_delivered');
    assert.match(lateFreeze.receipt.text, /已修复/);
  } finally {
    restore();
  }
});

test('私聊追问与离开后变化汇总：单条返回已确认事实与尚缺条件，多条消歧，离开摘要按待拍板/已交付/等待外部归类', async () => {
  const scope = setupAccount('owner-1', 'alice');
  const awayAt = Date.now() - 60_000;

  const notifyCard = await useWorkLedger.getState().createCard({
    title: '升级后收不到通知',
    goal: '验证桌面与移动端复测',
    stage: 'verifying',
    enroll: true,
    acceptance: ['桌面端复测通过', '移动端复测通过'],
    projectKey: 'RocketX',
  });
  const notifyRec: FollowupRecord = {
    accountScope: scope,
    rid: 'cust-room',
    sourceId: 'm-notify',
    rootId: 'm-notify',
    status: 'following',
    sourcePreview: '升级后收不到通知',
    updatedAt: Date.now(),
  };
  saveFollowup(notifyRec);
  await linkFollowupMessageToWorkCard(
    { _id: 'm-notify', rid: 'cust-room', msg: '升级后收不到通知' },
    notifyCard.id,
  );

  // 登记桌面端复测通过（移动端仍缺）
  const freshNotify = useWorkLedger.getState().cards.find((c) => c.id === notifyCard.id)!;
  await recordVerifiedClientRetestEvidence({
    workId: notifyCard.id,
    clientPlatform: 'desktop',
    releaseVersion: 'v0.55.1',
    checkName: '通知投递复测',
    outcome: 'passed',
    passedCount: 4,
    failedCount: 0,
    sourceKind: 'external_report',
    sourceRef: 'qa-desktop-1',
    sourceUrl: 'https://qa.corp/reports/desktop-1',
    requirementsVersion: freshNotify.state.requirementsVersion,
    contentVersion: freshNotify.state.contentVersion,
    criterionIds: ['桌面端复测通过'],
  });

  // 单条精准查询：「通知」-> 返回已确认桌面端事实 + 尚缺移动端复测
  const singleRes = resolveDelegationQuery('升级后通知怎么样了', scope);
  assert.equal(singleRes.kind, 'matched');
  assert.equal(singleRes.summary.cardId, notifyCard.id);
  assert.equal(singleRes.summary.verifiedFacts.length, 1);
  assert.deepEqual(singleRes.summary.missingCriteria, ['移动端复测通过']);

  // 再增加一条待拍板的群委托和一条已交付的群委托
  const decisionRec: FollowupRecord = {
    accountScope: scope,
    rid: 'release-room',
    sourceId: 'm-release',
    rootId: 'm-release',
    status: 'decision',
    sourcePreview: '周五发布窗口取舍',
    question: { id: 'q-rel', text: '先发桌面还是推迟？', deciderId: 'owner-1' },
    updatedAt: Date.now(),
  };
  const doneRec: FollowupRecord = {
    accountScope: scope,
    rid: 'support-room',
    sourceId: 'm-done',
    rootId: 'm-done',
    status: 'done',
    sourcePreview: '导出乱码排查',
    deliveredReceipt: {
      messageId: 'reply-done-1',
      rid: 'support-room',
      rootId: 'm-done',
      deliveredAt: Date.now(),
      text: '🤖 结论 · UTF-8 BOM 已修复并验证通过',
    },
    updatedAt: Date.now(),
  };
  saveFollowup(decisionRec);
  saveFollowup(doneRec);

  // 模糊查询「刚才那件事」命中多项 -> 返回带标题和来源的候选列表，由用户选一次
  const ambiguous = resolveDelegationQuery('刚才那件事怎么样了', scope);
  assert.equal(ambiguous.kind, 'disambiguate');
  assert.ok(ambiguous.candidates.length >= 2);
  assert.ok(ambiguous.candidates.every((c) => c.title && c.sourceLabel));

  // 「我离开后，有什么需要我？」严格分为三类：待拍板 / 已交付 / 等待外部
  const digest = buildChangesSinceAwayDigest(awayAt, scope);
  assert.equal(digest.needsDecision.length, 1);
  assert.equal(digest.needsDecision[0].origin.rid, 'release-room');
  assert.equal(digest.delivered.length, 1);
  assert.equal(digest.delivered[0].origin.rid, 'support-room');
  assert.equal(digest.waitingExternal.length, 1);
  assert.match(digest.waitingExternal[0].detail, /移动端复测通过/);
});

test('面板多选卡片交代与关注范围更新：仅引用所选卡片，暂停卡片移出活跃关注并按优先级与截止日排序', async () => {
  setupAccount('owner-1', 'alice');
  const cardP1 = await useWorkLedger.getState().createCard({
    title: '周五上线通知修复',
    stage: 'in_progress',
    priority: 1,
    projectKey: 'RocketX',
  });
  const cardPaused = await useWorkLedger.getState().createCard({
    title: '文档站点配色微调',
    stage: 'ready',
    priority: 3,
    projectKey: 'Docs',
  });
  await useWorkLedger.getState().pauseCardAutomation(cardPaused.id, '本周暂停');
  const cardP2 = await useWorkLedger.getState().createCard({
    title: '登录态续期回归测试',
    stage: 'ready',
    priority: 2,
    projectKey: 'RocketX',
  });

  const prompt = buildMultiCardDelegationPrompt(
    [
      {
        id: cardP1.id,
        title: cardP1.title,
        project: 'RocketX',
        stage: 'in_progress',
        priority: 1,
        waitState: 'none',
        due: '2026-12-04',
        missingCriteria: ['移动端复测通过'],
      },
      {
        id: cardP2.id,
        title: cardP2.title,
        project: 'RocketX',
        stage: 'ready',
        priority: 2,
        waitState: 'none',
      },
    ],
    '这周只盯会影响周五上线的变化',
  );
  assert.match(prompt, /周五上线通知修复/);
  assert.match(prompt, /登录态续期回归测试/);
  assert.match(prompt, /这周只盯会影响周五上线的变化/);
  assert.doesNotMatch(prompt, /文档站点配色微调/);

  const activeFocus = filterActiveWatchFocusCards(useWorkLedger.getState().cards);
  assert.deepEqual(
    activeFocus.map((c) => c.id),
    [cardP1.id, cardP2.id],
    '暂停卡片自动移出活跃关注范围，其余按优先级排序',
  );
});

test('从一次纠正到可试用工作方法再到授权例行：只改这次不影响下次、跨项目拒绝、复用不复制旧证据、可暂停和撤回', async () => {
  const scope = setupAccount('owner-1', 'alice');
  const completedCard = await useWorkLedger.getState().createCard({
    title: '升级反馈排查',
    goal: '核实升级后通知表现并回原群',
    stage: 'verifying',
    visibility: 'room_shared',
    rid: 'release-feedback-room',
    enroll: true,
    acceptance: ['桌面端复测通过'],
    projectKey: 'RocketX',
  });
  const reqVer = completedCard.state.requirementsVersion;
  const contentVer = completedCard.state.contentVersion;
  await recordVerifiedClientRetestEvidence({
    workId: completedCard.id,
    clientPlatform: 'desktop',
    releaseVersion: 'v0.55.1',
    checkName: '通知投递复测',
    outcome: 'passed',
    passedCount: 4,
    failedCount: 0,
    sourceKind: 'external_report',
    sourceRef: 'qa-v0551',
    sourceUrl: 'https://qa.corp/reports/v0551',
    requirementsVersion: reqVer,
    contentVersion: contentVer,
    criterionIds: ['桌面端复测通过'],
  });
  await useWorkLedger.getState().updateCard(completedCard.id, {
    stage: 'done',
    expectedRequirementsVersion: reqVer,
    expectedContentVersion: contentVer,
  });

  const doneCard = useWorkLedger.getState().cards.find((c) => c.id === completedCard.id)!;
  const proposal = proposeWorkMethodFromCorrection({
    card: doneCard,
    evidences: useWorkLedger.getState().evidences,
    correctionNote: '先看桌面端复测，再回原话题',
  });
  assert.match(proposal.summarySentence, /先看桌面端复测/);
  assert.equal(proposal.projectKey, 'RocketX');
  assert.equal(proposal.roomId, 'release-feedback-room');

  // 1) 「只改这次」-> 不持久化任何长期做法
  const onceChoice = applyWorkMethodChoice({
    scope: 'once',
    workId: doneCard.id,
    draft: proposal.draft,
  });
  assert.equal(onceChoice.persisted, false);
  assert.equal(useRoutines.getState().routines.length, 0);

  // 2) 「下次试用」-> 保存为默认关闭的 trial 方法
  const trialChoice = applyWorkMethodChoice({
    scope: 'trial',
    workId: doneCard.id,
    draft: proposal.draft,
  });
  assert.equal(trialChoice.persisted, true);
  assert.equal(trialChoice.routine.enabled, false);
  assert.equal(trialChoice.routine.workTemplate?.lifecycleState, 'trial');

  // 负例：未手动试用一次前，拒绝直接授权为自动触发例行！
  assert.throws(
    () =>
      authorizeWorkMethodAsRoutine(trialChoice.routine.id, {
        trigger: { kind: 'event', eventType: 'work_card_blocked' },
      }),
    /先手动复用并验证一次/,
  );

  // 负例：严禁跨项目套用！
  await assert.rejects(
    createWorkFromSavedMethod(trialChoice.routine.id, '其他项目升级反馈', '新版本 v2.0', {
      projectKey: 'OtherProject',
    }),
    /项目|project/iu,
  );

  // 3) 同项目第二次手动试用 -> 产生全新工作卡且绝不复制旧版本证据！
  const nextCard = await createWorkFromSavedMethod(
    trialChoice.routine.id,
    'v0.56.0 升级反馈排查',
    '针对 v0.56.0 重新取证',
    { projectKey: 'RocketX', roomId: 'release-feedback-room' },
  );
  assert.notEqual(nextCard.id, doneCard.id);
  assert.equal(
    useWorkLedger.getState().evidences.filter((e) => e.todoId === nextCard.id).length,
    0,
    '复用工作方法必须在新版本重新取证，绝不复制旧证据',
  );
  const trigger = { kind: 'event', eventType: 'work_card_blocked' } as const;
  assert.throws(() => authorizeWorkMethodAsRoutine(trialChoice.routine.id, { trigger }), /先手动复用并验证一次/);
  await assert.rejects(createWorkFromSavedMethod(trialChoice.routine.id, '未指定群', '新反馈', { projectKey: 'RocketX' }), /原适用群/);
  await recordVerifiedClientRetestEvidence({
    workId: nextCard.id, clientPlatform: 'desktop', releaseVersion: 'v0.56.0',
    checkName: '通知投递复测', outcome: 'passed', passedCount: 4, failedCount: 0,
    sourceKind: 'external_report', sourceRef: 'qa-v0560', sourceUrl: 'https://qa.corp/reports/v0560',
    requirementsVersion: nextCard.state.requirementsVersion, contentVersion: nextCard.state.contentVersion,
    criterionIds: ['桌面端复测通过'],
  });
  await useWorkLedger.getState().updateCard(nextCard.id, { stage: 'done' });

  // 负例：偏好/例行授权严禁扩大允许动作范围（例如擅自加入 merge_pr）！
  assert.throws(
    () =>
      authorizeWorkMethodAsRoutine(trialChoice.routine.id, {
        trigger: { kind: 'event', eventType: 'work_card_blocked' },
        allowedActions: ['read_connected_sources', 'merge_pr'],
      }),
    /不能超出该方法原有允许动作范围/,
  );

  // 4) 手动试用一次后显式授权为例行 -> 启用成功；之后支持暂停和永久撤回
  const authorized = authorizeWorkMethodAsRoutine(trialChoice.routine.id, {
    trigger: { kind: 'event', eventType: 'work_card_blocked' },
  });
  assert.equal(authorized.enabled, true);
  assert.equal(authorized.workTemplate?.lifecycleState, 'authorized_routine');
  const laterCard = await useWorkLedger.getState().createCard({
    title: '再查一次升级反馈', goal: '跟进新版本反馈', acceptance: ['桌面端复测通过'],
    projectKey: 'RocketX', rid: 'release-feedback-room', enroll: true,
  });
  const lookup = () => authorizedFollowupMethod(laterCard, 'D:/RocketX');
  assert.match(lookup()?.steps ?? '', /先看桌面端复测/);
  assert.equal(lookup()?.id, authorized.id);
  assert.equal(authorizedFollowupMethod({ ...laterCard, rid: 'other' }, 'D:/RocketX'), null);
  assert.equal(authorizedFollowupMethod({ ...laterCard, state: { ...laterCard.state, boundaries: ['只读调查'] } }, 'D:/RocketX'), null);
  const narrowed = { ...authorized, id: 'second-approved-method', workspaceRoot: 'D:/RocketX' };
  useRoutines.getState().addRoutine(narrowed);
  assert.equal(lookup(), null, '两种已授权方法都适用时不能猜选');
  assert.equal(authorizedFollowupMethod(laterCard, 'D:/another')?.id, authorized.id);
  useRoutines.getState().removeRoutine(narrowed.id);
  useRoutines.getState().hydrate();
  assert.equal(lookup()?.id, authorized.id, '重启后可使用经试跑验收并授权的方法');
  await useWorkLedger.getState().updateCard(nextCard.id, { rework: true });
  assert.equal(lookup(), null, '试跑成果发生变化后，旧证据不能继续支持自动复用');

  const paused = pauseWorkMethodRoutine(authorized.id);
  assert.equal(paused.enabled, false);
  assert.equal(paused.workTemplate?.lifecycleState, 'paused');
  assert.equal(lookup(), null);

  const revoked = revokeWorkMethodRoutine(authorized.id);
  assert.equal(revoked.enabled, false);
  assert.equal(revoked.workTemplate?.lifecycleState, 'revoked');

  // 撤回后不能再被复用或重新启用
  await assert.rejects(
    createWorkFromSavedMethod(revoked.id, 'v0.57.0 反馈', '输入', { projectKey: 'RocketX' }),
    /已暂停或撤回/,
  );
  assert.throws(
    () =>
      authorizeWorkMethodAsRoutine(revoked.id, {
        trigger: { kind: 'event', eventType: 'work_card_blocked' },
      }),
    /已撤回/,
  );
  assert.ok(scope);
});

test('UI 辅助体验：待决问题快捷选项提取与已静默项目一键撤回恢复', async () => {
  const scope = setupAccount('owner-1', 'alice');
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

  assert.deepEqual(extractDecisionQuickOptions('本次先验桌面端还是移动端？'), ['桌面端', '移动端']);
  assert.deepEqual(extractDecisionQuickOptions('请选择「先验桌面端」或「先验移动端」'), [
    '先验桌面端',
    '先验移动端',
  ]);
  assert.deepEqual(extractDecisionQuickOptions('为什么升级后会失败？'), []);

  const muted = await useButlerMemory.getState().upsertMemory({
    accountScope: scope,
    category: 'preference',
    title: '分拣降噪偏好：LegacyReport',
    content: '已连续忽略 3 项',
    tags: [MUTED_TRIAGE_SCOPE_TAG, 'scope:legacyreport'],
    sourceKind: 'assistant_review',
    confidence: 0.9,
    enabled: true,
  });
  const rulesBefore = listMutedTriageScopeRules(scope);
  assert.equal(rulesBefore.length, 1);
  assert.equal(rulesBefore[0].displayScope, 'LegacyReport');

  const ok = await unmuteTriageScopeMemory(muted.id, scope);
  assert.equal(ok, true);
  assert.equal(listMutedTriageScopeRules(scope).length, 0);
});
