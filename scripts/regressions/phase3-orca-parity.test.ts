import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildHookPreviewSnippet,
  CLAUDE_MANAGED_HOOK_EVENTS,
  CODEX_MANAGED_HOOK_EVENTS,
  HOOK_PRECEDENCE_STALE_MS,
  ROCKETX_MANAGED_HOOK_TAG,
  summarizeHookInstallHealth,
  type AgentHooksInstallStatus,
} from '../../apps/web/src/lib/agentHookInstall';
import {
  assertFailClosedHostDispatch,
  detectWslPath,
  formatShortSha256,
  parseCursorEnvironmentJson,
  parseDevcontainerJson,
  parseExecutionHost,
  parseRocketxWorkspaceJson,
  stripJsoncComments,
} from '../../apps/web/src/lib/workspaceSetup';
import {
  assertDispatchDepthAllowed,
  DISPATCH_STALE_THRESHOLD,
  evaluateBaseDrift,
  GroupTurnLock,
  hasLifecycleAuthority,
  NESTED_WORKER_MAX_DEPTH,
} from '../../apps/web/src/lib/orchestrationFence';
import {
  evaluatePrWatchpointTrigger,
  OWN_EVENT_KINDS,
  PR_WATCH_EVENT_KINDS,
} from '../../apps/web/src/lib/prWatchpoint';
import {
  computeNextBoundaryDelayMs,
  computeRetryAfterDelayMs,
  computeSoonestBoundaryDelayMs,
  formatQuotaCountdown,
  getQuotaSeverity,
  isQuotaCritical,
  isQuotaWarning,
  isRetryAfterActive,
  normalizeQuotaWindow,
} from '../../apps/web/src/lib/agentQuota';
import {
  computeTidyUpMaxRetirements,
  isProtectedMemoryEntry,
  selectBoundedRetirementIds,
  TIDY_UP_OPS_MAX_LOSS,
} from '../../apps/web/src/agent/butlerDream';
import { validateSuperAgentDispatchPreflight } from '../../apps/web/src/agent/superAgentBridge';
import { useButlerCognition } from '../../apps/web/src/stores/butlerCognition';
import {
  buildButlerSoulMemoryPreamble,
  formatMemoryRecallPromptBlock,
  type ButlerMemoryEntry,
} from '../../apps/web/src/stores/butlerMemory';
import { useAgentQuota } from '../../apps/web/src/stores/agentQuota';
import { enUS } from '../../apps/web/src/i18n/locales/en-US';
import { zhCN } from '../../apps/web/src/i18n/locales/zh-CN';
import { scanAxiomaticDesignMatrix } from '../check-architecture-boundaries.mjs';

test('Pillar 1: Managed CLI hooks health summary and merge preview contracts', () => {
  assert.equal(HOOK_PRECEDENCE_STALE_MS, 120_000);
  assert.equal(ROCKETX_MANAGED_HOOK_TAG, 'rocketx-managed-hook');
  assert.deepEqual([...CLAUDE_MANAGED_HOOK_EVENTS], [
    'PreToolUse',
    'Stop',
    'Notification',
    'PermissionRequest',
  ]);
  assert.deepEqual([...CODEX_MANAGED_HOOK_EVENTS], [
    'PreToolUse',
    'Stop',
    'PermissionRequest',
    'UserPromptSubmit',
  ]);

  assert.equal(summarizeHookInstallHealth(null).level, 'not_installed');

  const readyStatus: AgentHooksInstallStatus = {
    workspaceRoot: 'd:/Repos/rocketchatx',
    checkedAtMs: 1_700_000_000_000,
    providers: [
      {
        provider: 'claude',
        displayName: 'Claude Code',
        installed: true,
        partial: false,
        configPath: '~/.claude/settings.json',
        configExists: true,
        backupPath: '~/.claude/settings.json.rocketx.bak',
        installedEvents: [...CLAUDE_MANAGED_HOOK_EVENTS],
        expectedEvents: [...CLAUDE_MANAGED_HOOK_EVENTS],
        workspaceTrusted: true,
        trustConfigPath: '~/.claude.json',
        error: null,
      },
      {
        provider: 'codex',
        displayName: 'Codex CLI',
        installed: true,
        partial: false,
        configPath: '~/.codex/hooks.json',
        configExists: true,
        backupPath: null,
        installedEvents: [...CODEX_MANAGED_HOOK_EVENTS],
        expectedEvents: [...CODEX_MANAGED_HOOK_EVENTS],
        workspaceTrusted: false,
        trustConfigPath: '~/.codex/config.toml',
        error: null,
      },
    ],
  };

  const readySummary = summarizeHookInstallHealth(readyStatus);
  assert.equal(readySummary.level, 'ready');
  assert.equal(readySummary.allHooksInstalled, true);
  assert.equal(readySummary.allWorkspacesTrusted, false);
  assert.equal(readySummary.trustedCount, 1);
  assert.equal(readySummary.untrustedCount, 1);

  const errorSummary = summarizeHookInstallHealth({
    ...readyStatus,
    providers: [
      { ...readyStatus.providers[0], installed: false, error: 'malformed json' },
      readyStatus.providers[1],
    ],
  });
  assert.equal(errorSummary.level, 'error');
  assert.equal(errorSummary.errorCount, 1);

  const claudePreview = JSON.parse(
    buildHookPreviewSnippet('claude', { platform: 'windows' }),
  ) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> };
  assert.equal(claudePreview.hooks.PreToolUse[0].matcher, '*');
  assert.equal(claudePreview.hooks.Stop[0].matcher, undefined);
  assert.match(claudePreview.hooks.PermissionRequest[0].hooks[0].command, /rocketx-managed-hook\.ps1/);

  const codexPreview = JSON.parse(
    buildHookPreviewSnippet('codex', { platform: 'posix' }),
  ) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> };
  assert.ok(codexPreview.hooks.UserPromptSubmit);
  assert.match(codexPreview.hooks.UserPromptSubmit[0].hooks[0].command, /\/bin\/sh/);
});

test('Pillar 2: Non-Git workspace declarative configs, WSL detection, and fail-closed host dispatch', () => {
  assert.equal(parseExecutionHost('local').kind, 'local');
  assert.deepEqual(parseExecutionHost('wsl:Ubuntu-24.04'), {
    kind: 'wsl',
    raw: 'wsl:Ubuntu-24.04',
    distro: 'Ubuntu-24.04',
    label: 'WSL (Ubuntu-24.04)',
  });
  assert.equal(parseExecutionHost('ssh:dev@buildbox').kind, 'ssh');
  assert.throws(() => parseExecutionHost(''));
  assert.throws(() => parseExecutionHost('docker:abc'));
  assert.throws(() => parseExecutionHost('wsl:bad/distro'));

  assert.equal(
    assertFailClosedHostDispatch('wsl:ubuntu-24.04', ['local', 'wsl:Ubuntu-24.04']).kind,
    'wsl',
  );
  assert.throws(
    () => assertFailClosedHostDispatch('wsl:Ubuntu-24.04', ['local']),
    /拒绝回退到本机/,
  );
  assert.throws(
    () => assertFailClosedHostDispatch('ssh:prod-host', ['local']),
    /拒绝回退到本机/,
  );

  assert.deepEqual(detectWslPath('\\\\wsl$\\Ubuntu\\home\\dev\\app'), {
    host: 'wsl:Ubuntu',
    distro: 'Ubuntu',
    linuxPath: '/home/dev/app',
  });
  assert.deepEqual(detectWslPath('\\\\wsl.localhost\\Debian\\srv'), {
    host: 'wsl:Debian',
    distro: 'Debian',
    linuxPath: '/srv',
  });
  assert.equal(detectWslPath('D:\\Repos\\rocketchatx'), null);

  const stripped = stripJsoncComments(`{
    // line comment
    "name": "http://example.com", /* block comment */
    "arr": [1, 2,],
  }`);
  assert.deepEqual(JSON.parse(stripped), { name: 'http://example.com', arr: [1, 2] });

  const devcontainer = parseDevcontainerJson(`{
    // devcontainer hooks
    "postCreateCommand": { "deps": "pnpm install", "check": ["cargo", "check"] },
    "postStartCommand": "pnpm dev",
  }`);
  assert.equal(devcontainer.warnings.length, 0);
  assert.equal(devcontainer.setupCommands.length, 3);
  assert.equal(devcontainer.setupCommands[0].label, 'check');
  assert.equal(devcontainer.setupCommands[0].command, 'cargo check');

  const cursor = parseCursorEnvironmentJson('{"install": ["npm ci"], "start": "npm test"}');
  assert.equal(cursor.setupCommands.length, 2);

  const rocketx = parseRocketxWorkspaceJson(JSON.stringify({
    setupCommands: ['pnpm install'],
    archiveCommands: ['pnpm test:pure'],
    sharedDirectories: ['node_modules', '../escape', '/abs/path', '.turbo'],
  }));
  assert.equal(rocketx.setupCommands.length, 1);
  assert.equal(rocketx.archiveCommands.length, 1);
  assert.deepEqual(rocketx.sharedDirectories, ['node_modules', '.turbo']);
  assert.equal(rocketx.warnings.length, 2);
  assert.equal(formatShortSha256('ABCDEF0123456789'.repeat(4), 12), 'abcdef012345');
});

test('Pillar 3: Orchestration fences, PR watchpoints, bounded dream tidy-up, and SOUL/MEMORY preamble', () => {
  assert.equal(NESTED_WORKER_MAX_DEPTH, 4);
  assert.equal(DISPATCH_STALE_THRESHOLD, 20);

  // Lifecycle authority fencing (fail-closed)
  assert.equal(hasLifecycleAuthority({}, {}), false);
  assert.equal(
    hasLifecycleAuthority(
      { dispatchId: 'd1', sessionId: 's1', paneKey: 'p1', incarnation: 2, ownerGeneration: 3 },
      { dispatchId: 'd1', sessionId: 's1', paneKey: 'p1', incarnation: 2, ownerGeneration: 3 },
    ),
    true,
  );
  assert.equal(
    hasLifecycleAuthority(
      { dispatchId: 'd1', ownerGeneration: 3 },
      { dispatchId: 'd1', ownerGeneration: 2 },
    ),
    false,
  );

  // Nested worker depth cap & base-drift preflight
  assert.doesNotThrow(() => assertDispatchDepthAllowed(0));
  assert.doesNotThrow(() => assertDispatchDepthAllowed(3));
  assert.throws(() => assertDispatchDepthAllowed(4));
  assert.throws(() => assertDispatchDepthAllowed(-1));

  assert.equal(evaluateBaseDrift(5).severity, 'ok');
  assert.equal(evaluateBaseDrift(10).severity, 'warn');
  assert.equal(evaluateBaseDrift(20).stale, true);

  assert.equal(validateSuperAgentDispatchPreflight({ dispatchDepth: 2, commitsBehind: 5 }).depth, 2);
  assert.throws(() => validateSuperAgentDispatchPreflight({ dispatchDepth: 4 }));
  assert.throws(() => validateSuperAgentDispatchPreflight({ commitsBehind: 25 }));
  assert.equal(
    validateSuperAgentDispatchPreflight({ commitsBehind: 25, allowStaleBase: true }).baseDrift?.stale,
    true,
  );

  // Group roundtable turn serialization lock
  const lock = new GroupTurnLock(10_000);
  const r1 = lock.reserve('room-1', 'seat-a', 5_000, 1_000);
  assert.equal(r1.granted, true);
  assert.ok(r1.token);
  const r2 = lock.reserve('room-1', 'seat-b', 5_000, 2_000);
  assert.equal(r2.granted, false);
  assert.equal(r2.holderSeatId, 'seat-a');
  assert.equal(lock.release('room-1', 'wrong-token'), false);
  assert.equal(lock.release('room-1', r1.token!), true);
  const r3 = lock.reserve('room-1', 'seat-b', 5_000, 2_100);
  assert.equal(r3.granted, true);
  // Expiry auto-evicts previous holder
  const r4 = lock.reserve('room-1', 'seat-c', 5_000, 10_000);
  assert.equal(r4.granted, true);

  // PR watchpoint pure evaluator
  assert.equal(PR_WATCH_EVENT_KINDS.length, 4);
  assert.equal(OWN_EVENT_KINDS.length, 3);
  const wpSpec = {
    watchEvents: ['ci_finished', 'pr_conflicted'] as const,
    once: true,
    deadlineAt: 10_000,
    ownerGeneration: 5,
    selfActorLogin: 'ButlerBot',
    repo: 'lusipad/RocketX',
    prNumber: 412,
  };
  assert.equal(
    evaluatePrWatchpointTrigger(wpSpec, { kind: 'ci_finished', ownerGeneration: 4 }, 2_000).reason,
    'stale_generation',
  );
  assert.equal(
    evaluatePrWatchpointTrigger(wpSpec, { kind: 'self_comment', ownerGeneration: 5 }, 2_000).reason,
    'self_event_kind',
  );
  assert.equal(
    evaluatePrWatchpointTrigger(
      wpSpec,
      { kind: 'ci_finished', actorLogin: 'butlerbot', ownerGeneration: 5 },
      2_000,
    ).reason,
    'self_actor',
  );
  const matched = evaluatePrWatchpointTrigger(
    wpSpec,
    {
      kind: 'ci_finished',
      actorLogin: 'github-actions',
      ownerGeneration: 5,
      repo: 'lusipad/rocketx',
      prNumber: 412,
    },
    2_000,
  );
  assert.equal(matched.triggered, true);
  assert.equal(matched.shouldDisarm, true);
  const expired = evaluatePrWatchpointTrigger(wpSpec, { kind: 'ci_finished', ownerGeneration: 5 }, 10_000);
  assert.equal(expired.expired, true);
  assert.equal(expired.shouldDisarm, true);

  // Store-level watchpoint evaluation with `--once` auto-disarm
  const cog = useButlerCognition.getState();
  const armed = cog.addWatchpoint({
    reason: 'Monitor PR #412 CI',
    condition: { kind: 'pr_watch', repo: 'lusipad/RocketX', prNumber: 412 },
    watchEvents: ['ci_finished'],
    once: true,
    deadlineAt: 20_000,
    ownerGeneration: 2,
    selfActorLogin: 'rocketx-bot',
  });
  try {
    const staleEval = useButlerCognition.getState().evaluateWatchpointEvent(
      armed.id,
      { kind: 'ci_finished', ownerGeneration: 1 },
      5_000,
    );
    assert.equal(staleEval?.reason, 'stale_generation');
    const firstFire = useButlerCognition.getState().evaluateWatchpointEvent(
      armed.id,
      { kind: 'ci_finished', actorLogin: 'ci-runner', ownerGeneration: 2, prNumber: 412 },
      5_100,
    );
    assert.equal(firstFire?.triggered, true);
    assert.equal(firstFire?.shouldDisarm, true);
    const secondFire = useButlerCognition.getState().evaluateWatchpointEvent(
      armed.id,
      { kind: 'ci_finished', actorLogin: 'ci-runner', ownerGeneration: 2, prNumber: 412 },
      5_200,
    );
    assert.equal(secondFire?.reason, 'already_disarmed');
  } finally {
    useButlerCognition.getState().cancelWatchpoint(armed.id);
  }

  // Dream tidy-up 25% cap + protected entry preservation
  assert.equal(TIDY_UP_OPS_MAX_LOSS, 0.25);
  assert.equal(computeTidyUpMaxRetirements(8), 2);
  const makeEntry = (id: string, overrides: Partial<ButlerMemoryEntry> = {}): ButlerMemoryEntry => ({
    id,
    category: 'project_fact',
    title: `Fact ${id}`,
    content: `Details for ${id}`,
    tags: [],
    workspaceRoot: null,
    sourceKind: 'conversation',
    sourceRef: null,
    pinned: false,
    enabled: true,
    recallCount: 0,
    lastRecalledAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  });
  const activeEntries = [
    makeEntry('m1', { pinned: true }),
    makeEntry('m2', { tags: ['protected'] }),
    makeEntry('m3'),
    makeEntry('m4'),
    makeEntry('m5'),
    makeEntry('m6'),
    makeEntry('m7'),
    makeEntry('m8'),
  ];
  assert.equal(isProtectedMemoryEntry(activeEntries[0]), true);
  assert.equal(isProtectedMemoryEntry(activeEntries[1]), true);
  const plan = selectBoundedRetirementIds(
    activeEntries,
    ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'],
  );
  assert.deepEqual(plan.skippedProtectedIds, ['m1', 'm2']);
  assert.deepEqual(plan.allowedIds, ['m3', 'm4']);
  assert.deepEqual(plan.skippedCapIds, ['m5', 'm6']);

  // Live SOUL.md / MEMORY.md preamble injection + 1-arg compatibility
  const preamble = buildButlerSoulMemoryPreamble('# SOUL\n- concise', '# MEMORY\n- [protected] keep DSM');
  assert.match(preamble, /<rocketx_soul_md>/);
  assert.match(preamble, /<rocketx_memory_md>/);
  const combinedBlock = formatMemoryRecallPromptBlock([activeEntries[0]], {
    soulMarkdown: '# SOUL\n- concise',
    memoryMarkdown: '# MEMORY\n- keep DSM',
  });
  assert.match(combinedBlock, /<rocketx_soul_md>/);
  assert.match(combinedBlock, /<rocketx_long_term_memory>/);
  const legacyBlock = formatMemoryRecallPromptBlock([activeEntries[0]]);
  assert.doesNotMatch(legacyBlock, /<rocketx_soul_md>/);
  assert.match(legacyBlock, /<rocketx_long_term_memory>/);
});

test('Pillar 4: Multi-account quota normalization, boundary-aligned countdown, retry-after, and DP4 store', () => {
  const norm = normalizeQuotaWindow({ id: '5h', usedPercent: 83.46, resetAtMs: 1_700_000_000_000 });
  assert.equal(norm.usedPercent, 83.5);
  assert.equal(norm.remainingPercent, 16.5);
  assert.equal(isQuotaWarning(norm), true);
  assert.equal(isQuotaCritical(norm), false);
  assert.equal(getQuotaSeverity(norm), 'warning');
  assert.equal(getQuotaSeverity(95), 'critical');

  // Boundary alignment: <=60s -> next second; <=24h -> next minute; >24h -> next hour
  assert.equal(computeNextBoundaryDelayMs(10_250, 40_000), 750);
  assert.equal(computeNextBoundaryDelayMs(10_000, 10_000 + 5 * 60_000 + 12_000), 12_000);
  assert.equal(computeNextBoundaryDelayMs(10_000, 10_000 + 26 * 3_600_000 + 180_000), 180_000);
  assert.equal(computeNextBoundaryDelayMs(50_000, 40_000), null);
  assert.equal(computeSoonestBoundaryDelayMs(10_250, [10_250 + 300_500, 40_000, null]), 500);
  assert.equal(computeSoonestBoundaryDelayMs(10_250, [10_250 + 305_000, 40_000, null]), 750);

  assert.equal(formatQuotaCountdown(0), '已重置');
  assert.equal(formatQuotaCountdown(15_200), '16秒');
  assert.equal(formatQuotaCountdown(125 * 60_000), '2小时 5分');
  assert.equal(formatQuotaCountdown(50 * 3_600_000), '2天 2小时');

  assert.equal(computeRetryAfterDelayMs('45'), 45_000);
  assert.equal(computeRetryAfterDelayMs(120), 120_000);
  assert.equal(computeRetryAfterDelayMs(null, 2), 60_000);
  assert.equal(isRetryAfterActive(20_000, 10_000), true);
  assert.equal(isRetryAfterActive(10_000, 10_000), false);

  const store = useAgentQuota.getState();
  store.reset();
  store.setQuotas([
    {
      provider: 'claude',
      source: 'local_telemetry',
      status: 'ok',
      fetchedAtMs: 1_700_000_000_000,
      stale: false,
      windows: [{ id: '5h', label: '5 小时窗口', usedPercent: 42, remainingPercent: 58 }],
    },
  ], 1_700_000_000_000);
  assert.equal(useAgentQuota.getState().quotas.length, 1);
  store.setRetryAfter(1_700_000_060_000);
  assert.equal(useAgentQuota.getState().retryAfterUntil, 1_700_000_060_000);
  store.reset();
  assert.equal(useAgentQuota.getState().quotas.length, 0);
});

test('Phase 3 End-to-End Wiring: Rust commands, PTY hooks, DSM registry, UI mounts, and i18n parity', async () => {
  const dsm = await scanAxiomaticDesignMatrix();
  assert.deepEqual(dsm.runtimeStaticCycles, []);
  assert.deepEqual(dsm.storeCycles, []);
  assert.deepEqual(dsm.dsmViolations, []);

  const dsmScript = readFileSync('scripts/check-architecture-boundaries.mjs', 'utf8');
  for (const mod of [
    'lib/agentHookInstall.ts',
    'lib/agentQuota.ts',
    'lib/workspaceSetup.ts',
    'lib/orchestrationFence.ts',
    'lib/prWatchpoint.ts',
    'stores/agentQuota.ts',
  ]) {
    assert.ok(dsmScript.includes(`'${mod}'`), `Missing DSM registry entry: ${mod}`);
  }

  const mainRs = readFileSync('apps/desktop/src-tauri/src/main.rs', 'utf8');
  for (const modDecl of [
    'mod agent_hook_installer;',
    'mod agent_accounts;',
    'mod workspace_setup;',
  ]) {
    assert.ok(mainRs.includes(modDecl), `Missing Rust module declaration: ${modDecl}`);
  }
  for (const cmd of [
    'agent_hook_installer::butler_agent_hooks_status',
    'agent_hook_installer::butler_agent_hooks_install',
    'agent_hook_installer::butler_agent_hooks_uninstall',
    'agent_hook_installer::butler_workspace_pretrust',
    'agent_accounts::butler_agent_profiles_list',
    'agent_accounts::butler_agent_profile_upsert',
    'agent_accounts::butler_agent_profile_select',
    'agent_accounts::butler_agent_profile_delete',
    'agent_accounts::butler_agent_quota_probe',
    'workspace_setup::butler_workspace_setup_inspect',
    'workspace_setup::butler_workspace_setup_trust',
    'workspace_setup::butler_workspace_setup_run',
  ]) {
    assert.ok(mainRs.includes(cmd), `Missing Tauri handler command: ${cmd}`);
  }

  const ptyRs = readFileSync('apps/desktop/src-tauri/src/pty_terminal.rs', 'utf8');
  assert.match(ptyRs, /crate::agent_accounts::active_profile_env_for_pty/);
  assert.match(ptyRs, /crate::agent_hooks::should_accept_osc_fallback/);

  const commandsTs = readFileSync('apps/web/src/platform/desktopCommands.ts', 'utf8');
  for (const fnName of [
    'getAgentHooksStatus',
    'installAgentHooks',
    'uninstallAgentHooks',
    'pretrustWorkspace',
    'listAgentAccountProfiles',
    'upsertAgentAccountProfile',
    'selectAgentAccountProfile',
    'deleteAgentAccountProfile',
    'probeAgentQuotas',
    'inspectWorkspaceSetup',
    'setWorkspaceSetupTrust',
    'runWorkspaceSetup',
  ]) {
    assert.match(commandsTs, new RegExp(`export async function ${fnName}\\b`));
  }

  const eventsTs = readFileSync('apps/web/src/platform/desktopEvents.ts', 'utf8');
  assert.match(eventsTs, /activeSubagents\?:\s*number\s*\|\s*null/);
  assert.match(eventsTs, /workingMode\?:\s*string\s*\|\s*null/);

  const aiSettings = readFileSync('apps/web/src/components/AiSettings.tsx', 'utf8');
  assert.match(aiSettings, /<AgentHooksAndQuotaSection \/>/);

  const policyPanel = readFileSync('apps/web/src/components/ButlerPolicyPanel.tsx', 'utf8');
  assert.match(policyPanel, /<WorkspaceSetupDockSection\b/);

  const terminalDrawer = readFileSync('apps/web/src/components/ButlerTerminalDrawer.tsx', 'utf8');
  assert.match(terminalDrawer, /\bpretrustWorkspace\b/);
  assert.doesNotMatch(terminalDrawer, /\.css['"]/);

  const quotaPanel = readFileSync('apps/web/src/components/AgentAccountQuotaPanel.tsx', 'utf8');
  assert.doesNotMatch(quotaPanel, /\bsetInterval\s*\(/);

  for (const key of [
    'agent.hooksSetup.title',
    'agent.accountsQuota.title',
    'agent.workspaceSetup.title',
  ] as const) {
    assert.ok(zhCN[key].length > 0, `Missing zh-CN key ${key}`);
    assert.ok(enUS[key].length > 0, `Missing en-US key ${key}`);
  }
});
