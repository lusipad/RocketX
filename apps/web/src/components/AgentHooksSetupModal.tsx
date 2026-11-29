import { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  FolderCheck,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useT, type TranslateFn } from '../i18n';
import {
  buildHookPreviewSnippet,
  CLAUDE_MANAGED_HOOK_EVENTS,
  CODEX_MANAGED_HOOK_EVENTS,
  summarizeHookInstallHealth,
  type AgentHooksInstallStatus,
  type HookProviderStatus,
  type ManagedHookProvider,
  type ManagedHookProviderTarget,
} from '../lib/agentHookInstall';
import { useDialogBehavior } from './Dialog';

export interface AgentHooksSetupModalProps {
  open: boolean;
  onClose: () => void;
  workspaceRoot?: string | null;
  status: AgentHooksInstallStatus | null;
  busy?: boolean;
  onRefresh: () => void | Promise<void>;
  onInstall: (provider: ManagedHookProviderTarget) => void | Promise<void>;
  onUninstall: (provider: ManagedHookProviderTarget) => void | Promise<void>;
  onPretrust: (providers: ManagedHookProvider[]) => void | Promise<void>;
}

const FALLBACK_PROVIDERS: HookProviderStatus[] = [
  {
    provider: 'claude',
    displayName: 'Claude Code',
    installed: false,
    partial: false,
    configPath: '~/.claude/settings.json',
    configExists: false,
    backupPath: null,
    installedEvents: [],
    expectedEvents: [...CLAUDE_MANAGED_HOOK_EVENTS],
    workspaceTrusted: null,
    trustConfigPath: '~/.claude.json',
    error: null,
  },
  {
    provider: 'codex',
    displayName: 'Codex CLI',
    installed: false,
    partial: false,
    configPath: '~/.codex/hooks.json',
    configExists: false,
    backupPath: null,
    installedEvents: [],
    expectedEvents: [...CODEX_MANAGED_HOOK_EVENTS],
    workspaceTrusted: null,
    trustConfigPath: '~/.codex/config.toml',
    error: null,
  },
];

function asManagedProvider(raw: string): ManagedHookProvider {
  return raw.trim().toLowerCase() === 'codex' ? 'codex' : 'claude';
}

function healthBadgeStyle(level: ReturnType<typeof summarizeHookInstallHealth>['level']): string {
  switch (level) {
    case 'ready':
      return 'bg-success/12 text-success border-success/25';
    case 'partial':
      return 'bg-warning/12 text-warning border-warning/25';
    case 'error':
      return 'bg-danger/12 text-danger border-danger/25';
    default:
      return 'bg-fill-2 text-ink-3 border-line';
  }
}

function healthBadgeLabel(
  level: ReturnType<typeof summarizeHookInstallHealth>['level'],
  t: TranslateFn,
): string {
  switch (level) {
    case 'ready':
      return t('agent.hooksSetup.statusReady');
    case 'partial':
      return t('agent.hooksSetup.statusPartial');
    case 'error':
      return t('agent.hooksSetup.statusError');
    default:
      return t('agent.hooksSetup.statusNone');
  }
}

export default function AgentHooksSetupModal({
  open,
  onClose,
  workspaceRoot,
  status,
  busy = false,
  onRefresh,
  onInstall,
  onUninstall,
  onPretrust,
}: AgentHooksSetupModalProps) {
  const t = useT();
  const [expandedPreview, setExpandedPreview] = useState<string | null>(null);
  const dialogRef = useDialogBehavior(onClose, open);

  const health = useMemo(() => summarizeHookInstallHealth(status), [status]);
  const providers = useMemo(
    () => (status && status.providers.length > 0 ? status.providers : FALLBACK_PROVIDERS),
    [status],
  );
  const resolvedWorkspace = workspaceRoot?.trim() || status?.workspaceRoot?.trim() || null;

  if (!open) return null;

  const canPretrustAll = Boolean(resolvedWorkspace) && providers.some((item) => item.workspaceTrusted !== true);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('agent.hooksSetup.title')}
        tabIndex={-1}
        style={{ width: 640, maxWidth: 'calc(100vw - 2rem)' }}
        className="flex max-h-[82vh] flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface-2 shadow-pop"
      >
        <header className="flex items-start justify-between gap-3 border-b border-line bg-surface-3 px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-4 text-primary">
              <Terminal size={17} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-ink">{t('agent.hooksSetup.title')}</h2>
                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${healthBadgeStyle(health.level)}`}>
                  {healthBadgeLabel(health.level, t)}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink-3">
                {t('agent.hooksSetup.subtitle')}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={busy}
              aria-label={t('common.refresh')}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface-4 text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <section className="rounded-xl border border-line bg-surface-4 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs font-medium text-ink">
                  <FolderCheck size={15} className="shrink-0 text-primary" />
                  <span>{t('agent.hooksSetup.pretrustSection')}</span>
                </div>
                {resolvedWorkspace ? (
                  <>
                    <div className="mt-1 truncate font-mono text-xs text-ink-2" title={resolvedWorkspace}>
                      {resolvedWorkspace}
                    </div>
                    <p className="mt-1 text-xs text-ink-3">
                      提前写入目录信任标记，启动 Claude Code 或 Codex CLI 时跳过首次信任确认。
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-xs text-ink-3">
                    当前未绑定工作区目录；选择项目目录后即可一键为该目录写入预信任配置。
                  </p>
                )}
              </div>
              {resolvedWorkspace && (
                <button
                  type="button"
                  disabled={busy || !canPretrustAll}
                  onClick={() => void onPretrust(['claude', 'codex'])}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary-light px-3 text-xs font-medium text-primary transition hover:bg-primary hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={14} />}
                  <span>
                    {canPretrustAll
                      ? t('agent.hooksSetup.pretrustAllBtn')
                      : t('agent.hooksSetup.pretrustedAll')}
                  </span>
                </button>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-medium text-ink-2">{health.headline}</div>
              <div className="text-xs text-ink-3">120 秒内 HTTP 回调优先于终端回退状态</div>
            </div>

            {providers.map((item) => {
              const providerKey = asManagedProvider(item.provider);
              const previewOpen = expandedPreview === item.provider;
              const previewText = previewOpen ? buildHookPreviewSnippet(providerKey) : '';
              const installedSet = new Set(item.installedEvents);

              return (
                <article
                  key={item.provider}
                  className="rounded-xl border border-line bg-surface-4 p-4 transition hover:border-line-strong"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{item.displayName}</span>
                        {item.error ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-danger/25 bg-danger/10 px-2 py-0.5 text-2xs font-medium text-danger">
                            <ShieldAlert size={11} />
                            {t('agent.hooksSetup.statusError')}
                          </span>
                        ) : item.installed ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-success/25 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
                            <CheckCircle2 size={11} />
                            已配置
                          </span>
                        ) : item.partial ? (
                          <span className="inline-flex items-center rounded-full border border-warning/25 bg-warning/10 px-2 py-0.5 text-2xs font-medium text-warning">
                            {t('agent.hooksSetup.statusPartial')} ({item.installedEvents.length}/{item.expectedEvents.length})
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-line bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
                            {t('agent.hooksSetup.statusNone')}
                          </span>
                        )}

                        {item.workspaceTrusted === true && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                            <ShieldCheck size={11} />
                            工作区已信任
                          </span>
                        )}
                        {item.workspaceTrusted === false && (
                          <span className="inline-flex items-center rounded-full border border-line bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
                            工作区待信任
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 space-y-0.5 text-xs text-ink-3">
                        <div className="truncate font-mono" title={item.configPath}>
                          回调文件：{item.configPath}
                        </div>
                        {item.trustConfigPath && (
                          <div className="truncate font-mono" title={item.trustConfigPath}>
                            信任文件：{item.trustConfigPath}
                          </div>
                        )}
                        {item.backupPath && (
                          <div className="truncate font-mono text-ink-3" title={item.backupPath}>
                            已备份至：{item.backupPath}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onInstall(providerKey)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {busy && <Loader2 size={12} className="animate-spin" />}
                        <span>
                          {item.installed
                            ? t('agent.hooksSetup.resyncBtn')
                            : t('agent.hooksSetup.installBtn')}
                        </span>
                      </button>

                      {(item.installed || item.partial) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onUninstall(providerKey)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:border-danger/35 hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Trash2 size={12} />
                          <span>{t('agent.hooksSetup.uninstallBtn')}</span>
                        </button>
                      )}

                      {resolvedWorkspace && item.workspaceTrusted === false && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onPretrust([providerKey])}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <ShieldCheck size={12} />
                          <span>预信任</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {item.error && (
                    <div className="mt-3 rounded-lg border border-danger/25 bg-danger/8 px-3 py-2 text-xs leading-relaxed text-danger">
                      {item.error}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.expectedEvents.map((eventName) => {
                        const active = installedSet.has(eventName);
                        return (
                          <span
                            key={eventName}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-2xs ${
                              active
                                ? 'border-success/25 bg-success/10 text-success'
                                : 'border-line bg-surface-2 text-ink-3'
                            }`}
                          >
                            {active && <Check size={10} />}
                            {eventName}
                          </span>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => setExpandedPreview(previewOpen ? null : item.provider)}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
                    >
                      <Code2 size={13} />
                      <span>
                        {previewOpen
                          ? t('agent.hooksSetup.previewHide')
                          : t('agent.hooksSetup.previewShow')}
                      </span>
                      {previewOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>
                  </div>

                  {previewOpen && (
                    <pre className="mt-2.5 max-h-52 overflow-auto rounded-lg border border-line bg-surface-1 p-3 font-mono text-xs leading-relaxed text-ink-2">
                      {previewText}
                    </pre>
                  )}
                </article>
              );
            })}
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-surface-3 px-5 py-3.5">
          <span className="text-xs text-ink-3">
            采用临时文件原子替换与自动备份，随时可无损卸载托管项。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onInstall('all')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy && <Loader2 size={12} className="animate-spin" />}
              <span>{t('agent.hooksSetup.installAllBtn')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-lg border border-line bg-surface-4 px-3.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              {t('common.close')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
