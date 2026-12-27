import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Play,
  Search,
  Sparkles,
  Square,
} from 'lucide-react';
import { dispatchWorkCardRun } from '../agent/workRunExecutor';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import type {
  IntelligentUiAccordionNode,
  IntelligentUiAction,
  IntelligentUiChartNode,
  IntelligentUiChecklistNode,
  IntelligentUiNode,
  IntelligentUiSpec,
  IntelligentUiSurface,
  IntelligentUiTableNode,
  IntelligentUiTabsNode,
  IntelligentUiTone,
  IntelligentUiWorkListNode,
} from '../lib/intelligentUi';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

export interface IntelligentUiViewProps {
  spec: IntelligentUiSpec;
  surface: IntelligentUiSurface;
  onSendReply?: (replyText: string) => boolean | void;
  onOpenWorkCard?: (todoId: string) => void;
}

const TONE_BADGE: Record<IntelligentUiTone, string> = {
  neutral: 'bg-fill-1 text-ink-2 border-line-soft',
  primary: 'bg-primary/10 text-primary border-primary/25',
  success: 'bg-success/12 text-success border-success/25',
  warning: 'bg-warning/15 text-warning border-warning/30',
  danger: 'bg-danger/12 text-danger border-danger/25',
};

const TONE_BAR: Record<IntelligentUiTone, string> = {
  neutral: 'bg-ink-3',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
};

const TONE_CALLOUT: Record<IntelligentUiTone, string> = {
  neutral: 'border-line-soft bg-surface-3/60 text-ink-2',
  primary: 'border-primary/25 bg-primary/8 text-ink',
  success: 'border-success/25 bg-success/8 text-ink',
  warning: 'border-warning/30 bg-warning/10 text-ink',
  danger: 'border-danger/30 bg-danger/10 text-ink',
};

const STAGE_LABELS: Record<string, string> = {
  triage: '待评估',
  ready: '就绪',
  in_progress: '进行中',
  verifying: '验证中',
  done: '已完成',
};

function InteractiveTable({ node }: { node: IntelligentUiTableNode }) {
  const [query, setQuery] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = q
      ? node.rows.filter((row) =>
          node.columns.some((col) => String(row[col.key] ?? '').toLowerCase().includes(q)),
        )
      : [...node.rows];

    if (sortCol) {
      list.sort((a, b) => {
        const av = a[sortCol] ?? '';
        const bv = b[sortCol] ?? '';
        if (typeof av === 'number' && typeof bv === 'number') {
          return sortAsc ? av - bv : bv - av;
        }
        return sortAsc
          ? String(av).localeCompare(String(bv))
          : String(bv).localeCompare(String(av));
      });
    }
    return list;
  }, [node.rows, node.columns, query, sortCol, sortAsc]);

  return (
    <div className="space-y-1.5">
      {(node.title || node.searchable) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {node.title && <span className="text-xs font-medium text-ink-2">{node.title}</span>}
          {node.searchable && (
            <label className="relative flex items-center">
              <Search size={11} className="pointer-events-none absolute left-2 text-ink-4" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选..."
                className="h-6 w-36 rounded-md border border-line-soft bg-surface-3 pl-6 pr-2 text-xs text-ink outline-none focus:border-primary"
              />
            </label>
          )}
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-line-soft">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-line-soft bg-surface-3/70 text-ink-3">
              {node.columns.map((col) => (
                <th
                  key={col.key}
                  className={`px-2.5 py-1.5 font-medium ${
                    col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'
                  }`}
                >
                  {node.sortable ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (sortCol === col.key) setSortAsc((v) => !v);
                        else {
                          setSortCol(col.key);
                          setSortAsc(true);
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-ink"
                    >
                      <span>{col.label}</span>
                      <ArrowUpDown size={10} className={sortCol === col.key ? 'text-primary' : 'opacity-40'} />
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft bg-surface-4">
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={node.columns.length} className="px-2.5 py-3 text-center text-ink-4">
                  无匹配数据
                </td>
              </tr>
            ) : (
              visibleRows.map((row, idx) => (
                <tr key={idx} className="hover:bg-fill-hover/60">
                  {node.columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-2.5 py-1.5 text-ink ${
                        col.align === 'right'
                          ? 'text-right font-mono'
                          : col.align === 'center'
                            ? 'text-center'
                            : 'text-left'
                      }`}
                    >
                      {row[col.key]}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InteractiveChart({ node }: { node: IntelligentUiChartNode }) {
  const maxVal = Math.max(1, ...node.series.map((s) => Math.abs(s.value)));
  const unit = node.unit ?? '';

  if (node.chartType === 'sparkline') {
    const width = 280;
    const height = 64;
    const pad = 8;
    const minVal = Math.min(...node.series.map((s) => s.value));
    const span = Math.max(1e-6, maxVal - minVal);
    const pts = node.series
      .map((pt, i) => {
        const x =
          node.series.length === 1
            ? width / 2
            : pad + (i / (node.series.length - 1)) * (width - pad * 2);
        const y = height - pad - ((pt.value - minVal) / span) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    return (
      <div className="space-y-1 rounded-lg border border-line-soft bg-surface-3/40 p-2.5">
        {node.title && <div className="text-xs font-medium text-ink-2">{node.title}</div>}
        <svg viewBox={`0 0 ${width} ${height}`} className="h-16 w-full overflow-visible">
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={pts}
            className="text-primary"
          />
        </svg>
        <div className="flex items-center justify-between text-xs text-ink-4">
          <span>{node.series[0]?.label}</span>
          <span className="font-mono text-ink-2">
            {node.series[node.series.length - 1]?.value}
            {unit}
          </span>
          <span>{node.series[node.series.length - 1]?.label}</span>
        </div>
      </div>
    );
  }

  if (node.chartType === 'bar') {
    return (
      <div className="space-y-2 rounded-lg border border-line-soft bg-surface-3/40 p-2.5">
        {node.title && <div className="text-xs font-medium text-ink-2">{node.title}</div>}
        <div className="flex h-28 items-end gap-2 pt-4">
          {node.series.map((pt, idx) => {
            const pct = Math.max(6, Math.round((Math.abs(pt.value) / maxVal) * 100));
            return (
              <div
                key={`${pt.label}-${idx}`}
                title={pt.hint || `${pt.label}: ${pt.value}${unit}`}
                className="flex min-w-0 flex-1 flex-col items-center gap-1"
              >
                <span className="font-mono text-xs text-ink-3">
                  {pt.value}
                  {unit}
                </span>
                <div className="flex h-16 w-full items-end justify-center">
                  <div
                    style={{ height: `${pct}%` }}
                    className={`w-full max-w-[28px] rounded-t transition-all ${TONE_BAR[pt.tone ?? 'primary']}`}
                  />
                </div>
                <span className="w-full truncate text-center text-xs text-ink-3">{pt.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // horizontal_bar
  return (
    <div className="space-y-2 rounded-lg border border-line-soft bg-surface-3/40 p-2.5">
      {node.title && <div className="text-xs font-medium text-ink-2">{node.title}</div>}
      <div className="space-y-1.5">
        {node.series.map((pt, idx) => {
          const pct = Math.max(3, Math.round((Math.abs(pt.value) / maxVal) * 100));
          return (
            <div key={`${pt.label}-${idx}`} title={pt.hint} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate text-ink-2">{pt.label}</span>
                <span className="shrink-0 font-mono text-ink">
                  {pt.value}
                  {unit}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-2">
                <div
                  style={{ width: `${pct}%` }}
                  className={`h-full rounded-full transition-all ${TONE_BAR[pt.tone ?? 'primary']}`}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function InteractiveChecklist({
  node,
  surface,
  onSendReply,
}: {
  node: IntelligentUiChecklistNode;
  surface: IntelligentUiSurface;
  onSendReply?: (replyText: string) => boolean | void;
}) {
  const bots = useBotProfiles((s) => s.bots);
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const cards = useWorkLedger((s) => s.cards);
  const createCard = useWorkLedger((s) => s.createCard);
  const updateCard = useWorkLedger((s) => s.updateCard);

  const [checkedIds, setCheckedIds] = useState<Set<string>>(
    () => new Set(node.items.filter((i) => i.checked).map((i) => i.id)),
  );
  const [selectedBotId, setSelectedBotId] = useState<string>(
    () => bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)?.id || bots[0]?.id || BUILTIN_BUTLER_BOT_ID,
  );
  const [submitting, setSubmitting] = useState(false);
  const [doneBanner, setDoneBanner] = useState<string | null>(null);

  const toggle = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedItems = node.items.filter((i) => checkedIds.has(i.id));
  const canLocalDispatch = surface === 'butler' && (node.batchActionKind === 'dispatch_work_cards' || node.batchActionKind === 'create_and_dispatch');

  const handleBatch = async () => {
    if (selectedItems.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      if (canLocalDispatch) {
        const fallbackBot = bots.find((b) => b.id === selectedBotId) ?? bots[0];
        let dispatched = 0;
        for (const item of selectedItems) {
          const targetBot = bots.find((b) => b.id === item.suggestedAgentId) ?? fallbackBot;
          const agentId = targetBot?.id || BUILTIN_BUTLER_BOT_ID;
          const agentName = targetBot?.name || '总管家';
          let targetCard = item.todoId ? cards.find((c) => c.id === item.todoId) : undefined;
          if (!targetCard) {
            targetCard = await createCard({
              title: item.label,
              note: item.detail || item.instruction || undefined,
              stage: 'in_progress',
              priority: 2,
              ownerKind: 'ai_dispatched',
              assigneeType: 'agent',
              assigneeId: agentId,
              source: 'manual',
            });
          } else {
            targetCard = await updateCard(targetCard.id, {
              stage: 'in_progress',
              ownerKind: 'ai_dispatched',
              assigneeType: 'agent',
              assigneeId: agentId,
              waitState: 'none',
              waitReason: null,
            });
          }
          void dispatchWorkCardRun({
            card: targetCard,
            agentId,
            agentName,
            triggerSource: 'assign',
            instruction: item.instruction || item.detail || item.label,
            reason: '交互式清单批量派单开跑',
            initiatorName: userName,
          }).catch((err) => toast.error(err instanceof Error ? err.message : '派单失败'));
          dispatched += 1;
        }
        const msg = `已将 ${dispatched} 项派给员工开跑`;
        setDoneBanner(msg);
        toast.info(msg);
      } else {
        const lines = selectedItems.map((i) => `- ${i.label}`).join('\n');
        const reply = `已勾选以下 ${selectedItems.length} 项：\n${lines}`;
        onSendReply?.(reply);
        setDoneBanner(`已提交 ${selectedItems.length} 项`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '执行失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-line-soft bg-surface-3/30 p-2.5">
      {node.title && <div className="text-xs font-medium text-ink-2">{node.title}</div>}
      <div className="divide-y divide-line-soft/60">
        {node.items.map((item) => {
          const checked = checkedIds.has(item.id);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => toggle(item.id)}
              className="flex w-full items-start gap-2 py-1.5 text-left text-xs transition-colors hover:bg-fill-hover/50"
            >
              {checked ? (
                <CheckSquare size={14} className="mt-0.5 shrink-0 text-primary" />
              ) : (
                <Square size={14} className="mt-0.5 shrink-0 text-ink-4" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className={checked ? 'font-medium text-ink' : 'text-ink-2'}>{item.label}</span>
                  {item.badge && (
                    <span className="rounded bg-fill-1 px-1.5 py-0.5 text-xs text-ink-3">{item.badge}</span>
                  )}
                </div>
                {item.detail && <div className="text-xs text-ink-3">{item.detail}</div>}
              </div>
            </button>
          );
        })}
      </div>

      {(node.batchActionLabel || node.batchActionKind) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft/70 pt-2">
          <div className="flex items-center gap-2">
            {canLocalDispatch && bots.length > 0 && (
              <select
                aria-label="指派员工"
                value={selectedBotId}
                onChange={(e) => setSelectedBotId(e.target.value)}
                className="h-6 rounded-md border border-line-soft bg-surface-4 px-1.5 text-xs text-ink-2 outline-none"
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            {doneBanner && (
              <span className="inline-flex items-center gap-1 text-xs text-success">
                <Check size={11} />
                {doneBanner}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={selectedItems.length === 0 || submitting}
            onClick={() => void handleBatch()}
            className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
          >
            <Play size={10} />
            {submitting
              ? '处理中…'
              : `${node.batchActionLabel || '提交已选项'} (${selectedItems.length})`}
          </button>
        </div>
      )}
    </div>
  );
}

function InteractiveWorkList({
  node,
  surface,
  onOpenWorkCard,
  onSendReply,
}: {
  node: IntelligentUiWorkListNode;
  surface: IntelligentUiSurface;
  onOpenWorkCard?: (todoId: string) => void;
  onSendReply?: (replyText: string) => boolean | void;
}) {
  const cards = useWorkLedger((s) => s.cards);
  const runs = useWorkLedger((s) => s.runs);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const bots = useBotProfiles((s) => s.bots);
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [dispatchedIds, setDispatchedIds] = useState<Set<string>>(() => new Set());

  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const activeRunCardIds = useMemo(
    () =>
      new Set(
        runs
          .filter((r) => r.status === 'running' || r.status === 'queued' || r.status === 'verifying')
          .map((r) => r.todoId),
      ),
    [runs],
  );

  const handleDispatch = async (item: IntelligentUiWorkListNode['items'][number]) => {
    if (dispatchingId) return;
    const liveCard = cardById.get(item.todoId);
    if (!liveCard || surface === 'room') {
      onSendReply?.(`请派员工推进工作卡：${item.title} (${item.todoId})`);
      setDispatchedIds((prev) => new Set(prev).add(item.todoId));
      return;
    }
    setDispatchingId(item.todoId);
    try {
      const targetBot =
        bots.find((b) => b.id === (item.suggestedAgentId || liveCard.state.assigneeId))
        ?? bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)
        ?? bots[0];
      const agentId = targetBot?.id || BUILTIN_BUTLER_BOT_ID;
      const agentName = targetBot?.name || '总管家';
      const updated = await updateCard(liveCard.id, {
        stage: liveCard.state.stage === 'triage' || liveCard.state.stage === 'ready' ? 'in_progress' : liveCard.state.stage,
        ownerKind: 'ai_dispatched',
        assigneeType: 'agent',
        assigneeId: agentId,
        waitState: 'none',
        waitReason: null,
      });
      void dispatchWorkCardRun({
        card: updated,
        agentId,
        agentName,
        triggerSource: 'assign',
        instruction: liveCard.state.nextStep || item.summary || liveCard.title,
        reason: '交互式进度卡一键派单开跑',
        initiatorName: userName,
      }).catch((err) => toast.error(err instanceof Error ? err.message : '派单失败'));
      setDispatchedIds((prev) => new Set(prev).add(item.todoId));
      toast.info(`已派给 ${agentName} 开跑`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '派单失败');
    } finally {
      setDispatchingId(null);
    }
  };

  return (
    <div className="space-y-1.5">
      {node.title && <div className="text-xs font-medium text-ink-2">{node.title}</div>}
      <div className="divide-y divide-line-soft rounded-lg border border-line-soft bg-surface-4">
        {node.items.map((item) => {
          const liveCard = cardById.get(item.todoId);
          const isRunning = activeRunCardIds.has(item.todoId) || dispatchedIds.has(item.todoId);
          const stageKey = liveCard?.state.stage || item.stage || '';
          const stageLabel = STAGE_LABELS[stageKey] || stageKey;
          const liveAssignee = liveCard?.state.assigneeId
            ? bots.find((b) => b.id === liveCard.state.assigneeId)?.name || item.assigneeName
            : item.assigneeName;
          const tone: IntelligentUiTone = isRunning
            ? 'primary'
            : liveCard?.state.waitState && liveCard.state.waitState !== 'none'
              ? 'warning'
              : item.tone ?? 'neutral';

          return (
            <div key={item.todoId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_BAR[tone]} ${isRunning ? 'animate-pulse' : ''}`} />
                  <span className="truncate font-medium text-ink">{liveCard?.title || item.title}</span>
                  {stageLabel && (
                    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${TONE_BADGE[tone]}`}>
                      {isRunning ? '运行中' : stageLabel}
                    </span>
                  )}
                </div>
                {(item.summary || liveAssignee) && (
                  <div className="truncate pl-3 text-xs text-ink-3">
                    {liveAssignee ? `${liveAssignee} · ` : ''}
                    {item.summary || liveCard?.state.waitReason || liveCard?.state.nextStep || ''}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {liveCard && onOpenWorkCard && (
                  <button
                    type="button"
                    onClick={() => onOpenWorkCard(liveCard.id)}
                    title="在工作空间打开详情"
                    className="inline-flex items-center gap-1 rounded-md border border-line-soft px-2 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink"
                  >
                    <ExternalLink size={10} />
                    查看
                  </button>
                )}
                {item.canDispatch !== false && !isRunning && stageKey !== 'done' && (
                  <button
                    type="button"
                    disabled={dispatchingId === item.todoId}
                    onClick={() => void handleDispatch(item)}
                    className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <Play size={10} />
                    开跑
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function InteractiveTabs({
  node,
  renderNode,
}: {
  node: IntelligentUiTabsNode;
  renderNode: (child: IntelligentUiNode, key: string) => React.ReactNode;
}) {
  const [activeId, setActiveId] = useState(node.tabs[0]?.id ?? '');
  const activeTab = node.tabs.find((t) => t.id === activeId) ?? node.tabs[0];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1 border-b border-line-soft pb-1.5">
        {node.tabs.map((tab) => {
          const active = tab.id === activeTab?.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveId(tab.id)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${
                active
                  ? 'bg-fill-active font-medium text-ink'
                  : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge && (
                <span className="rounded-full bg-fill-2 px-1.5 py-0.2 font-mono text-2xs text-ink-2">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="space-y-2">
        {activeTab?.children.map((child, idx) => renderNode(child, `${activeTab.id}-${idx}`))}
      </div>
    </div>
  );
}

function InteractiveAccordion({
  node,
  renderNode,
}: {
  node: IntelligentUiAccordionNode;
  renderNode: (child: IntelligentUiNode, key: string) => React.ReactNode;
}) {
  const [open, setOpen] = useState(Boolean(node.defaultOpen));
  return (
    <div className="rounded-lg border border-line-soft bg-surface-3/30">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-ink hover:bg-fill-hover/60"
      >
        <span>{node.title}</span>
        {open ? <ChevronDown size={13} className="text-ink-3" /> : <ChevronRight size={13} className="text-ink-3" />}
      </button>
      {open && (
        <div className="space-y-2 border-t border-line-soft px-3 py-2.5">
          {node.children.map((child, idx) => renderNode(child, `acc-${idx}`))}
        </div>
      )}
    </div>
  );
}

export default function IntelligentUiView({
  spec,
  surface,
  onSendReply,
  onOpenWorkCard,
}: IntelligentUiViewProps) {
  const openWorkCardInSpace = useUI((s) => s.openWorkPanel);
  const cards = useWorkLedger((s) => s.cards);
  const createCard = useWorkLedger((s) => s.createCard);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const bots = useBotProfiles((s) => s.bots);
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const [actedIds, setActedIds] = useState<Set<string>>(() => new Set());

  const openCard = (todoId: string) => {
    if (onOpenWorkCard) {
      onOpenWorkCard(todoId);
    } else {
      openWorkCardInSpace(todoId);
    }
  };

  const executeAction = async (action: IntelligentUiAction) => {
    try {
      if (action.kind === 'open_work_card' && action.todoId) {
        openCard(action.todoId);
        return;
      }
      if (action.kind === 'dispatch_work_card' && action.todoId && surface === 'butler') {
        const card = cards.find((c) => c.id === action.todoId);
        if (card) {
          const targetBot =
            bots.find((b) => b.id === (action.agentId || card.state.assigneeId))
            ?? bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)
            ?? bots[0];
          const agentId = targetBot?.id || BUILTIN_BUTLER_BOT_ID;
          const agentName = targetBot?.name || '总管家';
          const updated = await updateCard(card.id, {
            stage: card.state.stage === 'triage' || card.state.stage === 'ready' ? 'in_progress' : card.state.stage,
            ownerKind: 'ai_dispatched',
            assigneeType: 'agent',
            assigneeId: agentId,
            waitState: 'none',
            waitReason: null,
          });
          void dispatchWorkCardRun({
            card: updated,
            agentId,
            agentName,
            triggerSource: 'assign',
            instruction: action.instruction || card.state.nextStep || card.title,
            reason: `交互按钮触发：${action.label}`,
            initiatorName: userName,
          }).catch((err) => toast.error(err instanceof Error ? err.message : '派单失败'));
          setActedIds((prev) => new Set(prev).add(action.id));
          toast.info(`已派给 ${agentName} 开跑`);
          return;
        }
      }
      if (action.kind === 'create_work_card' && action.title && surface === 'butler') {
        const targetBot =
          bots.find((b) => b.id === action.agentId)
          ?? bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)
          ?? bots[0];
        const agentId = targetBot?.id || BUILTIN_BUTLER_BOT_ID;
        const created = await createCard({
          title: action.title,
          goal: action.goal || null,
          note: action.instruction || action.goal || undefined,
          stage: 'in_progress',
          priority: 2,
          ownerKind: 'ai_dispatched',
          assigneeType: 'agent',
          assigneeId: agentId,
          source: 'manual',
        });
        void dispatchWorkCardRun({
          card: created,
          agentId,
          agentName: targetBot?.name || '总管家',
          triggerSource: 'assign',
          instruction: action.instruction || action.goal || action.title,
          reason: `交互卡片新建并开跑：${action.title}`,
          initiatorName: userName,
        }).catch(() => undefined);
        setActedIds((prev) => new Set(prev).add(action.id));
        toast.info(`已建卡并派给 ${targetBot?.name || '总管家'} 开跑`);
        return;
      }
      const reply = action.replyText || action.label;
      if (reply) {
        onSendReply?.(reply);
        setActedIds((prev) => new Set(prev).add(action.id));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作执行失败');
    }
  };

  const renderNode = (node: IntelligentUiNode, key: string): React.ReactNode => {
    switch (node.type) {
      case 'stat': {
        const tone = node.tone ?? 'neutral';
        return (
          <div key={key} className="rounded-lg border border-line-soft bg-surface-3/40 px-3 py-2">
            <div className="text-xs text-ink-3">{node.label}</div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="font-mono text-base font-semibold text-ink">{node.value}</span>
              {node.delta && (
                <span className={`rounded px-1 py-0.2 text-xs ${TONE_BADGE[tone]}`}>{node.delta}</span>
              )}
            </div>
          </div>
        );
      }
      case 'progress': {
        const tone = node.tone ?? 'primary';
        return (
          <div key={key} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-ink">{node.label}</span>
              <span className="font-mono text-ink-3">{node.value}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-2">
              <div
                style={{ width: `${node.value}%` }}
                className={`h-full rounded-full transition-all ${TONE_BAR[tone]}`}
              />
            </div>
            {node.detail && <div className="text-xs text-ink-3">{node.detail}</div>}
          </div>
        );
      }
      case 'badge':
        return (
          <span
            key={key}
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${TONE_BADGE[node.tone ?? 'neutral']}`}
          >
            {node.label}
          </span>
        );
      case 'callout':
        return (
          <div key={key} className={`rounded-lg border px-3 py-2 text-xs ${TONE_CALLOUT[node.tone ?? 'neutral']}`}>
            {node.title && <div className="font-medium">{node.title}</div>}
            <div className="whitespace-pre-wrap leading-relaxed opacity-90">{node.body}</div>
          </div>
        );
      case 'text':
        return (
          <p key={key} className={`whitespace-pre-wrap text-xs leading-relaxed ${node.muted ? 'text-ink-3' : 'text-ink'}`}>
            {node.content}
          </p>
        );
      case 'table':
        return <InteractiveTable key={key} node={node} />;
      case 'chart':
        return <InteractiveChart key={key} node={node} />;
      case 'timeline':
        return (
          <div key={key} className="space-y-1.5">
            {node.title && <div className="text-xs font-medium text-ink-2">{node.title}</div>}
            <div className="space-y-2 border-l border-line-soft pl-3">
              {node.items.map((item, idx) => {
                const dotColor =
                  item.status === 'done'
                    ? 'bg-success'
                    : item.status === 'active'
                      ? 'bg-primary'
                      : item.status === 'blocked'
                        ? 'bg-danger'
                        : 'bg-ink-4';
                return (
                  <div key={idx} className="relative text-xs">
                    <span className={`absolute -left-[16.5px] top-1.5 h-2 w-2 rounded-full ${dotColor}`} />
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink">{item.title}</span>
                      {item.time && <span className="shrink-0 font-mono text-xs text-ink-4">{item.time}</span>}
                    </div>
                    {item.detail && <div className="text-xs text-ink-3">{item.detail}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        );
      case 'checklist':
        return <InteractiveChecklist key={key} node={node} surface={surface} onSendReply={onSendReply} />;
      case 'work_list':
        return (
          <InteractiveWorkList
            key={key}
            node={node}
            surface={surface}
            onOpenWorkCard={openCard}
            onSendReply={onSendReply}
          />
        );
      case 'actions':
        return (
          <div key={key} className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {node.buttons.map((btn) => {
              const acted = actedIds.has(btn.id);
              const cls =
                btn.variant === 'primary'
                  ? 'bg-primary text-white hover:opacity-90'
                  : btn.variant === 'danger'
                    ? 'border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20'
                    : btn.variant === 'ghost'
                      ? 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                      : 'border border-line-soft bg-surface-3 text-ink hover:bg-fill-hover';
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => void executeAction(btn)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${cls}`}
                >
                  {acted && <Check size={10} />}
                  <span>{btn.label}</span>
                </button>
              );
            })}
          </div>
        );
      case 'stack':
        return (
          <div
            key={key}
            className={
              node.direction === 'horizontal'
                ? 'flex flex-wrap items-center gap-2'
                : 'space-y-2'
            }
          >
            {node.children.map((child, idx) => renderNode(child, `${key}-s-${idx}`))}
          </div>
        );
      case 'grid': {
        const colsClass =
          node.columns === 4
            ? 'grid-cols-2 sm:grid-cols-4'
            : node.columns === 3
              ? 'grid-cols-2 sm:grid-cols-3'
              : 'grid-cols-1 sm:grid-cols-2';
        return (
          <div key={key} className={`grid gap-2 ${colsClass}`}>
            {node.children.map((child, idx) => renderNode(child, `${key}-g-${idx}`))}
          </div>
        );
      }
      case 'tabs':
        return <InteractiveTabs key={key} node={node} renderNode={renderNode} />;
      case 'accordion':
        return <InteractiveAccordion key={key} node={node} renderNode={renderNode} />;
    }
  };

  return (
    <section
      data-testid="intelligent-ui-card"
      aria-label={spec.title}
      className="my-2 overflow-hidden rounded-xl border border-line bg-surface-4 shadow-raise"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line-soft bg-surface-3/50 px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles size={13} className="shrink-0 text-primary" />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-ink">{spec.title}</div>
            {spec.subtitle && <div className="truncate text-xs text-ink-3">{spec.subtitle}</div>}
          </div>
        </div>
        <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
          {surface === 'room' ? '协作交互' : 'Intelligent UI'}
        </span>
      </header>
      <div className="space-y-2.5 p-3.5">
        {spec.nodes.map((node, idx) => renderNode(node, `${spec.id}-${idx}`))}
      </div>
    </section>
  );
}
