import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import type { PtyDaemonStatus } from '../lib/ptyDaemon';
import {
  detachAllPtyDaemonSessions,
  ensurePtyDaemon,
  getPtyDaemonStatus,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import PtyDaemonStatusBadge from './PtyDaemonStatusBadge';

export interface PtyDaemonStatusDockProps {
  placement?: 'top' | 'bottom';
  className?: string;
}

export function PtyDaemonStatusDock({
  placement = 'top',
  className = '',
}: PtyDaemonStatusDockProps) {
  const t = useT();
  const desktop = isTauriRuntime();
  const [status, setStatus] = useState<PtyDaemonStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!desktop) return;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    try {
      const next = await getPtyDaemonStatus();
      if (mountedRef.current && reqSeqRef.current === seq) {
        setStatus(next);
      }
    } catch (error) {
      if (mountedRef.current && reqSeqRef.current === seq) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus((prev) =>
          prev
            ? { ...prev, lastError: message }
            : {
                protocolVersion: 1,
                mode: 'stopped',
                running: false,
                reachable: false,
                pid: null,
                port: null,
                startedAtMs: null,
                sessionCount: 0,
                liveSessionCount: 0,
                sessionsSurviveUiExit: false,
                manifestPath: null,
                staleManifestCleaned: false,
                lastError: message,
              },
        );
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setBusy(false);
      }
    }
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    void refreshStatus();
  }, [desktop, refreshStatus]);

  const handleEnsure = useCallback(async () => {
    if (!desktop) return;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    try {
      const next = await ensurePtyDaemon();
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setStatus(next);
      toast.success(t('agent.ptyDaemon.ensuredToast'));
    } catch (error) {
      if (mountedRef.current && reqSeqRef.current === seq) {
        toast.error(error, t('agent.ptyDaemon.title'));
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setBusy(false);
      }
    }
  }, [desktop, t]);

  const handleDetachAll = useCallback(async () => {
    if (!desktop) return;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    try {
      const summary = await detachAllPtyDaemonSessions();
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      toast.success(
        t('agent.ptyDaemon.detachedToast', { count: summary.detachedCount }),
      );
      const next = await getPtyDaemonStatus();
      if (mountedRef.current && reqSeqRef.current === seq) {
        setStatus(next);
      }
    } catch (error) {
      if (mountedRef.current && reqSeqRef.current === seq) {
        toast.error(error, t('agent.ptyDaemon.title'));
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setBusy(false);
      }
    }
  }, [desktop, t]);

  if (!desktop) return null;

  return (
    <PtyDaemonStatusBadge
      status={status}
      busy={busy}
      placement={placement}
      onRefresh={refreshStatus}
      onEnsureDaemon={handleEnsure}
      onDetachAll={handleDetachAll}
      className={className}
    />
  );
}

export default PtyDaemonStatusDock;
