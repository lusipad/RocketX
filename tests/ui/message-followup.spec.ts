import { expect, test, type Page } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

const rid = 'room-general';
const rootId = 'general-release';
const owner = { _id: 'user-me', username: 'tester', name: 'Test User' };
const author = { _id: 'user-alice', username: 'alice', name: 'Alice' };
const question = '已找到两个交付范围，请你决定先验收哪个客户端？';
const answer = '先验收桌面端。';
const conclusion = '桌面端已按指定范围验收通过。';

type Reply = { _id: string; rid: string; tmid: string; msg: string; ts: string; u: typeof owner };
type DecisionInput = {
  source: { _id: string; msg: string };
  messages: Pick<Reply, '_id' | 'msg' | 'u'>[];
  previousQuestion?: string;
  ownerReplyIds?: string[];
  workEvidence?: { id: string; url: string; passed: boolean; verifiedAt: number }[];
};
type Decision = { kind: 'conclusion' | 'decision'; text: string; evidenceIds: string[] } | { kind: 'wait' };

function sourceRow(page: Page) {
  return page.locator(`[data-message-id="${rootId}"]`).first();
}

async function delegate(page: Page, messageId = rootId) {
  await page.locator(`[data-message-id="${messageId}"]`).last().click({ button: 'right' });
  await page.getByText('交给管家跟进并回复', { exact: true }).click();
}

async function attachModel(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const [{ setMessageFollowupDriversForTests }, { activateAiRuntimeProvider }, { useUI }] = await Promise.all([
      load('/src/agent/messageFollowup.ts'), load('/src/lib/runtimeMode.ts'), load('/src/stores/ui.ts'),
    ]);
    activateAiRuntimeProvider('pi');
    useUI.setState({ aiRuntimeProvider: 'pi' });
    setMessageFollowupDriversForTests({ decide: (input: DecisionInput) =>
      (window as typeof window & { followupTestDecision: (value: DecisionInput) => Promise<unknown> }).followupTestDecision(input) });
  });
}

async function arrange(page: Page, options: {
  loseDeliveryResponse?: boolean;
  holdConclusionEcho?: boolean;
  backdateSelection?: string;
  sourceText?: string;
  decide?: (input: DecisionInput) => Promise<Decision>;
} = {}) {
  const mock = await bootAuthenticated(page);
  const replies: Reply[] = [];
  const sends: Reply[] = [];
  const calls: DecisionInput[] = [];
  const source = options.sourceText && { _id: rootId, rid, msg: options.sourceText, ts: new Date().toISOString(), u: author };
  if (source) {
    await page.route('**/api/v1/channels.history?*', route => route.fulfill({ json: { messages: [source] } }));
  }
  await page.route('**/api/v1/chat.getThreadMessages?*', (route) => {
    const root = new URL(route.request().url()).searchParams.get('tmid');
    const messages = replies.filter(reply => reply.tmid === root).sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    return route.fulfill({ json: { messages } });
  });
  await page.route('**/api/v1/chat.getMessage?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get('msgId');
    const message = source && source._id === id ? source : replies.find((reply) => reply._id === id);
    return message ? route.fulfill({ json: { message } }) : route.fallback();
  });
  await page.route('**/api/v1/chat.sendMessage', async (route) => {
    const { message } = route.request().postDataJSON();
    const reply: Reply = { ...message, u: owner, ts: new Date().toISOString() };
    if (reply.msg === options.backdateSelection) {
      reply.ts = new Date(Date.parse(sends[0].ts) - 1146).toISOString();
    }
    sends.push(reply);
    replies.push(reply);
    if (options.loseDeliveryResponse && reply.msg.includes(conclusion)) {
      await route.abort('connectionreset');
    } else {
      await route.fulfill({ json: { message: reply } });
    }
    if (!options.holdConclusionEcho || !reply.msg.includes('🤖 管家跟进结论')) {
      mock.publish('stream-room-messages', rid, [reply]);
    }
  });
  await page.exposeFunction('followupTestDecision', (input: DecisionInput) => {
    calls.push(input);
    if (options.decide) return options.decide(input);
    const verification = input.messages.find((reply) => reply._id === 'desktop-verified');
    const choice = input.messages.find((reply) => reply.msg === answer && reply.u._id === owner._id);
    if (choice && verification) {
      return { kind: 'conclusion', text: conclusion, evidenceIds: [choice._id, verification._id] };
    }
    if (!choice && input.messages.some((reply) => reply._id === 'scope-choice')) {
      return { kind: 'decision', text: question, evidenceIds: ['scope-choice'] };
    }
    return { kind: 'wait' };
  });
  await attachModel(page);
  await page.getByText('General', { exact: true }).first().click();
  await expect(sourceRow(page)).toContainText(options.sourceText ?? 'Release checklist ready');
  const receive = (id: string, text: string, sender = author, broadcast = true) => {
    const reply = { _id: id, rid, tmid: rootId, msg: text, ts: new Date().toISOString(), u: sender };
    replies.push(reply);
    if (broadcast) expect(mock.publish('stream-room-messages', rid, [reply])).toBe(true);
  };
  return { receive, sends, calls, publish: mock.publish, pageErrors: mock.pageErrors };
}

test('群消息一键交接后保留原群草稿，普通进展和重复交接都不打扰群聊', async ({ page }) => {
  const { receive, calls, sends, pageErrors } = await arrange(page);
  const composer = page.getByPlaceholder(/输入消息/);
  await composer.fill('还没发出的群聊草稿');
  await delegate(page);
  await expect.poll(() => calls.some((input) => input.source._id === rootId)).toBe(true);
  await expect(sourceRow(page)).toContainText('管家跟进中');
  await delegate(page);
  receive('in-progress', '正在跑测试，有结果会回到此话题。');
  await expect.poll(() => calls.some((input) => input.messages.some((m) => m._id === 'in-progress'))).toBe(true);
  await expect(composer).toHaveValue('还没发出的群聊草稿');
  await expect(sourceRow(page)).toContainText('管家跟进中');
  expect(sends).toEqual([]);
  expect(pageErrors).toEqual([]);
});

async function arrangeScopeChoice(page: Page) {
  const sourceText = '本轮只能先验收一端。桌面端 4 项通过、0 项失败，移动端 3 项通过、1 项失败。请委托人选一端。';
  const selection = '先验桌面端';
  const result = '桌面端 4 项通过、0 项失败';
  const chat = await arrange(page, {
    sourceText,
    holdConclusionEcho: true,
    backdateSelection: selection,
    decide: async ({ source, messages, previousQuestion, ownerReplyIds }) => {
      const reply = messages.find(m => m.u._id === owner._id && m.msg === selection);
      if (previousQuestion === question && reply) {
        if (ownerReplyIds?.includes(reply._id) && source.msg.includes(result)) {
          return { kind: 'conclusion', text: result, evidenceIds: [source._id] };
        }
        return { kind: 'decision', text: '先验收桌面端的结果', evidenceIds: [reply._id] };
      }
      return { kind: 'decision', text: question, evidenceIds: [source._id] };
    },
  });
  return { ...chat, selection, result };
}

test('委托人只回一次「先验桌面端」就收到引用原消息测试数据的结论，刷新不会重发', async ({ page }) => {
  const { receive, sends, calls, publish, pageErrors, selection, result } = await arrangeScopeChoice(page);
  receive('previous-owner-comment', '等两端数据齐了再选。', owner);
  await delegate(page);
  await expect.poll(() => sends.filter((m) => m.msg.includes(question)).length).toBe(1);
  expect(calls[0].messages.some(m => m._id === 'previous-owner-comment')).toBe(true);
  await expect(sourceRow(page)).toContainText('管家等你决定');
  const askedAt = calls.length;
  receive('teammate-vote', selection);
  await page.evaluate(async () => {
    const path = '/src/agent/messageFollowup.ts';
    await (await import(/* @vite-ignore */ path)).refreshMessageFollowups();
  });
  await expect(sourceRow(page)).toContainText('管家等你决定');
  expect(calls).toHaveLength(askedAt);
  await sourceRow(page).getByText('管家等你决定').click();
  const threadComposer = page.getByPlaceholder(/回复话题/);
  const mounted = await threadComposer.evaluateHandle(async field => {
    const path = '/src/stores/chat.ts';
    const { useChat } = await import(/* @vite-ignore */ path);
    const openThread = useChat.getState().openThread;
    let reopens = 0;
    useChat.setState({ openThread: (mid: string) => { reopens++; return openThread(mid); } });
    return { field, panel: field.closest('aside'), reopens: () => reopens };
  });
  await threadComposer.fill(selection);
  await threadComposer.press('Enter');
  await expect.poll(() => sends[1]?.msg).toBe(selection);
  expect(Date.parse(sends[0].ts) - Date.parse(sends[1].ts)).toBe(1146);
  await expect.poll(() => calls.length).toBeGreaterThan(askedAt);
  expect(calls.at(-1)?.ownerReplyIds).toEqual([sends[1]._id]);
  await expect(sourceRow(page)).toContainText('管家已回复');
  expect(sends.map((m) => [m.rid, m.tmid])).toEqual([[rid, rootId], [rid, rootId], [rid, rootId]]);
  expect(sends.filter((m) => m.msg.includes(question))).toHaveLength(1);
  expect(sends[2].msg).toContain(result);
  expect([...sends[2].msg.matchAll(/\?msg=([^)]+)\)/g)].map(match => match[1])).toEqual([rootId]);
  const finalRow = page.locator('aside').filter({ has: threadComposer }).locator(`[data-message-id="${sends[2]._id}"]`);
  await expect(finalRow).toContainText(result);
  expect(publish('stream-room-messages', rid, [{ ...sends[2], reactions: { ':eyes:': { usernames: ['alice'] } } }])).toBe(true);
  await expect(finalRow.getByTitle('alice', { exact: true })).toBeVisible();
  await expect(finalRow).toHaveCount(1);
  expect(await mounted.evaluate(({ field, panel, reopens }) => ({
    samePanel: panel?.isConnected && panel === field.closest('aside'), sameComposer: field.isConnected, reopens: reopens(),
  }))).toEqual({ samePanel: true, sameComposer: true, reopens: 0 });
  await page.reload();
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).waitFor();
  await attachModel(page);
  await page.getByText('General', { exact: true }).first().click();
  await expect(sourceRow(page)).toContainText('管家已回复');
  await delegate(page);
  await expect(page.getByText('管家已在本话题回复结论', { exact: true })).toBeVisible();
  await expect(sourceRow(page)).toContainText('管家已回复');
  expect(sends).toHaveLength(3);
  expect(pageErrors).toEqual([]);
});

test('旧跟进记录升级后，单条时间早于提问的实际答复仍能在原话题交付', async ({ page }) => {
  const { sends, calls, selection, result } = await arrangeScopeChoice(page);
  await delegate(page);
  await expect(sourceRow(page)).toContainText('管家等你决定');
  await page.evaluate(async id => {
    const path = '/src/agent/messageFollowupRecords.ts';
    const { followupRecords, recordKey } = await import(/* @vite-ignore */ path);
    const key = recordKey(followupRecords().find((r: { sourceId: string }) => r.sourceId === id));
    const saved = JSON.parse(localStorage.getItem(key)!);
    if (!Array.isArray(saved.question.priorOwnerReplyIds)) throw new Error('缺少旧格式迁移所需的已发送问题');
    delete saved.question.priorOwnerReplyIds;
    localStorage.setItem(key, JSON.stringify(saved));
  }, rootId);
  await page.reload();
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).waitFor();
  await attachModel(page);
  await page.getByText('General', { exact: true }).first().click();
  await sourceRow(page).getByText('管家等你决定').click();
  const composer = page.getByPlaceholder(/回复话题/);
  await composer.fill(selection);
  await composer.press('Enter');
  await expect(sourceRow(page)).toContainText('管家已回复');
  expect(sends).toHaveLength(3);
  expect(Date.parse(sends[0].ts) - Date.parse(sends[1].ts)).toBe(1146);
  expect(calls.at(-1)?.ownerReplyIds).toEqual([sends[1]._id]);
  await expect(page.locator('aside').filter({ has: composer }).locator(`[data-message-id="${sends[2]._id}"]`)).toContainText(result);
});

test('交接话题中的一条回复会引用该回复，发送回执丢失也只交付一次', async ({ page }) => {
  const { receive, sends, pageErrors } = await arrange(page, { loseDeliveryResponse: true, holdConclusionEcho: true });
  receive('scope-confirmed', answer, owner);
  receive('desktop-verified', '桌面端验收用例已全部通过。');
  receive('nested-request', '请核对刚才的桌面端验收结果。');
  await sourceRow(page).hover();
  await sourceRow(page).getByTitle('在话题中回复').click();
  const replyRow = page.locator('[data-message-id="nested-request"]').last();
  await expect(replyRow).toBeVisible();
  await delegate(page, 'nested-request');
  await expect(replyRow).toContainText('管家已回复');
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({ rid, tmid: rootId });
  expect(sends[0].msg).toContain('nested-request');
  expect(sends[0].msg).toContain(conclusion);
  await expect(page.locator('aside').filter({ has: page.getByPlaceholder(/回复话题/) })
    .locator(`[data-message-id="${sends[0]._id}"]`)).toContainText(conclusion);
  expect(pageErrors).toEqual([]);
});

test('刷新后仍在后台跟进，重连会补读离线期间的回复并在原话题交付', async ({ page, context }) => {
  const { receive, sends, calls, pageErrors } = await arrange(page);
  await delegate(page);
  await expect.poll(() => calls.length).toBeGreaterThan(0);
  await page.reload();
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).waitFor();
  await attachModel(page);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await context.setOffline(true);
  receive('scope-confirmed', answer, owner, false);
  receive('desktop-verified', '桌面端回归和验收均已通过。', author, false);
  await context.setOffline(false);
  await expect.poll(() => sends.map((m) => [m.rid, m.tmid, m.msg.includes(conclusion)]))
    .toEqual([[rid, rootId, true]]);
  await expect(page.getByPlaceholder(/回复话题/)).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('模型执行期间出现新证据会丢弃已过时的结论，自动重新核对再回原话题', async ({ page }) => {
  let finishFirstPass!: () => void;
  const oldPass = new Promise<void>((resolve) => { finishFirstPass = resolve; });
  const corrected = '以复核结果为准，桌面端尚有一个用例失败。';
  const { receive, sends, calls, pageErrors } = await arrange(page, {
    decide: async (input) => {
      if (input.messages.some((m) => m._id === 'corrected-result')) {
        return { kind: 'conclusion', text: corrected, evidenceIds: ['corrected-result'] };
      }
      await oldPass;
      return { kind: 'conclusion', text: conclusion, evidenceIds: [rootId] };
    },
  });
  await delegate(page);
  await expect.poll(() => calls.length).toBe(1);
  receive('corrected-result', '更正，复核时有一个桌面端用例失败了。');
  finishFirstPass();
  await expect.poll(() => sends.map((m) => [m.rid, m.tmid, m.msg.includes(corrected)]))
    .toEqual([[rid, rootId, true]]);
  expect(sends[0].msg).not.toContain(conclusion);
  expect(sends[0].msg).toContain('corrected-result');
  expect(pageErrors).toEqual([]);
});

test('管家缺少模型配置时从原消息进入 AI 设置，返回群聊后自动接续并只交付一次', async ({ page }) => {
  let configured = false;
  const { calls, sends, pageErrors } = await arrange(page, {
    decide: async (input) => {
      if (!configured) throw new Error('FOLLOWUP_MODEL_CONFIG: no configured model');
      return { kind: 'conclusion', text: '发布检查清单已准备好。', evidenceIds: [input.source._id] };
    },
  });
  await delegate(page);
  const setup = sourceRow(page).getByRole('button', { name: '管家等待配置 AI' });
  await expect(setup).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(sends).toEqual([]);
  await setup.click();
  await expect(page.getByRole('heading', { name: 'AI', exact: true })).toBeVisible();
  expect(sends).toEqual([]);
  configured = true;
  await page.getByRole('navigation', { name: 'RocketX 主导航' })
    .getByRole('button', { name: /^消息(?: \d+)?$/ }).click();
  await expect(sourceRow(page)).toContainText('管家已回复');
  expect(calls.map(({ source }) => source._id)).toEqual([rootId, rootId]);
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({ rid, tmid: rootId, msg: expect.stringContaining('发布检查清单已准备好。') });
  expect(pageErrors).toEqual([]);
});

test('话题沉默期间由绑定原消息的共享 CI 验证唤醒，私有卡证据不会进入模型或群聊', async ({ page }) => {
  const adoBase = 'https://ado.test/collection';
  const project = 'RocketX';
  const publicBuild = `${adoBase}/${project}/_build/results?buildId=48`;
  const privateBuild = `${adoBase}/${project}/_build/results?buildId=49`;
  await page.route('https://ado.test/**', (route) => route.abort());
  const { sends, calls, pageErrors } = await arrange(page, {
    decide: async ({ workEvidence }) => {
      const result = workEvidence?.find((item) => item.url === publicBuild && item.passed);
      return result
        ? { kind: 'conclusion', text: '本次发布的 CI 构建已通过。', evidenceIds: [result.id] }
        : { kind: 'wait' };
    },
  });
  async function addBuild(visibility: 'room_shared' | 'private', url: string) {
    await page.evaluate(async ({ rid, rootId, visibility, url, adoBase, project }) => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const [{ useWorkLedger }, { getServerBase }, { useAuth }, { saveWorkbenchConfig }] = await Promise.all([
        load('/src/stores/workLedger.ts'), load('/src/lib/client.ts'), load('/src/stores/auth.ts'), load('/src/lib/ado.ts'),
      ]);
      const account = 'tester';
      saveWorkbenchConfig({ adoBase, account, auth: 'none' });
      const ledger = useWorkLedger.getState();
      const card = await ledger.createCard({
        source: 'message', rid, mid: rootId, visibility, adoProject: project,
        title: '检查发布构建', goal: '核对本次发布的 CI 结果', acceptance: ['CI 通过'],
      });
      const version = {
        requirementsVersion: card.state.requirementsVersion ?? 0, contentVersion: card.state.contentVersion ?? 0,
      };
      const headSha = 'a'.repeat(40);
      const buildId = Number(new URL(url).searchParams.get('buildId'));
      const receipt = {
        source: 'ado_build_api', server: getServerBase(), actorId: useAuth.getState().user._id, adoBase, account, project,
        buildId, definitionId: 7, definition: '发布验证', buildNumber: String(buildId), sourceVersion: headSha,
        sourceBranch: 'refs/heads/main', status: 'completed', result: 'succeeded', observedAt: Date.now(), ...version,
      };
      await ledger.addEvidence({
        todoId: card.id, kind: 'ci_build', title: '构建结果', webUrl: url, passed: true,
        sessionId: null, workspaceRoot: null, headSha, summary: `CI 构建成功\n${JSON.stringify(receipt)}`,
        criterionIds: card.state.acceptance, ...version,
      });
    }, { rid, rootId, visibility, url, adoBase, project });
  }
  await addBuild('private', privateBuild);
  await delegate(page);
  await expect.poll(() => calls.length).toBe(1);
  await expect(sourceRow(page)).toContainText('管家跟进中');
  expect(sends).toEqual([]);
  await addBuild('room_shared', publicBuild);
  await expect(sourceRow(page)).toContainText('管家已回复');
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({ rid, tmid: rootId, msg: expect.stringContaining(publicBuild) });
  expect(sends[0].msg).not.toContain(privateBuild);
  const context = calls.flatMap((call) => call.workEvidence ?? []);
  expect(context.map((evidence) => evidence.url)).toContain(publicBuild);
  expect(context.map((evidence) => evidence.url)).not.toContain(privateBuild);
  expect(pageErrors).toEqual([]);
});
