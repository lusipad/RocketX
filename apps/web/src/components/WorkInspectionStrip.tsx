import { ArrowRight, RefreshCw, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import PartnerAvatar from './PartnerAvatar';
import { useChiefIdentity } from './useChiefIdentity';

export interface WorkInspectionStripProps {
  activeCount: number;
  queuedCount: number;
  attentionCount: number;
  resultsCount: number;
  waitingExternalCount: number;
  syncing: boolean;
  preInvestigatingCount?: number;
  showFeatured?: boolean;
  featured: {
    group: string;
    cardTitle: string;
    verifiedRecord: boolean;
    text: string;
    actionLabel: string;
    onOpen: () => void;
  } | null;
  onSyncNow: () => void;
  onAskButlerReview: () => void;
}

export default function WorkInspectionStrip({
  activeCount,
  queuedCount,
  attentionCount,
  resultsCount,
  waitingExternalCount,
  syncing,
  preInvestigatingCount = 0,
  showFeatured = true,
  featured,
  onSyncNow,
  onAskButlerReview,
}: WorkInspectionStripProps) {
  const { t } = useI18n();
  const chief = useChiefIdentity(useAuth(() => resolveButlerAccountScope()));
  const effectiveFeatured = showFeatured ? featured : null;
  const busy = syncing || preInvestigatingCount > 0;

  const counts = [
    attentionCount > 0 && t('agent.kanban.briefAttention', { count: attentionCount }),
    resultsCount > 0 && t('agent.kanban.briefResults', { count: resultsCount }),
    activeCount > 0 && t('agent.kanban.briefProgress', { count: activeCount }),
    queuedCount > 0 && t('agent.kanban.briefPending', { count: queuedCount }),
    waitingExternalCount > 0 && t('agent.kanban.briefWaiting', { count: waitingExternalCount }),
  ].filter(Boolean);

  return (
    <section aria-label={t('agent.kanban.briefingAria')} className="work-control-brief">
      <div className="flex w-full min-w-0 items-center gap-2.5">
        <span title={chief.name}><PartnerAvatar {...chief} size={32} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold leading-snug text-ink">{counts[0] || t('agent.kanban.briefNoActive')}</div>
          {counts.length > 1 && <div className="mt-0.5 text-xs text-ink-2">{counts.slice(1).join(' · ')}</div>}
          {busy && <div role="status" className="text-xs text-ink-3">
            {t(preInvestigatingCount ? 'agent.workPanel.draft.preparingBadge' : 'agent.workPanel.syncingBadge')}
          </div>}
        </div>
        <div className="work-brief-actions">
          <button type="button" disabled={busy} onClick={onSyncNow} aria-label={t('agent.workPanel.syncNowBtn')}
            title={t('agent.workPanel.syncNowTitle')} className="work-first-view-button disabled:opacity-60">
            <RefreshCw size={14} className={busy ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />
            <span>{t('agent.workPanel.syncNowBtn')}</span>
          </button>
          <button type="button" onClick={onAskButlerReview} title={t('agent.workPanel.askButlerInspectTitle')}
            aria-label={t('agent.workPanel.askButlerInspectBtn')} className="work-first-secondary-button">
            <Sparkles size={14} className="text-primary" aria-hidden="true" />
            <span>{t('agent.workPanel.askButlerInspectBtn')}</span>
          </button>
        </div>
      </div>
      {effectiveFeatured && (
        <div className="flex items-center gap-2 border-t border-line-soft pt-2.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-ink">{effectiveFeatured.cardTitle}</div>
            {effectiveFeatured.text && effectiveFeatured.text !== effectiveFeatured.cardTitle &&
              <p className="mt-0.5 line-clamp-2 break-words text-xs leading-relaxed text-ink-2">{effectiveFeatured.text}</p>}
          </div>
          <button type="button" onClick={effectiveFeatured.onOpen}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-primary hover:bg-primary-light">
            {effectiveFeatured.actionLabel}<ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}
