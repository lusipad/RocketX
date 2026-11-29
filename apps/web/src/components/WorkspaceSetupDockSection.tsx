import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { isTauri } from '../lib/http';
import type {
  SetupScriptPhase,
  WorkspaceSetupInspection,
  WorkspaceSetupRunResult,
} from '../lib/workspaceSetup';
import {
  inspectWorkspaceSetup,
  runWorkspaceSetup,
  setWorkspaceSetupTrust,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import WorkspaceSetupCard from './WorkspaceSetupCard';

export interface WorkspaceSetupDockSectionProps {
  workspaceRoot: string;
  className?: string;
}

export default function WorkspaceSetupDockSection({
  workspaceRoot,
  className = '',
}: WorkspaceSetupDockSectionProps) {
  const t = useT();
  const trimmedRoot = workspaceRoot.trim();

  const [inspection, setInspection] = useState<WorkspaceSetupInspection | null>(null);
  const [loading, setLoading] = useState(false);
  const [runningPhase, setRunningPhase] = useState<SetupScriptPhase | null>(null);
  const [lastRun, setLastRun] = useState<WorkspaceSetupRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const workspaceEpochRef = useRef(0);
  const reqSeqRef = useRef(0);

  const loadInspection = useCallback(async (options?: { preserveError?: boolean }) => {
    if (!isTauri || !trimmedRoot) return;
    const epoch = workspaceEpochRef.current;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    if (!options?.preserveError) {
      setError(null);
    }
    try {
      const next = await inspectWorkspaceSetup(trimmedRoot);
      if (workspaceEpochRef.current === epoch && reqSeqRef.current === seq) {
        setInspection(next);
      }
    } catch (err) {
      if (workspaceEpochRef.current === epoch && reqSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (workspaceEpochRef.current === epoch && reqSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [trimmedRoot]);

  useEffect(() => {
    workspaceEpochRef.current += 1;
    reqSeqRef.current += 1;
    setLastRun(null);
    setError(null);
    setRunningPhase(null);
    if (!isTauri || !trimmedRoot) {
      setInspection(null);
      setLoading(false);
      return;
    }
    void loadInspection();
  }, [loadInspection, trimmedRoot]);

  const handleTrustToggle = useCallback(
    async (scriptSha256: string, trusted: boolean) => {
      if (!isTauri || !trimmedRoot) return;
      const epoch = workspaceEpochRef.current;
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await setWorkspaceSetupTrust(trimmedRoot, scriptSha256, trusted);
        if (workspaceEpochRef.current !== epoch || reqSeqRef.current !== seq) return;
        setInspection(next);
        toast.success(
          t(trusted ? 'agent.workspaceSetup.trustSavedToast' : 'agent.workspaceSetup.trustRevokedToast'),
        );
      } catch (err) {
        if (workspaceEpochRef.current !== epoch || reqSeqRef.current !== seq) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.workspaceSetup.title'));
      } finally {
        if (workspaceEpochRef.current === epoch && reqSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [t, trimmedRoot],
  );

  const handleRunPhase = useCallback(
    async (phase: SetupScriptPhase) => {
      if (!isTauri || !trimmedRoot) return;
      const epoch = workspaceEpochRef.current;
      setRunningPhase(phase);
      setError(null);
      try {
        const result = await runWorkspaceSetup(trimmedRoot, phase);
        if (workspaceEpochRef.current !== epoch) return;
        setLastRun(result);
        if (result.success) {
          toast.success(t('agent.workspaceSetup.runSucceededToast'));
        } else {
          toast.error(t('agent.workspaceSetup.runFailedToast'));
        }
      } catch (err) {
        if (workspaceEpochRef.current !== epoch) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        toast.error(err, t('agent.workspaceSetup.runFailedToast'));
        void loadInspection({ preserveError: true });
      } finally {
        if (workspaceEpochRef.current === epoch) {
          setRunningPhase(null);
        }
      }
    },
    [loadInspection, t, trimmedRoot],
  );

  if (!isTauri || !trimmedRoot) return null;

  return (
    <WorkspaceSetupCard
      inspection={inspection}
      loading={loading}
      runningPhase={runningPhase}
      lastRun={lastRun}
      error={error}
      onRefresh={() => loadInspection()}
      onTrustToggle={handleTrustToggle}
      onRunPhase={handleRunPhase}
      className={className}
    />
  );
}
