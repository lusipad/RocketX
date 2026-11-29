/**
 * DP1 pure contract & helpers for RocketX managed CLI hooks (Claude Code / Codex CLI)
 * and workspace pre-trust configuration.
 *
 * Strict lower-triangular boundary: ZERO imports from stores/, agent/, kernel/, lan/, platform/, or lib/client.ts.
 */

export const HOOK_PRECEDENCE_STALE_MS = 120_000;
export const ROCKETX_MANAGED_HOOK_TAG = 'rocketx-managed-hook';
export const ROCKETX_MANAGED_HOOK_TIMEOUT_SECS = 10;

export const CLAUDE_MANAGED_HOOK_EVENTS = [
  'PreToolUse',
  'Stop',
  'Notification',
  'PermissionRequest',
] as const;

export const CODEX_MANAGED_HOOK_EVENTS = [
  'PreToolUse',
  'Stop',
  'PermissionRequest',
  'UserPromptSubmit',
] as const;

export type ManagedHookProvider = 'claude' | 'codex';
export type ManagedHookProviderTarget = ManagedHookProvider | 'all';

export interface HookProviderStatus {
  provider: ManagedHookProvider | string;
  displayName: string;
  installed: boolean;
  partial: boolean;
  configPath: string;
  configExists: boolean;
  backupPath: string | null;
  installedEvents: string[];
  expectedEvents: string[];
  workspaceTrusted: boolean | null;
  trustConfigPath: string | null;
  error: string | null;
}

export interface AgentHooksInstallStatus {
  workspaceRoot: string | null;
  providers: HookProviderStatus[];
  checkedAtMs: number;
}

export interface WorkspacePretrustProviderResult {
  provider: ManagedHookProvider | string;
  trusted: boolean;
  changed: boolean;
  configPath: string;
  error: string | null;
}

export interface WorkspacePretrustResult {
  workspaceRoot: string;
  normalizedWorkspace: string;
  results: WorkspacePretrustProviderResult[];
  allSucceeded: boolean;
}

export type HookInstallHealthLevel = 'ready' | 'partial' | 'not_installed' | 'error';

export interface HookInstallHealthSummary {
  level: HookInstallHealthLevel;
  totalProviders: number;
  installedCount: number;
  partialCount: number;
  errorCount: number;
  trustedCount: number;
  untrustedCount: number;
  allHooksInstalled: boolean;
  allWorkspacesTrusted: boolean;
  headline: string;
}

export interface HookPreviewOptions {
  platform?: 'windows' | 'posix';
  scriptPath?: string;
}

export function summarizeHookInstallHealth(
  status: AgentHooksInstallStatus | null,
): HookInstallHealthSummary {
  const providers = status?.providers ?? [];
  const totalProviders = providers.length;
  if (totalProviders === 0) {
    return {
      level: 'not_installed',
      totalProviders: 0,
      installedCount: 0,
      partialCount: 0,
      errorCount: 0,
      trustedCount: 0,
      untrustedCount: 0,
      allHooksInstalled: false,
      allWorkspacesTrusted: false,
      headline: '尚未检测到 CLI 状态回调配置',
    };
  }

  let installedCount = 0;
  let partialCount = 0;
  let errorCount = 0;
  let trustedCount = 0;
  let untrustedCount = 0;

  for (const item of providers) {
    if (item.error) errorCount += 1;
    if (item.installed) {
      installedCount += 1;
    } else if (item.partial) {
      partialCount += 1;
    }
    if (item.workspaceTrusted === true) {
      trustedCount += 1;
    } else if (item.workspaceTrusted === false) {
      untrustedCount += 1;
    }
  }

  const allHooksInstalled = installedCount === totalProviders && errorCount === 0;
  const hasWorkspaceCheck = trustedCount + untrustedCount > 0;
  const allWorkspacesTrusted = hasWorkspaceCheck && untrustedCount === 0;

  let level: HookInstallHealthLevel;
  let headline: string;

  if (errorCount > 0) {
    level = 'error';
    headline = `有 ${errorCount} 项配置文件格式异常，需先修复后再写入`;
  } else if (allHooksInstalled) {
    level = 'ready';
    headline = hasWorkspaceCheck && untrustedCount > 0
      ? `全部 ${totalProviders} 个 CLI 回调已就绪，另有 ${untrustedCount} 项待预信任工作区`
      : `全部 ${totalProviders} 个 CLI 状态回调已就绪`;
  } else if (installedCount > 0 || partialCount > 0) {
    level = 'partial';
    headline = `已配置 ${installedCount}/${totalProviders} 个 CLI 状态回调`;
  } else {
    level = 'not_installed';
    headline = '尚未安装外部 CLI 状态回调，可一键安全合并';
  }

  return {
    level,
    totalProviders,
    installedCount,
    partialCount,
    errorCount,
    trustedCount,
    untrustedCount,
    allHooksInstalled,
    allWorkspacesTrusted,
    headline,
  };
}

function normalizeProviderKey(provider: string): ManagedHookProvider {
  const normalized = provider.trim().toLowerCase();
  if (normalized === 'codex' || normalized === 'codex-cli' || normalized === 'codex_cli') {
    return 'codex';
  }
  return 'claude';
}

function quotePosixSingleArg(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildPreviewCommand(
  provider: ManagedHookProvider,
  eventName: string,
  platform: 'windows' | 'posix',
  scriptPath?: string,
): string {
  const defaultDir = provider === 'claude' ? '~/.claude' : '~/.codex';
  const ext = platform === 'windows' ? 'ps1' : 'sh';
  const resolvedScript = (scriptPath?.trim() || `${defaultDir}/${ROCKETX_MANAGED_HOOK_TAG}.${ext}`)
    .replaceAll('\\', '/');
  if (platform === 'windows') {
    return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${resolvedScript}" -Provider ${provider} -EventName ${eventName}`;
  }
  return `/bin/sh ${quotePosixSingleArg(resolvedScript)} ${provider} ${eventName}`;
}

/**
 * Generates a read-only JSON preview showing the exact RocketX-managed `hooks` entries
 * merged into `~/.claude/settings.json` or `~/.codex/hooks.json`.
 */
export function buildHookPreviewSnippet(
  provider: ManagedHookProvider | string,
  options: HookPreviewOptions = {},
): string {
  const normalized = normalizeProviderKey(provider);
  const platform: 'windows' | 'posix' = options.platform ?? (
    typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
      ? 'windows'
      : 'posix'
  );
  const events = normalized === 'claude'
    ? CLAUDE_MANAGED_HOOK_EVENTS
    : CODEX_MANAGED_HOOK_EVENTS;

  const hooks: Record<string, Array<Record<string, unknown>>> = {};
  for (const eventName of events) {
    const command = buildPreviewCommand(normalized, eventName, platform, options.scriptPath);
    const hookItem = {
      type: 'command',
      command,
      timeout: ROCKETX_MANAGED_HOOK_TIMEOUT_SECS,
    };
    const needsMatcher = eventName === 'PreToolUse' || eventName === 'PermissionRequest';
    hooks[eventName] = [
      needsMatcher
        ? { matcher: '*', hooks: [hookItem] }
        : { hooks: [hookItem] },
    ];
  }

  return `${JSON.stringify({ hooks }, null, 2)}\n`;
}
