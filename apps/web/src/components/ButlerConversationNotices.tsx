import {
  Brain,
  ChevronDown,
  PauseCircle,
  Pin,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { mergePartnerPreference, type MemoryCandidate } from '../agent/memoryAutoRecall';
import { canUsePreferences } from '../agent/partnerPrompt';
import { useT } from '../i18n';
import { writeButlerShareDrag } from '../lib/butlerChatBridge';
import type { ButlerProactiveInsight } from '../stores/butlerCognition';
import { useButlerMemory, type ButlerMemoryEntry } from '../stores/butlerMemory';
import { getActivePartner, readPartnerShelf, usePartners } from '../stores/partners';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import ShareToRoomButton from './ShareToRoomButton';

export interface ButlerMemoryNoticesProps {
  accountScope: string;
  partnerId: string | null;
  recalledMemories: ButlerMemoryEntry[];
  setRecalledMemories: Dispatch<SetStateAction<ButlerMemoryEntry[]>>;
  recalledExpanded: boolean;
  onToggleRecalledExpanded: () => void;
  memoryPaused: boolean;
  memoryCandidate: MemoryCandidate | null;
  onDismissCandidate: () => void;
  workspaceRoot: string;
}

export function ButlerMemoryNotices({
  accountScope,
  partnerId,
  recalledMemories,
  setRecalledMemories,
  recalledExpanded,
  onToggleRecalledExpanded,
  memoryPaused,
  memoryCandidate,
  onDismissCandidate,
  workspaceRoot,
}: ButlerMemoryNoticesProps) {
  const t = useT();
  const partner = partnerId && memoryCandidate?.category === 'preference' ? getActivePartner(accountScope) : null;

  return (
    <>
      {recalledMemories.length > 0 && !memoryPaused ? (
        <div className="mb-1.5 rounded-lg border border-line-soft bg-surface-3 px-2.5 py-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={onToggleRecalledExpanded}
              className="inline-flex items-center gap-1.5 font-medium text-ink-2 hover:text-primary"
            >
              <Brain size={12} className="text-primary" aria-hidden="true" />
              <span>{t('butler.memoryRecall.chip', { count: recalledMemories.length })}</span>
              <ChevronDown
                size={11}
                className={`transition-transform ${recalledExpanded ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => useUI.getState().setButlerView('assistant')}
                className="rounded border border-line bg-surface-4 px-1.5 py-0.5 text-xs text-ink-3 hover:text-ink"
              >
                {t('butler.memoryRecall.openVault')}
              </button>
              <button
                type="button"
                onClick={() => {
                  useButlerMemory.getState().setMemoryPaused(true);
                  setRecalledMemories([]);
                  toast.info(t('butler.assistant.memoryPausedToast'));
                }}
                className="inline-flex items-center gap-1 rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-xs text-warning"
              >
                <PauseCircle size={11} />
                <span>{t('butler.memoryRecall.pause')}</span>
              </button>
            </div>
          </div>
          {recalledExpanded ? (
            <ul className="mt-1.5 space-y-1 border-t border-line-soft pt-1.5">
              {recalledMemories.map((mem) => (
                <li key={mem.id} className="flex items-center justify-between gap-2 rounded bg-surface-4 px-2 py-1">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-ink">{mem.title}</span>
                    <span className="ml-1.5 text-ink-3">{mem.content}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        void useButlerMemory.getState().togglePin(mem.id).then(() => {
                          setRecalledMemories((prev) => prev.map((m) => (m.id === mem.id ? { ...m, pinned: !m.pinned } : m)));
                        });
                      }}
                      title={mem.pinned ? t('butler.memoryRecall.unpin') : t('butler.memoryRecall.pin')}
                      className={`rounded p-1 ${mem.pinned ? 'text-warning' : 'text-ink-3 hover:text-ink'}`}
                    >
                      <Pin size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void useButlerMemory.getState().deleteMemory(mem.id).then(() => {
                          setRecalledMemories((prev) => prev.filter((m) => m.id !== mem.id));
                          toast.info(t('butler.memoryRecall.forgottenToast'));
                        });
                      }}
                      title={t('butler.memoryRecall.forget')}
                      className="rounded p-1 text-ink-3 hover:bg-danger/10 hover:text-danger"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {memoryCandidate && !memoryPaused ? (
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Brain size={12} className="shrink-0 text-primary" aria-hidden="true" />
            <span className="font-medium text-ink">{t('butler.memoryRecall.candidatePrompt')}</span>
            <span className="break-words text-ink-2">{memoryCandidate.content}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {partner && (
              <button type="button" className="max-w-full break-words rounded bg-primary px-2 py-1 text-xs font-medium text-white hover:bg-primary-hover"
                onClick={() => {
                  const shelf = readPartnerShelf(accountScope);
                  if (shelf.selected !== partner.id || !canUsePreferences(accountScope)) return;
                  const value = mergePartnerPreference(shelf.preferences[partner.id] ?? '', memoryCandidate);
                  try {
                    usePartners.getState().setChatPreference(accountScope, partner.id, value);
                    onDismissCandidate();
                    toast.success(t('partner.preferenceSaved'));
                  } catch (error) { toast.error(error); }
                }}>
                {t('partner.rememberHere', { name: partner.name })}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (!canUsePreferences(accountScope)) return;
                const candidate = memoryCandidate;
                onDismissCandidate();
                void useButlerMemory.getState().upsertMemory({
                  accountScope,
                  category: candidate.category,
                  title: candidate.title,
                  content: candidate.content,
                  tags: candidate.tags,
                  workspaceRoot: workspaceRoot?.trim() || null,
                  sourceKind: 'conversation',
                  enabled: true,
                }).then(() => {
                  toast.success(t('butler.assistant.memorySaved'));
                }).catch((err) => toast.error(err, t('butler.assistant.memorySaveFailed')));
              }}
              className={`rounded px-2 py-1 text-xs font-medium ${partner ? 'text-primary hover:bg-primary-light' : 'bg-primary text-white hover:bg-primary-hover'}`}
            >
              {t(partner ? 'partner.rememberShared' : 'butler.memoryRecall.saveCandidate')}
            </button>
            <button
              type="button"
              onClick={onDismissCandidate}
              className="rounded px-1.5 py-0.5 text-xs text-ink-3 hover:text-ink"
            >
              {t('butler.memoryRecall.dismissCandidate')}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export interface ButlerProactiveInsightNoticeProps {
  insights: ButlerProactiveInsight[];
  onActOnInsight: (insight: ButlerProactiveInsight) => void;
  onSendInsightNow?: (insight: ButlerProactiveInsight) => void;
  onDismissInsight: (id: string) => void;
}

export function ButlerProactiveInsightNotice({
  insights,
  onActOnInsight,
  onSendInsightNow,
  onDismissInsight,
}: ButlerProactiveInsightNoticeProps) {
  const t = useT();
  const topInsight = insights[0];
  if (!topInsight) return null;

  const topPayload = {
    kind: 'insight' as const,
    id: topInsight.id,
    insightKind: topInsight.kind,
    title: topInsight.title,
    summary: topInsight.summary,
    suggestedActions: topInsight.suggestedActions?.map((a) => a.label),
    ref: topInsight.ref,
  };

  return (
    <div
      draggable
      onDragStart={(e) => writeButlerShareDrag(e.dataTransfer, topPayload)}
      className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Sparkles size={12} className="shrink-0 text-primary" aria-hidden="true" />
        <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 font-medium text-primary">
          {t('butler.cognition.conversationPillCount', { count: insights.length })}
        </span>
        <span className="truncate font-medium text-ink">{topInsight.title}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onSendInsightNow ? (
          <>
            <button
              type="button"
              onClick={() => onSendInsightNow(topInsight)}
              className="rounded bg-primary px-2 py-0.5 text-xs font-medium text-white hover:bg-primary-hover"
            >
              {t('butler.cognition.executeNow')}
            </button>
            <button
              type="button"
              onClick={() => onActOnInsight(topInsight)}
              className="rounded border border-line bg-surface-4 px-1.5 py-0.5 text-xs text-ink-2 hover:text-ink"
            >
              {t('butler.cognition.editDraft')}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => onActOnInsight(topInsight)}
            className="rounded bg-primary px-2 py-0.5 text-xs font-medium text-white hover:bg-primary-hover"
          >
            {t('butler.cognition.handleInButler')}
          </button>
        )}
        <ShareToRoomButton compact payload={topPayload} />
        <button
          type="button"
          onClick={() => useUI.getState().openButlerAssistant('cognition')}
          className="rounded border border-line bg-surface-4 px-1.5 py-0.5 text-xs text-ink-2 hover:text-ink"
        >
          {t('butler.cognition.viewAllInsights')}
        </button>
        <button
          type="button"
          onClick={() => onDismissInsight(topInsight.id)}
          className="rounded px-1.5 py-0.5 text-xs text-ink-3 hover:text-ink"
        >
          {t('butler.memoryRecall.dismissCandidate')}
        </button>
      </div>
    </div>
  );
}
