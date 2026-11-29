import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Gauge,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import {
  computeSoonestBoundaryDelayMs,
  formatQuotaCountdown,
  isQuotaCritical,
  isQuotaWarning,
  normalizeQuotaWindow,
  type AgentAccountProfile,
  type AgentAccountProfilesSnapshot,
  type AgentAccountProvider,
  type AgentProfileUpsertInput,
  type ProviderQuotaSnapshot,
  type QuotaWindow,
} from '../lib/agentQuota';

export interface AgentAccountQuotaPanelProps {
  snapshot: AgentAccountProfilesSnapshot | null;
  quotas: readonly ProviderQuotaSnapshot[];
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void | Promise<void>;
  onSelectProfile?: (provider: AgentAccountProvider, profileId: string) => void | Promise<void>;
  onUpsertProfile?: (input: AgentProfileUpsertInput) => Promise<boolean> | boolean;
  onDeleteProfile?: (provider: AgentAccountProvider, profileId: string) => void | Promise<void>;
}

const PROVIDERS: readonly {
  id: AgentAccountProvider;
  title: string;
  badgeKey: 'agent.accountsQuota.claudePointerBadge' | 'agent.accountsQuota.codexHomeBadge';
  description: string;
}[] = [
  {
    id: 'claude',
    title: 'Claude Code',
    badgeKey: 'agent.accountsQuota.claudePointerBadge',
    description: '通过独立目录与原子指针文件切换账号，已打开的终端自动生效。',
  },
  {
    id: 'codex',
    title: 'Codex CLI',
    badgeKey: 'agent.accountsQuota.codexHomeBadge',
    description: '每个账号拥有隔离的 CODEX_HOME，仅同步非敏感配置，凭据完全隔离。',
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
};

const PROFILE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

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
 * Single boundary-aligned setTimeout clock (zero setInterval).
 * Refreshes `nowMs` before paint whenever reset targets or probe timestamps change,
 * and wakes only when the soonest visible quota window crosses its next boundary.
 */
function useBoundaryCountdownNow(
  resetAtList: readonly (number | null | undefined)[],
  refreshVersion: number,
): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const scheduleKey = useMemo(
    () =>
      resetAtList
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
        .sort((a, b) => a - b)
        .join('|'),
    [resetAtList],
  );
  const syncKey = `${scheduleKey}::${refreshVersion}`;
  const prevSyncKeyRef = useRef(syncKey);

  useLayoutEffect(() => {
    if (prevSyncKeyRef.current === syncKey) return;
    prevSyncKeyRef.current = syncKey;
    setNowMs(Date.now());
  }, [syncKey]);

  useEffect(() => {
    if (!scheduleKey) return undefined;
    const timestamps = scheduleKey.split('|').map((item) => Number(item));
    const delayMs = computeSoonestBoundaryDelayMs(Date.now(), timestamps);
    if (delayMs === null) return undefined;
    const timer = window.setTimeout(() => {
      setNowMs(Date.now());
    }, delayMs + 15);
    return () => window.clearTimeout(timer);
  }, [nowMs, scheduleKey]);

  return nowMs;
}

function progressBarColorClass(window: QuotaWindow): string {
  if (isQuotaCritical(window)) return 'bg-danger';
  if (isQuotaWarning(window)) return 'bg-warning';
  return 'bg-primary';
}

function percentTextColorClass(window: QuotaWindow): string {
  if (isQuotaCritical(window)) return 'text-danger';
  if (isQuotaWarning(window)) return 'text-warning';
  return 'text-ink-2';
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
      text: '数据待刷新',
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

export function AgentAccountQuotaPanel({
  snapshot,
  quotas,
  loading = false,
  error = null,
  onRefresh,
  onSelectProfile,
  onUpsertProfile,
  onDeleteProfile,
}: AgentAccountQuotaPanelProps) {
  const t = useT();
  const [addingProvider, setAddingProvider] = useState<AgentAccountProvider | null>(null);
  const [labelInput, setLabelInput] = useState('');
  const [idInput, setIdInput] = useState('');
  const [hintInput, setHintInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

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
  const nowMs = useBoundaryCountdownNow(allResetTimes, latestFetchedAt);

  const quotasByProvider = useMemo(() => {
    const map: Partial<Record<AgentAccountProvider, ProviderQuotaSnapshot>> = {};
    for (const item of quotas) {
      map[item.provider] = item;
    }
    return map;
  }, [quotas]);

  const openAddForm = (provider: AgentAccountProvider) => {
    setAddingProvider(provider);
    setLabelInput('');
    setIdInput('');
    setHintInput('');
    setFormError(null);
    setConfirmDeleteKey(null);
  };

  const closeAddForm = () => {
    setAddingProvider(null);
    setFormError(null);
  };

  const handleRefresh = async () => {
    if (!onRefresh || busyKey) return;
    setBusyKey('refresh');
    try {
      await onRefresh();
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelect = async (provider: AgentAccountProvider, profileId: string) => {
    if (!onSelectProfile || busyKey) return;
    setBusyKey(`select:${provider}:${profileId}`);
    setFormError(null);
    try {
      await onSelectProfile(provider, profileId);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (provider: AgentAccountProvider, profileId: string) => {
    if (!onDeleteProfile || busyKey) return;
    const key = `delete:${provider}:${profileId}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    setBusyKey(key);
    setConfirmDeleteKey(null);
    setFormError(null);
    try {
      await onDeleteProfile(provider, profileId);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitProfile = async (provider: AgentAccountProvider) => {
    if (!onUpsertProfile || busyKey) return;
    const trimmedLabel = labelInput.trim();
    const trimmedId = idInput.trim();
    const trimmedHint = hintInput.trim();

    if (!trimmedLabel) {
      setFormError('请填写账号名称，例如「工作账号」或「个人账号」。');
      return;
    }
    if (trimmedId && !PROFILE_ID_PATTERN.test(trimmedId)) {
      setFormError('账号标识仅支持英文字母、数字、连字符和下划线，且需以字母或数字开头。');
      return;
    }
    if (trimmedId.toLowerCase() === 'selected-host') {
      setFormError('账号标识不能使用保留名 selected-host。');
      return;
    }

    setBusyKey(`upsert:${provider}`);
    setFormError(null);
    try {
      const saved = await onUpsertProfile({
        provider,
        id: trimmedId || undefined,
        label: trimmedLabel,
        accountHint: trimmedHint || undefined,
        selectAfterSave: true,
      });
      if (saved) {
        setAddingProvider(null);
        setLabelInput('');
        setIdInput('');
        setHintInput('');
      }
    } finally {
      setBusyKey(null);
    }
  };

  const activeIdFor = (provider: AgentAccountProvider): string | null =>
    provider === 'claude'
      ? (snapshot?.activeClaudeProfileId ?? null)
      : (snapshot?.activeCodexProfileId ?? null);

  const profilesFor = (provider: AgentAccountProvider): AgentAccountProfile[] =>
    (snapshot?.profiles ?? []).filter((item) => item.provider === provider);

  return (
    <section className="rcx-machined-card space-y-4 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
            <Gauge size={15} className="text-primary" aria-hidden="true" />
            <span>{t('agent.accountsQuota.title')}</span>
          </h3>
          <p className="mt-0.5 text-xs text-ink-3">
            {t('agent.accountsQuota.subtitle')}
          </p>
        </div>

        <button
          type="button"
          disabled={loading || busyKey !== null || !onRefresh}
          onClick={() => void handleRefresh()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
        >
          <RefreshCw
            size={12}
            className={loading || busyKey === 'refresh' ? 'animate-spin' : undefined}
            aria-hidden="true"
          />
          <span>{t('agent.accountsQuota.refreshBtn')}</span>
        </button>
      </div>

      {error || formError ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{formError || error}</span>
        </div>
      ) : null}

      <div className="grid gap-3 md:grid-cols-2">
        {PROVIDERS.map((providerMeta) => {
          const provider = providerMeta.id;
          const profiles = profilesFor(provider);
          const activeId = activeIdFor(provider);
          const quota = quotasByProvider[provider];
          const windows = quota ? sortQuotaWindows(quota.windows) : [];
          const statusBadge = quota ? quotaStatusBadge(quota) : null;
          const isAdding = addingProvider === provider;

          return (
            <div
              key={provider}
              className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface-2 p-3.5"
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-ink">{providerMeta.title}</span>
                      <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                        {provider === 'claude' ? (
                          <Terminal size={10} aria-hidden="true" />
                        ) : (
                          <ShieldCheck size={10} aria-hidden="true" />
                        )}
                        <span>{t(providerMeta.badgeKey)}</span>
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-ink-3">{providerMeta.description}</p>
                  </div>

                  <button
                    type="button"
                    disabled={loading || !onUpsertProfile}
                    onClick={() => (isAdding ? closeAddForm() : openAddForm(provider))}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
                  >
                    {isAdding ? <X size={12} /> : <Plus size={12} />}
                    <span>{isAdding ? t('common.cancel') : t('agent.accountsQuota.addProfileBtn')}</span>
                  </button>
                </div>

                {provider === 'claude' && snapshot?.claudePointerTarget ? (
                  <div className="rounded-lg border border-line-soft bg-surface-4 px-2.5 py-1.5 text-xs text-ink-3">
                    <span className="font-medium text-ink-2">指针目标：</span>
                    <span className="break-all font-mono">{snapshot.claudePointerTarget}</span>
                  </div>
                ) : null}

                {isAdding ? (
                  <div className="space-y-2 rounded-xl border border-line bg-surface-4 p-3">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-ink-2">
                        账号名称
                      </label>
                      <input
                        type="text"
                        value={labelInput}
                        onChange={(e) => setLabelInput(e.target.value)}
                        placeholder={provider === 'claude' ? '例如：工作 Max 账号' : '例如：团队 Codex 账号'}
                        className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-ink-2">
                          目录标识（可选）
                        </label>
                        <input
                          type="text"
                          value={idInput}
                          onChange={(e) => setIdInput(e.target.value)}
                          placeholder="如 work-pro"
                          spellCheck={false}
                          className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-ink-2">
                          备注说明（可选）
                        </label>
                        <input
                          type="text"
                          value={hintInput}
                          onChange={(e) => setHintInput(e.target.value)}
                          placeholder="邮箱或套餐，不填密钥"
                          className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={closeAddForm}
                        className="inline-flex h-7 items-center rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:text-ink"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleSubmitProfile(provider)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                      >
                        {busyKey === `upsert:${provider}` ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Check size={12} />
                        )}
                        <span>{t('agent.accountsQuota.saveAndSwitchBtn')}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  {profiles.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-line bg-surface-4 px-3 py-2.5 text-xs text-ink-3">
                      尚未创建隔离账号，当前使用本机默认环境。点击「新增账号」即可一键隔离并热切换。
                    </div>
                  ) : (
                    profiles.map((profile) => {
                      const isActive = activeId === profile.id;
                      const deleteKey = `delete:${provider}:${profile.id}`;
                      const selectKey = `select:${provider}:${profile.id}`;
                      const isConfirmingDelete = confirmDeleteKey === deleteKey;

                      return (
                        <div
                          key={profile.id}
                          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition ${
                            isActive
                              ? 'border-primary/40 bg-surface-4 shadow-raise'
                              : 'border-line-soft bg-surface-4/70 hover:border-line'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-ink">
                                {profile.label}
                              </span>
                              {isActive ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-success/15 px-2 py-0.5 text-2xs font-medium text-success">
                                  <Check size={10} aria-hidden="true" />
                                  <span>{t('agent.accountsQuota.activeBadge')}</span>
                                </span>
                              ) : null}
                              <span className="inline-flex items-center rounded-full border border-line bg-surface-2 px-1.5 py-0.5 text-2xs text-ink-3">
                                {profile.hasAuthState ? '已登录' : '待登录'}
                              </span>
                            </div>
                            <div className="mt-0.5 truncate text-xs text-ink-3">
                              <span className="font-mono">{profile.id}</span>
                              {profile.accountHint ? ` · ${profile.accountHint}` : ''}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {!isActive ? (
                              <button
                                type="button"
                                disabled={busyKey !== null || !onSelectProfile}
                                onClick={() => void handleSelect(provider, profile.id)}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2 text-xs font-medium text-ink-2 transition hover:border-primary/40 hover:text-primary disabled:opacity-50"
                              >
                                {busyKey === selectKey ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : null}
                                <span>{t('agent.accountsQuota.switchBtn')}</span>
                              </button>
                            ) : null}

                            {onDeleteProfile ? (
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => void handleDelete(provider, profile.id)}
                                aria-label={`${t('common.delete')} ${profile.label}`}
                                className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs transition disabled:opacity-50 ${
                                  isConfirmingDelete
                                    ? 'border-danger/40 bg-danger/10 font-medium text-danger'
                                    : 'border-transparent text-ink-3 hover:border-line hover:bg-surface-2 hover:text-danger'
                                }`}
                              >
                                {busyKey === deleteKey ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Trash2 size={12} />
                                )}
                                {isConfirmingDelete ? <span>{t('agent.accountsQuota.confirmDeleteBtn')}</span> : null}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="space-y-2 border-t border-line-soft pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink-2">{t('agent.accountsQuota.quotaSectionTitle')}</span>
                  {statusBadge ? (
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${statusBadge.tone}`}
                    >
                      {statusBadge.text}
                    </span>
                  ) : null}
                </div>

                {windows.length > 0 ? (
                  <div className="space-y-2.5">
                    {windows.map((window) => {
                      const remainingMs =
                        typeof window.resetAtMs === 'number' ? window.resetAtMs - nowMs : null;
                      const countdownLabel =
                        remainingMs !== null ? formatQuotaCountdown(remainingMs) : null;

                      return (
                        <div key={window.id} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-ink-2">{window.label}</span>
                            <div className="flex items-center gap-2">
                              {countdownLabel ? (
                                <span className="inline-flex items-center gap-1 text-xs text-ink-3">
                                  <Clock size={11} aria-hidden="true" />
                                  <span>
                                    {countdownLabel === '已重置'
                                      ? '窗口已重置'
                                      : `${countdownLabel}后重置`}
                                  </span>
                                </span>
                              ) : null}
                              <span
                                className={`font-mono text-xs font-semibold ${percentTextColorClass(window)}`}
                              >
                                {Math.round(window.usedPercent)}%
                              </span>
                            </div>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-3">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${progressBarColorClass(window)}`}
                              style={{ width: `${Math.min(100, Math.max(0, window.usedPercent))}%` }}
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
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default AgentAccountQuotaPanel;
