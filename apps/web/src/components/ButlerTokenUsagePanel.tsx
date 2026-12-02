import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Cpu,
  Layers,
  PanelLeft,
  RefreshCw,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import {
  buildTokenUsageDashboardView,
  formatCompactTokens,
  formatExactTokens,
  type TokenUsageEngine,
  type TokenUsageEngineFilter,
  type TokenUsageRange,
  type TokenUsageScene,
} from '../lib/tokenUsage';
import { useTokenUsage } from '../stores/tokenUsage';
import { useUI } from '../stores/ui';

export interface ButlerTokenUsagePanelProps {
  compact?: boolean;
}

const RANGES: readonly { id: TokenUsageRange; labelKey: 'butler.tokenUsage.range1d' | 'butler.tokenUsage.range7d' | 'butler.tokenUsage.range30d' | 'butler.tokenUsage.rangeAll' }[] = [
  { id: '1d', labelKey: 'butler.tokenUsage.range1d' },
  { id: '7d', labelKey: 'butler.tokenUsage.range7d' },
  { id: '30d', labelKey: 'butler.tokenUsage.range30d' },
  { id: 'all', labelKey: 'butler.tokenUsage.rangeAll' },
];

const ENGINES: readonly { id: TokenUsageEngineFilter; labelKey: 'butler.tokenUsage.engineAll' | 'butler.tokenUsage.enginePi' | 'butler.tokenUsage.engineCodex' | 'butler.tokenUsage.engineClaude' }[] = [
  { id: 'all', labelKey: 'butler.tokenUsage.engineAll' },
  { id: 'pi', labelKey: 'butler.tokenUsage.enginePi' },
  { id: 'codex', labelKey: 'butler.tokenUsage.engineCodex' },
  { id: 'claude', labelKey: 'butler.tokenUsage.engineClaude' },
];

function engineBadgeStyle(engine: TokenUsageEngine): string {
  switch (engine) {
    case 'pi':
      return 'border-primary/25 bg-primary/10 text-primary';
    case 'codex':
      return 'border-success/25 bg-success/10 text-success';
    case 'claude':
      return 'border-warning/30 bg-warning/10 text-warning';
  }
}

function engineShortLabel(engine: TokenUsageEngine): string {
  switch (engine) {
    case 'pi':
      return 'Pi';
    case 'codex':
      return 'Codex';
    case 'claude':
      return 'Claude';
  }
}

export default function ButlerTokenUsagePanel({ compact = false }: ButlerTokenUsagePanelProps) {
  const { t } = useI18n();
  const report = useTokenUsage((s) => s.report);
  const loading = useTokenUsage((s) => s.loading);
  const error = useTokenUsage((s) => s.error);
  const range = useTokenUsage((s) => s.range);
  const engineFilter = useTokenUsage((s) => s.engineFilter);
  const setRange = useTokenUsage((s) => s.setRange);
  const setEngineFilter = useTokenUsage((s) => s.setEngineFilter);
  const refresh = useTokenUsage((s) => s.refresh);

  const butlerSidebarCollapsed = useUI((s) => s.butlerSidebarCollapsed);
  const toggleButlerSidebarCollapsed = useUI((s) => s.toggleButlerSidebarCollapsed);
  const setModule = useUI((s) => s.setModule);
  const setButlerView = useUI((s) => s.setButlerView);

  const [hoveredDateKey, setHoveredDateKey] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const view = useMemo(
    () =>
      buildTokenUsageDashboardView(report, {
        range,
        engine: engineFilter,
      }),
    [engineFilter, range, report],
  );

  const { totals, dailyBuckets, maxDailyTokens, byModel, byScene, topSessions } = view;
  const topModel = byModel[0] ?? null;

  const sceneLabel = (scene: TokenUsageScene): string => {
    switch (scene) {
      case 'butler_chat':
        return t('butler.tokenUsage.scene.butler_chat');
      case 'ai_discussion':
        return t('butler.tokenUsage.scene.ai_discussion');
      case 'message_followup':
        return t('butler.tokenUsage.scene.message_followup');
      case 'routine':
        return t('butler.tokenUsage.scene.routine');
      case 'codex_cli':
        return t('butler.tokenUsage.scene.codex_cli');
      case 'claude_code':
        return t('butler.tokenUsage.scene.claude_code');
    }
  };

  const ioTotal = totals.inputTokens + totals.outputTokens;
  const inputIoPercent = ioTotal > 0 ? Math.round((totals.inputTokens / ioTotal) * 100) : 50;
  const hoveredBucket =
    (hoveredDateKey ? dailyBuckets.find((b) => b.dateKey === hoveredDateKey) : null)
    ?? dailyBuckets.filter((b) => b.totalTokens > 0).at(-1)
    ?? dailyBuckets.at(-1)
    ?? null;

  const filterControls = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center rounded-lg border border-line bg-surface-2 p-0.5">
        {RANGES.map((item) => {
          const active = range === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setRange(item.id)}
              className={`h-7 rounded-md px-2.5 text-xs font-medium transition ${
                active
                  ? 'bg-surface-4 text-ink shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              {t(item.labelKey)}
            </button>
          );
        })}
      </div>

      <div className="inline-flex items-center rounded-lg border border-line bg-surface-2 p-0.5">
        {ENGINES.map((item) => {
          const active = engineFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setEngineFilter(item.id)}
              className={`h-7 rounded-md px-2.5 text-xs font-medium transition ${
                active
                  ? 'bg-surface-4 text-ink shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              {t(item.labelKey)}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        disabled={loading}
        onClick={() => void refresh()}
        aria-label={t('butler.tokenUsage.refresh')}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
      >
        <RefreshCw size={13} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />
        <span>{loading ? t('butler.tokenUsage.refreshing') : t('butler.tokenUsage.refresh')}</span>
      </button>

      {compact ? (
        <button
          type="button"
          onClick={() => {
            setModule('butler-view');
            setButlerView('token-usage');
          }}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary/15"
        >
          <span>{t('butler.tokenUsage.openFullView')}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );

  const dashboardBody = (
    <div className={compact ? 'space-y-4' : 'mx-auto max-w-6xl space-y-5 p-4 lg:p-6'}>
      {compact ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <BarChart3 size={16} className="text-primary" aria-hidden="true" />
              <span>{t('butler.tokenUsage.title')}</span>
            </h2>
            <p className="mt-0.5 text-xs text-ink-3">{t('butler.tokenUsage.subtitle')}</p>
          </div>
          {filterControls}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-ink-3">
            {t('butler.tokenUsage.subtitle')}
            {report ? ` · ${t('butler.tokenUsage.scannedHint', { count: report.scannedFiles })}` : ''}
          </p>
          {filterControls}
        </div>
      )}

      {error ? (
        <div role="alert" className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
          {error}
        </div>
      ) : null}

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-line bg-surface-2 p-3.5">
          <div className="flex items-center justify-between text-xs text-ink-3">
            <span>{t('butler.tokenUsage.kpiTotal')}</span>
            <Activity size={14} className="text-primary" aria-hidden="true" />
          </div>
          <div
            className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-ink"
            title={formatExactTokens(totals.totalTokens)}
            data-testid="token-usage-kpi-total"
          >
            {formatCompactTokens(totals.totalTokens)}
          </div>
          <div className="mt-1 text-xs text-ink-3">
            {t('butler.tokenUsage.kpiTurnsAndSessions', {
              turns: totals.turnCount,
              sessions: totals.sessionCount,
            })}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface-2 p-3.5">
          <div className="flex items-center justify-between text-xs text-ink-3">
            <span>{t('butler.tokenUsage.kpiIoSplit')}</span>
            <Layers size={14} className="text-ink-3" aria-hidden="true" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2 font-mono text-lg font-semibold tabular-nums">
            <span className="truncate text-ink" title={t('butler.tokenUsage.kpiInputShort', { value: formatExactTokens(totals.inputTokens) })}>
              {formatCompactTokens(totals.inputTokens)}
            </span>
            <span className="text-xs font-normal text-ink-4">/</span>
            <span className="truncate text-primary" title={t('butler.tokenUsage.kpiOutputShort', { value: formatExactTokens(totals.outputTokens) })}>
              {formatCompactTokens(totals.outputTokens)}
            </span>
          </div>
          <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-fill-3">
            <div className="h-full bg-ink-3 transition-all" style={{ width: `${inputIoPercent}%` }} />
            <div className="h-full bg-primary transition-all" style={{ width: `${100 - inputIoPercent}%` }} />
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface-2 p-3.5">
          <div className="flex items-center justify-between text-xs text-ink-3">
            <span>{t('butler.tokenUsage.kpiCacheHit')}</span>
            <Zap size={14} className="text-success" aria-hidden="true" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-success">
            {totals.cacheHitPercent.toFixed(1)}%
          </div>
          <div className="mt-1 truncate text-xs text-ink-3">
            {t('butler.tokenUsage.kpiCacheDetail', {
              read: formatCompactTokens(totals.cacheReadTokens),
              write: formatCompactTokens(totals.cacheWriteTokens),
            })}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface-2 p-3.5">
          <div className="flex items-center justify-between text-xs text-ink-3">
            <span>{t('butler.tokenUsage.kpiTopModel')}</span>
            <Cpu size={14} className="text-ink-3" aria-hidden="true" />
          </div>
          <div className="mt-1.5 truncate text-base font-semibold text-ink" title={topModel?.model}>
            {topModel ? topModel.model : t('butler.tokenUsage.kpiTopModelNone')}
          </div>
          <div className="mt-1 text-xs text-ink-3">
            {topModel
              ? t('butler.tokenUsage.kpiTopModelShare', {
                  percent: topModel.sharePercent,
                  turns: topModel.turnCount,
                })
              : '—'}
          </div>
        </div>
      </div>

      {totals.totalTokens === 0 && !loading ? (
        <div className="rounded-xl border border-dashed border-line bg-surface-2 px-6 py-10 text-center">
          <BarChart3 size={26} className="mx-auto text-ink-4" aria-hidden="true" />
          <div className="mt-2.5 text-sm font-medium text-ink">{t('butler.tokenUsage.emptyTitle')}</div>
          <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-ink-3">{t('butler.tokenUsage.emptyDesc')}</p>
        </div>
      ) : (
        <>
          {/* Daily Trend Stacked Bar Chart */}
          <section className="rounded-xl border border-line bg-surface-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <h3 className="text-sm font-semibold text-ink">{t('butler.tokenUsage.chartTitle')}</h3>
                {hoveredBucket ? (
                  <span className="font-mono text-xs tabular-nums text-ink-3">
                    {hoveredBucket.dateKey}: <strong className="text-ink">{formatCompactTokens(hoveredBucket.totalTokens)}</strong>
                    {' '}({t('butler.tokenUsage.turnsBadge', { count: hoveredBucket.turnCount })})
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-success/75" />
                  {t('butler.tokenUsage.chartLegendCache')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-ink-3" />
                  {t('butler.tokenUsage.chartLegendInput')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-primary" />
                  {t('butler.tokenUsage.chartLegendOutput')}
                </span>
              </div>
            </div>

            <div className="mt-4 flex h-36 items-end gap-1.5 pt-2" role="img" aria-label={t('butler.tokenUsage.chartTitle')}>
              {dailyBuckets.map((bucket, idx) => {
                const heightPct = maxDailyTokens > 0 && bucket.totalTokens > 0
                  ? Math.max(6, Math.round((bucket.totalTokens / maxDailyTokens) * 100))
                  : 0;
                const cachePct = bucket.totalTokens > 0
                  ? Math.round(((bucket.cacheReadTokens + bucket.cacheWriteTokens) / bucket.totalTokens) * 100)
                  : 0;
                const inPct = bucket.totalTokens > 0
                  ? Math.round((bucket.inputTokens / bucket.totalTokens) * 100)
                  : 0;
                const outPct = Math.max(0, 100 - cachePct - inPct);
                const showTick = dailyBuckets.length <= 10 || idx % 4 === 0 || idx === dailyBuckets.length - 1;

                return (
                  <div
                    key={bucket.dateKey}
                    onMouseEnter={() => setHoveredDateKey(bucket.dateKey)}
                    onMouseLeave={() => setHoveredDateKey(null)}
                    className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5"
                    title={`${bucket.dateKey}: ${formatExactTokens(bucket.totalTokens)} tokens`}
                  >
                    <div className="flex w-full flex-1 items-end justify-center">
                      {heightPct > 0 ? (
                        <div
                          className="flex w-full max-w-7 flex-col justify-end overflow-hidden rounded-t-sm transition-opacity group-hover:opacity-90"
                          style={{ height: `${heightPct}%` }}
                        >
                          {outPct > 0 ? <div className="w-full bg-primary" style={{ height: `${outPct}%` }} /> : null}
                          {inPct > 0 ? <div className="w-full bg-ink-3" style={{ height: `${inPct}%` }} /> : null}
                          {cachePct > 0 ? <div className="w-full bg-success/75" style={{ height: `${cachePct}%` }} /> : null}
                        </div>
                      ) : (
                        <div className="h-1 w-full max-w-7 rounded-xs bg-fill-3" />
                      )}
                    </div>
                    <span className="h-4 truncate font-mono text-xs tabular-nums text-ink-3">
                      {showTick ? bucket.shortLabel : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Breakdown Grid: Scene + Model on left, Top Sessions on right */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <section className="rounded-xl border border-line bg-surface-2 p-4">
                <h3 className="text-sm font-semibold text-ink">{t('butler.tokenUsage.bySceneTitle')}</h3>
                <div className="mt-3 space-y-2.5">
                  {byScene.map((row) => (
                    <div key={row.scene} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className={`rounded-full border px-1.5 py-0.5 text-2xs font-medium ${engineBadgeStyle(row.engine)}`}>
                            {engineShortLabel(row.engine)}
                          </span>
                          <span className="truncate font-medium text-ink">{sceneLabel(row.scene)}</span>
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-ink-2">
                          {formatCompactTokens(row.totalTokens)}{' '}
                          <span className="text-ink-3">({row.sharePercent}%)</span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-3">
                        <div
                          className="h-full rounded-full bg-primary transition-all"
                          style={{ width: `${Math.min(100, Math.max(2, row.sharePercent))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-xl border border-line bg-surface-2 p-4">
                <h3 className="text-sm font-semibold text-ink">{t('butler.tokenUsage.byModelTitle')}</h3>
                <div className="mt-3 space-y-2.5">
                  {byModel.slice(0, compact ? 5 : 10).map((row) => (
                    <div key={`${row.engine}:${row.provider}:${row.model}`} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className={`rounded-full border px-1.5 py-0.5 text-2xs font-medium ${engineBadgeStyle(row.engine)}`}>
                            {engineShortLabel(row.engine)}
                          </span>
                          <span className="truncate font-mono font-medium text-ink" title={row.model}>
                            {row.model}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-ink-2">
                          {formatCompactTokens(row.totalTokens)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs text-ink-3">
                        <span>
                          {t('butler.tokenUsage.kpiInputShort', { value: formatCompactTokens(row.inputTokens + row.cacheReadTokens) })}
                          {' · '}
                          {t('butler.tokenUsage.kpiOutputShort', { value: formatCompactTokens(row.outputTokens) })}
                        </span>
                        <span>{t('butler.tokenUsage.turnsBadge', { count: row.turnCount })}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            <section className="rounded-xl border border-line bg-surface-2 p-4 lg:col-span-7">
              <h3 className="text-sm font-semibold text-ink">{t('butler.tokenUsage.topSessionsTitle')}</h3>
              <div className="mt-3 divide-y divide-line">
                {topSessions.slice(0, compact ? 6 : 14).map((sess) => (
                  <div key={sess.key} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className={`shrink-0 rounded-full border px-1.5 py-0.5 text-2xs font-medium ${engineBadgeStyle(sess.engine)}`}>
                          {engineShortLabel(sess.engine)}
                        </span>
                        <span className="truncate text-xs font-medium text-ink" title={sess.title || sess.sessionId}>
                          {sess.title || t('butler.tokenUsage.untitledSession')}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-3">
                        <span>{sceneLabel(sess.scene)}</span>
                        <span>·</span>
                        <span className="font-mono">{sess.model}</span>
                        {sess.workspaceLabel ? (
                          <>
                            <span>·</span>
                            <span className="truncate" title={sess.workspaceRoot}>{sess.workspaceLabel}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="font-mono text-xs font-semibold tabular-nums text-ink" title={formatExactTokens(sess.totalTokens)}>
                        {formatCompactTokens(sess.totalTokens)}
                      </div>
                      <div className="text-xs text-ink-3">
                        {t('butler.tokenUsage.turnsBadge', { count: sess.turnCount })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );

  if (compact) {
    return (
      <section className="rounded-lg bg-surface p-4 shadow-raise" data-testid="token-usage-embedded">
        {dashboardBody}
      </section>
    );
  }

  return (
    <section
      aria-label={t('butler.tokenUsage.title')}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-surface"
      data-testid="token-usage-page"
    >
      <header className="flex h-[52px] min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line px-4 lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          {butlerSidebarCollapsed ? (
            <button
              type="button"
              onClick={toggleButlerSidebarCollapsed}
              title={t('butler.sidebar.expandTitle')}
              aria-label={t('butler.sidebar.expandAria')}
              className="hidden lg:flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <BarChart3 size={17} className="shrink-0 text-primary" aria-hidden="true" />
          <h1 className="truncate text-sm font-semibold text-ink">{t('butler.tokenUsage.title')}</h1>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{dashboardBody}</div>
    </section>
  );
}
