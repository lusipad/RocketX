import { useEffect, useMemo, useState } from 'react';
import { Ban, Clock, Loader2, Play, ShieldAlert } from 'lucide-react';
import { drainReadyVetoActions } from '../agent/botOrchestrationRuntime';
import { useT, type MessageKey } from '../i18n';
import {
  formatVetoCountdown,
  type BotVetoActionRecord,
  type VetoActionKind,
} from '../lib/botTrustLadder';
import { useBotTrust } from '../stores/botTrust';
import { toast } from '../stores/toast';

export interface BotVetoDockSectionProps {
  accountScope: string;
  open?: boolean;
  onActiveCountChange?: (count: number) => void;
  className?: string;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';

const ACTION_KIND_KEYS: Record<VetoActionKind, MessageKey> = {
  delegate_worker: 'agent.bots.trust.kind.delegate_worker',
  git_push_pr: 'agent.bots.trust.kind.git_push_pr',
  external_reply: 'agent.bots.trust.kind.external_reply',
  handover_workspace: 'agent.bots.trust.kind.handover_workspace',
  rule_promotion: 'agent.bots.trust.kind.rule_promotion',
};

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function BotVetoDockSection({
  accountScope,
  open = true,
  onActiveCountChange,
  className = '',
}: BotVetoDockSectionProps) {
  const t = useT();
  const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;

  const storeScope = useBotTrust((s) => s.accountScope);
  const rawVetoActions = useBotTrust((s) => s.vetoActions);
  const refreshVetoActions = useBotTrust((s) => s.refreshVetoActions);
  const refreshDaemonStatus = useBotTrust((s) => s.refreshDaemonStatus);
  const cancelVeto = useBotTrust((s) => s.cancelVeto);
  const approveVetoNow = useBotTrust((s) => s.approveVetoNow);
  const recordBotOutcome = useBotTrust((s) => s.recordBotOutcome);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    void refreshVetoActions(accountScope).catch(() => undefined);
  }, [open, accountScope, refreshVetoActions]);

  const activeItems = useMemo<BotVetoActionRecord[]>(() => {
    if (storeScope !== normalizedScope) return [];
    return rawVetoActions.filter(
      (item) =>
        item.accountScope === normalizedScope &&
        (item.status === 'pending' || item.status === 'ready_to_execute'),
    );
  }, [storeScope, normalizedScope, rawVetoActions]);

  useEffect(() => {
    onActiveCountChange?.(activeItems.length);
  }, [activeItems.length, onActiveCountChange]);

  const hasPending = useMemo(
    () => activeItems.some((item) => item.status === 'pending'),
    [activeItems],
  );

  useEffect(() => {
    if (!open || !hasPending) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, hasPending]);

  if (!open || activeItems.length === 0) return null;

  const handleVeto = async (item: BotVetoActionRecord) => {
    setBusyId(item.id);
    try {
      await cancelVeto(accountScope, item.id, 'user_vetoed_in_needs_you');
      try {
        recordBotOutcome(accountScope, item.botId, 'vetoed');
      } catch {
        // Non-fatal metric update failure
      }
      toast.success(t('agent.bots.trust.queueVetoedToast', { title: item.title }));
    } catch (error) {
      toast.error(t('agent.bots.trust.queueActionFailed', { error: errorMessageOf(error) }));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (item: BotVetoActionRecord) => {
    setBusyId(item.id);
    try {
      if (item.status === 'pending') {
        await approveVetoNow(accountScope, item.id);
        toast.success(t('agent.bots.trust.queueApprovedToast', { title: item.title }));
      }
      try {
        const drained = await drainReadyVetoActions(accountScope);
        if (item.status === 'ready_to_execute') {
          if (drained.errors.length > 0 && drained.executedCount === 0) {
            toast.error(t('agent.bots.trust.queueActionFailed', { error: drained.errors[0] }));
          } else {
            toast.success(
              t('agent.bots.trust.queueDrainedToast', {
                executed: drained.executedCount,
                failed: drained.failedCount,
              }),
            );
          }
        }
      } finally {
        await refreshVetoActions(accountScope).catch(() => undefined);
        await refreshDaemonStatus(accountScope).catch(() => undefined);
      }
    } catch (error) {
      toast.error(t('agent.bots.trust.queueActionFailed', { error: errorMessageOf(error) }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label={t('agent.bots.trust.dockTitle')}
      className={`space-y-2 ${className}`.trim()}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-warning">
          <ShieldAlert size={13} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{t('agent.bots.trust.dockTitle')}</span>
        </div>
        <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning">
          {activeItems.length}
        </span>
      </div>

      <p className="text-xs text-ink-3">{t('agent.bots.trust.dockSubtitle')}</p>

      <div className="space-y-2">
        {activeItems.map((item) => {
          const isPending = item.status === 'pending';
          const isBusy = busyId === item.id;
          const countdown = isPending ? formatVetoCountdown(item.expiresAt, nowMs) : null;
          return (
            <article
              key={item.id}
              className="rounded-xl border border-warning/35 bg-surface-4 p-2.5 shadow-raise"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-2xs font-medium text-primary">
                      {t(ACTION_KIND_KEYS[item.kind])}
                    </span>
                    <span className="truncate text-xs font-semibold text-ink">{item.title}</span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-2">
                    {item.summary}
                  </p>
                </div>

                {isPending && countdown ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning">
                    <Clock size={10} aria-hidden="true" />
                    {countdown.expired
                      ? t('agent.bots.trust.queueExpiredLabel')
                      : t('agent.bots.trust.queueCountdownLabel', { remaining: countdown.label })}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                    {t('agent.bots.trust.queueReadyBadge')}
                  </span>
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
                {isPending ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleVeto(item)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-danger/35 bg-danger/10 px-2 text-xs font-medium text-danger transition hover:bg-danger/20 active:scale-[0.97] disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Ban size={11} aria-hidden="true" />
                    )}
                    <span>{t('agent.bots.trust.queueVetoBtn')}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleRunNow(item)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-ink px-2 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.97] disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Play size={11} aria-hidden="true" />
                  )}
                  <span>
                    {isPending
                      ? t('agent.bots.trust.queueRunNowBtn')
                      : t('agent.bots.trust.queueExecuteReadyBtn')}
                  </span>
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default BotVetoDockSection;
