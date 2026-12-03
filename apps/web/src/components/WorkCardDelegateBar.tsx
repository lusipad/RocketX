import { useState, type FormEvent } from 'react';
import { ArrowUpRight, Bot, Send, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { handoffToButlerTask } from '../lib/butlerTaskHandoff';
import {
  buildMultiCardDelegationPrompt,
  type WorkCardDelegateRef,
} from '../lib/workDelegationPrompt';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkPanelView } from '../stores/workPanelView';

export interface WorkCardDelegateBarProps {
  selectedRefs: WorkCardDelegateRef[];
  onRemoveRef: (cardId: string) => void;
  onClearSelection: () => void;
}

export default function WorkCardDelegateBar({
  selectedRefs,
  onRemoveRef,
  onClearSelection,
}: WorkCardDelegateBarProps) {
  const { t } = useI18n();
  const [instruction, setInstruction] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (selectedRefs.length === 0) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || selectedRefs.length === 0) return;
    const text = instruction.trim();

    setSubmitting(true);
    try {
      const prompt = buildMultiCardDelegationPrompt(selectedRefs, text);
      const title =
        selectedRefs.length === 1 && text
          ? `${selectedRefs[0].title} · ${text}`.slice(0, 80)
          : t('agent.workPanel.delegateBar.handoffTitle', { count: selectedRefs.length });
      await handoffToButlerTask(prompt, title);
      setInstruction('');
      onClearSelection();
      toast.success(
        t('agent.workPanel.delegateBar.toastSent', { count: selectedRefs.length }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenInComposer = () => {
    if (useUI.getState().aiRuntimeProvider === 'none') {
      toast.error(t('butler.handoff.aiDisabled'));
      return;
    }
    useWorkPanelView.getState().setComposerWorkRefs(selectedRefs);
    useUI.getState().openButlerConversation();
    onClearSelection();
  };

  return (
    <section
      aria-label={t('agent.workPanel.delegateBar.regionAria')}
      className="shrink-0 border-t border-line bg-surface-2/95 px-5 py-2.5 shadow-raise backdrop-blur-sm lg:px-6"
    >
      <div className="flex flex-wrap items-center gap-1.5 pb-2">
        <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-2">
          <Bot size={13} className="text-primary" aria-hidden="true" />
          <span>{t('agent.workPanel.delegateBar.selectedCount', { count: selectedRefs.length })}</span>
        </span>
        {selectedRefs.map((ref) => (
          <span
            key={ref.id}
            data-testid="delegate-card-chip"
            className="inline-flex max-w-[240px] items-center gap-1 rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-xs text-ink"
          >
            <span className="truncate font-medium">{ref.title}</span>
            <button
              type="button"
              onClick={() => onRemoveRef(ref.id)}
              aria-label={t('agent.workPanel.delegateBar.removeChipAria', { title: ref.title })}
              className="rounded-full p-0.5 text-ink-3 transition hover:bg-fill-hover hover:text-ink"
            >
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        ))}
        <button
          type="button"
          onClick={onClearSelection}
          className="ml-auto text-xs text-ink-3 transition hover:text-ink"
        >
          {t('agent.workPanel.delegateBar.clearBtn')}
        </button>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClearSelection();
            }
          }}
          placeholder={t('agent.workPanel.delegateBar.placeholder')}
          aria-label={t('agent.workPanel.delegateBar.inputAria')}
          className="h-8 min-w-[220px] flex-1 rounded-lg border border-line bg-surface-3 px-3 text-xs text-ink outline-none transition placeholder:text-ink-3 focus:border-primary"
        />
        <button
          type="button"
          onClick={handleOpenInComposer}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-3 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
        >
          <ArrowUpRight size={13} aria-hidden="true" />
          <span>{t('agent.workPanel.delegateBar.openComposerBtn')}</span>
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
        >
          <Send size={12} aria-hidden="true" />
          <span>
            {instruction.trim()
              ? t('agent.workPanel.delegateBar.sendBtn')
              : t('agent.workPanel.delegateBar.summarizeBtn')}
          </span>
        </button>
      </form>
    </section>
  );
}
