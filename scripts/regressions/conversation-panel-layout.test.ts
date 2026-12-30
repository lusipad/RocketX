import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { enUS } from '../../apps/web/src/i18n/locales/en-US';
import { zhCN } from '../../apps/web/src/i18n/locales/zh-CN';
import {
  COMPACT_CONVERSATION_WIDTH,
  effectiveConversationWidth,
} from '../../apps/web/src/lib/conversationPanelLayout';

test('右侧面板触发的标记会把会话列表临时收窄', () => {
  assert.equal(
    effectiveConversationWidth(320, true, null, 480),
    COMPACT_CONVERSATION_WIDTH,
  );
});

test('拖动中的会话列表宽度优先于临时收窄', () => {
  assert.equal(effectiveConversationWidth(320, true, 360, 480), 360);
});

test('清除临时收窄标记后恢复用户宽度', () => {
  assert.equal(effectiveConversationWidth(320, false, null, 480), 320);
});

test('房间任务面板仍作为覆盖层，不收窄分组与会话列表', async () => {
  const [mainPage, layout] = await Promise.all([
    readFile(new URL('../../apps/web/src/pages/MainPage.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../apps/web/src/lib/conversationPanelLayout.ts', import.meta.url), 'utf8'),
  ]);

  assert.match(
    mainPage,
    /const layoutPanelOpen = rightPanel !== null && rightPanel\.kind !== 'butler';/,
  );
  assert.match(mainPage, /<GroupFilter collapsed=\{groupCollapsed\} onCollapse=\{toggleGroupFilter\} \/>/);
  assert.match(mainPage, /<ConversationList width=\{conversationWidth\} \/>/);
  assert.doesNotMatch(mainPage, /avatarOnly=\{/);
  assert.doesNotMatch(layout, /AVATAR_ONLY_CONVERSATION_WIDTH|avatarOnly/);
});

test('私人房间 AI 自然进入对话态，共享托管继续由 AgentPanel 管理', async () => {
  const [chatArea, butlerPanel, panelShell, agentPanel] = await Promise.all([
    readFile(new URL('../../apps/web/src/components/ChatArea.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../apps/web/src/components/ButlerPanel.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../apps/web/src/components/PanelShell.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../apps/web/src/components/AgentPanel.tsx', import.meta.url), 'utf8'),
  ]);

  assert.match(chatArea, /const butlerPanelOpen = rightPanel\?\.kind === 'butler';/);
  assert.match(chatArea, /registeredPanels\.find\(\(candidate\) => candidate\.id === 'butler'\)\?\.render/);
  assert.match(chatArea, /butlerPanelOpen && ButlerPanel/);
  assert.match(chatArea, /!butlerPanelOpen[\s\S]*id="room-butler-launcher"[\s\S]*onClick=\{\(\) => togglePanel\(\{ kind: 'butler' \}\)\}/);
  assert.doesNotMatch(chatArea, /aria-label="关闭私人房间 AI 浮层"/);
  assert.equal(Object.values(zhCN).some((value) => value.includes('关闭私人房间 AI 浮层')), false);
  assert.match(chatArea, /aria-label=\{t\('chat\.area\.configureAiHosting'\)\}/);
  assert.equal(zhCN['chat.area.configureAiHosting'], '配置 AI 托管');
  assert.ok(enUS['chat.area.configureAiHosting'].length > 0);
  assert.match(chatArea, /aria-label=\{t\('chat\.area\.selectAiProjectAria'\)\}/);
  assert.equal(zhCN['chat.area.selectAiProjectAria'], '选择 AI 托管项目');
  assert.ok(enUS['chat.area.selectAiProjectAria'].length > 0);
  assert.match(chatArea, /onClick=\{\(\) => setPanel\(\{ kind: 'agent', tmid: agentSessionKey \}\)\}/);

  assert.match(butlerPanel, /roomAiThreadId as roomThreadId/);
  assert.match(butlerPanel, /useCodexWorkspace\.getState\(\)\.send/);
  assert.doesNotMatch(butlerPanel, /usePrivateRoomDsh|privateRoomDshKey/);
  assert.match(butlerPanel, /<PanelShell[\s\S]*resizable/);
  assert.match(butlerPanel, /aria-label=\{t\('butler\.roomPanel\.dialogAria'\)\}/);
  assert.equal(zhCN['butler.roomPanel.dialogAria'], '私人房间 AI 对话');
  assert.ok(enUS['butler.roomPanel.dialogAria'].length > 0);
  assert.match(butlerPanel, /t\('butler\.roomPanel\.privateBadge'\)/);
  assert.equal(zhCN['butler.roomPanel.privateBadge'], '私人会话');
  assert.ok(enUS['butler.roomPanel.privateBadge'].length > 0);
  assert.match(butlerPanel, /t\('butler\.roomPanel\.privateNote'\)/);
  assert.match(zhCN['butler.roomPanel.privateNote'], /仅你可见，不会向当前房间发送消息/);
  assert.ok(enUS['butler.roomPanel.privateNote'].length > 0);
  assert.match(butlerPanel, /ConversationCopyButton/);
  assert.match(butlerPanel, /navigator\.clipboard\.writeText\(text\)/);
  assert.match(butlerPanel, /aria-label=\{t\('butler\.roomPanel\.settingsAria'\)\}/);
  assert.equal(zhCN['butler.roomPanel.settingsAria'], '设置管家模型与权限');
  assert.ok(enUS['butler.roomPanel.settingsAria'].length > 0);
  assert.match(butlerPanel, /const workspaceRoot = useCodexWorkspace\(\(state\) => state\.workspaceRoot\)/);
  assert.doesNotMatch(butlerPanel, /shadow-\[0_24px_64px/);
  assert.doesNotMatch(butlerPanel, /useSharedAgent|agentRoomSessionKey|startRoomAgentHosting|send\(`?@ai/);

  assert.match(panelShell, /aria-label=\{t\('nav\.panel\.closeAria'\)\}/);
  assert.equal(zhCN['nav.panel.closeAria'], '关闭侧栏');
  assert.ok(enUS['nav.panel.closeAria'].length > 0);

  assert.match(agentPanel, /useSharedAgent/);
  assert.match(agentPanel, /const tmid = sessionKey \?\?/);
  assert.match(agentPanel, /resizable=\{resizable\}/);
  assert.match(agentPanel, /openButlerConversation\(tmid\)/);
  assert.match(agentPanel, /useStickToBottom\(\[sessionTraces\]\)/);
});
