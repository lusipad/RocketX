import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Inbox,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  analyzeRemoteCandidateWithButler,
  importRemoteCandidateToWorkCard,
} from '../agent/workRemoteRadar';
import { useI18n } from '../i18n';
import type { RemoteRadarSummary, RemoteWorkItemCandidate } from '../lib/workRemoteRadar';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';

type RemoteFilterKey = 'all' | 'review' | 'risks' | 'assigned';

export interface WorkRemoteRadarDrawerProps {
  summary: RemoteRadarSummary;
  syncing: boolean;
  onRefresh: () => void;
  onSelectWork: (cardId: string) => void;
  onClose: () => void;
}

export default function WorkRemoteRadarDrawer({
  summary,
  syncing,
  onRefresh,
  onSelectWork,
  onClose,
}: WorkRemoteRadarDrawerProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<RemoteFilterKey>('all');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const visibleCandidates = useMemo(() => {
    const base = summary.items.filter((item) => !item.isClosed);
    switch (filter) {
      case 'review':
        return base.filter(
          (item) => item.relation === 'review_requested' || item.anomaly === 'review_needed',
        );
      case 'risks':
        return base.filter(
          (item) =>
            item.anomaly === 'ci_failed' ||
            item.anomaly === 'changes_requested' ||
            item.anomaly === 'overdue',
        );
      case 'assigned':
        return base.filter((item) => item.relation === 'assigned' || item.relation === 'mine');
      default:
        return base;
    }
  }, [summary.items, filter]);

  const counts = useMemo(() => {
    const open = summary.items.filter((item) => !item.isClosed);
    return {
      all: open.length,
      review: open.filter(
        (item) => item.relation === 'review_requested' || item.anomaly === 'review_needed',
      ).length,
      risks: open.filter(
        (item) =>
          item.anomaly === 'ci_failed' ||
          item.anomaly === 'changes_requested' ||
          item.anomaly === 'overdue',
      ).length,
      assigned: open.filter((item) => item.relation === 'assigned' || item.relation === 'mine')
        .length,
    };
  }, [summary.items]);

  const handleImport = async (item: RemoteWorkItemCandidate) => {
    if (item.linkedCardId) {
      onSelectWork(item.linkedCardId);
      return;
    }
    setBusyKey(`import:${item.key}`);
    try {
      const card = await importRemoteCandidateToWorkCard(item);
      toast.success(t('agent.workPanel.remote.toastImported', { title: card.title }));
      onSelectWork(card.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAiAnalyze = async (item: RemoteWorkItemCandidate) => {
    setBusyKey(`ai:${item.key}`);
    try {
      await analyzeRemoteCandidateWithButler(item);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const renderBadge = (item: RemoteWorkItemCandidate) => {
    if (item.anomaly === 'ci_failed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-danger/12 px-2 py-0.5 text-2xs font-medium text-danger">
          <AlertTriangle size={11} aria-hidden="true" />
          {t('agent.workPanel.remote.badgeCiFailed')}
        </span>
      );
    }
    if (item.anomaly === 'changes_requested') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">
          <AlertTriangle size={11} aria-hidden="true" />
          {t('agent.workPanel.remote.badgeChangesRequested')}
        </span>
      );
    }
    if (item.anomaly === 'review_needed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-medium text-primary">
          <GitPullRequest size={11} aria-hidden="true" />
          {t('agent.workPanel.remote.badgeReviewNeeded')}
        </span>
      );
    }
    if (item.anomaly === 'overdue') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-danger/12 px-2 py-0.5 text-2xs font-medium text-danger">
          <AlertTriangle size={11} aria-hidden="true" />
          {t('agent.workPanel.remote.badgeOverdue', { date: item.dueDate ?? '' })}
        </span>
      );
    }
    if (item.anomaly === 'approved_ready_to_merge') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-2xs font-medium text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 size={11} aria-hidden="true" />
          {t('agent.workPanel.remote.badgeApproved')}
        </span>
      );
    }
    if (item.relation === 'assigned') {
      return (
        <span className="inline-flex items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
          {t('agent.workPanel.remote.badgeAssigned')}
        </span>
      );
    }
    if (item.relation === 'mine') {
      return (
        <span className="inline-flex items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
          {t('agent.workPanel.remote.badgeMine')}
        </span>
      );
    }
    return null;
  };

  const neitherConnected = !summary.adoConnected && !summary.githubConnected;

  return (
    <section
      aria-label={t('agent.workPanel.remote.drawerTitle')}
      className="mx-auto flex w-full max-w-5xl flex-col gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-surface-2 p-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{t('agent.workPanel.remote.closeBtn')}</span>
            </button>
            <h2 className="text-sm font-semibold text-ink">
              {t('agent.workPanel.remote.drawerTitle')}
            </h2>
          </div>
          <p className="mt-1.5 text-xs text-ink-3">{t('agent.workPanel.remote.drawerSubtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-3 px-2.5 py-1 text-2xs font-medium text-ink-2">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                summary.adoConnected ? 'bg-emerald-500' : 'bg-ink-4'
              }`}
            />
            {summary.adoConnected
              ? t('agent.workPanel.remote.adoConnected')
              : t('agent.workPanel.remote.adoDisconnected')}
            {!summary.adoConnected && (
              <button
                type="button"
                onClick={() => useUI.getState().setModule('workbench')}
                className="ml-1 text-primary hover:underline"
              >
                {t('agent.workPanel.remote.configAdoBtn')}
              </button>
            )}
          </span>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-3 px-2.5 py-1 text-2xs font-medium text-ink-2">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                summary.githubConnected ? 'bg-emerald-500' : 'bg-ink-4'
              }`}
            />
            {summary.githubConnected
              ? t('agent.workPanel.remote.githubConnected', { repos: summary.githubRepoCount })
              : t('agent.workPanel.remote.githubDisconnected')}
            {!summary.githubConnected && (
              <button
                type="button"
                onClick={() => {
                  useUI.getState().setModule('butler-view');
                  useUI.getState().setButlerView('plugins');
                }}
                className="ml-1 text-primary hover:underline"
              >
                {t('agent.workPanel.remote.configGithubBtn')}
              </button>
            )}
          </span>

          <button
            type="button"
            disabled={syncing}
            onClick={onRefresh}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface-3 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
          >
            <RefreshCw size={12} className={syncing ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{t('agent.workPanel.remote.refreshBtn')}</span>
          </button>
        </div>
      </div>

      {summary.adoError && (
        <div
          role="alert"
          className="rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2 text-xs text-ink"
        >
          ADO: {summary.adoError}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1">
        {(
          [
            { key: 'all', label: t('agent.workPanel.remote.filterAll'), count: counts.all },
            { key: 'review', label: t('agent.workPanel.remote.filterReview'), count: counts.review },
            { key: 'risks', label: t('agent.workPanel.remote.filterRisks'), count: counts.risks },
            {
              key: 'assigned',
              label: t('agent.workPanel.remote.filterAssigned'),
              count: counts.assigned,
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            aria-pressed={filter === tab.key}
            onClick={() => setFilter(tab.key)}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs transition ${
              filter === tab.key
                ? 'bg-surface-4 font-medium text-ink shadow-raise'
                : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count > 0 && (
              <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs tabular-nums text-ink-2">
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {visibleCandidates.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-line bg-surface-2 px-6 py-12 text-center">
          <Inbox size={26} className="text-ink-3" aria-hidden="true" />
          <h3 className="text-sm font-medium text-ink">
            {neitherConnected
              ? t('agent.workPanel.remote.emptyDisconnectedTitle')
              : t('agent.workPanel.remote.emptyCleanTitle')}
          </h3>
          <p className="max-w-lg text-xs text-ink-3">
            {neitherConnected
              ? t('agent.workPanel.remote.emptyDisconnectedDesc')
              : t('agent.workPanel.remote.emptyCleanDesc')}
          </p>
        </div>
      ) : (
        <div role="list" className="flex flex-col divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-2">
          {visibleCandidates.map((item) => {
            const aiLabel =
              item.anomaly === 'ci_failed'
                ? t('agent.workPanel.remote.aiFixCiBtn')
                : item.kind === 'pr'
                  ? t('agent.workPanel.remote.aiReviewDiffBtn')
                  : t('agent.workPanel.remote.aiAnalyzeBtn');
            const isAiBusy = busyKey === `ai:${item.key}`;
            const isImportBusy = busyKey === `import:${item.key}`;

            return (
              <div
                key={item.key}
                role="listitem"
                data-remote-key={item.key}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition hover:bg-fill-hover/40"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-line bg-surface-3 px-2 py-0.5 text-2xs font-medium text-ink-2">
                      {item.provider === 'ado' ? 'ADO' : 'GitHub'}
                    </span>
                    <span className="text-xs font-medium text-ink-3">
                      {item.projectOrRepo} · {item.displayRef}
                    </span>
                    {renderBadge(item)}
                    {item.webUrl && (
                      <a
                        href={item.webUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={t('agent.workPanel.remote.openWebTitle')}
                        className="inline-flex items-center text-ink-3 hover:text-primary"
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  <div className="mt-1 truncate text-sm font-medium text-ink">{item.title}</div>

                  {(item.branch || item.failedCheckNames.length > 0 || item.reviewerNotice) && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-3">
                      {item.branch && (
                        <span className="inline-flex items-center gap-1">
                          <GitBranch size={11} aria-hidden="true" />
                          <span>
                            {item.branch}
                            {item.targetBranch ? ` → ${item.targetBranch}` : ''}
                          </span>
                        </span>
                      )}
                      {item.failedCheckNames.length > 0 && (
                        <span className="text-danger">
                          {t('agent.workPanel.remote.inspectCiFailedDetail', {
                            checks: item.failedCheckNames.join(', '),
                          })}
                        </span>
                      )}
                      {item.reviewerNotice && (
                        <span className="text-warning">
                          {t('agent.workPanel.remote.inspectChangesDetail', {
                            reviewer: item.reviewerNotice,
                          })}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleAiAnalyze(item)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-primary/25 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary/15 disabled:opacity-50"
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{isAiBusy ? '…' : aiLabel}</span>
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleImport(item)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs font-medium text-ink transition hover:bg-fill-hover disabled:opacity-50"
                  >
                    {!item.linkedCardId && <Plus size={12} aria-hidden="true" />}
                    <span>
                      {isImportBusy
                        ? '…'
                        : item.linkedCardId
                          ? t('agent.workPanel.remote.openCardBtn')
                          : t('agent.workPanel.remote.importBtn')}
                    </span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
