import { useMemo, useState } from 'react';
import { useT } from '../i18n';
import {
  applyWorkMethodChoice,
  authorizeWorkMethodAsRoutine,
  createWorkFromSavedMethod,
  hasVerifiedWorkMethodTrial,
  pauseWorkMethodRoutine,
  proposeWorkMethodFromCorrection,
  revokeWorkMethodRoutine,
} from '../agent/workMethods';
import { evaluateCardCompletionGate } from '../agent/workCoordinator';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useRoutines } from '../stores/routines';
import { toast } from '../stores/toast';
import { useWorkLedger } from '../stores/workLedger';

export default function WorkMethodReuse({ workId, projectKey, workspaceRoot, onSelectWork }: {
  workId?: string | null; projectKey?: string | null; workspaceRoot?: string | null; onSelectWork?: (workId: string) => void;
}) {
  const t = useT();
  const cards = useWorkLedger((s) => s.cards);
  const evidences = useWorkLedger((s) => s.evidences);
  const routines = useRoutines((s) => s.routines);
  const card = cards.find((c) => c.id === workId);
  const canSave = Boolean(card?.done && card.state.acceptance.length && evaluateCardCompletionGate(card, evidences).canMarkDone);
  const methods = routines.filter((r) => r.workTemplate?.accountScope === resolveButlerAccountScope()
    && (!r.workTemplate.projectKey || r.workTemplate.projectKey === projectKey)
    && (!r.workTemplate.roomId || r.workTemplate.roomId === card?.rid));
  const activeMethods = methods.filter((m) => m.workTemplate?.lifecycleState !== 'revoked' && m.workTemplate?.lifecycleState !== 'paused');
  const proposal = useMemo(
    () => (canSave && card ? proposeWorkMethodFromCorrection({ card, evidences }) : null),
    [canSave, card, evidences],
  );
  const [mode, setMode] = useState<'closed' | 'save' | 'use'>('closed');
  const [name, setName] = useState('');
  const [inputs, setInputs] = useState('');
  const [steps, setSteps] = useState('');
  const [failure, setFailure] = useState('');
  const [methodId, setMethodId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (mode === 'save' && workId) {
        applyWorkMethodChoice({
          scope: 'trial',
          workId,
          draft: {
            name,
            inputs,
            steps,
            failureHandling: failure,
            roomId: proposal?.roomId ?? null,
            allowedActions: proposal?.allowedActions,
          },
          workspaceRoot: workspaceRoot ?? '',
        });
        toast.success(t('agent.methodReuse.savedSuccess'));
      } else {
        const created = await createWorkFromSavedMethod(methodId, name, inputs, { projectKey, workspaceRoot, roomId: card?.rid });
        onSelectWork?.(created.id);
        toast.success(t('agent.methodReuse.createdSuccess'));
      }
      setMode('closed');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <section aria-label={t('agent.methodReuse.title')} className="space-y-2 rounded-xl border border-line p-3 text-xs">
    <strong className="text-ink">{t('agent.methodReuse.title')}</strong>
    <p className="text-ink-3">{proposal ? proposal.summarySentence : t('agent.methodReuse.desc')}</p>
    <div className="flex flex-wrap gap-2">
      {canSave && <button type="button" onClick={() => {
        setMode('save');
        setName(proposal?.draft.name ?? card?.title ?? '');
        setInputs(proposal?.draft.inputs ?? '');
        setSteps(proposal?.draft.steps ?? '');
        setFailure(proposal?.draft.failureHandling ?? '');
        setError('');
      }} className="text-primary hover:underline">{t('agent.methodReuse.saveTemplateBtn')}</button>}
      {activeMethods.length > 0 && <button type="button" onClick={() => { setMode('use'); setMethodId(activeMethods[0].id); setName(''); setInputs(''); setError(''); }} className="text-primary hover:underline">{t('agent.methodReuse.createFromMethodBtn')}</button>}
      {!canSave && methods.length === 0 && <span className="text-ink-3">{t('agent.methodReuse.emptyHint')}</span>}
    </div>
    {methods.length > 0 && <details className="text-ink-3"><summary className="cursor-pointer">{t('agent.methodReuse.savedSummary', { count: methods.length })}</summary><ul className="mt-2 space-y-2">{methods.map((method) => {
      const tpl = method.workTemplate!;
      const state = tpl.lifecycleState ?? 'trial';
      return <li key={method.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-3/60 px-2 py-1.5">
        <div className="min-w-0 flex-1 space-y-0.5">
          <span className="break-all text-ink">{t('agent.methodReuse.sourceWorkLine', { name: method.name, sourceWorkId: tpl.sourceWorkId })}</span>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
            <span>{t(`agent.methodReuse.lifecycle.${state}` as 'agent.methodReuse.lifecycle.trial')}</span>
            {tpl.projectKey && <span>· {tpl.projectKey}</span>}
            {tpl.roomId && <span>· {t('agent.methodReuse.roomBoundBadge')}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {state === 'trial' && hasVerifiedWorkMethodTrial(tpl, cards, evidences) && (
            <button type="button" onClick={() => {
              try {
                authorizeWorkMethodAsRoutine(method.id, { trigger: { kind: 'event', eventType: 'work_card_blocked' } });
                toast.success(t('agent.methodReuse.toastAuthorized'));
              } catch (err) {
                toast.error(err instanceof Error ? err.message : String(err));
              }
            }} className="text-primary hover:underline">{t('agent.methodReuse.authorizeRoutineBtn')}</button>
          )}
          {state === 'authorized_routine' && (
            <button type="button" onClick={() => { pauseWorkMethodRoutine(method.id); toast.info(t('agent.methodReuse.toastPaused')); }} className="text-ink-2 hover:underline">{t('agent.methodReuse.pauseBtn')}</button>
          )}
          {state !== 'revoked' && (
            <button type="button" onClick={() => { revokeWorkMethodRoutine(method.id); toast.info(t('agent.methodReuse.toastRevoked')); }} className="text-warning hover:underline">{t('agent.methodReuse.revokeBtn')}</button>
          )}
          <button type="button" onClick={() => { useRoutines.getState().removeRoutine(method.id); if (methodId === method.id) setMode('closed'); }} className="shrink-0 text-danger hover:underline">{t('agent.methodReuse.deleteMethodAria', { name: method.name })}</button>
        </div>
      </li>;
    })}</ul></details>}
    {mode !== 'closed' && <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-2">
      {mode === 'use' && <label className="block">{t('agent.methodReuse.savedMethodLabel')}<select aria-label={t('agent.methodReuse.savedMethodLabel')} className="ml-2 rounded border border-line bg-surface-4 p-1" value={methodId} onChange={(e) => setMethodId(e.target.value)}>{activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
      <label className="block">{mode === 'save' ? t('agent.methodReuse.methodNameLabel') : t('agent.methodReuse.newWorkNameLabel')}<input aria-label={mode === 'save' ? t('agent.methodReuse.methodNameLabel') : t('agent.methodReuse.newWorkNameLabel')} required value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded border border-line bg-surface-4 p-2" /></label>
      <label className="block">{mode === 'save' ? t('agent.methodReuse.inputsSaveLabel') : t('agent.methodReuse.inputsUseLabel')}<textarea aria-label={mode === 'save' ? t('agent.methodReuse.inputsSaveLabel') : t('agent.methodReuse.inputsUseLabel')} required value={inputs} onChange={(e) => setInputs(e.target.value)} className="mt-1 w-full rounded border border-line bg-surface-4 p-2" /></label>
      {mode === 'save' && <>
        <label className="block">{t('agent.methodReuse.reusableStepsLabel')}<textarea aria-label={t('agent.methodReuse.reusableStepsLabel')} required value={steps} onChange={(e) => setSteps(e.target.value)} className="mt-1 w-full rounded border border-line bg-surface-4 p-2" /></label>
        <label className="block">{t('agent.methodReuse.failureHandlingLabel')}<textarea aria-label={t('agent.methodReuse.failureHandlingLabel')} required value={failure} onChange={(e) => setFailure(e.target.value)} className="mt-1 w-full rounded border border-line bg-surface-4 p-2" /></label>
      </>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy} className="rounded bg-primary px-3 py-1.5 text-white disabled:opacity-50">{busy ? t('agent.methodReuse.submitting') : mode === 'save' ? t('agent.methodReuse.submitSave') : t('agent.methodReuse.submitCreate')}</button>
        {mode === 'save' && (
          <button type="button" disabled={busy} onClick={() => { setMode('closed'); toast.info(t('agent.methodReuse.toastOnlyOnce')); }} className="rounded border border-line bg-surface-3 px-2.5 py-1.5 text-ink-2 hover:bg-fill-hover">{t('agent.methodReuse.onlyThisTimeBtn')}</button>
        )}
        <button type="button" disabled={busy} onClick={() => setMode('closed')} className="text-ink-3">{t('common.cancel')}</button>
      </div>
    </form>}
  </section>;
}
