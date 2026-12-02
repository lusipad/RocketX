import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Gauge,
  Loader2,
  RefreshCw,
  Settings,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n';
import {
  computeSoonestBoundaryDelayMs,
  formatQuotaCountdown,
  getQuotaSeverity,
  isQuotaCritical,
  isQuotaWarning,
  isRetryAfterActive,
  normalizeQuotaWindow,
  type AgentAccountProfile,
  type AgentAccountProvider,
  type ProviderQuotaSnapshot,
  type QuotaSeverity,
  type QuotaWindow,
} from '../lib/agentQuota';
import { isTauri } from '../lib/http';
import {
  listAgentAccountProfiles,
  probeAgentQuotas,
  selectAgentAccountProfile,
} from '../platform/desktopCommands';
import { useAgentQuota } from '../stores/agentQuota';
import { toast } from '../stores/toast';

export interface ButlerQuotaQuickPillProps {
  className?: string;
  placement?: 'top' | 'bottom';
  onOpenSettings?: () => void;
  onOpenTokenUsage?: () => void;
}

const FOCUS_REFRESH_COOLDOWN_MS = 60_000;

const PROVIDERS: readonly {
  id: AgentAccountProvider;
  title: string;
  badgeKey: 'agent.accountsQuota.claudePointerBadge' | 'agent.accountsQuota.codexHomeBadge';
}[] = [
  {
    id: 'claude',
    title: 'Claude Code',
    badgeKey: 'agent.accountsQuota.claudePointerBadge',
  },
  {
    id: 'codex',
    title: 'Codex CLI',
    badgeKey: 'agent.accountsQuota.codexHomeBadge',
  },
];

const WINDOW_ORDER: Record<string, number> = {
  '5h': 0,
  session: 0,
  fiveHour: 0,
  '7d': 1,
  weekly: 1,
  sevenDay: 1,
  monthly: 2,
  '30d': 2,
  tokens: 3,
  requests: 4,
};

function sortQuotaWindows(windows: readonly QuotaWindow[]): QuotaWindow[] {
  return windows
    .map((item) => normalizeQuotaWindow(item))
    .sort((a, b) => {
      const rankA = WINDOW_ORDER[a.id] ?? 99;
      const rankB = WINDOW_ORDER[b.id] ?? 99;
      if (rankA !== rankB) return rankA - rankB;
      return a.id.localeCompare(b.id);
    });
}

/**
 * Single boundary-aligned setTimeout clock (zero idle polling).
 * Activates only while the popover is open and visible windows carry reset targets.
 */
function useBoundaryCountdownNow(
  resetAtList: readonly (number | null | undefined)[],
  refreshVersion: number,
  active: boolean,
): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const scheduleKey = useMemo(
    () =>
      active
        ? resetAtList
            .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
            .sort((a, b) => a - b)
            .join('|')
        : '',
    [active, resetAtList],
  );
  const syncKey = `${active ? '1' : '0'}::${scheduleKey}::${refreshVersion}`;
  const prevSyncKeyRef = useRef(syncKey);

  useLayoutEffect(() => {
    if (prevSyncKeyRef.current === syncKey) return;
    prevSyncKeyRef.current = syncKey;
    if (active) {
      setNowMs(Date.now());
    }
  }, [active, syncKey]);

  useEffect(() => {
    if (!active || !scheduleKey) return undefined;
    const timestamps = scheduleKey.split('|').map((item) => Number(item));
    const delayMs = computeSoonestBoundaryDelayMs(Date.now(), timestamps);
    if (delayMs === null) return undefined;
    const timer = window.setTimeout(() => {
      setNowMs(Date.now());
    }, delayMs + 15);
    return () => window.clearTimeout(timer);
  }, [active, nowMs, scheduleKey]);

  return nowMs;
}

function progressBarTone(window: QuotaWindow): string {
  if (isQuotaCritical(window)) return 'bg-danger';
  if (isQuotaWarning(window)) return 'bg-warning';
  return 'bg-primary';
}

function percentTextTone(window: QuotaWindow): string {
  if (isQuotaCritical(window)) return 'text-danger';
  if (isQuotaWarning(window)) return 'text-warning';
  return 'text-ink-2';
}

function severityDotTone(severity: QuotaSeverity | 'idle'): string {
  switch (severity) {
    case 'critical':
      return 'bg-danger animate-pulse motion-reduce:animate-none';
    case 'warning':
      return 'bg-warning';
    case 'normal':
      return 'bg-success';
    default:
      return 'bg-ink-4';
  }
}

function severityBadgeTone(severity: QuotaSeverity | 'idle'): string {
  switch (severity) {
    case 'critical':
      return 'border-danger/35 bg-danger/10 text-danger';
    case 'warning':
      return 'border-warning/35 bg-warning/10 text-warning';
    case 'normal':
      return 'border-line bg-surface-2 text-ink-2';
    default:
      return 'border-line bg-surface-2 text-ink-3';
  }
}

function quotaStatusBadge(quota: ProviderQuotaSnapshot): { text: string; tone: string } | null {
  if (quota.status === 'rate_limited') {
    return {
      text: '已触发限流',
      tone: 'border-danger/30 bg-danger/10 text-danger',
    };
  }
  if (quota.status === 'stale' || quota.stale) {
    return {
      text: '待刷新',
      tone: 'border-warning/30 bg-warning/10 text-warning',
    };
  }
  if (quota.status === 'ok' && quota.planType) {
    return {
      text: quota.planType,
      tone: 'border-primary/25 bg-primary-light text-primary',
    };
  }
  return null;
}

export function ButlerQuotaQuickPill({
  className,
  placement = 'top',
  onOpenSettings,
  onOpenTokenUsage,
}: ButlerQuotaQuickPillProps) {
  const t = useT();

  const snapshot = useAgentQuota((s) => s.snapshot);
  const quotas = useAgentQuota((s) => s.quotas);
  const loading = useAgentQuota((s) => s.loading);
  const error = useAgentQuota((s) => s.error);
  const lastPolledAt = useAgentQuota((s) => s.lastPolledAt);
  const setSnapshot = useAgentQuota((s) => s.setSnapshot);
  const setQuotas = useAgentQuota((s) => s.setQuotas);
  const setLoading = useAgentQuota((s) => s.setLoading);
  const setError = useAgentQuota((s) => s.setError);
  const setRetryAfter = useAgentQuota((s) => s.setRetryAfter);

  const [open, setOpen] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inFlightRef = useRef(false);
  const reqSeqRef = useRef(0);

  const refreshAccountsAndQuotas = useCallback(
    async (forceQuota: boolean) => {
      if (!isTauri || inFlightRef.current) return;
      const seq = ++reqSeqRef.current;
      inFlightRef.current = true;
      setLoading(true);
      setError(null);
      try {
        const profiles = await listAgentAccountProfiles();
        if (reqSeqRef.current !== seq) return;
        setSnapshot(profiles);

        if (forceQuota || !isRetryAfterActive(useAgentQuota.getState().retryAfterUntil)) {
          const nextQuotas = await probeAgentQuotas(null);
          if (reqSeqRef.current !== seq) return;
          setQuotas(nextQuotas);
          const maxRetryMs = nextQuotas.reduce<number>(
            (acc, item) => Math.max(acc, item.retryAfterMs ?? 0),
            0,
          );
          setRetryAfter(maxRetryMs > 0 ? Date.now() + maxRetryMs : null);
        }
      } catch (err) {
        if (reqSeqRef.current === seq) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (reqSeqRef.current === seq) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [setError, setLoading, setQuotas, setRetryAfter, setSnapshot],
  );

  // Refresh when the popover opens.
  useEffect(() => {
    if (!open || !isTauri) return;
    void refreshAccountsAndQuotas(false);
  }, [open, refreshAccountsAndQuotas]);

  // While open, refresh on window focus (throttled + honoring retry-after).
  useEffect(() => {
    if (!open || !isTauri) return undefined;
    const onWindowFocus = () => {
      const latestPoll = useAgentQuota.getState().lastPolledAt;
      if (latestPoll !== null && Date.now() - latestPoll < FOCUS_REFRESH_COOLDOWN_MS) return;
      void refreshAccountsAndQuotas(false);
    };
    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
  }, [open, refreshAccountsAndQuotas]);

  // Dismiss on outside click or Escape while open.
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

  const handleTriggerFocus = useCallback(() => {
    if (!isTauri) return;
    if (lastPolledAt !== null && Date.now() - lastPolledAt < FOCUS_REFRESH_COOLDOWN_MS) {
      return;
    }
    void refreshAccountsAndQuotas(false);
  }, [lastPolledAt, refreshAccountsAndQuotas]);

  const handleSelectProfile = useCallback(
    async (provider: AgentAccountProvider, profileId: string) => {
      if (!isTauri || switchingKey !== null) return;
      const key = `${provider}:${profileId}`;
      setSwitchingKey(key);
      setError(null);
      try {
        const nextSnapshot = await selectAgentAccountProfile(provider, profileId);
        setSnapshot(nextSnapshot);
        try {
          const nextQuotas = await probeAgentQuotas(provider);
          if (nextQuotas.length > 0) {
            const merged = [
              ...useAgentQuota.getState().quotas.filter((item) => item.provider !== provider),
              ...nextQuotas,
            ];
            setQuotas(merged);
            const retryMs = nextQuotas.reduce<number>(
              (acc, item) => Math.max(acc, item.retryAfterMs ?? 0),
              0,
            );
            if (retryMs > 0) {
              setRetryAfter(Date.now() + retryMs);
            }
          }
        } catch {
          // Account switch succeeded; keep existing quota view if follow-up probe fails.
        }
        toast.success(t('agent.accountsQuota.profileSwitchedToast'));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.accountsQuota.title'));
      } finally {
        setSwitchingKey(null);
      }
    },
    [setError, setQuotas, setRetryAfter, setSnapshot, switchingKey, t],
  );

  const quotasByProvider = useMemo(() => {
    const map: Partial<Record<AgentAccountProvider, ProviderQuotaSnapshot>> = {};
    for (const item of quotas) {
      map[item.provider] = item;
    }
    return map;
  }, [quotas]);

  const allResetTimes = useMemo(
    () => quotas.flatMap((quota) => quota.windows.map((window) => window.resetAtMs ?? null)),
    [quotas],
  );

  const latestFetchedAt = useMemo(
    () =>
      quotas.reduce(
        (max, quota) =>
          typeof quota.fetchedAtMs === 'number' && Number.isFinite(quota.fetchedAtMs)
            ? Math.max(max, quota.fetchedAtMs)
            : max,
        0,
      ),
    [quotas],
  );

  const nowMs = useBoundaryCountdownNow(allResetTimes, latestFetchedAt, open);

  const activeClaudeProfile = useMemo<AgentAccountProfile | null>(() => {
    const activeId = snapshot?.activeClaudeProfileId;
    if (!activeId || !snapshot) return null;
    return snapshot.profiles.find((p) => p.provider === 'claude' && p.id === activeId) ?? null;
  }, [snapshot]);

  const activeCodexProfile = useMemo<AgentAccountProfile | null>(() => {
    const activeId = snapshot?.activeCodexProfileId;
    if (!activeId || !snapshot) return null;
    return snapshot.profiles.find((p) => p.provider === 'codex' && p.id === activeId) ?? null;
  }, [snapshot]);

  const summary = useMemo(() => {
    const activeLabels = [activeClaudeProfile?.label, activeCodexProfile?.label].filter(
      (label): label is string => Boolean(label && label.trim()),
    );
    const labelText =
      activeLabels.length > 0 ? activeLabels.join(' · ') : t('agent.accountsQuota.title');

    let peakPercent: number | null = null;
    let severity: QuotaSeverity | 'idle' =
      activeLabels.length > 0 ? 'normal' : 'idle';

    for (const quota of quotas) {
      if (quota.status === 'rate_limited') {
        severity = 'critical';
        peakPercent = peakPercent === null ? 100 : Math.max(peakPercent, 100);
      }
      for (const rawWindow of quota.windows) {
        const win = normalizeQuotaWindow(rawWindow);
        peakPercent = peakPercent === null ? win.usedPercent : Math.max(peakPercent, win.usedPercent);
        const winSeverity = getQuotaSeverity(win);
        if (winSeverity === 'critical') {
          severity = 'critical';
        } else if (winSeverity === 'warning' && severity !== 'critical') {
          severity = 'warning';
        } else if (severity === 'idle') {
          severity = 'normal';
        }
      }
    }

    return { labelText, peakPercent, severity };
  }, [activeClaudeProfile, activeCodexProfile, quotas, t]);

  if (!isTauri) return null;

  const activeIdFor = (provider: AgentAccountProvider): string | null =>
    provider === 'claude'
      ? (snapshot?.activeClaudeProfileId ?? null)
      : (snapshot?.activeCodexProfileId ?? null);

  const profilesFor = (provider: AgentAccountProvider): AgentAccountProfile[] =>
    (snapshot?.profiles ?? []).filter((item) => item.provider === provider);

  const popoverPositionClass =
    placement === 'bottom' ? 'top-full left-0 mt-2' : 'bottom-full left-0 mb-2';

  return (
    <div ref={rootRef} className={`relative ${className ?? ''}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('agent.accountsQuota.title')}
        title={t('agent.accountsQuota.title')}
        onFocus={handleTriggerFocus}
        onClick={() => setOpen((current) => !current)}
        className={`rcx-machined-card flex h-8 w-full items-center justify-between gap-2 rounded-lg border px-2.5 text-left text-xs transition ${
          open
            ? 'border-primary/40 bg-surface-4 text-ink shadow-raise'
            : 'border-line bg-surface-4/90 text-ink-2 shadow-raise hover:border-line-hover hover:text-ink'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${severityDotTone(summary.severity)}`}
            aria-hidden="true"
          />
          <span className="truncate font-medium text-ink">{summary.labelText}</span>
        </span>

        <span className="flex shrink-0 items-center gap-1.5">
          {summary.peakPercent !== null ? (
            <span
              className={`inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-2xs font-semibold tabular-nums ${severityBadgeTone(summary.severity)}`}
            >
              {Math.round(summary.peakPercent)}%
            </span>
          ) : null}
          {placement === 'bottom' ? (
            open ? (
              <ChevronUp size={13} className="text-ink-3" aria-hidden="true" />
            ) : (
              <ChevronDown size={13} className="text-ink-3" aria-hidden="true" />
            )
          ) : open ? (
            <ChevronDown size={13} className="text-ink-3" aria-hidden="true" />
          ) : (
            <ChevronUp size={13} className="text-ink-3" aria-hidden="true" />
          )}
        </span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t('agent.accountsQuota.title')}
          className={`rcx-machined-card absolute z-50 w-80 max-w-[calc(100vw-24px)] rounded-2xl border border-line bg-surface-4 p-3 shadow-lg ${popoverPositionClass}`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line-soft pb-2.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Gauge size={14} className="shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate text-xs font-semibold text-ink">
                {t('agent.accountsQuota.title')}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={loading || switchingKey !== null}
                onClick={() => void refreshAccountsAndQuotas(true)}
                aria-label={t('common.refresh')}
                title={t('agent.accountsQuota.refreshBtn')}
                className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-3 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
              >
                <RefreshCw
                  size={12}
                  className={loading ? 'animate-spin motion-reduce:animate-none' : undefined}
                  aria-hidden="true"
                />
              </button>
              {onOpenTokenUsage ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenTokenUsage();
                  }}
                  aria-label={t('butler.tokenUsage.quickJumpFromQuota')}
                  title={t('butler.tokenUsage.quickJumpFromQuota')}
                  className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-3 transition hover:border-line-hover hover:text-ink"
                >
                  <BarChart3 size={12} aria-hidden="true" />
                </button>
              ) : null}
              {onOpenSettings ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                  aria-label={t('agent.accountsQuota.title')}
                  title={t('agent.accountsQuota.title')}
                  className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-3 transition hover:border-line-hover hover:text-ink"
                >
                  <Settings size={12} aria-hidden="true" />
                </button>
              ) : null}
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

          {error ? (
            <div
              role="alert"
              className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-1.5 text-xs text-danger"
            >
              <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          ) : null}

          <div className="mt-2.5 max-h-[65vh] space-y-2.5 overflow-y-auto pr-0.5">
            {PROVIDERS.map((providerMeta) => {
              const provider = providerMeta.id;
              const profiles = profilesFor(provider);
              const activeId = activeIdFor(provider);
              const quota = quotasByProvider[provider];
              const windows = quota ? sortQuotaWindows(quota.windows) : [];
              const badge = quota ? quotaStatusBadge(quota) : null;

              return (
                <section
                  key={provider}
                  className="space-y-2 rounded-xl border border-line bg-surface-2 p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-xs font-semibold text-ink">{providerMeta.title}</span>
                      <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary-light px-1.5 py-0.5 text-2xs font-medium text-primary">
                        {provider === 'claude' ? (
                          <Terminal size={10} aria-hidden="true" />
                        ) : (
                          <ShieldCheck size={10} aria-hidden="true" />
                        )}
                        <span>{t(providerMeta.badgeKey)}</span>
                      </span>
                    </div>
                    {badge ? (
                      <span
                        className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-2xs font-medium ${badge.tone}`}
                      >
                        {badge.text}
                      </span>
                    ) : null}
                  </div>

                  {profiles.length > 0 ? (
                    <div className="space-y-1">
                      {profiles.map((profile) => {
                        const isActive = activeId === profile.id;
                        const rowSwitchKey = `${provider}:${profile.id}`;
                        const isSwitching = switchingKey === rowSwitchKey;

                        return (
                          <div
                            key={profile.id}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-xs transition ${
                              isActive
                                ? 'border-primary/35 bg-surface-4 shadow-raise'
                                : 'border-line-soft bg-surface-4/60 hover:border-line'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-medium text-ink">
                                  {profile.label}
                                </span>
                                {isActive ? (
                                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-success/15 px-1.5 py-0.5 text-2xs font-medium text-success">
                                    <Check size={9} aria-hidden="true" />
                                    <span>{t('agent.accountsQuota.activeBadge')}</span>
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            {!isActive ? (
                              <button
                                type="button"
                                disabled={switchingKey !== null}
                                onClick={() => void handleSelectProfile(provider, profile.id)}
                                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-line bg-surface-2 px-2 text-xs font-medium text-ink-2 transition hover:border-primary/40 hover:text-primary disabled:opacity-50"
                              >
                                {isSwitching ? (
                                  <Loader2
                                    size={11}
                                    className="animate-spin motion-reduce:animate-none"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span>{t('agent.accountsQuota.switchBtn')}</span>
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-line bg-surface-4 px-2.5 py-1.5 text-xs text-ink-3">
                      {loading ? t('common.loading') : '当前使用本机默认环境'}
                    </p>
                  )}

                  <div className="space-y-1.5 border-t border-line-soft pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink-2">
                        {t('agent.accountsQuota.quotaSectionTitle')}
                      </span>
                    </div>

                    {windows.length > 0 ? (
                      <div className="space-y-2">
                        {windows.map((win) => {
                          const remainingMs =
                            typeof win.resetAtMs === 'number' ? win.resetAtMs - nowMs : null;
                          const countdownLabel =
                            remainingMs !== null ? formatQuotaCountdown(remainingMs) : null;

                          return (
                            <div key={win.id} className="space-y-1">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="truncate font-medium text-ink-2">{win.label}</span>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {countdownLabel ? (
                                    <span className="inline-flex items-center gap-0.5 text-xs text-ink-3">
                                      <Clock size={10} aria-hidden="true" />
                                      <span>
                                        {countdownLabel === '已重置'
                                          ? '已重置'
                                          : `${countdownLabel}后重置`}
                                      </span>
                                    </span>
                                  ) : null}
                                  <span
                                    className={`font-mono text-xs font-semibold tabular-nums ${percentTextTone(win)}`}
                                  >
                                    {Math.round(win.usedPercent)}%
                                  </span>
                                </div>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-3">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${progressBarTone(win)}`}
                                  style={{ width: `${Math.min(100, Math.max(0, win.usedPercent))}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-ink-3">
                        {quota?.note || '暂未检测到本地额度记录，使用 CLI 对话后将自动采集更新。'}
                      </p>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default ButlerQuotaQuickPill;
