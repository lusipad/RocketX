import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock,
  GitBranch,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { WorkInspectionItem } from '../lib/workCardDigest';

export interface WorkInspectionStripProps {
  activeCount: number;
  queuedCount: number;
  attentionCount: number;
  resultsCount: number;
  waitingExternalCount: number;
  syncing: boolean;
  lastSyncedAt: number | null;
  showFeatured?: boolean;
  visibleAttentionIds?: Set<string>;
  visibleResultIds?: Set<string>;
  visibleCardIds?: Set<string>;
  featured: {
    group: string;
    cardTitle: string;
    verifiedRecord: boolean;
    text: string;
    actionLabel: string;
    onOpen: () => void;
  } | null;
  inspectionItems: WorkInspectionItem[];
  onRunInspectionAction: (item: WorkInspectionItem) => void;
  onDismissInspection: (id: string) => void;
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
  showFeatured = true,
  visibleAttentionIds,
  visibleResultIds,
  visibleCardIds,
  featured,
  inspectionItems,
  onRunInspectionAction,
  onDismissInspection,
  onSyncNow,
  onAskButlerReview,
}: WorkInspectionStripProps) {
  const { t } = useI18n();

  const effectiveFeatured = showFeatured ? featured : null;

  // 只呈现列表中无法一眼看出的盲区（如停滞任务、闲置仓库脏改动、未纳管会话/逾期待办），绝不重复紧挨在下方的「需要你」和「结果待看」行
  const extraItems = inspectionItems.filter((item) => {
    if (effectiveFeatured && item.kind === 'needs_decision' && item.title.includes(effectiveFeatured.cardTitle)) {
      return false;
    }
    if (item.kind === 'needs_decision' && item.cardId && visibleAttentionIds?.has(item.cardId)) {
      return false;
    }
    if (item.kind === 'ready_to_close' && item.cardId && visibleResultIds?.has(item.cardId)) {
      return false;
    }
    if (item.kind === 'uncommitted_changes' && item.cardId && visibleCardIds?.has(item.cardId)) {
      return false;
    }
    return true;
  });

  const visibleBlindSpots = extraItems.slice(0, 3);

  return (
    <section
      aria-label={t('agent.kanban.briefingAria')}
      className="work-control-brief"
      data-tone={featured?.group}
    >
      <div className="flex w-full min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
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
                  syncing ? 'bg-primary animate-pulse' : 'bg-emerald-500'
                }`}
              />
              {syncing
                ? t('agent.workPanel.syncingBadge')
                : t('agent.workPanel.autoTrackingBadge')}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={syncing}
              onClick={onSyncNow}
              title={t('agent.workPanel.syncNowTitle')}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              <RefreshCw size={12} className={syncing ? 'animate-spin' : ''} aria-hidden="true" />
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

        {visibleBlindSpots.length > 0 && (
          <div
            role="list"
            aria-label={t('agent.workPanel.inspectionListAria')}
            className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2"
          >
            {visibleBlindSpots.map((item) => {
              const Icon =
                item.kind === 'needs_decision' || (item.kind === 'remote_risk' && item.severity === 'high')
                  ? AlertTriangle
                  : item.kind === 'uncommitted_changes' || item.kind === 'remote_risk'
                    ? GitBranch
                    : item.kind === 'ready_to_close'
                      ? CheckCircle2
                      : Clock;
              const toneClass =
                item.severity === 'high'
                  ? 'border-warning/35 bg-warning/8 text-ink'
                  : 'border-line-soft bg-surface-3/80 text-ink-2';
              return (
                <div
                  key={item.id}
                  role="listitem"
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${toneClass}`}
                >
                  <Icon
                    size={12}
                    className={
                      item.severity === 'high'
                        ? 'shrink-0 text-warning'
                        : item.kind === 'ready_to_close'
                          ? 'shrink-0 text-emerald-500'
                          : 'shrink-0 text-primary'
                    }
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-ink">{item.title}</span>
                  <span className="hidden truncate text-ink-3 md:inline">· {item.detail}</span>
                  <button
                    type="button"
                    onClick={() => onRunInspectionAction(item)}
                    className="ml-0.5 shrink-0 font-medium text-primary hover:underline"
                  >
                    {item.actionLabel}
                  </button>
                  <button
                    type="button"
                    aria-label={t('agent.workPanel.dismissInspectionAria', { title: item.title })}
                    onClick={() => onDismissInspection(item.id)}
                    className="shrink-0 rounded p-0.5 text-ink-3 hover:bg-fill-hover hover:text-ink"
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
