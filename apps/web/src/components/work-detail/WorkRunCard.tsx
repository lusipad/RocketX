import { useEffect, useState } from 'react';
import type {
  NativeWorkRunEventRecord,
  NativeWorkRunRecord,
  NativeWorkSessionRecord,
  WorkRunEventType,
} from '../../platform/desktopCommands';
import { useWorkLedger } from '../../stores/workLedger';

export interface WorkRunCardProps {
  run: NativeWorkRunRecord;
  expanded: boolean;
  linkedSession?: NativeWorkSessionRecord | null;
  onToggle: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onRetryRun: (runId: string) => void;
  onSteerRun: () => void;
  onOpenDiff?: () => void;
  onOpenSession?: (session: NativeWorkSessionRecord) => void;
}

function formatDuration(startedAt: number, endedAt: number | null, nowTick: number): string {
  const end = endedAt ?? nowTick;
  const elapsedSec = Math.max(1, Math.floor((end - startedAt) / 1000));
  if (elapsedSec < 60) return `${elapsedSec}s`;
  const m = Math.floor(elapsedSec / 60);
  const s = elapsedSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function formatTokens(count: number | null): string | null {
  if (count == null || count <= 0) return null;
  if (count < 1000) return `${count} tok`;
  return `${(count / 1000).toFixed(1)}k tok`;
}

const EVENT_LABELS: Record<WorkRunEventType, { label: string; tone: string }> = {
  thinking: { label: '思考', tone: 'text-ink-3' },
  tool_call: { label: '工具', tone: 'text-primary' },
  tool_result: { label: '结果', tone: 'text-success' },
  assistant_delta: { label: '回复', tone: 'text-ink' },
  error: { label: '异常', tone: 'text-danger' },
  status: { label: '状态', tone: 'text-ink-3' },
  usage: { label: '用量', tone: 'text-ink-3' },
};

function formatEventTime(runStartedAt: number, createdAt: number): string {
  const deltaSec = Math.max(0, Math.floor((createdAt - runStartedAt) / 1000));
  if (deltaSec < 60) return `+${deltaSec}s`;
  const m = Math.floor(deltaSec / 60);
  const s = deltaSec % 60;
  return `+${m}m${String(s).padStart(2, '0')}s`;
}

function summarizeEventPayload(event: NativeWorkRunEventRecord): string {
  if (event.outputText?.trim()) return event.outputText.trim();
  if (event.title?.trim()) return event.title.trim();
  if (event.inputJson?.trim()) {
    try {
      const parsed = JSON.parse(event.inputJson) as Record<string, unknown>;
      const preview = parsed.text ?? parsed.summary ?? parsed.command ?? parsed.message ?? parsed.error;
      if (typeof preview === 'string' && preview.trim()) return preview.trim();
      return event.inputJson.trim();
    } catch {
      return event.inputJson.trim();
    }
  }
  return '';
}

export default function WorkRunCard({
  run,
  expanded,
  linkedSession,
  onToggle,
  onCancelRun,
  onRetryRun,
  onSteerRun,
  onOpenDiff,
  onOpenSession,
}: WorkRunCardProps) {
  const isRunning = run.status === 'running' || run.status === 'queued' || run.status === 'verifying';
  const isFailed = run.status === 'failed' || run.status === 'blocked';
  const isCanceled = run.status === 'canceled';

  const events = useWorkLedger((s) => s.runEventsByRunId[run.id]);
  const loadRunEvents = useWorkLedger((s) => s.loadRunEvents);

  const [nowTick, setNowTick] = useState(() => Date.now());
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  useEffect(() => {
    if (!expanded) return;
    void loadRunEvents(run.id);
  }, [expanded, run.id, run.steps.length, loadRunEvents]);

  const tokenLabel = formatTokens(run.tokenCount);

  return (
    <div className="text-xs">
      <button
        type="button"
        onClick={() => onToggle(run.id)}
        className="-mx-2 flex w-[calc(100%+16px)] items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-fill-hover"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isRunning
                ? 'animate-pulse bg-primary motion-reduce:animate-none'
                : isFailed
                  ? 'bg-danger'
                  : isCanceled
                    ? 'bg-ink-4'
                    : 'bg-success'
            }`}
          />
          <span className="font-medium text-ink">{run.agentName}</span>
          <span className="truncate text-ink-3">
            {run.runtimeLabel || '本机'} · {formatDuration(run.startedAt, run.endedAt, nowTick)}
            {tokenLabel ? ` · ${tokenLabel}` : ''}
            {run.cacheHitPct != null ? ` · Cache ${run.cacheHitPct}%` : ''}
            {run.branchName ? ` · ${run.branchName}` : ''}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isRunning && (
            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
              执行中
            </span>
          )}
          {isCanceled && (
            <span className="rounded bg-fill-2 px-1.5 py-0.5 text-xs text-ink-3">已中止</span>
          )}
          {isFailed && (
            <span className="rounded bg-danger/10 px-1.5 py-0.5 text-xs text-danger">失败</span>
          )}
          <span className="text-ink-3">{expanded ? '收起' : '展开'}</span>
        </div>
      </button>

      {run.summary && (
        <div className="mt-0.5 pl-3.5 text-ink-3">{run.summary}</div>
      )}

      {expanded && (
        <div className="mt-2 ml-3.5 space-y-2 border-l border-line-soft pl-3">
          {events && events.length > 0 ? (
            <div className="space-y-1 font-mono text-xs text-ink-3">
              {events.map((ev) => {
                const meta = EVENT_LABELS[ev.eventType] ?? EVENT_LABELS.status;
                const detail = summarizeEventPayload(ev);
                return (
                  <div key={ev.id} className="flex items-start gap-2">
                    <span className="w-11 shrink-0 text-ink-4">{formatEventTime(run.startedAt, ev.createdAt)}</span>
                    <span className={`w-8 shrink-0 font-sans font-medium ${meta.tone}`}>{meta.label}</span>
                    <span className="min-w-0 break-all text-ink-2">
                      {ev.toolName ? <span className="mr-1.5 text-primary">[{ev.toolName}]</span> : null}
                      {detail || ev.eventType}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : run.steps.length > 0 ? (
            <div className="space-y-1 font-mono text-xs text-ink-3">
              {run.steps.map((step, idx) => (
                <div key={idx}>{step}</div>
              ))}
            </div>
          ) : (
            <div className="font-mono text-xs text-ink-4">无展开步骤记录</div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1 font-sans text-xs">
            {isRunning && (
              <>
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => {
                    setStopping(true);
                    onCancelRun(run.id);
                  }}
                  className="font-medium text-danger hover:underline disabled:opacity-50"
                >
                  {stopping ? '正在中止…' : '停止运行'}
                </button>
                <button
                  type="button"
                  onClick={onSteerRun}
                  className="text-primary hover:underline"
                >
                  插入纠偏 (Steer)
                </button>
              </>
            )}
            {(isFailed || isCanceled) && (
              <button
                type="button"
                onClick={() => onRetryRun(run.id)}
                className="font-medium text-primary hover:underline"
              >
                重试本次执行
              </button>
            )}
            {onOpenDiff && (
              <button type="button" onClick={onOpenDiff} className="text-ink hover:underline">
                查看 Diff
              </button>
            )}
            {linkedSession && onOpenSession && (
              <button
                type="button"
                onClick={() => onOpenSession(linkedSession)}
                className="text-ink-2 hover:text-ink hover:underline"
              >
                打开会话
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
