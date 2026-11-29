import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ShieldCheck, Terminal } from 'lucide-react';
import { useT } from '../i18n';
import {
  summarizeHookInstallHealth,
  type AgentHooksInstallStatus,
  type ManagedHookProvider,
  type ManagedHookProviderTarget,
} from '../lib/agentHookInstall';
import {
  isRetryAfterActive,
  type AgentAccountProvider,
  type AgentProfileUpsertInput,
} from '../lib/agentQuota';
import { isTauri } from '../lib/http';
import {
  deleteAgentAccountProfile,
  getAgentHooksStatus,
  installAgentHooks,
  listAgentAccountProfiles,
  pretrustWorkspace,
  probeAgentQuotas,
  selectAgentAccountProfile,
  uninstallAgentHooks,
  upsertAgentAccountProfile,
} from '../platform/desktopCommands';
import { useAgentQuota } from '../stores/agentQuota';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import AgentAccountQuotaPanel from './AgentAccountQuotaPanel';
import AgentHooksSetupModal from './AgentHooksSetupModal';

function healthBadgeTone(level: ReturnType<typeof summarizeHookInstallHealth>['level']): string {
  switch (level) {
    case 'ready':
      return 'border-success/25 bg-success/10 text-success';
    case 'partial':
      return 'border-warning/25 bg-warning/10 text-warning';
    case 'error':
      return 'border-danger/25 bg-danger/10 text-danger';
    default:
      return 'border-line bg-fill-2 text-ink-3';
  }
}

export default function AgentHooksAndQuotaSection() {
  const t = useT();
  const workspaceRoot = useCodexWorkspace((s) => s.workspaceRoot);

  const snapshot = useAgentQuota((s) => s.snapshot);
  const quotas = useAgentQuota((s) => s.quotas);
  const loading = useAgentQuota((s) => s.loading);
  const error = useAgentQuota((s) => s.error);
  const setSnapshot = useAgentQuota((s) => s.setSnapshot);
  const setQuotas = useAgentQuota((s) => s.setQuotas);
  const setLoading = useAgentQuota((s) => s.setLoading);
  const setError = useAgentQuota((s) => s.setError);
  const setRetryAfter = useAgentQuota((s) => s.setRetryAfter);

  const [hooksStatus, setHooksStatus] = useState<AgentHooksInstallStatus | null>(null);
  const [hooksBusy, setHooksBusy] = useState(false);
  const [hooksModalOpen, setHooksModalOpen] = useState(false);
  const hooksReqSeqRef = useRef(0);

  const resolvedWorkspace = workspaceRoot?.trim() || null;
  const hookHealth = useMemo(() => summarizeHookInstallHealth(hooksStatus), [hooksStatus]);

  const hookBadgeText = useMemo(() => {
    switch (hookHealth.level) {
      case 'ready':
        return t('agent.hooksSetup.statusReady');
      case 'partial':
        return t('agent.hooksSetup.statusPartial');
      case 'error':
        return t('agent.hooksSetup.statusError');
      default:
        return t('agent.hooksSetup.statusNone');
    }
  }, [hookHealth.level, t]);

  const refreshHooksStatus = useCallback(async () => {
    if (!isTauri) return;
    const seq = ++hooksReqSeqRef.current;
    setHooksBusy(true);
    try {
      const status = await getAgentHooksStatus(resolvedWorkspace);
      if (hooksReqSeqRef.current === seq) {
        setHooksStatus(status);
      }
    } catch (err) {
      if (hooksReqSeqRef.current === seq) {
        toast.error(err, t('agent.hooksSetup.title'));
      }
    } finally {
      if (hooksReqSeqRef.current === seq) {
        setHooksBusy(false);
      }
    }
  }, [resolvedWorkspace, t]);

  const refreshAccountsAndQuotas = useCallback(async (forceQuota = false) => {
    if (!isTauri) return;
    setLoading(true);
    setError(null);
    try {
      const profiles = await listAgentAccountProfiles();
      setSnapshot(profiles);
      if (forceQuota || !isRetryAfterActive(useAgentQuota.getState().retryAfterUntil)) {
        const nextQuotas = await probeAgentQuotas(null);
        setQuotas(nextQuotas);
        const maxRetryMs = nextQuotas.reduce<number>(
          (acc, item) => Math.max(acc, item.retryAfterMs ?? 0),
          0,
        );
        setRetryAfter(maxRetryMs > 0 ? Date.now() + maxRetryMs : null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [setError, setLoading, setQuotas, setRetryAfter, setSnapshot]);

  useEffect(() => {
    if (!isTauri) return;
    void refreshAccountsAndQuotas(false);
  }, [refreshAccountsAndQuotas]);

  useEffect(() => {
    if (!isTauri) return;
    void refreshHooksStatus();
  }, [refreshHooksStatus]);

  const handleSelectProfile = useCallback(
    async (provider: AgentAccountProvider, profileId: string) => {
      if (!isTauri) return;
      setError(null);
      try {
        const next = await selectAgentAccountProfile(provider, profileId);
        setSnapshot(next);
        const nextQuotas = await probeAgentQuotas(provider);
        if (nextQuotas.length > 0) {
          const merged = [
            ...useAgentQuota.getState().quotas.filter((q) => q.provider !== provider),
            ...nextQuotas,
          ];
          setQuotas(merged);
        }
        toast.success(t('agent.accountsQuota.profileSwitchedToast'));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.accountsQuota.title'));
      }
    },
    [setError, setQuotas, setSnapshot, t],
  );

  const handleUpsertProfile = useCallback(
    async (input: AgentProfileUpsertInput): Promise<boolean> => {
      if (!isTauri) return false;
      setError(null);
      try {
        const next = await upsertAgentAccountProfile(input);
        setSnapshot(next);
        try {
          const nextQuotas = await probeAgentQuotas(null);
          setQuotas(nextQuotas);
        } catch {
          // Profile already saved; keep existing quota display if follow-up probe fails.
        }
        toast.success(t('agent.accountsQuota.profileSavedToast'));
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.accountsQuota.title'));
        return false;
      }
    },
    [setError, setQuotas, setSnapshot, t],
  );

  const handleDeleteProfile = useCallback(
    async (provider: AgentAccountProvider, profileId: string) => {
      if (!isTauri) return;
      setError(null);
      try {
        const next = await deleteAgentAccountProfile(provider, profileId);
        setSnapshot(next);
        const nextQuotas = await probeAgentQuotas(null);
        setQuotas(nextQuotas);
        toast.success(t('agent.accountsQuota.profileDeletedToast'));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.accountsQuota.title'));
      }
    },
    [setError, setQuotas, setSnapshot, t],
  );

  const handleInstallHooks = useCallback(
    async (provider: ManagedHookProviderTarget) => {
      if (!isTauri) return;
      setHooksBusy(true);
      try {
        const next = await installAgentHooks(provider, resolvedWorkspace);
        setHooksStatus(next);
        toast.success(t('agent.hooksSetup.installedToast'));
      } catch (err) {
        toast.error(err, t('agent.hooksSetup.title'));
      } finally {
        setHooksBusy(false);
      }
    },
    [resolvedWorkspace, t],
  );

  const handleUninstallHooks = useCallback(
    async (provider: ManagedHookProviderTarget) => {
      if (!isTauri) return;
      setHooksBusy(true);
      try {
        await uninstallAgentHooks(provider);
        const refreshed = await getAgentHooksStatus(resolvedWorkspace);
        setHooksStatus(refreshed);
        toast.success(t('agent.hooksSetup.uninstalledToast'));
      } catch (err) {
        toast.error(err, t('agent.hooksSetup.title'));
      } finally {
        setHooksBusy(false);
      }
    },
    [resolvedWorkspace, t],
  );

  const handlePretrustWorkspace = useCallback(
    async (providers: ManagedHookProvider[]) => {
      if (!isTauri || !resolvedWorkspace) return;
      setHooksBusy(true);
      try {
        const result = await pretrustWorkspace(resolvedWorkspace, providers);
        const refreshed = await getAgentHooksStatus(resolvedWorkspace);
        setHooksStatus(refreshed);
        if (result.allSucceeded) {
          toast.success(t('agent.hooksSetup.pretrustedToast'));
        } else {
          const firstErr = result.results.find((item) => item.error)?.error;
          toast.error(firstErr || t('agent.hooksSetup.title'));
        }
      } catch (err) {
        toast.error(err, t('agent.hooksSetup.title'));
      } finally {
        setHooksBusy(false);
      }
    },
    [resolvedWorkspace, t],
  );

  if (!isTauri) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-ink">{t('agent.accountsQuota.sectionHeading')}</h2>

      <div className="rcx-machined-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-2 text-primary">
            <Terminal size={16} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">{t('agent.hooksSetup.title')}</h3>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${healthBadgeTone(hookHealth.level)}`}
              >
                {hookBadgeText}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-ink-3">{hookHealth.headline}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setHooksModalOpen(true);
            void refreshHooksStatus();
          }}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary-light px-3 text-xs font-medium text-primary transition hover:bg-primary hover:text-white"
        >
          <ShieldCheck size={14} aria-hidden="true" />
          <span>{t('agent.hooksSetup.manageBtn')}</span>
        </button>
      </div>

      <AgentAccountQuotaPanel
        snapshot={snapshot}
        quotas={quotas}
        loading={loading}
        error={error}
        onRefresh={() => refreshAccountsAndQuotas(true)}
        onSelectProfile={handleSelectProfile}
        onUpsertProfile={handleUpsertProfile}
        onDeleteProfile={handleDeleteProfile}
      />

      <AgentHooksSetupModal
        open={hooksModalOpen}
        onClose={() => setHooksModalOpen(false)}
        workspaceRoot={resolvedWorkspace}
        status={hooksStatus}
        busy={hooksBusy}
        onRefresh={refreshHooksStatus}
        onInstall={handleInstallHooks}
        onUninstall={handleUninstallHooks}
        onPretrust={handlePretrustWorkspace}
      />
    </section>
  );
}
