import { ArrowRight, Bot, RefreshCw, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n';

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
  const effectiveFeatured = showFeatured ? featured : null;
  const busy = syncing || preInvestigatingCount > 0;

  return (
    <section
      aria-label={t('agent.kanban.briefingAria')}
      className="work-control-brief"
      data-tone={featured?.group}
    >
      <div className="flex w-full min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
            <span className="work-control-brief-emblem" aria-hidden="true">
              <Bot size={14} />
            </span>
            <span className="work-brief-counts font-medium text-ink">
              {activeCount > 0
                ? t('agent.kanban.briefActiveCount', { count: activeCount })
                : t('agent.kanban.briefNoActive')}
              {queuedCount > 0 && t('agent.kanban.briefQueuedSuffix', { count: queuedCount })}
              {attentionCount > 1 &&
                t('agent.kanban.briefMoreAttentionSuffix', { count: attentionCount - 1 })}
              {resultsCount > 0 && t('agent.kanban.briefResultsSuffix', { count: resultsCount })}
              {waitingExternalCount > 0 &&
                t('agent.kanban.briefExternalSuffix', { count: waitingExternalCount })}
            </span>

            <span className="inline-flex items-center gap-1.5 rounded-full bg-fill-2 px-2 py-0.5 text-xs text-ink-3">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  busy ? 'bg-primary animate-pulse' : 'bg-emerald-500'
                }`}
              />
              {preInvestigatingCount > 0
                ? t('agent.workPanel.draft.preparingBadge')
                : syncing
                  ? t('agent.workPanel.syncingBadge')
                  : t('agent.workPanel.autoTrackingBadge')}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={onSyncNow}
              title={t('agent.workPanel.syncNowTitle')}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              <RefreshCw size={12} className={busy ? 'animate-spin' : ''} aria-hidden="true" />
              <span>{t('agent.workPanel.syncNowBtn')}</span>
            </button>
            <button
              type="button"
              onClick={onAskButlerReview}
              title={t('agent.workPanel.askButlerInspectTitle')}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-primary/25 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary/15"
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>{t('agent.workPanel.askButlerInspectBtn')}</span>
            </button>
          </div>
        </div>

        {effectiveFeatured && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">
            <div className="min-w-0 flex-1">
              <div className="work-brief-source text-xs font-medium text-ink-3">
                {effectiveFeatured.group === 'attention'
                  ? t('agent.kanban.group.attention')
                  : effectiveFeatured.verifiedRecord
                    ? t('agent.kanban.briefVerified')
                    : t('agent.kanban.briefUnverified')}{' '}
                · {effectiveFeatured.cardTitle}
              </div>
              <p className="mt-0.5 line-clamp-2 text-xs text-ink">{effectiveFeatured.text}</p>
            </div>
            <button
              type="button"
              onClick={effectiveFeatured.onOpen}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover"
            >
              {effectiveFeatured.actionLabel}
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
