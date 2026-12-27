import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSandboxedWidgetHtml,
  extractIntelligentUiFromMessage,
  INTELLIGENT_UI_ATTACHMENT_TYPE,
  intelligentUiAttachment,
  intelligentUiFromAttachments,
  renderIntelligentUiFallbackText,
} from '../../apps/web/src/lib/intelligentUi';

test('Intelligent UI Tier 1: extracts composable rocketx-ui tree, strips fence from prose, and rejects secrets', () => {
  const sample = [
    '这是本周进度汇总：',
    '```rocketx-ui',
    JSON.stringify({
      id: 'weekly-status',
      title: '本周工作进度与查漏',
      subtitle: '3 项进行中 · 1 项阻塞',
      nodes: [
        {
          type: 'grid',
          columns: 2,
          children: [
            { type: 'stat', label: '进行中', value: '3', tone: 'primary' },
            { type: 'stat', label: '待拍板', value: '1', tone: 'warning' },
          ],
        },
        {
          type: 'table',
          title: '方案对比',
          columns: [
            { key: 'name', label: '方案' },
            { key: 'risk', label: '风险' },
          ],
          rows: [
            { name: 'Tier 1 积木', risk: '极低' },
            { name: 'Tier 2 沙箱', risk: '低（仅私聊）' },
          ],
        },
        {
          type: 'checklist',
          id: 'gaps',
          title: '查漏补缺',
          batchActionLabel: '交给员工开跑',
          batchActionKind: 'create_and_dispatch',
          items: [
            { id: 'g1', label: '修复 i18n 构建失败', detail: 'PR #36134 CI 红灯', checked: true },
          ],
        },
      ],
    }),
    '```',
    '可以直接点上面的按钮分派。',
  ].join('\n');

  const extracted = extractIntelligentUiFromMessage(sample);
  assert.equal(extracted.uiSpecs.length, 1);
  assert.equal(extracted.rejectedSecretCount, 0);
  assert.equal(extracted.uiSpecs[0].title, '本周工作进度与查漏');
  assert.equal(extracted.uiSpecs[0].nodes.length, 3);
  assert.ok(!extracted.proseText.includes('rocketx-ui'));
  assert.ok(extracted.proseText.includes('这是本周进度汇总：'));
  assert.ok(extracted.proseText.includes('可以直接点上面的按钮分派。'));

  // Secret hardening: reject any card containing embedded API keys/tokens
  const leaky = [
    '```rocketx-ui',
    JSON.stringify({
      id: 'bad',
      title: 'Leaky',
      nodes: [{ type: 'text', content: 'token ghp_1234567890abcdefghijklmnopqrstuvwxyz1234' }],
    }),
    '```',
  ].join('\n');
  const leakyRes = extractIntelligentUiFromMessage(leaky);
  assert.equal(leakyRes.uiSpecs.length, 0);
  assert.equal(leakyRes.rejectedSecretCount, 1);
});

test('Intelligent UI Tier 2: extracts sandboxed rocketx-widget in private chat, strips in group rooms, and enforces CSP', () => {
  const msg = [
    '这是一个交互式吞吐计算器：',
    '```rocketx-widget 并发耗时计算器',
    '<div><button onclick="window.rocketx.emitAction(\'应用配置\', { workers: 4 })">应用</button></div>',
    '```',
  ].join('\n');

  const privateRes = extractIntelligentUiFromMessage(msg, { allowWidgets: true });
  assert.equal(privateRes.widgets.length, 1);
  assert.equal(privateRes.widgets[0].title, '并发耗时计算器');
  assert.ok(!privateRes.proseText.includes('rocketx-widget'));

  const roomRes = extractIntelligentUiFromMessage(msg, { allowWidgets: false });
  assert.equal(roomRes.widgets.length, 0);
  assert.ok(!roomRes.proseText.includes('<button'));

  const hardened = buildSandboxedWidgetHtml({
    html: privateRes.widgets[0].html,
    token: 'tok-123',
    dark: true,
  });
  assert.ok(hardened.includes("connect-src 'none'"));
  assert.ok(hardened.includes("form-action 'none'"));
  assert.ok(hardened.includes('window.rocketx'));
  assert.ok(hardened.includes('--rx-primary'));
  assert.ok(hardened.includes('rcx-widget:resize'));
});

test('Rocket.Chat rcx-ui attachment codec: roundtrips valid UI specs and generates clean Markdown fallback without JSON', () => {
  const sample = [
    '```rocketx-ui',
    JSON.stringify({
      id: 'room-sync',
      title: '发布前检查进度',
      subtitle: 'Kylin 19.33',
      nodes: [
        { type: 'progress', label: '端到端测试', value: 85, detail: '剩 1 项 i18n 待重跑' },
        {
          type: 'work_list',
          items: [
            { todoId: 'card-1', title: '修复 i18nWorkFlow', stage: 'in_progress', assigneeName: '后端员工' },
          ],
        },
        {
          type: 'actions',
          buttons: [
            { id: 'b1', label: '确认继续发布', kind: 'send_reply', variant: 'primary' },
          ],
        },
      ],
    }),
    '```',
  ].join('\n');

  const extracted = extractIntelligentUiFromMessage(sample, { allowWidgets: false });
  assert.equal(extracted.uiSpecs.length, 1);

  const att = intelligentUiAttachment(extracted.uiSpecs[0]);
  assert.equal(att.type, INTELLIGENT_UI_ATTACHMENT_TYPE);
  assert.equal(att.title, '发布前检查进度');

  // Stock Rocket.Chat fallback must be human-readable with ZERO raw JSON braces/keys
  const fallback = renderIntelligentUiFallbackText(extracted.uiSpecs[0]);
  assert.ok(fallback.includes('端到端测试：85%'));
  assert.ok(fallback.includes('修复 i18nWorkFlow'));
  assert.ok(fallback.includes('「确认继续发布」'));
  assert.ok(!fallback.includes('"nodes"'));
  assert.ok(!fallback.includes('{'));

  // RocketX client decodes back into full IntelligentUiSpec
  const decoded = intelligentUiFromAttachments([
    { type: 'other', text: 'ignore' },
    att,
  ]);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].id, 'room-sync');
  assert.equal(decoded[0].nodes.length, 3);
});
