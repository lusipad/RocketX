import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildAppExitParkInput,
  detectCliPtyProvider,
} from '../../apps/web/src/components/AppCloseSurvivalBridge';
import {
  collectAllPaneTabs,
  findFirstBranch,
  findSecondaryLeaf,
} from '../../apps/web/src/lib/splitLayout';
import { listenDesktopAppExitRequested } from '../../apps/web/src/platform/desktopEvents';
import { useSplitWorkbench } from '../../apps/web/src/stores/splitWorkbench';
import { scanAxiomaticDesignMatrix } from '../check-architecture-boundaries.mjs';

const acpBridgeModulePromise = import(
  pathToFileURL(path.resolve('apps/desktop/src-tauri/src/acp_bridge.mjs')).href
);

function startMockLoopbackServer(
  handler: (
    req: http.IncomingMessage,
    body: Record<string, unknown>,
    res: http.ServerResponse,
  ) => void,
): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          parsed = {};
        }
        handler(req, parsed, res);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral loopback port'));
        return;
      }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

test('Wave 1 Item 1: WorkDiffDrawer dockable mode, ButlerSplitStage useT() wiring, and ButlerConversation multi-tab split docking', () => {
  // 1. WorkDiffDrawer supports docked/onToggleDock, full-bleed layout, and disables Escape close while docked
  const workDiff = readFileSync('apps/web/src/components/WorkDiffDrawer.tsx', 'utf8');
  assert.match(workDiff, /docked\?:\s*boolean;/);
  assert.match(workDiff, /onToggleDock\?:\s*\(\)\s*=>\s*void;/);
  assert.match(workDiff, /if\s*\(!open\s*\|\|\s*docked\)\s*return;/);
  assert.match(workDiff, /flex h-full w-full min-h-0 flex-col bg-surface-2/);
  assert.match(workDiff, /t\('agent\.splitWorkbench\.undockToOverlay'\)/);
  assert.match(workDiff, /t\('agent\.splitWorkbench\.dockToSplit'\)/);
  assert.match(workDiff, /<PanelRightClose\b/);
  assert.match(workDiff, /if\s*\(!docked\)\s*onClose\(\);/);

  // 2. ButlerSplitStage wires useT() across all 12 agent.splitWorkbench.* keys with zero hardcoded Chinese defaults
  const splitStage = readFileSync('apps/web/src/components/ButlerSplitStage.tsx', 'utf8');
  assert.match(splitStage, /import\s*\{\s*useT\s*\}\s*from\s*'\.\.\/i18n';/);
  assert.match(splitStage, /const\s+t\s*=\s*useT\(\);/);
  assert.doesNotMatch(splitStage, /DEFAULT_LABELS/);
  assert.doesNotMatch(splitStage, /[\u4e00-\u9fff]/);
  for (const key of [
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
  ]) {
    assert.ok(splitStage.includes(key), `ButlerSplitStage missing i18n key: ${key}`);
  }
  assert.match(splitStage, /resolveTabTitle/);
  assert.match(splitStage, /getDefaultPaneTitle/);

  // 3. ButlerConversation renders both diff & terminal tabs inside ButlerSplitStage with live PTY handoff
  const butlerConv = readFileSync('apps/web/src/components/ButlerConversation.tsx', 'utf8');
  assert.match(butlerConv, /<ButlerSplitStage\b/);
  assert.match(butlerConv, /renderPane=\{\(tab\)\s*=>/);
  assert.match(butlerConv, /tab\.kind === 'terminal'/);
  assert.match(butlerConv, /tab\.kind === 'diff'/);
  assert.match(butlerConv, /renderDiffDrawer\(true\)/);
  assert.match(butlerConv, /renderDiffDrawer\(false\)/);
  assert.match(butlerConv, /toggleSplitDock\('diff',\s*docked \? 'overlay' : 'split'\)/);
  assert.match(butlerConv, /terminalHandoffRef/);

  // 4. Multi-tab behavioral verification in useSplitWorkbench store (terminal + diff coexisting in secondary leaf)
  const ws = 'd:/Repos/rocketchatx-w1-multi-tab';
  const store = useSplitWorkbench.getState();
  store.resetLayout(ws);
  store.setActiveDockMode('overlay');

  store.dockPane(ws, { id: 'terminal', kind: 'terminal', title: 'Terminal', closable: true }, 'horizontal');
  assert.equal(useSplitWorkbench.getState().activeDockMode, 'split');
  store.dockPane(ws, { id: 'diff', kind: 'diff', title: 'Diff', closable: true }, 'horizontal');

  const secondaryAfterBoth = findSecondaryLeaf(useSplitWorkbench.getState().getLayout(ws));
  assert.ok(secondaryAfterBoth);
  assert.equal(secondaryAfterBoth.tabs.length, 2);
  assert.equal(secondaryAfterBoth.activeTabId, 'diff');
  assert.deepEqual(
    secondaryAfterBoth.tabs.map((tab) => tab.kind),
    ['terminal', 'diff'],
  );

  // Switch active tab back to terminal, close diff, verify split stays open with saved ratio
  const branch = findFirstBranch(useSplitWorkbench.getState().getLayout(ws));
  assert.ok(branch);
  useSplitWorkbench.getState().resizeSplit(ws, branch.id, 0.62);
  useSplitWorkbench.getState().focusTab(ws, secondaryAfterBoth.id, 'terminal');
  assert.equal(findSecondaryLeaf(useSplitWorkbench.getState().getLayout(ws))?.activeTabId, 'terminal');

  useSplitWorkbench.getState().closePane(ws, 'diff');
  const afterCloseDiff = useSplitWorkbench.getState().getLayout(ws);
  assert.equal(findFirstBranch(afterCloseDiff)?.ratio, 0.62);
  assert.equal(collectAllPaneTabs(afterCloseDiff).length, 2);

  useSplitWorkbench.getState().closePane(ws, 'terminal');
  assert.equal(useSplitWorkbench.getState().getLayout(ws).type, 'leaf');
  useSplitWorkbench.getState().resetLayout(ws);
});

test('Wave 1 Item 2: ACP bridge loopback /hook/permission + lifecycle hooks, acp.rs env injection, and AcpWorkspaceSurface split docking', async () => {
  const {
    isLoopbackHookUrl,
    emitHookLifecycleEvent,
    requestToolHookPermission,
  } = await acpBridgeModulePromise;

  // 1. Loopback URL validation rejects remote hosts, userinfo, & non-HTTP schemes
  assert.ok(isLoopbackHookUrl('http://127.0.0.1:43210/hook/permission'));
  assert.ok(isLoopbackHookUrl('http://localhost:43210/hook'));
  assert.ok(isLoopbackHookUrl('http://[::1]:43210/hook'));
  assert.equal(isLoopbackHookUrl('http://user:pass@127.0.0.1:43210/hook'), null);
  assert.equal(isLoopbackHookUrl('https://127.0.0.1:43210/hook'), null);
  assert.equal(isLoopbackHookUrl('http://192.168.1.20:43210/hook'), null);
  assert.equal(isLoopbackHookUrl('http://example.com/hook'), null);
  assert.equal(isLoopbackHookUrl(''), null);

  // 2. Live loopback HTTP verification for /hook/permission & /hook lifecycle events
  const secretToken = 'w1-test-hook-token-9f2a';
  const receivedLifecycle: Array<{ token: string | undefined; body: Record<string, unknown> }> = [];
  let nextDecision: 'allow' | 'deny' | 'hold' = 'allow';
  const heldResponses: http.ServerResponse[] = [];

  const server = await startMockLoopbackServer((req, body, res) => {
    const token = typeof req.headers['x-rocketx-hook-token'] === 'string'
      ? req.headers['x-rocketx-hook-token']
      : undefined;
    if (token !== secretToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.url === '/hook') {
      receivedLifecycle.push({ token, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/hook/permission') {
      if (nextDecision === 'hold') {
        heldResponses.push(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ decision: nextDecision, reason: `decision:${nextDecision}` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const env = {
      ROCKETX_HOOK_URL: `${server.baseUrl}/hook`,
      ROCKETX_HOOK_PERMISSION_URL: `${server.baseUrl}/hook/permission`,
      ROCKETX_HOOK_TOKEN: secretToken,
    };

    // Allow path
    nextDecision = 'allow';
    const allowRes = await requestToolHookPermission(
      {
        provider: 'acp:codex',
        sessionId: 'sess-1',
        workspaceRoot: 'd:/Repos/rocketchatx',
        toolName: 'codex:exec',
        message: 'Run unit tests',
      },
      { env, timeoutMs: 2_000 },
    );
    assert.equal(allowRes.handled, true);
    assert.equal(allowRes.allowed, true);
    assert.equal(allowRes.fallback, false);

    // Deny path
    nextDecision = 'deny';
    const denyRes = await requestToolHookPermission(
      {
        provider: 'acp:claude',
        sessionId: 'sess-2',
        workspaceRoot: 'd:/Repos/rocketchatx',
        toolName: 'claude:turn',
        message: 'Edit file',
      },
      { env, timeoutMs: 2_000 },
    );
    assert.equal(denyRes.handled, true);
    assert.equal(denyRes.allowed, false);
    assert.equal(denyRes.fallback, false);

    // Bad token -> fail-open fallback to ACP request_permission
    const badTokenRes = await requestToolHookPermission(
      { provider: 'acp:codex', toolName: 'codex:exec' },
      { env: { ...env, ROCKETX_HOOK_TOKEN: 'wrong-token' }, timeoutMs: 2_000 },
    );
    assert.equal(badTokenRes.handled, false);
    assert.equal(badTokenRes.fallback, true);

    // Unconfigured -> fail-open fallback
    const unconfiguredRes = await requestToolHookPermission(
      { provider: 'acp:codex', toolName: 'codex:exec' },
      { env: {}, timeoutMs: 2_000 },
    );
    assert.equal(unconfiguredRes.handled, false);
    assert.equal(unconfiguredRes.fallback, true);

    // AbortSignal cancellation while permission request is held
    nextDecision = 'hold';
    const abortController = new AbortController();
    const pendingHold = requestToolHookPermission(
      { provider: 'acp:codex', toolName: 'codex:exec' },
      { env, timeoutMs: 5_000, signal: abortController.signal },
    );
    setTimeout(() => abortController.abort(), 40);
    const cancelledRes = await pendingHold;
    assert.equal(cancelledRes.handled, true);
    assert.equal(cancelledRes.allowed, false);
    assert.equal(cancelledRes.cancelled, true);

    // Lifecycle hook emission
    const okTurnStart = await emitHookLifecycleEvent(
      {
        provider: 'acp:codex',
        sessionId: 'sess-1',
        workspaceRoot: 'd:/Repos/rocketchatx',
        event: 'TurnStart',
        state: 'working',
      },
      { env, timeoutMs: 2_000 },
    );
    const okPreTool = await emitHookLifecycleEvent(
      {
        provider: 'acp:codex',
        sessionId: 'sess-1',
        workspaceRoot: 'd:/Repos/rocketchatx',
        event: 'PreToolUse',
        toolName: 'bash',
      },
      { env, timeoutMs: 2_000 },
    );
    const okStop = await emitHookLifecycleEvent(
      {
        provider: 'acp:codex',
        sessionId: 'sess-1',
        workspaceRoot: 'd:/Repos/rocketchatx',
        event: 'Stop',
        state: 'done',
      },
      { env, timeoutMs: 2_000 },
    );
    assert.equal(okTurnStart, true);
    assert.equal(okPreTool, true);
    assert.equal(okStop, true);
    assert.deepEqual(
      receivedLifecycle.map((item) => item.body.event),
      ['TurnStart', 'PreToolUse', 'Stop'],
    );
  } finally {
    for (const held of heldResponses) {
      try {
        held.destroy();
      } catch {
        // ignore cleanup errors
      }
    }
    await server.close();
  }

  // 3. Static verification of acp_bridge.mjs lifecycle hooks, acp.rs env injection, and AcpWorkspaceSurface split docking
  const acpBridgeSrc = readFileSync('apps/desktop/src-tauri/src/acp_bridge.mjs', 'utf8');
  assert.match(acpBridgeSrc, /ensureToolPermission/);
  assert.match(acpBridgeSrc, /ensureTurnPermission/);
  assert.match(acpBridgeSrc, /emitHookEvent\([\s\S]*?'TurnStart'/);
  assert.match(acpBridgeSrc, /emitHookEvent\([\s\S]*?'PreToolUse'/);
  assert.match(acpBridgeSrc, /emitHookEvent\([\s\S]*?'Stop'/);

  const acpRs = readFileSync('apps/desktop/src-tauri/src/acp.rs', 'utf8');
  assert.match(acpRs, /fn collect_acp_process_env\b/);
  assert.match(acpRs, /crate::agent_hooks::current_hook_env\(&start_app\)/);
  assert.match(acpRs, /crate::agent_accounts::active_profile_env_for_pty\(&start_app\)/);
  assert.match(acpRs, /"ROCKETX_HOOK_URL"/);
  assert.match(acpRs, /"ROCKETX_HOOK_PERMISSION_URL"/);
  assert.match(acpRs, /"ROCKETX_HOOK_TOKEN"/);
  assert.match(acpRs, /"ROCKETX_WORKSPACE_ROOT"/);
  assert.match(acpRs, /collect_acp_process_env_injects_hook_and_account_env_with_safe_precedence/);

  const acpSurface = readFileSync('apps/web/src/components/AcpWorkspaceSurface.tsx', 'utf8');
  assert.match(acpSurface, /<ButlerSplitStage\b/);
  assert.match(acpSurface, /acpTerminalHandoffRef/);
  assert.match(acpSurface, /handoffTabsRef=\{acpTerminalHandoffRef\}/);
  assert.match(acpSurface, /toggleAcpDock\('terminal',\s*docked \? 'overlay' : 'split'\)/);
  assert.match(acpSurface, /toggleAcpDock\('diff',\s*docked \? 'overlay' : 'split'\)/);
  assert.match(acpSurface, /renderPane=\{\(tab\)\s*=>/);
  assert.match(acpSurface, /activeSession\.preset\s*\?\?\s*''/);
});

test('Wave 1 Item 3: Claude pointer wrappers, rate_limit_headers allowlist, PTY PATH prepend, and ButlerQuotaQuickPill sidebar mount', () => {
  // 1. agent_accounts.rs POSIX + Windows pointer wrappers & safe rate_limit_headers.json ingestion
  const accountsRs = readFileSync('apps/desktop/src-tauri/src/agent_accounts.rs', 'utf8');
  assert.match(accountsRs, /fn ensure_claude_pointer_wrappers_in_root\b/);
  assert.match(accountsRs, /fn build_posix_claude_wrapper_script\b/);
  assert.match(accountsRs, /fn build_posix_claude_init_script\b/);
  assert.match(accountsRs, /fn build_windows_claude_cmd_script\b/);
  assert.match(accountsRs, /fn build_windows_claude_ps1_init_script\b/);
  assert.match(accountsRs, /"ROCKETX_CLAUDE_WRAPPER_BIN"/);
  assert.match(accountsRs, /"ROCKETX_CLAUDE_WRAPPER_SH"/);
  assert.match(accountsRs, /"ROCKETX_CLAUDE_WRAPPER_PS1"/);
  assert.match(accountsRs, /from_mode\(0o700\)/);
  assert.match(accountsRs, /rate_limit_headers\.json/);
  assert.match(accountsRs, /fn is_allowed_rate_limit_header_key\b/);
  assert.match(accountsRs, /"anthropic-ratelimit-"/);
  assert.match(accountsRs, /"x-ratelimit-"/);
  assert.match(accountsRs, /"retry-after"/);
  assert.match(accountsRs, /"retry-after-ms"/);
  assert.match(accountsRs, /claude_pointer_wrappers_generate_posix_and_windows_shims_without_recursion/);
  assert.match(accountsRs, /quota_probe_ingests_rate_limit_headers_safely_without_leaking_secrets/);

  // 2. pty_terminal.rs PATH prepend & deduplication
  const ptyRs = readFileSync('apps/desktop/src-tauri/src/pty_terminal.rs', 'utf8');
  assert.match(ptyRs, /fn prepend_dir_to_path\b/);
  assert.match(ptyRs, /fn apply_profile_env_to_pty_command\b/);
  assert.match(ptyRs, /"ROCKETX_CLAUDE_WRAPPER_BIN"/);
  assert.match(ptyRs, /cmd\.env_remove\("Path"\)/);
  assert.match(ptyRs, /prepend_path_dir_uses_platform_separator_and_deduplicates_wrapper_bin/);

  // 3. ButlerQuotaQuickPill zero-polling design & sidebar mount in ButlerConversationHistory
  const quickPill = readFileSync('apps/web/src/components/ButlerQuotaQuickPill.tsx', 'utf8');
  assert.match(quickPill, /export function ButlerQuotaQuickPill\b/);
  assert.match(quickPill, /useAgentQuota/);
  assert.match(quickPill, /computeSoonestBoundaryDelayMs/);
  assert.match(quickPill, /isRetryAfterActive/);
  assert.match(quickPill, /selectAgentAccountProfile/);
  assert.match(quickPill, /probeAgentQuotas/);
  assert.doesNotMatch(quickPill, /\bsetInterval\s*\(/);

  const historyUi = readFileSync('apps/web/src/components/ButlerConversationHistory.tsx', 'utf8');
  assert.match(historyUi, /import ButlerQuotaQuickPill from '\.\/ButlerQuotaQuickPill';/);
  assert.match(historyUi, /<ButlerQuotaQuickPill\b[\s\S]*?placement="top"/);
  assert.match(historyUi, /desktopRuntime\s*\?\s*\(\s*<ButlerQuotaQuickPill\b/);
  // Re-verify ui-visual-harmony guardrails stay intact on ButlerConversationHistory
  assert.doesNotMatch(historyUi, /\b(today|memory|paper|manage)\b/i);
  assert.match(historyUi, /h-\[52px\]\s+min-h-\[52px\]/);
  assert.match(historyUi, /className="rx-compose-new" aria-label=\{t\('butler\.history\.newConversation'\)\}[\s\S]*?<span>\{t\('nav\.workspace\.new'\)\}<\/span>/);
});

test('Wave 1 Item 4: SleepingSessionsBar full useT() wiring, event-based desktop exit guard, and AppCloseSurvivalBridge in ButlerPage', async () => {
  // 1. SleepingSessionsBar uses useT() for all 20 sessionSurvival keys + kanban time keys, with zero hardcoded Chinese
  const sleepingBar = readFileSync('apps/web/src/components/SleepingSessionsBar.tsx', 'utf8');
  assert.match(sleepingBar, /import\s*\{\s*useT,\s*type TranslateFn\s*\}\s*from\s*'\.\.\/i18n';/);
  assert.match(sleepingBar, /const\s+t\s*=\s*useT\(\);/);
  assert.doesNotMatch(sleepingBar, /[\u4e00-\u9fff]/);
  for (const key of [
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
    'agent.kanban.time.justNow',
    'agent.splitWorkbench.pane.terminal',
  ]) {
    assert.ok(sleepingBar.includes(key), `SleepingSessionsBar missing i18n key: ${key}`);
  }

  // 2. desktopEvents.ts uses safeListen('butler-app-exit-requested') and NEVER touches getCurrentWindow().onCloseRequested
  const desktopEvents = readFileSync('apps/web/src/platform/desktopEvents.ts', 'utf8');
  assert.match(desktopEvents, /export function listenDesktopAppExitRequested\b/);
  assert.match(desktopEvents, /'butler-app-exit-requested'/);
  assert.doesNotMatch(desktopEvents, /onCloseRequested/);
  assert.doesNotMatch(desktopEvents, /@tauri-apps\/api\/window/);

  const noopUnlisten = await listenDesktopAppExitRequested(() => {});
  assert.equal(typeof noopUnlisten, 'function');
  assert.doesNotThrow(() => noopUnlisten());

  // 3. desktopCommands.ts exposes confirmDesktopAppExit -> butler_confirm_app_exit, and main.rs gates real exits cleanly
  const desktopCommands = readFileSync('apps/web/src/platform/desktopCommands.ts', 'utf8');
  assert.match(desktopCommands, /export async function confirmDesktopAppExit\b/);
  assert.match(desktopCommands, /invoke\('butler_confirm_app_exit'\)/);

  const mainRs = readFileSync('apps/desktop/src-tauri/src/main.rs', 'utf8');
  assert.match(mainRs, /static APP_EXIT_CONFIRMED:\s*AtomicBool/);
  assert.match(mainRs, /static LAST_EXIT_PROMPT_MS:\s*AtomicU64/);
  assert.match(mainRs, /fn butler_confirm_app_exit\(/);
  assert.match(mainRs, /butler_confirm_app_exit,/);
  assert.match(mainRs, /fn try_defer_app_exit\(/);
  assert.match(mainRs, /has_live_sessions\(\)/);
  assert.match(mainRs, /"butler-app-exit-requested"/);
  assert.match(mainRs, /if TRAY_AVAILABLE\.load\(Ordering::Relaxed\)/);

  // 4. AppCloseSurvivalBridge CLI PTY detection, auto-park record generation, and ButlerPage mounting
  assert.equal(detectCliPtyProvider('claude'), 'claude');
  assert.equal(detectCliPtyProvider('C:\\Users\\dev\\.local\\bin\\claude.cmd'), 'claude');
  assert.equal(detectCliPtyProvider('/usr/local/bin/codex'), 'codex');
  assert.equal(detectCliPtyProvider('codex.exe'), 'codex');
  assert.equal(detectCliPtyProvider('pi.cmd'), 'pi');
  assert.equal(detectCliPtyProvider('pwsh.exe'), null);
  assert.equal(detectCliPtyProvider('/bin/zsh'), null);
  assert.equal(detectCliPtyProvider(null), null);

  const parked = buildAppExitParkInput({
    terminalId: 'butler-pty-7',
    workspaceRoot: 'd:/Repos/rocketchatx',
    cwd: 'd:/Repos/rocketchatx',
    command: 'C:\\bin\\claude.cmd',
    exited: false,
    exitCode: null,
    createdAt: 1_700_000_000_000,
  });
  assert.ok(parked);
  assert.equal(parked.id, 'app-exit-butler-pty-7');
  assert.equal(parked.provider, 'claude');
  assert.equal(parked.reason, 'app_exit');
  assert.equal(parked.command, 'claude.cmd');

  // Exited PTYs and plain interactive shells are not auto-parked
  assert.equal(
    buildAppExitParkInput({
      terminalId: 'butler-pty-8',
      workspaceRoot: 'd:/Repos/rocketchatx',
      cwd: 'd:/Repos/rocketchatx',
      command: 'claude',
      exited: true,
      exitCode: 0,
      createdAt: 1_700_000_000_000,
    }),
    null,
  );
  assert.equal(
    buildAppExitParkInput({
      terminalId: 'butler-pty-9',
      workspaceRoot: 'd:/Repos/rocketchatx',
      cwd: 'd:/Repos/rocketchatx',
      command: 'pwsh.exe',
      exited: false,
      exitCode: null,
      createdAt: 1_700_000_000_000,
    }),
    null,
  );

  const closeBridge = readFileSync('apps/web/src/components/AppCloseSurvivalBridge.tsx', 'utf8');
  assert.match(closeBridge, /listenDesktopAppExitRequested/);
  assert.match(closeBridge, /confirmDesktopAppExit/);
  assert.match(closeBridge, /listActivePtys/);
  assert.match(closeBridge, /shouldGuardAppExit/);
  assert.match(closeBridge, /upsertSleepingSession/);

  const butlerPage = readFileSync('apps/web/src/pages/ButlerPage.tsx', 'utf8');
  assert.match(butlerPage, /import AppCloseSurvivalBridge from '\.\.\/components\/AppCloseSurvivalBridge';/);
  assert.match(butlerPage, /<AppCloseSurvivalBridge\s*\/>/);

  // 5. MIT Axiomatic Design DSM remains 100% clean across all Wave 1 changes
  const dsm = await scanAxiomaticDesignMatrix();
  assert.deepEqual(dsm.runtimeStaticCycles, []);
  assert.deepEqual(dsm.storeCycles, []);
  assert.deepEqual(dsm.dsmViolations, []);
});
