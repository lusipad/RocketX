import { Check, ChevronDown, FolderOpen, FolderPlus, GitBranch, Laptop, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { revealDesktopPath } from '../platform/desktopOpener';
import { useAgentEnvironments } from '../stores/agentEnvironments';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { navigateConversationMenu, useConversationMenu } from './ButlerComposerPopovers';

export function conversationProject(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

export function ComposerInsert({ children }: { children: ReactNode }) {
  const t = useT();
  const ref = useConversationMenu();
  return (
    <details ref={ref} className="conversation-insert">
      <summary title={t('butler.conversation.insertTools')} aria-label={t('butler.conversation.insertTools')}>
        <Plus size={20} strokeWidth={1.65} />
      </summary>
      <div className="conversation-tool-list" onClick={event => {
        if ((event.target as Element).closest('button:enabled') && ref.current) {
          ref.current.open = false;
          if (ref.current.contains(document.activeElement)) ref.current.querySelector('summary')?.focus();
        }
      }}>{children}</div>
    </details>
  );
}

interface ContextProps {
  workspace: string;
  branch?: string | null;
  canSwitch: boolean;
  onChoose: () => Promise<void>;
  onDiff: () => void;
}

export function ButlerComposerContext({ workspace, branch, canSwitch, onChoose, onDiff }: ContextProps) {
  const t = useT();
  const project = useConversationMenu();
  const environments = useAgentEnvironments(state => state.environments);
  const defaultRoot = useCodexWorkspace(state => state.defaultWorkspaceRoot);
  const butlerRoot = useCodexWorkspace(state => state.butlerWorkspaceRoot);
  const roots = [...new Set([workspace, ...environments.filter(item => item.enabled).map(item => item.path), butlerRoot, defaultRoot])];
  const label = (path: string) => path === butlerRoot ? t('butler.workspace.butlerSession')
    : path === defaultRoot ? t('butler.workspace.tempSession') : conversationProject(path);
  const reveal = () => void revealDesktopPath(workspace).catch(reason => toast.error(reason));
  const select = async (path?: string) => {
    if (!canSwitch) return;
    const menu = project.current;
    if (menu) {
      menu.open = false;
      menu.querySelector('summary')?.focus();
    }
    try {
      if (!path) return await onChoose();
      const current = useCodexWorkspace.getState();
      if (current.workspaceRoot !== workspace || workspace === path) return;
      await current.setWorkspaceRoot(path);
      const next = useCodexWorkspace.getState();
      if (next.scope === current.scope && next.workspaceRoot === path) await next.connect();
    } catch (reason) {
      toast.error(reason, t('butler.history.switchProjectFailed'));
    }
  };
  return (
    <div className="conversation-context" onKeyDown={navigateConversationMenu}>
      <details ref={project}>
        <summary title={workspace} aria-label={t('butler.chooseWorkspaceTitle')}>
          <FolderOpen size={15} /><span>{label(workspace)}</span><ChevronDown size={12} />
        </summary>
        <div className="conversation-tool-list">
          {roots.map(path => path && (
            <button key={path} type="button" title={path} aria-current={workspace === path ? 'true' : undefined}
              disabled={!canSwitch} onClick={() => void select(path)}>
              <FolderOpen size={15} /><span>{label(path)}<small>{path}</small></span>
              {workspace === path && <Check size={14} />}
            </button>
          ))}
          <button type="button" onClick={() => void select()} disabled={!canSwitch}>
            <FolderPlus size={15} />{t('butler.conversation.chooseFolder')}
          </button>
        </div>
      </details>
      <button type="button" onClick={reveal} title={t('butler.conversation.openFolder')}>
        <Laptop size={15} /><span>{t('butler.conversation.localContext')}</span>
      </button>
      <button type="button" onClick={onDiff} aria-label={branch || t('agent.diff.buttonTitle')} title={t('agent.diff.buttonTitle')}>
        <GitBranch size={14} /><span>{branch || t('agent.diff.buttonLabel')}</span>
      </button>
    </div>
  );
}
