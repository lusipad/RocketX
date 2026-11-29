import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  Moon,
  Play,
  Terminal,
  X,
} from 'lucide-react';
import { useT, type TranslateFn } from '../i18n';
import type {
  ActivePtySessionSummary,
  SleepingSessionRecord,
} from '../lib/sleepingSessions';

export interface SleepingSessionsBarProps {
  sessions: readonly SleepingSessionRecord[];
  activePtys: readonly ActivePtySessionSummary[];
  busyId?: string | null;
  onResumeSleeping: (session: SleepingSessionRecord) => void | Promise<void>;
  onReattachPty: (pty: ActivePtySessionSummary) => void | Promise<void>;
  onDismissSleeping: (session: SleepingSessionRecord) => void | Promise<void>;
  className?: string;
}

const DEFAULT_VISIBLE_ITEMS = 3;

function providerMeta(provider: string, t: TranslateFn): { label: string; badgeClass: string } {
  const normalized = provider.trim().toLowerCase();
  switch (normalized) {
    case 'claude':
    case 'claude-code':
      return {
        label: 'Claude',
        badgeClass: 'border-primary/25 bg-primary-light text-primary',
      };
    case 'codex':
    case 'codex-acp':
      return {
        label: 'Codex',
        badgeClass: 'border-success/30 bg-success/10 text-success',
      };
    case 'pi':
      return {
        label: 'Pi',
        badgeClass: 'border-warning/35 bg-warning/10 text-warning',
      };
    default:
      return {
        label: t('agent.splitWorkbench.pane.terminal'),
        badgeClass: 'border-line bg-surface-2 text-ink-2',
      };
  }
}

function reasonLabel(reason: string, t: TranslateFn): string {
  switch (reason.trim().toLowerCase()) {
    case 'app_exit':
      return t('agent.sessionSurvival.reason.appExit');
    case 'workspace_switch':
      return t('agent.sessionSurvival.reason.workspaceSwitch');
    case 'window_reload':
      return t('agent.sessionSurvival.reason.windowReload');
    case 'detached':
      return t('agent.sessionSurvival.reason.detached');
    case 'idle_sleep':
      return t('agent.sessionSurvival.reason.idleSleep');
    default:
      return t('agent.sessionSurvival.reason.manualPark');
  }
}

function formatIdleAgo(timestampMs: number, t: TranslateFn): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  const diffMs = Math.max(0, Date.now() - timestampMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return t('agent.kanban.time.justNow');
  if (mins < 60) return t('agent.kanban.time.minsAgo', { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('agent.kanban.time.hoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  return t('agent.kanban.time.daysAgo', { count: days });
}

export function SleepingSessionsBar({
  sessions,
  activePtys,
  busyId = null,
  onResumeSleeping,
  onReattachPty,
  onDismissSleeping,
  className = '',
}: SleepingSessionsBarProps) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);

  const sortedPtys = useMemo(
    () =>
      [...activePtys].sort(
        (a, b) => Number(a.exited) - Number(b.exited) || b.createdAt - a.createdAt,
      ),
    [activePtys],
  );

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt),
    [sessions],
  );

  const totalCount = sortedPtys.length + sortedSessions.length;
  if (totalCount === 0) return null;

  const livePtyCount = sortedPtys.filter((item) => !item.exited).length;
  const maxVisible = expanded ? totalCount : DEFAULT_VISIBLE_ITEMS;
  const visiblePtys = sortedPtys.slice(0, maxVisible);
  const remainingSlots = Math.max(0, maxVisible - visiblePtys.length);
  const visibleSessions = sortedSessions.slice(0, remainingSlots);
  const hiddenCount = Math.max(0, totalCount - (visiblePtys.length + visibleSessions.length));

  return (
    <section
      aria-label={t('agent.sessionSurvival.ariaLabel')}
      className={`rounded-xl border border-line bg-surface-4 px-3 py-2 shadow-raise ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <History size={13} className="shrink-0 text-ink-2" aria-hidden="true" />
          <span className="text-xs font-medium text-ink">{t('agent.sessionSurvival.title')}</span>
          {livePtyCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium tabular-nums text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              <span>{t('agent.sessionSurvival.livePtyCount', { count: livePtyCount })}</span>
            </span>
          ) : null}
          {sortedSessions.length > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium tabular-nums text-ink-2">
              <Moon size={10} aria-hidden="true" />
              <span>{t('agent.sessionSurvival.sleepingCount', { count: sortedSessions.length })}</span>
            </span>
          ) : null}
        </div>

        {totalCount > DEFAULT_VISIBLE_ITEMS ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
          >
            <span>
              {expanded
                ? t('agent.sessionSurvival.collapse')
                : t('agent.sessionSurvival.expandMore', { count: hiddenCount })}
            </span>
            {expanded ? (
              <ChevronUp size={12} aria-hidden="true" />
            ) : (
              <ChevronDown size={12} aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>

      <div className="mt-2 space-y-1.5">
        {visiblePtys.map((pty) => {
          const isBusy = busyId === pty.terminalId;
          const cmdLabel = pty.command?.trim() || t('agent.sessionSurvival.defaultTerminal');
          return (
            <div
              key={pty.terminalId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-2 px-2.5 py-1.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    pty.exited ? 'bg-ink-3' : 'bg-success'
                  }`}
                  aria-hidden="true"
                />
                <Terminal size={13} className="shrink-0 text-ink-2" aria-hidden="true" />
                <span className="truncate text-xs font-medium text-ink">{cmdLabel}</span>
                <span className="inline-flex shrink-0 items-center rounded-full border border-line-soft bg-surface-4 px-2 py-0.5 font-mono text-2xs text-ink-3">
                  {pty.terminalId}
                </span>
                {pty.exited ? (
                  <span className="inline-flex shrink-0 items-center rounded-full border border-line bg-surface-4 px-2 py-0.5 text-2xs text-ink-3">
                    {pty.exitCode !== null
                      ? t('agent.sessionSurvival.exitedWithCode', { code: pty.exitCode })
                      : t('agent.sessionSurvival.exitedBadge')}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs text-success">
                    {t('agent.sessionSurvival.runningBadge')}
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onReattachPty(pty)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
              >
                {isBusy ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Terminal size={12} aria-hidden="true" />
                )}
                <span>
                  {pty.exited
                    ? t('agent.sessionSurvival.viewOutputBtn')
                    : t('agent.sessionSurvival.reattachBtn')}
                </span>
              </button>
            </div>
          );
        })}

        {visibleSessions.map((session) => {
          const isBusy = busyId === session.id;
          const badge = providerMeta(session.provider, t);
          const idleAgo = formatIdleAgo(session.lastActiveAt, t);
          return (
            <div
              key={session.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-2 px-2.5 py-1.5"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <Moon size={12} className="shrink-0 text-ink-3" aria-hidden="true" />
                <span
                  title={session.title}
                  className="max-w-[260px] truncate text-xs font-medium text-ink"
                >
                  {session.title}
                </span>
                <span
                  className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${badge.badgeClass}`}
                >
                  {badge.label}
                </span>
                <span className="truncate text-xs text-ink-3">
                  {reasonLabel(session.reason, t)}
                  {idleAgo ? ` · ${idleAgo}` : ''}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void onResumeSleeping(session)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink transition hover:border-line-hover hover:bg-surface-hover active:scale-[0.98] disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Play size={11} aria-hidden="true" />
                  )}
                  <span>{t('agent.sessionSurvival.resumeBtn')}</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  aria-label={t('agent.sessionSurvival.dismissAria')}
                  title={t('agent.sessionSurvival.dismissAria')}
                  onClick={() => void onDismissSleeping(session)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default SleepingSessionsBar;
