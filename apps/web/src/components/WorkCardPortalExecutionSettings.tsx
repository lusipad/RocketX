import { useEffect, useState } from 'react';
import {
  PauseCircle,
  PlayCircle,
  Plus,
} from 'lucide-react';
import { pauseCardAcpWorkflow } from '../agent/superAgentBridge';
import { observeWorkArtifacts } from '../agent/workArtifacts';
import type {
  NativeWorkCard,
  WorkCardAutonomyMode,
  WorkCardStage,
} from '../platform/desktopCommands';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';
import WorkMethodReuse from './WorkMethodReuse';
import { useT, type MessageKey } from '../i18n';

export const STAGE_ITEMS: { key: WorkCardStage; labelKey: MessageKey }[] = [
  { key: 'triage', labelKey: 'agent.kanban.stage.triage' },
  { key: 'ready', labelKey: 'agent.kanban.stage.ready' },
  { key: 'in_progress', labelKey: 'agent.kanban.stage.in_progress' },
  { key: 'verifying', labelKey: 'agent.kanban.stage.verifying' },
  { key: 'done', labelKey: 'agent.kanban.stage.done' },
];

export const WAIT_STATE_LABELS: Record<string, MessageKey> = {
  none: 'agent.portal.waitState.none',
  waiting_input: 'agent.portal.waitState.waiting_input',
  waiting_approval: 'agent.portal.waitState.waiting_approval',
  waiting_external: 'agent.portal.waitState.waiting_external',
  blocked: 'agent.portal.waitState.blocked',
  paused: 'agent.portal.waitState.paused',
  canceled: 'agent.portal.waitState.canceled',
};

export interface WorkCardPortalExecutionSettingsProps {
  card: NativeWorkCard;
  isFollowed: boolean;
  canStopExecution: boolean;
  primaryWorkspaceRoot: string;
  goalDraft: string;
  actionBusy: boolean;
  runAction: (action: () => Promise<unknown>) => Promise<void>;
  onEnrollBriefing: () => Promise<void>;
  onSelectWork?: (workId: string) => void;
}

export default function WorkCardPortalExecutionSettings({
  card,
  isFollowed,
  canStopExecution,
  primaryWorkspaceRoot,
  goalDraft,
  actionBusy,
  runAction,
  onEnrollBriefing,
  onSelectWork,
}: WorkCardPortalExecutionSettingsProps) {
  const t = useT();
  const updateCard = useWorkLedger((state) => state.updateCard);
  const moveCardStage = useWorkLedger((state) => state.moveCardStage);
  const pauseCardAutomation = useWorkLedger((state) => state.pauseCardAutomation);
  const resumeCardAutomation = useWorkLedger((state) => state.resumeCardAutomation);

  const [newAcceptance, setNewAcceptance] = useState('');
  const [waitReasonDraft, setWaitReasonDraft] = useState(card.state.waitReason ?? '');

  useEffect(() => {
    setWaitReasonDraft(card.state.waitReason ?? '');
  }, [card.id, card.state.waitReason]);

  const budgetRatio = Math.min(
    100,
    Math.round(
      (card.state.autoTurnsUsed / Math.max(1, card.state.maxAutoTurns)) * 100,
    ),
  );

  const handleMoveStage = async (stage: WorkCardStage) => {
    if (stage === 'done') {
      await observeWorkArtifacts(card.id);
      await updateCard(card.id, {
        stage,
        expectedRequirementsVersion: card.state.requirementsVersion ?? 0,
        expectedContentVersion: card.state.contentVersion ?? 0,
      });
      toast.success(t('agent.portal.toast.acceptedVersionDone'));
      return;
    }
    const res = await moveCardStage(card.id, stage);
    if (!res.ok) {
      toast.error(res.error || t('agent.portal.toast.cannotMoveStage'));
      return;
    }
    const stageKey = STAGE_ITEMS.find((s) => s.key === stage)?.labelKey;
    toast.success(
      t('agent.portal.toast.movedStage', { stage: stageKey ? t(stageKey) : stage }),
    );
  };

  const handleAddAcceptance = async () => {
    const trimmed = newAcceptance.trim();
    if (!trimmed) return;
    await updateCard(card.id, {
      acceptance: [...card.state.acceptance, trimmed],
      expectedRequirementsVersion: card.state.requirementsVersion ?? 0,
    });
    setNewAcceptance('');
    toast.success(t('agent.portal.toast.addedAcceptance'));
  };

  const handleRemoveAcceptance = async (index: number) => {
    await updateCard(card.id, {
      acceptance: card.state.acceptance.filter((_, idx) => idx !== index),
      expectedRequirementsVersion: card.state.requirementsVersion ?? 0,
    });
  };

  return (
    <>
      <details className="rounded-md border border-line bg-surface-3 p-3">
        <summary className="cursor-pointer font-medium text-ink-2">{t('agent.portal.manageFollowAndStageSummary')}</summary>
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-1">{STAGE_ITEMS.map((stage) => <button key={stage.key} disabled={actionBusy || card.state.stage === stage.key} onClick={() => void runAction(() => handleMoveStage(stage.key))} className={`rounded px-2 py-1 ${card.state.stage === stage.key ? 'bg-primary text-white' : 'bg-fill-2 text-ink-2 hover:bg-fill-hover'}`}>{t(stage.labelKey)}</button>)}</div>
          {isFollowed && <button type="button" disabled={actionBusy} onClick={() => void runAction(() => card.state.waitState === 'paused' ? resumeCardAutomation(card.id) : pauseCardAutomation(card.id))} className="inline-flex items-center gap-1 text-primary disabled:opacity-50">
            {card.state.waitState === 'paused' ? <><PlayCircle size={12} />{t('agent.portal.resumeAutoFollow')}</> : <><PauseCircle size={12} />{t('agent.portal.pauseAutoFollow')}</>}
          </button>}
          {canStopExecution && <div className="space-y-2 text-ink-3"><p>{t('agent.portal.activeTurnHint')}</p><button type="button" disabled={actionBusy} className="text-warning hover:underline disabled:opacity-50" onClick={() => void runAction(async () => { await pauseCardAcpWorkflow(card.id, t('agent.portal.userTookOverReason')); toast.success(t('agent.portal.handoffPausedToast')); })}>{t('agent.portal.takeOverAndStopBtn')}</button></div>}
          <WorkMethodReuse workId={card.id} projectKey={card.state.projectKey} workspaceRoot={primaryWorkspaceRoot} onSelectWork={onSelectWork} />
          {/* 分级自主与轮次预算 */}
          <div className="rounded-md border border-line bg-surface-3 p-3">
            <div className="flex items-center justify-between">
              <span className="font-medium text-ink-2">{t('agent.portal.autonomyAndBudgetHeading')}</span>
              <select
                value={card.state.autonomyMode}
                onChange={(e) =>
                  void updateCard(card.id, {
                    autonomyMode: e.target.value as WorkCardAutonomyMode,
                  }).then(() => toast.success(t('agent.portal.toastUpdatedAutonomy')))
                }
                className="rounded border border-line bg-surface-4 px-2 py-0.5 text-xs text-ink"
              >
                <option value="readonly">{t('agent.portal.autonomyReadonlyOption')}</option>
                <option value="confirm">{t('agent.portal.autonomyConfirmOption')}</option>
                <option value="autonomous">{t('agent.portal.autonomyAutonomousOption')}</option>
              </select>
            </div>
            <div className="mt-2 flex items-center justify-between text-xs text-ink-3">
              <span>
                {t('agent.portal.autoTurnsUsed', { used: card.state.autoTurnsUsed, max: card.state.maxAutoTurns })}
              </span>
              {card.state.autoTurnsUsed > 0 && (
                <button
                  onClick={() =>
                    void updateCard(card.id, {
                      autoTurnsUsed: 0,
                      consecutiveFailures: 0,
                    }).then(() => toast.success(t('agent.portal.toastResetBudget')))
                  }
                  className="text-primary hover:underline"
                >
                  {t('agent.portal.resetQuotaBtn')}
                </button>
              )}
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-fill-2">
              <div
                className={`h-full transition-all ${
                  budgetRatio >= 100 ? 'bg-warning' : 'bg-primary'
                }`}
                style={{ width: `${budgetRatio}%` }}
              />
            </div>
            <label className="mt-2 block text-ink-3">{t('agent.portal.maxAutoTurnsLabel')}
              <input aria-label={t('agent.portal.maxAutoTurnsLabel')} type="number" min={1} max={20} value={card.state.maxAutoTurns}
                onChange={(e) => { const count = Number(e.target.value); if (Number.isInteger(count) && count >= 1 && count <= 20) void runAction(() => updateCard(card.id, { maxAutoTurns: count })); }}
                className="ml-2 w-16 rounded border border-line bg-surface-4 px-2 py-1 text-ink" />
            </label>
            <label className="mt-2 block text-ink-3">{t('agent.portal.deadlineLabel')}
              <input aria-label={t('agent.portal.deadlineLabel')} type="datetime-local"
                value={card.state.deadlineAt ? new Date(card.state.deadlineAt - new Date(card.state.deadlineAt).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ''}
                onChange={(e) => void runAction(() => updateCard(card.id, { deadlineAt: e.target.value ? new Date(e.target.value).getTime() : null }))}
                className="mt-1 block w-full rounded border border-line bg-surface-4 px-2 py-1 text-ink" />
            </label>
            <p className="mt-2 text-ink-3">{t('agent.portal.budgetHint')}</p>
          </div>
        </div>
      </details>

      {/* 验收清单 */}
      <details className="rounded-md border border-line bg-surface-3 p-3">
        <summary className="cursor-pointer font-medium text-ink-2">{t('agent.portal.editAcceptanceSummary')}</summary>
        <div className="mt-3 space-y-2">
          <div className="font-medium text-ink-2">
            {t('agent.portal.acceptanceEditTitle')}
          </div>
          <div className="space-y-1">
            {card.state.acceptance.map((item, idx) => (
              <div
                key={`${idx}-${item}`}
                className="flex items-center justify-between gap-2 rounded bg-surface-4 px-2 py-1"
              >
                <span className="text-ink">• {item}</span>
                <button
                  disabled={card.state.acceptance.length === 1 && (card.state.requirementsVersion ?? 0) > 0}
                  onClick={() => void runAction(() => handleRemoveAcceptance(idx))}
                  className="text-ink-3 hover:text-danger"
                >
                  {t('agent.portal.removeBtn')}
                </button>
              </div>
            ))}
            {card.state.acceptance.length === 0 && (
              <div className="text-ink-3">{t('agent.portal.noExplicitAcceptance')}</div>
            )}
          </div>
          <div className="flex gap-1.5">
            <input
              value={newAcceptance}
              onChange={(e) => setNewAcceptance(e.target.value)}
              placeholder={t('agent.portal.newAcceptancePlaceholder')}
              className="flex-1 rounded border border-line bg-surface-4 px-2 py-1 text-xs text-ink"
            />
            <button
              onClick={() => void runAction(handleAddAcceptance)}
              className="inline-flex items-center gap-0.5 rounded bg-fill-2 px-2 py-1 text-ink-2 hover:bg-fill-hover"
            >
              <Plus size={12} /> {t('common.add')}
            </button>
          </div>
          {(card.state.requirementsVersion ?? 0) === 0 && <button type="button"
            disabled={actionBusy || !goalDraft.trim() || !card.state.acceptance.length}
            onClick={() => void runAction(onEnrollBriefing)}
            className="rounded bg-primary px-2 py-1 text-white disabled:opacity-50">{t('agent.portal.enrollButlerBtn')}</button>}
        </div>
      </details>

      <details className="rounded-md border border-line bg-surface-3 p-3">
        <summary className="cursor-pointer font-medium text-ink-2">{t('agent.portal.waitAndRecheckSummary')}</summary>
        <div className="mt-3 space-y-2">
          <div className="text-ink-3">{t('agent.portal.currentWaitLine', { label: t(WAIT_STATE_LABELS[card.state.waitState] ?? 'agent.portal.waitState.unknown'), reasonSuffix: card.state.waitReason ? ` · ${card.state.waitReason}` : '' })}</div>
          <input aria-label={t('agent.portal.waitReasonAria')} value={waitReasonDraft} onChange={(e) => setWaitReasonDraft(e.target.value)} placeholder={t('agent.portal.waitReasonPlaceholder')} className="w-full rounded border border-line bg-surface-4 px-2 py-1 text-ink" />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={actionBusy || !waitReasonDraft.trim()} onClick={() => void runAction(() => updateCard(card.id, { waitState: 'waiting_input', waitReason: waitReasonDraft.trim() }))}>{t('agent.portal.markWaitingInputBtn')}</button>
            <button type="button" disabled={actionBusy || !waitReasonDraft.trim()} onClick={() => void runAction(() => updateCard(card.id, { waitState: 'waiting_external', waitReason: waitReasonDraft.trim() }))}>{t('agent.portal.markWaitingExternalBtn')}</button>
            <button type="button" disabled={actionBusy || card.state.waitState === 'none'} onClick={() => void runAction(() => updateCard(card.id, { waitState: 'none', waitReason: null }))}>{t('agent.portal.clearWaitBtn')}</button>
            <button type="button" disabled={actionBusy || card.state.waitState === 'canceled'} onClick={() => void runAction(() => updateCard(card.id, { waitState: 'canceled', waitReason: t('agent.portal.userCanceledFollowReason'), nextCheckAt: null }))}>{t('agent.portal.cancelFollowBtn')}</button>
          </div>
          <label className="block text-ink-3">{t('agent.portal.nextCheckLabel')}
            <input aria-label={t('agent.portal.nextCheckLabel')} type="datetime-local" value={card.state.nextCheckAt ? new Date(card.state.nextCheckAt - new Date(card.state.nextCheckAt).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ''}
              onChange={(e) => void runAction(() => updateCard(card.id, { nextCheckAt: e.target.value ? new Date(e.target.value).getTime() : null }))}
              className="mt-1 block w-full rounded border border-line bg-surface-4 px-2 py-1 text-ink" />
          </label>
        </div>
      </details>
    </>
  );
}
