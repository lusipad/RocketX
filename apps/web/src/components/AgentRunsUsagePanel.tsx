import { useMemo, useState } from 'react';
import { AlertTriangle, BarChart3 } from 'lucide-react';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

// Blended USD / 1M token estimate for quick cost visibility across local & API engines
const INPUT_USD_PER_M = 3.0;
const OUTPUT_USD_PER_M = 15.0;
const CACHE_READ_USD_PER_M = 0.3;

export function estimateRunCostUsd(run: {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  tokenCount?: number | null;
}): number {
  const inp = run.inputTokens ?? 0;
  const out = run.outputTokens ?? 0;
  const cache = run.cacheReadTokens ?? 0;
  if (inp + out + cache > 0) {
    return (inp * INPUT_USD_PER_M + out * OUTPUT_USD_PER_M + cache * CACHE_READ_USD_PER_M) / 1_000_000;
  }
  const total = run.tokenCount ?? 0;
  return (total * 5.0) / 1_000_000;
}

export default function AgentRunsUsagePanel() {
  const runs = useWorkLedger((s) => s.runs);
  const cards = useWorkLedger((s) => s.cards);
  const openWorkPanel = useUI((s) => s.openWorkPanel);

  const [subTab, setSubTab] = useState<'agents' | 'errors'>('agents');

  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  const byAgent = useMemo(() => {
    const map = new Map<
      string,
      {
        agentId: string;
        agentName: string;
        totalRuns: number;
        completed: number;
        failed: number;
        totalTokens: number;
        cacheSamples: number[];
        costUsd: number;
      }
    >();
    for (const run of runs) {
      const cur = map.get(run.agentId) ?? {
        agentId: run.agentId,
        agentName: run.agentName,
        totalRuns: 0,
        completed: 0,
        failed: 0,
        totalTokens: 0,
        cacheSamples: [],
        costUsd: 0,
      };
      cur.totalRuns += 1;
      if (run.status === 'completed') cur.completed += 1;
      if (run.status === 'failed' || run.status === 'blocked') cur.failed += 1;
      cur.totalTokens += run.tokenCount ?? 0;
      if (run.cacheHitPct != null) cur.cacheSamples.push(run.cacheHitPct);
      cur.costUsd += estimateRunCostUsd(run);
      map.set(run.agentId, cur);
    }
    return [...map.values()].sort((a, b) => b.totalTokens - a.totalTokens || b.totalRuns - a.totalRuns);
  }, [runs]);

  const failedRuns = useMemo(
    () =>
      runs
        .filter((r) => r.status === 'failed' || r.status === 'blocked')
        .sort((a, b) => b.startedAt - a.startedAt),
    [runs],
  );

  const errorCodeBuckets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of failedRuns) {
      const code = r.errorCode || r.status;
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [failedRuns]);

  return (
    <section className="mb-5 space-y-3 rounded-xl border border-line-soft bg-surface-3/40 p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-ink">
          <BarChart3 size={14} />
          <span>数字员工执行成本与失败归因（Work Runs）</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab('agents')}
            className={`rounded-md px-2.5 py-1 text-xs ${
              subTab === 'agents' ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover'
            }`}
          >
            Agent 排行 ({byAgent.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('errors')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs ${
              subTab === 'errors' ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover'
            }`}
          >
            <AlertTriangle size={11} className={failedRuns.length > 0 ? 'text-danger' : ''} />
            失败归因 ({failedRuns.length})
          </button>
        </div>
      </div>

      {subTab === 'agents' ? (
        byAgent.length === 0 ? (
          <div className="rounded-lg border border-line-soft bg-surface-4 py-6 text-center text-xs text-ink-4">
            暂无数字员工任务运行记录。
          </div>
        ) : (
          <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-4">
            {byAgent.map((row) => {
              const avgCache =
                row.cacheSamples.length > 0
                  ? Math.round(row.cacheSamples.reduce((a, b) => a + b, 0) / row.cacheSamples.length)
                  : null;
              const successPct = row.totalRuns > 0 ? Math.round((row.completed / row.totalRuns) * 100) : 0;
              return (
                <div key={row.agentId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className="font-medium text-ink">{row.agentName}</span>
                    <span className="text-xs text-ink-4">{row.totalRuns} 次运行 · 成功率 {successPct}%</span>
                  </div>
                  <div className="flex items-center gap-4 font-mono text-xs text-ink-2">
                    <span>{(row.totalTokens / 1000).toFixed(1)}k tok</span>
                    {avgCache != null && <span className="text-success">Cache {avgCache}%</span>}
                    <span className="text-ink-3">${row.costUsd.toFixed(3)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-2.5">
          {errorCodeBuckets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {errorCodeBuckets.map(([code, count]) => (
                <span key={code} className="rounded-full border border-danger/30 bg-danger/10 px-2.5 py-0.5 font-mono text-2xs text-danger">
                  {code}: {count}
                </span>
              ))}
            </div>
          )}
          {failedRuns.length === 0 ? (
            <div className="rounded-lg border border-line-soft bg-surface-4 py-6 text-center text-xs text-ink-4">
              近期没有失败或被护栏拦截的执行记录。
            </div>
          ) : (
            <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-4">
              {failedRuns.slice(0, 15).map((run) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => openWorkPanel(run.todoId)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-fill-hover"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-danger/12 px-1.5 py-0.5 font-mono text-xs text-danger">
                        {run.errorCode || run.status}
                      </span>
                      <span className="truncate font-medium text-ink">
                        {cardById.get(run.todoId)?.title || run.todoId}
                      </span>
                    </div>
                    {run.summary && <div className="truncate text-xs text-ink-3">{run.summary}</div>}
                  </div>
                  <span className="shrink-0 text-xs text-ink-4">{run.agentName}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
