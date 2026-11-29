/**
 * Pure DP1 domain contracts & helpers for:
 * - Non-Git folder / Git repo / Git worktree workspace classification
 * - Declarative setup/archive hook parsing (.rocketx, .devcontainer, .cursor)
 * - SHA-256 trust gate formatting
 * - Fail-closed ExecutionHost routing (local | wsl:<distro> | ssh:<target>)
 *
 * Strictly pure TypeScript: zero imports from stores/, agent/, kernel/, lan/, or platform/.
 */

export const WORKSPACE_SETUP_TIMEOUT_MS = 120_000;
export const WORKSPACE_SETUP_OUTPUT_LIMIT_BYTES = 32 * 1024;

export const ROCKETX_WORKSPACE_CONFIG_PATH = '.rocketx/workspace.json';
export const DEVCONTAINER_CONFIG_PATH = '.devcontainer/devcontainer.json';
export const CURSOR_ENVIRONMENT_CONFIG_PATH = '.cursor/environment.json';

export type WorkspaceKind = 'git_repo' | 'git_worktree' | 'plain_folder';

export type ExecutionHost = 'local' | `wsl:${string}` | `ssh:${string}`;

export type ParsedExecutionHost =
  | {
      kind: 'local';
      raw: 'local';
      label: string;
    }
  | {
      kind: 'wsl';
      raw: `wsl:${string}`;
      distro: string;
      label: string;
    }
  | {
      kind: 'ssh';
      raw: `ssh:${string}`;
      target: string;
      label: string;
    };

export type SetupScriptPhase = 'setup' | 'archive';

export type SetupScriptSourceKind = 'rocketx' | 'devcontainer' | 'cursor';

export interface SetupScriptEntry {
  phase: SetupScriptPhase;
  sourceKind: SetupScriptSourceKind;
  sourcePath: string;
  field: string;
  label: string | null;
  command: string;
}

export interface WorkspaceSetupInspection {
  workspaceRoot: string;
  workspaceKind: WorkspaceKind;
  repoTopLevel: string | null;
  branch: string | null;
  headSha: string | null;
  executionHost: ExecutionHost;
  sourcePaths: string[];
  primarySourcePath: string | null;
  setupCommands: SetupScriptEntry[];
  archiveCommands: SetupScriptEntry[];
  sharedDirectories: string[];
  scriptSha256: string | null;
  approvedSha256: string | null;
  trusted: boolean;
  trustStale: boolean;
  trustedAt: number | null;
  warnings: string[];
}

export interface WorkspaceSetupStepResult {
  command: string;
  sourcePath: string;
  field: string;
  exitCode: number | null;
  success: boolean;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface WorkspaceSetupRunResult {
  workspaceRoot: string;
  phase: SetupScriptPhase;
  scriptSha256: string;
  success: boolean;
  timedOut: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  outputTruncated: boolean;
  steps: WorkspaceSetupStepResult[];
}

export interface WslPathMatch {
  host: `wsl:${string}`;
  distro: string;
  linuxPath: string;
}

export interface ParsedDevcontainerConfig {
  setupCommands: SetupScriptEntry[];
  warnings: string[];
}

export interface ParsedCursorEnvironmentConfig {
  setupCommands: SetupScriptEntry[];
  warnings: string[];
}

export interface ParsedRocketxWorkspaceConfig {
  setupCommands: SetupScriptEntry[];
  archiveCommands: SetupScriptEntry[];
  sharedDirectories: string[];
  warnings: string[];
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;

/**
 * Parse and validate an ExecutionHost identifier fail-closed.
 * Throws on empty, malformed, or unsupported host prefixes; never downgrades
 * a remote or WSL identifier to `'local'`.
 */
export function parseExecutionHost(raw: string): ParsedExecutionHost {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error('执行主机标识为空或包含非法字符');
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'local') {
    return {
      kind: 'local',
      raw: 'local',
      label: '本机',
    };
  }

  if (lower.startsWith('wsl:')) {
    const distro = trimmed.slice(4).trim();
    if (
      !distro
      || CONTROL_CHAR_RE.test(distro)
      || WHITESPACE_RE.test(distro)
      || distro.includes('/')
      || distro.includes('\\')
    ) {
      throw new Error(`无效的 WSL 执行主机标识：${trimmed}`);
    }
    const canonical: `wsl:${string}` = `wsl:${distro}`;
    return {
      kind: 'wsl',
      raw: canonical,
      distro,
      label: `WSL (${distro})`,
    };
  }

  if (lower.startsWith('ssh:')) {
    const target = trimmed.slice(4).trim();
    if (!target || CONTROL_CHAR_RE.test(target) || WHITESPACE_RE.test(target)) {
      throw new Error(`无效的 SSH 执行主机标识：${trimmed}`);
    }
    const canonical: `ssh:${string}` = `ssh:${target}`;
    return {
      kind: 'ssh',
      raw: canonical,
      target,
      label: `SSH (${target})`,
    };
  }

  throw new Error(`不支持的执行主机类型（已拒绝回退到本机）：${trimmed}`);
}

function executionHostsEqual(a: ParsedExecutionHost, b: ParsedExecutionHost): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'local') return true;
  if (a.kind === 'wsl' && b.kind === 'wsl') {
    // Windows WSL distribution names are matched case-insensitively.
    return a.distro.toLowerCase() === b.distro.toLowerCase();
  }
  if (a.kind === 'ssh' && b.kind === 'ssh') {
    return a.target === b.target;
  }
  return false;
}

/**
 * Strict fail-closed ExecutionHost dispatch guard.
 * Verifies that `targetHost` is explicitly present in `availableHosts`.
 * NEVER falls back a missing WSL or SSH host to `'local'` disk execution.
 */
export function assertFailClosedHostDispatch(
  targetHost: ExecutionHost | string,
  availableHosts: readonly (ExecutionHost | string)[],
): ParsedExecutionHost {
  const parsedTarget = parseExecutionHost(targetHost);
  const parsedAvailable: ParsedExecutionHost[] = [];
  for (const item of availableHosts) {
    if (typeof item !== 'string') continue;
    try {
      parsedAvailable.push(parseExecutionHost(item));
    } catch {
      // Ignore malformed host entries in the availability inventory.
    }
  }

  const matched = parsedAvailable.find((candidate) => executionHostsEqual(parsedTarget, candidate));
  if (!matched) {
    if (parsedTarget.kind === 'local') {
      throw new Error('执行主机不可用：本机执行环境当前不可调度');
    }
    throw new Error(
      `安全拦截：目标执行主机 ${parsedTarget.raw} 当前不可用，已拒绝回退到本机磁盘执行`,
    );
  }
  return matched;
}

/**
 * Detect Windows WSL UNC workspace paths:
 * - `\\wsl$\<distro>\...`
 * - `\\wsl.localhost\<distro>\...`
 * - Windows verbatim/device UNC forms (`\\?\UNC\wsl$\...`, `\\?\UNC\wsl.localhost\...`, `\\.\UNC\...`)
 * Also accepts normalized forward-slash variants (`//wsl$/...`, `//wsl.localhost/...`, `//?/UNC/...`).
 */
export function detectWslPath(workspacePath: string): WslPathMatch | null {
  const trimmed = workspacePath.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;

  let normalized = trimmed.replaceAll('/', '\\');
  let lower = normalized.toLowerCase();
  for (const verbatimUnc of ['\\\\?\\unc\\', '\\\\.\\unc\\']) {
    if (lower.startsWith(verbatimUnc)) {
      normalized = `\\\\${normalized.slice(verbatimUnc.length)}`;
      lower = normalized.toLowerCase();
      break;
    }
  }

  let rest: string | null = null;
  if (lower.startsWith('\\\\wsl$\\')) {
    rest = normalized.slice('\\\\wsl$\\'.length);
  } else if (lower.startsWith('\\\\wsl.localhost\\')) {
    rest = normalized.slice('\\\\wsl.localhost\\'.length);
  } else {
    return null;
  }

  const parts = rest.split('\\');
  const distro = (parts[0] ?? '').trim();
  if (!distro || WHITESPACE_RE.test(distro) || distro === '.' || distro === '..') {
    return null;
  }

  const subSegments = parts.slice(1).filter((seg) => seg.length > 0);
  const linuxPath = subSegments.length > 0 ? `/${subSegments.join('/')}` : '/';

  return {
    host: `wsl:${distro}`,
    distro,
    linuxPath,
  };
}

/**
 * Strip JSONC `//` line comments, block comments, and trailing commas
 * outside JSON string literals.
 */
export function stripJsoncComments(input: string): string {
  let noComments = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = i + 1 < input.length ? input[i + 1] : '';

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') {
        i += 1;
      }
      i -= 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        i += 1;
      }
      i += 1;
      continue;
    }

    noComments += ch;
  }

  // Second pass: remove trailing commas immediately before `}` or `]`.
  let out = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let lookahead = i + 1;
      while (
        lookahead < noComments.length
        && (noComments[lookahead] === ' '
          || noComments[lookahead] === '\t'
          || noComments[lookahead] === '\r'
          || noComments[lookahead] === '\n')
      ) {
        lookahead += 1;
      }
      if (
        lookahead < noComments.length
        && (noComments[lookahead] === '}' || noComments[lookahead] === ']')
      ) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function parseJsoncObject(
  rawJson: string,
  sourcePath: string,
): { obj: Record<string, unknown> | null; warning: string | null } {
  try {
    const parsed: unknown = JSON.parse(stripJsoncComments(rawJson));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { obj: null, warning: `${sourcePath} 根节点必须为 JSON 对象` };
    }
    return { obj: parsed as Record<string, unknown>, warning: null };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { obj: null, warning: `解析 ${sourcePath} 失败：${detail}` };
  }
}

function joinArgvAsShellCommand(items: readonly unknown[]): string | null {
  const args: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (WHITESPACE_RE.test(trimmed) || trimmed.includes('"')) {
      args.push(`"${trimmed.replaceAll('"', '\\"')}"`);
    } else {
      args.push(trimmed);
    }
  }
  return args.length > 0 ? args.join(' ') : null;
}

function collectStringOrListCommands(
  value: unknown,
  phase: SetupScriptPhase,
  sourceKind: SetupScriptSourceKind,
  sourcePath: string,
  field: string,
  out: SetupScriptEntry[],
): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) {
      out.push({ phase, sourceKind, sourcePath, field, label: null, command: trimmed });
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed) {
        out.push({ phase, sourceKind, sourcePath, field, label: null, command: trimmed });
      }
    }
  }
}

function collectDevcontainerLifecycleCommand(
  value: unknown,
  sourcePath: string,
  field: string,
  out: SetupScriptEntry[],
): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) {
      out.push({
        phase: 'setup',
        sourceKind: 'devcontainer',
        sourcePath,
        field,
        label: null,
        command: trimmed,
      });
    }
    return;
  }

  if (Array.isArray(value)) {
    const joined = joinArgvAsShellCommand(value);
    if (joined) {
      out.push({
        phase: 'setup',
        sourceKind: 'devcontainer',
        sourcePath,
        field,
        label: null,
        command: joined,
      });
    }
    return;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    for (const [key, cmdVal] of entries) {
      let command: string | null = null;
      if (typeof cmdVal === 'string') {
        const trimmed = cmdVal.trim();
        command = trimmed || null;
      } else if (Array.isArray(cmdVal)) {
        command = joinArgvAsShellCommand(cmdVal);
      }
      if (command) {
        out.push({
          phase: 'setup',
          sourceKind: 'devcontainer',
          sourcePath,
          field,
          label: key,
          command,
        });
      }
    }
  }
}

function sanitizeSharedDirectory(raw: string): string | null {
  const normalized = raw.trim().replaceAll('\\', '/');
  if (
    !normalized
    || normalized.startsWith('/')
    || /^[a-zA-Z]:/.test(normalized)
    || normalized.includes('\0')
    || CONTROL_CHAR_RE.test(normalized)
  ) {
    return null;
  }
  const parts: string[] = [];
  for (const segment of normalized.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return null;
    parts.push(segment);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

/**
 * Parse `.devcontainer/devcontainer.json` (`postCreateCommand`, `postStartCommand`).
 * Supports JSONC comments, trailing commas, string, argv array, and named map formats.
 */
export function parseDevcontainerJson(
  rawJson: string,
  sourcePath = DEVCONTAINER_CONFIG_PATH,
): ParsedDevcontainerConfig {
  const { obj, warning } = parseJsoncObject(rawJson, sourcePath);
  if (!obj) {
    return { setupCommands: [], warnings: warning ? [warning] : [] };
  }

  const setupCommands: SetupScriptEntry[] = [];
  collectDevcontainerLifecycleCommand(obj.postCreateCommand, sourcePath, 'postCreateCommand', setupCommands);
  collectDevcontainerLifecycleCommand(obj.postStartCommand, sourcePath, 'postStartCommand', setupCommands);

  return { setupCommands, warnings: [] };
}

/**
 * Parse `.cursor/environment.json` (`install`, `start`).
 */
export function parseCursorEnvironmentJson(
  rawJson: string,
  sourcePath = CURSOR_ENVIRONMENT_CONFIG_PATH,
): ParsedCursorEnvironmentConfig {
  const { obj, warning } = parseJsoncObject(rawJson, sourcePath);
  if (!obj) {
    return { setupCommands: [], warnings: warning ? [warning] : [] };
  }

  const setupCommands: SetupScriptEntry[] = [];
  collectStringOrListCommands(obj.install, 'setup', 'cursor', sourcePath, 'install', setupCommands);
  collectStringOrListCommands(obj.start, 'setup', 'cursor', sourcePath, 'start', setupCommands);

  return { setupCommands, warnings: [] };
}

/**
 * Parse `.rocketx/workspace.json` (`setupCommands`, `archiveCommands`, `sharedDirectories`).
 */
export function parseRocketxWorkspaceJson(
  rawJson: string,
  sourcePath = ROCKETX_WORKSPACE_CONFIG_PATH,
): ParsedRocketxWorkspaceConfig {
  const { obj, warning } = parseJsoncObject(rawJson, sourcePath);
  if (!obj) {
    return {
      setupCommands: [],
      archiveCommands: [],
      sharedDirectories: [],
      warnings: warning ? [warning] : [],
    };
  }

  const setupCommands: SetupScriptEntry[] = [];
  const archiveCommands: SetupScriptEntry[] = [];
  const sharedDirectories: string[] = [];
  const seenShared = new Set<string>();
  const warnings: string[] = [];

  collectStringOrListCommands(
    obj.setupCommands ?? obj.setup_commands,
    'setup',
    'rocketx',
    sourcePath,
    'setupCommands',
    setupCommands,
  );
  collectStringOrListCommands(
    obj.archiveCommands ?? obj.archive_commands,
    'archive',
    'rocketx',
    sourcePath,
    'archiveCommands',
    archiveCommands,
  );

  const rawShared = obj.sharedDirectories ?? obj.shared_directories;
  if (Array.isArray(rawShared)) {
    for (const item of rawShared) {
      if (typeof item !== 'string') continue;
      const clean = sanitizeSharedDirectory(item);
      if (!clean) {
        warnings.push(`已忽略不安全的共享目录配置：${item}`);
        continue;
      }
      if (!seenShared.has(clean)) {
        seenShared.add(clean);
        sharedDirectories.push(clean);
      }
    }
  }

  return { setupCommands, archiveCommands, sharedDirectories, warnings };
}

/**
 * Format a full 64-char SHA-256 hex digest into a compact human-scannable prefix
 * (default 12 lowercase hex characters).
 */
export function formatShortSha256(
  sha256: string | null | undefined,
  length = 12,
): string {
  const cleaned = (sha256 ?? '').trim().toLowerCase();
  if (!cleaned) return '—';
  const clamped = Math.max(4, Math.min(64, Math.floor(length)));
  return cleaned.slice(0, clamped);
}
