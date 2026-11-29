import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildSleepingSessionResumeSpec,
  isSafeNativeSessionId,
  MAX_SLEEPING_SESSIONS,
  pruneExpiredSleepingSessions,
  shouldGuardAppExit,
  SLEEPING_SESSION_TTL_MS,
  type SleepingSessionRecord,
} from '../../apps/web/src/lib/sleepingSessions';
import {
  addTabToLeaf,
  clampSplitRatio,
  closeTabInTree,
  collectAllPaneTabs,
  createInitialSplitTree,
  DEFAULT_CONVERSATION_TAB_ID,
  DEFAULT_PRIMARY_LEAF_ID,
  DEFAULT_SPLIT_RATIO,
  findFirstBranch,
  findLeafByPaneKind,
  findSecondaryLeaf,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  normalizeSplitTree,
  setBranchDirection,
  setBranchRatio,
  setLeafActiveTab,
  splitLeafWithTab,
} from '../../apps/web/src/lib/splitLayout';
import {
  SPLIT_WORKBENCH_STORAGE_KEY,
  useSplitWorkbench,
} from '../../apps/web/src/stores/splitWorkbench';
import {
  formatMemoryRecallPromptBlock,
  getActiveButlerSoulMemoryPreamble,
  resolveButlerAccountScope,
  useButlerMemory,
  type ButlerMemoryEntry,
} from '../../apps/web/src/stores/butlerMemory';
import {
  getRoomGroupTurnLockForTests,
  resetRoomGroupTurnLock,
} from '../../apps/web/src/agent/roomAiParticipantRuntime';
import { enUS } from '../../apps/web/src/i18n/locales/en-US';
import { zhCN } from '../../apps/web/src/i18n/locales/zh-CN';
import { scanAxiomaticDesignMatrix } from '../check-architecture-boundaries.mjs';

test('Phase 4 Track 1: Sleeping session resume specs, TTL pruning, exit guard, and Rust/IPC/UI wiring', () => {
  assert.equal(SLEEPING_SESSION_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(MAX_SLEEPING_SESSIONS, 50);

  // Native session ID safety validation
  assert.equal(isSafeNativeSessionId('sess_abc-123.v2'), true);
  assert.equal(isSafeNativeSessionId(''), false);
  assert.equal(isSafeNativeSessionId('--eval'), false);
  assert.equal(isSafeNativeSessionId('../escape'), false);
  assert.equal(isSafeNativeSessionId('id; rm -rf /'), false);
  assert.equal(isSafeNativeSessionId('bad\nid'), false);

  // Resume specs per provider & safe shell fallback
  assert.deepEqual(
    buildSleepingSessionResumeSpec({
      provider: 'claude',
      nativeSessionId: 'claude-42',
      command: 'claude',
    }),
    { command: 'claude', args: ['--resume', 'claude-42'] },
  );
  assert.deepEqual(
    buildSleepingSessionResumeSpec({
      provider: 'codex-acp',
      nativeSessionId: 'thr_01',
      command: 'codex',
    }),
    { command: 'codex', args: ['resume', 'thr_01'] },
  );
  assert.deepEqual(
    buildSleepingSessionResumeSpec({
      provider: 'pi',
      nativeSessionId: 'pi-session-9',
      command: 'pi',
    }),
    { command: 'pi', args: ['--session', 'pi-session-9'] },
  );
  assert.deepEqual(
    buildSleepingSessionResumeSpec({
      provider: 'claude',
      nativeSessionId: '--inject',
      command: 'pwsh',
    }),
    { command: 'pwsh', args: [] },
  );
  assert.deepEqual(
    buildSleepingSessionResumeSpec({
      provider: 'shell',
      nativeSessionId: null,
      command: '/usr/bin/evil',
    }),
    { command: '', args: [] },
  );

  // TTL pruning + newest-first ordering + 50-entry cap
  const now = 1_800_000_000_000;
  const makeRec = (idx: number, lastActiveAt: number): SleepingSessionRecord => ({
    id: `sleep-${idx}`,
    workspaceRoot: 'd:/Repos/rocketchatx',
    provider: 'claude',
    nativeSessionId: `sess-${idx}`,
    title: `Session #${idx}`,
    command: 'claude',
    args: ['--resume', `sess-${idx}`],
    cwd: 'd:/Repos/rocketchatx',
    reason: 'app_exit',
    lastActiveAt,
    createdAt: lastActiveAt - 1000,
  });
  const expired = makeRec(0, now - SLEEPING_SESSION_TTL_MS - 1);
  const batch = [expired];
  for (let i = 1; i <= 55; i += 1) {
    batch.push(makeRec(i, now - (60 - i) * 1000));
  }
  const pruned = pruneExpiredSleepingSessions(batch, now);
  assert.equal(pruned.length, MAX_SLEEPING_SESSIONS);
  assert.equal(pruned[0].id, 'sleep-55');
  assert.equal(pruned.some((item) => item.id === 'sleep-0'), false);

  // App exit guard
  assert.equal(shouldGuardAppExit(0, 0), false);
  assert.equal(shouldGuardAppExit(1, 0), true);
  assert.equal(shouldGuardAppExit(0, 2), true);
  assert.equal(shouldGuardAppExit(Number.NaN, 0), false);

  // Rust registry & Tauri IPC wrappers & ButlerTerminalDrawer recovery wiring
  const mainRs = readFileSync('apps/desktop/src-tauri/src/main.rs', 'utf8');
  assert.match(mainRs, /\bmod session_survival;/);
  for (const cmd of [
    'pty_terminal::butler_pty_list_active',
    'session_survival::butler_sleeping_sessions_list',
    'session_survival::butler_sleeping_sessions_upsert',
    'session_survival::butler_sleeping_sessions_remove',
  ]) {
    assert.ok(mainRs.includes(cmd), `Missing Rust command registration: ${cmd}`);
  }

  const commandsTs = readFileSync('apps/web/src/platform/desktopCommands.ts', 'utf8');
  for (const fnName of [
    'listActivePtys',
    'listSleepingSessions',
    'upsertSleepingSession',
    'removeSleepingSession',
  ]) {
    assert.match(commandsTs, new RegExp(`export async function ${fnName}\\b`));
  }

  const recoveryStrip = readFileSync('apps/web/src/components/ButlerRecoveryStrip.tsx', 'utf8');
  assert.match(recoveryStrip, /listSleepingSessions/);
  assert.match(recoveryStrip, /listActivePtys/);
  assert.match(recoveryStrip, /<SleepingSessionsBar/);
  assert.match(recoveryStrip, /if \(started === false\)/);
  assert.doesNotMatch(recoveryStrip, /setSessions\(\s*pruneExpiredSleepingSessions\(remaining\)/);
  assert.doesNotMatch(recoveryStrip, /\.css['"]/);

  const terminalDrawer = readFileSync('apps/web/src/components/ButlerTerminalDrawer.tsx', 'utf8');
  assert.match(terminalDrawer, /<ButlerRecoveryStrip/);
  assert.match(terminalDrawer, /upsertSleepingSession/);
  assert.match(terminalDrawer, /docked\?:/);
  assert.match(terminalDrawer, /onToggleDock\?:/);
  assert.match(terminalDrawer, /consumedHandoffRef/);
  assert.match(terminalDrawer, /clearHandoffTimer/);
  assert.match(terminalDrawer, /handledCommandId/);
  assert.match(terminalDrawer, /pendingRestoreSnapshotRef/);
  assert.doesNotMatch(terminalDrawer, /buffer\.active\.length <= 1/);
  assert.doesNotMatch(terminalDrawer, /\.css['"]/);
  const earlyReturnIdx = terminalDrawer.indexOf('if (!open) return null;');
  assert.ok(earlyReturnIdx > 0);
  assert.doesNotMatch(
    terminalDrawer.slice(earlyReturnIdx),
    /\buse(?:State|Effect|Memo|Callback|Ref)\s*\(/,
  );
  assert.match(terminalDrawer, /prevWorkspaceRef\.current === workspaceRoot/);
});

test('Phase 4 Track 2: Binary split layout tree, DP4 store persistence, and zero-unmount ButlerConversation dock', () => {
  assert.equal(clampSplitRatio(0.1), MIN_SPLIT_RATIO);
  assert.equal(clampSplitRatio(0.95), MAX_SPLIT_RATIO);
  assert.equal(clampSplitRatio(Number.NaN), DEFAULT_SPLIT_RATIO);

  const initial = createInitialSplitTree();
  assert.equal(initial.type, 'leaf');
  assert.equal(initial.id, DEFAULT_PRIMARY_LEAF_ID);
  assert.equal(initial.activeTabId, DEFAULT_CONVERSATION_TAB_ID);

  // Split with terminal pane, then deduplicate second terminal split by focusing
  const withTerm = splitLeafWithTab(initial, DEFAULT_PRIMARY_LEAF_ID, 'horizontal', {
    id: 'tab-terminal',
    kind: 'terminal',
    title: '终端',
  });
  const branch = findFirstBranch(withTerm);
  assert.ok(branch);
  assert.equal(branch.direction, 'horizontal');
  assert.equal(branch.ratio, DEFAULT_SPLIT_RATIO);

  const deduped = splitLeafWithTab(withTerm, DEFAULT_PRIMARY_LEAF_ID, 'vertical', {
    id: 'tab-terminal-dup',
    kind: 'terminal',
    title: '终端 2',
  });
  assert.equal(collectAllPaneTabs(deduped).length, 2);

  // Add diff tab to secondary leaf, focus, resize, flip direction, close tabs
  const secLeaf = findSecondaryLeaf(withTerm);
  assert.ok(secLeaf);
  const withDiff = addTabToLeaf(withTerm, secLeaf.id, {
    id: 'tab-diff',
    kind: 'diff',
    title: '变更对比',
  });
  const secAfterDiff = findSecondaryLeaf(withDiff);
  assert.ok(secAfterDiff);
  assert.equal(secAfterDiff.tabs.length, 2);
  assert.equal(secAfterDiff.activeTabId, 'tab-diff');

  const refocused = setLeafActiveTab(withDiff, secAfterDiff.id, 'tab-terminal');
  assert.equal(findSecondaryLeaf(refocused)?.activeTabId, 'tab-terminal');

  const resized = setBranchRatio(refocused, branch.id, 0.72);
  assert.equal(findFirstBranch(resized)?.ratio, 0.72);
  const vertical = setBranchDirection(resized, branch.id, 'vertical');
  assert.equal(findFirstBranch(vertical)?.direction, 'vertical');

  // Cannot close last conversation tab
  const stillHasConv = closeTabInTree(vertical, DEFAULT_CONVERSATION_TAB_ID);
  assert.ok(findLeafByPaneKind(stillHasConv, 'conversation'));

  // Closing all secondary tabs collapses tree back to primary leaf
  const afterCloseDiff = closeTabInTree(vertical, 'tab-diff');
  const collapsed = closeTabInTree(afterCloseDiff, 'tab-terminal');
  assert.equal(collapsed.type, 'leaf');
  assert.equal(collapsed.tabs[0].kind, 'conversation');

  // Malformed deserialization recovery always guarantees a conversation pane
  const recovered = normalizeSplitTree({ type: 'leaf', id: 'bad', tabs: [{ id: 't1', kind: 'terminal', title: 'T' }] });
  assert.ok(findLeafByPaneKind(recovered, 'conversation'));
  assert.ok(findLeafByPaneKind(recovered, 'terminal'));
  assert.equal(normalizeSplitTree(null).type, 'leaf');

  // DP4 store persistence under SPLIT_WORKBENCH_STORAGE_KEY
  const prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storageMap = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storageMap.set(k, v); },
      removeItem: (k: string) => { storageMap.delete(k); },
    },
  });
  try {
    const ws = 'd:/Repos/rocketchatx';
    const store = useSplitWorkbench.getState();
    store.resetLayout(ws);
    store.setActiveDockMode('overlay');
    store.dockPane(ws, { id: 'tab-terminal', kind: 'terminal', title: '终端' }, 'horizontal');
    assert.equal(useSplitWorkbench.getState().activeDockMode, 'split');
    const persistedRaw = storageMap.get(SPLIT_WORKBENCH_STORAGE_KEY);
    assert.ok(persistedRaw, 'Expected split layout persisted to localStorage');
    const persisted = JSON.parse(persistedRaw) as { version: number; activeDockMode: string };
    assert.equal(persisted.version, 1);
    assert.equal(persisted.activeDockMode, 'split');

    const rootBranch = findFirstBranch(useSplitWorkbench.getState().getLayout(ws));
    assert.ok(rootBranch);
    useSplitWorkbench.getState().resizeSplit(ws, rootBranch.id, 0.65);
    assert.equal(findFirstBranch(useSplitWorkbench.getState().getLayout(ws))?.ratio, 0.65);
    useSplitWorkbench.getState().setSplitDirection(ws, rootBranch.id, 'vertical');
    assert.equal(findFirstBranch(useSplitWorkbench.getState().getLayout(ws))?.direction, 'vertical');
    useSplitWorkbench.getState().closePane(ws, 'tab-terminal');
    assert.equal(useSplitWorkbench.getState().getLayout(ws).type, 'leaf');
    useSplitWorkbench.getState().setActiveDockMode('overlay');
  } finally {
    if (prevStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', prevStorageDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  }

  // Zero-unmount container & ButlerConversation integration checks
  const splitStage = readFileSync('apps/web/src/components/ButlerSplitStage.tsx', 'utf8');
  assert.match(splitStage, /key="split-slot-primary"/);
  assert.match(splitStage, /role="separator"/);
  assert.match(splitStage, /ArrowLeft/);

  const butlerConv = readFileSync('apps/web/src/components/ButlerConversation.tsx', 'utf8');
  assert.match(butlerConv, /<ButlerSplitStage/);
  assert.match(butlerConv, /useSplitWorkbench/);
  assert.match(butlerConv, /className="butler-conversation-pane\b/);
  assert.match(butlerConv, /handoffTabsRef=\{terminalHandoffRef\}/);
});

test('Phase 4 Track 3: Live SOUL/MEMORY vault cache, GroupTurnLock room serialization, and sidebar attention dots', () => {
  const scope = resolveButlerAccountScope();
  const prevState = useButlerMemory.getState();
  const prevVault = prevState.getMarkdownVault(scope);
  const prevPaused = prevState.memoryPaused;

  const sampleEntry: ButlerMemoryEntry = {
    id: 'mem-p4-1',
    accountScope: scope,
    category: 'preference',
    title: 'Shell preference',
    content: 'Use PowerShell 7 for local builds',
    tags: [],
    workspaceRoot: null,
    sourceKind: 'manual',
    sourceRef: null,
    pinned: false,
    confidence: 0.9,
    enabled: true,
    recallCount: 0,
    lastRecalledAt: null,
    createdAt: 1000,
    updatedAt: 1000,
  };

  try {
    useButlerMemory.getState().setMemoryPaused(false);
    useButlerMemory
      .getState()
      .setMarkdownVaultSnapshot(scope, '# SOUL\n- Always verify DSM', '# MEMORY\n- Prefer pnpm');

    const preamble = getActiveButlerSoulMemoryPreamble(scope);
    assert.match(preamble, /<rocketx_soul_md>/);
    assert.match(preamble, /Always verify DSM/);
    assert.match(preamble, /<rocketx_memory_md>/);
    assert.match(preamble, /Prefer pnpm/);

    const block = formatMemoryRecallPromptBlock([sampleEntry], { accountScope: scope });
    assert.match(block, /<rocketx_soul_md>/);
    assert.match(block, /<rocketx_long_term_memory>/);

    // Pausing memory suppresses cached SOUL/MEMORY injection
    useButlerMemory.getState().setMemoryPaused(true);
    const pausedBlock = formatMemoryRecallPromptBlock([sampleEntry], { accountScope: scope });
    assert.doesNotMatch(pausedBlock, /<rocketx_soul_md>/);
  } finally {
    useButlerMemory.getState().setMemoryPaused(prevPaused);
    useButlerMemory
      .getState()
      .setMarkdownVaultSnapshot(scope, prevVault?.soulContent ?? '', prevVault?.memoryContent ?? '');
  }

  // Room GroupTurnLock serialization
  resetRoomGroupTurnLock();
  try {
    const lock = getRoomGroupTurnLockForTests();
    const first = lock.reserve('room-p4', 'seat-1', 5_000, 10_000);
    assert.equal(first.granted, true);
    assert.ok(first.token);
    const blocked = lock.reserve('room-p4', 'seat-2', 5_000, 10_100);
    assert.equal(blocked.granted, false);
    assert.equal(blocked.holderSeatId, 'seat-1');
    assert.equal(lock.release('room-p4', 'bad-token'), false);
    assert.equal(lock.release('room-p4', first.token!), true);
    const second = lock.reserve('room-p4', 'seat-2', 5_000, 10_200);
    assert.equal(second.granted, true);
    assert.equal(lock.release('room-p4', second.token!), true);
  } finally {
    resetRoomGroupTurnLock();
  }

  const roomRuntime = readFileSync('apps/web/src/agent/roomAiParticipantRuntime.ts', 'utf8');
  assert.match(roomRuntime, /withRoomGroupTurnLock/);
  assert.match(roomRuntime, /new GroupTurnLock\(/);

  const historyUi = readFileSync('apps/web/src/components/ButlerConversationHistory.tsx', 'utf8');
  assert.match(historyUi, /useAgentAttention/);
  assert.match(historyUi, /foldSignalBucket/);
  assert.match(historyUi, /signalDotClass/);

  const mdPanel = readFileSync('apps/web/src/components/ButlerMemoryMarkdownPanel.tsx', 'utf8');
  assert.match(mdPanel, /setMarkdownVaultSnapshot/);
});

test('Phase 4 Track 4: Security hardening, useT() wiring, DSM registry, and i18n parity', async () => {
  // Rust hardening checks
  const hookInstallerRs = readFileSync('apps/desktop/src-tauri/src/agent_hook_installer.rs', 'utf8');
  assert.match(hookInstallerRs, /build_posix_relay_script_contents/);
  assert.match(hookInstallerRs, /STDIN_DATA=\$\(cat/);
  assert.match(hookInstallerRs, /--noproxy 127\.0\.0\.1/);

  const accountsRs = readFileSync('apps/desktop/src-tauri/src/agent_accounts.rs', 'utf8');
  assert.match(accountsRs, /symlink_metadata/);
  assert.match(accountsRs, /is_codex_auth_filename/);

  // useT() i18n wiring & form preservation checks
  for (const file of [
    'apps/web/src/components/AgentHooksSetupModal.tsx',
    'apps/web/src/components/WorkspaceSetupCard.tsx',
    'apps/web/src/components/AgentAccountQuotaPanel.tsx',
    'apps/web/src/components/AgentHooksAndQuotaSection.tsx',
  ]) {
    const src = readFileSync(file, 'utf8');
    assert.match(src, /\buseT\(/, `${file} should use useT()`);
  }
  const quotaPanel = readFileSync('apps/web/src/components/AgentAccountQuotaPanel.tsx', 'utf8');
  assert.match(quotaPanel, /const saved = await onUpsertProfile\([\s\S]*?if \(saved\)/);

  // MIT Axiomatic Design DSM verification + Phase 4 entries
  const dsm = await scanAxiomaticDesignMatrix();
  assert.deepEqual(dsm.runtimeStaticCycles, []);
  assert.deepEqual(dsm.storeCycles, []);
  assert.deepEqual(dsm.dsmViolations, []);

  const dsmScript = readFileSync('scripts/check-architecture-boundaries.mjs', 'utf8');
  for (const mod of [
    'lib/sleepingSessions.ts',
    'lib/splitLayout.ts',
    'stores/splitWorkbench.ts',
  ]) {
    assert.ok(dsmScript.includes(`'${mod}'`), `Missing Phase 4 DSM registry entry: ${mod}`);
  }

  // i18n parity for all Phase 4 splitWorkbench & sessionSurvival keys
  const requiredKeys = [
    'agent.splitWorkbench.horizontalSplit',
    'agent.splitWorkbench.verticalSplit',
    'agent.splitWorkbench.undockToOverlay',
    'agent.splitWorkbench.dockToSplit',
    'agent.splitWorkbench.closePane',
    'agent.splitWorkbench.closeTab',
    'agent.splitWorkbench.resizeHandleAria',
    'agent.splitWorkbench.secondaryRegionAria',
    'agent.splitWorkbench.pane.conversation',
    'agent.splitWorkbench.pane.terminal',
    'agent.splitWorkbench.pane.diff',
    'agent.splitWorkbench.pane.workcard',
    'agent.sessionSurvival.title',
    'agent.sessionSurvival.ariaLabel',
    'agent.sessionSurvival.livePtyCount',
    'agent.sessionSurvival.sleepingCount',
    'agent.sessionSurvival.expandMore',
    'agent.sessionSurvival.collapse',
    'agent.sessionSurvival.defaultTerminal',
    'agent.sessionSurvival.runningBadge',
    'agent.sessionSurvival.exitedBadge',
    'agent.sessionSurvival.exitedWithCode',
    'agent.sessionSurvival.reattachBtn',
    'agent.sessionSurvival.viewOutputBtn',
    'agent.sessionSurvival.resumeBtn',
    'agent.sessionSurvival.dismissAria',
    'agent.sessionSurvival.reason.appExit',
    'agent.sessionSurvival.reason.workspaceSwitch',
    'agent.sessionSurvival.reason.windowReload',
    'agent.sessionSurvival.reason.detached',
    'agent.sessionSurvival.reason.idleSleep',
    'agent.sessionSurvival.reason.manualPark',
    'agent.sessionSurvival.parkTabBtn',
    'agent.sessionSurvival.parkTabTitle',
    'agent.sessionSurvival.parkedToast',
    'agent.sessionSurvival.resumedToast',
    'agent.sessionSurvival.reattachedToast',
    'agent.sessionSurvival.dismissedToast',
  ] as const;

  for (const key of requiredKeys) {
    assert.ok(zhCN[key].trim().length > 0, `Missing zh-CN key: ${key}`);
    assert.ok(enUS[key].trim().length > 0, `Missing en-US key: ${key}`);
  }
});
