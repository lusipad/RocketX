import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { normalizeEnvironmentPath as pathKey, useAgentEnvironments } from '../stores/agentEnvironments';
import { useAuth } from '../stores/auth';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useUI } from '../stores/ui';
import { toast } from '../stores/toast';
import { canVisitThread, useThreadTransition, visitConversation } from './threadNavigation';

type UI = ReturnType<typeof useUI.getState>;
type Location = { module: UI['module']; view?: UI['butlerView']; root?: string; thread?: string };
type Trail = { entries: Location[]; index: number };

function record(trail: Trail, next: Location) {
  const current = trail.entries[trail.index];
  if (current && current.module === next.module && current.view === next.view
    && current.root === next.root && current.thread === next.thread) return trail;
  const entries = [...trail.entries.slice(0, trail.index + 1), next].slice(-32);
  return { entries, index: entries.length - 1 };
}

export default function WorkspaceHistory() {
  const account = useAuth(() => resolveButlerAccountScope());
  const scope = useCodexWorkspace(state => state.scope);
  const provider = useUI(state => state.aiRuntimeProvider);
  return <AccountHistory key={JSON.stringify([account, scope, provider])} />;
}

function AccountHistory() {
  const t = useT();
  const toolbar = useRef<HTMLDivElement>(null);
  const [trail, setTrail] = useState<Trail>({ entries: [], index: -1 });
  const module = useUI(s => s.module);
  const view = useUI(s => s.module === 'butler-view' ? s.butlerView : undefined);
  const hosted = useUI(s => s.selectedHostedSessionKey);
  const root = useCodexWorkspace(s => s.workspaceRoot);
  const thread = useCodexWorkspace(s => s.activeThreadId);
  const threads = useCodexWorkspace(s => s.threads);
  const roots = useCodexWorkspace(s => s.workspaceRoots);
  const projects = useAgentEnvironments(s => s.environments);
  const pending = useThreadTransition(s => s.pending);
  const busy = !!pending?.();

  // Store destinations only. Never put prompts, output, or an action to replay in the trail.
  useLayoutEffect(() => {
    if (busy || (view === 'conversation' && hosted)) return;
    const next = view === 'conversation' && root ? { module, view, root, thread } : { module, view };
    if (next.root && next.thread && !canVisitThread(next.root, next.thread)) return;
    setTrail(previous => record(previous, next));
  }, [module, view, root, thread, hosted, busy, threads]);

  const find = (step: -1 | 1) => {
    for (let i = trail.index + step; i >= 0 && i < trail.entries.length; i += step) {
      const item = trail.entries[i];
      if (!item.root) return i;
      const key = pathKey(item.root);
      if (pathKey(root) !== key && !roots.some(path => pathKey(path) === key)
        && !projects.some(project => pathKey(project.path) === key)) continue;
      if (!item.thread || canVisitThread(item.root, item.thread)) return i;
    }
    return -1;
  };
  const previous = find(-1);
  const next = find(1);
  const jump = (index: number) => {
    if (busy || index < 0) return;
    const target = trail.entries[index];
    setTrail({ ...trail, index });
    if (target.root) {
      void visitConversation(target.root, target.thread).catch(reason =>
        toast.error(reason, t('butler.history.openThreadFailed')));
    } else if (target.view) useUI.getState().setButlerView(target.view);
    else useUI.getState().setModule(target.module);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented
        || event.isComposing || !toolbar.current?.getClientRects().length) return;
      const index = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : -1;
      if (index === -1 || busy || document.querySelector('[aria-modal="true"],[data-context-menu]')) return;
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true],[role=menu],.xterm')) return;
      event.preventDefault();
      jump(index);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  const button = (index: number, back: boolean) => {
    const label = t(back ? 'nav.workspace.previous' : 'nav.workspace.next');
    const shortcut = back ? 'Alt+ArrowLeft' : 'Alt+ArrowRight';
    const target = trail.entries[index];
    const name = target?.thread ? threads.find(thread => thread.id === target.thread)?.name : undefined;
    const Icon = back ? ArrowLeft : ArrowRight;
    return (
      <button type="button" aria-label={label} aria-keyshortcuts={shortcut}
        title={name ? `${label} · ${name} (${shortcut})` : `${label} (${shortcut})`}
        disabled={busy || index < 0} onClick={() => jump(index)}>
        <Icon size={17} />
      </button>
    );
  };
  return <div className="workspace-travel" ref={toolbar}>{button(previous, true)}{button(next, false)}</div>;
}
