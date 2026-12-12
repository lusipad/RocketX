import assert from 'node:assert/strict';
import test from 'node:test';
import { runBotLookAround, setBotLookAroundDriversForTests, resetBotLookAroundRuntimeForTests } from '../../apps/web/src/agent/botLookAroundRuntime';
import { drainReadyVetoActions, pollAndDispatchBotWakeups, scheduleVetoedBotAction, setBotOrchestrationDriversForTests,
  resetBotOrchestrationDriversForTests, resetBotWakeupRuntimeState } from '../../apps/web/src/agent/botOrchestrationRuntime';
import { getLocalePreference, setLocalePreference } from '../../apps/web/src/i18n';
import { createDefaultLocalButlerBot } from '../../apps/web/src/lib/botProfiles';
import type { AttentionItem } from '../../apps/web/src/lib/agentAttention';
import type { MailboxMessageRecord } from '../../apps/web/src/lib/dispatchMailbox';
import type { RemoteWorkItemCandidate } from '../../apps/web/src/lib/workRemoteRadar';
import { useAuth } from '../../apps/web/src/stores/auth';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { useBotLookAround } from '../../apps/web/src/stores/botLookAround';
import { useBotTrust } from '../../apps/web/src/stores/botTrust';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';
import { useWorkPanelView } from '../../apps/web/src/stores/workPanelView';
import { useChat } from '../../apps/web/src/stores/chat';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';

async function capture(locale: 'zh-CN' | 'en-US') {
  const scope = 'local-user@local';
  const root = 'D:/fixtures/chatdemo';
  const now = Date.now();
  const isZh = locale === 'zh-CN';
  const oldLocale = getLocalePreference();
  const ls = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const notices = Object.getOwnPropertyDescriptor(globalThis, 'Notification');
  const memory = new Map<string, string>();
  const signals: AttentionItem[] = [];
  const notifications: string[] = [];
  const inbox: MailboxMessageRecord[] = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => memory.get(key) ?? null, removeItem: (key: string) => memory.delete(key),
    setItem: (key: string, value: string) => memory.set(key, value),
  } });
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value: class {
    static permission = 'granted';
    constructor(title: string, data: { body: string }) { notifications.push(title + ' · ' + data.body); }
  } });
  try {
    setLocalePreference(locale);
    const bot = { ...createDefaultLocalButlerBot(scope), linkedWorkspaces: [root], name: isZh ? '小土豆' : 'Potato' };
    useBotProfiles.setState({ accountScope: scope, bots: [bot], activeBotId: bot.id, homeByBotId: {} });
    useAuth.setState({ user: null, localMode: true });
    useBotTrust.getState().resetForScope(scope);
    useBotLookAround.getState().resetForScope(scope);
    useBotLookAround.getState().hydrate(scope);
    useBotLookAround.getState().updateSetting(scope, bot.id, { autoVetoEnabled: false });
    useWorkLedger.setState({ cards: [], sessions: [], evidences: [], links: [], actions: [], hydrated: true });
    useWorkPanelView.setState({ gitBriefs: { [root]: {
      workspaceRoot: root, branch: 'fix/reconnect', dirtyCount: 2, ahead: 1, behind: 0, headSha: 'abc12345', isWorktree: true,
    } as never } });
    useAcpAgents.setState({ sessions: { review: {
      sessionKey: 'acp:session-review', agentName: 'Claude', status: 'waiting_approval', title: isZh ? '恢复通知' : 'Restore alerts',
      pendingPermissions: [{ toolCall: { title: isZh ? '读取测试报告' : 'Read test report' } }], updatedAt: now,
    } as never } });
    useChat.setState({
      subscriptions: { release: { rid: 'release', name: isZh ? '发版群' : 'release', userMentions: 2, open: true } as never },
      rooms: { release: { _id: 'release', lastMessage: { _id: 'm1', msg: isZh ? '包什么时候到？' : 'When is it due?' } } as never },
    });
    const items: RemoteWorkItemCandidate[] = (['review_needed', 'overdue', 'changes_requested'] as const).map((anomaly, i) => ({
      key: 'id-' + i, externalId: 'org/repo#' + i, displayRef: '#' + (i + 1), provider: 'github',
      owner: 'org', repoName: 'chatdemo', projectOrRepo: 'org/chatdemo', updatedAt: now, number: i + 1,
      title: isZh ? '恢复通知' : 'Restore alerts', kind: i === 1 ? 'issue' : 'pr', severity: 'high', state: 'open',
      relation: i === 0 ? 'review_requested' : i === 1 ? 'assigned' : 'mine', anomaly, isClosed: false, isMerged: false,
      isDraft: false, headSha: 'abc12345', branch: null, targetBranch: null, failedCheckNames: [], dueDate: '2026-12-09',
      reviewerNotice: null, workspaceRoot: root, linkedCardId: null, webUrl: 'https://example.invalid/repo/' + i,
    }));
    setBotLookAroundDriversForTests({
      isDesktop: () => false, getQuietHours: () => null, isWindowFocused: () => false, now: () => now,
      readRemoteRadar: () => ({ githubConnected: true, githubViewerLogin: 'tester', githubRepoCount: 1, items,
        untrackedItems: items, adoConnected: false, adoError: null, cardPulses: {}, actionableCount: items.length, fetchedAt: now }),
      runCodexAutomation: async () => ({ text: 'NOOP' }),
      notify: async ({ title, body }) => { notifications.push(title + ' · ' + body); return true; },
    });
    const run = await runBotLookAround({ accountScope: scope, botId: bot.id, trigger: 'schedule', nowMs: now });
    setBotOrchestrationDriversForTests({
      isDesktop: () => true, now: () => now, surfaceAttention: (item) => signals.push(item),
      listMailboxMessages: async () => inbox,
      sendMailboxMessage: async (input) => {
        const message: MailboxMessageRecord = {
          ...input, id: 'private-mailbox-id', threadId: 'private-thread', status: 'pending', createdAt: now,
          updatedAt: now, incarnation: null, paneKey: null, sessionId: null, replyToId: null,
        };
        inbox.push(message);
        return message;
      },
    });
    const queued = await scheduleVetoedBotAction({
      accountScope: scope, botId: bot.id, title: isZh ? '答复客户' : 'Reply to customer',
      kind: 'external_reply', summary: isZh ? '告知验收时间' : 'Confirm the date', payloadJson: '{}', delaySeconds: 900,
    });
    await useBotTrust.getState().approveVetoNow(scope, queued.id);
    const result = await drainReadyVetoActions(scope);
    await pollAndDispatchBotWakeups(scope);
    const suggestions = useBotLookAround.getState().suggestions.map((s) => [s.title, s.why].join(' · '));
    return { suggestions, summary: run.summaryLine, notifications, messages: signals.map((s) => s.title + ' · ' + s.summary), inbox, result };
  } finally {
    resetBotLookAroundRuntimeForTests();
    resetBotOrchestrationDriversForTests();
    resetBotWakeupRuntimeState();
    setLocalePreference(oldLocale);
    if (notices) Object.defineProperty(globalThis, 'Notification', notices);
    else Reflect.deleteProperty(globalThis, 'Notification');
    if (ls) Object.defineProperty(globalThis, 'localStorage', ls);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

for (const locale of ['zh-CN', 'en-US'] as const) {
  test(locale + ' 实际巡检、授权、倒计时与外发回执直接说明下一步，内部指令不进入通知', async () => {
    const { inbox, result, suggestions, notifications, messages, summary } = await capture(locale);
    assert.equal(result.executedCount, 1);
    assert.equal(suggestions.length, 6);
    assert.equal(messages.length, 3);
    assert.equal(notifications.length, 2);
    const envelope = JSON.parse(inbox[0].bodyJson);
    assert.equal(envelope.actionKind, 'external_reply');
    assert.match(envelope.securityFence, /UNTRUSTED_VETO_EXECUTION_ENVELOPE/);
    assert.match(envelope.summary, /Veto Window Approved/);
    const text = [...suggestions, ...messages, ...notifications, summary].join('\n');
    assert.doesNotMatch(text, /auto-veto|Veto Window|Veto Approved|private-mailbox-id|external_reply|ACP|abc1234|worktree|工作树|suggestion\(s\)|#undefined/i);
    if (locale === 'zh-CN') {
      assert.match(text, /发版群.*2 条.*提到你/);
      assert.match(text, /包什么时候到？/);
      assert.match(text, /读取测试报告/);
      assert.match(text, /2 个文件.*未提交.*1 次提交.*未推送/);
      assert.match(text, /2026-12-09.*到期/);
      assert.match(text, /请你审查|等你审查/);
      assert.match(text, /提出了修改意见/);
      assert.match(messages[0], /自动.*取消/);
      assert.match(messages[1], /还未确认.*发出/);
      assert.match(notifications[1], /答复客户.*还未确认.*发出/);
      assert.match(summary!, /6 条建议/);
    } else {
      assert.match(text, /2 unread mentions/);
      assert.match(text, /Read test report/);
      assert.match(text, /2 uncommitted files.*1 unpushed commit/);
      assert.match(messages[0], /automatically.*cancel/i);
      assert.match(notifications[1], /Reply to customer.*not confirmed/i);
      assert.match(summary!, /6 suggestions/);
      assert.doesNotMatch(text, /[\u4e00-\u9fff]/u);
    }
  });
}
