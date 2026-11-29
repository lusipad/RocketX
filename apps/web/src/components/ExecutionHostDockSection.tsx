import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import {
  deleteSshExecutionHost,
  listExecutionHosts,
  probeExecutionHost,
  upsertSshExecutionHost,
  type ExecutionHostProbeResult,
  type ExecutionHostsSnapshot,
  type SshHostUpsertInput,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import ExecutionHostPanel from './ExecutionHostPanel';

export interface ExecutionHostDockSectionProps {
  className?: string;
}

export function ExecutionHostDockSection({
  className = '',
}: ExecutionHostDockSectionProps) {
  const t = useT();
  const desktop = isTauriRuntime();

  const [snapshot, setSnapshot] = useState<ExecutionHostsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [probingHostId, setProbingHostId] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, ExecutionHostProbeResult>>({});
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadHosts = useCallback(async () => {
    if (!desktop) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await listExecutionHosts();
      if (mountedRef.current && reqSeqRef.current === seq) {
        setSnapshot(next);
      }
    } catch (err) {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    void loadHosts();
  }, [desktop, loadHosts]);

  const handleProbeHost = useCallback(
    async (hostId: string) => {
      if (!desktop) return;
      setProbingHostId(hostId);
      setError(null);
      try {
        const result = await probeExecutionHost(hostId);
        if (!mountedRef.current) return;
        setProbeResults((prev) => ({ ...prev, [hostId]: result }));
        if (result.reachable) {
          toast.success(t('agent.executionHost.probeOkToast', { host: hostId }));
        } else {
          toast.error(
            result.error || t('agent.executionHost.probeFailToast', { host: hostId }),
          );
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.executionHost.probeFailToast', { host: hostId }));
      } finally {
        if (mountedRef.current) {
          setProbingHostId(null);
        }
      }
    },
    [desktop, t],
  );

  const handleUpsertSshHost = useCallback(
    async (input: SshHostUpsertInput): Promise<boolean> => {
      if (!desktop) return false;
      const seq = ++reqSeqRef.current;
      setError(null);
      try {
        const next = await upsertSshExecutionHost(input);
        if (mountedRef.current && reqSeqRef.current === seq) {
          setSnapshot(next);
          toast.success(t('agent.executionHost.savedToast'));
        }
        return true;
      } catch (err) {
        if (mountedRef.current && reqSeqRef.current === seq) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
          toast.error(err, t('agent.executionHost.title'));
        }
        return false;
      }
    },
    [desktop, t],
  );

  const handleDeleteSshHost = useCallback(
    async (hostId: string) => {
      if (!desktop) return;
      const seq = ++reqSeqRef.current;
      setError(null);
      try {
        const next = await deleteSshExecutionHost(hostId);
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        setSnapshot(next);
        setProbeResults((prev) => {
          if (!(hostId in prev)) return prev;
          const copy = { ...prev };
          delete copy[hostId];
          return copy;
        });
        toast.success(t('agent.executionHost.deletedToast'));
      } catch (err) {
        if (mountedRef.current && reqSeqRef.current === seq) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
          toast.error(err, t('agent.executionHost.title'));
        }
      }
    },
    [desktop, t],
  );

  if (!desktop) return null;

  return (
    <ExecutionHostPanel
      snapshot={snapshot}
      loading={loading}
      probingHostId={probingHostId}
      probeResults={probeResults}
      error={error}
      onRefresh={loadHosts}
      onProbeHost={handleProbeHost}
      onUpsertSshHost={handleUpsertSshHost}
      onDeleteSshHost={handleDeleteSshHost}
      className={className}
    />
  );
}

export default ExecutionHostDockSection;
