import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  FolderOpen,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useLocale, useT, type TranslateFn } from '../i18n';

export type ExecutionHostKind = 'local' | 'wsl' | 'ssh';

export interface SshHostProfile {
  id: string;
  label: string;
  sshTarget: string;
  port: number;
  identityFile: string | null;
  remoteWorkspaceRoot: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SshHostUpsertInput {
  id?: string;
  label: string;
  sshTarget: string;
  port?: number;
  identityFile?: string | null;
  remoteWorkspaceRoot?: string | null;
  enabled?: boolean;
}

export interface ExecutionHostDescriptor {
  id: string;
  kind: ExecutionHostKind;
  label: string;
  available: boolean;
  enabled: boolean;
  target: string | null;
  port: number | null;
  identityFile: string | null;
  remoteWorkspaceRoot: string | null;
}

export interface ExecutionHostsSnapshot {
  localHostId: string;
  wslAvailable: boolean;
  wslDistros: string[];
  sshHosts: SshHostProfile[];
  hosts: ExecutionHostDescriptor[];
  updatedAt: number;
}

export interface ExecutionHostProbeResult {
  hostId: string;
  kind: ExecutionHostKind;
  reachable: boolean;
  latencyMs: number;
  gitVersion: string | null;
  remotePwd: string | null;
  checkedAt: number;
  error: string | null;
}

export interface ExecutionHostPanelProps {
  snapshot: ExecutionHostsSnapshot | null;
  loading?: boolean;
  probingHostId?: string | null;
  probeResults?: Readonly<Record<string, ExecutionHostProbeResult>>;
  error?: string | null;
  onRefresh: () => void | Promise<void>;
  onProbeHost: (hostId: string) => void | Promise<void>;
  onUpsertSshHost: (input: SshHostUpsertInput) => Promise<boolean | void> | boolean | void;
  onDeleteSshHost: (hostId: string) => void | Promise<void>;
  className?: string;
}

const SSH_HOST_ID_RE = /^[a-z0-9_-]{1,48}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;
const SHELL_METACHAR_RE = /[;&|$`'"<>(){}*?!\r\n]/;
const SSH_TARGET_ALLOWED_RE = /^[A-Za-z0-9._\-@:[\]]+$/;

function formatLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function validateSshForm(
  fields: {
    id: string;
    label: string;
    sshTarget: string;
    port: string;
    identityFile: string;
    remoteWorkspaceRoot: string;
  },
  isEnglish: boolean,
): string | null {
  const trimmedLabel = fields.label.trim();
  const trimmedId = fields.id.trim();
  const trimmedTarget = fields.sshTarget.trim();
  const trimmedPort = fields.port.trim();
  const trimmedIdentity = fields.identityFile.trim();
  const trimmedRoot = fields.remoteWorkspaceRoot.trim();

  if (!trimmedLabel) {
    return isEnglish
      ? 'Enter a host name, e.g. "Build Server" or "Dev Bastion".'
      : '请填写主机名称，例如「构建服务器」或「研发跳板机」。';
  }
  if (trimmedLabel.length > 80 || CONTROL_CHAR_RE.test(trimmedLabel)) {
    return isEnglish
      ? 'Host name must be 80 characters or fewer without control characters.'
      : '主机名称长度不能超过 80 个字符，且不能包含控制字符。';
  }
  if (trimmedId && !SSH_HOST_ID_RE.test(trimmedId)) {
    return isEnglish
      ? 'Host ID may only contain 1–48 lowercase letters, digits, underscores, or hyphens.'
      : '主机标识仅支持 1-48 位小写字母、数字、下划线和连字符。';
  }
  if (!trimmedTarget) {
    return isEnglish
      ? 'Enter an SSH target, e.g. user@10.0.0.12 or an SSH alias.'
      : '请填写 SSH 目标地址，例如 user@10.0.0.12 或 SSH 别名。';
  }
  if (trimmedTarget.startsWith('-')) {
    return isEnglish
      ? 'SSH target cannot start with a hyphen (-).'
      : 'SSH 目标地址不能以连字符（-）开头。';
  }
  if (
    CONTROL_CHAR_RE.test(fields.sshTarget)
    || WHITESPACE_RE.test(trimmedTarget)
    || SHELL_METACHAR_RE.test(trimmedTarget)
    || !SSH_TARGET_ALLOWED_RE.test(trimmedTarget)
  ) {
    return isEnglish
      ? 'SSH target must use host or user@host format without whitespace or special characters.'
      : 'SSH 目标地址仅支持 host 或 user@host 格式，不能包含空白或特殊字符。';
  }
  const atParts = trimmedTarget.split('@');
  if (atParts.length > 2) {
    return isEnglish
      ? 'Invalid SSH target format: at most one @ separator is allowed.'
      : 'SSH 目标地址格式无效，最多允许一个 @ 分隔符。';
  }
  if (atParts.length === 2 && (!atParts[0] || !atParts[1] || atParts[0].startsWith('-') || atParts[1].startsWith('-'))) {
    return isEnglish
      ? 'SSH username and host cannot be empty or start with a hyphen (-).'
      : 'SSH 用户名和主机名均不能为空，且不能以连字符（-）开头。';
  }

  if (trimmedPort) {
    const parsedPort = Number(trimmedPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return isEnglish
        ? 'SSH port must be an integer between 1 and 65535.'
        : 'SSH 端口必须是 1 到 65535 之间的整数。';
    }
  }

  if (trimmedIdentity) {
    if (trimmedIdentity.startsWith('-')) {
      return isEnglish
        ? 'Identity file path cannot start with a hyphen (-).'
        : '密钥文件路径不能以连字符（-）开头。';
    }
    if (
      CONTROL_CHAR_RE.test(fields.identityFile)
      || WHITESPACE_RE.test(trimmedIdentity)
      || SHELL_METACHAR_RE.test(trimmedIdentity)
    ) {
      return isEnglish
        ? 'Identity file path cannot contain whitespace, control characters, or special characters.'
        : '密钥文件路径不能包含空白、控制字符或特殊字符。';
    }
    if (trimmedIdentity.includes('..')) {
      return isEnglish
        ? 'Identity file path cannot contain parent directory traversal (..).'
        : '密钥文件路径不允许包含上级目录跳转（..）。';
    }
  }

  if (trimmedRoot) {
    if (trimmedRoot.startsWith('-')) {
      return isEnglish
        ? 'Remote workspace root cannot start with a hyphen (-).'
        : '远程工作区目录不能以连字符（-）开头。';
    }
    if (CONTROL_CHAR_RE.test(fields.remoteWorkspaceRoot) || SHELL_METACHAR_RE.test(trimmedRoot)) {
      return isEnglish
        ? 'Remote workspace root cannot contain control characters or special characters.'
        : '远程工作区目录不能包含控制字符或特殊字符。';
    }
    if (trimmedRoot.split(/[/\\]/).some((seg) => seg === '..')) {
      return isEnglish
        ? 'Remote workspace root cannot contain parent directory traversal (..).'
        : '远程工作区目录不允许包含上级目录跳转（..）。';
    }
  }

  return null;
}

function ProbeResultRow({
  probe,
  t,
  isEnglish,
}: {
  probe?: ExecutionHostProbeResult;
  t: TranslateFn;
  isEnglish: boolean;
}) {
  if (!probe) return null;
  return (
    <div className="mt-2 space-y-1.5 border-t border-line-soft pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {probe.reachable ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
            <CheckCircle2 size={10} aria-hidden="true" />
            <span>{t('agent.executionHost.reachableBadge')}</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full border border-danger/35 bg-danger/10 px-2 py-0.5 text-2xs font-medium text-danger">
            <XCircle size={10} aria-hidden="true" />
            <span>{t('agent.executionHost.unreachableBadge')}</span>
          </span>
        )}
        <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-2">
          {formatLatencyMs(probe.latencyMs)}
        </span>
        {probe.gitVersion ? (
          <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 font-mono text-2xs text-primary">
            {probe.gitVersion}
          </span>
        ) : null}
      </div>
      {probe.remotePwd ? (
        <div
          title={probe.remotePwd}
          className="truncate font-mono text-xs text-ink-3"
        >
          {isEnglish ? `Working directory: ${probe.remotePwd}` : `工作路径：${probe.remotePwd}`}
        </div>
      ) : null}
      {probe.error ? (
        <div className="flex items-start gap-1.5 text-xs text-danger">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{probe.error}</span>
        </div>
      ) : null}
    </div>
  );
}

export function ExecutionHostPanel({
  snapshot,
  loading = false,
  probingHostId = null,
  probeResults = {},
  error = null,
  onRefresh,
  onProbeHost,
  onUpsertSshHost,
  onDeleteSshHost,
  className = '',
}: ExecutionHostPanelProps) {
  const t = useT();
  const isEnglish = useLocale() === 'en-US';
  const [showAddForm, setShowAddForm] = useState(false);
  const [labelInput, setLabelInput] = useState('');
  const [idInput, setIdInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [portInput, setPortInput] = useState('22');
  const [identityInput, setIdentityInput] = useState('');
  const [remoteRootInput, setRemoteRootInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const wslDistros = snapshot?.wslDistros ?? [];
  const sshHosts = snapshot?.sshHosts ?? [];
  const localProbe = probeResults.local;
  const globalBusy = loading || busyAction !== null;

  const resetForm = () => {
    setLabelInput('');
    setIdInput('');
    setTargetInput('');
    setPortInput('22');
    setIdentityInput('');
    setRemoteRootInput('');
    setFormError(null);
  };

  const handleToggleAddForm = () => {
    if (showAddForm) {
      setShowAddForm(false);
      setFormError(null);
    } else {
      resetForm();
      setShowAddForm(true);
      setConfirmDeleteId(null);
    }
  };

  const handleRefresh = async () => {
    if (globalBusy) return;
    setBusyAction('refresh');
    setFormError(null);
    try {
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleProbe = async (hostId: string) => {
    if (loading || probingHostId !== null || busyAction !== null) return;
    setFormError(null);
    await onProbeHost(hostId);
  };

  const handleSubmitSshHost = async () => {
    if (globalBusy) return;
    const validationError = validateSshForm(
      {
        id: idInput,
        label: labelInput,
        sshTarget: targetInput,
        port: portInput,
        identityFile: identityInput,
        remoteWorkspaceRoot: remoteRootInput,
      },
      isEnglish,
    );
    if (validationError) {
      setFormError(validationError);
      return;
    }

    const parsedPort = portInput.trim() ? Number(portInput.trim()) : 22;
    setBusyAction('upsert');
    setFormError(null);
    try {
      const outcome = await onUpsertSshHost({
        id: idInput.trim() || undefined,
        label: labelInput.trim(),
        sshTarget: targetInput.trim(),
        port: parsedPort,
        identityFile: identityInput.trim() || null,
        remoteWorkspaceRoot: remoteRootInput.trim() || null,
        enabled: true,
      });
      if (outcome !== false) {
        resetForm();
        setShowAddForm(false);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleSshEnabled = async (profile: SshHostProfile) => {
    if (globalBusy) return;
    setBusyAction(`toggle:${profile.id}`);
    setFormError(null);
    try {
      await onUpsertSshHost({
        id: profile.id,
        label: profile.label,
        sshTarget: profile.sshTarget,
        port: profile.port,
        identityFile: profile.identityFile,
        remoteWorkspaceRoot: profile.remoteWorkspaceRoot,
        enabled: !profile.enabled,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteSsh = async (profile: SshHostProfile) => {
    if (globalBusy) return;
    const fullHostId = `ssh:${profile.id}`;
    if (confirmDeleteId !== fullHostId) {
      setConfirmDeleteId(fullHostId);
      return;
    }
    setBusyAction(`delete:${profile.id}`);
    setConfirmDeleteId(null);
    setFormError(null);
    try {
      await onDeleteSshHost(fullHostId);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      aria-label={t('agent.executionHost.title')}
      className={`rcx-machined-card space-y-4 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise ${className}`.trim()}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Server size={15} className="text-primary" aria-hidden="true" />
              <span>{t('agent.executionHost.title')}</span>
            </h3>
            <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
              <ShieldCheck size={10} aria-hidden="true" />
              <span>{t('agent.executionHost.failClosedBadge')}</span>
            </span>
          </div>
          <p className="text-xs text-ink-3">{t('agent.executionHost.subtitle')}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={globalBusy}
            onClick={handleToggleAddForm}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
          >
            {showAddForm ? <X size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
            <span>{showAddForm ? t('common.cancel') : t('agent.executionHost.addSshBtn')}</span>
          </button>

          <button
            type="button"
            disabled={globalBusy}
            onClick={() => void handleRefresh()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
          >
            <RefreshCw
              size={12}
              className={loading || busyAction === 'refresh' ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
            <span>{t('common.refresh')}</span>
          </button>
        </div>
      </div>

      {error || formError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{formError || error}</span>
        </div>
      ) : null}

      {showAddForm ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">
              {t('agent.executionHost.form.title')}
            </span>
            <span className="inline-flex items-center rounded-full border border-line-soft bg-surface-4 px-2 py-0.5 text-2xs text-ink-3">
              {isEnglish ? 'BatchMode Non-Interactive Probe' : 'BatchMode 非交互探测'}
            </span>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink-2">
                {t('agent.executionHost.form.label')}
              </label>
              <input
                type="text"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder={isEnglish ? 'e.g. Prod Builder' : '例如：生产构建机'}
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink-2">
                {t('agent.executionHost.form.id')}
              </label>
              <input
                type="text"
                value={idInput}
                onChange={(e) => setIdInput(e.target.value)}
                placeholder={isEnglish ? 'e.g. prod-builder (auto-generated)' : '如 prod-builder（自动生成）'}
                spellCheck={false}
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink-2">
                {t('agent.executionHost.form.target')}
              </label>
              <input
                type="text"
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder={isEnglish ? 'user@10.0.0.12 or ssh-alias' : 'user@10.0.0.12 或 ssh-alias'}
                spellCheck={false}
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink-2">
                {t('agent.executionHost.form.port')}
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
                placeholder="22"
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink-2">
                {t('agent.executionHost.form.identityFile')}
              </label>
              <input
                type="text"
                value={identityInput}
                onChange={(e) => setIdentityInput(e.target.value)}
                placeholder={isEnglish ? 'e.g. ~/.ssh/id_ed25519' : '例如 ~/.ssh/id_ed25519'}
                spellCheck={false}
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink-2">
                {t('agent.executionHost.form.remoteWorkspaceRoot')}
              </label>
              <input
                type="text"
                value={remoteRootInput}
                onChange={(e) => setRemoteRootInput(e.target.value)}
                placeholder={isEnglish ? 'e.g. /srv/repos' : '例如 /srv/repos'}
                spellCheck={false}
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={handleToggleAddForm}
              className="inline-flex h-7 items-center rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink-2 transition hover:text-ink"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={globalBusy}
              onClick={() => void handleSubmitSshHost()}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
            >
              {busyAction === 'upsert' ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <Check size={12} aria-hidden="true" />
              )}
              <span>{t('common.save')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* 本机执行主机 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-ink-2">
            {t('agent.executionHost.section.local')}
          </span>
          <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-3">
            local
          </span>
        </div>

        <div className="rounded-xl border border-line bg-surface-2 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Laptop size={14} className="text-ink-2" aria-hidden="true" />
                <span className="text-xs font-semibold text-ink">
                  {isEnglish ? 'Default Local Environment' : '本机默认执行环境'}
                </span>
                <span className="inline-flex items-center rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
                  {isEnglish ? 'Available' : '可用'}
                </span>
              </div>
              <p className="text-xs text-ink-3">
                {isEnglish
                  ? 'Run setup scripts, Git operations, and managed sessions directly in the local workspace.'
                  : '直接在本机工作区运行初始化脚本、Git 操作与受管会话。'}
              </p>
            </div>

            <button
              type="button"
              disabled={loading || probingHostId !== null || busyAction !== null}
              onClick={() => void handleProbe('local')}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:border-primary/40 hover:text-primary disabled:opacity-50"
            >
              {probingHostId === 'local' ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <Activity size={12} aria-hidden="true" />
              )}
              <span>
                {probingHostId === 'local'
                  ? t('agent.executionHost.probingBtn')
                  : t('agent.executionHost.probeBtn')}
              </span>
            </button>
          </div>
          <ProbeResultRow probe={localProbe} t={t} isEnglish={isEnglish} />
        </div>
      </div>

      {/* WSL 发行版列表 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-ink-2">
            {t('agent.executionHost.section.wsl')}
          </span>
          <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs text-ink-3">
            {isEnglish
              ? `${wslDistros.length} distro${wslDistros.length === 1 ? '' : 's'}`
              : `${wslDistros.length} 个发行版`}
          </span>
        </div>

        {wslDistros.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface-2 px-3 py-2.5 text-xs text-ink-3">
            {snapshot?.wslAvailable
              ? isEnglish
                ? 'WSL detected, but no installed Linux distributions were found.'
                : '已检测到 WSL 服务，但当前未发现已安装的 Linux 发行版。'
              : isEnglish
                ? 'No WSL distributions detected; opening a \\\\wsl.localhost\\<distro> workspace runs natively via wsl.exe.'
                : '当前未发现可用的 WSL 发行版；打开 \\\\wsl.localhost\\<distro> 工作区时将通过 wsl.exe 原生执行。'}
          </div>
        ) : (
          <div className="space-y-2">
            {wslDistros.map((distro) => {
              const hostId = `wsl:${distro}`;
              const probe = probeResults[hostId];
              const isProbing = probingHostId === hostId;

              return (
                <div
                  key={hostId}
                  className="rounded-xl border border-line bg-surface-2 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Terminal size={13} className="text-primary" aria-hidden="true" />
                        <span className="truncate text-xs font-semibold text-ink">{distro}</span>
                        <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 font-mono text-2xs text-primary">
                          {hostId}
                        </span>
                        <span className="inline-flex items-center rounded-full border border-line-soft bg-surface-4 px-2 py-0.5 text-2xs text-ink-3">
                          {isEnglish ? 'wsl.exe passthrough' : 'wsl.exe 直通'}
                        </span>
                      </div>
                      <p className="text-xs text-ink-3">
                        {isEnglish
                          ? `Executes natively inside ${distro} via wsl.exe -d ${distro}; never falls back to the local shell.`
                          : `通过 wsl.exe -d ${distro} 在发行版内部原生执行，禁止回退到本机 Shell。`}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={loading || probingHostId !== null || busyAction !== null}
                      onClick={() => void handleProbe(hostId)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:border-primary/40 hover:text-primary disabled:opacity-50"
                    >
                      {isProbing ? (
                        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <Activity size={12} aria-hidden="true" />
                      )}
                      <span>
                        {isProbing
                          ? t('agent.executionHost.probingBtn')
                          : t('agent.executionHost.probeBtn')}
                      </span>
                    </button>
                  </div>
                  <ProbeResultRow probe={probe} t={t} isEnglish={isEnglish} />
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SSH 远程执行主机 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-ink-2">
            {t('agent.executionHost.section.ssh')}
          </span>
          <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs text-ink-3">
            {isEnglish
              ? `${sshHosts.length} host${sshHosts.length === 1 ? '' : 's'}`
              : `${sshHosts.length} 台主机`}
          </span>
        </div>

        {sshHosts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface-2 px-3 py-2.5 text-xs text-ink-3">
            {isEnglish
              ? `No SSH remote hosts configured yet. Click "${t('agent.executionHost.addSshBtn')}" above to add one and verify connectivity & Git version.`
              : `尚未配置 SSH 远程主机。点击右上角「${t('agent.executionHost.addSshBtn')}」添加并验证连通性与 Git 版本。`}
          </div>
        ) : (
          <div className="space-y-2">
            {sshHosts.map((profile) => {
              const hostId = `ssh:${profile.id}`;
              const probe = probeResults[hostId];
              const isProbing = probingHostId === hostId;
              const isConfirmingDelete = confirmDeleteId === hostId;

              return (
                <div
                  key={hostId}
                  className={`rounded-xl border p-3 transition ${
                    profile.enabled
                      ? 'border-line bg-surface-2'
                      : 'border-line-soft bg-surface-2/60 opacity-80'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Globe size={13} className="text-ink-2" aria-hidden="true" />
                        <span className="truncate text-xs font-semibold text-ink">
                          {profile.label}
                        </span>
                        <span className="inline-flex items-center rounded-full border border-line bg-surface-4 px-2 py-0.5 font-mono text-2xs text-ink-2">
                          {hostId}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${
                            profile.enabled
                              ? 'border-success/30 bg-success/10 text-success'
                              : 'border-warning/35 bg-warning/10 text-warning'
                          }`}
                        >
                          {profile.enabled ? t('common.enabled') : t('common.disabled')}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
                        <span className="font-mono text-ink-2">
                          {profile.sshTarget}:{profile.port}
                        </span>
                        {profile.identityFile ? (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <KeyRound size={11} aria-hidden="true" />
                            <span>{profile.identityFile}</span>
                          </span>
                        ) : null}
                        {profile.remoteWorkspaceRoot ? (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <FolderOpen size={11} aria-hidden="true" />
                            <span>{profile.remoteWorkspaceRoot}</span>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={!profile.enabled || loading || probingHostId !== null || busyAction !== null}
                        title={
                          profile.enabled
                            ? isEnglish
                              ? 'Run non-interactive SSH connectivity and Git probe'
                              : '执行非交互 SSH 连通性与 Git 探测'
                            : isEnglish
                              ? 'Host is disabled and cannot be probed'
                              : '主机已停用，无法探测'
                        }
                        onClick={() => void handleProbe(hostId)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isProbing ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Activity size={12} aria-hidden="true" />
                        )}
                        <span>
                          {isProbing
                            ? t('agent.executionHost.probingBtn')
                            : t('agent.executionHost.probeBtn')}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={globalBusy}
                        onClick={() => void handleToggleSshEnabled(profile)}
                        aria-label={
                          isEnglish
                            ? `${profile.enabled ? 'Disable' : 'Enable'} ${profile.label}`
                            : `${profile.enabled ? '停用' : '启用'} ${profile.label}`
                        }
                        title={
                          profile.enabled
                            ? isEnglish
                              ? 'Disable host (probes and routing will be blocked)'
                              : '停用该主机（探测与路由将自动拦截）'
                            : isEnglish
                              ? 'Enable host'
                              : '启用该主机'
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
                      >
                        {busyAction === `toggle:${profile.id}` ? (
                          <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Power size={12} aria-hidden="true" />
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={globalBusy}
                        onClick={() => void handleDeleteSsh(profile)}
                        aria-label={`${t('common.delete')} ${profile.label}`}
                        className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs transition disabled:opacity-50 ${
                          isConfirmingDelete
                            ? 'border-danger/40 bg-danger/10 font-medium text-danger'
                            : 'border-transparent text-ink-3 hover:border-line hover:bg-surface-4 hover:text-danger'
                        }`}
                      >
                        {busyAction === `delete:${profile.id}` ? (
                          <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 size={12} aria-hidden="true" />
                        )}
                        {isConfirmingDelete ? (
                          <span>
                            {isEnglish
                              ? `${t('common.confirm')} ${t('common.delete')}`
                              : `${t('common.confirm')}${t('common.delete')}`}
                          </span>
                        ) : null}
                      </button>
                    </div>
                  </div>
                  <ProbeResultRow probe={probe} t={t} isEnglish={isEnglish} />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

export default ExecutionHostPanel;
