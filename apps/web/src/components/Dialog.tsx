import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n';
import { shouldRestoreDialogFocus } from '../lib/focus';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Modal keyboard contract: Esc, focus trap, and focus restoration. */
export function useDialogBehavior(onClose: () => void, active = true) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const returnFocus = useRef<HTMLElement | null>(null);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    // StrictMode can run this effect again after the dialog has already taken focus.
    if (!dialogRef.current?.contains(document.activeElement)) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    const previousFocus = returnFocus.current;
    const frame = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog || dialog.contains(document.activeElement)) return;
      const first = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].find(item => item.getClientRects().length);
      (first ?? dialog).focus();
    });

    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest('[data-context-menu]'))) return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const openDialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')]
        .filter((item) => item.getClientRects().length > 0);
      if (openDialogs.at(-1) !== dialog) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || (event.target instanceof Element && event.target.hasAttribute('data-cycle-tabs'))) return;

      const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((item) => item.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1)!;
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey, true);
      if (previousFocus?.isConnected) {
        requestAnimationFrame(() => {
          // 关闭后已有组件接管焦点（如选中会话后聚焦输入框）就不抢回（issue #87）
          if (shouldRestoreDialogFocus(document.activeElement, document.body)) previousFocus.focus();
        });
      }
    };
  }, [active]);

  return dialogRef;
}

/**
 * 统一的弹窗外壳：遮罩点击关闭 + Esc 关闭 + 一致的标题/间距。
 * 所有弹窗都用它，避免「一半弹窗按 Esc 没反应」。
 */
export default function Dialog({
  title,
  hint,
  width = 420,
  onClose,
  footer,
  children,
}: {
  title: string;
  hint?: string;
  width?: number;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const dialogRef = useDialogBehavior(onClose);

  return (
    <div
      className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={{ width, maxWidth: 'calc(100vw - 2rem)' }}
        className="flex max-h-[min(86dvh,880px)] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-pop"
      >
        <header className="flex items-start justify-between border-b border-line-soft px-5 pt-4 pb-3">
          <div className="min-w-0">
            <div className="text-base font-semibold text-ink">{title}</div>
            {hint && <div className="mt-1 text-xs leading-relaxed text-ink-3">{hint}</div>}
          </div>
          <button
            onClick={onClose}
            aria-label={t('nav.dialog.closeAria', { title })}
            className="ml-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-2 transition hover:bg-fill-hover hover:text-ink"
          >
            <X size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 border-t border-line-soft px-5 py-3.5">{footer}</footer>}
      </div>
    </div>
  );
}

/** 危险操作二次确认 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger = true,
  extra,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  /** 确认按钮上方的附加选项（如「同时删除房间」这类会改变后果的开关） */
  extra?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const resolvedConfirmLabel = confirmLabel ?? t('common.ok');
  return (
    <Dialog
      title={title}
      width={360}
      onClose={onClose}
      footer={
        <>
          <button
            onClick={onClose}
            className="h-9 rounded-lg border border-line px-4 text-sm text-ink-2 transition hover:bg-fill-hover"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className={`h-9 rounded-lg px-4 text-sm font-medium transition hover:opacity-90 ${
              danger ? 'bg-red-600 text-white' : 'bg-(--action-bg) text-(color:--action-fg)'
            }`}
          >
            {resolvedConfirmLabel}
          </button>
        </>
      }
    >
      <div className="space-y-2 px-5 pb-3 text-sm leading-relaxed text-ink-2">
        <div>{message}</div>
        {extra}
      </div>
    </Dialog>
  );
}
