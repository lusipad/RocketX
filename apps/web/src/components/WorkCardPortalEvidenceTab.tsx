import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Plus,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { agentDeviceId } from '../agent/device';
import { observeWorkArtifacts } from '../agent/workArtifacts';
import { evaluateCardCompletionGate } from '../agent/workCoordinator';
import type {
  NativeWorkCard,
  NativeWorkEvidence,
  NativeWorkLink,
  NativeWorkSessionRecord,
  NativeWorkspaceGitSnapshot,
  WorkEvidenceKind,
} from '../platform/desktopCommands';
import { useAuth } from '../stores/auth';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';
import { useT } from '../i18n';

export interface WorkCardPortalEvidenceTabProps {
  card: NativeWorkCard;
  cardLinks: NativeWorkLink[];
  cardSessions: NativeWorkSessionRecord[];
  cardEvidences: NativeWorkEvidence[];
  gitSnapshot: NativeWorkspaceGitSnapshot | null;
  primaryWorkspaceRoot: string;
  actionBusy: boolean;
  runAction: (action: () => Promise<unknown>) => Promise<void>;
}

export default function WorkCardPortalEvidenceTab({
  card,
  cardLinks,
  cardSessions,
  cardEvidences,
  gitSnapshot,
  primaryWorkspaceRoot,
  actionBusy,
  runAction,
}: WorkCardPortalEvidenceTabProps) {
  const t = useT();
  const updateCard = useWorkLedger((state) => state.updateCard);
  const addEvidence = useWorkLedger((state) => state.addEvidence);
  const acceptWork = useWorkLedger((state) => state.acceptWork);

  const [evidenceKind, setEvidenceKind] = useState<WorkEvidenceKind>('test_run');
  const [evidenceTitle, setEvidenceTitle] = useState('');
  const [evidenceSource, setEvidenceSource] = useState('');
  const [evidencePassed, setEvidencePassed] = useState(false);
  const [evidenceCriteria, setEvidenceCriteria] = useState<string[]>([]);
  const [acceptedCriteria, setAcceptedCriteria] = useState<string[]>([]);

  useEffect(() => {
    setEvidenceCriteria([]);
    setAcceptedCriteria([]);
    setEvidenceTitle('');
    setEvidenceSource('');
    setEvidencePassed(false);
  }, [card.id, card.state.requirementsVersion, card.state.contentVersion]);

  const completionGate = useMemo(
    () => evaluateCardCompletionGate(card, cardEvidences),
    [card, cardEvidences],
  );

  const handleRecordEvidence = async () => {
    if (!evidenceTitle.trim() || !evidenceSource.trim() || !evidenceCriteria.length) return;
    const prLink = cardLinks.find((l) => l.kind === 'ado_pr');
    await addEvidence({
      todoId: card.id,
      sessionId: cardSessions[0]?.id ?? null,
      kind: evidenceKind,
      title: evidenceTitle.trim(),
      summary: evidenceSource.trim(),
      headSha: gitSnapshot?.headSha ?? prLink?.headSha ?? null,
      workspaceRoot: primaryWorkspaceRoot || null,
      webUrl: prLink?.webUrl ?? null,
      passed: evidencePassed,
      criterionIds: evidenceCriteria,
      requirementsVersion: card.state.requirementsVersion ?? 0,
      contentVersion: card.state.contentVersion ?? 0,
    });
    setEvidenceTitle('');
    setEvidenceSource('');
    setEvidenceCriteria([]);
    setEvidencePassed(false);
    toast.success(t('agent.portal.toast.recordedEvidence'));
  };

  const handleAccept = async () => {
    await observeWorkArtifacts(card.id);
    await acceptWork(card.id, {
      actorId: useAuth.getState().user?._id ?? `local:${agentDeviceId()}`,
      criterionIds: acceptedCriteria,
      requirementsVersion: card.state.requirementsVersion ?? 0,
      contentVersion: card.state.contentVersion ?? 0,
    });
    toast.success(t('agent.portal.toast.acceptedAndDone'));
  };

  return (
    <div className="space-y-3">
      <p className="text-sm leading-relaxed text-ink-3">{t('agent.portal.evidenceTabDesc')}</p>
      {cardEvidences.length === 0 && <div className="rounded-xl border border-dashed border-line p-6 text-sm text-ink-3">{t('agent.portal.evidenceEmpty')}</div>}
      <details className="rounded-lg border border-line p-3">
        <summary className="cursor-pointer text-sm text-ink-3">{t('agent.portal.acceptanceManagementSummary')}</summary>
        <div className="mt-3 space-y-3">
          <div
            className={`rounded-md border p-3 ${
              completionGate.canMarkDone
                ? 'border-success/30 bg-success/10 text-success'
                : 'border-warning/30 bg-warning/10 text-warning'
            }`}
          >
            <div className="inline-flex items-center gap-1 font-medium">
              {completionGate.canMarkDone ? (
                <ShieldCheck size={14} />
              ) : (
                <ShieldAlert size={14} />
              )}
              {t('agent.portal.completionGateTitle')}
            </div>
            <div className="mt-1 text-xs">{completionGate.reason}</div>
            <div className="mt-2 text-ink-2">{t('agent.portal.manualAcceptHint')}</div>
            <fieldset className="mt-2 space-y-1" disabled={actionBusy || card.state.stage === 'done'}>
              <legend className="font-medium">{t('agent.portal.manualAcceptLegend')}</legend>
              {card.state.acceptance.map((criterion) => <label key={criterion} className="flex items-start gap-2 text-ink">
                <input type="checkbox" aria-label={t('agent.portal.acceptCriterionAria', { criterion })} checked={acceptedCriteria.includes(criterion)}
                  onChange={(e) => setAcceptedCriteria((current) => e.target.checked ? [...current, criterion] : current.filter((item) => item !== criterion))} />
                {criterion}
              </label>)}
            </fieldset>
            {card.state.stage !== 'done' && <button type="button"
              disabled={actionBusy || !card.state.acceptance.length || card.state.waitState !== 'none' || !card.state.acceptance.every((criterion) => acceptedCriteria.includes(criterion) || completionGate.validEvidences.some((e) => e.criterionIds?.includes(criterion))) || !acceptedCriteria.length}
              onClick={() => void runAction(handleAccept)}
              className="mt-2 inline-flex items-center gap-1 rounded bg-surface-4 px-2.5 py-1 text-ink disabled:opacity-50">
              <CheckCircle2 size={12} />{t('agent.portal.acceptSelectedAndDoneBtn')}
            </button>}
            <button type="button" disabled={actionBusy || (card.state.requirementsVersion ?? 0) === 0}
              onClick={() => void runAction(async () => { await updateCard(card.id, { rework: true, stage: 'in_progress', waitState: 'none', waitReason: null, expectedRequirementsVersion: card.state.requirementsVersion ?? 0, expectedContentVersion: card.state.contentVersion ?? 0 }); toast.success(t('agent.portal.reworkSuccessToast')); })}
              className="mt-2 block text-primary hover:underline disabled:opacity-50">{t('agent.portal.reworkBtn')}</button>
          </div>

          <div className="space-y-2 rounded-md border border-line bg-surface-3 p-3">
            <div className="font-medium text-ink-2">{t('agent.portal.recordNewEvidenceTitle')}</div>
            <div className="flex gap-1.5">
              <select
                value={evidenceKind}
                onChange={(e) => setEvidenceKind(e.target.value as WorkEvidenceKind)}
                className="rounded border border-line bg-surface-4 px-2 py-1 text-xs text-ink"
              >
                <option value="test_run">{t('agent.portal.evidenceKind.test_run')}</option>
                <option value="ci_build">{t('agent.portal.evidenceKind.ci_build')}</option>
                <option value="pr_status">{t('agent.portal.evidenceKind.pr_status')}</option>
                <option value="diff_check">{t('agent.portal.evidenceKind.diff_check')}</option>
                <option value="manual_note">{t('agent.portal.evidenceKind.manual_note')}</option>
              </select>
              <input
                value={evidenceTitle}
                onChange={(e) => setEvidenceTitle(e.target.value)}
                aria-label={t('agent.portal.evidenceTitleAria')}
                placeholder={t('agent.portal.evidenceTitlePlaceholder')}
                className="min-w-0 flex-1 rounded border border-line bg-surface-4 px-2 py-1 text-xs text-ink"
              />
            </div>
            <textarea aria-label={t('agent.portal.evidenceSourceAria')} value={evidenceSource} onChange={(e) => setEvidenceSource(e.target.value)} rows={3}
              placeholder={t('agent.portal.evidenceSourcePlaceholder')}
              className="w-full rounded border border-line bg-surface-4 p-2 text-ink" />
            <fieldset className="space-y-1">
              <legend className="text-ink-2">{t('agent.portal.coveredCriteriaLegend')}</legend>
              {card.state.acceptance.map((criterion) => <label key={criterion} className="flex items-start gap-2 text-ink">
                <input type="checkbox" aria-label={t('agent.portal.coverCriterionAria', { criterion })} checked={evidenceCriteria.includes(criterion)}
                  onChange={(e) => setEvidenceCriteria((current) => e.target.checked ? [...current, criterion] : current.filter((item) => item !== criterion))} />
                {criterion}
              </label>)}
            </fieldset>
            <label className="flex items-center gap-2 text-ink"><input type="checkbox" checked={evidencePassed} onChange={(e) => setEvidencePassed(e.target.checked)} />{t('agent.portal.checkedPassedCheckbox')}</label>
            <div className="flex justify-end">
              <button
                disabled={actionBusy || !evidenceTitle.trim() || !evidenceSource.trim() || !evidenceCriteria.length}
                onClick={() => void runAction(handleRecordEvidence)}
                className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-white hover:bg-primary-hover disabled:opacity-50"
              >
                <Plus size={12} /> {t('agent.portal.recordEvidenceBtn')}
              </button>
            </div>
          </div>
        </div>
      </details>

      <div className="space-y-1.5">
        {cardEvidences.map((ev) => (
          <div
            key={ev.id}
            className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface-3 px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className={ev.stale ? 'line-through text-ink-3' : 'font-medium text-ink'}>
                {ev.title}
              </div>
              <div className="mt-0.5 text-xs text-ink-3">
                {t('agent.portal.evidenceTypeAndVersion', {
                  kind: ev.kind,
                  reqVer: ev.requirementsVersion ?? '?',
                  contentVer: ev.contentVersion ?? '?',
                })}
                {ev.headSha ? ` · SHA @${ev.headSha.slice(0, 7)}` : ''}
              </div>
              {ev.summary && <div className="mt-1 whitespace-pre-wrap text-ink-3">{ev.summary}</div>}
              {!!ev.criterionIds?.length && <div className="mt-1 text-ink-3">{t('agent.portal.evidenceCriteriaLine', { criteria: ev.criterionIds.join(t('agent.common.listSep')) })}</div>}
              {ev.acceptedBy && <div className="mt-1 text-ink-3">{t('agent.portal.evidenceAcceptedByLine', { actor: ev.acceptedBy })}</div>}
            </div>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${
                ev.stale
                  ? 'bg-warning/15 text-warning'
                  : ev.passed
                    ? 'bg-success/15 text-success'
                    : 'bg-danger/15 text-danger'
              }`}
            >
              {ev.stale ? t('agent.portal.evidenceBadgeStale', { reason: ev.staleReason ?? '' }) : ev.kind === 'manual_note' || ev.kind === 'agent_report' ? t('agent.portal.evidenceBadgeReference') : ev.passed ? t('agent.portal.passedLabel') : t('agent.portal.failedLabel')}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
