import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  Columns2,
  GitCompare,
  Layers,
  MessageSquare,
  PictureInPicture2,
  Rows2,
  Terminal,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  findFirstBranch,
  findSecondaryLeaf,
  getDefaultPaneTitle,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  type PaneKind,
  type PaneTab,
  type SplitDirection,
  type SplitNode,
} from '../lib/splitLayout';
import {
  useSplitWorkbench,
  type SplitDockMode,
} from '../stores/splitWorkbench';

export interface ButlerSplitStageLabels {
  horizontalSplit: string;
  verticalSplit: string;
  undockToOverlay: string;
  dockToSplit?: string;
  closePane: string;
  closeTab: string;
  resizeHandleAria: string;
  secondaryRegionAria: string;
}

const KEYBOARD_RESIZE_STEP = 0.05;
const KEYBOARD_RESIZE_FAST_STEP = 0.1;

export interface ButlerSplitStageProps {
  /** Workspace key used to bind directly to `useSplitWorkbench` when uncontrolled. */
  workspaceKey?: string;
  /** Primary conversation stage — always mounted in a stable React tree slot. */
  primary: ReactNode;
  /** Optional direct secondary pane content when using controlled single-pane mode. */
  secondary?: ReactNode;
  /** Optional renderer for docked tabs in the secondary leaf (keeps tabs mounted while open). */
  renderPane?: (
    tab: PaneTab,
    context: { isActive: boolean; direction: SplitDirection },
  ) => ReactNode;
  /** Optional controlled split tree (overrides `useSplitWorkbench` lookup). */
  layout?: SplitNode;
  /** Optional controlled dock mode (overrides `useSplitWorkbench.activeDockMode`). */
  dockMode?: SplitDockMode;
  /** Optional controlled direction override for direct `secondary` mode. */
  direction?: SplitDirection;
  /** Optional controlled split ratio override (clamped to 0.25..0.75). */
  ratio?: number;
  /** Fallback secondary pane kind when using direct `secondary` prop without a tree branch. */
  secondaryKind?: Exclude<PaneKind, 'conversation'>;
  /** Fallback secondary pane title when using direct `secondary` prop without a tree branch. */
  secondaryTitle?: string;
  /** Called when the split ratio changes via pointer drag or keyboard. */
  onResizeRatio?: (ratio: number, branchId: string) => void;
  /** Called when the user switches between horizontal and vertical split. */
  onToggleDirection?: (nextDirection: SplitDirection, branchId: string) => void;
  /** Called when the user activates a tab in the secondary pane. */
  onSelectTab?: (tabId: string, leafId: string) => void;
  /** Called when the user closes a docked tab in the secondary pane. */
  onCloseTab?: (tabId: string, kind: PaneKind) => void;
  /** Called when the user undocks the split pane back to overlay drawer mode. */
  onUndock?: (activeTab: PaneTab | null) => void;
  /** Called when the user closes the secondary pane in direct `secondary` mode. */
  onCloseSecondary?: () => void;
  /** Optional localized labels so integrators can supply `useT()` strings. */
  labels?: Partial<ButlerSplitStageLabels>;
  /** Optional extra container class names. */
  className?: string;
}

function PaneKindIcon({ kind }: { kind: PaneKind }) {
  switch (kind) {
    case 'terminal':
      return <Terminal size={13} className="shrink-0" aria-hidden="true" />;
    case 'diff':
      return <GitCompare size={13} className="shrink-0" aria-hidden="true" />;
    case 'workcard':
      return <Layers size={13} className="shrink-0" aria-hidden="true" />;
    case 'conversation':
    default:
      return <MessageSquare size={13} className="shrink-0" aria-hidden="true" />;
  }
}

export function ButlerSplitStage({
  workspaceKey,
  primary,
  secondary,
  renderPane,
  layout: controlledLayout,
  dockMode: controlledDockMode,
  direction: controlledDirection,
  ratio: controlledRatio,
  secondaryKind = 'terminal',
  secondaryTitle,
  onResizeRatio,
  onToggleDirection,
  onSelectTab,
  onCloseTab,
  onUndock,
  onCloseSecondary,
  labels,
  className,
}: ButlerSplitStageProps) {
  const t = useT();
  const storeLayout = useSplitWorkbench((state) =>
    workspaceKey ? state.getLayout(workspaceKey) : null,
  );
  const storeDockMode = useSplitWorkbench((state) => state.activeDockMode);

  const effectiveLayout = controlledLayout ?? storeLayout;
  const effectiveDockMode: SplitDockMode =
    controlledDockMode ?? (workspaceKey ? storeDockMode : 'split');

  const rootBranch = useMemo(
    () => (effectiveLayout ? findFirstBranch(effectiveLayout) : null),
    [effectiveLayout],
  );
  const secondaryLeaf = useMemo(
    () => (effectiveLayout ? findSecondaryLeaf(effectiveLayout) : null),
    [effectiveLayout],
  );

  const hasTreeSecondary = Boolean(
    effectiveDockMode === 'split' &&
      rootBranch &&
      secondaryLeaf &&
      secondaryLeaf.tabs.length > 0 &&
      (renderPane || secondary !== undefined),
  );
  const hasDirectSecondary = Boolean(
    effectiveDockMode === 'split' &&
      !hasTreeSecondary &&
      secondary !== undefined &&
      secondary !== null,
  );
  const isSplitVisible = hasTreeSecondary || hasDirectSecondary;

  const [fallbackDirection, setFallbackDirection] =
    useState<SplitDirection>('horizontal');
  const [fallbackRatio, setFallbackRatio] = useState<number>(DEFAULT_SPLIT_RATIO);

  const branchId = rootBranch?.id ?? 'branch-primary-secondary';
  const direction: SplitDirection =
    controlledDirection ?? rootBranch?.direction ?? fallbackDirection;
  const isVertical = direction === 'vertical';

  const committedRatio = clampSplitRatio(
    controlledRatio ?? rootBranch?.ratio ?? fallbackRatio,
  );

  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRatioRef = useRef<number | null>(null);

  const activeRatio = dragRatio ?? committedRatio;

  const paneTitles = useMemo<Record<PaneKind, string>>(
    () => ({
      conversation: t('agent.splitWorkbench.pane.conversation'),
      terminal: t('agent.splitWorkbench.pane.terminal'),
      diff: t('agent.splitWorkbench.pane.diff'),
      workcard: t('agent.splitWorkbench.pane.workcard'),
    }),
    [t],
  );

  const resolvedLabels = useMemo<ButlerSplitStageLabels>(
    () => ({
      horizontalSplit: labels?.horizontalSplit ?? t('agent.splitWorkbench.horizontalSplit'),
      verticalSplit: labels?.verticalSplit ?? t('agent.splitWorkbench.verticalSplit'),
      undockToOverlay: labels?.undockToOverlay ?? t('agent.splitWorkbench.undockToOverlay'),
      dockToSplit: labels?.dockToSplit ?? t('agent.splitWorkbench.dockToSplit'),
      closePane: labels?.closePane ?? t('agent.splitWorkbench.closePane'),
      closeTab: labels?.closeTab ?? t('agent.splitWorkbench.closeTab'),
      resizeHandleAria: labels?.resizeHandleAria ?? t('agent.splitWorkbench.resizeHandleAria'),
      secondaryRegionAria: labels?.secondaryRegionAria ?? t('agent.splitWorkbench.secondaryRegionAria'),
    }),
    [labels, t],
  );

  const resolveTabTitle = useCallback(
    (tab: PaneTab): string => {
      const trimmed = tab.title.trim();
      if (!trimmed || trimmed === getDefaultPaneTitle(tab.kind)) {
        return paneTitles[tab.kind];
      }
      return trimmed;
    },
    [paneTitles],
  );

  const secondaryTabs = useMemo<PaneTab[]>(() => {
    if (hasTreeSecondary && secondaryLeaf) {
      return secondaryLeaf.tabs;
    }
    if (hasDirectSecondary) {
      return [
        {
          id: `tab-${secondaryKind}`,
          kind: secondaryKind,
          title: secondaryTitle?.trim() || paneTitles[secondaryKind],
          closable: true,
        },
      ];
    }
    return [];
  }, [hasDirectSecondary, hasTreeSecondary, paneTitles, secondaryKind, secondaryLeaf, secondaryTitle]);

  const activeSecondaryTab = useMemo<PaneTab | null>(() => {
    if (secondaryTabs.length === 0) return null;
    if (hasTreeSecondary && secondaryLeaf) {
      return (
        secondaryTabs.find((tab) => tab.id === secondaryLeaf.activeTabId) ??
        secondaryTabs[0]
      );
    }
    return secondaryTabs[0];
  }, [hasTreeSecondary, secondaryLeaf, secondaryTabs]);

  const commitRatio = useCallback(
    (nextRatio: number) => {
      const clamped = clampSplitRatio(nextRatio);
      if (onResizeRatio) {
        onResizeRatio(clamped, branchId);
      } else if (workspaceKey && rootBranch) {
        useSplitWorkbench.getState().resizeSplit(workspaceKey, rootBranch.id, clamped);
      } else {
        setFallbackRatio(clamped);
      }
    },
    [branchId, onResizeRatio, rootBranch, workspaceKey],
  );

  const handleSetDirection = useCallback(
    (nextDirection: SplitDirection) => {
      if (nextDirection === direction) return;
      if (onToggleDirection) {
        onToggleDirection(nextDirection, branchId);
      } else if (workspaceKey && rootBranch) {
        useSplitWorkbench
          .getState()
          .setSplitDirection(workspaceKey, rootBranch.id, nextDirection);
      } else {
        setFallbackDirection(nextDirection);
      }
    },
    [branchId, direction, onToggleDirection, rootBranch, workspaceKey],
  );

  const handleSelectTab = useCallback(
    (tab: PaneTab) => {
      const leafId = secondaryLeaf?.id ?? 'leaf-secondary';
      if (onSelectTab) {
        onSelectTab(tab.id, leafId);
      } else if (workspaceKey && secondaryLeaf) {
        useSplitWorkbench.getState().focusTab(workspaceKey, secondaryLeaf.id, tab.id);
      }
    },
    [onSelectTab, secondaryLeaf, workspaceKey],
  );

  const handleCloseTab = useCallback(
    (tab: PaneTab) => {
      if (onCloseTab) {
        onCloseTab(tab.id, tab.kind);
      } else if (hasTreeSecondary && workspaceKey) {
        useSplitWorkbench.getState().closePane(workspaceKey, tab.id);
      } else {
        onCloseSecondary?.();
      }
    },
    [hasTreeSecondary, onCloseSecondary, onCloseTab, workspaceKey],
  );

  const handleUndock = useCallback(() => {
    if (workspaceKey && !controlledDockMode) {
      useSplitWorkbench.getState().setActiveDockMode('overlay');
    }
    onUndock?.(activeSecondaryTab);
  }, [activeSecondaryTab, controlledDockMode, onUndock, workspaceKey]);

  const handleCloseActiveSecondary = useCallback(() => {
    if (activeSecondaryTab && (hasTreeSecondary || onCloseTab)) {
      handleCloseTab(activeSecondaryTab);
      return;
    }
    onCloseSecondary?.();
  }, [activeSecondaryTab, handleCloseTab, hasTreeSecondary, onCloseSecondary, onCloseTab]);

  // Ensure dragging state cleans up cleanly if split closes mid-drag.
  useEffect(() => {
    if (!isSplitVisible && isDragging) {
      setIsDragging(false);
      setDragRatio(null);
      dragRatioRef.current = null;
    }
  }, [isDragging, isSplitVisible]);

  const computeRatioFromPointer = useCallback(
    (clientX: number, clientY: number): number | null => {
      const host = stageRef.current;
      if (!host) return null;
      const rect = host.getBoundingClientRect();
      if (isVertical) {
        if (rect.height <= 0) return null;
        return clampSplitRatio((clientY - rect.top) / rect.height);
      }
      if (rect.width <= 0) return null;
      return clampSplitRatio((clientX - rect.left) / rect.width);
    },
    [isVertical],
  );

  const handleDividerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic environments without pointer capture.
      }
      setIsDragging(true);
      dragRatioRef.current = committedRatio;
      setDragRatio(committedRatio);
    },
    [committedRatio],
  );

  const handleDividerPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDragging) return;
      const next = computeRatioFromPointer(event.clientX, event.clientY);
      if (next === null) return;
      dragRatioRef.current = next;
      setDragRatio(next);
    },
    [computeRatioFromPointer, isDragging],
  );

  const finishPointerDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDragging) return;
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore synthetic pointer release errors.
      }
      const finalRatio = dragRatioRef.current;
      setIsDragging(false);
      setDragRatio(null);
      dragRatioRef.current = null;
      if (finalRatio !== null && finalRatio !== committedRatio) {
        commitRatio(finalRatio);
      }
    },
    [commitRatio, committedRatio, isDragging],
  );

  const handleDividerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? KEYBOARD_RESIZE_FAST_STEP : KEYBOARD_RESIZE_STEP;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        commitRatio(activeRatio - step);
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        commitRatio(activeRatio + step);
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        commitRatio(MIN_SPLIT_RATIO);
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        commitRatio(MAX_SPLIT_RATIO);
        return;
      }
      if (event.key === 'Enter' || event.key === '0') {
        event.preventDefault();
        commitRatio(DEFAULT_SPLIT_RATIO);
      }
    },
    [activeRatio, commitRatio],
  );

  const primaryStyle = useMemo(
    () =>
      isSplitVisible
        ? {
            flexBasis: `${(activeRatio * 100).toFixed(3)}%`,
            flexGrow: 0,
            flexShrink: 0,
          }
        : {
            flexBasis: '100%',
            flexGrow: 1,
            flexShrink: 1,
          },
    [activeRatio, isSplitVisible],
  );

  return (
    <div
      ref={stageRef}
      data-split-stage=""
      data-split-active={isSplitVisible ? 'true' : 'false'}
      data-split-direction={direction}
      className={`relative flex h-full max-h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden ${
        isVertical ? 'flex-col' : 'flex-row'
      } ${isDragging ? 'select-none' : ''} ${className ?? ''}`}
    >
      {/* Stable slot #0: primary conversation stage stays permanently mounted across all dock/direction changes. */}
      <div
        key="split-slot-primary"
        data-split-pane="primary"
        style={primaryStyle}
        className={`relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden ${
          isDragging ? 'pointer-events-none' : ''
        }`}
      >
        {primary}
      </div>

      {isSplitVisible ? (
        <>
          <div
            key="split-divider"
            role="separator"
            tabIndex={0}
            aria-orientation={isVertical ? 'horizontal' : 'vertical'}
            aria-label={resolvedLabels.resizeHandleAria}
            aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
            aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
            aria-valuenow={Math.round(activeRatio * 100)}
            onPointerDown={handleDividerPointerDown}
            onPointerMove={handleDividerPointerMove}
            onPointerUp={finishPointerDrag}
            onPointerCancel={finishPointerDrag}
            onLostPointerCapture={finishPointerDrag}
            onDoubleClick={() => commitRatio(DEFAULT_SPLIT_RATIO)}
            onKeyDown={handleDividerKeyDown}
            className={`group relative z-10 shrink-0 transition-colors focus-visible:bg-primary focus-visible:outline-none ${
              isVertical
                ? 'h-px w-full cursor-row-resize'
                : 'h-full w-px cursor-col-resize'
            } ${isDragging ? 'bg-primary' : 'bg-line hover:bg-primary/60'}`}
          >
            <span
              aria-hidden="true"
              className={`absolute transition-colors ${
                isVertical
                  ? '-inset-y-1.5 inset-x-0'
                  : '-inset-x-1.5 inset-y-0'
              } ${
                isDragging
                  ? 'bg-primary/15'
                  : 'bg-transparent group-hover:bg-primary/10'
              }`}
            />
          </div>

          <section
            key="split-slot-secondary"
            data-split-pane="secondary"
            data-split-pane-kind={activeSecondaryTab?.kind ?? secondaryKind}
            aria-label={resolvedLabels.secondaryRegionAria}
            className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-3 ${
              isDragging ? 'pointer-events-none' : ''
            }`}
          >
            <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface-2 px-2">
              <div
                role="tablist"
                aria-label={resolvedLabels.secondaryRegionAria}
                className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
              >
                {secondaryTabs.map((tab) => {
                  const isActive = activeSecondaryTab?.id === tab.id;
                  const canClose = tab.closable !== false && tab.kind !== 'conversation';
                  const tabTitle = resolveTabTitle(tab);
                  return (
                    <div
                      key={tab.id}
                      className={`group/tab inline-flex max-w-[180px] shrink-0 items-center gap-1 rounded-md border text-xs transition ${
                        isActive
                          ? 'border-line bg-surface-4 font-medium text-ink shadow-raise'
                          : 'border-transparent bg-transparent text-ink-3 hover:bg-fill-hover hover:text-ink'
                      }`}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => handleSelectTab(tab)}
                        className="inline-flex min-w-0 items-center gap-1.5 py-1 pl-2 pr-1.5"
                      >
                        <PaneKindIcon kind={tab.kind} />
                        <span className="truncate">{tabTitle}</span>
                      </button>
                      {canClose && secondaryTabs.length > 1 ? (
                        <button
                          type="button"
                          aria-label={`${resolvedLabels.closeTab}: ${tabTitle}`}
                          title={resolvedLabels.closeTab}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleCloseTab(tab);
                          }}
                          className="mr-1 rounded p-0.5 text-ink-3 opacity-70 hover:bg-fill-hover hover:text-ink hover:opacity-100"
                        >
                          <X size={11} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <div
                  role="group"
                  aria-label={`${resolvedLabels.horizontalSplit} / ${resolvedLabels.verticalSplit}`}
                  className="inline-flex items-center rounded-md border border-line bg-surface-3 p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={!isVertical}
                    title={resolvedLabels.horizontalSplit}
                    onClick={() => handleSetDirection('horizontal')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition ${
                      !isVertical
                        ? 'bg-surface-4 font-medium text-ink shadow-raise'
                        : 'text-ink-3 hover:text-ink'
                    }`}
                  >
                    <Columns2 size={12} aria-hidden="true" />
                    <span className="hidden sm:inline">{resolvedLabels.horizontalSplit}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={isVertical}
                    title={resolvedLabels.verticalSplit}
                    onClick={() => handleSetDirection('vertical')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition ${
                      isVertical
                        ? 'bg-surface-4 font-medium text-ink shadow-raise'
                        : 'text-ink-3 hover:text-ink'
                    }`}
                  >
                    <Rows2 size={12} aria-hidden="true" />
                    <span className="hidden sm:inline">{resolvedLabels.verticalSplit}</span>
                  </button>
                </div>

                <button
                  type="button"
                  title={resolvedLabels.undockToOverlay}
                  aria-label={resolvedLabels.undockToOverlay}
                  onClick={handleUndock}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-transparent px-1.5 text-xs text-ink-3 transition hover:border-line hover:bg-fill-hover hover:text-ink"
                >
                  <PictureInPicture2 size={13} aria-hidden="true" />
                </button>

                <button
                  type="button"
                  title={resolvedLabels.closePane}
                  aria-label={resolvedLabels.closePane}
                  onClick={handleCloseActiveSecondary}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-ink-3 transition hover:border-line hover:bg-fill-hover hover:text-ink"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            </header>

            <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
              {hasTreeSecondary && renderPane ? (
                secondaryTabs.map((tab) => {
                  const isActive = activeSecondaryTab?.id === tab.id;
                  return (
                    <div
                      key={tab.id}
                      role="tabpanel"
                      aria-hidden={!isActive}
                      className={
                        isActive
                          ? 'flex h-full min-h-0 flex-1 flex-col overflow-hidden'
                          : 'hidden'
                      }
                    >
                      {renderPane(tab, { isActive, direction })}
                    </div>
                  );
                })
              ) : (
                <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                  {secondary}
                </div>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}

export default ButlerSplitStage;
