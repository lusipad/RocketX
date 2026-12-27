import { useEffect, useRef, type ReactNode } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useUI } from '../stores/ui';

export interface SpaceSidebarShellProps {
  title: string;
  headerRight?: ReactNode;
  children: ReactNode;
}

/**
 * Unified collapsible & drag-resizable Space Sidebar shell shared across
 * Work, Team, and Autopilots spaces. Supports Ctrl+B shortcut to toggle.
 */
export default function SpaceSidebarShell({
  title,
  headerRight,
  children,
}: SpaceSidebarShellProps) {
  const collapsed = useUI((s) => s.spaceSidebarCollapsed);
  const width = useUI((s) => s.spaceSidebarWidth);
  const toggleCollapsed = useUI((s) => s.toggleSpaceSidebarCollapsed);
  const setWidth = useUI((s) => s.setSpaceSidebarWidth);

  const draggingRef = useRef<{ startX: number; startW: number } | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleCollapsed]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag) return;
      setWidth(drag.startW + (e.clientX - drag.startX));
    };
    const onPointerUp = () => {
      draggingRef.current = null;
      document.body.style.userSelect = '';
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [setWidth]);

  if (collapsed) {
    return (
      <div className="hidden shrink-0 flex-col items-center py-3 pl-1.5 pr-1 md:flex">
        <button
          type="button"
          onClick={toggleCollapsed}
          title={`展开${title}侧栏 (Ctrl+B)`}
          className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
        >
          <PanelLeftOpen size={15} />
        </button>
      </div>
    );
  }

  return (
    <aside
      style={{ width: `${width}px` }}
      className="rx-space-sidebar relative hidden shrink-0 flex-col py-3 pr-2.5 pl-1.5 md:flex"
    >
      <div className="mb-1 flex h-8 items-center justify-between gap-1 px-2">
        <span className="truncate text-xs font-semibold text-ink">{title}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          {headerRight}
          <button
            type="button"
            onClick={toggleCollapsed}
            title="折叠侧栏 (Ctrl+B)"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-4 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <PanelLeftClose size={13} />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
        {children}
      </div>

      {/* Drag resize handle on right border */}
      <div
        aria-hidden="true"
        onPointerDown={(e) => {
          e.preventDefault();
          document.body.style.userSelect = 'none';
          draggingRef.current = { startX: e.clientX, startW: width };
        }}
        className="absolute top-0 right-0 bottom-0 z-10 w-1 cursor-ew-resize transition-colors hover:bg-primary/30"
      />
    </aside>
  );
}
