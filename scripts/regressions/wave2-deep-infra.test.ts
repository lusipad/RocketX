import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  executeRocketxDynamicTool,
  ROCKETX_DYNAMIC_TOOLS,
} from '../../apps/web/src/agent/codexHostTools';
import {
  areNativeWorkSnapshotsEqual,
  encodeCompositeKey,
} from '../../apps/web/src/components/workSnapshotEquality';
import { enUS } from '../../apps/web/src/i18n/locales/en-US';
import { zhCN } from '../../apps/web/src/i18n/locales/zh-CN';
import {
  buildMailboxReplyBodyJson,
  countPendingEscalations,
  filterPendingMailboxItems,
  groupMailboxByThread,
  isStaleAuthorityError,
  MAILBOX_MAX_BODY_BYTES,
  NESTED_WORKER_MAX_DEPTH,
  parseMailboxBody,
  type MailboxMessageRecord,
} from '../../apps/web/src/lib/dispatchMailbox';
import {
  doesDaemonSurviveUiExit,
  PTY_DAEMON_PROTOCOL_VERSION,
  shouldWarnBeforeExitWithDaemon,
  summarizeDaemonHealth,
  type PtyDaemonStatus,
} from '../../apps/web/src/lib/ptyDaemon';
import {
  COMPONENT_LINE_BUDGETS,
  countNonEmptyNonCommentLines,
  scanAxiomaticDesignMatrix,
  scanComponentLineBudgets,
} from '../check-architecture-boundaries.mjs';

test('Wave 2 Item 5: Detached PTY sidecar daemon helpers, CLI entry before Tauri GUI, IPC adapters, and ButlerTerminalDrawer dock', () => {
  // 1. Pure DP1 ptyDaemon helpers
  assert.equal(PTY_DAEMON_PROTOCOL_VERSION, 1);

  const detachedStatus: PtyDaemonStatus = {
    protocolVersion: 1,
    mode: 'detached_sidecar',
    running: true,
    reachable: true,
    pid: 24510,
    port: 49321,
    startedAtMs: 1_700_000_000_000,
    sessionCount: 3,
    liveSessionCount: 2,
    sessionsSurviveUiExit: true,
    manifestPath: '/tmp/pty_daemon.json',
    staleManifestCleaned: false,
    lastError: null,
  };
  assert.equal(doesDaemonSurviveUiExit(detachedStatus), true);
  const detachedHealth = summarizeDaemonHealth(detachedStatus);
  assert.equal(detachedHealth.tone, 'healthy');
  assert.equal(detachedHealth.isDetached, true);
  assert.equal(detachedHealth.endpointLabel, '127.0.0.1:49321');
  assert.equal(detachedHealth.liveSessionCount, 2);
  assert.equal(detachedHealth.totalSessionCount, 3);
  assert.equal(detachedHealth.needsReconnect, false);
  assert.equal(shouldWarnBeforeExitWithDaemon(detachedStatus, 0, 0), false);
  assert.equal(shouldWarnBeforeExitWithDaemon(detachedStatus, 1, 0), true);
  assert.equal(shouldWarnBeforeExitWithDaemon(detachedStatus, 0, 1), true);

  const embeddedStatus: PtyDaemonStatus = {
    ...detachedStatus,
    mode: 'embedded',
    sessionsSurviveUiExit: false,
    liveSessionCount: 1,
  };
  assert.equal(doesDaemonSurviveUiExit(embeddedStatus), false);
  const embeddedHealth = summarizeDaemonHealth(embeddedStatus);
  assert.equal(embeddedHealth.tone, 'degraded');
  assert.equal(embeddedHealth.isEmbedded, true);
  assert.equal(embeddedHealth.needsReconnect, true);
  assert.equal(shouldWarnBeforeExitWithDaemon(embeddedStatus, 0, 0), true);

  const stoppedHealth = summarizeDaemonHealth(null);
  assert.equal(stoppedHealth.mode, 'stopped');
  assert.equal(stoppedHealth.tone, 'offline');
  assert.equal(stoppedHealth.isRunning, false);
  assert.equal(shouldWarnBeforeExitWithDaemon(null, 0, 0), false);

  // 2. Rust sidecar CLI entry before Tauri GUI builder & Tauri command registration
  const mainRs = readFileSync('apps/desktop/src-tauri/src/main.rs', 'utf8');
  assert.match(mainRs, /\bmod pty_daemon;/);
  const cliEntryIdx = mainRs.indexOf('pty_daemon::is_pty_daemon_cli_mode(&cli_args)');
  const guiBuilderIdx = mainRs.indexOf('tauri::Builder::default()');
  assert.ok(cliEntryIdx > 0, 'main.rs must check pty_daemon::is_pty_daemon_cli_mode(&cli_args)');
  assert.ok(guiBuilderIdx > cliEntryIdx, 'PTY daemon CLI check must run BEFORE tauri::Builder::default()');
  assert.match(mainRs, /pty_daemon::run_pty_daemon_cli_mode\(&cli_args\)/);
  assert.match(mainRs, /pty_daemon::butler_pty_daemon_status,/);
  assert.match(mainRs, /pty_daemon::butler_pty_daemon_ensure,/);
  assert.match(mainRs, /pty_daemon::butler_pty_daemon_detach_all,/);

  const daemonRs = readFileSync('apps/desktop/src-tauri/src/pty_daemon.rs', 'utf8');
  assert.match(daemonRs, /127\.0\.0\.1:0/);
  assert.match(daemonRs, /constant_time_eq/);
  assert.match(daemonRs, /active_sessions_present/);
  assert.match(daemonRs, /CREATE_NEW_PROCESS_GROUP/);
  assert.match(daemonRs, /DETACHED_PROCESS/);

  // 3. Tauri IPC adapters + connected dock mounted in ButlerTerminalDrawer
  const desktopCommands = readFileSync('apps/web/src/platform/desktopCommands.ts', 'utf8');
  assert.match(desktopCommands, /export async function getPtyDaemonStatus\b/);
  assert.match(desktopCommands, /invoke<PtyDaemonStatus>\('butler_pty_daemon_status'\)/);
  assert.match(desktopCommands, /export async function ensurePtyDaemon\b/);
  assert.match(desktopCommands, /invoke<PtyDaemonStatus>\('butler_pty_daemon_ensure'\)/);
  assert.match(desktopCommands, /export async function detachAllPtyDaemonSessions\b/);
  assert.match(desktopCommands, /invoke<PtyDaemonDetachSummary>\('butler_pty_daemon_detach_all'\)/);

  const dockSrc = readFileSync('apps/web/src/components/PtyDaemonStatusDock.tsx', 'utf8');
  assert.match(dockSrc, /<PtyDaemonStatusBadge\b/);
  assert.match(dockSrc, /getPtyDaemonStatus/);
  assert.match(dockSrc, /ensurePtyDaemon/);
  assert.match(dockSrc, /detachAllPtyDaemonSessions/);

  const terminalDrawer = readFileSync('apps/web/src/components/ButlerTerminalDrawer.tsx', 'utf8');
  assert.match(terminalDrawer, /import PtyDaemonStatusDock from '\.\/PtyDaemonStatusDock';/);
  assert.match(terminalDrawer, /<PtyDaemonStatusDock\b/);
  assert.doesNotMatch(terminalDrawer, /import\s+['"][^'"]+\.css['"]/);
  const earlyReturnIdx = terminalDrawer.indexOf('if (!open) return null;');
  assert.ok(earlyReturnIdx > 0);
  assert.doesNotMatch(terminalDrawer.slice(earlyReturnIdx), /\buse(State|Effect|Memo|Callback|Ref)\(/);
});

test('Wave 2 Item 6: ExecutionHost WSL/SSH fail-closed commands, workspace_setup WSL passthrough, and ButlerPolicyPanel dock', () => {
  const mainRs = readFileSync('apps/desktop/src-tauri/src/main.rs', 'utf8');
  assert.match(mainRs, /\bmod execution_host;/);
  assert.match(mainRs, /execution_host::butler_execution_hosts_list,/);
  assert.match(mainRs, /execution_host::butler_execution_host_ssh_upsert,/);
  assert.match(mainRs, /execution_host::butler_execution_host_ssh_delete,/);
  assert.match(mainRs, /execution_host::butler_execution_host_probe,/);

  const execHostRs = readFileSync('apps/desktop/src-tauri/src/execution_host.rs', 'utf8');
  assert.match(execHostRs, /pub fn parse_wsl_list_output\b/);
  assert.match(execHostRs, /pub fn wsl_unc_to_posix_path\b/);
  assert.match(execHostRs, /pub fn run_wsl_setup_commands_sync\b/);
  assert.match(execHostRs, /BatchMode=yes/);
  assert.match(execHostRs, /StrictHostKeyChecking=accept-new/);
  assert.match(execHostRs, /git --version && pwd/);
  assert.match(execHostRs, /execution_hosts\.json/);

  const workspaceSetupRs = readFileSync('apps/desktop/src-tauri/src/workspace_setup.rs', 'utf8');
  assert.match(workspaceSetupRs, /crate::execution_host::wsl_unc_to_posix_path/);
  assert.match(workspaceSetupRs, /crate::execution_host::run_wsl_setup_commands_sync/);
  assert.match(workspaceSetupRs, /"wsl:invalid"/);
  assert.match(workspaceSetupRs, /enforces_sha256_trust_gate_and_fail_closed_host_routing_for_wsl_and_ssh/);

  const desktopCommands = readFileSync('apps/web/src/platform/desktopCommands.ts', 'utf8');
  assert.match(desktopCommands, /export async function listExecutionHosts\b/);
  assert.match(desktopCommands, /invoke<ExecutionHostsSnapshot>\('butler_execution_hosts_list'\)/);
  assert.match(desktopCommands, /export async function upsertSshExecutionHost\b/);
  assert.match(desktopCommands, /invoke<ExecutionHostsSnapshot>\('butler_execution_host_ssh_upsert'/);
  assert.match(desktopCommands, /export async function deleteSshExecutionHost\b/);
  assert.match(desktopCommands, /invoke<ExecutionHostsSnapshot>\('butler_execution_host_ssh_delete'/);
  assert.match(desktopCommands, /export async function probeExecutionHost\b/);
  assert.match(desktopCommands, /invoke<ExecutionHostProbeResult>\('butler_execution_host_probe'/);

  const hostDock = readFileSync('apps/web/src/components/ExecutionHostDockSection.tsx', 'utf8');
  assert.match(hostDock, /<ExecutionHostPanel\b/);
  assert.match(hostDock, /listExecutionHosts/);
  assert.match(hostDock, /upsertSshExecutionHost/);
  assert.match(hostDock, /deleteSshExecutionHost/);
  assert.match(hostDock, /probeExecutionHost/);

  const policyPanel = readFileSync('apps/web/src/components/ButlerPolicyPanel.tsx', 'utf8');
  assert.match(policyPanel, /import ExecutionHostDockSection from '\.\/ExecutionHostDockSection';/);
  assert.match(policyPanel, /<ExecutionHostDockSection\s*\/>/);
});

test('Wave 2 Item 7: DispatchMailbox helpers, SQLite WAL fenced commands, host tools, and NeedsYouDrawer mount', async () => {
  // 1. Pure DP1 dispatchMailbox helpers
  assert.equal(NESTED_WORKER_MAX_DEPTH, 4);
  assert.equal(MAILBOX_MAX_BODY_BYTES, 65536);

  const sampleMessages: MailboxMessageRecord[] = [
    {
      id: 'm-ask-1',
      threadId: 'th-ask',
      taskId: 'task-1',
      dispatchId: 'disp-1',
      kind: 'ask',
      senderId: 'worker:a',
      recipientId: 'human:operator',
      incarnation: 'inc-1',
      sessionId: 'sess-1',
      paneKey: 'pane-1',
      bodyJson: JSON.stringify({ question: 'Need schema choice', detail: 'SQLite vs JSON' }),
      replyToId: null,
      status: 'pending',
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'm-esc-1',
      threadId: 'th-esc',
      taskId: 'task-2',
      dispatchId: 'disp-2',
      kind: 'escalation',
      senderId: 'worker:b',
      recipientId: 'human:operator',
      incarnation: 'inc-2',
      sessionId: 'sess-2',
      paneKey: 'pane-2',
      bodyJson: JSON.stringify({ summary: 'Blocked on permission' }),
      replyToId: null,
      status: 'pending',
      createdAt: 900,
      updatedAt: 900,
    },
    {
      id: 'm-stale-1',
      threadId: 'th-esc',
      taskId: 'task-2',
      dispatchId: 'disp-2',
      kind: 'worker_done',
      senderId: 'worker:b-old',
      recipientId: 'coordinator',
      incarnation: 'inc-1',
      sessionId: 'sess-old',
      paneKey: 'pane-old',
      bodyJson: JSON.stringify({ summary: 'Stale completion attempt' }),
      replyToId: null,
      status: 'rejected_stale',
      createdAt: 1100,
      updatedAt: 1100,
    },
    {
      id: 'm-done-1',
      threadId: 'th-done',
      taskId: 'task-3',
      dispatchId: 'disp-3',
      kind: 'worker_done',
      senderId: 'worker:c',
      recipientId: 'coordinator',
      incarnation: 'inc-1',
      sessionId: 'sess-3',
      paneKey: 'pane-3',
      bodyJson: JSON.stringify({ summary: 'All green' }),
      replyToId: null,
      status: 'delivered',
      createdAt: 1200,
      updatedAt: 1200,
    },
  ];

  const pending = filterPendingMailboxItems(sampleMessages);
  assert.deepEqual(
    pending.map((item) => item.id),
    ['m-esc-1', 'm-ask-1'],
  );
  assert.equal(countPendingEscalations(sampleMessages), 1);

  const grouped = groupMailboxByThread(sampleMessages);
  assert.equal(grouped[0]?.threadId, 'th-esc');
  assert.equal(grouped[0]?.pendingEscalationCount, 1);
  assert.equal(grouped[0]?.rejectedStaleCount, 1);
  assert.equal(grouped[0]?.hasWorkerDone, false);
  assert.equal(grouped[1]?.threadId, 'th-ask');
  assert.equal(grouped[2]?.threadId, 'th-done');
  assert.equal(grouped[2]?.hasWorkerDone, true);

  assert.equal(isStaleAuthorityError('stale_lifecycle_authority: incarnation mismatch'), true);
  assert.equal(isStaleAuthorityError(new Error('STALE_LIFECYCLE_AUTHORITY: session')), true);
  assert.equal(isStaleAuthorityError({ message: 'stale_lifecycle_authority: pane' }), true);
  assert.equal(isStaleAuthorityError('ordinary error'), false);

  const parsed = parseMailboxBody(sampleMessages[0].bodyJson);
  assert.equal(parsed.summary, 'Need schema choice');
  assert.equal(parsed.detail, 'SQLite vs JSON');
  assert.equal(parsed.hasStructuredDetails, true);
  assert.deepEqual(JSON.parse(buildMailboxReplyBodyJson('  Proceed with SQLite  ')), {
    text: 'Proceed with SQLite',
  });

  // 2. Host tools registered & fail-closed outside desktop Tauri runtime
  const toolNames = new Set(ROCKETX_DYNAMIC_TOOLS.map((item) => item.name));
  assert.ok(toolNames.has('dispatch_mailbox_list'));
  assert.ok(toolNames.has('dispatch_mailbox_send'));

  const listTool = ROCKETX_DYNAMIC_TOOLS.find((item) => item.name === 'dispatch_mailbox_list');
  const sendTool = ROCKETX_DYNAMIC_TOOLS.find((item) => item.name === 'dispatch_mailbox_send');
  assert.ok((listTool?.description ?? '').length > 0);
  assert.ok((sendTool?.description ?? '').length > 0);

  const listRes = await executeRocketxDynamicTool({
    threadId: 't-1',
    turnId: 'turn-1',
    callId: 'c-1',
    namespace: null,
    tool: 'dispatch_mailbox_list',
    arguments: { limit: 10 },
  });
  assert.equal(listRes.success, false);

  const sendRes = await executeRocketxDynamicTool({
    threadId: 't-1',
    turnId: 'turn-1',
    callId: 'c-2',
    namespace: null,
    tool: 'dispatch_mailbox_send',
    arguments: {
      taskId: 'task-1',
      dispatchId: 'disp-1',
      kind: 'ask',
      senderId: 'worker:1',
      recipientId: 'human:operator',
      bodyJson: '{"text":"ping"}',
    },
  });
  assert.equal(sendRes.success, false);

  // 3. Rust SQLite WAL + fenced lifecycle commands registered in main.rs
  const mainRs = readFileSync('apps/desktop/src-tauri/src/main.rs', 'utf8');
  assert.match(mainRs, /\bmod dispatch_mailbox;/);
  assert.match(mainRs, /dispatch_mailbox::butler_mailbox_register_dispatch,/);
  assert.match(mainRs, /dispatch_mailbox::butler_mailbox_send,/);
  assert.match(mainRs, /dispatch_mailbox::butler_mailbox_list,/);
  assert.match(mainRs, /dispatch_mailbox::butler_mailbox_reply,/);

  const mailboxRs = readFileSync('apps/desktop/src-tauri/src/dispatch_mailbox.rs', 'utf8');
  assert.match(mailboxRs, /PRAGMA busy_timeout = 5000/);
  assert.match(mailboxRs, /PRAGMA journal_mode = WAL/);
  assert.match(mailboxRs, /PRAGMA synchronous = NORMAL/);
  assert.match(mailboxRs, /PRAGMA foreign_keys = ON/);
  assert.match(mailboxRs, /rejected_stale/);
  assert.match(mailboxRs, /stale_lifecycle_authority:/);
  assert.match(mailboxRs, /TransactionBehavior::Immediate/);

  // 4. IPC wrappers + NeedsYouDrawer dock mount preserving React hook order
  const desktopCommands = readFileSync('apps/web/src/platform/desktopCommands.ts', 'utf8');
  assert.match(desktopCommands, /export async function registerDispatchMailboxAuthority\b/);
  assert.match(desktopCommands, /export async function sendDispatchMailboxMessage\b/);
  assert.match(desktopCommands, /export async function listDispatchMailboxMessages\b/);
  assert.match(desktopCommands, /export async function replyDispatchMailboxMessage\b/);

  const needsYou = readFileSync('apps/web/src/components/NeedsYouDrawer.tsx', 'utf8');
  assert.match(needsYou, /import DispatchMailboxDockSection from '\.\/DispatchMailboxDockSection';/);
  assert.match(needsYou, /<DispatchMailboxDockSection\b/);
  const needsYouEarlyReturn = needsYou.indexOf('if (!open) return null;');
  assert.ok(needsYouEarlyReturn > 0);
  assert.doesNotMatch(needsYou.slice(needsYouEarlyReturn), /\buse(State|Effect|Memo|Callback|Ref)\(/);
});

test('Wave 2 Item 8: Tightened DSM line-budget ratchets, zero render-path JSON.stringify, extracted subcomponents, and 1:1 i18n parity', async () => {
  // 1. DP1 registration & tightened line budgets
  const archScript = readFileSync('scripts/check-architecture-boundaries.mjs', 'utf8');
  assert.ok(archScript.includes("'lib/ptyDaemon.ts'"));
  assert.ok(archScript.includes("'lib/dispatchMailbox.ts'"));
  assert.equal(COMPONENT_LINE_BUDGETS.get('components/WorkKanbanBoard.tsx'), 850);
  assert.equal(COMPONENT_LINE_BUDGETS.get('components/WorkCardPortal.tsx'), 990);
  assert.equal(COMPONENT_LINE_BUDGETS.get('components/ButlerConversation.tsx'), 1780);
  assert.equal(COMPONENT_LINE_BUDGETS.get('components/AcpWorkspaceSurface.tsx'), 1660);

  // Actual repo components pass tightened budgets cleanly
  const liveBudgetViolations = await scanComponentLineBudgets();
  assert.deepEqual(liveBudgetViolations, []);

  // Synthetic oversize component triggers ratchet failure deterministically
  const sandbox = await mkdtemp(join(tmpdir(), 'rcx-w2-ratchet-'));
  try {
    const compDir = join(sandbox, 'components');
    await mkdir(compDir, { recursive: true });
    const bloatedSource = Array.from({ length: 1005 }, (_, i) => `const line_${i} = ${i};`).join('\n');
    await writeFile(join(compDir, 'WorkCardPortal.tsx'), bloatedSource, 'utf8');
    assert.equal(countNonEmptyNonCommentLines(bloatedSource), 1005);
    const violations = await scanComponentLineBudgets(sandbox);
    assert.equal(violations.length, 1);
    assert.match(violations[0].file, /WorkCardPortal\.tsx/);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }

  // 2. Zero JSON.stringify & zero broad useWorkLedger() destructuring in WorkKanbanBoard & WorkCardPortal
  const kanbanSrc = readFileSync('apps/web/src/components/WorkKanbanBoard.tsx', 'utf8');
  const portalSrc = readFileSync('apps/web/src/components/WorkCardPortal.tsx', 'utf8');
  assert.doesNotMatch(kanbanSrc, /\bJSON\.stringify\s*\(/);
  assert.doesNotMatch(portalSrc, /\bJSON\.stringify\s*\(/);
  assert.doesNotMatch(kanbanSrc, /\buseWorkLedger\(\s*\)/);
  assert.doesNotMatch(portalSrc, /\buseWorkLedger\(\s*\)/);

  // 3. Collision-free length-prefixed composite keys & structural snapshot equality
  assert.notEqual(
    encodeCompositeKey(['a|b', 'c']),
    encodeCompositeKey(['a', 'b|c']),
  );
  assert.notEqual(
    encodeCompositeKey([null, '1']),
    encodeCompositeKey([undefined, '1']),
  );
  assert.equal(
    areNativeWorkSnapshotsEqual(undefined, undefined),
    true,
  );

  // 4. All 8 cohesive extracted sibling modules exist
  for (const rel of [
    'apps/web/src/components/workSnapshotEquality.ts',
    'apps/web/src/components/WorkCardPortalExecutionSettings.tsx',
    'apps/web/src/components/WorkCardPortalEvidenceTab.tsx',
    'apps/web/src/components/WorkCardPortalTimelineTab.tsx',
    'apps/web/src/components/ButlerConversationCards.tsx',
    'apps/web/src/components/ButlerConversationNotices.tsx',
    'apps/web/src/components/AcpExecutorManagerDrawer.tsx',
    'apps/web/src/components/AcpTaskDetailsDrawer.tsx',
  ]) {
    assert.ok(existsSync(rel), `Missing extracted sibling module: ${rel}`);
  }

  // 5. Wave 2 i18n keys exist in both zh-CN and en-US with non-empty strings
  for (const key of [
    'agent.hostTools.tool.dispatch_mailbox_list',
    'agent.hostTools.tool.dispatch_mailbox_send',
    'agent.ptyDaemon.title',
    'agent.ptyDaemon.ensureBtn',
    'agent.ptyDaemon.detachAllBtn',
    'agent.executionHost.title',
    'agent.executionHost.failClosedBadge',
    'agent.executionHost.probeBtn',
    'agent.dispatchMailbox.title',
    'agent.dispatchMailbox.staleAuditTag',
    'agent.dispatchMailbox.needsYouTabInbox',
    'agent.dispatchMailbox.needsYouTabMailbox',
  ] as const) {
    assert.ok(zhCN[key].trim().length > 0, `Missing zh-CN i18n key: ${key}`);
    assert.ok(enUS[key].trim().length > 0, `Missing en-US i18n key: ${key}`);
  }

  // 6. Full MIT Axiomatic Design Matrix remains 100% clean
  const dsm = await scanAxiomaticDesignMatrix();
  assert.deepEqual(dsm.runtimeStaticCycles, []);
  assert.deepEqual(dsm.storeCycles, []);
  assert.deepEqual(dsm.dsmViolations, []);
});
