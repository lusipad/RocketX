/**
 * Strict DP1 pure module: RocketX engine-agnostic Bot MCP & CLI bridge contract.
 *
 * Pinned 1:1 with Rust `apps/desktop/src-tauri/src/bot_mcp.rs`:
 * - Server name (`rocketx_bot`) & exact 8 MCP tool names
 * - `BotBridgeLaunchConfig` launch/env contract
 * - Strict, fail-closed `parseBridgeActionEnvelope` for DispatchMailbox bridge actions
 *   (`delegate_worker`, `handover_workspace`, `propose_create`)
 * - Sanitized external MCP client config JSON formatter & web-preview fallback config
 *
 * ZERO imports from stores/, agent/, kernel/, lan/, platform/, lib/client.ts,
 * or Tauri runtime APIs. May import only pure types/helpers from `./botProfiles`
 * and `./dispatchMailbox`.
 */

import {
  BUILTIN_BUTLER_SLUG,
  detectBotSecretPattern,
  isBotEngineKind,
  isBotPermissionMode,
  isValidBotSlug,
  type BotEngineKind,
  type BotPermissionMode,
} from './botProfiles';
import type { MailboxMessageRecord } from './dispatchMailbox';

export const BOT_MCP_SERVER_NAME = 'rocketx_bot' as const;

export const BOT_MCP_TOOL_NAMES = [
  'rocketx_bot_list',
  'rocketx_bot_home_read',
  'rocketx_bot_memory_append',
  'rocketx_bot_mailbox_list',
  'rocketx_bot_mailbox_send',
  'rocketx_bot_delegate_worker',
  'rocketx_bot_handover_workspace',
  'rocketx_bot_propose_create',
] as const;

export type BotMcpToolName = (typeof BOT_MCP_TOOL_NAMES)[number];

export type BotBridgeSource = 'bot_mcp' | 'bot_cli';

export type BridgeActionKind =
  | 'delegate_worker'
  | 'handover_workspace'
  | 'propose_create';

export interface BotBridgeLaunchConfig {
  serverName: string;
  command: string;
  mcpArgs: string[];
  cliArgs: string[];
  dataDir: string;
  accountScope: string;
  botId: string | null;
  env: Record<string, string>;
  toolNames: string[];
}

export type DispatchMailboxMessageRecord = MailboxMessageRecord & {
  metadataJson?: string | null;
  toRole?: string | null;
};

export interface ParsedDelegateWorkerBridgeAction {
  kind: 'delegate_worker';
  messageId: string;
  dispatchId: string;
  bridgeSource: BotBridgeSource;
  originBotId: string;
  accountScope?: string;
  hopCount: number;
  title: string;
  prompt: string;
  workspaceRoot: string;
  agentId?: string;
  runtime?: 'acp' | 'codex';
  autonomyMode?: BotPermissionMode;
  isolateWorktree?: boolean;
  todoId?: string;
  acceptance?: string[];
}

export interface ParsedHandoverWorkspaceBridgeAction {
  kind: 'handover_workspace';
  messageId: string;
  dispatchId: string;
  bridgeSource: BotBridgeSource;
  originBotId: string;
  accountScope?: string;
  hopCount?: number;
  targetBot: string;
  workspaceRoot: string;
  workerSessionKey?: string;
  nativeSessionId?: string;
  todoId?: string;
  summary?: string;
}

export interface ParsedProposeCreateBridgeAction {
  kind: 'propose_create';
  messageId: string;
  dispatchId: string;
  bridgeSource: BotBridgeSource;
  originBotId: string;
  accountScope?: string;
  name: string;
  slug: string;
  purpose: string;
  templateId?: string | null;
  engineKind?: BotEngineKind;
  permissionMode?: BotPermissionMode;
}

export type ParsedBridgeActionEnvelope =
  | ParsedDelegateWorkerBridgeAction
  | ParsedHandoverWorkspaceBridgeAction
  | ParsedProposeCreateBridgeAction;

const MAX_BRIDGE_PROMPT_BYTES = 64 * 1024;
const MAX_BRIDGE_PATH_CHARS = 512;
const MAX_BRIDGE_ID_CHARS = 256;
const MAX_BRIDGE_TITLE_CHARS = 512;
const MAX_BRIDGE_NAME_CHARS = 80;
const MAX_BRIDGE_PURPOSE_CHARS = 512;
const MAX_BRIDGE_SUMMARY_CHARS = 4_096;
const MAX_BRIDGE_TEMPLATE_ID_CHARS = 128;
const MAX_BRIDGE_ACCEPTANCE_ITEMS = 32;
const MAX_BRIDGE_ACCEPTANCE_ITEM_CHARS = 512;
const MAX_BRIDGE_HOP_COUNT = 100;

// All ASCII C0/DEL control characters (including NUL, CR, LF, TAB)
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
// Control characters disallowed in multi-line text (keeps \t, \n, \r; rejects NUL and other C0/DEL)
const DISALLOWED_MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// Parent directory traversal segment (`..` standalone or bounded by `/` or `\`), matching bot_mcp.rs
const PARENT_TRAVERSAL_SEGMENT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseJsonObject(raw: unknown): {
  present: boolean;
  valid: boolean;
  obj: Record<string, unknown> | null;
} {
  if (raw === undefined || raw === null) {
    return { present: false, valid: true, obj: null };
  }
  if (typeof raw !== 'string') {
    return { present: true, valid: false, obj: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { present: false, valid: true, obj: null };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const obj = asPlainObject(parsed);
    return { present: true, valid: obj !== null, obj };
  } catch {
    return { present: true, valid: false, obj: null };
  }
}

function findBridgeEnvelopeObject(
  root: Record<string, unknown>,
): Record<string, unknown> | null {
  if ('bridgeAction' in root) {
    return root;
  }
  if (typeof root.metadataJson === 'string' && root.metadataJson.trim()) {
    const nested = parseJsonObject(root.metadataJson);
    if (nested.obj && 'bridgeAction' in nested.obj) {
      return nested.obj;
    }
  }
  for (const key of ['metadata', 'meta']) {
    const nested = asPlainObject(root[key]);
    if (nested && 'bridgeAction' in nested) {
      return nested;
    }
  }
  return null;
}

function readStrictSingleLine(
  value: unknown,
  maxChars: number,
): string | null {
  if (typeof value !== 'string') return null;
  if (CONTROL_CHARS_RE.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || value.length > maxChars || trimmed.length > maxChars) return null;
  return trimmed;
}

function readStrictWorkspacePath(value: unknown): string | null {
  const path = readStrictSingleLine(value, MAX_BRIDGE_PATH_CHARS);
  if (!path) return null;
  if (PARENT_TRAVERSAL_SEGMENT_RE.test(path)) return null;
  return path;
}

function readOptionalStrictSingleLine(
  value: unknown,
  maxChars: number,
): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'string') return { ok: false };
  if (CONTROL_CHARS_RE.test(value)) return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (value.length > maxChars || trimmed.length > maxChars) return { ok: false };
  return { ok: true, value: trimmed };
}

function readStrictMultiline(
  value: unknown,
  options: { maxChars?: number; maxBytes?: number },
): string | null {
  if (typeof value !== 'string') return null;
  if (DISALLOWED_MULTILINE_CONTROL_RE.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (
    options.maxChars !== undefined
    && (value.length > options.maxChars || trimmed.length > options.maxChars)
  ) {
    return null;
  }
  if (options.maxBytes !== undefined && utf8ByteLength(value) > options.maxBytes) {
    return null;
  }
  return trimmed;
}

function readOptionalStrictMultiline(
  value: unknown,
  maxChars: number,
): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'string') return { ok: false };
  if (DISALLOWED_MULTILINE_CONTROL_RE.test(value)) return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (value.length > maxChars || trimmed.length > maxChars) return { ok: false };
  return { ok: true, value: trimmed };
}

function readOptionalAcceptance(
  value: unknown,
): { ok: true; value: string[] | undefined } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (!Array.isArray(value) || value.length > MAX_BRIDGE_ACCEPTANCE_ITEMS) {
    return { ok: false };
  }
  const items: string[] = [];
  for (const raw of value) {
    const item = readStrictMultiline(raw, { maxChars: MAX_BRIDGE_ACCEPTANCE_ITEM_CHARS });
    if (!item) return { ok: false };
    items.push(item);
  }
  return { ok: true, value: items };
}

function isBridgeSource(value: unknown): value is BotBridgeSource {
  return value === 'bot_mcp' || value === 'bot_cli';
}

function isBridgeActionKind(value: unknown): value is BridgeActionKind {
  return (
    value === 'delegate_worker'
    || value === 'handover_workspace'
    || value === 'propose_create'
  );
}

/**
 * Safely parses a DispatchMailbox message into a typed `ParsedBridgeActionEnvelope`
 * (`delegate_worker`, `handover_workspace`, or `propose_create`).
 *
 * Checks `message.metadataJson` first (when present on extended records) and falls
 * back to `message.bodyJson` (top-level or nested `metadata`/`meta`) so live SQLite
 * records from `dispatch_mailbox.rs` parse identically.
 *
 * Strictly fail-closed: returns `null` for ordinary non-bridge messages, malformed
 * JSON, invalid field types, oversized prompts/paths, NUL/control characters,
 * invalid/reserved slugs, or credential/secret patterns.
 */
export function parseBridgeActionEnvelope(
  message: DispatchMailboxMessageRecord,
): ParsedBridgeActionEnvelope | null {
  if (!message || typeof message !== 'object') return null;

  const messageId = readStrictSingleLine(message.id, MAX_BRIDGE_ID_CHARS);
  const dispatchId = readStrictSingleLine(message.dispatchId, MAX_BRIDGE_ID_CHARS);
  if (!messageId || !dispatchId) return null;

  let envelope: Record<string, unknown> | null = null;
  const metaParsed = parseJsonObject(message.metadataJson);
  if (metaParsed.present && !metaParsed.valid) {
    return null;
  }
  if (metaParsed.obj) {
    envelope = findBridgeEnvelopeObject(metaParsed.obj);
  }

  if (!envelope) {
    const bodyParsed = parseJsonObject(message.bodyJson);
    if (bodyParsed.obj) {
      envelope = findBridgeEnvelopeObject(bodyParsed.obj);
    }
  }

  if (!envelope) return null;

  const actionKind = envelope.bridgeAction;
  if (!isBridgeActionKind(actionKind)) return null;

  const bridgeSource = envelope.bridgeSource;
  if (!isBridgeSource(bridgeSource)) return null;

  let payload: Record<string, unknown>;
  if ('payload' in envelope && envelope.payload !== undefined) {
    const nestedPayload = asPlainObject(envelope.payload);
    if (!nestedPayload) return null;
    payload = nestedPayload;
  } else {
    payload = envelope;
  }

  const originBotId = readStrictSingleLine(
    envelope.originBotId ?? payload.originBotId,
    MAX_BRIDGE_ID_CHARS,
  );
  if (!originBotId) return null;

  const rawAccountScope =
    envelope.accountScope !== undefined ? envelope.accountScope : payload.accountScope;
  const accountScopeRes = readOptionalStrictSingleLine(
    rawAccountScope,
    MAX_BRIDGE_ID_CHARS,
  );
  if (!accountScopeRes.ok) return null;
  const accountScope = accountScopeRes.value;

  if (actionKind === 'delegate_worker') {
    const rawHopCount = envelope.hopCount !== undefined ? envelope.hopCount : payload.hopCount;
    let hopCount = 0;
    if (rawHopCount !== undefined) {
      if (
        typeof rawHopCount !== 'number'
        || !Number.isInteger(rawHopCount)
        || rawHopCount < 0
        || rawHopCount > MAX_BRIDGE_HOP_COUNT
      ) {
        return null;
      }
      hopCount = rawHopCount;
    }

    const title = readStrictSingleLine(payload.title, MAX_BRIDGE_TITLE_CHARS);
    const prompt = readStrictMultiline(payload.prompt, { maxBytes: MAX_BRIDGE_PROMPT_BYTES });
    const workspaceRoot = readStrictWorkspacePath(payload.workspaceRoot);
    if (!title || !prompt || !workspaceRoot) return null;

    const agentIdRes = readOptionalStrictSingleLine(payload.agentId, MAX_BRIDGE_ID_CHARS);
    if (!agentIdRes.ok) return null;

    let runtime: 'acp' | 'codex' | undefined;
    if (payload.runtime !== undefined && payload.runtime !== null) {
      if (payload.runtime !== 'acp' && payload.runtime !== 'codex') return null;
      runtime = payload.runtime;
    }

    let autonomyMode: BotPermissionMode | undefined;
    if (payload.autonomyMode !== undefined && payload.autonomyMode !== null) {
      if (!isBotPermissionMode(payload.autonomyMode)) return null;
      autonomyMode = payload.autonomyMode;
    }

    let isolateWorktree: boolean | undefined;
    if (payload.isolateWorktree !== undefined && payload.isolateWorktree !== null) {
      if (typeof payload.isolateWorktree !== 'boolean') return null;
      isolateWorktree = payload.isolateWorktree;
    }

    const todoIdRes = readOptionalStrictSingleLine(payload.todoId, MAX_BRIDGE_ID_CHARS);
    if (!todoIdRes.ok) return null;

    const acceptanceRes = readOptionalAcceptance(payload.acceptance);
    if (!acceptanceRes.ok) return null;

    return {
      kind: 'delegate_worker',
      messageId,
      dispatchId,
      bridgeSource,
      originBotId,
      ...(accountScope !== undefined ? { accountScope } : {}),
      hopCount,
      title,
      prompt,
      workspaceRoot,
      ...(agentIdRes.value !== undefined ? { agentId: agentIdRes.value } : {}),
      ...(runtime !== undefined ? { runtime } : {}),
      ...(autonomyMode !== undefined ? { autonomyMode } : {}),
      ...(isolateWorktree !== undefined ? { isolateWorktree } : {}),
      ...(todoIdRes.value !== undefined ? { todoId: todoIdRes.value } : {}),
      ...(acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
    };
  }

  if (actionKind === 'handover_workspace') {
    const rawHopCount = envelope.hopCount !== undefined ? envelope.hopCount : payload.hopCount;
    let hopCount: number | undefined;
    if (rawHopCount !== undefined) {
      if (
        typeof rawHopCount !== 'number'
        || !Number.isInteger(rawHopCount)
        || rawHopCount < 0
        || rawHopCount > MAX_BRIDGE_HOP_COUNT
      ) {
        return null;
      }
      hopCount = rawHopCount;
    }

    const targetBot = readStrictSingleLine(payload.targetBot, MAX_BRIDGE_ID_CHARS);
    const workspaceRoot = readStrictWorkspacePath(payload.workspaceRoot);
    if (!targetBot || !workspaceRoot) return null;

    const workerSessionKeyRes = readOptionalStrictSingleLine(
      payload.workerSessionKey,
      MAX_BRIDGE_ID_CHARS,
    );
    if (!workerSessionKeyRes.ok) return null;

    const nativeSessionIdRes = readOptionalStrictSingleLine(
      payload.nativeSessionId,
      MAX_BRIDGE_ID_CHARS,
    );
    if (!nativeSessionIdRes.ok) return null;

    const todoIdRes = readOptionalStrictSingleLine(payload.todoId, MAX_BRIDGE_ID_CHARS);
    if (!todoIdRes.ok) return null;

    const summaryRes = readOptionalStrictMultiline(payload.summary, MAX_BRIDGE_SUMMARY_CHARS);
    if (!summaryRes.ok) return null;

    return {
      kind: 'handover_workspace',
      messageId,
      dispatchId,
      bridgeSource,
      originBotId,
      ...(accountScope !== undefined ? { accountScope } : {}),
      ...(hopCount !== undefined ? { hopCount } : {}),
      targetBot,
      workspaceRoot,
      ...(workerSessionKeyRes.value !== undefined
        ? { workerSessionKey: workerSessionKeyRes.value }
        : {}),
      ...(nativeSessionIdRes.value !== undefined
        ? { nativeSessionId: nativeSessionIdRes.value }
        : {}),
      ...(todoIdRes.value !== undefined ? { todoId: todoIdRes.value } : {}),
      ...(summaryRes.value !== undefined ? { summary: summaryRes.value } : {}),
    };
  }

  // actionKind === 'propose_create'
  const name = readStrictSingleLine(payload.name, MAX_BRIDGE_NAME_CHARS);
  const slug = readStrictSingleLine(payload.slug, MAX_BRIDGE_ID_CHARS);
  const purpose = readStrictMultiline(payload.purpose, { maxChars: MAX_BRIDGE_PURPOSE_CHARS });
  if (!name || !slug || !purpose) return null;
  if (!isValidBotSlug(slug) || slug === BUILTIN_BUTLER_SLUG) return null;
  if (
    detectBotSecretPattern(name).matched
    || detectBotSecretPattern(purpose).matched
    || detectBotSecretPattern(slug).matched
  ) {
    return null;
  }

  let templateId: string | null | undefined;
  if (payload.templateId !== undefined) {
    if (payload.templateId === null) {
      templateId = null;
    } else {
      const templateIdRes = readOptionalStrictSingleLine(
        payload.templateId,
        MAX_BRIDGE_TEMPLATE_ID_CHARS,
      );
      if (!templateIdRes.ok) return null;
      if (
        templateIdRes.value !== undefined
        && detectBotSecretPattern(templateIdRes.value).matched
      ) {
        return null;
      }
      templateId = templateIdRes.value ?? null;
    }
  }

  let engineKind: BotEngineKind | undefined;
  if (payload.engineKind !== undefined && payload.engineKind !== null) {
    if (!isBotEngineKind(payload.engineKind)) return null;
    engineKind = payload.engineKind;
  }

  let permissionMode: BotPermissionMode | undefined;
  if (payload.permissionMode !== undefined && payload.permissionMode !== null) {
    if (!isBotPermissionMode(payload.permissionMode)) return null;
    permissionMode = payload.permissionMode;
  }

  return {
    kind: 'propose_create',
    messageId,
    dispatchId,
    bridgeSource,
    originBotId,
    ...(accountScope !== undefined ? { accountScope } : {}),
    name,
    slug,
    purpose,
    ...(templateId !== undefined ? { templateId } : {}),
    ...(engineKind !== undefined ? { engineKind } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
  };
}

/**
 * Formats a sanitized, copy-ready external MCP client JSON snippet (`mcpServers.rocketx_bot`)
 * containing only `{ command, args }` — never exposing unrelated environment secrets.
 */
export function formatExternalMcpClientConfigJson(config: BotBridgeLaunchConfig): string {
  const command =
    typeof config?.command === 'string' && !CONTROL_CHARS_RE.test(config.command)
      ? config.command.trim()
      : '';
  const args = Array.isArray(config?.mcpArgs)
    ? config.mcpArgs.filter(
        (arg): arg is string => typeof arg === 'string' && !CONTROL_CHARS_RE.test(arg),
      )
    : [];

  return JSON.stringify(
    {
      mcpServers: {
        [BOT_MCP_SERVER_NAME]: {
          command,
          args,
        },
      },
    },
    null,
    2,
  );
}

/**
 * Builds a deterministic fallback `BotBridgeLaunchConfig` for non-Tauri web preview
 * and unit tests, matching the Rust `butler_bot_bridge_config` contract.
 */
export function buildFallbackBotBridgeConfig(
  accountScope: string,
  botId?: string | null,
): BotBridgeLaunchConfig {
  const normalizedScope =
    readStrictSingleLine(accountScope, MAX_BRIDGE_ID_CHARS) ?? 'local';
  const normalizedBotId =
    botId !== undefined && botId !== null
      ? readStrictSingleLine(botId, MAX_BRIDGE_ID_CHARS)
      : null;

  const command = 'rocketx';
  const dataDir = `local://${normalizedScope}`;
  const botIdArgs = normalizedBotId ? ['--bot-id', normalizedBotId] : [];
  const mcpArgs = [
    '--bot-mcp',
    '--data-dir',
    dataDir,
    '--account-scope',
    normalizedScope,
    ...botIdArgs,
  ];
  const cliArgs = [
    '--bot-cli',
    '--data-dir',
    dataDir,
    '--account-scope',
    normalizedScope,
    ...botIdArgs,
  ];

  const env: Record<string, string> = {
    ROCKETX_BOT_MCP_COMMAND: command,
    ROCKETX_BOT_MCP_ARGS_JSON: JSON.stringify(mcpArgs),
    ROCKETX_BOT_CLI_COMMAND: command,
    ROCKETX_BOT_DATA_DIR: dataDir,
    ROCKETX_BOT_ACCOUNT_SCOPE: normalizedScope,
    ...(normalizedBotId ? { ROCKETX_BOT_ID: normalizedBotId } : {}),
  };

  return {
    serverName: BOT_MCP_SERVER_NAME,
    command,
    mcpArgs,
    cliArgs,
    dataDir,
    accountScope: normalizedScope,
    botId: normalizedBotId,
    env,
    toolNames: [...BOT_MCP_TOOL_NAMES],
  };
}
