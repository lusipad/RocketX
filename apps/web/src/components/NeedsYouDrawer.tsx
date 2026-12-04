import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import {
  isAttentionUnread,
  sortAttentionItems,
  type AttentionItem,
} from '../lib/agentAttention';
import { resolveAgentHookPermission } from '../platform/desktopCommands';
import { listenAgentHookEvent } from '../platform/desktopEvents';
import { useAcpAgents } from '../stores/acpAgents';
import { useAgentAttention } from '../stores/agentAttention';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import BotVetoDockSection from './BotVetoDockSection';
import DispatchMailboxDockSection from './DispatchMailboxDockSection';

/**
 * Headless runtime listener installed once inside ButlerPage:
 * 1. Tracks real window focus & pointer/keyboard presence (Orca anti-false-dismissal).
 * 2. Bridges Rust Loopback Hook Server & PTY OSC 7501 events into `useAgentAttention`.
 * 3. Registers Alt+Shift+N shortcut to toggle the global Needs You drawer.
 */
export function useGlobalAttentionBridge(): {
  needsYouCount: number;
  unreadDoneCount: number;
  totalBadgeCount: number;
} {
  const codexRequests = useCodexWorkspace((s) => s.pendingRequests);
  const acpSessions = useAcpAgents((s) => s.sessions);
  const workCards = useWorkLedger((s) => s.cards);
  const workActions = useWorkLedger((s) => s.actions);
  const liveSignals = useAgentAttention((s) => s.liveSignals);
  const readWatermarks = useAgentAttention((s) => s.readWatermarks);
  const manualUnreadIds = useAgentAttention((s) => s.manualUnreadIds);

  useEffect(() => {
    const onFocus = () => {
      useAgentAttention.getState().setWindowFocused(true);
      useAgentAttention.getState().recordUserPresence();
    };
    const onBlur = () => {
      useAgentAttention.getState().setWindowFocused(false);
    };
    const onInput = () => {
      useAgentAttention.getState().recordUserPresence();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      useAgentAttention.getState().recordUserPresence();
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        useAgentAttention.getState().toggleDrawer();
      }
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onInput, { passive: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onInput);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenAgentHookEvent((payload) => {
      if (disposed) return;
      useAgentAttention.getState().ingestHookSignal(payload);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    }).catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return useMemo(() => {
    let needsYouCount = codexRequests.length;
    for (const session of Object.values(acpSessions)) {
      needsYouCount += session.pendingPermissions.length;
    }
    for (const card of workCards) {
      if (['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState)) {
        needsYouCount += 1;
      }
    }
    for (const action of workActions) {
      if (action.state === 'awaiting_approval') needsYouCount += 1;
    }

    let unreadDoneCount = 0;
    for (const signal of Object.values(liveSignals)) {
      const merged: AttentionItem = {
        ...signal,
        manualUnread: Boolean(manualUnreadIds[signal.id]),
        readAt: readWatermarks[signal.id] ?? null,
      };
      if (merged.bucket === 'needs_you') needsYouCount += 1;
      else if (merged.bucket === 'done' && isAttentionUnread(merged)) unreadDoneCount += 1;
    }

    return {
      needsYouCount,
      unreadDoneCount,
      totalBadgeCount: needsYouCount + unreadDoneCount,
    };
  }, [acpSessions, codexRequests.length, liveSignals, manualUnreadIds, readWatermarks, workActions, workCards]);
}

export default function NeedsYouDrawer() {
  const t = useT();
  const [drawerTab, setDrawerTab] = useState<'inbox' | 'mailbox'>('inbox');
  const [mailboxPendingCount, setMailboxPendingCount] = useState(0);
  const [vetoPendingCount, setVetoPendingCount] = useState(0);
  const accountScope = useAuth(() => resolveButlerAccountScope());
  const open = useAgentAttention((s) => s.drawerOpen);
  const setDrawerOpen = useAgentAttention((s) => s.setDrawerOpen);
  const liveSignals = useAgentAttention((s) => s.liveSignals);
  const readWatermarks = useAgentAttention((s) => s.readWatermarks);
  const manualUnreadIds = useAgentAttention((s) => s.manualUnreadIds);
  const markRead = useAgentAttention((s) => s.markRead);
  const markUnread = useAgentAttention((s) => s.markUnread);
  const applyPresenceAutoAck = useAgentAttention((s) => s.applyPresenceAutoAck);
  const clearResolvedPermission = useAgentAttention((s) => s.clearResolvedPermission);

  const codexRequests = useCodexWorkspace((s) => s.pendingRequests);
  const workspaceRoot = useCodexWorkspace((s) => s.workspaceRoot);
  const acpSessions = useAcpAgents((s) => s.sessions);
  const setActiveAcpSession = useAcpAgents((s) => s.setActiveSession);
  const workCards = useWorkLedger((s) => s.cards);
  const workEvidences = useWorkLedger((s) => s.evidences);
  const setButlerView = useUI((s) => s.setButlerView);

  const aggregatedItems = useMemo<AttentionItem[]>(() => {
    const items: AttentionItem[] = [];

    for (const req of codexRequests) {
      const paramSummary =
        typeof req.params.reason === 'string' && req.params.reason.trim()
          ? req.params.reason.trim()
          : typeof req.params.command === 'string' && req.params.command.trim()
            ? req.params.command.trim()
            : typeof req.params.question === 'string' && req.params.question.trim()
              ? req.params.question.trim()
              : req.method || req.kind;
      items.push({
        id: `codex-req:${req.id}`,
        sourceKind: 'butler_approval',
        bucket: 'needs_you',
        severity: 'high',
        title: req.method || '管家请求确认',
        summary: paramSummary,
        workspaceRoot,
        provider: 'Butler',
        targetView: 'conversation',
        targetId: String(req.id),
        stateStartedAt: Date.now() - 1000,
        updatedAt: Date.now(),
      });
    }

    for (const session of Object.values(acpSessions)) {
      for (const perm of session.pendingPermissions) {
        items.push({
          id: `acp-perm:${session.sessionKey}:${perm.requestId}`,
          sourceKind: 'acp_permission',
          bucket: 'needs_you',
          severity: 'high',
          title: `${session.agentName} · ${perm.toolCall.title || perm.toolCall.kind || '工具审批'}`,
          summary: perm.reason || session.title,
          workspaceRoot: session.workspaceRoot,
          provider: session.agentName,
          targetView: 'acp-hub',
          targetId: session.sessionKey,
          requestId: perm.requestId,
          stateStartedAt: session.updatedAt,
          updatedAt: session.updatedAt,
        });
      }
      if (session.status === 'running' && session.pendingPermissions.length === 0) {
        items.push({
          id: `acp-run:${session.sessionKey}`,
          sourceKind: 'acp_permission',
          bucket: 'working',
          severity: 'info',
          title: `${session.agentName} · ${session.title || '执行中'}`,
          summary: session.workspaceRoot || '正在后台运行…',
          workspaceRoot: session.workspaceRoot,
          provider: session.agentName,
          targetView: 'acp-hub',
          targetId: session.sessionKey,
          stateStartedAt: session.updatedAt,
          updatedAt: session.updatedAt,
        });
      }
    }

    for (const card of workCards) {
      if (card.state.stage === 'done') continue;
      if (['waiting_input', 'waiting_approval', 'blocked'].includes(card.state.waitState)) {
        items.push({
          id: `work-wait:${card.id}`,
          sourceKind: 'work_card',
          bucket: 'needs_you',
          severity: card.priority <= 2 ? 'high' : 'medium',
          title: card.title,
          summary: card.state.waitReason || card.state.nextStep || card.state.goal || card.title,
          provider: card.state.projectKey || '工作看板',
          targetView: 'kanban',
          targetId: card.id,
          stateStartedAt: card.updatedAt || card.createdAt,
          updatedAt: card.updatedAt || card.createdAt,
        });
      } else {
        const latestEvidence = workEvidences.find(
          (ev) => ev.todoId === card.id && !ev.stale && ev.passed,
        );
        if (latestEvidence) {
          items.push({
            id: `work-done:${card.id}:${latestEvidence.id}`,
            sourceKind: 'work_card',
            bucket: 'done',
            severity: 'medium',
            title: card.title,
            summary: latestEvidence.summary || latestEvidence.title,
            provider: card.state.projectKey || '工作看板',
            targetView: 'kanban',
            targetId: card.id,
            stateStartedAt: latestEvidence.verifiedAt,
            updatedAt: latestEvidence.verifiedAt,
          });
        } else if (card.state.waitState === 'waiting_external') {
          items.push({
            id: `work-active:${card.id}`,
            sourceKind: 'work_card',
            bucket: 'working',
            severity: 'info',
            title: card.title,
            summary: card.state.waitReason || card.state.nextStep || '推进中',
            provider: card.state.projectKey || '工作看板',
            targetView: 'kanban',
            targetId: card.id,
            stateStartedAt: card.updatedAt || card.createdAt,
            updatedAt: card.updatedAt || card.createdAt,
          });
        }
      }
    }

    for (const signal of Object.values(liveSignals)) {
      items.push(signal);
    }

    const withReadState = items.map((item) => ({
      ...item,
      manualUnread: Boolean(manualUnreadIds[item.id]),
      readAt: readWatermarks[item.id] ?? item.readAt ?? null,
    }));

    return sortAttentionItems(withReadState);
  }, [acpSessions, codexRequests, liveSignals, manualUnreadIds, readWatermarks, workCards, workEvidences, workspaceRoot]);

  // Presence-gated auto-acknowledge for `done` items when user opens the drawer while actively focused.
  useEffect(() => {
    if (!open || aggregatedItems.length === 0) return;
    const timer = window.setTimeout(() => {
      applyPresenceAutoAck(aggregatedItems);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [open, aggregatedItems, applyPresenceAutoAck]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setDrawerOpen]);

  if (!open) return null;

  const needsYouItems = aggregatedItems.filter((item) => item.bucket === 'needs_you');
  const doneItems = aggregatedItems.filter((item) => item.bucket === 'done');
  const workingItems = aggregatedItems.filter((item) => item.bucket === 'working');

  const handleJump = (item: AttentionItem) => {
    if (item.targetView === 'acp-hub' && item.targetId) {
      setActiveAcpSession(item.targetId);
    }
    setButlerView(item.targetView);
    if (item.bucket === 'done') {
      markRead(item.id);
    }
    setDrawerOpen(false);
  };

  const handleHookDecision = async (item: AttentionItem, allow: boolean) => {
    if (!item.requestId) return;
    try {
      await resolveAgentHookPermission({
        requestId: item.requestId,
        allow,
        reason: allow ? 'approved_in_needs_you_inbox' : 'denied_in_needs_you_inbox',
      });
      clearResolvedPermission(item.requestId);
      toast.success(allow ? t('agent.attention.approveHookBtn') : t('agent.attention.denyHookBtn'));
    } catch (error) {
      toast.error(error);
    }
  };

  const renderCard = (item: AttentionItem) => {
    const unread = isAttentionUnread(item);
    return (
      <article
        key={item.id}
        className={`rounded-xl border p-3 transition ${
          item.bucket === 'needs_you'
            ? 'border-warning/35 bg-surface-4 shadow-raise'
            : unread
              ? 'border-line-strong bg-surface-4 shadow-raise'
              : 'border-line bg-surface-3/80 opacity-85'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {item.bucket === 'needs_you' ? (
                <ShieldAlert size={13} className="shrink-0 text-warning" aria-hidden="true" />
              ) : item.bucket === 'done' ? (
                <CheckCircle2 size={13} className="shrink-0 text-success" aria-hidden="true" />
              ) : item.sourceKind === 'pty_osc' || item.sourceKind === 'hook_event' ? (
                <Terminal size={13} className="shrink-0 text-ink-2" aria-hidden="true" />
              ) : (
                <Loader2 size={13} className="shrink-0 animate-spin text-ink-3" aria-hidden="true" />
              )}
              <span className="truncate text-xs font-semibold text-ink">{item.title}</span>
              {unread && item.bucket !== 'working' ? (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
              ) : null}
            </div>
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-2">{item.summary}</p>
            {item.provider ? (
              <div className="mt-1.5 text-xs text-ink-3">{item.provider}</div>
            ) : null}
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            {item.sourceKind === 'hook_permission' && item.requestId ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleHookDecision(item, true)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.97]"
                >
                  <ShieldCheck size={12} />
                  {t('agent.attention.approveHookBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleHookDecision(item, false)}
                  className="inline-flex h-7 items-center rounded-lg border border-danger/30 bg-danger/10 px-2.5 text-xs text-danger transition hover:bg-danger/20 active:scale-[0.97]"
                >
                  {t('agent.attention.denyHookBtn')}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => handleJump(item)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink transition hover:border-line-hover hover:bg-surface-hover active:scale-[0.97]"
              >
                <span>{t('agent.attention.jumpBtn')}</span>
                <ArrowRight size={12} />
              </button>
            )}
          </div>

          {item.bucket === 'done' ? (
            <button
              type="button"
              onClick={() => (unread ? markRead(item.id) : markUnread(item.id))}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
            >
              {unread ? <Check size={12} /> : <Bell size={12} />}
              <span>{unread ? t('agent.attention.markReadBtn') : t('agent.attention.markUnreadBtn')}</span>
            </button>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={() => setDrawerOpen(false)}
        className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t('agent.attention.drawerTitle')}
        className="relative z-10 flex h-full w-full max-w-[420px] flex-col border-l border-line-strong bg-surface-2 shadow-pop"
      >
        <header className="flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-2 border-b border-line px-4">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-ink">{t('agent.attention.drawerTitle')}</h2>
            <p className="truncate text-xs text-ink-3">{t('agent.attention.drawerSubtitle')}</p>
          </div>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label={t('common.close')}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 transition hover:bg-fill-hover hover:text-ink"
          >
            <X size={15} />
          </button>
        </header>

        <div className="flex shrink-0 items-center gap-1.5 border-b border-line-soft px-4 py-2">
          <button
            type="button"
            onClick={() => setDrawerTab('inbox')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
              drawerTab === 'inbox'
                ? 'bg-ink text-surface-1 shadow-raise'
                : 'border border-line bg-surface-3/70 text-ink-2 hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <span>{t('agent.dispatchMailbox.needsYouTabInbox')}</span>
            {needsYouItems.length > 0 ? (
              <span
                className={`rounded-full px-1.5 py-0.5 text-2xs tabular-nums ${
                  drawerTab === 'inbox' ? 'bg-surface-1/20 text-surface-1' : 'bg-warning/15 text-warning'
                }`}
              >
                {needsYouItems.length}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab('mailbox')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
              drawerTab === 'mailbox'
                ? 'bg-ink text-surface-1 shadow-raise'
                : 'border border-line bg-surface-3/70 text-ink-2 hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <span>{t('agent.dispatchMailbox.needsYouTabMailbox')}</span>
            {mailboxPendingCount > 0 ? (
              <span
                className={`rounded-full px-1.5 py-0.5 text-2xs tabular-nums ${
                  drawerTab === 'mailbox' ? 'bg-surface-1/20 text-surface-1' : 'bg-warning/15 text-warning'
                }`}
              >
                {mailboxPendingCount}
              </span>
            ) : null}
          </button>
        </div>

        <BotVetoDockSection
          accountScope={accountScope}
          open={open}
          onActiveCountChange={setVetoPendingCount}
          className="max-h-56 shrink-0 overflow-y-auto border-b border-line-soft bg-surface-3/60 px-4 py-3"
        />

        <div className={drawerTab === 'inbox' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
            {aggregatedItems.length === 0 && vetoPendingCount === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-surface-3/60 px-5 py-10 text-center text-xs text-ink-3">
                <BellOff size={20} className="text-ink-3" />
                <p>{t('agent.attention.emptyAll')}</p>
              </div>
            ) : (
              <>
                {needsYouItems.length > 0 ? (
                  <section className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-warning">
                      <span>{t('agent.attention.bucketNeedsYou')}</span>
                      <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs tabular-nums">{needsYouItems.length}</span>
                    </div>
                    <div className="space-y-2">{needsYouItems.map(renderCard)}</div>
                  </section>
                ) : null}

                {doneItems.length > 0 ? (
                  <section className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-ink-2">
                      <span>{t('agent.attention.bucketDone')}</span>
                      <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs tabular-nums text-ink-2">{doneItems.length}</span>
                    </div>
                    <div className="space-y-2">{doneItems.map(renderCard)}</div>
                  </section>
                ) : null}

                {workingItems.length > 0 ? (
                  <section className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-ink-3">
                      <span>{t('agent.attention.bucketWorking')}</span>
                      <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs tabular-nums text-ink-3">{workingItems.length}</span>
                    </div>
                    <div className="space-y-2">{workingItems.map(renderCard)}</div>
                  </section>
                ) : null}
              </>
            )}
          </div>

          <footer className="shrink-0 border-t border-line-soft px-4 py-2.5 text-xs text-ink-3">
            {t('agent.attention.presenceGuardHint')}
          </footer>
        </div>

        <div className={drawerTab === 'mailbox' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <DispatchMailboxDockSection
            open={open}
            onPendingCountChange={setMailboxPendingCount}
            className="min-h-0 flex-1"
          />
        </div>
      </aside>
    </div>
  );
}
