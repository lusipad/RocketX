import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  PlugZap,
  RefreshCw,
  Server,
  Terminal,
  Unplug,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n';
import {
  summarizeDaemonHealth,
  type PtyDaemonHealthTone,
  type PtyDaemonMode,
  type PtyDaemonStatus,
} from '../lib/ptyDaemon';

export interface PtyDaemonStatusBadgeProps {
  status: PtyDaemonStatus | null;
  busy?: boolean;
  onRefresh: () => void | Promise<void>;
  onEnsureDaemon: () => void | Promise<void>;
  onDetachAll: () => void | Promise<void>;
  placement?: 'top' | 'bottom';
  className?: string;
}

function toneDotClass(tone: PtyDaemonHealthTone): string {
  switch (tone) {
    case 'healthy':
      return 'bg-success';
    case 'degraded':
      return 'bg-warning';
    default:
      return 'bg-ink-4';
  }
}

function modePillClass(mode: PtyDaemonMode): string {
  switch (mode) {
    case 'detached_sidecar':
      return 'border-success/30 bg-success/10 text-success';
    case 'embedded':
      return 'border-warning/35 bg-warning/10 text-warning';
    default:
      return 'border-line bg-surface-4 text-ink-3';
  }
}

export function PtyDaemonStatusBadge({
  status,
  busy = false,
  onRefresh,
  onEnsureDaemon,
  onDetachAll,
  placement = 'bottom',
  className = '',
}: PtyDaemonStatusBadgeProps) {
  const t = useT();

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const health = useMemo(() => summarizeDaemonHealth(status), [status]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const labels = useMemo(
    () => ({
      dialogTitle: t('agent.ptyDaemon.title'),
      triggerLabel:
        health.mode === 'detached_sidecar'
          ? t('agent.ptyDaemon.trigger.detached')
          : health.mode === 'embedded'
            ? t('agent.ptyDaemon.trigger.embedded')
            : t('agent.ptyDaemon.trigger.stopped'),
      modeBadge:
        health.mode === 'detached_sidecar'
          ? t('agent.ptyDaemon.mode.detached')
          : health.mode === 'embedded'
            ? t('agent.ptyDaemon.mode.embedded')
            : t('agent.ptyDaemon.mode.stopped'),
      modeDescription:
        health.mode === 'detached_sidecar'
          ? t('agent.ptyDaemon.desc.detached')
          : health.mode === 'embedded'
            ? t('agent.ptyDaemon.desc.embedded')
            : t('agent.ptyDaemon.desc.stopped'),
      survivalTag: health.sessionsSurviveUiExit
        ? t('agent.ptyDaemon.survival.survives')
        : t('agent.ptyDaemon.survival.endsWithApp'),
      pidLabel: t('agent.ptyDaemon.meta.pid'),
      portLabel: t('agent.ptyDaemon.meta.port'),
      sessionsLabel: t('agent.ptyDaemon.meta.sessions'),
      staleCleanedNotice: t('agent.ptyDaemon.staleCleanedNotice'),
      ensureButton: t('agent.ptyDaemon.ensureBtn'),
      detachButton: t('agent.ptyDaemon.detachAllBtn'),
    }),
    [health.mode, health.sessionsSurviveUiExit, t],
  );

  const popoverPositionClass =
    placement === 'top' ? 'bottom-full right-0 mb-2' : 'top-full right-0 mt-2';

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={labels.dialogTitle}
        title={labels.dialogTitle}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs transition ${
          open
            ? 'border-primary/40 bg-surface-4 text-ink shadow-raise'
            : 'border-line bg-surface-4 text-ink-2 shadow-raise hover:border-line-hover hover:text-ink'
        }`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${toneDotClass(health.tone)}`}
          aria-hidden="true"
        />
        <Server size={12} className="shrink-0 text-ink-3" aria-hidden="true" />
        <span className="font-medium text-ink">{labels.triggerLabel}</span>
        {health.liveSessionCount > 0 ? (
          <span className="inline-flex items-center gap-0.5 rounded-full border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-medium tabular-nums text-ink-2">
            <Terminal size={10} aria-hidden="true" />
            <span>{health.liveSessionCount}</span>
          </span>
        ) : null}
        {placement === 'top' ? (
          open ? (
            <ChevronDown size={12} className="text-ink-3" aria-hidden="true" />
          ) : (
            <ChevronUp size={12} className="text-ink-3" aria-hidden="true" />
          )
        ) : open ? (
          <ChevronUp size={12} className="text-ink-3" aria-hidden="true" />
        ) : (
          <ChevronDown size={12} className="text-ink-3" aria-hidden="true" />
        )}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={labels.dialogTitle}
          className={`absolute z-50 w-80 max-w-[calc(100vw-24px)] rounded-2xl border border-line bg-surface-4 p-3 shadow-pop ${popoverPositionClass}`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line-soft pb-2.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Server size={14} className="shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate text-xs font-semibold text-ink">
                {labels.dialogTitle}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onRefresh()}
                aria-label={t('common.refresh')}
                title={t('common.refresh')}
                className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-3 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
              >
                <RefreshCw
                  size={12}
                  className={busy ? 'animate-spin motion-reduce:animate-none' : undefined}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                aria-label={t('common.close')}
                className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition hover:bg-fill-hover hover:text-ink"
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mt-2.5 space-y-2.5">
            <div className="rounded-xl border border-line-soft bg-surface-2 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium ${modePillClass(health.mode)}`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${toneDotClass(health.tone)}`}
                    aria-hidden="true"
                  />
                  <span>{labels.modeBadge}</span>
                </span>
                <span className="inline-flex items-center rounded-full border border-line bg-surface-4 px-2 py-0.5 text-2xs text-ink-3">
                  {labels.survivalTag}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-ink-2">
                {labels.modeDescription}
              </p>
            </div>

            <dl className="grid grid-cols-3 gap-1.5">
              <div className="rounded-lg border border-line-soft bg-surface-2 px-2 py-1.5">
                <dt className="truncate text-xs text-ink-3">{labels.pidLabel}</dt>
                <dd className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-ink">
                  {health.pid !== null ? health.pid : '—'}
                </dd>
              </div>
              <div className="rounded-lg border border-line-soft bg-surface-2 px-2 py-1.5">
                <dt className="truncate text-xs text-ink-3">{labels.portLabel}</dt>
                <dd
                  title={health.endpointLabel ?? undefined}
                  className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-ink"
                >
                  {health.port !== null ? `:${health.port}` : '—'}
                </dd>
              </div>
              <div className="rounded-lg border border-line-soft bg-surface-2 px-2 py-1.5">
                <dt className="truncate text-xs text-ink-3">{labels.sessionsLabel}</dt>
                <dd className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-ink">
                  {health.liveSessionCount}
                  {health.totalSessionCount > health.liveSessionCount
                    ? ` / ${health.totalSessionCount}`
                    : ''}
                </dd>
              </div>
            </dl>

            {status?.staleManifestCleaned ? (
              <div className="flex items-start gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-xs text-ink-2">
                <Info size={13} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 break-words">{labels.staleCleanedNotice}</span>
              </div>
            ) : null}

            {status?.lastError ? (
              <div
                role="alert"
                className="flex items-start gap-1.5 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-xs text-warning"
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{status.lastError}</span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onEnsureDaemon()}
                className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
              >
                {busy ? (
                  <Loader2
                    size={12}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <PlugZap size={12} aria-hidden="true" />
                )}
                <span>{labels.ensureButton}</span>
              </button>

              <button
                type="button"
                disabled={busy || !health.isRunning}
                onClick={() => void onDetachAll()}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:bg-surface-hover hover:text-ink active:scale-[0.98] disabled:opacity-50"
              >
                <Unplug size={12} aria-hidden="true" />
                <span>{labels.detachButton}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default PtyDaemonStatusBadge;
