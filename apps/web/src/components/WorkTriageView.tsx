import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  History,
  Inbox,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  acceptTriageItem,
  bulkDeclineSuggestedIgnoredTriageItems,
  declineTriageItem,
  mergeTriageItemIntoCard,
  snoozeTriageItem,
} from '../agent/workIntelligenceRuntime';
import {
  listMutedTriageScopeRules,
  unmuteTriageScopeMemory,
} from '../agent/workMemoryBridge';
import { analyzeRemoteCandidateWithButler } from '../agent/workRemoteRadar';
import { useI18n } from '../i18n';
import type { TriageInboxItem } from '../lib/workIntelligence';
import type { RemoteRadarSummary } from '../lib/workRemoteRadar';
import type { NativeWorkCard, NativeWorkSessionRecord } from '../platform/desktopCommands';
import { useButlerMemory } from '../stores/butlerMemory';
import { toast } from '../stores/toast';

export type TriageFilterKey = 'pending' | 'merge' | 'actionable' | 'ignore';

export interface WorkTriageViewProps {
  items: TriageInboxItem[];
  openCards: NativeWorkCard[];
  remoteSummary: RemoteRadarSummary;
  syncing: boolean;
  triageRunning: boolean;
  onRefresh: () => void;
  onSelectCard: (cardId: string) => void;
  onPreviewSession: (session: NativeWorkSessionRecord) => void;
}

export default function WorkTriageView({
  items,
  openCards,
  remoteSummary,
  syncing,
  triageRunning,
  onRefresh,
  onSelectCard,
  onPreviewSession,
}: WorkTriageViewProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<TriageFilterKey>('pending');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const butlerMemories = useButlerMemory((s) => s.memories);
  const memoryPaused = useButlerMemory((s) => s.memoryPaused);

  const mutedRules = useMemo(() => {
    void butlerMemories;
    if (memoryPaused) return [];
    return listMutedTriageScopeRules();
  }, [butlerMemories, memoryPaused]);

  const counts = useMemo(() => {
    const merge = items.filter((i) => i.recommendation === 'merge_into_card').length;
    const actionable = items.filter(
      (i) => i.recommendation === 'accept_new' || i.recommendation === 'review_pr',
    ).length;
    const ignore = items.filter((i) => i.recommendation === 'ignore_resolved').length;
    return {
      pending: merge + actionable,
      merge,
      actionable,
      ignore,
    };
  }, [items]);

  const visibleItems = useMemo(() => {
    if (filter === 'merge') return items.filter((i) => i.recommendation === 'merge_into_card');
    if (filter === 'actionable') {
      return items.filter(
        (i) => i.recommendation === 'accept_new' || i.recommendation === 'review_pr',
      );
    }
    if (filter === 'ignore') return items.filter((i) => i.recommendation === 'ignore_resolved');
    return items.filter((i) => i.recommendation !== 'ignore_resolved');
  }, [items, filter]);

  const handleAccept = async (item: TriageInboxItem) => {
    if (busyKey) return;
    const wasLastPending = item.recommendation !== 'ignore_resolved' && counts.pending <= 1;
    setBusyKey(item.key);
    try {
      const card = await acceptTriageItem(item);
      toast.success(t('agent.workPanel.triage.toastAccepted', { title: card.title }));
      if (wasLastPending) {
        onSelectCard(card.id);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const handleMerge = async (item: TriageInboxItem, targetCardId: string) => {
    if (busyKey || !targetCardId) return;
    setBusyKey(item.key);
    try {
      const merged = await mergeTriageItemIntoCard(item, targetCardId);
      if (merged) {
        toast.success(t('agent.workPanel.triage.toastMerged', { title: merged.title }));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAnalyzeRemote = async (item: TriageInboxItem) => {
    if (!item.remoteCandidate || busyKey) return;
    setBusyKey(item.key);
    try {
      await analyzeRemoteCandidateWithButler(item.remoteCandidate);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSnooze = (item: TriageInboxItem) => {
    snoozeTriageItem(item);
    toast.success(t('agent.workPanel.triage.toastSnoozed'));
  };

  const handleDecline = (item: TriageInboxItem) => {
    declineTriageItem(item);
  };

  const handleBulkClearIgnored = () => {
    const cleared = bulkDeclineSuggestedIgnoredTriageItems(items);
    if (cleared > 0) {
      toast.success(t('agent.workPanel.triage.toastBulkCleared', { count: cleared }));
    }
  };

  const busy = syncing || triageRunning;

  return (
    <section
      aria-label={t('agent.workPanel.triage.regionAria')}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-2/60 px-5 py-2.5 text-xs lg:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface-3 px-2.5 py-0.5 text-2xs font-medium text-ink-2">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                remoteSummary.adoConnected ? 'bg-emerald-500' : 'bg-ink-4'
              }`}
            />
            {remoteSummary.adoConnected
              ? t('agent.workPanel.remote.adoConnected')
              : t('agent.workPanel.remote.adoUnconfigured')}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface-3 px-2.5 py-0.5 text-2xs font-medium text-ink-2">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                remoteSummary.githubConnected ? 'bg-emerald-500' : 'bg-ink-4'
              }`}
            />
            {remoteSummary.githubConnected
              ? t('agent.workPanel.remote.githubConnected', {
                  login: remoteSummary.githubViewerLogin || 'gh',
                  repos: remoteSummary.githubRepoCount,
                })
              : t('agent.workPanel.remote.githubDisconnected')}
          </span>
          {triageRunning && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-medium text-primary">
              <Sparkles size={11} className="animate-pulse" aria-hidden="true" />
              {t('agent.workPanel.triage.aiClassifyingBadge')}
            </span>
          )}
          {mutedRules.map((rule) => (
            <span
              key={rule.memoryId}
              data-testid="muted-scope-pill"
              className="inline-flex items-center gap-1 rounded-full border border-line bg-fill-2 px-2 py-0.5 text-2xs text-ink-2"
            >
              <span>{t('agent.workPanel.triage.mutedScopePill', { scope: rule.displayScope })}</span>
              <button
                type="button"
                onClick={() => {
                  void unmuteTriageScopeMemory(rule.memoryId).then((ok) => {
                    if (ok) {
                      toast.success(
                        t('agent.workPanel.triage.unmutedScopeToast', {
                          scope: rule.displayScope,
                        }),
                      );
                    }
                  });
                }}
                className="font-medium text-primary hover:underline"
              >
                {t('agent.workPanel.triage.unmuteScopeBtn')}
              </button>
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {counts.ignore > 0 && (
            <button
              type="button"
              onClick={handleBulkClearIgnored}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>{t('agent.workPanel.triage.clearSuggestedBtn', { count: counts.ignore })}</span>
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onRefresh}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
          >
            <RefreshCw size={12} className={busy ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{t('agent.workPanel.syncNowBtn')}</span>
          </button>
        </div>
      </div>

      <div className="work-first-toolbar">
        <nav
          aria-label={t('agent.workPanel.triage.filterAria')}
          className="work-first-filter-track flex flex-wrap items-center gap-0.5"
        >
          {(
            [
              { key: 'pending', label: t('agent.workPanel.triage.filterAll'), count: counts.pending },
              { key: 'merge', label: t('agent.workPanel.triage.filterMerge'), count: counts.merge },
              {
                key: 'actionable',
                label: t('agent.workPanel.triage.filterActionable'),
                count: counts.actionable,
              },
              {
                key: 'ignore',
                label: t('agent.workPanel.triage.filterIgnore'),
                count: counts.ignore,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={filter === tab.key}
              onClick={() => setFilter(tab.key)}
              className="work-first-filter"
            >
              {tab.label}
              {tab.count > 0 ? <span className="work-first-filter-count">{tab.count}</span> : null}
            </button>
          ))}
        </nav>
        <p className="hidden text-xs text-ink-3 md:block">
          {t('agent.workPanel.triage.subtitleHint')}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 lg:px-6">
        {visibleItems.length === 0 ? (
          <div className="work-first-empty py-14">
            <Inbox size={28} className="text-ink-3" aria-hidden="true" />
            <h2 className="text-base font-medium text-ink">
              {filter === 'pending' && counts.ignore > 0
                ? t('agent.workPanel.triage.emptyPendingOnlyIgnoredTitle', { count: counts.ignore })
                : items.length > 0
                  ? t('agent.workPanel.triage.emptyFilteredTitle')
                  : t('agent.workPanel.triage.emptyTitle')}
            </h2>
            <p className="max-w-md text-center text-sm text-ink-3">
              {t('agent.workPanel.triage.emptyDesc')}
            </p>
            {filter === 'pending' && counts.ignore > 0 && (
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleBulkClearIgnored}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{t('agent.workPanel.triage.clearSuggestedBtn', { count: counts.ignore })}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFilter('ignore')}
                  className="inline-flex h-8 items-center rounded-lg border border-line bg-surface-3 px-3 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink"
                >
                  {t('agent.workPanel.triage.filterIgnore')}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div role="list" className="space-y-2.5">
            {visibleItems.map((item) => {
              const rowBusy = busyKey === item.key;
              const isIgnore = item.recommendation === 'ignore_resolved';
              const verdictTone =
                item.recommendation === 'merge_into_card'
                  ? 'bg-primary/12 text-primary'
                  : item.recommendation === 'review_pr'
                    ? 'bg-warning/15 text-warning'
                    : isIgnore
                      ? 'bg-fill-2 text-ink-3'
                      : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400';
              const verdictLabel =
                item.recommendation === 'merge_into_card'
                  ? t('agent.workPanel.triage.verdictMerge')
                  : item.recommendation === 'review_pr'
                    ? t('agent.workPanel.triage.verdictReview')
                    : isIgnore
                      ? t('agent.workPanel.triage.verdictIgnore')
                      : t('agent.workPanel.triage.verdictAccept');

              return (
                <article
                  key={item.key}
                  role="listitem"
                  data-triage-key={item.key}
                  className={`rounded-xl border border-line bg-surface-2 p-3.5 transition ${
                    isIgnore ? 'opacity-80' : ''
                  }`}
                >
                  <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center xl:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="rounded-full bg-surface-4 px-2 py-0.5 text-2xs font-semibold text-ink-2">
                          {item.sourceBadge}
                        </span>
                        {item.displayRef && (
                          <span className="font-mono font-medium text-ink-2">{item.displayRef}</span>
                        )}
                        {item.projectOrRepo && (
                          <span className="text-ink-3">{item.projectOrRepo}</span>
                        )}
                        {item.branch && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-fill-2 px-1.5 py-0.5 text-ink-3">
                            <GitBranch size={10} aria-hidden="true" />
                            <span className="max-w-[180px] truncate">{item.branch}</span>
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium ${verdictTone}`}
                        >
                          <Sparkles size={10} aria-hidden="true" />
                          {verdictLabel}
                        </span>
                        {item.webUrl && (
                          <a
                            href={item.webUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-primary hover:underline"
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                          </a>
                        )}
                      </div>

                      <h3 className="text-sm font-medium text-ink">{item.title}</h3>
                      {item.reason && <p className="text-xs text-ink-2">{item.reason}</p>}
                      {item.subtitle && (item.remoteCandidate?.failedCheckNames.length ? (
                        <details className="break-words text-xs text-ink-3">
                          <summary className="cursor-pointer">{t('agent.workPanel.draft.showChecks')}</summary>
                          {item.subtitle}
                        </details>
                      ) : (
                        <p className="line-clamp-1 text-xs text-ink-3">{item.subtitle}</p>
                      ))}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {isIgnore ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDecline(item)}
                            aria-label={t('agent.workPanel.triage.declineAria', {
                              title: item.title,
                            })}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-surface-4 px-2.5 text-xs font-medium text-ink transition hover:bg-fill-hover"
                          >
                            <X size={12} aria-hidden="true" />
                            <span>{t('agent.workPanel.triage.confirmIgnoreBtn')}</span>
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleAccept(item)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                          >
                            <CheckCircle2 size={12} aria-hidden="true" />
                            <span>{t('agent.workPanel.triage.acceptBtn')}</span>
                          </button>
                        </>
                      ) : item.suggestedCardId && item.suggestedCardTitle ? (
                        <>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleMerge(item, item.suggestedCardId!)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                          >
                            <GitMerge size={12} aria-hidden="true" />
                            <span className="max-w-[200px] truncate">
                              {t('agent.workPanel.triage.mergeSuggestedBtn', {
                                title: item.suggestedCardTitle,
                              })}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleAccept(item)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                          >
                            <Plus size={12} aria-hidden="true" />
                            <span>{t('agent.workPanel.triage.acceptSeparateBtn')}</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleAccept(item)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                          >
                            <CheckCircle2 size={12} aria-hidden="true" />
                            <span>{t('agent.workPanel.triage.acceptBtn')}</span>
                          </button>
                          {openCards.length > 0 && (
                            <select
                              aria-label={t('agent.workPanel.triage.mergeSelectAria', {
                                title: item.title,
                              })}
                              value=""
                              disabled={rowBusy}
                              onChange={(e) => {
                                if (e.target.value) void handleMerge(item, e.target.value);
                              }}
                              className="h-7 max-w-[140px] rounded-lg border border-line bg-surface-3 px-2 text-xs text-ink-2 outline-none hover:border-line-strong"
                            >
                              <option value="">{t('agent.workPanel.triage.mergeIntoPlaceholder')}</option>
                              {openCards.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.title}
                                </option>
                              ))}
                            </select>
                          )}
                        </>
                      )}

                      {item.remoteCandidate && !isIgnore && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleAnalyzeRemote(item)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                        >
                          <GitPullRequest size={12} aria-hidden="true" />
                          <span>{item.remoteCandidate.provider === 'github' && item.remoteCandidate.kind === 'pr' && item.anomaly === 'ci_failed'
                            ? t('agent.workPanel.triage.fixChecksBtn')
                            : t('agent.workPanel.triage.aiInspectBtn')}</span>
                        </button>
                      )}

                      {item.session && (
                        <button
                          type="button"
                          onClick={() => onPreviewSession(item.session!)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
                        >
                          <History size={12} aria-hidden="true" />
                          <span>{t('agent.workPanel.triage.previewSessionBtn')}</span>
                        </button>
                      )}

                      {!isIgnore && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSnooze(item)}
                            title={t('agent.workPanel.triage.snoozeBtn')}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
                          >
                            <Clock size={12} aria-hidden="true" />
                            <span>{t('agent.workPanel.triage.snoozeBtn')}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDecline(item)}
                            aria-label={t('agent.workPanel.triage.declineAria', {
                              title: item.title,
                            })}
                            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
                          >
                            <X size={12} aria-hidden="true" />
                            <span>{t('agent.workPanel.triage.declineBtn')}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
