import { useMemo, useState, type FormEvent } from 'react';
import type { RcMessage } from '@rcx/rc-client';
import { Bot, CheckCircle2, FolderKanban, PauseCircle, PlayCircle, Send } from 'lucide-react';
import {
  linkFollowupMessageToWorkCard,
  refreshMessageFollowups,
} from '../agent/messageFollowup';
import {
  recordKey,
  useMessageFollowupRecord,
} from '../agent/messageFollowupRecords';
import {
  answerFollowupDecision,
  extractDecisionQuickOptions,
  freezeDelegatedDelivery,
  resumeDelegatedDelivery,
} from '../agent/workDelegationContinuity';
import { useI18n } from '../i18n';
import { useAuth } from '../stores/auth';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';

export interface MessageFollowupInlineBarProps {
  message: RcMessage;
  inThread: boolean;
  selectMode: boolean;
  settingsSection: 'desktop' | 'ai';
  onOpenThread: (rootId: string) => void;
}

export default function MessageFollowupInlineBar({
  message,
  inThread,
  selectMode,
  settingsSection,
  onOpenThread,
}: MessageFollowupInlineBarProps) {
  const { t, tp } = useI18n();
  const record = useMessageFollowupRecord(message);
  const currentUserId = useAuth((s) => s.user?._id ?? '');
  const cards = useWorkLedger((s) => s.cards);
  const links = useWorkLedger((s) => s.links);
  const setModule = useUI((s) => s.setModule);
  const openWorkPanel = useUI((s) => s.openWorkPanel);

  const [answerDraft, setAnswerDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const linkedCard = useMemo(() => {
    if (!record) return null;
    if (record.linkedCardId) {
      const direct = cards.find((c) => c.id === record.linkedCardId);
      if (direct) return direct;
    }
    const linkedIds = new Set(
      links
        .filter((l) => l.kind === 'message' && l.rid === message.rid && l.externalId === message._id)
        .map((l) => l.todoId),
    );
    return (
      cards.find(
        (c) =>
          (c.rid === message.rid && c.mid === message._id) ||
          ((!c.rid || c.rid === message.rid) && linkedIds.has(c.id)),
      ) ?? null
    );
  }, [record, cards, links, message.rid, message._id]);

  const attachableCards = useMemo(
    () =>
      cards.filter(
        (c) =>
          !c.done &&
          c.state.stage !== 'done' &&
          c.state.waitState !== 'canceled' &&
          (!c.rid || c.rid === message.rid),
      ),
    [cards, message.rid],
  );

  if (!record) return null;

  if (record.status === 'needs_setup') {
    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          setModule('settings', settingsSection);
        }}
        className="mt-1 text-xs text-primary hover:underline"
      >
        {t('chat.message.butlerFollowupStatus.needs_setup')}
      </button>
    );
  }

  const key = recordKey(record);
  const rootId = message.tmid || message._id;
  const isFrozen = Boolean(record.frozen);
  const question = record.question;
  const resolution = question?.resolution;
  const canDecide =
    !question?.deciderId || Boolean(currentUserId && question.deciderId === currentUserId);
  const quickOptions =
    question && !resolution ? extractDecisionQuickOptions(question.text) : [];

  const statusText = isFrozen
    ? t('agent.workPanel.inlineFollowup.statusFrozen')
    : t(`chat.message.butlerFollowupStatus.${record.status}`);

  const handleAnswer = async (choice: string) => {
    if (busy || !choice.trim()) return;
    setBusy(true);
    try {
      const res = answerFollowupDecision({
        key,
        answer: choice,
        actorId: currentUserId || 'local-user',
        channel: 'room',
      });
      if (!res.ok) {
        if (res.reason === 'unauthorized_decider') {
          toast.error(t('agent.workPanel.inlineFollowup.onlyDeciderToast'));
        } else if (res.reason === 'already_resolved' && res.resolution) {
          toast.info(
            t('agent.workPanel.inlineFollowup.alreadyResolvedToast', {
              answer: res.resolution.answer,
            }),
          );
        }
        return;
      }
      setAnswerDraft('');
      await refreshMessageFollowups();
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCustom = (e: FormEvent) => {
    e.preventDefault();
    void handleAnswer(answerDraft);
  };

  const handleToggleFreeze = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (isFrozen) {
        resumeDelegatedDelivery(key);
        await refreshMessageFollowups();
        toast.success(t('agent.workPanel.inlineFollowup.resumedToast'));
      } else {
        const res = await freezeDelegatedDelivery({
          key,
          reason: t('agent.workPanel.inlineFollowup.userPausedReason'),
          channel: 'room',
        });
        if (res.status === 'already_delivered') {
          toast.info(t('agent.workPanel.inlineFollowup.alreadyDeliveredToast'));
        } else if (res.status === 'frozen') {
          toast.info(t('agent.workPanel.inlineFollowup.frozenToast'));
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAttachCard = async (cardId: string) => {
    if (!cardId || busy) return;
    setBusy(true);
    try {
      await linkFollowupMessageToWorkCard(message, cardId);
      await refreshMessageFollowups();
      toast.success(t('agent.workPanel.inlineFollowup.linkedCardToast'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenLinkedCard = () => {
    if (!linkedCard) return;
    useWorkPanelView.getState().setActiveSurface('my-work');
    useWorkPanelView.getState().setFocusWorkId(linkedCard.id);
    openWorkPanel(linkedCard.id);
  };

  return (
    <div
      data-testid="message-followup-inline-bar"
      onClick={(e) => e.stopPropagation()}
      className="mt-1.5 space-y-1.5 rounded-lg border border-line-soft bg-surface-2/75 px-2.5 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        {inThread || selectMode || record.status === 'unavailable' ? (
          <span className="inline-flex items-center gap-1 font-medium text-ink-2">
            <Bot size={13} className={isFrozen ? 'text-warning' : 'text-primary'} aria-hidden="true" />
            <span>{statusText}</span>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onOpenThread(rootId)}
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            <Bot size={13} aria-hidden="true" />
            <span>{statusText}</span>
            {message.tcount
              ? ` · ${tp(message.tcount, 'chat.message.threadRepliesOne', 'chat.message.threadRepliesOther')}`
              : null}
          </button>
        )}

        {linkedCard ? (
          <button
            type="button"
            onClick={handleOpenLinkedCard}
            className="inline-flex max-w-[200px] items-center gap-1 rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            title={linkedCard.title}
          >
            <FolderKanban size={11} aria-hidden="true" />
            <span className="truncate">{linkedCard.title}</span>
          </button>
        ) : record.status !== 'done' && record.status !== 'unavailable' && attachableCards.length > 0 ? (
          <select
            aria-label={t('agent.workPanel.inlineFollowup.linkCardSelectAria')}
            value=""
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) void handleAttachCard(e.target.value);
            }}
            className="h-6 max-w-[150px] rounded border border-line bg-surface-3 px-1.5 text-xs text-ink-2 outline-none hover:border-line-strong"
          >
            <option value="">{t('agent.workPanel.inlineFollowup.linkCardPlaceholder')}</option>
            {attachableCards.slice(0, 12).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        ) : null}

        {record.status !== 'done' && record.status !== 'unavailable' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggleFreeze()}
            className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
          >
            {isFrozen ? <PlayCircle size={11} aria-hidden="true" /> : <PauseCircle size={11} aria-hidden="true" />}
            <span>
              {isFrozen
                ? t('agent.workPanel.inlineFollowup.resumeBtn')
                : t('agent.workPanel.inlineFollowup.pauseBtn')}
            </span>
          </button>
        )}
      </div>

      {question && (
        <div className="border-t border-line-soft pt-1.5">
          {resolution ? (
            <div className="inline-flex items-center gap-1 text-xs text-ink-3">
              <CheckCircle2 size={12} className="text-emerald-500" aria-hidden="true" />
              <span>
                {t('agent.workPanel.inlineFollowup.resolvedLabel', { answer: resolution.answer })}
              </span>
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="font-medium text-ink">{question.text}</p>
              {canDecide ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {quickOptions.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAnswer(opt)}
                      className="inline-flex h-6 items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-white disabled:opacity-50"
                    >
                      {opt}
                    </button>
                  ))}
                  <form onSubmit={handleSubmitCustom} className="flex min-w-[160px] flex-1 items-center gap-1">
                    <input
                      type="text"
                      value={answerDraft}
                      onChange={(e) => setAnswerDraft(e.target.value)}
                      placeholder={t('agent.workPanel.inlineFollowup.answerPlaceholder')}
                      aria-label={t('agent.workPanel.inlineFollowup.answerPlaceholder')}
                      className="h-6 min-w-0 flex-1 rounded border border-line bg-surface-3 px-2 text-xs text-ink outline-none focus:border-primary"
                    />
                    <button
                      type="submit"
                      disabled={busy || !answerDraft.trim()}
                      aria-label={t('common.confirm')}
                      className="inline-flex h-6 items-center justify-center rounded bg-primary px-2 text-white disabled:opacity-45"
                    >
                      <Send size={10} aria-hidden="true" />
                    </button>
                  </form>
                </div>
              ) : (
                <p className="text-xs text-ink-3">
                  {t('agent.workPanel.inlineFollowup.waitingForDeciderHint')}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
