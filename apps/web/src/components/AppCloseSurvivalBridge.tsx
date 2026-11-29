import { useEffect, useRef } from 'react';
import { getLocale, t } from '../i18n';
import { isTauriRuntime } from '../lib/http';
import {
  doesDaemonSurviveUiExit,
  shouldWarnBeforeExitWithDaemon,
  type PtyDaemonStatus,
} from '../lib/ptyDaemon';
import {
  shouldGuardAppExit,
  type ActivePtySessionSummary,
  type SleepingSessionProvider,
  type SleepingSessionUpsertInput,
} from '../lib/sleepingSessions';
import {
  confirmDesktopAppExit,
  detachAllPtyDaemonSessions,
  getPtyDaemonStatus,
  listActivePtys,
  upsertSleepingSession,
} from '../platform/desktopCommands';
import { listenDesktopAppExitRequested } from '../platform/desktopEvents';
import { useAcpAgents } from '../stores/acpAgents';
import { useCodexWorkspace } from '../stores/codexWorkspace';

const CLOSE_IPC_TIMEOUT_MS = 2_500;
const DAEMON_IPC_TIMEOUT_MS = 1_500;
const RECENT_CLOSE_PARK_WINDOW_MS = 5_000;

export function isDaemonBackedPtyId(terminalId: string): boolean {
  return terminalId.trim().startsWith('daemon-pty-');
}

type CliPtyProvider = Exclude<SleepingSessionProvider, 'shell'>;

function extractCommandBasename(command?: string | null): string {
  if (!command) return '';
  return command.trim().split(/[\\/]/).pop()?.toLowerCase() ?? '';
}

export function detectCliPtyProvider(command?: string | null): CliPtyProvider | null {
  const base = extractCommandBasename(command);
  if (base === 'claude' || base === 'claude.exe' || base === 'claude.cmd') return 'claude';
  if (base === 'codex' || base === 'codex.exe' || base === 'codex.cmd') return 'codex';
  if (base === 'pi' || base === 'pi.exe' || base === 'pi.cmd') return 'pi';
  return null;
}

function cliProviderDisplayName(provider: CliPtyProvider): string {
  switch (provider) {
    case 'claude':
      return 'Claude';
    case 'codex':
      return 'Codex';
    case 'pi':
      return 'Pi';
  }
}

function buildAutoParkRecordId(terminalId: string): string {
  const safeSuffix = terminalId
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_');
  return `app-exit-${safeSuffix || 'pty'}`.slice(0, 128);
}

export function buildAppExitParkInput(
  pty: ActivePtySessionSummary,
): SleepingSessionUpsertInput | null {
  if (pty.exited) return null;
  const provider = detectCliPtyProvider(pty.command);
  if (!provider) return null;
  const workspaceRoot = pty.workspaceRoot.trim();
  if (!workspaceRoot) return null;
  const bareCommand = extractCommandBasename(pty.command) || provider;
  const terminalId = pty.terminalId.trim();
  const title = terminalId
    ? `${cliProviderDisplayName(provider)} (${terminalId})`
    : cliProviderDisplayName(provider);
  return {
    id: buildAutoParkRecordId(pty.terminalId),
    workspaceRoot,
    provider,
    nativeSessionId: null,
    title: title.slice(0, 160),
    command: bareCommand,
    args: [],
    cwd: pty.cwd.trim() || workspaceRoot,
    reason: 'app_exit',
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs);
  });
  return Promise.race([
    promise.finally(() => {
      if (timer !== null) clearTimeout(timer);
    }),
    timeoutPromise,
  ]);
}

async function autoParkLiveCliPtys(livePtys: readonly ActivePtySessionSummary[]): Promise<number> {
  const inputs = livePtys
    .map(buildAppExitParkInput)
    .filter((item): item is SleepingSessionUpsertInput => item !== null);
  if (inputs.length === 0) return 0;

  const settled = await withTimeout(
    Promise.allSettled(inputs.map((input) => upsertSleepingSession(input))),
    CLOSE_IPC_TIMEOUT_MS,
    [] as PromiseSettledResult<unknown>[],
  );
  return settled.filter((result) => result.status === 'fulfilled').length;
}

function buildExitConfirmMessage(activePtyCount: number, activeAgentCount: number): string {
  const isEnglish = getLocale() === 'en-US';
  const parts: string[] = [];
  if (activePtyCount > 0) {
    parts.push(t('agent.sessionSurvival.livePtyCount', { count: activePtyCount }));
  }
  if (activeAgentCount > 0) {
    parts.push(
      isEnglish
        ? `${activeAgentCount} running agent task${activeAgentCount === 1 ? '' : 's'}`
        : `${activeAgentCount} 个运行中的智能体任务`,
    );
  }
  const summary = parts.join(isEnglish ? ' and ' : '、');
  if (isEnglish) {
    return `${summary} still active. Running CLI terminals have been parked so you can resume them next time. Exit RocketX anyway?`;
  }
  return `当前仍有${summary}正在运行。运行中的 CLI 终端已自动保存，下次打开可一键恢复。确定要退出吗？`;
}

function confirmExitSafely(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
    return true;
  }
  try {
    return window.confirm(message);
  } catch {
    return true;
  }
}

/**
 * Headless lifecycle bridge mounted once inside ButlerPage:
 * - Tracks active Codex & ACP agent runs via fine-grained primitive Zustand selectors.
 * - On real Tauri desktop exit (`butler-app-exit-requested`), inspects live PTYs via
 *   `listActivePtys()` and checks `getPtyDaemonStatus()` (bounded 1.5s timeout).
 * - When a detached sidecar daemon is active (`doesDaemonSurviveUiExit(daemonStatus)`),
 *   detaches surviving daemon PTYs via `detachAllPtyDaemonSessions()` (bounded 1.5s timeout)
 *   without killing them, and only prompts when `shouldWarnBeforeExitWithDaemon(...)` is
 *   still true (e.g., running in-process agents or embedded PTYs).
 * - Preserves `beforeunload` best-effort auto-parking and non-Tauri test-shim safety.
 */
export default function AppCloseSurvivalBridge() {
  const codexRunningCount = useCodexWorkspace((state) => {
    let count = 0;
    const threadStates = state.threadStates ?? {};
    const activeThreadState = state.activeThreadId ? threadStates[state.activeThreadId] : undefined;
    for (const threadState of Object.values(threadStates)) {
      if (threadState?.status === 'running') {
        count += 1;
      }
    }
    if (state.status === 'running' && activeThreadState?.status !== 'running') {
      count += 1;
    }
    return count;
  });

  const acpRunningCount = useAcpAgents((state) => {
    let count = 0;
    for (const session of Object.values(state.sessions ?? {})) {
      if (session?.status === 'running') {
        count += 1;
      }
    }
    return count;
  });

  const activeAgentCountRef = useRef(0);
  activeAgentCountRef.current = codexRunningCount + acpRunningCount;

  const handlingCloseRef = useRef(false);
  const lastCloseParkedAtRef = useRef(0);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const inspectLivePtys = async (): Promise<ActivePtySessionSummary[]> => {
      const allPtys = await withTimeout(
        listActivePtys().catch(() => [] as ActivePtySessionSummary[]),
        CLOSE_IPC_TIMEOUT_MS,
        [] as ActivePtySessionSummary[],
      );
      return allPtys.filter((pty) => !pty.exited);
    };

    const inspectPtyDaemonStatus = async (): Promise<PtyDaemonStatus | null> =>
      withTimeout(
        getPtyDaemonStatus().catch(() => null),
        DAEMON_IPC_TIMEOUT_MS,
        null,
      );

    const detachDaemonSessionsSafely = async (): Promise<void> => {
      await withTimeout(
        detachAllPtyDaemonSessions().catch(() => null),
        DAEMON_IPC_TIMEOUT_MS,
        null,
      );
    };

    const handleDesktopAppExitRequested = async (): Promise<void> => {
      if (handlingCloseRef.current) return;
      handlingCloseRef.current = true;
      try {
        const [livePtys, daemonStatus] = await Promise.all([
          inspectLivePtys(),
          inspectPtyDaemonStatus(),
        ]);
        const daemonSurvives = doesDaemonSurviveUiExit(daemonStatus);
        const embeddedLivePtys = daemonSurvives
          ? livePtys.filter((pty) => !isDaemonBackedPtyId(pty.terminalId))
          : livePtys;
        const activeAgentCount = activeAgentCountRef.current;
        const shouldWarn = shouldWarnBeforeExitWithDaemon(
          daemonStatus,
          embeddedLivePtys.length,
          activeAgentCount,
        );

        if (!shouldWarn) {
          if (daemonSurvives) {
            await detachDaemonSessionsSafely();
          }
          await confirmDesktopAppExit().catch(() => undefined);
          return;
        }

        await autoParkLiveCliPtys(embeddedLivePtys);
        lastCloseParkedAtRef.current = Date.now();

        const warnPtyCount = daemonSurvives
          ? embeddedLivePtys.length
          : Math.max(
              embeddedLivePtys.length,
              daemonStatus?.running ? Math.max(0, Math.floor(daemonStatus.liveSessionCount || 0)) : 0,
            );
        const confirmed = confirmExitSafely(
          buildExitConfirmMessage(warnPtyCount, activeAgentCount),
        );
        if (confirmed) {
          if (daemonSurvives) {
            await detachDaemonSessionsSafely();
          }
          await confirmDesktopAppExit().catch(() => undefined);
        }
      } finally {
        handlingCloseRef.current = false;
      }
    };

    void listenDesktopAppExitRequested(handleDesktopAppExitRequested)
      .then((release) => {
        if (disposed) {
          release();
        } else {
          unlisten = release;
        }
      })
      .catch(() => undefined);

    const onBeforeUnload = () => {
      if (Date.now() - lastCloseParkedAtRef.current < RECENT_CLOSE_PARK_WINDOW_MS) {
        return;
      }
      // Best-effort async auto-park without blocking browser tabs or Playwright teardown.
      void inspectLivePtys()
        .then(async (livePtys) => {
          if (!shouldGuardAppExit(livePtys.length, activeAgentCountRef.current)) return;
          lastCloseParkedAtRef.current = Date.now();
          await autoParkLiveCliPtys(livePtys);
        })
        .catch(() => undefined);
    };

    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  return null;
}
