import { Activity, Rocket } from 'lucide-react';
import { executePreparedExternalAction, readExternalActionSpec } from '../agent/externalWorkActions';
import type {
  NativeDispatchActionRecord,
  NativeExternalEventRecord,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';
import { useT } from '../i18n';

export interface WorkCardPortalPendingDecision {
  action: NativeDispatchActionRecord;
  summary: string;
}

export interface WorkCardPortalTimelineTabProps {
  cardActions: NativeDispatchActionRecord[];
  cardEvents: NativeExternalEventRecord[];
  pendingDecisions: WorkCardPortalPendingDecision[];
  actionBusy: boolean;
  runAction: (action: () => Promise<unknown>) => Promise<void>;
}

export default function WorkCardPortalTimelineTab({
  cardActions,
  cardEvents,
  pendingDecisions,
  actionBusy,
  runAction,
}: WorkCardPortalTimelineTabProps) {
  const t = useT();
  const transitionDispatchAction = useWorkLedger((state) => state.transitionDispatchAction);

  return (
    <div className="space-y-2.5">
      {[...cardActions]
        .sort(
          (a, b) =>
            Number(pendingDecisions.some((item) => item.action.id === b.id))
            - Number(pendingDecisions.some((item) => item.action.id === a.id))
            || b.updatedAt - a.updatedAt,
        )
        .map((act) => {
          const external = readExternalActionSpec(act);
          const isExternal = ['ado_state_write', 'rc_report', 'ado_comment'].includes(act.actionKind);
          const decision = pendingDecisions.find((item) => item.action.id === act.id);
          return (
            <div
              key={act.id}
              data-work-action-id={act.id}
              className="space-y-1.5 rounded-md border border-line bg-surface-3 p-3"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 font-medium text-ink">
                  <Rocket size={12} />
                  {isExternal ? t('agent.portal.timelineKindExternal') : t('agent.portal.timelineKindDispatch')} · {act.actionKind}
                </span>
                <span className="rounded bg-fill-2 px-1.5 py-0.5 text-xs text-ink-2">
                  {act.state}
                </span>
              </div>
              {decision && <p className="whitespace-pre-wrap break-words text-sm text-ink">{decision.summary}</p>}
              {act.state === 'awaiting_approval' && !decision && <p className="text-sm text-warning">{t('agent.portal.timelineStaleRequest')}</p>}
              {act.receiptRef && (
                <div className="text-xs text-success">{t('agent.portal.timelineReceiptLine', { receipt: act.receiptRef })}</div>
              )}
              {act.errorMessage && (
                <div className="text-xs text-danger">{t('agent.portal.timelineErrorLine', { error: act.errorMessage })}</div>
              )}
              {external && <details className="text-xs text-ink-3">
                <summary className="cursor-pointer">{t('agent.portal.timelineSnapshotSummary', { version: external.requirementsVersion })}</summary>
                <div className="mt-1">{t('agent.portal.timelineActorLine', { userId: external.actor.userId, server: external.actor.server })}</div>
                {external.kind === 'ado_state_write'
                  ? <div>{t('agent.portal.timelineAdoStateLine', { id: external.workItemId, rev: external.expectedRevision, expected: external.expectedState, target: external.targetState })}</div>
                  : external.kind === 'ado_comment'
                    ? <><div>{t('agent.portal.timelineAdoCommentLine', { id: external.workItemId })}</div><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap">{external.commentText}</pre></>
                    : <><div>{t('agent.portal.timelineTargetRoomLine', { rid: external.rid })}</div><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap">{external.parts.map((part) => part.text).join('\n\n')}</pre></>}
              </details>}
              {isExternal && ['dispatched', 'verifying_delivery'].includes(act.state) && <button type="button" disabled={actionBusy}
                onClick={() => void runAction(() => executePreparedExternalAction(act.id))}
                className="text-primary hover:underline disabled:opacity-50">{t('agent.portal.verifyDeliveryResultBtn')}</button>}
              {act.state === 'awaiting_approval' && (
                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    disabled={actionBusy || !decision || (isExternal && !external)}
                    onClick={() => void runAction(async () => {
                      if (isExternal) {
                        await executePreparedExternalAction(act.id, true);
                      } else {
                        await transitionDispatchAction({ id: act.id, state: 'prepared', expectedState: 'awaiting_approval' });
                        toast.success(t('agent.portal.toastApprovedQueued'));
                      }
                    })}
                    className="rounded bg-primary px-2 py-0.5 text-xs text-white hover:bg-primary-hover"
                  >
                    {t('agent.portal.approveAndExecuteBtn')}
                  </button>
                  <button
                    disabled={actionBusy}
                    onClick={() => void runAction(() => transitionDispatchAction({
                      id: act.id,
                      state: 'canceled',
                      expectedState: 'awaiting_approval',
                      errorMessage: t('agent.portal.portalCancelReason'),
                    }))}
                    className="rounded bg-fill-2 px-2 py-0.5 text-xs text-ink-3 hover:bg-fill-hover"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              )}
            </div>
          );
        })}

      {cardEvents.map((ev) => (
        <div
          key={ev.id}
          className="space-y-1 rounded-md border border-line bg-surface-3 p-3"
        >
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 font-medium text-ink-2">
              <Activity size={12} />
              {ev.eventType}
            </span>
            <span className="text-xs text-ink-3">
              {ev.correlationTier} · {ev.status}
            </span>
          </div>
          <div className="truncate text-xs text-ink-3">
            {t('agent.portal.eventResourceLine', { key: ev.resourceKey, version: ev.resourceVersion })}
          </div>
          {ev.statusDetail && (
            <div className="text-xs text-ink-3">{ev.statusDetail}</div>
          )}
        </div>
      ))}

      {cardActions.length === 0 && cardEvents.length === 0 && (
        <div className="rounded-md border border-dashed border-line p-6 text-center text-ink-3">
          {t('agent.portal.timelineEmpty')}
        </div>
      )}
    </div>
  );
}
