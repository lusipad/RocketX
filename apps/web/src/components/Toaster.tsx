import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Info, Loader2, X } from 'lucide-react';
import { useT } from '../i18n';
import { useToast, type ToastKind } from '../stores/toast';

const ICONS: Record<ToastKind, typeof Info> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
  loading: Loader2,
};

const COLORS: Record<ToastKind, string> = {
  success: 'text-success',
  error: 'text-danger',
  info: 'text-primary',
  loading: 'text-ink-2',
};

/** 全局提示：右下角堆叠，成功/失败/加载 */
export default function Toaster() {
  const tr = useT();
  const toasts = useToast((s) => s.toasts);
  const viewport = useToast((s) => s.viewport);
  const dismiss = useToast((s) => s.dismiss);

  if (toasts.length === 0) return null;

  return createPortal(
    <div className={viewport ? 'flex flex-col-reverse' : 'pointer-events-none fixed right-5 bottom-5 z-[100] flex flex-col-reverse gap-2'}>
      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className={viewport ? 'flex items-start gap-2 border-b border-line bg-surface-4 px-4 py-1.5' : 'rx-toast pointer-events-auto flex w-fit min-w-64 max-w-[min(28rem,calc(100vw-2.5rem))] items-start gap-2.5 rounded-xl border border-line bg-panel px-3.5 py-3 shadow-pop'}
          >
            <Icon
              size={16}
              className={`mt-0.5 shrink-0 ${COLORS[t.kind]} ${
                t.kind === 'loading' ? 'animate-spin' : ''
              }`}
            />
            <span className="min-w-0 flex-1 text-sm leading-relaxed break-words text-ink">
              {t.message}
            </span>
            {t.action && (
              <button
                onClick={() => {
                  t.action!.onClick();
                  dismiss(t.id);
                }}
                className="shrink-0 text-sm font-medium text-primary hover:underline"
              >
                {t.action.label}
              </button>
            )}
            {t.kind !== 'loading' && (
              <button
                aria-label={tr('common.close')}
                onClick={() => dismiss(t.id)}
                className="shrink-0 text-ink-3 transition hover:text-ink"
              >
                <X size={14} />
              </button>
            )}
          </div>
        );
      })}
    </div>,
    viewport ?? document.body,
  );
}
