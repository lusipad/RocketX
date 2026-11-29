import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { useT, type TranslateFn } from '../i18n';
import {
  formatShortSha256,
  parseExecutionHost,
  type SetupScriptEntry,
  type SetupScriptPhase,
  type WorkspaceKind,
  type WorkspaceSetupInspection,
  type WorkspaceSetupRunResult,
} from '../lib/workspaceSetup';

export interface WorkspaceSetupCardProps {
  inspection: WorkspaceSetupInspection | null;
  loading?: boolean;
  runningPhase?: SetupScriptPhase | null;
  lastRun?: WorkspaceSetupRunResult | null;
  error?: string | null;
  onRefresh: () => void | Promise<void>;
  onTrustToggle: (scriptSha256: string, trusted: boolean) => void | Promise<void>;
  onRunPhase: (phase: SetupScriptPhase) => void | Promise<void>;
  className?: string;
}

function workspaceKindMeta(
  kind: WorkspaceKind,
  t: TranslateFn,
): {
  label: string;
  badgeClass: string;
  Icon: typeof FolderOpen;
} {
  switch (kind) {
    case 'git_repo':
      return {
        label: t('agent.workspaceSetup.kind.gitRepo'),
        badgeClass: 'border-primary/25 bg-primary-light text-primary',
        Icon: GitBranch,
      };
    case 'git_worktree':
      return {
        label: t('agent.workspaceSetup.kind.gitWorktree'),
        badgeClass: 'border-success/30 bg-success/10 text-success',
        Icon: FolderGit2,
      };
    case 'plain_folder':
      return {
        label: t('agent.workspaceSetup.kind.plainFolder'),
        badgeClass: 'border-line bg-surface-2 text-ink-2',
        Icon: FolderOpen,
      };
  }
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatExecutionHostLabel(rawHost: string): string {
  try {
    return parseExecutionHost(rawHost).label;
  } catch {
    return rawHost;
  }
}

function sourceKindLabel(kind: SetupScriptEntry['sourceKind']): string {
  switch (kind) {
    case 'rocketx':
      return 'RocketX';
    case 'devcontainer':
      return 'Dev Container';
    case 'cursor':
      return 'Cursor';
  }
}

function CommandListSection({
  title,
  entries,
}: {
  title: string;
  entries: readonly SetupScriptEntry[];
}) {
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-2">{title}</span>
        <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
          {entries.length} 条命令
        </span>
      </div>
      <div className="space-y-1 rounded-xl border border-line-soft bg-surface-2 p-2">
        {entries.map((entry, idx) => (
          <div
            key={`${entry.sourcePath}:${entry.field}:${entry.label ?? idx}:${entry.command}`}
            className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-surface-4 px-2.5 py-1.5"
          >
            <code className="min-w-0 flex-1 break-all font-mono text-xs text-ink">
              {entry.command}
            </code>
            <span className="inline-flex shrink-0 items-center rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 text-2xs text-ink-3">
              {sourceKindLabel(entry.sourceKind)} · {entry.label ? `${entry.field}.${entry.label}` : entry.field}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function WorkspaceSetupCard({
  inspection,
  loading = false,
  runningPhase = null,
  lastRun = null,
  error = null,
  onRefresh,
  onTrustToggle,
  onRunPhase,
  className = '',
}: WorkspaceSetupCardProps) {
  const t = useT();
  const busy = loading || runningPhase !== null;
  const kindMeta = inspection ? workspaceKindMeta(inspection.workspaceKind, t) : null;
  const KindIcon = kindMeta?.Icon ?? FolderOpen;
  const hasSetup = (inspection?.setupCommands.length ?? 0) > 0;
  const hasArchive = (inspection?.archiveCommands.length ?? 0) > 0;
  const hasHooks = hasSetup || hasArchive;
  const isRemoteHost = Boolean(inspection && inspection.executionHost !== 'local');
  const canExecute = Boolean(
    inspection
    && inspection.trusted
    && !isRemoteHost
    && !busy,
  );

  return (
    <section
      aria-label={t('agent.workspaceSetup.title')}
      className={`rcx-machined-card space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise ${className}`.trim()}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Terminal size={14} className="text-ink-2" aria-hidden="true" />
              <span>{t('agent.workspaceSetup.title')}</span>
            </h3>
            {kindMeta ? (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium ${kindMeta.badgeClass}`}
              >
                <KindIcon size={11} aria-hidden="true" />
                <span>{kindMeta.label}</span>
              </span>
            ) : null}
            {inspection?.branch ? (
              <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-2">
                {inspection.branch}
              </span>
            ) : null}
            {inspection ? (
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${
                  isRemoteHost
                    ? 'border-warning/35 bg-warning/10 text-warning'
                    : 'border-line-soft bg-surface-2 text-ink-3'
                }`}
              >
                {formatExecutionHostLabel(inspection.executionHost)}
              </span>
            ) : null}
          </div>
          {inspection ? (
            <p
              title={inspection.workspaceRoot}
              className="truncate font-mono text-xs text-ink-3"
            >
              {inspection.workspaceRoot}
            </p>
          ) : (
            <p className="text-xs text-ink-3">
              支持 Git 仓库、Worktree 与普通本地文件夹，自动检测初始化与归档脚本。
            </p>
          )}
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void onRefresh()}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
        >
          <RefreshCw
            size={12}
            className={loading ? 'animate-spin' : ''}
            aria-hidden="true"
          />
          <span>{t('agent.workspaceSetup.refreshBtn')}</span>
        </button>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      ) : null}

      {!inspection ? (
        <div className="rounded-xl border border-line-soft bg-surface-2 px-3 py-3 text-xs text-ink-3">
          {loading ? '正在检测工作区类型与脚本配置...' : '点击「刷新检测」以扫描当前工作区配置。'}
        </div>
      ) : (
        <>
          {inspection.sourcePaths.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ink-3">{t('agent.workspaceSetup.sourcesLabel')}</span>
              {inspection.sourcePaths.map((src) => (
                <span
                  key={src}
                  className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-2"
                >
                  {src}
                </span>
              ))}
            </div>
          ) : null}

          {inspection.warnings.length > 0 ? (
            <div className="space-y-1 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
              {inspection.warnings.map((warn, idx) => (
                <div key={`${warn}-${idx}`} className="flex items-start gap-1.5">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{warn}</span>
                </div>
              ))}
            </div>
          ) : null}

          {!hasHooks ? (
            <div className="rounded-xl border border-line-soft bg-surface-2 px-3 py-2.5 text-xs text-ink-3">
              {t('agent.workspaceSetup.emptyHint')}
            </div>
          ) : (
            <div className="space-y-3">
              <CommandListSection title={t('agent.workspaceSetup.setupSection')} entries={inspection.setupCommands} />
              <CommandListSection title={t('agent.workspaceSetup.archiveSection')} entries={inspection.archiveCommands} />

              {inspection.sharedDirectories.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-ink-3">{t('agent.workspaceSetup.sharedDirsLabel')}</span>
                  {inspection.sharedDirectories.map((dir) => (
                    <span
                      key={dir}
                      className="inline-flex items-center rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-2"
                    >
                      {dir}
                    </span>
                  ))}
                </div>
              ) : null}

              {/* SHA-256 信任门禁 */}
              {inspection.scriptSha256 ? (
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 ${
                    inspection.trusted
                      ? 'border-success/30 bg-success/10'
                      : inspection.trustStale
                        ? 'border-danger/35 bg-danger/10'
                        : 'border-warning/35 bg-warning/10'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                      {inspection.trusted ? (
                        <>
                          <ShieldCheck size={14} className="shrink-0 text-success" aria-hidden="true" />
                          <span className="text-ink">{t('agent.workspaceSetup.trustVerified')}</span>
                        </>
                      ) : inspection.trustStale ? (
                        <>
                          <ShieldAlert size={14} className="shrink-0 text-danger" aria-hidden="true" />
                          <span className="text-danger">{t('agent.workspaceSetup.trustStale')}</span>
                        </>
                      ) : (
                        <>
                          <ShieldAlert size={14} className="shrink-0 text-warning" aria-hidden="true" />
                          <span className="text-ink">{t('agent.workspaceSetup.trustPending')}</span>
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
                      <span title={inspection.scriptSha256}>
                        当前指纹：<code className="font-mono text-ink">{formatShortSha256(inspection.scriptSha256)}</code>
                      </span>
                      {inspection.trustStale && inspection.approvedSha256 ? (
                        <span title={inspection.approvedSha256} className="text-ink-3">
                          原信任指纹：<code className="font-mono">{formatShortSha256(inspection.approvedSha256)}</code>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onTrustToggle(inspection.scriptSha256!, !inspection.trusted)}
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition disabled:opacity-50 ${
                      inspection.trusted
                        ? 'border border-line bg-surface-4 text-ink-2 hover:border-line-hover hover:text-ink'
                        : 'bg-ink text-surface-1 shadow-raise hover:opacity-90'
                    }`}
                  >
                    {inspection.trusted
                      ? t('agent.workspaceSetup.trustRevokeBtn')
                      : inspection.trustStale
                        ? t('agent.workspaceSetup.trustReconfirmBtn')
                        : t('agent.workspaceSetup.trustConfirmBtn')}
                  </button>
                </div>
              ) : null}

              {isRemoteHost ? (
                <div className="rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
                  当前工作区位于 {formatExecutionHostLabel(inspection.executionHost)}，已阻止回退到本机 Shell 执行脚本。
                </div>
              ) : null}

              {/* 一键执行操作区 */}
              <div className="flex flex-wrap items-center gap-2">
                {hasSetup ? (
                  <button
                    type="button"
                    disabled={!canExecute}
                    onClick={() => void onRunPhase('setup')}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {runningPhase === 'setup' ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Play size={12} aria-hidden="true" />
                    )}
                    <span>
                      {runningPhase === 'setup'
                        ? '初始化执行中...'
                        : t('agent.workspaceSetup.runSetupBtn')}
                    </span>
                  </button>
                ) : null}

                {hasArchive ? (
                  <button
                    type="button"
                    disabled={!canExecute}
                    onClick={() => void onRunPhase('archive')}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {runningPhase === 'archive' ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Archive size={12} aria-hidden="true" />
                    )}
                    <span>
                      {runningPhase === 'archive'
                        ? '归档脚本执行中...'
                        : t('agent.workspaceSetup.runArchiveBtn')}
                    </span>
                  </button>
                ) : null}

                {!inspection.trusted && !isRemoteHost ? (
                  <span className="text-xs text-ink-3">请先确认上方 SHA-256 指纹后再执行</span>
                ) : null}
              </div>
            </div>
          )}

          {/* 有界命令输出展示 */}
          {lastRun ? (
            <div className="space-y-1.5 rounded-xl border border-line bg-surface-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                  {lastRun.success ? (
                    <CheckCircle2 size={14} className="text-success" aria-hidden="true" />
                  ) : lastRun.timedOut ? (
                    <Clock size={14} className="text-warning" aria-hidden="true" />
                  ) : (
                    <XCircle size={14} className="text-danger" aria-hidden="true" />
                  )}
                  <span className="text-ink">
                    {lastRun.phase === 'setup'
                      ? t('agent.workspaceSetup.setupSection')
                      : t('agent.workspaceSetup.archiveSection')}
                    {lastRun.success ? '执行成功' : lastRun.timedOut ? '执行超时' : '执行失败'}
                  </span>
                  {lastRun.exitCode !== null ? (
                    <span className="inline-flex items-center rounded-full border border-line-soft bg-surface-4 px-2 py-0.5 font-mono text-2xs text-ink-3">
                      退出码 {lastRun.exitCode}
                    </span>
                  ) : null}
                  {lastRun.outputTruncated ? (
                    <span className="inline-flex items-center rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-2xs text-warning">
                      {t('agent.workspaceSetup.outputTruncatedBadge')}
                    </span>
                  ) : null}
                </div>
                <span className="font-mono text-xs text-ink-3">
                  {formatDurationMs(lastRun.durationMs)}
                </span>
              </div>

              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line-soft bg-surface-4 p-2.5 font-mono text-xs leading-relaxed text-ink">
                {lastRun.output.trim() ? lastRun.output : '（命令已结束，无标准输出）'}
              </pre>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export default WorkspaceSetupCard;
