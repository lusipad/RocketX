import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CornerDownRight,
  Inbox,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import { useLocale, useT, type TranslateFn } from '../i18n';
import {
  countPendingEscalations,
  filterPendingMailboxItems,
  groupMailboxByThread,
  isStaleAuthorityError,
  parseMailboxBody,
  type MailboxMessageKind,
  type MailboxMessageRecord,
  type MailboxMessageStatus,
  type MailboxThreadGroup,
} from '../lib/dispatchMailbox';

export interface DispatchMailboxDrawerProps {
  open?: boolean;
  onClose?: () => void;
  docked?: boolean;
  messages: readonly MailboxMessageRecord[];
  loading?: boolean;
  replyingId?: string | null;
  error?: string | null;
  onRefresh?: () => void | Promise<void>;
  onReply: (
    target: MailboxMessageRecord,
    replyText: string,
  ) => Promise<boolean> | boolean;
  className?: string;
}

type MailboxFilterTab = 'all' | 'pending' | 'escalations' | 'stale' | 'completed';

interface MailboxAuxLabels {
  taskLabel: string;
  dispatchLabel: string;
  incarnationLabel: string;
  sessionLabel: string;
  paneLabel: string;
  showDetailsBtn: string;
  hideDetailsBtn: string;
}

function getAuxLabels(isEnglish: boolean): MailboxAuxLabels {
  if (isEnglish) {
    return {
      taskLabel: 'Task',
      dispatchLabel: 'Dispatch',
      incarnationLabel: 'Incarnation',
      sessionLabel: 'Session',
      paneLabel: 'Pane',
      showDetailsBtn: 'Show structured JSON',
      hideDetailsBtn: 'Hide structured JSON',
    };
  }
  return {
    taskLabel: '任务',
    dispatchLabel: '派发',
    incarnationLabel: '实例',
    sessionLabel: '会话',
    paneLabel: '窗格',
    showDetailsBtn: '展开结构详情',
    hideDetailsBtn: '收起结构详情',
  };
}

function formatRelativeTime(timestampMs: number, t: TranslateFn): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  const diffMs = Math.max(0, Date.now() - timestampMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return t('agent.kanban.time.justNow');
  if (mins < 60) return t('agent.kanban.time.minsAgo', { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('agent.kanban.time.hoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  return t('agent.kanban.time.daysAgo', { count: days });
}

function kindMeta(
  kind: MailboxMessageKind,
  t: TranslateFn,
): { label: string; badgeClass: string } {
  switch (kind) {
    case 'escalation':
      return {
        label: t('agent.dispatchMailbox.kind.escalation'),
        badgeClass: 'border-danger/35 bg-danger/10 text-danger',
      };
    case 'gate':
      return {
        label: t('agent.dispatchMailbox.kind.gate'),
        badgeClass: 'border-warning/35 bg-warning/10 text-warning',
      };
    case 'ask':
      return {
        label: t('agent.dispatchMailbox.kind.ask'),
        badgeClass: 'border-primary/30 bg-primary-light text-primary',
      };
    case 'worker_done':
      return {
        label: t('agent.dispatchMailbox.kind.workerDone'),
        badgeClass: 'border-success/30 bg-success/10 text-success',
      };
    case 'reply':
      return {
        label: t('agent.dispatchMailbox.kind.reply'),
        badgeClass: 'border-line bg-surface-2 text-ink-2',
      };
  }
}

function statusMeta(
  status: MailboxMessageStatus,
  t: TranslateFn,
): { label: string; badgeClass: string } {
  switch (status) {
    case 'pending':
      return {
        label: t('agent.dispatchMailbox.status.pending'),
        badgeClass: 'border-warning/35 bg-warning/10 text-warning',
      };
    case 'resolved':
      return {
        label: t('agent.dispatchMailbox.status.resolved'),
        badgeClass: 'border-success/30 bg-success/10 text-success',
      };
    case 'rejected_stale':
      return {
        label: t('agent.dispatchMailbox.status.rejectedStale'),
        badgeClass: 'border-danger/40 bg-danger/10 text-danger',
      };
    case 'delivered':
      return {
        label: t('agent.dispatchMailbox.status.delivered'),
        badgeClass: 'border-line bg-surface-2 text-ink-3',
      };
  }
}

function quickReplyOptions(
  kind: MailboxMessageKind,
  t: TranslateFn,
): readonly string[] {
  if (kind === 'gate') {
    return [
      t('agent.dispatchMailbox.quick.approveGate'),
      t('agent.dispatchMailbox.quick.holdGate'),
    ];
  }
  return [
    t('agent.dispatchMailbox.quick.continue'),
    t('agent.dispatchMailbox.quick.pause'),
  ];
}

function threadMatchesTab(thread: MailboxThreadGroup, tab: MailboxFilterTab): boolean {
  switch (tab) {
    case 'all':
      return true;
    case 'pending':
      return thread.pendingCount > 0;
    case 'escalations':
      return thread.messages.some((msg) => msg.kind === 'escalation');
    case 'stale':
      return thread.rejectedStaleCount > 0;
    case 'completed':
      return (
        thread.pendingCount === 0
        && (thread.hasWorkerDone || thread.messages.some((msg) => msg.status === 'resolved'))
      );
  }
}

export function DispatchMailboxDrawer({
  open = true,
  onClose,
  docked = false,
  messages,
  loading = false,
  replyingId = null,
  error = null,
  onRefresh,
  onReply,
  className = '',
}: DispatchMailboxDrawerProps) {
  const t = useT();
  const locale = useLocale();
  const aux = useMemo(() => getAuxLabels(locale === 'en-US'), [locale]);

  const [activeTab, setActiveTab] = useState<MailboxFilterTab>('all');
  const [draftsById, setDraftsById] = useState<Record<string, string>>({});
  const [expandedJsonIds, setExpandedJsonIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open || docked || !onClose) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [docked, onClose, open]);

  const threads = useMemo(() => groupMailboxByThread(messages), [messages]);
  const pendingCount = useMemo(() => filterPendingMailboxItems(messages).length, [messages]);
  const escalationCount = useMemo(() => countPendingEscalations(messages), [messages]);
  const staleCount = useMemo(
    () => messages.filter((msg) => msg.status === 'rejected_stale').length,
    [messages],
  );
  const completedThreadCount = useMemo(
    () => threads.filter((thread) => threadMatchesTab(thread, 'completed')).length,
    [threads],
  );

  const visibleThreads = useMemo(
    () => threads.filter((thread) => threadMatchesTab(thread, activeTab)),
    [activeTab, threads],
  );

  if (!open) return null;

  const submitReply = async (target: MailboxMessageRecord, rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || replyingId !== null) return;
    try {
      const ok = await onReply(target, trimmed);
      if (ok !== true) return;
      setDraftsById((prev) => {
        if (!(target.id in prev)) return prev;
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
    } catch {
      // Preserve draft text when reply submission rejects.
    }
  };

  const handleFormSubmit = (event: FormEvent, target: MailboxMessageRecord) => {
    event.preventDefault();
    void submitReply(target, draftsById[target.id] ?? '');
  };

  const toggleJsonDetails = (messageId: string) => {
    setExpandedJsonIds((prev) => ({ ...prev, [messageId]: !prev[messageId] }));
  };

  const renderMessage = (msg: MailboxMessageRecord) => {
    const kMeta = kindMeta(msg.kind, t);
    const sMeta = statusMeta(msg.status, t);
    const parsed = parseMailboxBody(msg.bodyJson);
    const isPendingAction =
      msg.status === 'pending'
      && (msg.kind === 'ask' || msg.kind === 'escalation' || msg.kind === 'gate');
    const isRejectedStale = msg.status === 'rejected_stale';
    const isReply = msg.kind === 'reply';
    const isReplyingThis = replyingId === msg.id;
    const isJsonExpanded = Boolean(expandedJsonIds[msg.id]);
    const draft = draftsById[msg.id] ?? '';

    return (
      <div
        key={msg.id}
        className={`rounded-xl border p-2.5 transition ${
          isRejectedStale
            ? 'border-danger/40 bg-danger/5'
            : isPendingAction && msg.kind === 'escalation'
              ? 'border-danger/35 bg-surface-4 shadow-raise'
              : isPendingAction
                ? 'border-warning/35 bg-surface-4 shadow-raise'
                : isReply
                  ? 'ml-4 border-line-soft bg-surface-2/80'
                  : 'border-line bg-surface-3/80'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {isRejectedStale ? (
              <ShieldOff size={13} className="shrink-0 text-danger" aria-hidden="true" />
            ) : msg.kind === 'escalation' ? (
              <AlertTriangle size={13} className="shrink-0 text-danger" aria-hidden="true" />
            ) : msg.kind === 'gate' ? (
              <ShieldAlert size={13} className="shrink-0 text-warning" aria-hidden="true" />
            ) : msg.kind === 'worker_done' ? (
              <CheckCircle2 size={13} className="shrink-0 text-success" aria-hidden="true" />
            ) : isReply ? (
              <CornerDownRight size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
            ) : (
              <MessageSquare size={13} className="shrink-0 text-primary" aria-hidden="true" />
            )}

            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${kMeta.badgeClass}`}>
              {kMeta.label}
            </span>

            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${sMeta.badgeClass}`}>
              {sMeta.label}
            </span>

            {isRejectedStale ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-danger/45 bg-danger/15 px-2 py-0.5 text-2xs font-semibold text-danger">
                <ShieldOff size={10} aria-hidden="true" />
                <span>{t('agent.dispatchMailbox.staleAuditTag')}</span>
              </span>
            ) : null}
          </div>

          <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-ink-3">
            <Clock size={11} aria-hidden="true" />
            <span>{formatRelativeTime(msg.updatedAt || msg.createdAt, t)}</span>
          </span>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-3">
          <span className="truncate font-medium text-ink-2">
            {msg.senderId} → {msg.recipientId}
          </span>
          {msg.incarnation ? (
            <span className="truncate font-mono text-xs text-ink-3">
              {aux.incarnationLabel}:{msg.incarnation}
            </span>
          ) : null}
          {msg.sessionId ? (
            <span className="truncate font-mono text-xs text-ink-3">
              {aux.sessionLabel}:{msg.sessionId}
            </span>
          ) : null}
          {msg.paneKey ? (
            <span className="truncate font-mono text-xs text-ink-3">
              {aux.paneLabel}:{msg.paneKey}
            </span>
          ) : null}
        </div>

        {parsed.summary ? (
          <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
            {parsed.summary}
          </p>
        ) : null}

        {parsed.detail ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-2">
            {parsed.detail}
          </p>
        ) : null}

        {isRejectedStale ? (
          <p className="mt-1.5 rounded-lg border border-danger/25 bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
            {t('agent.dispatchMailbox.staleAuditHint')}
          </p>
        ) : null}

        {parsed.hasStructuredDetails ? (
          <div className="mt-1.5">
            <button
              type="button"
              onClick={() => toggleJsonDetails(msg.id)}
              className="inline-flex items-center gap-1 text-xs text-ink-3 transition hover:text-ink"
            >
              {isJsonExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>{isJsonExpanded ? aux.hideDetailsBtn : aux.showDetailsBtn}</span>
            </button>
            {isJsonExpanded ? (
              <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg border border-line bg-surface-1 p-2 font-mono text-xs text-ink-2">
                {parsed.prettyJson}
              </pre>
            ) : null}
          </div>
        ) : null}

        {isPendingAction ? (
          <div className="mt-2.5 space-y-2 border-t border-line-soft pt-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {quickReplyOptions(msg.kind, t).map((option, index) => (
                <button
                  key={option}
                  type="button"
                  disabled={replyingId !== null}
                  onClick={() => void submitReply(msg, option)}
                  className={
                    index === 0
                      ? 'inline-flex h-7 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50'
                      : 'inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink transition hover:border-line-hover hover:bg-surface-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50'
                  }
                >
                  {index === 0 ? <ShieldCheck size={12} aria-hidden="true" /> : null}
                  <span>{option}</span>
                </button>
              ))}
            </div>

            <form
              onSubmit={(event) => handleFormSubmit(event, msg)}
              className="flex items-center gap-1.5"
            >
              <input
                type="text"
                value={draft}
                disabled={replyingId !== null}
                onChange={(event) =>
                  setDraftsById((prev) => ({ ...prev, [msg.id]: event.target.value }))
                }
                placeholder={t('agent.dispatchMailbox.replyPlaceholder')}
                aria-label={t('agent.dispatchMailbox.replyPlaceholder')}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface-1 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={replyingId !== null || draft.trim().length === 0}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:opacity-90 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isReplyingThis ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Send size={12} aria-hidden="true" />
                )}
                <span>
                  {isReplyingThis
                    ? t('agent.dispatchMailbox.sendingBtn')
                    : t('agent.dispatchMailbox.sendReplyBtn')}
                </span>
              </button>
            </form>
          </div>
        ) : null}
      </div>
    );
  };

  const tabs: Array<{ id: MailboxFilterTab; label: string; count: number }> = [
    { id: 'all', label: t('agent.dispatchMailbox.tab.all'), count: threads.length },
    { id: 'pending', label: t('agent.dispatchMailbox.tab.pending'), count: pendingCount },
    { id: 'escalations', label: t('agent.dispatchMailbox.tab.escalations'), count: escalationCount },
    { id: 'stale', label: t('agent.dispatchMailbox.tab.stale'), count: staleCount },
    { id: 'completed', label: t('agent.dispatchMailbox.tab.completed'), count: completedThreadCount },
  ];

  const panelBody = (
    <div
      className={`flex h-full w-full min-h-0 flex-col bg-surface-2 ${className}`.trim()}
    >
      <header className="flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-2 border-b border-line px-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-ink">
              {t('agent.dispatchMailbox.title')}
            </h2>
            {pendingCount > 0 ? (
              <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold tabular-nums text-warning">
                {pendingCount}
              </span>
            ) : null}
            {staleCount > 0 ? (
              <span className="rounded-full bg-danger/15 px-2 py-0.5 text-2xs font-semibold tabular-nums text-danger">
                {staleCount}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-ink-3">{t('agent.dispatchMailbox.subtitle')}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onRefresh ? (
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading}
              aria-label={t('common.refresh')}
              title={t('common.refresh')}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              title={t('common.close')}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 transition hover:bg-fill-hover hover:text-ink"
            >
              <X size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line-soft px-4 py-2">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
                active
                  ? 'bg-ink text-surface-1 shadow-raise'
                  : 'border border-line bg-surface-3/70 text-ink-2 hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-2xs tabular-nums ${
                  active ? 'bg-surface-1/20 text-surface-1' : 'bg-fill-2 text-ink-3'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {error ? (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
          <ShieldOff size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 break-words">
            {isStaleAuthorityError(error) ? t('agent.dispatchMailbox.staleErrorBanner') : error}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {loading && messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-surface-3/60 px-5 py-10 text-center text-xs text-ink-3">
            <Loader2 size={18} className="animate-spin text-ink-3" aria-hidden="true" />
            <p>{t('common.loading')}</p>
          </div>
        ) : visibleThreads.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-surface-3/60 px-5 py-10 text-center text-xs text-ink-3">
            <Inbox size={20} className="text-ink-3" aria-hidden="true" />
            <p>
              {messages.length === 0
                ? t('agent.dispatchMailbox.emptyAll')
                : t('agent.dispatchMailbox.emptyFiltered')}
            </p>
          </div>
        ) : (
          visibleThreads.map((thread) => (
            <section
              key={thread.threadId}
              className="rounded-2xl border border-line bg-surface-3/50 p-3"
            >
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-ink">
                    <span className="truncate font-mono">
                      {aux.taskLabel}: {thread.taskId}
                    </span>
                    <span className="text-ink-3">·</span>
                    <span className="truncate font-mono text-ink-2">
                      {aux.dispatchLabel}: {thread.dispatchId}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  {thread.pendingEscalationCount > 0 ? (
                    <span className="rounded-full border border-danger/35 bg-danger/10 px-2 py-0.5 text-2xs font-semibold tabular-nums text-danger">
                      {t('agent.dispatchMailbox.kind.escalation')} {thread.pendingEscalationCount}
                    </span>
                  ) : null}
                  {thread.pendingCount > 0 ? (
                    <span className="rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning">
                      {t('agent.dispatchMailbox.status.pending')} {thread.pendingCount}
                    </span>
                  ) : null}
                  {thread.rejectedStaleCount > 0 ? (
                    <span className="rounded-full border border-danger/40 bg-danger/15 px-2 py-0.5 text-2xs font-semibold tabular-nums text-danger">
                      {t('agent.dispatchMailbox.staleAuditTag')} {thread.rejectedStaleCount}
                    </span>
                  ) : null}
                  {thread.hasWorkerDone ? (
                    <span className="rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
                      {t('agent.dispatchMailbox.kind.workerDone')}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="space-y-2">
                {thread.messages.map(renderMessage)}
              </div>
            </section>
          ))
        )}
      </div>

      <footer className="shrink-0 border-t border-line-soft px-4 py-2.5 text-xs text-ink-3">
        {t('agent.dispatchMailbox.footerHint')}
      </footer>
    </div>
  );

  if (docked || !onClose) {
    return panelBody;
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={onClose}
        className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t('agent.dispatchMailbox.title')}
        className="relative z-10 flex h-full w-full max-w-[460px] flex-col border-l border-line-strong bg-surface-2 shadow-pop"
      >
        {panelBody}
      </aside>
    </div>
  );
}

export default DispatchMailboxDrawer;
