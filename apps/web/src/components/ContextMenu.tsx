import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  danger?: boolean;
  onClick: () => void;
}

/**
 * 挂「用户主动关闭」监听：点击菜单外、Esc、用户主动滚动（滚轮/触摸滑动）。
 * 故意不监听 scroll 事件：会话列表因 presence/未读刷新、scrollIntoView 等产生的
 * 程序化滚动同样派发（且 isTrusted 的）scroll 事件，会把刚弹出的菜单瞬关
 * （live 复现：菜单弹出毫秒级即被列表自滚的 trailing scroll 关掉）。
 * wheel/touchmove 只来自用户输入手势，保持「用户滚动关菜单」的原语义。
 */
export function listenUserDismiss(
  target: Pick<Document, 'addEventListener' | 'removeEventListener'>,
  onClose: () => void,
): () => void {
  const close = (event: Event) => {
    // 长菜单本身允许滚动，只在操作菜单外部时关闭。
    if (typeof Element !== 'undefined' && event.target instanceof Element && event.target.closest('[data-context-menu]')) return;
    onClose();
  };
  const onEsc = (e: Event) => {
    if ((e as KeyboardEvent).key === 'Escape') onClose();
  };
  // 用 mousedown 而不是 click：点击菜单项本身由按钮 onClick 先处理
  target.addEventListener('mousedown', close);
  target.addEventListener('keydown', onEsc);
  target.addEventListener('wheel', close, true);
  target.addEventListener('touchmove', close, true);
  return () => {
    target.removeEventListener('mousedown', close);
    target.removeEventListener('keydown', onEsc);
    target.removeEventListener('wheel', close, true);
    target.removeEventListener('touchmove', close, true);
  };
}

/** 飞书式右键菜单：跟随鼠标位置，自动避开视口边缘 */
export default function ContextMenu({
  x,
  y,
  items,
  above = false,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  above?: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  const previousFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const rect = el.getBoundingClientRect();
      const top = above ? y - rect.height : y;
      setPos({
        left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - rect.height - 8)),
      });
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [x, y, above, items.length]);

  useLayoutEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      // 打开对话框或切换会话时，尊重新目标已经取得的焦点。
      if (ref.current?.contains(document.activeElement) && previousFocus.current?.isConnected) {
        previousFocus.current.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => listenUserDismiss(document, onClose), [onClose]);

  return createPortal(
    <div
      ref={ref}
      style={{ left: pos.left, top: pos.top }}
      data-context-menu
      role="group"
      className="rcx-context-menu fixed z-50 min-w-40 overflow-y-auto overscroll-contain rounded-xl border border-line bg-panel p-1 shadow-pop"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.stopPropagation();
          if (event.key === 'Escape') event.preventDefault();
          onClose();
          return;
        }
        if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.stopPropagation();
        event.preventDefault();
        const buttons = [...event.currentTarget.querySelectorAll('button')];
        const index = buttons.findIndex((button) => button === document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
          (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map(({ label, icon: Icon, danger, onClick }) => (
        <button
          type="button"
          key={label}
          onClick={(e) => {
            // portal 渲染但 React 事件仍沿组件树冒泡：
            // 不阻止的话点菜单项会触发宿主（会话项/消息）的 onClick
            e.stopPropagation();
            onClick();
            onClose();
          }}
          className={`flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-fill-hover focus-visible:bg-fill-hover ${
            danger ? 'text-danger' : 'text-ink'
          }`}
        >
          {Icon && <Icon size={14} className={danger ? 'shrink-0 text-danger' : 'shrink-0 text-ink-2'} />}
          {label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
