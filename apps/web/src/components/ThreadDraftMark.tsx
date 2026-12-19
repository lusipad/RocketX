import { PencilLine } from 'lucide-react';
import { useT } from '../i18n';
import { agentComposerKey, useAgentComposerDrafts } from '../stores/agentComposerDrafts';
import { useCodexWorkspace } from '../stores/codexWorkspace';

export default function ThreadDraftMark({ root, threadId }: { root: string; threadId: string }) {
  const t = useT();
  const scope = useCodexWorkspace(state => state.scope);
  const key = agentComposerKey({ kind: 'butler', scope, workspaceRoot: root, recipientId: threadId });
  // Only the editor loads a draft. Listing threads must never fetch their attachments.
  const hasDraft = useAgentComposerDrafts(state => {
    const draft = state.drafts[key];
    return !!draft && !draft.pending && (draft.images.length > 0 || /\S/.test(draft.text));
  });
  if (!scope || !root || !threadId || !hasDraft) return null;

  const label = t('nav.workspace.draft');
  return (
    <span className="inline-flex shrink-0 items-center text-ink-3" role="img" aria-label={label} title={label}>
      <PencilLine size={13} strokeWidth={1.6} aria-hidden="true" />
    </span>
  );
}
