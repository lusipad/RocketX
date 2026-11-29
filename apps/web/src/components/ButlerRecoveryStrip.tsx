import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import {
  buildSleepingSessionResumeSpec,
  pruneExpiredSleepingSessions,
  type ActivePtySessionSummary,
  type SleepingSessionRecord,
} from '../lib/sleepingSessions';
import {
  listActivePtys,
  listSleepingSessions,
  removeSleepingSession,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import SleepingSessionsBar from './SleepingSessionsBar';

export interface ButlerRecoveryResumeSpec {
  id: string;
  label: string;
  command: string;
  args: string[];
}

export interface ButlerRecoveryStripProps {
  workspaceRoot: string;
  attachedTerminalIds?: readonly string[];
  refreshToken?: number;
  onResumeSpec: (spec: ButlerRecoveryResumeSpec) => boolean | void | Promise<boolean | void>;
  onReattachPty: (pty: ActivePtySessionSummary) => void | Promise<void>;
  className?: string;
}

export function ButlerRecoveryStrip({
  workspaceRoot,
  attachedTerminalIds = [],
  refreshToken = 0,
  onResumeSpec,
  onReattachPty,
  className = '',
}: ButlerRecoveryStripProps) {
  const t = useT();
  const [sessions, setSessions] = useState<SleepingSessionRecord[]>([]);
  const [activePtys, setActivePtys] = useState<ActivePtySessionSummary[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const trimmedWorkspace = workspaceRoot.trim();
  const desktopRuntime = isTauriRuntime();

  useEffect(() => {
    if (!desktopRuntime || !trimmedWorkspace) {
      setSessions([]);
      setActivePtys([]);
      return;
    }
    let cancelled = false;
    void Promise.all([
      listSleepingSessions(trimmedWorkspace).catch(() => [] as SleepingSessionRecord[]),
      listActivePtys(trimmedWorkspace).catch(() => [] as ActivePtySessionSummary[]),
    ]).then(([nextSessions, nextPtys]) => {
      if (cancelled) return;
      setSessions(pruneExpiredSleepingSessions(nextSessions));
      setActivePtys(nextPtys);
    });
    return () => {
      cancelled = true;
    };
  }, [desktopRuntime, refreshToken, trimmedWorkspace]);

  const attachedSet = useMemo(() => new Set(attachedTerminalIds), [attachedTerminalIds]);

  const detachedPtys = useMemo(
    () => activePtys.filter((pty) => !attachedSet.has(pty.terminalId)),
    [activePtys, attachedSet],
  );

  const visibleSessions = useMemo(
    () => pruneExpiredSleepingSessions(sessions),
    [sessions],
  );

  const handleResumeSleeping = useCallback(
    async (session: SleepingSessionRecord) => {
      setBusyId(session.id);
      try {
        const resumeSpec = buildSleepingSessionResumeSpec(session);
        const started = await onResumeSpec({
          id: `resume-sleep-${session.id}-${Date.now()}`,
          label: session.title,
          command: resumeSpec.command,
          args: resumeSpec.args,
        });
        if (started === false) {
          toast.error(t('agent.terminal.startFailed'));
          return;
        }
        await removeSleepingSession(session.id).catch(() => undefined);
        setSessions((prev) => prev.filter((item) => item.id !== session.id));
        toast.success(t('agent.sessionSurvival.resumedToast'));
      } catch (error) {
        toast.error(error);
      } finally {
        setBusyId(null);
      }
    },
    [onResumeSpec, t],
  );

  const handleReattachPty = useCallback(
    async (pty: ActivePtySessionSummary) => {
      setBusyId(pty.terminalId);
      try {
        await onReattachPty(pty);
        toast.success(t('agent.sessionSurvival.reattachedToast'));
      } catch (error) {
        toast.error(error);
      } finally {
        setBusyId(null);
      }
    },
    [onReattachPty, t],
  );

  const handleDismissSleeping = useCallback(
    async (session: SleepingSessionRecord) => {
      setBusyId(session.id);
      try {
        await removeSleepingSession(session.id);
        setSessions((prev) => prev.filter((item) => item.id !== session.id));
        toast.info(t('agent.sessionSurvival.dismissedToast'));
      } catch (error) {
        toast.error(error);
      } finally {
        setBusyId(null);
      }
    },
    [t],
  );

  if (!desktopRuntime || !trimmedWorkspace) return null;
  if (visibleSessions.length === 0 && detachedPtys.length === 0) return null;

  return (
    <SleepingSessionsBar
      sessions={visibleSessions}
      activePtys={detachedPtys}
      busyId={busyId}
      onResumeSleeping={handleResumeSleeping}
      onReattachPty={handleReattachPty}
      onDismissSleeping={handleDismissSleeping}
      className={className}
    />
  );
}

export default ButlerRecoveryStrip;
