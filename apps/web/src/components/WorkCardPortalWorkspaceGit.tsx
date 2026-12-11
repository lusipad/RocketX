import { GitBranch, GitCompare } from 'lucide-react';
import { useI18n } from '../i18n';
import type { NativeWorkspaceGitSnapshot } from '../platform/desktopCommands';

export default function WorkCardPortalWorkspaceGit({ snapshot, diffOpen, onToggleDiff }: {
  snapshot: NativeWorkspaceGitSnapshot;
  diffOpen: boolean;
  onToggleDiff: () => void;
}) {
  const { t } = useI18n();
  const count = snapshot.dirtyFiles.length;
  return <details className="rounded-xl border border-line p-3.5">
    <summary className="cursor-pointer text-xs text-ink-2">{t('agent.portal.workspaceGitHeading')}</summary>
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-2">
          {snapshot.branch && <span className="inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-xs">
            <GitBranch size={14} className="shrink-0" aria-hidden="true" />{snapshot.branch}
          </span>}
          <span>{t(count >= 50 ? 'agent.portal.workspaceGitAtLeast' : 'agent.portal.workspaceGitEntries', { count })}</span>
        </div>
      </div>
      <button type="button" aria-pressed={diffOpen} onClick={onToggleDiff}
        className="inline-flex min-h-8 items-center gap-1.5 rounded border border-line px-2.5 py-1 text-xs font-medium text-ink-2 hover:bg-fill-hover hover:text-ink">
        <GitCompare size={14} aria-hidden="true" />{t('agent.portal.workspaceGitOpen')}
      </button>
    </div>
    {count > 0 && <ul className="mt-3 space-y-1 border-t border-line pt-2 font-mono text-xs text-ink-2">
      {snapshot.dirtyFiles.slice(0, 3).map((file) => <li key={file} className="break-all">{file}</li>)}
    </ul>}
  </details>;
}
