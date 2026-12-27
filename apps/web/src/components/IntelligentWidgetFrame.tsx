import { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Eye, Maximize2, Minimize2, Sparkles } from 'lucide-react';
import { dispatchWorkCardRun } from '../agent/workRunExecutor';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { buildSandboxedWidgetHtml, type IntelligentWidgetSpec } from '../lib/intelligentUi';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';

export interface IntelligentWidgetFrameProps {
  widget: IntelligentWidgetSpec;
  onSendReply?: (replyText: string) => boolean | void;
}

const MIN_HEIGHT = 140;
const MAX_COMPACT_HEIGHT = 480;
const MAX_EXPANDED_HEIGHT = 760;

function readDocumentDark(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.documentElement.classList.contains('dark')
    || document.documentElement.getAttribute('data-theme') === 'dark'
  );
}

/**
 * Tier 2 Intelligent UI: Strictly sandboxed inline HTML/JS interactive widget.
 * Allowed ONLY in private Butler chat / Floating Chief Chat (never in multi-user rooms).
 */
export default function IntelligentWidgetFrame({
  widget,
  onSendReply,
}: IntelligentWidgetFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const openWorkCard = useUI((s) => s.openWorkPanel);
  const cards = useWorkLedger((s) => s.cards);
  const updateCard = useWorkLedger((s) => s.updateCard);
  const bots = useBotProfiles((s) => s.bots);
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');

  const [expanded, setExpanded] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [measuredHeight, setMeasuredHeight] = useState(widget.initialHeight ?? 240);
  const [dark, setDark] = useState(readDocumentDark);

  const token = useMemo(
    () => `w-${widget.id}-${Math.random().toString(36).slice(2, 10)}`,
    [widget.id],
  );

  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const observer = new MutationObserver(() => setDark(readDocumentDark()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => observer.disconnect();
  }, []);

  const srcDoc = useMemo(
    () => buildSandboxedWidgetHtml({ html: widget.html, token, dark }),
    [widget.html, token, dark],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || data.token !== token) return;

      if (data.type === 'rcx-widget:resize' && typeof data.height === 'number' && Number.isFinite(data.height)) {
        const clamped = Math.max(MIN_HEIGHT, Math.min(MAX_EXPANDED_HEIGHT, Math.ceil(data.height) + 4));
        setMeasuredHeight(clamped);
        return;
      }

      if (data.type === 'rcx-widget:action') {
        const kind = data.kind;
        if (kind === 'send_reply' && typeof data.replyText === 'string' && data.replyText.trim()) {
          onSendReply?.(data.replyText.trim().slice(0, 1500));
          return;
        }
        if (kind === 'open_work_card' && typeof data.todoId === 'string' && data.todoId.trim()) {
          openWorkCard(data.todoId.trim());
          return;
        }
        if (kind === 'dispatch_work_card' && typeof data.todoId === 'string' && data.todoId.trim()) {
          const card = cards.find((c) => c.id === data.todoId);
          if (!card) {
            toast.error('未找到对应工作卡');
            return;
          }
          const requestedAgent = typeof data.agentId === 'string' ? data.agentId : undefined;
          const targetBot =
            bots.find((b) => b.id === (requestedAgent || card.state.assigneeId))
            ?? bots.find((b) => b.id === BUILTIN_BUTLER_BOT_ID)
            ?? bots[0];
          const agentId = targetBot?.id || BUILTIN_BUTLER_BOT_ID;
          const agentName = targetBot?.name || '总管家';
          void updateCard(card.id, {
            stage: card.state.stage === 'triage' || card.state.stage === 'ready' ? 'in_progress' : card.state.stage,
            ownerKind: 'ai_dispatched',
            assigneeType: 'agent',
            assigneeId: agentId,
            waitState: 'none',
            waitReason: null,
          })
            .then((updated) =>
              dispatchWorkCardRun({
                card: updated,
                agentId,
                agentName,
                triggerSource: 'assign',
                instruction:
                  typeof data.instruction === 'string' && data.instruction.trim()
                    ? data.instruction.trim().slice(0, 1000)
                    : card.state.nextStep || card.title,
                reason: '内联交互画布触发派单',
                initiatorName: userName,
              }),
            )
            .then(() => toast.info(`已派给 ${agentName} 开跑`))
            .catch((err) => toast.error(err instanceof Error ? err.message : '派单失败'));
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [token, onSendReply, openWorkCard, cards, bots, updateCard, userName]);

  const effectiveHeight = expanded
    ? Math.max(420, Math.min(MAX_EXPANDED_HEIGHT, measuredHeight))
    : Math.min(MAX_COMPACT_HEIGHT, measuredHeight);

  return (
    <section
      data-testid="intelligent-widget-frame"
      aria-label={widget.title}
      className="my-2 overflow-hidden rounded-xl border border-line bg-surface-4 shadow-raise"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line-soft bg-surface-3/50 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles size={12} className="shrink-0 text-primary" />
          <span className="truncate font-medium text-ink">{widget.title}</span>
          <span className="shrink-0 rounded bg-fill-1 px-1.5 py-0.5 text-xs text-ink-3">沙箱画布</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            title={showSource ? '返回交互视图' : '查看 HTML 源码'}
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            {showSource ? <Eye size={12} /> : <Code2 size={12} />}
            <span>{showSource ? '预览' : '源码'}</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? '收起高度' : '展开高度'}
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            {expanded ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
        </div>
      </header>

      {showSource ? (
        <pre className="max-h-80 overflow-auto bg-surface-3/40 p-3 font-mono text-xs leading-relaxed text-ink-2">
          {widget.html}
        </pre>
      ) : (
        <iframe
          ref={iframeRef}
          title={widget.title}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{ height: `${effectiveHeight}px` }}
          className="block w-full border-0 bg-transparent transition-[height] duration-150"
        />
      )}
    </section>
  );
}
