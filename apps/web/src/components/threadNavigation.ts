import { create } from 'zustand';
import { isRoomAiThreadId } from '../lib/roomAiThreads';
import { normalizeEnvironmentPath as pathKey } from '../stores/agentEnvironments';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useSharedAgent } from '../stores/sharedAgent';
import { useUI } from '../stores/ui';

// A drawer can unmount before a project connects. Both it and the persistent sidebar
// address the same runtime, so the last intentional selection owns the navigation.
let navigationId = 0;
type Guard = (root?: string) => boolean;
export const useThreadTransition = create<{ pending: Guard | null }>(() => ({ pending: null }));

export function beginButlerNavigation(): Guard {
  const id = ++navigationId;
  const account = resolveButlerAccountScope();
  const { scope } = useCodexWorkspace.getState();
  const origin = useUI.getState();
  useThreadTransition.setState({ pending: null });
  return (path?: string) => {
    const ui = useUI.getState();
    const workspace = useCodexWorkspace.getState();
    return id === navigationId && resolveButlerAccountScope() === account && workspace.scope === scope
      && ui.aiRuntimeProvider === origin.aiRuntimeProvider && ui.module === origin.module
      && ui.butlerView === origin.butlerView && ui.selectedHostedSessionKey === origin.selectedHostedSessionKey
      && (path === undefined || pathKey(workspace.workspaceRoot) === pathKey(path));
  };
}

// A root switch clears the projected thread before the target is loaded.
// Keep that intermediate empty editor out of the Back / Forward list.
export async function withThreadTransition(action: (current: Guard) => Promise<void>) {
  const current = beginButlerNavigation();
  useThreadTransition.setState({ pending: current });
  try {
    await action(current);
  } catch (error) {
    if (current()) throw error;
  } finally {
    if (useThreadTransition.getState().pending === current) useThreadTransition.setState({ pending: null });
  }
}

export function canVisitThread(root: string, id: string): boolean {
  const { threads, threadStates } = useCodexWorkspace.getState();
  const local = threadStates[id];
  if (local?.roomPrivate || isRoomAiThreadId(id) || (local?.workspaceRoot && pathKey(local.workspaceRoot) !== pathKey(root))) return false;
  if (Object.values(useSharedAgent.getState().sessions).some(session => session.codexThreadId === id)) return false;
  return threads.some(item => item.id === id && pathKey(item.cwd) === pathKey(root));
}

export async function visitConversation(root: string, id?: string) {
  if (!root || (id && !canVisitThread(root, id))) return;
  const ui = useUI.getState();
  ui.setButlerView('conversation');
  if (useUI.getState().butlerView !== 'conversation' || useUI.getState().module !== 'butler-view') return;
  await withThreadTransition(async current => {
    const workspace = useCodexWorkspace.getState();
    const sameProject = pathKey(workspace.workspaceRoot) === pathKey(root);
    if (sameProject && workspace.activeThreadId === id) return;
    if (!sameProject) {
      await workspace.setWorkspaceRoot(root);
      if (!current(root)) return;
    }
    if (!sameProject || ['idle', 'connecting', 'unavailable'].includes(workspace.status)) await workspace.connect();
    if (!current(root)) return;
    const target = useCodexWorkspace.getState();
    if (!id) target.showWorkspaceLanding();
    else if (canVisitThread(root, id)) await target.resumeThread(id);
  });
}
