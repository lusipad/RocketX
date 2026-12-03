import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  Eye,
  Flag,
  Inbox,
  Lock,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { manualTransitionWorkCard } from '../agent/workPanelTracker';
import { useT, type MessageKey } from '../i18n';
import type { WorkQuickStatusKey } from '../lib/workCardDigest';
import type { NativeWorkCard } from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';

const STATUS_OPTIONS: Array<{
  key: WorkQuickStatusKey;
  labelKey: MessageKey;
  dotClass: string;
  pillClass: string;
  icon: typeof Circle;
}> = [
  {
    key: 'triage',
    labelKey: 'agent.workPanel.status.triage',
    dotClass: 'bg-purple-500',
    pillClass: 'border-purple-500/25 bg-purple-500/10 text-purple-700 dark:text-purple-300',
    icon: Inbox,
  },
  {
    key: 'ready',
    labelKey: 'agent.workPanel.status.ready',
    dotClass: 'bg-slate-400 dark:bg-slate-400',
    pillClass: 'border-line bg-surface-3 text-ink-2',
    icon: Clock,
  },
  {
    key: 'in_progress',
    labelKey: 'agent.workPanel.status.inProgress',
    dotClass: 'bg-sky-500',
    pillClass: 'border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300',
    icon: PlayCircle,
  },
  {
    key: 'verifying',
    labelKey: 'agent.workPanel.status.verifying',
    dotClass: 'bg-teal-500',
    pillClass: 'border-teal-500/30 bg-teal-500/12 text-teal-700 dark:text-teal-300',
    icon: Eye,
  },
  {
    key: 'paused',
    labelKey: 'agent.workPanel.status.paused',
    dotClass: 'bg-ink-4',
    pillClass: 'border-line bg-fill-2 text-ink-3',
    icon: PauseCircle,
  },
  {
    key: 'done',
    labelKey: 'agent.workPanel.status.done',
    dotClass: 'bg-emerald-500',
    pillClass: 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    icon: CheckCircle2,
  },
];

const PRIORITY_OPTIONS: Array<{ value: 1 | 2 | 3 | 4; labelKey: MessageKey; colorClass: string }> = [
  { value: 1, labelKey: 'agent.workPanel.priority.p1', colorClass: 'text-danger' },
  { value: 2, labelKey: 'agent.workPanel.priority.p2', colorClass: 'text-warning' },
  { value: 3, labelKey: 'agent.workPanel.priority.p3', colorClass: 'text-ink-2' },
  { value: 4, labelKey: 'agent.workPanel.priority.p4', colorClass: 'text-ink-3' },
];

export interface WorkStatusMenuProps {
  card: NativeWorkCard;
  currentStatus: WorkQuickStatusKey;
  hasAttention?: boolean;
  isLiveRunning?: boolean;
  isManualLocked?: boolean;
  showDoneCheckbox?: boolean;
  compact?: boolean;
}

export default function WorkStatusMenu({
  card,
  currentStatus,
  hasAttention = false,
  isLiveRunning = false,
  isManualLocked = false,
  showDoneCheckbox = true,
  compact = false,
}: WorkStatusMenuProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [busy, setBusy] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const activeOption =
    STATUS_OPTIONS.find((opt) => opt.key === currentStatus) ?? STATUS_OPTIONS[1];
  const isDone = currentStatus === 'done';

  const handleSelectStatus = async (
    target: WorkQuickStatusKey | 'unlock_auto' | 'archive_remove',
  ) => {
    if (busy) return;
    setBusy(true);
    setOpen(false);
    try {
      await manualTransitionWorkCard(card.id, target);
      if (target === 'unlock_auto') {
        toast.success(t('agent.workPanel.toastAutoSyncRestored'));
      } else if (target === 'archive_remove') {
        toast.success(t('agent.workPanel.toastRemovedFromWork'));
      } else {
        const option = STATUS_OPTIONS.find((item) => item.key === target);
        toast.success(
          t('agent.workPanel.toastStatusUpdated', {
            status: option ? t(option.labelKey) : target,
          }),
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleSelectPriority = async (priority: 1 | 2 | 3 | 4) => {
    if (busy || card.priority === priority) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setOpen(false);
    try {
      await useWorkLedger.getState().updateCard(card.id, { priority });
      toast.success(t('agent.workPanel.toastPriorityUpdated'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const pillToneClass =
    hasAttention && !isDone
      ? 'border-warning/40 bg-warning/12 text-warning'
      : activeOption.pillClass;

  const pillLabel =
    hasAttention && !isDone
      ? t('agent.workPanel.status.needsAttention')
      : t(activeOption.labelKey);

  return (
    <div
      ref={containerRef}
      className="work-status-menu relative inline-flex shrink-0 items-center gap-1.5"
      onClick={(e) => e.stopPropagation()}
    >
      {showDoneCheckbox && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSelectStatus(isDone ? 'ready' : 'done')}
          aria-label={
            isDone
              ? t('agent.workPanel.reopenWorkAria', { title: card.title })
              : t('agent.workPanel.completeWorkAria', { title: card.title })
          }
          title={isDone ? t('agent.workPanel.reopenWorkTitle') : t('agent.workPanel.completeWorkTitle')}
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition disabled:opacity-50 ${
            isDone
              ? 'text-emerald-500 hover:text-emerald-600'
              : 'text-ink-3 hover:bg-fill-hover hover:text-emerald-500'
          }`}
        >
          {isDone ? <CheckCircle2 size={15} /> : <Circle size={15} />}
        </button>
      )}

      <button
        type="button"
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('agent.workPanel.changeStatusAria', {
          title: card.title,
          status: pillLabel,
        })}
        title={
          isManualLocked
            ? t('agent.workPanel.statusLockedTooltip', { status: pillLabel })
            : t('agent.workPanel.changeStatusTooltip')
        }
        onClick={() => {
          if (!open && containerRef.current) {
            const rect = containerRef.current.getBoundingClientRect();
            setOpenUpward(window.innerHeight - rect.bottom < 290 && rect.top > 290);
          }
          setOpen((prev) => !prev);
        }}
        className={`inline-flex items-center gap-1.5 rounded-full border text-xs font-medium transition hover:brightness-95 disabled:opacity-50 ${
          compact ? 'h-5.5 px-2' : 'h-6 px-2.5'
        } ${pillToneClass}`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            hasAttention && !isDone
              ? 'bg-warning'
              : `${activeOption.dotClass}${isLiveRunning ? ' animate-pulse' : ''}`
          }`}
        />
        <span className="whitespace-nowrap">{pillLabel}</span>
        {isManualLocked && <Lock size={10} className="opacity-70" aria-hidden="true" />}
        <ChevronDown size={11} className="opacity-70" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t('agent.workPanel.statusMenuAria')}
          className={`absolute left-0 z-40 w-44 rounded-xl border border-line bg-surface-4 p-1.5 text-xs shadow-pop ${
            openUpward ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          <div className="px-2 py-1 text-xs font-medium text-ink-3">
            {t('agent.workPanel.menuHeadingStatus')}
          </div>
          {STATUS_OPTIONS.map((option) => {
            const Icon = option.icon;
            const selected = option.key === currentStatus && !(hasAttention && !isDone);
            return (
              <button
                key={option.key}
                type="button"
                role="menuitem"
                onClick={() => void handleSelectStatus(option.key)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                  selected
                    ? 'bg-fill-active font-medium text-ink'
                    : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Icon size={13} className="shrink-0 opacity-80" aria-hidden="true" />
                  <span>{t(option.labelKey)}</span>
                </span>
                {selected && <Check size={12} className="text-primary" aria-hidden="true" />}
              </button>
            );
          })}

          {isManualLocked && (
            <>
              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleSelectStatus('unlock_auto')}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-primary transition hover:bg-primary/10"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t('agent.workPanel.restoreAutoSync')}</span>
              </button>
            </>
          )}

          <div className="my-1 h-px bg-line-soft" />
          <div className="px-2 py-1 text-xs font-medium text-ink-3">
            {t('agent.workPanel.menuHeadingPriority')}
          </div>
          <div className="grid grid-cols-2 gap-1 px-1 pb-0.5">
            {PRIORITY_OPTIONS.map((prio) => (
              <button
                key={prio.value}
                type="button"
                role="menuitem"
                onClick={() => void handleSelectPriority(prio.value)}
                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition ${
                  card.priority === prio.value
                    ? 'bg-fill-active font-semibold text-ink ring-1 ring-line'
                    : 'text-ink-2 hover:bg-fill-hover'
                }`}
              >
                <Flag size={10} className={prio.colorClass} aria-hidden="true" />
                <span className="truncate">{t(prio.labelKey)}</span>
              </button>
            ))}
          </div>

          <div className="my-1 h-px bg-line-soft" />
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleSelectStatus('archive_remove')}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ink-3 transition hover:bg-danger/10 hover:text-danger"
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>{t('agent.workPanel.removeFromMyWork')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
