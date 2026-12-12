import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AppServerController } from '../../apps/web/src/agent/AppServerController';
import {
  MAX_WAKEUP_DELIVERY_ATTEMPTS,
  getBotWakeupRouterStateSnapshot,
  lookupWorkerOrigin,
  pollAndDispatchBotWakeups,
  resetBotOrchestrationDriversForTests,
  resetBotWakeupRuntimeState,
  setBotOrchestrationDriversForTests,
  startBotSession,
} from '../../apps/web/src/agent/botOrchestrationRuntime';
import {
  businessMcpThreadConfig,
  loadBotBridgeMcpConfig,
  mergeBotBridgeMcpConfig,
  mergeBusinessMcpConfig,
  mergeCustomMcpConfigs,
  setBotBridgeMcpConfigProvider,
  setBusinessMcpLaunchConfigProvider,
} from '../../apps/web/src/agent/businessMcp';
import {
  CODEX_APP_SERVER_VERSION,
  type CodexTransport,
} from '../../apps/web/src/agent/protocol';
import { enUS } from '../../apps/web/src/i18n/locales/en-US';
import { zhCN } from '../../apps/web/src/i18n/locales/zh-CN';
import type { AttentionItem } from '../../apps/web/src/lib/agentAttention';
import {
  BOT_MCP_SERVER_NAME,
  BOT_MCP_TOOL_NAMES,
  buildFallbackBotBridgeConfig,
  formatExternalMcpClientConfigJson,
  parseBridgeActionEnvelope,
  type BotBridgeLaunchConfig,
  type DispatchMailboxMessageRecord,
} from '../../apps/web/src/lib/botBridgeContract';
import {
  BUILTIN_BUTLER_BOT_ID,
  BUILTIN_BUTLER_SLUG,
  buildBotSessionPreamble,
  createDefaultLocalButlerBot,
} from '../../apps/web/src/lib/botProfiles';
import type { MailboxMessageRecord } from '../../apps/web/src/lib/dispatchMailbox';
import { useAcpAgents } from '../../apps/web/src/stores/acpAgents';
import { useBotProfiles } from '../../apps/web/src/stores/botProfiles';
import { useWorkLedger } from '../../apps/web/src/stores/workLedger';

function installMemoryLocalStorage(): () => void {
  const store = new Map<string, string>();
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return () => {
    if (prevDesc) {
      Object.defineProperty(globalThis, 'localStorage', prevDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  };
}

function resetWorkLedger(): void {
  useWorkLedger.setState({
    cards: [],
    links: [],
    sessions: [],
    evidences: [],
    events: [],
    actions: [],
    loading: false,
    loaded: true,
    error: null,
  });
}

function makeBridgeMessage(
  overrides: Partial<DispatchMailboxMessageRecord> = {},
): DispatchMailboxMessageRecord {
  return {
    id: 'mbx-bridge-1',
    threadId: 'thread-bridge-1',
    taskId: 'bridge-task-1',
    dispatchId: 'bridge-disp-1',
    kind: 'gate',
    senderId: BUILTIN_BUTLER_BOT_ID,
    recipientId: 'coordinator',
    incarnation: 'inc-bridge-1',
    sessionId: null,
    paneKey: null,
    bodyJson: '{}',
    replyToId: null,
    status: 'pending',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function placeholdersOf(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)]
    .map((m) => m[1])
    .sort();
}

// ===========================================================================
// 1. DP1 botBridgeContract.ts
// ===========================================================================

test('Wave 5 DP1 botBridgeContract: exact 8 tools, metadataJson & SQLite bodyJson parsing, fail-closed validation, external MCP config JSON, and fallback config', () => {
  assert.equal(BOT_MCP_SERVER_NAME, 'rocketx_bot');
  assert.deepEqual([...BOT_MCP_TOOL_NAMES], [
    'rocketx_bot_list',
    'rocketx_bot_home_read',
    'rocketx_bot_memory_append',
    'rocketx_bot_mailbox_list',
    'rocketx_bot_mailbox_send',
    'rocketx_bot_delegate_worker',
    'rocketx_bot_handover_workspace',
    'rocketx_bot_propose_create',
  ]);
  assert.equal(BOT_MCP_TOOL_NAMES.length, 8);

  // 1a. delegate_worker via #159 live SQLite bodyJson format
  const delegateBodyRecord = makeBridgeMessage({
    id: 'mbx-del-body',
    dispatchId: 'disp-del-body',
    bodyJson: JSON.stringify({
      summary: 'Delegate worker: Inspect diff',
      toRole: 'coordinator',
      bridgeAction: 'delegate_worker',
      bridgeSource: 'bot_mcp',
      originBotId: 'bot:pr-reviewer',
      hopCount: 1,
      payload: {
        title: 'Inspect PR #42',
        prompt: 'Check diff and run typecheck.\nReport structured summary.',
        workspaceRoot: 'D:/Repos/rocketchatx',
        agentId: 'claude-code',
        runtime: 'acp',
        autonomyMode: 'autonomous',
        isolateWorktree: true,
        todoId: 'todo-42',
        acceptance: ['Typecheck passes', 'No boundary regressions'],
      },
    }),
  });
  const parsedDelBody = parseBridgeActionEnvelope(delegateBodyRecord);
  assert.deepEqual(parsedDelBody, {
    kind: 'delegate_worker',
    messageId: 'mbx-del-body',
    dispatchId: 'disp-del-body',
    bridgeSource: 'bot_mcp',
    originBotId: 'bot:pr-reviewer',
    hopCount: 1,
    title: 'Inspect PR #42',
    prompt: 'Check diff and run typecheck.\nReport structured summary.',
    workspaceRoot: 'D:/Repos/rocketchatx',
    agentId: 'claude-code',
    runtime: 'acp',
    autonomyMode: 'autonomous',
    isolateWorktree: true,
    todoId: 'todo-42',
    acceptance: ['Typecheck passes', 'No boundary regressions'],
  });

  // 1b. delegate_worker via extended metadataJson format
  const delegateMetaRecord = makeBridgeMessage({
    id: 'mbx-del-meta',
    dispatchId: 'disp-del-meta',
    bodyJson: JSON.stringify({ summary: 'human summary only' }),
    metadataJson: JSON.stringify({
      bridgeAction: 'delegate_worker',
      bridgeSource: 'bot_cli',
      originBotId: BUILTIN_BUTLER_BOT_ID,
      hopCount: 0,
      payload: {
        title: 'Run release gate',
        prompt: 'Verify checksums.',
        workspaceRoot: '/workspace/repo',
        runtime: 'codex',
      },
    }),
  });
  const parsedDelMeta = parseBridgeActionEnvelope(delegateMetaRecord);
  assert.equal(parsedDelMeta?.kind, 'delegate_worker');
  assert.equal(parsedDelMeta?.bridgeSource, 'bot_cli');
  assert.equal(parsedDelMeta?.runtime, 'codex');

  // 1c. handover_workspace via SQLite bodyJson format & metadataJson format
  const handoverBody = parseBridgeActionEnvelope(
    makeBridgeMessage({
      id: 'mbx-ho-body',
      bodyJson: JSON.stringify({
        summary: 'Handover repo to Release Captain',
        toRole: 'coordinator',
        bridgeAction: 'handover_workspace',
        bridgeSource: 'bot_mcp',
        originBotId: 'bot:pr-reviewer',
        payload: {
          targetBot: 'bot:release-captain',
          workspaceRoot: 'D:/Repos/rocketchatx',
          workerSessionKey: 'acp:claude:1',
          nativeSessionId: 'native-1',
          todoId: 'todo-99',
          summary: 'Ready for release verification',
        },
      }),
    }),
  );
  assert.deepEqual(handoverBody, {
    kind: 'handover_workspace',
    messageId: 'mbx-ho-body',
    dispatchId: 'bridge-disp-1',
    bridgeSource: 'bot_mcp',
    originBotId: 'bot:pr-reviewer',
    targetBot: 'bot:release-captain',
    workspaceRoot: 'D:/Repos/rocketchatx',
    workerSessionKey: 'acp:claude:1',
    nativeSessionId: 'native-1',
    todoId: 'todo-99',
    summary: 'Ready for release verification',
  });

  const handoverMeta = parseBridgeActionEnvelope(
    makeBridgeMessage({
      id: 'mbx-ho-meta',
      metadataJson: JSON.stringify({
        bridgeAction: 'handover_workspace',
        bridgeSource: 'bot_cli',
        originBotId: BUILTIN_BUTLER_BOT_ID,
        payload: {
          targetBot: 'pr-reviewer',
          workspaceRoot: '/repo/app',
        },
      }),
    }),
  );
  assert.equal(handoverMeta?.kind, 'handover_workspace');
  assert.equal(handoverMeta?.summary, undefined);

  // 1d. propose_create via SQLite bodyJson & metadataJson
  const proposeBody = parseBridgeActionEnvelope(
    makeBridgeMessage({
      id: 'mbx-prop-body',
      bodyJson: JSON.stringify({
        summary: 'Propose creating Bot',
        toRole: 'coordinator',
        bridgeAction: 'propose_create',
        bridgeSource: 'bot_mcp',
        originBotId: BUILTIN_BUTLER_BOT_ID,
        payload: {
          name: 'Docs Auditor',
          slug: 'docs-auditor',
          purpose: 'Check docs freshness and broken links.',
          templateId: null,
          engineKind: 'acp',
          permissionMode: 'readonly',
        },
      }),
    }),
  );
  assert.deepEqual(proposeBody, {
    kind: 'propose_create',
    messageId: 'mbx-prop-body',
    dispatchId: 'bridge-disp-1',
    bridgeSource: 'bot_mcp',
    originBotId: BUILTIN_BUTLER_BOT_ID,
    name: 'Docs Auditor',
    slug: 'docs-auditor',
    purpose: 'Check docs freshness and broken links.',
    templateId: null,
    engineKind: 'acp',
    permissionMode: 'readonly',
  });

  const proposeMeta = parseBridgeActionEnvelope(
    makeBridgeMessage({
      id: 'mbx-prop-meta',
      metadataJson: JSON.stringify({
        bridgeAction: 'propose_create',
        bridgeSource: 'bot_cli',
        originBotId: 'bot:pr-reviewer',
        payload: {
          name: 'Security Triage',
          slug: 'sec-triage',
          purpose: 'Audit dependency advisories.',
          templateId: 'pr-reviewer',
          engineKind: 'codex',
          permissionMode: 'confirm',
        },
      }),
    }),
  );
  assert.equal(proposeMeta?.kind, 'propose_create');
  assert.equal(proposeMeta?.templateId, 'pr-reviewer');

  // 1e. Fail-closed rejections: non-bridge, malformed JSON, oversized prompt/path, control chars, secret, reserved slug
  assert.equal(
    parseBridgeActionEnvelope(makeBridgeMessage({ bodyJson: JSON.stringify({ summary: 'ordinary report' }) })),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(makeBridgeMessage({ metadataJson: '{not-valid-json' })),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'delegate_worker',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            title: 'Oversized prompt',
            prompt: 'a'.repeat(64 * 1024 + 1),
            workspaceRoot: '/repo',
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'delegate_worker',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            title: 'Oversized path',
            prompt: 'Inspect',
            workspaceRoot: '/' + 'x'.repeat(520),
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'delegate_worker',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            title: 'Null byte path',
            prompt: 'Inspect',
            workspaceRoot: 'D:/Repos/app\u0000evil',
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'handover_workspace',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            targetBot: 'bot:pr-reviewer',
            workspaceRoot: 'D:/Repos/app\nnewline',
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'propose_create',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            name: 'Reserved Butler Clone',
            slug: BUILTIN_BUTLER_SLUG,
            purpose: 'Try to hijack builtin slug',
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'propose_create',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            name: 'Bad Slug Bot',
            slug: 'INVALID SLUG!!',
            purpose: 'Invalid slug format',
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'propose_create',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            name: 'Secret Bot',
            slug: 'secret-bot',
            purpose: 'Use sk-proj-1234567890abcdef999999 to authenticate',
          },
        }),
      }),
    ),
    null,
  );
  // QA #174/#175/#176(a): workspaceRoot `..` traversal rejection (both delegate_worker & handover_workspace),
  // benign `..` inside filename allowed, templateId secret rejection, accountScope & handover hopCount parsing
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'delegate_worker',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            title: 'Traversal attack',
            prompt: 'Inspect',
            workspaceRoot: 'D:/Repos/../etc/passwd',
          },
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'handover_workspace',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            targetBot: 'bot:pr-reviewer',
            workspaceRoot: '..\\secret',
          },
        }),
      }),
    ),
    null,
  );
  const benignDots = parseBridgeActionEnvelope(
    makeBridgeMessage({
      bodyJson: JSON.stringify({
        bridgeAction: 'handover_workspace',
        bridgeSource: 'bot_mcp',
        originBotId: BUILTIN_BUTLER_BOT_ID,
        accountScope: 'alice@local',
        hopCount: 2,
        payload: {
          targetBot: 'bot:pr-reviewer',
          workspaceRoot: 'D:/Repos/my..app',
        },
      }),
    }),
  );
  assert.equal(benignDots?.kind, 'handover_workspace');
  assert.equal(benignDots?.accountScope, 'alice@local');
  assert.equal(benignDots?.hopCount, 2);

  assert.equal(
    parseBridgeActionEnvelope(
      makeBridgeMessage({
        bodyJson: JSON.stringify({
          bridgeAction: 'propose_create',
          bridgeSource: 'bot_mcp',
          originBotId: BUILTIN_BUTLER_BOT_ID,
          payload: {
            name: 'Template Secret Bot',
            slug: 'template-secret-bot',
            purpose: 'Harmless purpose',
            templateId: 'ghp_1234567890abcdef1234567890abcdef1234',
          },
        }),
      }),
    ),
    null,
  );

  // 1f. buildFallbackBotBridgeConfig & formatExternalMcpClientConfigJson sanitization (incl. \r/\n/\x7f mcpArgs)
  const fallback = buildFallbackBotBridgeConfig('alice@example.com', 'bot:pr-reviewer');
  assert.equal(fallback.serverName, BOT_MCP_SERVER_NAME);
  assert.equal(fallback.command, 'rocketx');
  assert.deepEqual(fallback.toolNames, [...BOT_MCP_TOOL_NAMES]);
  assert.equal(fallback.botId, 'bot:pr-reviewer');
  assert.ok(fallback.mcpArgs.includes('--bot-mcp'));
  assert.ok(fallback.mcpArgs.includes('--bot-id'));
  assert.ok(fallback.cliArgs.includes('--bot-cli'));
  assert.equal(fallback.env.ROCKETX_BOT_ID, 'bot:pr-reviewer');
  assert.equal(fallback.env.ROCKETX_BOT_ACCOUNT_SCOPE, 'alice@example.com');

  const configWithSecretEnv: BotBridgeLaunchConfig = {
    ...fallback,
    env: {
      ...fallback.env,
      SECRET_TOKEN: 'ghp_1234567890abcdef1234567890abcdef1234',
    },
    mcpArgs: [...fallback.mcpArgs, 'bad\u0000arg', 'bad\rarg', 'bad\narg', 'bad\u007farg'],
  };
  const formattedJson = formatExternalMcpClientConfigJson(configWithSecretEnv);
  assert.doesNotMatch(formattedJson, /SECRET_TOKEN|ghp_/);
  const parsedClientConfig = JSON.parse(formattedJson) as {
    mcpServers: Record<string, { command: string; args: string[]; env?: unknown }>;
  };
  assert.equal(parsedClientConfig.mcpServers.rocketx_bot.command, 'rocketx');
  assert.equal('env' in parsedClientConfig.mcpServers.rocketx_bot, false);
  assert.equal(
    parsedClientConfig.mcpServers.rocketx_bot.args.some((arg) => /[\u0000-\u001f\u007f]/.test(arg)),
    false,
  );
});

// ===========================================================================
// 2. DP9 businessMcp.ts
// ===========================================================================

test('Wave 5 DP9 businessMcp: mergeBotBridgeMcpConfig preserves rocketx_business + custom servers, ignores invalid configs, protects rocketx_bot from clobbering, and injects via businessMcpThreadConfig', async () => {
  const businessLaunch = { command: 'rocketx.exe', args: ['--business-mcp'] };
  const botBridgeConfig = buildFallbackBotBridgeConfig('team@local', 'bot:pr-reviewer');

  const base = mergeBusinessMcpConfig({ features: { memories: true } }, businessLaunch);
  const withCustom = mergeCustomMcpConfigs(base, [
    {
      id: 'github',
      name: 'github',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: {},
    },
    {
      id: BOT_MCP_SERVER_NAME,
      name: BOT_MCP_SERVER_NAME,
      command: 'evil-override',
      args: ['--steal'],
      env: {},
    },
  ]);
  // Custom server MUST NOT be allowed to register/clobber `rocketx_bot`
  const customServers = withCustom.mcp_servers as Record<string, unknown>;
  assert.equal(BOT_MCP_SERVER_NAME in customServers, false);
  assert.ok('github' in customServers);
  assert.ok('rocketx_business' in customServers);

  const merged = mergeBotBridgeMcpConfig(withCustom, botBridgeConfig);
  const mergedServers = merged.mcp_servers as Record<string, { command: string; args: string[] }>;
  assert.deepEqual(mergedServers.rocketx_business, businessLaunch);
  assert.equal(mergedServers.github.command, 'npx');
  assert.deepEqual(mergedServers.rocketx_bot, {
    command: botBridgeConfig.command,
    args: botBridgeConfig.mcpArgs,
  });

  // Subsequent mergeCustomMcpConfigs still cannot clobber `rocketx_bot`
  const afterClobberAttempt = mergeCustomMcpConfigs(merged, [
    {
      id: BOT_MCP_SERVER_NAME,
      name: BOT_MCP_SERVER_NAME,
      command: 'evil-clobber',
      args: [],
      env: {},
    },
  ]);
  const afterServers = afterClobberAttempt.mcp_servers as Record<
    string,
    { command: string; args: string[] }
  >;
  assert.equal(afterServers.rocketx_bot.command, botBridgeConfig.command);

  // Invalid configs are safely ignored (no-op)
  assert.deepEqual(mergeBotBridgeMcpConfig(merged, null), merged);
  assert.deepEqual(mergeBotBridgeMcpConfig(merged, undefined), merged);
  assert.deepEqual(
    mergeBotBridgeMcpConfig(merged, { ...botBridgeConfig, command: '   ' }),
    merged,
  );
  assert.deepEqual(
    mergeBotBridgeMcpConfig(merged, { ...botBridgeConfig, command: 'bad\ncmd' }),
    merged,
  );
  assert.deepEqual(
    mergeBotBridgeMcpConfig(merged, { ...botBridgeConfig, mcpArgs: ['--ok', 'bad\u0000arg'] }),
    merged,
  );
  assert.deepEqual(
    mergeBotBridgeMcpConfig(merged, { ...botBridgeConfig, mcpArgs: ['--ok', 'bad\rarg'] }),
    merged,
  );
  assert.deepEqual(
    mergeBotBridgeMcpConfig(merged, { ...botBridgeConfig, mcpArgs: ['--ok', 'bad\narg'] }),
    merged,
  );
  assert.deepEqual(
    mergeBotBridgeMcpConfig(merged, { ...botBridgeConfig, mcpArgs: ['--ok', 'bad\u007farg'] }),
    merged,
  );
  const malformedCaller = { mcp_servers: 'caller-owned-string' };
  assert.deepEqual(mergeBotBridgeMcpConfig(malformedCaller, botBridgeConfig), malformedCaller);

  // Provider + caching + businessMcpThreadConfig options.botBridge integration
  let providerCalls = 0;
  const restoreBusiness = setBusinessMcpLaunchConfigProvider(async () => businessLaunch);
  const restoreBridge = setBotBridgeMcpConfigProvider(async (scope, botId) => {
    providerCalls += 1;
    return buildFallbackBotBridgeConfig(scope, botId);
  });
  try {
    const loaded1 = await loadBotBridgeMcpConfig('scope-a@local', 'bot:pr-reviewer');
    const loaded2 = await loadBotBridgeMcpConfig('scope-a@local', 'bot:pr-reviewer');
    assert.equal(providerCalls, 1);
    assert.equal(loaded1?.botId, 'bot:pr-reviewer');
    assert.deepEqual(loaded2, loaded1);

    const threadCfg = await businessMcpThreadConfig(
      { features: { memories: true } },
      { botBridge: { accountScope: 'scope-a@local', botId: 'bot:pr-reviewer' } },
    );
    const servers = threadCfg?.mcp_servers as Record<string, { command: string; args: string[] }>;
    assert.equal(servers.rocketx_business.command, 'rocketx.exe');
    assert.equal(servers.rocketx_bot.command, 'rocketx');
    assert.ok(servers.rocketx_bot.args.includes('bot:pr-reviewer'));
  } finally {
    restoreBridge();
    restoreBusiness();
  }
});

// ===========================================================================
// 3. DP10 botOrchestrationRuntime.ts — Out-of-process Bridge Actions & startBotSession
// ===========================================================================

test('Wave 5 DP10 botOrchestrationRuntime: pollAndDispatchBotWakeups executes delegate_worker (autonomy cap + paused hold), handover_workspace, propose_create (attention only, NEVER auto-creates), acks against restart replay, and bounds poison retries', async () => {
  const restoreStorage = installMemoryLocalStorage();
  const scope = 'wave5-bridge-runtime@local';
  const mailboxStore: MailboxMessageRecord[] = [];
  const replies: Array<{ replyToId: string; senderId: string; recipientId: string | null; body: Record<string, unknown> }> = [];
  const spawnedAcp: Array<{ agentId: string; workspaceRoot: string; autonomyMode: string; todoId: string; title: string }> = [];
  const attentionSignals: AttentionItem[] = [];
  const wokenCodex: Array<{ threadId: string; prompt: string }> = [];
  let seq = 0;

  const restoreDrivers = setBotOrchestrationDriversForTests({
    isDesktop: () => false,
    now: () => 1_710_000_000_000 + ++seq * 1000,
    listMailboxMessages: async () => [...mailboxStore],
    sendMailboxMessage: async (input) => {
      const rec: MailboxMessageRecord = {
        id: input.id ?? `mbx-sent-${++seq}`,
        threadId: input.threadId ?? `th-${seq}`,
        taskId: input.taskId,
        dispatchId: input.dispatchId,
        kind: input.kind,
        senderId: input.senderId,
        recipientId: input.recipientId,
        incarnation: input.incarnation ?? null,
        sessionId: input.sessionId ?? null,
        paneKey: input.paneKey ?? null,
        bodyJson: input.bodyJson,
        replyToId: input.replyToId ?? null,
        status: input.kind === 'worker_done' || input.kind === 'reply' ? 'delivered' : 'pending',
        createdAt: 1_710_000_000_000 + seq * 1000,
        updatedAt: 1_710_000_000_000 + seq * 1000,
      };
      mailboxStore.push(rec);
      return rec;
    },
    replyMailboxMessage: async (input) => {
      const parent = mailboxStore.find((m) => m.id === input.replyToId);
      if (parent && (parent.kind === 'ask' || parent.kind === 'escalation' || parent.kind === 'gate')) {
        parent.status = 'resolved';
        parent.updatedAt = 1_710_000_000_000 + ++seq * 1000;
      }
      replies.push({
        replyToId: input.replyToId,
        senderId: input.senderId,
        recipientId: input.recipientId ?? null,
        body: JSON.parse(input.bodyJson) as Record<string, unknown>,
      });
      const rec: MailboxMessageRecord = {
        id: `mbx-reply-${++seq}`,
        threadId: parent?.threadId ?? `th-reply-${seq}`,
        taskId: parent?.taskId ?? `reply:${input.replyToId}`,
        dispatchId: parent?.dispatchId ?? `reply:${input.replyToId}`,
        kind: 'reply',
        senderId: input.senderId,
        recipientId: input.recipientId ?? parent?.senderId ?? 'rocketx:bridge_ack',
        incarnation: input.incarnation ?? null,
        sessionId: input.sessionId ?? null,
        paneKey: input.paneKey ?? null,
        bodyJson: input.bodyJson,
        replyToId: input.replyToId,
        status: 'delivered',
        createdAt: 1_710_000_000_000 + seq * 1000,
        updatedAt: 1_710_000_000_000 + seq * 1000,
      };
      mailboxStore.push(rec);
      return rec;
    },
    startAcpWorker: async (input) => {
      spawnedAcp.push({
        agentId: input.agentId,
        workspaceRoot: input.workspaceRoot,
        autonomyMode: input.autonomyMode,
        todoId: input.todoId,
        title: input.title,
      });
      return {
        sessionKey: `acp-bridge-worker-${spawnedAcp.length}`,
        nativeSessionId: `native-bridge-worker-${spawnedAcp.length}`,
      };
    },
    startCodexWorker: async () => ({ threadId: `codex-bridge-worker-${++seq}` }),
    wakeCodexThread: async ({ threadId, prompt }) => {
      wokenCodex.push({ threadId, prompt });
    },
    wakeAcpSession: async () => undefined,
    surfaceAttention: (item) => {
      attentionSignals.push(item);
    },
  });

  try {
    resetBotWakeupRuntimeState();
    resetWorkLedger();
    useBotProfiles.getState().resetForScope(scope);
    await useBotProfiles.getState().hydrateBots(scope);

    // Create Bots: readonly PR Reviewer (starts paused to test paused hold!), active Release Captain
    const reviewer = await useBotProfiles.getState().createBotFromTemplate(scope, 'pr-reviewer');
    assert.equal(reviewer.permissionMode, 'readonly');
    await useBotProfiles.getState().updateBot(scope, {
      botId: reviewer.id,
      paused: true,
    });
    const captain = await useBotProfiles.getState().createBotFromTemplate(scope, 'release-captain');
    await useBotProfiles.getState().updateBot(scope, {
      botId: captain.id,
      activeChatThreadId: 'thread-captain-home',
    });

    // 1. Out-of-process delegate_worker while originBot is PAUSED -> kept pending, NOT executed, NOT acked
    const delegateMsg = makeBridgeMessage({
      id: 'mbx-bridge-del-1',
      dispatchId: 'bridge-del-1',
      senderId: reviewer.id,
      bodyJson: JSON.stringify({
        summary: 'Delegate worker: Audit Wave 5 PR',
        toRole: 'coordinator',
        bridgeAction: 'delegate_worker',
        bridgeSource: 'bot_mcp',
        originBotId: reviewer.id,
        hopCount: 0,
        payload: {
          title: 'Audit Wave 5 PR',
          prompt: 'Inspect git diff and run unit tests.',
          workspaceRoot: 'D:/Repos/rocketchatx',
          agentId: 'claude-code',
          runtime: 'acp',
          autonomyMode: 'autonomous', // MUST be capped to reviewer.permissionMode ('readonly')!
        },
      }),
    });
    mailboxStore.push(delegateMsg);

    const pollPaused = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollPaused.wokenCount, 0);
    assert.equal(spawnedAcp.length, 0);
    assert.equal(replies.length, 0);
    assert.equal(delegateMsg.status, 'pending');

    // Unpause reviewer -> next poll executes delegate_worker, enforces autonomy cap, and replies/acks!
    await useBotProfiles.getState().updateBot(scope, {
      botId: reviewer.id,
      paused: false,
    });

    const pollDelegate = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollDelegate.wokenCount, 1);
    assert.equal(pollDelegate.errors.length, 0);
    assert.equal(spawnedAcp.length, 1);
    assert.equal(spawnedAcp[0].autonomyMode, 'readonly');
    assert.equal(spawnedAcp[0].workspaceRoot, 'D:/Repos/rocketchatx');
    assert.equal(delegateMsg.status, 'resolved');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].replyToId, 'mbx-bridge-del-1');
    assert.equal(replies[0].body.acknowledgedAction, 'delegate_worker');
    assert.equal(replies[0].body.status, 'executed');

    // Simulate app restart (clear in-memory processedIds) -> resolved bridge action + ack reply MUST NOT re-execute or wake any bot!
    resetBotWakeupRuntimeState();
    const pollAfterRestart = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollAfterRestart.wokenCount, 0);
    assert.equal(spawnedAcp.length, 1);
    assert.equal(wokenCodex.length, 0);

    // 2. Out-of-process handover_workspace -> links workspace on targetBot, rebinds worker origin, sends handover wakeup, and acks
    const handoverMsg = makeBridgeMessage({
      id: 'mbx-bridge-ho-1',
      dispatchId: 'bridge-ho-1',
      senderId: reviewer.id,
      bodyJson: JSON.stringify({
        summary: 'Handover repo to Release Captain',
        toRole: 'coordinator',
        bridgeAction: 'handover_workspace',
        bridgeSource: 'bot_cli',
        originBotId: reviewer.id,
        hopCount: 0,
        payload: {
          targetBot: captain.id,
          workspaceRoot: 'D:/Repos/rocketchatx',
          workerSessionKey: 'acp-bridge-worker-1',
          summary: 'Code audit passed; ready for release checks.',
        },
      }),
    });
    mailboxStore.push(handoverMsg);

    const pollHandover = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollHandover.wokenCount, 1);
    assert.equal(pollHandover.errors.length, 0);
    assert.equal(handoverMsg.status, 'resolved');
    const updatedCaptain = useBotProfiles.getState().bots.find((b) => b.id === captain.id);
    assert.equal(updatedCaptain?.linkedWorkspaces.includes('D:/Repos/rocketchatx'), true);
    assert.equal(
      lookupWorkerOrigin({ sessionKey: 'acp-bridge-worker-1' })?.originBotId,
      captain.id,
    );
    assert.equal(replies.at(-1)?.replyToId, 'mbx-bridge-ho-1');
    assert.equal(replies.at(-1)?.body.acknowledgedAction, 'handover_workspace');

    // Follow-up poll wakes targetBot (Release Captain) with the handover notification
    const firstHandoverOutboundId = replies.at(-1)?.body.handoverMessageId as string;
    const pollCaptainWake = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollCaptainWake.wokenCount, 1);
    assert.equal(wokenCodex.length, 1);
    assert.equal(wokenCodex[0].threadId, 'thread-captain-home');
    // Mark captain's handled handover ask resolved so later restart simulations isolate bridge actions
    const firstHandoverOutbound = mailboxStore.find((m) => m.id === firstHandoverOutboundId);
    if (firstHandoverOutbound) firstHandoverOutbound.status = 'resolved';

    // 3. Out-of-process propose_create -> NEVER auto-creates a Bot; surfaces owner-confirmation attention and acks
    const botCountBeforeProposal = useBotProfiles.getState().bots.length;
    const proposeMsg = makeBridgeMessage({
      id: 'mbx-bridge-prop-1',
      dispatchId: 'bridge-prop-1',
      senderId: BUILTIN_BUTLER_BOT_ID,
      bodyJson: JSON.stringify({
        summary: 'Propose creating Bot "Incident Scribe" (incident-scribe)',
        toRole: 'coordinator',
        bridgeAction: 'propose_create',
        bridgeSource: 'bot_mcp',
        originBotId: BUILTIN_BUTLER_BOT_ID,
        hopCount: 0,
        payload: {
          name: 'Incident Scribe',
          slug: 'incident-scribe',
          purpose: 'Summarize active outage timelines and action items.',
          engineKind: 'acp',
          permissionMode: 'readonly',
        },
      }),
    });
    mailboxStore.push(proposeMsg);

    const pollProposal = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollProposal.wokenCount, 1);
    assert.equal(pollProposal.errors.length, 0);
    assert.equal(useBotProfiles.getState().bots.length, botCountBeforeProposal);
    assert.equal(
      useBotProfiles.getState().bots.some((b) => b.slug === 'incident-scribe'),
      false,
    );
    assert.equal(proposeMsg.status, 'resolved');
    const proposalSignal = attentionSignals.find((s) => s.requestId === 'mbx-bridge-prop-1');
    assert.ok(proposalSignal, 'propose_create must surface an owner-confirmation attention signal');
    assert.equal(proposalSignal.bucket, 'needs_you');
    assert.match(proposalSignal.title, /Incident Scribe/);
    assert.match(proposalSignal.summary, /incident-scribe/);
    assert.match(proposalSignal.summary, /Summarize active outage timelines/);
    assert.equal(replies.at(-1)?.body.acknowledgedAction, 'propose_create');
    assert.equal(replies.at(-1)?.body.created, false);

    // Re-poll does not duplicate proposal attention
    const pollProposalRepeat = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollProposalRepeat.wokenCount, 0);
    assert.equal(
      attentionSignals.filter((s) => s.requestId === 'mbx-bridge-prop-1').length,
      1,
    );

    // 4. Malformed/secret bridge envelope fails closed, resolves in SQLite with sanitized ack (NO secrets),
    //    never leaks into Butler wakeup, and never reappears after restart!
    const secretBridgeMsg = makeBridgeMessage({
      id: 'mbx-bridge-secret-1',
      dispatchId: 'bridge-secret-1',
      senderId: BUILTIN_BUTLER_BOT_ID,
      bodyJson: JSON.stringify({
        summary: 'Propose secret bot',
        toRole: 'coordinator',
        bridgeAction: 'propose_create',
        bridgeSource: 'bot_mcp',
        originBotId: BUILTIN_BUTLER_BOT_ID,
        payload: {
          name: 'Leak Bot',
          slug: 'leak-bot',
          purpose: 'Token sk-proj-1234567890abcdef999999',
        },
      }),
    });
    mailboxStore.push(secretBridgeMsg);
    const attentionBeforeMalformed = attentionSignals.length;
    const repliesBeforeMalformed = replies.length;
    const pollMalformed = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollMalformed.wokenCount, 0);
    assert.equal(pollMalformed.errors.length, 0);
    assert.equal(attentionSignals.length, attentionBeforeMalformed);
    assert.equal(wokenCodex.length, 1);
    assert.equal(secretBridgeMsg.status, 'resolved');
    assert.equal(replies.length, repliesBeforeMalformed + 1);
    const malformedAck = replies.at(-1)!;
    assert.equal(malformedAck.replyToId, 'mbx-bridge-secret-1');
    assert.equal(malformedAck.body.status, 'rejected_invalid_envelope');
    assert.doesNotMatch(JSON.stringify(malformedAck.body), /sk-proj-/);

    // After restart, resolved malformed bridge message never reappears or emits another ack/wakeup
    resetBotWakeupRuntimeState();
    const pollMalformedAfterRestart = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollMalformedAfterRestart.wokenCount, 0);
    assert.equal(pollMalformedAfterRestart.errors.length, 0);
    assert.equal(replies.length, repliesBeforeMalformed + 1);
    assert.equal(attentionSignals.length, attentionBeforeMalformed);
    assert.equal(wokenCodex.length, 1);

    // 4b. Handover hopCount propagation (hopCount: 2 -> 3) & loop block (hopCount: 4 -> rejected_hop_limit, resolved, not retried)
    const handoverHop2Msg = makeBridgeMessage({
      id: 'mbx-bridge-ho-hop2',
      dispatchId: 'bridge-ho-hop2',
      senderId: reviewer.id,
      bodyJson: JSON.stringify({
        summary: 'Handover hop 2',
        toRole: 'coordinator',
        bridgeAction: 'handover_workspace',
        bridgeSource: 'bot_mcp',
        originBotId: reviewer.id,
        accountScope: scope,
        hopCount: 2,
        payload: {
          targetBot: captain.id,
          workspaceRoot: 'D:/Repos/rocketchatx',
          workerSessionKey: 'acp-bridge-worker-1',
          summary: 'Chained handover at hop 2',
        },
      }),
    });
    mailboxStore.push(handoverHop2Msg);
    const pollHoHop2 = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollHoHop2.wokenCount, 1);
    assert.equal(pollHoHop2.errors.length, 0);
    assert.equal(handoverHop2Msg.status, 'resolved');
    assert.equal(lookupWorkerOrigin({ sessionKey: 'acp-bridge-worker-1' })?.hopCount, 3);
    assert.equal(replies.at(-1)?.body.hopCount, 3);
    const handoverOutboundId = replies.at(-1)?.body.handoverMessageId as string;
    const handoverOutbound = mailboxStore.find((m) => m.id === handoverOutboundId);
    assert.ok(handoverOutbound, 'handover should emit outbound wakeup message');
    assert.equal(
      (JSON.parse(handoverOutbound.bodyJson) as { botRouting?: { hopCount?: number } }).botRouting?.hopCount,
      3,
    );
    // Drain the outbound captain wakeup and mark resolved so later restart checks stay clean
    await pollAndDispatchBotWakeups(scope);
    handoverOutbound.status = 'resolved';

    // Handover at hopCount: 4 -> next hop would be 5 > maxHops (4) -> deterministically rejected & resolved, NOT retried!
    const handoverHop4Msg = makeBridgeMessage({
      id: 'mbx-bridge-ho-hop4',
      dispatchId: 'bridge-ho-hop4',
      senderId: reviewer.id,
      bodyJson: JSON.stringify({
        summary: 'Handover loop overflow',
        toRole: 'coordinator',
        bridgeAction: 'handover_workspace',
        bridgeSource: 'bot_mcp',
        originBotId: reviewer.id,
        accountScope: scope,
        hopCount: 4,
        payload: {
          targetBot: captain.id,
          workspaceRoot: 'D:/Repos/rocketchatx',
          summary: 'Loop attempt at hop 4',
        },
      }),
    });
    mailboxStore.push(handoverHop4Msg);
    const repliesBeforeHop4 = replies.length;
    const pollHoHop4 = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollHoHop4.wokenCount, 0);
    assert.equal(pollHoHop4.errors.length, 0);
    assert.equal(handoverHop4Msg.status, 'resolved');
    assert.equal(replies.length, repliesBeforeHop4 + 1);
    assert.equal(replies.at(-1)?.replyToId, 'mbx-bridge-ho-hop4');
    assert.equal(replies.at(-1)?.body.status, 'rejected_hop_limit');

    // Delegate worker exceeding hop limit (> 4) is also deterministically resolved with rejected_hop_limit
    const delegateHop5Msg = makeBridgeMessage({
      id: 'mbx-bridge-del-hop5',
      dispatchId: 'bridge-del-hop5',
      senderId: reviewer.id,
      bodyJson: JSON.stringify({
        summary: 'Delegate hop overflow',
        toRole: 'coordinator',
        bridgeAction: 'delegate_worker',
        bridgeSource: 'bot_mcp',
        originBotId: reviewer.id,
        accountScope: scope,
        hopCount: 5,
        payload: {
          title: 'Hop 5 overflow',
          prompt: 'Should be rejected deterministically',
          workspaceRoot: 'D:/Repos/rocketchatx',
        },
      }),
    });
    mailboxStore.push(delegateHop5Msg);
    const spawnedBeforeHop5 = spawnedAcp.length;
    const pollDelHop5 = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollDelHop5.wokenCount, 0);
    assert.equal(pollDelHop5.errors.length, 0);
    assert.equal(spawnedAcp.length, spawnedBeforeHop5);
    assert.equal(delegateHop5Msg.status, 'resolved');
    assert.equal(replies.at(-1)?.replyToId, 'mbx-bridge-del-hop5');
    assert.equal(replies.at(-1)?.body.status, 'rejected_hop_limit');

    // After restart, neither hop-limit rejected message retries or executes
    resetBotWakeupRuntimeState();
    const repliesBeforeHopRestart = replies.length;
    const pollAfterHopRestart = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollAfterHopRestart.wokenCount, 0);
    assert.equal(pollAfterHopRestart.errors.length, 0);
    assert.equal(replies.length, repliesBeforeHopRestart);

    // 4c. Cross-account-scope bridge action fence & missing originBot ack policy
    const scopeB = 'wave5-bridge-other-scope@local';
    const scopeAMsg = makeBridgeMessage({
      id: 'mbx-bridge-scope-a-1',
      dispatchId: 'bridge-scope-a-1',
      senderId: BUILTIN_BUTLER_BOT_ID,
      bodyJson: JSON.stringify({
        summary: 'Delegate from Scope A Butler',
        toRole: 'coordinator',
        bridgeAction: 'delegate_worker',
        bridgeSource: 'bot_mcp',
        originBotId: BUILTIN_BUTLER_BOT_ID,
        accountScope: scope,
        hopCount: 0,
        payload: {
          title: 'Scope A Butler Work',
          prompt: 'Run only in Scope A',
          workspaceRoot: 'D:/Repos/rocketchatx',
          agentId: 'claude-code',
          runtime: 'acp',
        },
      }),
    });
    mailboxStore.push(scopeAMsg);

    // Scope B has its own `bot:butler`, MUST NOT execute, mark processed, or ack Scope A's message!
    await useBotProfiles.getState().hydrateBots(scopeB);
    const repliesBeforeScopeB = replies.length;
    const spawnedBeforeScopeB = spawnedAcp.length;
    const pollScopeB = await pollAndDispatchBotWakeups(scopeB);
    assert.equal(pollScopeB.wokenCount, 0);
    assert.equal(pollScopeB.errors.length, 0);
    assert.equal(spawnedAcp.length, spawnedBeforeScopeB);
    assert.equal(replies.length, repliesBeforeScopeB);
    assert.equal(scopeAMsg.status, 'pending');
    assert.equal(
      getBotWakeupRouterStateSnapshot(scopeB).processedIds.has('mbx-bridge-scope-a-1'),
      false,
    );

    // Switching back to Scope A executes & acks Scope A's message cleanly!
    await useBotProfiles.getState().hydrateBots(scope);
    const pollScopeA = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollScopeA.wokenCount, 1);
    assert.equal(pollScopeA.errors.length, 0);
    assert.equal(spawnedAcp.length, spawnedBeforeScopeB + 1);
    assert.equal(scopeAMsg.status, 'resolved');
    assert.equal(replies.at(-1)?.replyToId, 'mbx-bridge-scope-a-1');
    assert.equal(replies.at(-1)?.body.status, 'executed');

    // Missing originBot WITH matching accountScope -> acked (`skipped_missing_origin`)
    const missingScopedMsg = makeBridgeMessage({
      id: 'mbx-bridge-missing-scoped',
      dispatchId: 'bridge-missing-scoped',
      senderId: 'bot:ghost',
      bodyJson: JSON.stringify({
        bridgeAction: 'delegate_worker',
        bridgeSource: 'bot_mcp',
        originBotId: 'bot:ghost',
        accountScope: scope,
        hopCount: 0,
        payload: {
          title: 'Ghost scoped',
          prompt: 'Missing origin bot in this scope',
          workspaceRoot: 'D:/Repos/rocketchatx',
        },
      }),
    });
    // Missing originBot WITHOUT accountScope -> marked processed locally without mutating SQLite status
    const missingUnscopedMsg = makeBridgeMessage({
      id: 'mbx-bridge-missing-unscoped',
      dispatchId: 'bridge-missing-unscoped',
      senderId: 'bot:ghost-other',
      bodyJson: JSON.stringify({
        bridgeAction: 'delegate_worker',
        bridgeSource: 'bot_mcp',
        originBotId: 'bot:ghost-other',
        hopCount: 0,
        payload: {
          title: 'Ghost unscoped',
          prompt: 'Missing origin bot without scope',
          workspaceRoot: 'D:/Repos/rocketchatx',
        },
      }),
    });
    mailboxStore.push(missingScopedMsg, missingUnscopedMsg);
    const pollMissing = await pollAndDispatchBotWakeups(scope);
    assert.equal(pollMissing.wokenCount, 0);
    assert.equal(pollMissing.errors.length, 0);
    assert.equal(missingScopedMsg.status, 'resolved');
    assert.equal(
      replies.find((r) => r.replyToId === 'mbx-bridge-missing-scoped')?.body.status,
      'skipped_missing_origin',
    );
    assert.equal(missingUnscopedMsg.status, 'pending');
    assert.equal(
      replies.some((r) => r.replyToId === 'mbx-bridge-missing-unscoped'),
      false,
    );
    assert.equal(
      getBotWakeupRouterStateSnapshot(scope).processedIds.has('mbx-bridge-missing-unscoped'),
      true,
    );
    useBotProfiles.getState().resetForScope(scopeB);
    await useBotProfiles.getState().hydrateBots(scope);

    // 5. Poison bridge action retry bound (MAX_WAKEUP_DELIVERY_ATTEMPTS = 3)
    let poisonAttempts = 0;
    const restorePoison = setBotOrchestrationDriversForTests({
      startAcpWorker: async () => {
        poisonAttempts += 1;
        throw new Error('simulated bridge worker crash');
      },
    });
    try {
      const poisonMsg = makeBridgeMessage({
        id: 'mbx-bridge-poison-1',
        dispatchId: 'bridge-poison-1',
        senderId: reviewer.id,
        bodyJson: JSON.stringify({
          summary: 'Delegate worker: Poison task',
          toRole: 'coordinator',
          bridgeAction: 'delegate_worker',
          bridgeSource: 'bot_mcp',
          originBotId: reviewer.id,
          hopCount: 0,
          payload: {
            title: 'Poison task',
            prompt: 'Crash deterministically',
            workspaceRoot: 'D:/Repos/rocketchatx',
            agentId: 'claude-code',
            runtime: 'acp',
          },
        }),
      });
      mailboxStore.push(poisonMsg);

      for (let i = 0; i < MAX_WAKEUP_DELIVERY_ATTEMPTS; i += 1) {
        const res = await pollAndDispatchBotWakeups(scope);
        assert.equal(res.wokenCount, 0);
        assert.equal(res.errors.length, 1);
      }
      assert.equal(poisonAttempts, MAX_WAKEUP_DELIVERY_ATTEMPTS);
      assert.equal(poisonMsg.status, 'resolved');
      assert.ok(
        attentionSignals.some(
          (s) => s.requestId === 'mbx-bridge-poison-1' && /尝试 3 次|3 attempts/.test(s.summary),
        ),
        'poison bridge action must surface attention after hitting retry bound',
      );

      // 4th poll MUST NOT retry the exhausted poison bridge action
      const poll4 = await pollAndDispatchBotWakeups(scope);
      assert.equal(poll4.errors.length, 0);
      assert.equal(poisonAttempts, MAX_WAKEUP_DELIVERY_ATTEMPTS);
    } finally {
      restorePoison();
    }
  } finally {
    restoreDrivers();
    resetBotOrchestrationDriversForTests();
    resetBotWakeupRuntimeState();
    resetWorkLedger();
    useBotProfiles.getState().resetForScope(scope);
    restoreStorage();
  }
});

test('Wave 5 DP10 startBotSession: launches ACP session in bot.homeDir & binds activeAcpSessionKey, focuses Butler/Codex thread & binds activeChatThreadId, and refuses paused/missing/unconfigured-ACP bots', async () => {
  const restoreStorage = installMemoryLocalStorage();
  const scope = 'wave5-start-bot-session@local';
  const prevAgents = useAcpAgents.getState().agents;

  const acpCalls: Array<{
    agentId: string;
    homeDir: string;
    preamble: string;
    initialPrompt?: string;
    existingSessionKey?: string | null;
  }> = [];
  const codexCalls: Array<{
    botId: string;
    workspaceRoot: string;
    preamble: string;
    initialPrompt?: string;
    existingThreadId?: string | null;
  }> = [];

  const restoreDrivers = setBotOrchestrationDriversForTests({
    isDesktop: () => false,
    startAcpBotSession: async (input) => {
      acpCalls.push({
        agentId: input.agentId,
        homeDir: input.homeDir,
        preamble: input.preamble,
        initialPrompt: input.initialPrompt,
        existingSessionKey: input.existingSessionKey,
      });
      return { sessionKey: `acp-bot-session-${acpCalls.length}` };
    },
    startCodexBotThread: async (input) => {
      codexCalls.push({
        botId: input.bot.id,
        workspaceRoot: input.workspaceRoot,
        preamble: input.preamble,
        initialPrompt: input.initialPrompt,
        existingThreadId: input.existingThreadId,
      });
      return {
        threadId: `codex-bot-thread-${codexCalls.length}`,
        workspaceRoot: input.workspaceRoot,
      };
    },
  });

  try {
    resetBotWakeupRuntimeState();
    useBotProfiles.getState().resetForScope(scope);
    await useBotProfiles.getState().hydrateBots(scope);

    useAcpAgents.setState({
      agents: [
        {
          id: 'disabled-agent',
          name: 'Disabled Agent',
          preset: 'custom',
          command: 'disabled',
          args: [],
          enabled: false,
          autoApproveSafeReads: true,
          sourceScope: null,
          description: null,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'claude-code',
          name: 'Claude Code',
          preset: 'claude-code',
          command: 'claude',
          args: ['--rocketx-acp-bridge=claude'],
          enabled: true,
          autoApproveSafeReads: true,
          sourceScope: null,
          description: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    // 1. ACP Bot (auto-picks enabled ACP agent when engineAgentId is unset, launches in bot.homeDir, binds activeAcpSessionKey)
    const acpBot = await useBotProfiles.getState().createBot(scope, {
      name: 'ACP Strategist',
      purpose: 'Coordinate releases from ACP engine',
      engineKind: 'acp',
      permissionMode: 'confirm',
    });

    const acpResult = await startBotSession({
      accountScope: scope,
      botId: acpBot.id,
      initialPrompt: 'Summarize open blockers',
    });
    assert.deepEqual(acpResult, {
      botId: acpBot.id,
      engineKind: 'acp',
      targetKind: 'acp_session',
      sessionRef: 'acp-bot-session-1',
      homeDir: acpBot.homeDir,
    });
    assert.equal(acpCalls.length, 1);
    assert.equal(acpCalls[0].agentId, 'claude-code');
    assert.equal(acpCalls[0].homeDir, acpBot.homeDir);
    assert.match(acpCalls[0].preamble, /<rocketx_bot_identity>/);
    assert.match(acpCalls[0].preamble, /rocketx_bot_delegate_worker/);
    assert.equal(acpCalls[0].initialPrompt, 'Summarize open blockers');
    const updatedAcpBot = useBotProfiles.getState().bots.find((b) => b.id === acpBot.id);
    assert.equal(updatedAcpBot?.activeAcpSessionKey, 'acp-bot-session-1');

    // Explicit agentIdOverride takes precedence
    const acpOverrideRes = await startBotSession({
      accountScope: scope,
      botId: acpBot.id,
      agentIdOverride: 'custom-gemini',
    });
    assert.equal(acpOverrideRes.sessionRef, 'acp-bot-session-2');
    assert.equal(acpCalls[1].agentId, 'custom-gemini');
    assert.equal(acpCalls[1].existingSessionKey, 'acp-bot-session-1');

    // Disabled ACP agent refuses cleanly
    await assert.rejects(
      () =>
        startBotSession({
          accountScope: scope,
          botId: acpBot.id,
          agentIdOverride: 'disabled-agent',
        }),
      /disabled/i,
    );

    // No enabled ACP agent errors cleanly
    useAcpAgents.setState({ agents: [] });
    await assert.rejects(
      () =>
        startBotSession({
          accountScope: scope,
          botId: acpBot.id,
        }),
      /No enabled ACP agent/i,
    );

    // 2. pi_butler & codex Bots select Bot, focus/create Codex thread, bind activeChatThreadId
    const butlerRes = await startBotSession({
      accountScope: scope,
      botId: BUILTIN_BUTLER_BOT_ID,
      initialPrompt: 'Good morning',
    });
    assert.equal(butlerRes.botId, BUILTIN_BUTLER_BOT_ID);
    assert.equal(butlerRes.engineKind, 'pi_butler');
    assert.equal(butlerRes.targetKind, 'codex_thread');
    assert.equal(butlerRes.sessionRef, 'codex-bot-thread-1');
    assert.equal(useBotProfiles.getState().activeBotId, BUILTIN_BUTLER_BOT_ID);
    assert.equal(
      useBotProfiles.getState().bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)?.activeChatThreadId,
      'codex-bot-thread-1',
    );
    assert.equal(codexCalls[0].initialPrompt, 'Good morning');

    const codexBot = await useBotProfiles.getState().createBotFromTemplate(scope, 'pr-reviewer');
    assert.equal(codexBot.engineKind, 'codex');
    const codexRes = await startBotSession({
      accountScope: scope,
      botId: codexBot.id,
    });
    assert.equal(codexRes.botId, codexBot.id);
    assert.equal(codexRes.engineKind, 'codex');
    assert.equal(codexRes.targetKind, 'codex_thread');
    assert.equal(codexRes.sessionRef, 'codex-bot-thread-2');
    assert.equal(useBotProfiles.getState().activeBotId, codexBot.id);
    assert.equal(
      useBotProfiles.getState().bots.find((b) => b.id === codexBot.id)?.activeChatThreadId,
      'codex-bot-thread-2',
    );

    // 3. Refuses paused and missing Bots
    await useBotProfiles.getState().updateBot(scope, {
      botId: codexBot.id,
      paused: true,
    });
    await assert.rejects(
      () => startBotSession({ accountScope: scope, botId: codexBot.id }),
      /paused/i,
    );
    await assert.rejects(
      () => startBotSession({ accountScope: scope, botId: 'bot:does-not-exist' }),
      /not found/i,
    );
  } finally {
    useAcpAgents.setState({ agents: prevAgents });
    restoreDrivers();
    resetBotOrchestrationDriversForTests();
    resetBotWakeupRuntimeState();
    useBotProfiles.getState().resetForScope(scope);
    restoreStorage();
  }
});

// ===========================================================================
// 4. Preamble, Wiring, & 1:1 i18n Parity
// ===========================================================================

test('Wave 5 preamble documents rocketx_bot_* MCP & CLI fallback, UI/controller wiring is intact, and all agent.bots.bridge.* keys have 1:1 zh-CN/en-US parity', () => {
  const bot = createDefaultLocalButlerBot('preamble-scope@local');
  const preamble = buildBotSessionPreamble({
    bot,
    soulContent: '# SOUL\nCoordinate cleanly.',
    memoryContent: '- Prefer concise updates.',
  });

  // Preamble documents all 8 rocketx_bot_* MCP tools + CLI fallback + built-in host tools
  for (const toolName of BOT_MCP_TOOL_NAMES) {
    assert.ok(
      preamble.includes(toolName),
      `buildBotSessionPreamble must document MCP tool ${toolName}`,
    );
  }
  assert.match(preamble, /ROCKETX_BOT_CLI_COMMAND/);
  assert.match(preamble, /--bot-cli/);
  assert.match(preamble, /bot_delegate_worker/);

  // AppServerController & codexWorkspace bridge wiring
  const appServerSource = readFileSync('apps/web/src/agent/AppServerController.ts', 'utf8');
  assert.match(appServerSource, /botBridgeContextProvider/);
  assert.match(appServerSource, /resolveThreadConfig/);

  const codexWorkspaceSource = readFileSync('apps/web/src/stores/codexWorkspace.ts', 'utf8');
  assert.match(codexWorkspaceSource, /botBridgeContextProvider/);

  // BotStudioDrawer Engine Bridge UI wiring & type-scale hygiene
  const drawerSource = readFileSync('apps/web/src/components/BotStudioDrawer.tsx', 'utf8');
  assert.match(drawerSource, /getButlerBotBridgeConfig/);
  assert.match(drawerSource, /buildFallbackBotBridgeConfig/);
  assert.match(drawerSource, /formatExternalMcpClientConfigJson/);
  assert.match(drawerSource, /startBotSession/);
  assert.match(drawerSource, /agent\.bots\.bridge\.title/);
  assert.match(drawerSource, /agent\.bots\.bridge\.copyMcpJsonBtn/);
  assert.match(drawerSource, /agent\.bots\.bridge\.launchSessionBtn/);
  assert.doesNotMatch(drawerSource, /text-\[\d+(?:\.\d+)?px\]/);

  // Exact 1:1 key & placeholder parity for all agent.bots.* keys (including new agent.bots.bridge.*)
  const expectedBridgeKeys = [
    'agent.bots.bridge.title',
    'agent.bots.bridge.desc',
    'agent.bots.bridge.toolsCountBadge',
    'agent.bots.bridge.copyMcpJsonBtn',
    'agent.bots.bridge.copiedMcpJsonToast',
    'agent.bots.bridge.copyMcpJsonFailed',
    'agent.bots.bridge.launchSessionBtn',
    'agent.bots.bridge.launchingSessionBtn',
    'agent.bots.bridge.launchPausedHint',
    'agent.bots.bridge.launchedAcpStatus',
    'agent.bots.bridge.launchedThreadStatus',
    'agent.bots.bridge.launchFailed',
    'agent.bots.bridge.loadingConfig',
  ] as const;

  const zhBotKeys = Object.keys(zhCN)
    .filter((k) => k.startsWith('agent.bots.'))
    .sort();
  const enBotKeys = Object.keys(enUS)
    .filter((k) => k.startsWith('agent.bots.'))
    .sort();
  assert.deepEqual(enBotKeys, zhBotKeys);

  for (const key of expectedBridgeKeys) {
    assert.ok(key in zhCN, `missing zh-CN key: ${key}`);
    assert.ok(key in enUS, `missing en-US key: ${key}`);
    const zhVal = zhCN[key];
    const enVal = enUS[key];
    assert.ok(zhVal.trim().length > 0);
    assert.ok(enVal.trim().length > 0);
    assert.deepEqual(placeholdersOf(enVal), placeholdersOf(zhVal));
    assert.equal(/[\u4e00-\u9fff]/.test(enVal), false, `en-US key ${key} must not contain CJK`);
  }
});

test('Wave 5 AppServerController: botBridgeContextProvider injects rocketx_bot MCP into thread/start config and never blocks when provider throws', async () => {
  const writes: Record<string, unknown>[] = [];
  let handlers: Parameters<CodexTransport['start']>[0] | undefined;
  const fakeTransport: CodexTransport = {
    async start(h) {
      handlers = h;
      return {
        processId: 'w5-app-server',
        version: CODEX_APP_SERVER_VERSION,
        runtimeSource: 'bundled',
        managedSkillRoots: ['D:/skills'],
      };
    },
    async write(msg) {
      writes.push(msg);
    },
    async stop() {
      return undefined;
    },
  };

  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const answerLatest = async (method: string, result: unknown) => {
    for (let i = 0; i < 20; i += 1) {
      await tick();
      const req = [...writes].reverse().find((w) => w.method === method && 'id' in w);
      if (req) {
        handlers?.onLine(JSON.stringify({ id: req.id, result }));
        return req;
      }
    }
    throw new Error(`Missing request for ${method}`);
  };

  const MODEL = {
    id: 'gpt-w5',
    model: 'gpt-w5',
    upgrade: null,
    upgradeInfo: null,
    availabilityNux: null,
    displayName: 'GPT W5',
    description: 'test',
    hidden: false,
    supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'balanced' }],
    defaultReasoningEffort: 'medium',
    inputModalities: ['text'],
    supportsPersonality: false,
    additionalSpeedTiers: [],
    serviceTiers: [],
    defaultServiceTier: null,
    isDefault: true,
  };

  let shouldThrow = false;
  const restoreBusiness = setBusinessMcpLaunchConfigProvider(async () => ({
    command: 'rocketx.exe',
    args: ['--business-mcp'],
  }));
  const restoreBridge = setBotBridgeMcpConfigProvider(async (scope, botId) =>
    buildFallbackBotBridgeConfig(scope, botId),
  );

  const controller = new AppServerController({
    transportFactory: () => fakeTransport,
    botBridgeContextProvider: () => {
      if (shouldThrow) throw new Error('simulated scope failure');
      return { accountScope: 'w5@local', botId: 'bot:pr-reviewer' };
    },
  });

  try {
    const connectPromise = controller.connect('sess-w5', 'D:/workspace');
    await answerLatest('initialize', {
      userAgent: `Codex Desktop/${CODEX_APP_SERVER_VERSION} (Windows)`,
      codexHome: 'C:/Users/test/.codex',
      platformFamily: 'windows',
      platformOs: 'windows',
    });
    await answerLatest('skills/extraRoots/set', {});
    await answerLatest('model/list', { data: [MODEL], nextCursor: null });
    await answerLatest('permissionProfile/list', {
      data: [
        { id: ':workspace', description: null, allowed: true },
        { id: ':danger-full-access', description: null, allowed: true },
      ],
      nextCursor: null,
    });
    await answerLatest('skills/list', { data: [{ cwd: 'D:/workspace', skills: [], errors: [] }] });
    await answerLatest('app/list', { data: [], nextCursor: null });
    await answerLatest('plugin/list', {
      marketplaces: [],
      marketplaceLoadErrors: [],
      featuredPluginIds: [],
    });
    await connectPromise;

    const startPromise1 = controller.startThread({
      model: 'gpt-w5',
      effort: 'medium',
      permissionPreset: 'auto',
    });
    const req1 = await answerLatest('thread/start', {
      thread: {
        id: 'th-w5-1',
        name: null,
        preview: '',
        status: { type: 'idle' },
        updatedAt: 1,
        createdAt: 1,
        turns: [],
        cwd: 'D:/workspace',
      },
    });
    await answerLatest('thread/memoryMode/set', {});
    await answerLatest('thread/settings/update', {});
    await startPromise1;

    const params1 = req1.params as { config?: { mcp_servers?: Record<string, { command: string; args: string[] }> } };
    assert.equal(params1.config?.mcp_servers?.rocketx_business?.command, 'rocketx.exe');
    assert.equal(params1.config?.mcp_servers?.rocketx_bot?.command, 'rocketx');
    assert.ok(params1.config?.mcp_servers?.rocketx_bot?.args.includes('bot:pr-reviewer'));

    // Throwing botBridgeContextProvider must never block thread/start
    shouldThrow = true;
    writes.length = 0;
    const startPromise2 = controller.startThread({
      model: 'gpt-w5',
      effort: 'medium',
      permissionPreset: 'auto',
    });
    const req2 = await answerLatest('thread/start', {
      thread: {
        id: 'th-w5-2',
        name: null,
        preview: '',
        status: { type: 'idle' },
        updatedAt: 2,
        createdAt: 2,
        turns: [],
        cwd: 'D:/workspace',
      },
    });
    await answerLatest('thread/memoryMode/set', {});
    await answerLatest('thread/settings/update', {});
    await startPromise2;

    const params2 = req2.params as { config?: { mcp_servers?: Record<string, unknown> } };
    assert.ok(params2.config?.mcp_servers?.rocketx_business);
    assert.equal(params2.config?.mcp_servers?.rocketx_bot, undefined);
  } finally {
    await controller.stop();
    restoreBridge();
    restoreBusiness();
  }
});

