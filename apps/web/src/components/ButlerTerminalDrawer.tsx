import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import {
  ArrowUpLeft,
  Check,
  Columns2,
  Copy,
  Eraser,
  MessageSquareQuote,
  Moon,
  PanelBottom,
  Plus,
  RotateCw,
  Square,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import {
  isSafeNativeSessionId,
  type ActivePtySessionSummary,
  type SleepingSessionProvider,
} from '../lib/sleepingSessions';
import {
  killButlerPty,
  pretrustWorkspace,
  resizeButlerPty,
  snapshotButlerPty,
  startButlerPty,
  upsertSleepingSession,
  writeButlerPty,
} from '../platform/desktopCommands';
import { listenButlerPtyExit, listenButlerPtyOutput } from '../platform/desktopEvents';
import { toast } from '../stores/toast';
import ButlerRecoveryStrip from './ButlerRecoveryStrip';
import PtyDaemonStatusDock from './PtyDaemonStatusDock';

export interface PtyCommandSpec {
  id: string;
  label: string;
  command: string;
  args?: string[];
}

export interface ButlerTerminalTabSnapshot {
  id: string;
  terminalId: string | null;
  label: string;
  command?: string;
  args?: string[];
  exited: boolean;
  exitCode: number | null;
  error?: string;
}

export interface ButlerTerminalHandoffState {
  tabs: ButlerTerminalTabSnapshot[];
  activeTabId: string | null;
  handledCommandId: string | null;
}

type TerminalTabState = ButlerTerminalTabSnapshot;

export interface TerminalChatHandoff {
  command?: string;
  recentOutput: string;
  exited: boolean;
}

export interface ButlerTerminalDrawerProps {
  workspaceRoot: string;
  open: boolean;
  onClose: () => void;
  initialCommand?: PtyCommandSpec | null;
  onQuoteSelection?: (selectedText: string) => void;
  onResumeInChat?: (handoff: TerminalChatHandoff) => void;
  docked?: boolean;
  onToggleDock?: () => void;
  handoffTabsRef?: MutableRefObject<ButlerTerminalHandoffState | null>;
}

function extractCommandBasename(command?: string | null): string {
  if (!command) return '';
  return command.trim().split(/[\\/]/).pop()?.toLowerCase() ?? '';
}

function isPretrustCliCommand(command?: string | null): boolean {
  const base = extractCommandBasename(command);
  return (
    base === 'claude'
    || base === 'claude.exe'
    || base === 'claude.cmd'
    || base === 'codex'
    || base === 'codex.exe'
    || base === 'codex.cmd'
  );
}

function detectSleepingProvider(command?: string | null): SleepingSessionProvider {
  const base = extractCommandBasename(command);
  if (base === 'claude' || base === 'claude.exe' || base === 'claude.cmd') return 'claude';
  if (base === 'codex' || base === 'codex.exe' || base === 'codex.cmd') return 'codex';
  if (base === 'pi' || base === 'pi.exe' || base === 'pi.cmd') return 'pi';
  return 'shell';
}

function isCliAgentCommand(command?: string | null): boolean {
  const provider = detectSleepingProvider(command);
  return provider === 'claude' || provider === 'codex' || provider === 'pi';
}

function extractNativeSessionIdFromArgs(args?: string[]): string | null {
  if (!args || args.length < 2) return null;
  for (let idx = 0; idx < args.length - 1; idx += 1) {
    const flag = args[idx]?.trim().toLowerCase();
    if (flag === '--resume' || flag === 'resume' || flag === '--session') {
      const candidate = args[idx + 1]?.trim();
      if (isSafeNativeSessionId(candidate)) return candidate;
    }
  }
  return null;
}

export default function ButlerTerminalDrawer({
  workspaceRoot,
  open,
  onClose,
  initialCommand = null,
  onQuoteSelection,
  onResumeInChat,
  docked = false,
  onToggleDock,
  handoffTabsRef,
}: ButlerTerminalDrawerProps) {
  const t = useT();
  const [tabs, setTabs] = useState<TerminalTabState[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [selectedText, setSelectedText] = useState('');
  const [drawerHeight, setDrawerHeight] = useState(176);
  const [recoveryRefreshToken, setRecoveryRefreshToken] = useState(0);
  const hostRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const xtermMapRef = useRef<Map<string, { term: XTerm; fit: FitAddon }>>(new Map());
  const mountedTerminalsRef = useRef<Set<string>>(new Set());
  const terminalToTabRef = useRef<Map<string, string>>(new Map());
  const prevWorkspaceRef = useRef<string>(workspaceRoot);
  const handledCmdIdRef = useRef<string | null>(null);
  const autoSpawnedWorkspaceRef = useRef<string | null>(null);
  const tabCounterRef = useRef(0);
  const tabsRef = useRef<TerminalTabState[]>(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef<string | null>(activeTabId);
  activeTabIdRef.current = activeTabId;
  const handoffHolderRef = useRef(handoffTabsRef);
  handoffHolderRef.current = handoffTabsRef;
  const consumedHandoffRef = useRef(false);
  const pendingRestoreSnapshotRef = useRef<Set<string>>(new Set());
  const snapshottedTabsRef = useRef<Set<string>>(new Set());
  const receivedLiveOutputRef = useRef<Set<string>>(new Set());

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null,
    [activeTabId, tabs],
  );

  const attachedTerminalIds = useMemo(
    () => tabs.map((tab) => tab.terminalId).filter((id): id is string => Boolean(id)),
    [tabs],
  );

  const createTab = useCallback(async (spec?: PtyCommandSpec | null): Promise<boolean> => {
    if (!isTauriRuntime() || !workspaceRoot.trim()) return false;
    const localId = `pty-tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const nextNumber = ++tabCounterRef.current;
    const label = spec?.label || t('agent.terminal.tabLabel', { index: nextNumber });
    const command = spec?.command?.trim() || undefined;
    const args = spec?.args && spec.args.length > 0 ? spec.args : undefined;
    const stub: TerminalTabState = {
      id: localId,
      terminalId: null,
      label,
      command,
      args,
      exited: false,
      exitCode: null,
    };
    setTabs((prev) => [...prev, stub]);
    setActiveTabId(localId);

    try {
      if (isPretrustCliCommand(command)) {
        void pretrustWorkspace(workspaceRoot, ['claude', 'codex']).catch(() => undefined);
      }
      const terminalId = await startButlerPty({
        workspaceRoot,
        command: command ?? null,
        args: args ?? null,
        cols: 100,
        rows: 18,
      });
      mountedTerminalsRef.current.add(terminalId);
      terminalToTabRef.current.set(terminalId, localId);
      setTabs((prev) =>
        prev.map((tab) => (tab.id === localId ? { ...tab, terminalId } : tab)),
      );
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setTabs((prev) =>
        prev.map((tab) => (tab.id === localId ? { ...tab, exited: true, error: msg } : tab)),
      );
      return false;
    }
  }, [t, workspaceRoot]);

  const reattachPty = useCallback((pty: ActivePtySessionSummary) => {
    const existingTabId = terminalToTabRef.current.get(pty.terminalId);
    if (existingTabId) {
      setActiveTabId(existingTabId);
      return;
    }
    const localId = `pty-reattach-${pty.terminalId}-${Date.now()}`;
    const label = pty.command?.trim() || t('agent.sessionSurvival.defaultTerminal');
    mountedTerminalsRef.current.add(pty.terminalId);
    terminalToTabRef.current.set(pty.terminalId, localId);
    pendingRestoreSnapshotRef.current.add(localId);
    snapshottedTabsRef.current.delete(localId);
    setTabs((prev) => [
      ...prev,
      {
        id: localId,
        terminalId: pty.terminalId,
        label,
        command: pty.command ?? undefined,
        exited: pty.exited,
        exitCode: pty.exitCode,
      },
    ]);
    setActiveTabId(localId);
  }, [t]);

  // Keep mountedTerminalsRef & terminalToTabRef hydrated across StrictMode remounts
  useEffect(() => {
    const owned = mountedTerminalsRef.current;
    const tabLookup = terminalToTabRef.current;
    for (const tab of tabs) {
      if (tab.terminalId) {
        owned.add(tab.terminalId);
        tabLookup.set(tab.terminalId, tab.id);
      }
    }
  }, [tabs]);

  // Spawn initial interactive shell, restore dock-switch handoff, or handle explicit CLI launch request
  useEffect(() => {
    if (!open || !isTauriRuntime() || !workspaceRoot.trim()) return;
    const pendingHandoff = handoffHolderRef.current?.current;
    if (!consumedHandoffRef.current && pendingHandoff) {
      consumedHandoffRef.current = true;
      if (pendingHandoff.handledCommandId) {
        handledCmdIdRef.current = pendingHandoff.handledCommandId;
      } else if (initialCommand) {
        handledCmdIdRef.current = initialCommand.id;
      }
      if (pendingHandoff.tabs.length > 0) {
        const restoredActiveId =
          pendingHandoff.activeTabId
          && pendingHandoff.tabs.some((tab) => tab.id === pendingHandoff.activeTabId)
            ? pendingHandoff.activeTabId
            : pendingHandoff.tabs[0]?.id ?? null;
        tabsRef.current = pendingHandoff.tabs;
        activeTabIdRef.current = restoredActiveId;
        for (const tab of pendingHandoff.tabs) {
          if (tab.terminalId) {
            mountedTerminalsRef.current.add(tab.terminalId);
            terminalToTabRef.current.set(tab.terminalId, tab.id);
            pendingRestoreSnapshotRef.current.add(tab.id);
            snapshottedTabsRef.current.delete(tab.id);
          }
        }
        autoSpawnedWorkspaceRef.current = workspaceRoot;
        setTabs(pendingHandoff.tabs);
        setActiveTabId(restoredActiveId);
        return;
      }
    }
    if (initialCommand && handledCmdIdRef.current !== initialCommand.id) {
      handledCmdIdRef.current = initialCommand.id;
      void createTab(initialCommand);
      return;
    }
    if (tabs.length === 0 && autoSpawnedWorkspaceRef.current !== workspaceRoot) {
      autoSpawnedWorkspaceRef.current = workspaceRoot;
      void createTab(null);
    }
  }, [createTab, initialCommand, open, tabs.length, workspaceRoot]);

  // Subscribe to real-time Tauri PTY output & exit events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenOut: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;

    void listenButlerPtyOutput((payload) => {
      if (disposed) return;
      const tabId = terminalToTabRef.current.get(payload.terminalId);
      if (!tabId) return;
      const entry = xtermMapRef.current.get(tabId);
      if (entry) {
        receivedLiveOutputRef.current.add(tabId);
        entry.term.write(payload.data);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenOut = fn;
    });

    void listenButlerPtyExit((payload) => {
      if (disposed) return;
      const tabId = terminalToTabRef.current.get(payload.terminalId);
      if (!tabId) return;
      setTabs((prev) =>
        prev.map((tab) =>
          tab.terminalId === payload.terminalId
            ? { ...tab, exited: true, exitCode: payload.exitCode }
            : tab,
        ),
      );
    }).then((fn) => {
      if (disposed) fn();
      else unlistenExit = fn;
    });

    return () => {
      disposed = true;
      unlistenOut?.();
      unlistenExit?.();
    };
  }, []);

  // Mount & fit active xterm instance inside drawer host container
  useEffect(() => {
    if (!open || !activeTab || !hostRef.current) return;
    const tabId = activeTab.id;
    const terminalId = activeTab.terminalId;
    const container = hostRef.current;

    let entry = xtermMapRef.current.get(tabId);
    if (!entry) {
      const term = new XTerm({
        cursorBlink: true,
        cursorStyle: 'bar',
        cursorWidth: 2,
        fontSize: 12,
        lineHeight: 1.35,
        scrollback: 5000,
        fontFamily: '"Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace',
        theme: {
          background: '#0e0f14',
          foreground: '#e6e9f0',
          cursor: '#a7aebc',
          selectionBackground: 'rgba(112, 148, 255, 0.26)',
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      entry = { term, fit };
      xtermMapRef.current.set(tabId, entry);
      if (activeTab.error) {
        term.writeln(`\x1b[31m${activeTab.error}\x1b[0m`);
      }
    }

    container.replaceChildren();
    if (entry.term.element) {
      container.appendChild(entry.term.element);
    } else {
      entry.term.open(container);
    }
    requestAnimationFrame(() => {
      try {
        entry?.fit.fit();
        if (terminalId) {
          void resizeButlerPty(terminalId, entry.term.cols, entry.term.rows).catch(() => undefined);
        }
      } catch {
        // ignore layout fit during teardown
      }
      entry?.term.focus();
    });

    let snapshotCancelled = false;
    const mustRestoreSnapshot = pendingRestoreSnapshotRef.current.has(tabId);
    if (terminalId && (mustRestoreSnapshot || !snapshottedTabsRef.current.has(tabId))) {
      snapshottedTabsRef.current.add(tabId);
      void snapshotButlerPty(terminalId)
        .then((snap) => {
          if (snapshotCancelled || !entry) return;
          if (snap.bufferedOutput) {
            if (pendingRestoreSnapshotRef.current.has(tabId)) {
              pendingRestoreSnapshotRef.current.delete(tabId);
              if (receivedLiveOutputRef.current.has(tabId)) {
                entry.term.reset();
              }
              entry.term.write(snap.bufferedOutput);
              receivedLiveOutputRef.current.add(tabId);
            } else if (!receivedLiveOutputRef.current.has(tabId)) {
              entry.term.write(snap.bufferedOutput);
              receivedLiveOutputRef.current.add(tabId);
            }
          } else {
            pendingRestoreSnapshotRef.current.delete(tabId);
          }
          if (snap.exited) {
            setTabs((prev) =>
              prev.map((tab) =>
                tab.terminalId === terminalId
                  ? { ...tab, exited: true, exitCode: snap.exitCode }
                  : tab,
              ),
            );
          }
        })
        .catch(() => {
          if (!snapshotCancelled) {
            snapshottedTabsRef.current.delete(tabId);
          }
        });
    }

    const dataDisposable = entry.term.onData((data) => {
      if (terminalId) {
        void writeButlerPty(terminalId, data).catch(() => undefined);
      }
    });
    const selDisposable = entry.term.onSelectionChange(() => {
      const txt = entry?.term.getSelection().trim() ?? '';
      setSelectedText(txt);
    });

    let resizeTimer: number | null = null;
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (resizeTimer !== null) window.clearTimeout(resizeTimer);
          resizeTimer = window.setTimeout(() => {
            try {
              entry?.fit.fit();
              if (terminalId && entry) {
                void resizeButlerPty(terminalId, entry.term.cols, entry.term.rows).catch(() => undefined);
              }
            } catch {
              // ignore resize errors
            }
          }, 50);
        })
      : null;
    observer?.observe(container);

    return () => {
      snapshotCancelled = true;
      if (pendingRestoreSnapshotRef.current.has(tabId) || !receivedLiveOutputRef.current.has(tabId)) {
        snapshottedTabsRef.current.delete(tabId);
      }
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      observer?.disconnect();
      dataDisposable.dispose();
      selDisposable.dispose();
      setSelectedText('');
    };
  }, [activeTab?.error, activeTab?.id, activeTab?.terminalId, open]);

  // Dispose all PTYs and xterm instances on unmount (StrictMode-safe preservation during dock handoff)
  useEffect(() => {
    const owned = mountedTerminalsRef.current;
    const map = xtermMapRef.current;
    const tabLookup = terminalToTabRef.current;
    // Re-hydrate terminal routing maps on StrictMode remount pass 2
    for (const tab of tabsRef.current) {
      if (tab.terminalId) {
        owned.add(tab.terminalId);
        tabLookup.set(tab.terminalId, tab.id);
      }
    }
    // Defer clearing handoff payload to next macrotask so React.StrictMode's synchronous
    // simulated unmount still sees the active handoff and does not kill handed-off PTYs.
    let clearHandoffTimer: number | null = null;
    if (handoffHolderRef.current?.current) {
      clearHandoffTimer = window.setTimeout(() => {
        if (handoffHolderRef.current) {
          handoffHolderRef.current.current = null;
        }
      }, 0);
    }
    return () => {
      if (clearHandoffTimer !== null) {
        window.clearTimeout(clearHandoffTimer);
      }
      const handoffTarget = handoffHolderRef.current;
      if (handoffTarget && handoffTarget.current !== null) {
        handoffTarget.current = {
          tabs: tabsRef.current,
          activeTabId: activeTabIdRef.current,
          handledCommandId: handledCmdIdRef.current,
        };
      } else {
        for (const termId of owned) {
          void killButlerPty(termId).catch(() => undefined);
        }
      }
      owned.clear();
      tabLookup.clear();
      snapshottedTabsRef.current.clear();
      receivedLiveOutputRef.current.clear();
      for (const { term } of map.values()) {
        term.dispose();
      }
      map.clear();
    };
  }, []);

  // Reset and kill PTYs when switching workspace
  useEffect(() => {
    if (prevWorkspaceRef.current === workspaceRoot) return;
    prevWorkspaceRef.current = workspaceRoot;
    const owned = mountedTerminalsRef.current;
    for (const termId of owned) {
      void killButlerPty(termId).catch(() => undefined);
    }
    owned.clear();
    terminalToTabRef.current.clear();
    pendingRestoreSnapshotRef.current.clear();
    snapshottedTabsRef.current.clear();
    receivedLiveOutputRef.current.clear();
    for (const { term } of xtermMapRef.current.values()) {
      term.dispose();
    }
    xtermMapRef.current.clear();
    handledCmdIdRef.current = null;
    autoSpawnedWorkspaceRef.current = null;
    tabCounterRef.current = 0;
    setSelectedText('');
    setTabs([]);
    setActiveTabId(null);
  }, [workspaceRoot]);

  const startResizeDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragStateRef.current = { startY: event.clientY, startHeight: drawerHeight };
    const onMove = (moveEvent: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const delta = drag.startY - moveEvent.clientY;
      setDrawerHeight(Math.max(128, Math.min(420, drag.startHeight + delta)));
    };
    const onUp = () => {
      dragStateRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [drawerHeight]);

  if (!open) return null;

  const parkTabRecord = async (tab: TerminalTabState, reason: 'manual_park' | 'detached') => {
    if (!isTauriRuntime() || !workspaceRoot.trim()) return;
    const provider = detectSleepingProvider(tab.command);
    const bareCommand = extractCommandBasename(tab.command) || null;
    const nativeSessionId = extractNativeSessionIdFromArgs(tab.args);
    await upsertSleepingSession({
      workspaceRoot,
      provider,
      nativeSessionId,
      title: tab.label.trim() || t('agent.sessionSurvival.defaultTerminal'),
      command: bareCommand,
      args: tab.args ?? [],
      reason,
    }).catch(() => undefined);
    setRecoveryRefreshToken((n) => n + 1);
  };

  const removeTabAndKill = async (tab: TerminalTabState) => {
    if (tab.terminalId) {
      mountedTerminalsRef.current.delete(tab.terminalId);
      terminalToTabRef.current.delete(tab.terminalId);
      await killButlerPty(tab.terminalId).catch(() => undefined);
    }
    const inst = xtermMapRef.current.get(tab.id);
    if (inst) {
      inst.term.dispose();
      xtermMapRef.current.delete(tab.id);
    }
    pendingRestoreSnapshotRef.current.delete(tab.id);
    snapshottedTabsRef.current.delete(tab.id);
    receivedLiveOutputRef.current.delete(tab.id);
    setTabs((prev) => {
      const next = prev.filter((item) => item.id !== tab.id);
      if (activeTabId === tab.id) {
        setActiveTabId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleCloseTab = async (tab: TerminalTabState) => {
    if (!tab.exited && isCliAgentCommand(tab.command)) {
      await parkTabRecord(tab, 'detached');
    }
    await removeTabAndKill(tab);
  };

  const handleParkTab = async (tab: TerminalTabState) => {
    await parkTabRecord(tab, 'manual_park');
    await removeTabAndKill(tab);
    toast.success(t('agent.sessionSurvival.parkedToast'));
  };

  const handleRestartTab = async (tab: TerminalTabState) => {
    if (tab.terminalId) {
      mountedTerminalsRef.current.delete(tab.terminalId);
      terminalToTabRef.current.delete(tab.terminalId);
      await killButlerPty(tab.terminalId).catch(() => undefined);
    }
    const inst = xtermMapRef.current.get(tab.id);
    inst?.term.clear();
    pendingRestoreSnapshotRef.current.delete(tab.id);
    snapshottedTabsRef.current.delete(tab.id);
    receivedLiveOutputRef.current.delete(tab.id);
    try {
      if (isPretrustCliCommand(tab.command)) {
        void pretrustWorkspace(workspaceRoot, ['claude', 'codex']).catch(() => undefined);
      }
      const cols = inst?.term.cols ?? 100;
      const rows = inst?.term.rows ?? 18;
      const newId = await startButlerPty({
        workspaceRoot,
        command: tab.command ?? null,
        args: tab.args ?? null,
        cols,
        rows,
      });
      mountedTerminalsRef.current.add(newId);
      terminalToTabRef.current.set(newId, tab.id);
      setTabs((prev) =>
        prev.map((item) =>
          item.id === tab.id
            ? { ...item, terminalId: newId, exited: false, exitCode: null, error: undefined }
            : item,
        ),
      );
      inst?.term.focus();
    } catch (error) {
      toast.error(error, t('agent.terminal.startFailed'));
    }
  };

  const copyActiveSnapshot = async () => {
    if (!activeTab?.terminalId) return;
    try {
      const snap = await snapshotButlerPty(activeTab.terminalId);
      await navigator.clipboard.writeText(snap.bufferedOutput);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleResumeInChat = async () => {
    if (!onResumeInChat) return;
    let recentOutput = selectedText.trim();
    const isCliWriter = Boolean(
      activeTab?.command && ['claude', 'codex', 'pi'].some((bin) => activeTab.command?.toLowerCase().includes(bin)),
    );
    if (!recentOutput && activeTab?.terminalId) {
      try {
        const snap = await snapshotButlerPty(activeTab.terminalId);
        // Strip ANSI escape codes & take last 35 lines for clean chat handoff
        // eslint-disable-next-line no-control-regex
        const plain = snap.bufferedOutput.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
        recentOutput = plain
          .split(/\r?\n/)
          .map((line) => line.trimEnd())
          .filter(Boolean)
          .slice(-35)
          .join('\n')
          .slice(-2400);
      } catch {
        // fallback cleanly with empty excerpt
      }
    }
    // Enforce single-writer exclusivity when returning from a live CLI tab
    if (isCliWriter && activeTab && !activeTab.exited && activeTab.terminalId) {
      await killButlerPty(activeTab.terminalId).catch(() => undefined);
    }
    onResumeInChat({
      command: activeTab?.command,
      recentOutput,
      exited: Boolean(activeTab?.exited || isCliWriter),
    });
    toast.success(t('agent.terminal.resumeInChatToast'));
    onClose();
  };

  return (
    <section
      aria-label={t('agent.terminal.drawerAria')}
      className={
        docked
          ? 'flex h-full min-h-0 flex-1 flex-col bg-[#0e0f14]'
          : 'flex flex-col border-t border-line-strong bg-[#0e0f14] shadow-[inset_0_8px_16px_-12px_rgba(0,0,0,0.75)]'
      }
    >
      {/* Tactile Drag Resize Handle (overlay mode only; split pane owns divider when docked) */}
      {!docked ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          onPointerDown={startResizeDrag}
          className="group flex h-2 cursor-ns-resize items-center justify-center bg-surface-2/95 transition hover:bg-fill-hover"
        >
          <span className="h-[3px] w-9 rounded-full bg-line-strong/80 transition group-hover:bg-ink-3" />
        </div>
      ) : null}

      {/* Header & Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-2/95 px-3 py-1 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <TerminalIcon size={13} className="shrink-0 text-primary" aria-hidden="true" />
          <div className="flex items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  tab.id === activeTab?.id
                    ? 'bg-surface-4 text-ink font-medium ring-1 ring-line shadow-[inset_0_-1px_0_var(--color-primary)]'
                    : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveTabId(tab.id)}
                  className="text-xs"
                >
                  {tab.label}
                  {tab.exited ? ` (${tab.exitCode ?? t('agent.terminal.exitedTag')})` : ''}
                </button>
                <button
                  type="button"
                  aria-label={t('agent.terminal.closeTabAria')}
                  onClick={() => void handleCloseTab(tab)}
                  className="rounded p-0.5 text-ink-3 hover:bg-fill-hover hover:text-ink"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => void createTab(null)}
              aria-label={t('agent.terminal.newTabAria')}
              title={t('agent.terminal.newTabAria')}
              className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              <Plus size={13} />
            </button>
          </div>
        </div>

        <div className={docked ? 'flex min-w-0 max-w-full flex-wrap items-center gap-1.5' : 'flex shrink-0 flex-wrap items-center gap-1.5'}>
          <PtyDaemonStatusDock placement={docked ? 'bottom' : 'top'} />
          {activeTab && !activeTab.exited && activeTab.terminalId ? (
            <button
              type="button"
              title={t('agent.sessionSurvival.parkTabTitle')}
              onClick={() => void handleParkTab(activeTab)}
              className="inline-flex h-6 items-center gap-1 rounded border border-line bg-surface-4 px-2 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink active:scale-[0.97]"
            >
              <Moon size={11} aria-hidden="true" />
              <span>{t('agent.sessionSurvival.parkTabBtn')}</span>
            </button>
          ) : null}
          {onResumeInChat && activeTab ? (
            <button
              type="button"
              title={t('agent.terminal.resumeInChatTitle')}
              onClick={() => void handleResumeInChat()}
              className="inline-flex h-6 items-center gap-1 rounded border border-line bg-surface-4 px-2 text-xs font-medium text-ink transition hover:border-line-hover hover:bg-surface-hover active:scale-[0.97]"
            >
              <ArrowUpLeft size={12} aria-hidden="true" />
              <span>{t('agent.terminal.resumeInChatBtn')}</span>
            </button>
          ) : null}
          {selectedText && onQuoteSelection ? (
            <button
              type="button"
              onClick={() => {
                onQuoteSelection(selectedText);
                xtermMapRef.current.get(activeTab?.id ?? '')?.term.clearSelection();
                setSelectedText('');
              }}
              className="inline-flex h-6 items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2 text-xs font-medium text-primary hover:bg-primary/20"
            >
              <MessageSquareQuote size={12} aria-hidden="true" />
              <span>{t('agent.terminal.quoteSelectionBtn')}</span>
            </button>
          ) : null}
          {activeTab ? (
            <>
              <button
                type="button"
                onClick={() => xtermMapRef.current.get(activeTab.id)?.term.clear()}
                title={t('agent.terminal.clearTitle')}
                aria-label={t('agent.terminal.clearTitle')}
                className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-fill-hover hover:text-ink"
              >
                <Eraser size={12} />
              </button>
              <button
                type="button"
                onClick={() => void copyActiveSnapshot()}
                title={t('agent.terminal.copyTitle')}
                aria-label={t('agent.terminal.copyTitle')}
                className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-fill-hover hover:text-ink"
              >
                {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
              </button>
              {!activeTab.exited && activeTab.terminalId ? (
                <button
                  type="button"
                  onClick={() => activeTab.terminalId && void killButlerPty(activeTab.terminalId)}
                  title={t('agent.terminal.killTitle')}
                  aria-label={t('agent.terminal.killTitle')}
                  className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-danger/15 hover:text-danger"
                >
                  <Square size={11} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRestartTab(activeTab)}
                  title={t('agent.terminal.restartTitle')}
                  aria-label={t('agent.terminal.restartTitle')}
                  className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-fill-hover hover:text-ink"
                >
                  <RotateCw size={12} />
                </button>
              )}
            </>
          ) : null}
          {onToggleDock ? (
            <button
              type="button"
              onClick={onToggleDock}
              title={t(docked ? 'agent.splitWorkbench.undockToOverlay' : 'agent.splitWorkbench.dockToSplit')}
              aria-label={t(docked ? 'agent.splitWorkbench.undockToOverlay' : 'agent.splitWorkbench.dockToSplit')}
              className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              {docked ? <PanelBottom size={12} aria-hidden="true" /> : <Columns2 size={12} aria-hidden="true" />}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label={t('agent.terminal.hideAria')}
            title={t('agent.terminal.hideAria')}
            className="flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Live PTY Reattach & Sleeping CLI Session Recovery Strip (renders null when empty) */}
      <ButlerRecoveryStrip
        workspaceRoot={workspaceRoot}
        attachedTerminalIds={attachedTerminalIds}
        refreshToken={recoveryRefreshToken}
        onResumeSpec={(spec) => createTab(spec)}
        onReattachPty={reattachPty}
        className="mx-3 my-1.5 shrink-0"
      />

      {/* Real PTY xterm.js Canvas */}
      <div
        ref={hostRef}
        aria-label={t('agent.terminal.ptyCanvasAria')}
        style={docked ? undefined : { height: drawerHeight }}
        className={
          docked
            ? 'min-h-0 w-full flex-1 overflow-hidden bg-[#0e0f14] px-3.5 py-2'
            : 'w-full overflow-hidden bg-[#0e0f14] px-3.5 py-2'
        }
      />
    </section>
  );
}
