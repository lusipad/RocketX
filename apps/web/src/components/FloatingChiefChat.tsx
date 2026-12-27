import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Maximize2, Minimize2, Plus, Sparkles, X } from 'lucide-react';
import ButlerConversation from './ButlerConversation';
import ChiefQuickActionBar from './ChiefQuickActionBar';
import IntelligentUiView from './IntelligentUiView';
import type { IntelligentUiNode, IntelligentUiSpec } from '../lib/intelligentUi';
import { useAuth } from '../stores/auth';
import { useBotLookAround } from '../stores/botLookAround';
import { useBotProfiles } from '../stores/botProfiles';
import { useBotTrust } from '../stores/botTrust';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { getActivePartner } from '../stores/partners';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

type ResizeEdge = 'left' | 'top' | 'top-left';
type ChiefDrawerTab = 'chat' | 'glance';

const DEFAULT_WIDTH = 460;
const DEFAULT_HEIGHT = 580;
const MIN_WIDTH = 340;
const MIN_HEIGHT = 400;

/**
 * Lightweight Multica-style floating Chief Agent chat drawer.
 * Includes a zero-token live "进度速览" Intelligent UI tab alongside the chat tab.
 */
export default function FloatingChiefChat() {
  const open = useUI((s) => s.floatingChatOpen);
  const setOpen = useUI((s) => s.setFloatingChatOpen);
  const module = useUI((s) => s.module);
  const butlerView = useUI((s) => s.butlerView);
  const openFullConversation = useUI((s) => s.openButlerConversation);
  const openWorkPanel = useUI((s) => s.openWorkPanel);
  const scope = useAuth(() => resolveButlerAccountScope());
  const partner = getActivePartner(scope);

  const activeThreadId = useCodexWorkspace((s) => s.activeThreadId);
  const threads = useCodexWorkspace((s) => s.threads);
  const showWorkspaceLanding = useCodexWorkspace((s) => s.showWorkspaceLanding);

  const cards = useWorkLedger((s) => s.cards);
  const runs = useWorkLedger((s) => s.runs);
  const comments = useWorkLedger((s) => s.comments);
  const bots = useBotProfiles((s) => s.bots);
  const lookScope = useBotLookAround((s) => s.accountScope);
  const lookSuggestions = useBotLookAround((s) => s.suggestions);
  const vetoActions = useBotTrust((s) => s.vetoActions);

  const [drawerTab, setDrawerTab] = useState<ChiefDrawerTab>('chat');
  const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
  const [maximized, setMaximized] = useState(false);
  const dragRef = useRef<{
    edge: ResizeEdge;
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null>(null);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const maxW = Math.max(MIN_WIDTH, window.innerWidth - 72);
      const maxH = Math.max(MIN_HEIGHT, window.innerHeight - 40);
      let nextW = drag.startW;
      let nextH = drag.startH;
      if (drag.edge === 'left' || drag.edge === 'top-left') {
        nextW = Math.min(maxW, Math.max(MIN_WIDTH, drag.startW + (drag.startX - e.clientX)));
      }
      if (drag.edge === 'top' || drag.edge === 'top-left') {
        nextH = Math.min(maxH, Math.max(MIN_HEIGHT, drag.startH + (drag.startY - e.clientY)));
      }
      setSize({ width: Math.round(nextW), height: Math.round(nextH) });
    };
    const onPointerUp = () => {
      dragRef.current = null;
      document.body.style.userSelect = '';
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const liveGlanceSpec = useMemo<IntelligentUiSpec>(() => {
    const botNameById = new Map(bots.map((b) => [b.id, b.name]));
    const openCards = cards.filter((c) => !c.done && c.state.stage !== 'done' && c.state.waitState !== 'canceled');
    const activeRuns = runs.filter((r) => r.status === 'running' || r.status === 'queued' || r.status === 'verifying');
    const blockedCards = openCards.filter((c) => c.state.waitState !== 'none');
    const unassignedCards = openCards.filter((c) => !c.state.assigneeId && (c.state.stage === 'triage' || c.state.stage === 'ready'));
    const unansweredQuestions = comments.filter((cm) => cm.kind === 'question' && !cm.answeredAt);
    const openDiscoveries = lookScope === scope ? lookSuggestions.filter((s) => s.status === 'open') : [];
    const pendingVetos = vetoActions.filter((v) => v.status === 'pending' || v.status === 'ready_to_execute');

    const progressItems = openCards.slice(0, 8).map((c) => {
      const latestRun = runs
        .filter((r) => r.todoId === c.id)
        .sort((a, b) => (b.startedAt || b.updatedAt) - (a.startedAt || a.updatedAt))[0];
      return {
        todoId: c.id,
        title: c.title,
        stage: c.state.stage,
        assigneeName: c.state.assigneeId ? (botNameById.get(c.state.assigneeId) ?? '员工') : '未指派',
        summary: c.state.waitReason || latestRun?.summary || c.state.nextStep || undefined,
        tone: (c.state.waitState !== 'none'
          ? 'warning'
          : latestRun?.status === 'running'
            ? 'primary'
            : 'neutral') as 'warning' | 'primary' | 'neutral',
        canDispatch: true,
        suggestedAgentId: c.state.assigneeId ?? undefined,
      };
    });

    const gapChecklistItems = [
      ...openDiscoveries.slice(0, 6).map((s) => ({
        id: `disc-${s.id}`,
        label: s.title,
        detail: s.why,
        checked: s.severity === 'high',
        badge: '主动发现',
        suggestedAgentId: s.botId,
        instruction: s.ask,
      })),
      ...unassignedCards.slice(0, 6).map((c) => ({
        id: `unassigned-${c.id}`,
        label: c.title,
        detail: c.state.nextStep || '尚未指派负责人',
        checked: false,
        badge: '未认领',
        todoId: c.id,
      })),
    ];

    const nodes: IntelligentUiNode[] = [
      {
        type: 'grid',
        columns: 4,
        children: [
          { type: 'stat', label: '运行中', value: String(activeRuns.length), tone: activeRuns.length > 0 ? 'primary' : 'neutral' },
          { type: 'stat', label: '待拍板', value: String(unansweredQuestions.length + pendingVetos.length), tone: unansweredQuestions.length + pendingVetos.length > 0 ? 'warning' : 'neutral' },
          { type: 'stat', label: '阻塞/等待', value: String(blockedCards.length), tone: blockedCards.length > 0 ? 'danger' : 'neutral' },
          { type: 'stat', label: '漏项/发现', value: String(gapChecklistItems.length), tone: gapChecklistItems.length > 0 ? 'primary' : 'success' },
        ],
      },
      {
        type: 'tabs',
        tabs: [
          {
            id: 'progress',
            label: '工作进度',
            badge: String(openCards.length),
            children: progressItems.length > 0
              ? [{ type: 'work_list', items: progressItems }]
              : [{ type: 'callout', body: '当前没有进行中的工作卡。', tone: 'neutral' }],
          },
          {
            id: 'gaps',
            label: '查漏补缺',
            badge: String(gapChecklistItems.length),
            children: gapChecklistItems.length > 0
              ? [{
                  type: 'checklist',
                  id: 'chief-glance-gaps',
                  title: '勾选希望交给员工接手或建卡开跑的事项',
                  items: gapChecklistItems,
                  batchActionLabel: '交由员工开跑',
                  batchActionKind: 'create_and_dispatch',
                }]
              : [{ type: 'callout', body: '暂无未认领工作卡或新的主动发现异常。', tone: 'success' }],
          },
        ],
      },
      {
        type: 'actions',
        buttons: [
          {
            id: 'ask-chief-deep',
            label: '让管家结合群消息深入查漏补缺',
            variant: 'primary',
            kind: 'send_reply',
            replyText: '帮我结合工作卡、最近群里 @ 我的消息和 PR/CI 状况，全面盘点一下最近在做的事情进度，用交互式卡片列出查漏补缺和建议分担的项。',
          },
        ],
      },
    ];

    return {
      id: 'chief-live-glance',
      title: '实时工作进度与查漏速览',
      subtitle: '零 Token 直连本地工作账本 · 点按钮直接查看或派单开跑',
      nodes,
    };
  }, [cards, runs, comments, bots, lookScope, scope, lookSuggestions, vetoActions]);

  // Suppress floating drawer when already viewing full-screen Chief Agent conversation.
  if (!open || (module === 'butler-view' && butlerView === 'conversation')) {
    return null;
  }

  const chiefName = partner?.name || '总管家';
  const initials = Array.from(chiefName.trim())[0] ?? '管';
  const activeThread = activeThreadId
    ? threads.find((th) => th.id === activeThreadId)
    : undefined;
  const threadLabel = activeThread?.name?.trim() || activeThread?.preview?.trim() || '按需对话';

  const startResize = (edge: ResizeEdge, e: React.PointerEvent) => {
    e.preventDefault();
    setMaximized(false);
    document.body.style.userSelect = 'none';
    dragRef.current = {
      edge,
      startX: e.clientX,
      startY: e.clientY,
      startW: size.width,
      startH: size.height,
    };
  };

  const panelStyle = maximized
    ? { width: 'min(820px, calc(100vw - 72px))', height: 'min(760px, calc(100vh - 48px))' }
    : { width: `${size.width}px`, height: `${size.height}px` };

  const handleGlanceReply = (replyText: string) => {
    setDrawerTab('chat');
    void useCodexWorkspace.getState().send(replyText);
  };

  return (
    <div
      role="dialog"
      aria-label={`${chiefName} 对话`}
      style={panelStyle}
      className="fixed right-4 bottom-4 z-40 flex max-h-[calc(100vh-40px)] max-w-[calc(100vw-72px)] flex-col overflow-hidden rounded-xl border border-line bg-surface-4 shadow-pop"
    >
      {/* Drag-resize handles: left edge, top edge, top-left corner */}
      <div
        aria-hidden="true"
        onPointerDown={(e) => startResize('left', e)}
        className="absolute top-3 bottom-0 left-0 z-20 w-1.5 cursor-ew-resize"
      />
      <div
        aria-hidden="true"
        onPointerDown={(e) => startResize('top', e)}
        className="absolute top-0 right-0 left-3 z-20 h-1.5 cursor-ns-resize"
      />
      <div
        aria-hidden="true"
        onPointerDown={(e) => startResize('top-left', e)}
        className="absolute top-0 left-0 z-30 h-3 w-3 cursor-nwse-resize"
      />

      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line-soft px-3.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-fill-2 text-2xs font-medium text-ink">
            {initials}
          </span>
          <span className="shrink-0 font-medium text-ink">{chiefName}</span>
          <div className="flex shrink-0 items-center rounded-md border border-line-soft bg-surface-3 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setDrawerTab('chat')}
              className={`rounded px-1.5 py-0.5 transition-colors ${
                drawerTab === 'chat' ? 'bg-surface-4 font-medium text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
              }`}
            >
              对话
            </button>
            <button
              type="button"
              onClick={() => setDrawerTab('glance')}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
                drawerTab === 'glance' ? 'bg-surface-4 font-medium text-primary shadow-xs' : 'text-ink-3 hover:text-ink'
              }`}
            >
              <Sparkles size={10} />
              进度速览
            </button>
          </div>
          {drawerTab === 'chat' && (
            <span className="truncate text-ink-3" title={threadLabel}>{threadLabel}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setDrawerTab('chat');
              showWorkspaceLanding();
            }}
            title="开启新对话"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            onClick={() => setMaximized((v) => !v)}
            title={maximized ? '还原尺寸' : '放大窗口'}
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              openFullConversation();
            }}
            title="切到全屏对话页"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <ExternalLink size={13} />
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            title="关闭 (Ctrl+Shift+J)"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
          >
            <X size={14} />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        {drawerTab === 'glance' ? (
          <div className="h-full overflow-y-auto px-3 py-2">
            <IntelligentUiView
              spec={liveGlanceSpec}
              surface="butler"
              onSendReply={handleGlanceReply}
              onOpenWorkCard={(todoId) => {
                setOpen(false);
                openWorkPanel(todoId);
              }}
            />
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col">
            <ChiefQuickActionBar onTrigger={(prompt) => handleGlanceReply(prompt)} />
            <div className="min-h-0 flex-1 overflow-hidden">
              <ButlerConversation embedded floating />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
