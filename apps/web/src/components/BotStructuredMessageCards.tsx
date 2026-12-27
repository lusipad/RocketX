import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  KeyRound,
  ListChecks,
  Loader2,
  Lock,
  Pencil,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  approveDecisionItem,
  requestShippedRollback,
  vetoDecisionItemWithReason,
} from '../agent/ketchupActions';
import { useT, type MessageKey } from '../i18n';
import { containsAnySecret, isSafeSuggestionLinkUrl } from '../lib/botLookAround';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import {
  extractStructuredCardsFromMessage,
  formatConfirmDecisionReply,
  formatInterviewAnswerReply,
  formatSecretStoredAckReply,
  isValidSecretSlug,
  type BotConfirmCard,
  type BotDeliveryCard,
  type BotDeliveryVerdict,
  type BotInlineVetoCard,
  type BotInterviewCard,
  type BotSecretRequestCard,
  type BotStructuredCard,
  type ExtractedStructuredCardsResult,
  type StructuredCardReplyResult,
} from '../lib/botStructuredCards';
import {
  formatVetoCountdown,
  type VetoActionKind,
  type VetoActionStatus,
} from '../lib/botTrustLadder';
import { isTauriRuntime } from '../lib/http';
import {
  VETO_REASON_TAGS,
  type DecisionItem,
  type ShippedOutcomeItem,
  type VetoReasonTag,
} from '../lib/ketchupFeed';
import { setButlerBotSecret, type BotSecretMetadata } from '../platform/desktopCommands';
import { extractIntelligentUiFromMessage } from '../lib/intelligentUi';
import { useBotTrust } from '../stores/botTrust';
import { resolveButlerAccountScope } from '../stores/butlerMemory';
import { toast } from '../stores/toast';
import IntelligentUiView from './IntelligentUiView';
import IntelligentWidgetFrame from './IntelligentWidgetFrame';

export type BotCardSendReplyFn = (replyText: string) => boolean | void;

export interface BotCardReplyContextValue {
  accountScope?: string;
  botId?: string;
  onSendReply?: BotCardSendReplyFn;
  onDraftReply?: (draftText: string) => void;
}

export const BotCardReplyContext = createContext<BotCardReplyContextValue>({});

export interface BotStructuredMessageCardsProps {
  cards: readonly BotStructuredCard[];
  rejectedSecretCount?: number;
  accountScope?: string;
  botId?: string;
  onSendReply?: BotCardSendReplyFn;
  onDraftReply?: (draftText: string) => void;
}

export interface BotAssistantMessageBodyProps {
  text: string;
  streaming: boolean;
  renderProse: (prose: string) => ReactNode;
  extracted?: ExtractedStructuredCardsResult | null;
  accountScope?: string;
  botId?: string;
  onSendReply?: BotCardSendReplyFn;
  onDraftReply?: (draftText: string) => void;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const SAFE_DISPLAY_MASK_RE = /^[•*●]{3,16}[A-Za-z0-9]{0,4}$/;

const IRREVERSIBLE_VETO_KINDS: ReadonlySet<VetoActionKind> = new Set<VetoActionKind>([
  'git_push_pr',
  'external_reply',
  'rule_promotion',
]);

const REASON_LABEL_KEYS: Record<VetoReasonTag, MessageKey> = {
  scope_too_wide: 'agent.ketchup.reason.scope_too_wide',
  no_red_repro: 'agent.ketchup.reason.no_red_repro',
  wrong_module: 'agent.ketchup.reason.wrong_module',
  false_positive: 'agent.ketchup.reason.false_positive',
  style_mismatch: 'agent.ketchup.reason.style_mismatch',
  skip_only: 'agent.ketchup.reason.skip_only',
};

const VERDICT_META: Record<
  BotDeliveryVerdict,
  { key: MessageKey; badgeClass: string }
> = {
  verified: {
    key: 'agent.bots.cards.delivery.verdict.verified',
    badgeClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
  },
  partial: {
    key: 'agent.bots.cards.delivery.verdict.partial',
    badgeClass: 'bg-warning/15 text-warning',
  },
  blocked: {
    key: 'agent.bots.cards.delivery.verdict.blocked',
    badgeClass: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
  },
};

function resolveEffectiveScope(accountScope?: string): string {
  const explicit = typeof accountScope === 'string' ? accountScope.trim() : '';
  if (explicit) return explicit;
  const resolved = resolveButlerAccountScope().trim();
  return resolved || DEFAULT_LOCAL_SCOPE;
}

function resolveEffectiveBotId(botId?: string): string {
  const explicit = typeof botId === 'string' ? botId.trim() : '';
  return explicit || BUILTIN_BUTLER_BOT_ID;
}

function toSafeDisplayMask(preview: string | undefined): string {
  if (typeof preview !== 'string') return '••••';
  const trimmed = preview.trim();
  if (!trimmed || containsAnySecret(trimmed) || !SAFE_DISPLAY_MASK_RE.test(trimmed)) {
    return '••••';
  }
  return trimmed;
}

function showReplyFailureToast(
  reason: Extract<StructuredCardReplyResult, { ok: false }>['reason'],
  t: ReturnType<typeof useT>,
): void {
  if (reason === 'contains_secret') {
    toast.error(t('agent.bots.cards.toastReplySecret'));
    return;
  }
  if (reason === 'too_long') {
    toast.error(t('agent.bots.cards.toastReplyTooLong'));
    return;
  }
  toast.error(t('agent.bots.cards.toastReplyEmpty'));
}

function InterviewCardView({
  card,
  accountScope,
  onSendReply,
}: {
  card: BotInterviewCard;
  accountScope: string;
  onSendReply?: BotCardSendReplyFn;
}) {
  const t = useT();
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const recommended = card.options.find((opt) => opt.recommended);
    return recommended ? [recommended.id] : [];
  });
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const submitLockRef = useRef(false);
  const scopeRef = useRef(accountScope);
  scopeRef.current = accountScope;

  const toggleOption = (optionId: string) => {
    if (submitted || submitLockRef.current) return;
    if (!card.multiSelect) {
      setSelectedIds([optionId]);
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(optionId) ? prev.filter((id) => id !== optionId) : [...prev, optionId],
    );
  };

  const handleSubmit = () => {
    if (submitted || submitLockRef.current) return;
    const expectedScope = scopeRef.current;
    submitLockRef.current = true;
    try {
      const formatted = formatInterviewAnswerReply(card, selectedIds, note);
      if (!formatted.ok) {
        showReplyFailureToast(formatted.reason, t);
        submitLockRef.current = false;
        return;
      }
      if (!onSendReply || scopeRef.current !== expectedScope) {
        toast.error(t('agent.bots.cards.toastReplyUnavailable'));
        submitLockRef.current = false;
        return;
      }
      const sent = onSendReply(formatted.text);
      if (sent === false) {
        submitLockRef.current = false;
        toast.info(t('agent.bots.cards.toastReplyDrafted'));
        return;
      }
      setSubmitted(true);
    } catch {
      submitLockRef.current = false;
      setSubmitted(false);
      toast.error(t('agent.bots.cards.toastReplyUnavailable'));
    }
  };

  const canSubmit = !submitted && (selectedIds.length > 0 || note.trim().length > 0);

  return (
    <section
      data-testid="bot-card-interview"
      className="space-y-2.5 rounded-2xl border border-line bg-surface-4 p-3.5 shadow-raise"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-semibold text-primary">
            <ListChecks size={11} aria-hidden="true" />
            {t('agent.bots.cards.interview.badge')}
          </span>
          {card.multiSelect ? (
            <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
              {t('agent.bots.cards.interview.multiHint')}
            </span>
          ) : null}
          {card.title ? (
            <h4 className="truncate text-xs font-semibold text-ink">{card.title}</h4>
          ) : null}
        </div>
        {submitted ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
            <Check size={11} aria-hidden="true" />
            {t('agent.bots.cards.interview.submittedBadge')}
          </span>
        ) : null}
      </div>

      <p className="whitespace-pre-wrap text-xs font-medium leading-relaxed text-ink">
        {card.question}
      </p>

      <div
        role={card.multiSelect ? 'group' : 'radiogroup'}
        aria-label={card.title || card.question}
        className="space-y-1.5"
      >
        {card.options.map((option) => {
          const checked = selectedIds.includes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role={card.multiSelect ? 'checkbox' : 'radio'}
              aria-checked={checked}
              disabled={submitted}
              onClick={() => toggleOption(option.id)}
              className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                checked
                  ? 'border-primary/50 bg-primary-light/60 text-ink shadow-raise'
                  : 'border-line bg-surface-2/70 text-ink-2 hover:border-line-hover hover:bg-surface-hover'
              } disabled:cursor-default disabled:opacity-75`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border ${
                  card.multiSelect ? 'rounded' : 'rounded-full'
                } ${
                  checked
                    ? 'border-primary bg-primary text-white'
                    : 'border-line-strong bg-surface-4'
                }`}
              >
                {checked ? <Check size={10} /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-ink">{option.label}</span>
                  {option.recommended ? (
                    <span className="rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-semibold text-primary">
                      {t('agent.bots.cards.interview.recommended')}
                    </span>
                  ) : null}
                </span>
                {option.detail ? (
                  <span className="mt-0.5 block text-xs leading-relaxed text-ink-3">
                    {option.detail}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <input
          type="text"
          value={note}
          disabled={submitted}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && canSubmit) {
              event.preventDefault();
              handleSubmit();
            }
          }}
          aria-label={t('agent.bots.cards.interview.noteAria')}
          placeholder={t('agent.bots.cards.interview.notePlaceholder')}
          className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary disabled:opacity-65"
        />
        <button
          type="button"
          disabled={!canSubmit}
          onClick={handleSubmit}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send size={12} aria-hidden="true" />
          <span>{t('agent.bots.cards.interview.submitBtn')}</span>
        </button>
      </div>
    </section>
  );
}

function ConfirmCardView({
  card,
  accountScope,
  onSendReply,
  onDraftReply,
}: {
  card: BotConfirmCard;
  accountScope: string;
  onSendReply?: BotCardSendReplyFn;
  onDraftReply?: (draftText: string) => void;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [editNote, setEditNote] = useState('');
  const [decision, setDecision] = useState<'approve' | 'edit' | null>(null);
  const decisionLockRef = useRef(false);
  const scopeRef = useRef(accountScope);
  scopeRef.current = accountScope;

  const handleApprove = () => {
    if (decision || decisionLockRef.current) return;
    const expectedScope = scopeRef.current;
    decisionLockRef.current = true;
    try {
      const formatted = formatConfirmDecisionReply(card, 'approve');
      if (!formatted.ok) {
        showReplyFailureToast(formatted.reason, t);
        decisionLockRef.current = false;
        return;
      }
      if (!onSendReply || scopeRef.current !== expectedScope) {
        toast.error(t('agent.bots.cards.toastReplyUnavailable'));
        decisionLockRef.current = false;
        return;
      }
      const sent = onSendReply(formatted.text);
      if (sent === false) {
        decisionLockRef.current = false;
        toast.info(t('agent.bots.cards.toastReplyDrafted'));
        return;
      }
      setDecision('approve');
      setEditing(false);
    } catch {
      decisionLockRef.current = false;
      setDecision(null);
      toast.error(t('agent.bots.cards.toastReplyUnavailable'));
    }
  };

  const handleSendEdit = () => {
    if (decision || decisionLockRef.current) return;
    const expectedScope = scopeRef.current;
    decisionLockRef.current = true;
    try {
      const formatted = formatConfirmDecisionReply(card, 'edit', editNote);
      if (!formatted.ok) {
        showReplyFailureToast(formatted.reason, t);
        decisionLockRef.current = false;
        return;
      }
      if (!onSendReply || scopeRef.current !== expectedScope) {
        if (onDraftReply && scopeRef.current === expectedScope) {
          onDraftReply(formatted.text);
          setEditing(false);
        } else {
          toast.error(t('agent.bots.cards.toastReplyUnavailable'));
        }
        decisionLockRef.current = false;
        return;
      }
      const sent = onSendReply(formatted.text);
      if (sent === false) {
        decisionLockRef.current = false;
        setEditing(false);
        toast.info(t('agent.bots.cards.toastReplyDrafted'));
        return;
      }
      setDecision('edit');
      setEditing(false);
    } catch {
      decisionLockRef.current = false;
      setDecision(null);
      toast.error(t('agent.bots.cards.toastReplyUnavailable'));
    }
  };

  const handleDraftEdit = () => {
    if (!onDraftReply || decision) return;
    const trimmed = editNote.trim();
    if (trimmed) {
      const formatted = formatConfirmDecisionReply(card, 'edit', trimmed);
      if (!formatted.ok) {
        showReplyFailureToast(formatted.reason, t);
        return;
      }
      onDraftReply(formatted.text);
      setEditing(false);
      return;
    }
    const header = (card.title || card.goal).slice(0, 120);
    if (containsAnySecret(header)) {
      toast.error(t('agent.bots.cards.toastReplySecret'));
      return;
    }
    onDraftReply(`${header}\n`);
    setEditing(false);
  };

  return (
    <section
      data-testid="bot-card-confirm"
      className="space-y-2.5 rounded-2xl border border-primary/25 bg-surface-4 p-3.5 shadow-raise"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-semibold text-primary">
            <ShieldCheck size={11} aria-hidden="true" />
            {t('agent.bots.cards.confirm.badge')}
          </span>
          <h4 className="truncate text-xs font-semibold text-ink">
            {card.title || t('agent.bots.cards.confirm.defaultTitle')}
          </h4>
        </div>
        {decision ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
            <Check size={11} aria-hidden="true" />
            {t(
              decision === 'approve'
                ? 'agent.bots.cards.confirm.approvedBadge'
                : 'agent.bots.cards.confirm.editedBadge',
            )}
          </span>
        ) : null}
      </div>

      <dl className="space-y-2 rounded-xl border border-line-soft bg-surface-2/70 p-3 text-xs">
        <div>
          <dt className="font-medium text-ink-3">{t('agent.bots.cards.confirm.goalLabel')}</dt>
          <dd className="mt-0.5 whitespace-pre-wrap leading-relaxed text-ink">{card.goal}</dd>
        </div>
        <div className="border-t border-line-soft pt-2">
          <dt className="font-medium text-ink-3">
            {t('agent.bots.cards.confirm.predicateLabel')}
          </dt>
          <dd className="mt-0.5 whitespace-pre-wrap leading-relaxed text-ink">
            {card.predicate}
          </dd>
        </div>
        {card.blastRadius ? (
          <div className="border-t border-line-soft pt-2">
            <dt className="font-medium text-ink-3">
              {t('agent.bots.cards.confirm.blastRadiusLabel')}
            </dt>
            <dd className="mt-0.5 whitespace-pre-wrap leading-relaxed text-ink-2">
              {card.blastRadius}
            </dd>
          </div>
        ) : null}
        {card.nonGoals.length > 0 ? (
          <div className="border-t border-line-soft pt-2">
            <dt className="font-medium text-ink-3">
              {t('agent.bots.cards.confirm.nonGoalsLabel')}
            </dt>
            <dd className="mt-1">
              <ul className="list-disc space-y-0.5 pl-4 text-ink-2">
                {card.nonGoals.map((item, idx) => (
                  <li key={`${idx}-${item}`}>{item}</li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
      </dl>

      {!decision ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleApprove}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98]"
            >
              <Check size={12} aria-hidden="true" />
              <span>{card.confirmLabel || t('agent.bots.cards.confirm.approveBtn')}</span>
            </button>
            <button
              type="button"
              onClick={() => setEditing((prev) => !prev)}
              aria-expanded={editing}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink active:scale-[0.98]"
            >
              <Pencil size={12} aria-hidden="true" />
              <span>{card.editLabel || t('agent.bots.cards.confirm.editBtn')}</span>
            </button>
          </div>

          {editing ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line-soft bg-surface-2/80 p-2">
              <input
                type="text"
                value={editNote}
                onChange={(event) => setEditNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && editNote.trim()) {
                    event.preventDefault();
                    handleSendEdit();
                  }
                }}
                aria-label={t('agent.bots.cards.confirm.editAria')}
                placeholder={t('agent.bots.cards.confirm.editPlaceholder')}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
              />
              {onSendReply ? (
                <button
                  type="button"
                  disabled={!editNote.trim()}
                  onClick={handleSendEdit}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-ink px-3 text-xs font-medium text-surface-1 transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send size={11} aria-hidden="true" />
                  <span>{t('agent.bots.cards.confirm.sendEditBtn')}</span>
                </button>
              ) : null}
              {onDraftReply ? (
                <button
                  type="button"
                  onClick={handleDraftEdit}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink"
                >
                  <span>{t('agent.bots.cards.confirm.fillDraftBtn')}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function SecretRequestCardView({
  card,
  accountScope,
  botId,
  onSendReply,
}: {
  card: BotSecretRequestCard;
  accountScope: string;
  botId: string;
  onSendReply?: BotCardSendReplyFn;
}) {
  const t = useT();
  const desktop = isTauriRuntime();
  const [secretInput, setSecretInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedMeta, setSavedMeta] = useState<BotSecretMetadata | null>(null);
  const [notified, setNotified] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const savingRef = useRef(false);
  const saveSeqRef = useRef(0);
  const notifiedRef = useRef(false);
  const targetKey = `${accountScope}:${botId}`;
  const scopeRef = useRef(targetKey);
  scopeRef.current = targetKey;

  useEffect(() => {
    saveSeqRef.current += 1;
    savingRef.current = false;
    setSaving(false);
    setSecretInput('');
    if (inputRef.current) {
      inputRef.current.value = '';
    }
    setSavedMeta(null);
    setNotified(false);
    notifiedRef.current = false;
  }, [targetKey]);

  const handleSaveSecret = async () => {
    if (!desktop || savingRef.current) return;
    const rawValue = secretInput;
    const trimmed = rawValue.trim();
    if (!trimmed) {
      toast.error(t('agent.bots.cards.secret.emptyToast'));
      return;
    }
    if (
      !accountScope ||
      !botId ||
      !isValidSecretSlug(card.connector) ||
      !isValidSecretSlug(card.field)
    ) {
      setSecretInput('');
      if (inputRef.current) inputRef.current.value = '';
      toast.error(t('agent.bots.cards.secret.missingTargetToast'));
      return;
    }

    const expectedKey = scopeRef.current;
    const seq = ++saveSeqRef.current;
    savingRef.current = true;
    setSaving(true);
    // Clear password buffer from React state and DOM input before awaiting IPC.
    setSecretInput('');
    if (inputRef.current) {
      inputRef.current.value = '';
    }
    try {
      const meta = await setButlerBotSecret({
        accountScope,
        botId,
        connector: card.connector,
        field: card.field,
        value: trimmed,
      });
      if (saveSeqRef.current !== seq || scopeRef.current !== expectedKey) return;
      setSavedMeta(meta);
      setNotified(false);
      notifiedRef.current = false;
      toast.success(t('agent.bots.cards.secret.savedToast'));
    } catch {
      if (saveSeqRef.current !== seq || scopeRef.current !== expectedKey) return;
      toast.error(t('agent.bots.cards.secret.saveFailedToast'));
    } finally {
      if (saveSeqRef.current === seq) {
        setSecretInput('');
        if (inputRef.current) {
          inputRef.current.value = '';
        }
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  const handleNotifyStored = () => {
    if (!savedMeta || notified || notifiedRef.current) return;
    if (!onSendReply) {
      toast.error(t('agent.bots.cards.toastReplyUnavailable'));
      return;
    }
    notifiedRef.current = true;
    try {
      const ack = formatSecretStoredAckReply(card, savedMeta.maskedPreview);
      const sent = onSendReply(ack);
      if (sent === false) {
        notifiedRef.current = false;
        toast.info(t('agent.bots.cards.toastReplyDrafted'));
        return;
      }
      setNotified(true);
    } catch {
      notifiedRef.current = false;
      setNotified(false);
      toast.error(t('agent.bots.cards.toastReplyUnavailable'));
    }
  };

  const safePreview = savedMeta ? toSafeDisplayMask(savedMeta.maskedPreview) : null;

  return (
    <section
      data-testid="bot-card-secret-request"
      className="space-y-2.5 rounded-2xl border border-warning/35 bg-surface-4 p-3.5 shadow-raise"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold text-warning">
            <KeyRound size={11} aria-hidden="true" />
            {t('agent.bots.cards.secret.badge')}
          </span>
          <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs font-medium text-ink-2">
            {card.connector} · {card.field}
          </span>
        </div>
        {notified ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
            <Check size={11} aria-hidden="true" />
            {t('agent.bots.cards.secret.notifiedBadge')}
          </span>
        ) : null}
      </div>

      <div className="space-y-0.5">
        <h4 className="text-xs font-semibold text-ink">{card.label}</h4>
        {card.hint ? <p className="text-xs leading-relaxed text-ink-3">{card.hint}</p> : null}
      </div>

      {desktop ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
              value={secretInput}
              onChange={(event) => setSecretInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && secretInput.trim() && !saving) {
                  event.preventDefault();
                  void handleSaveSecret();
                }
              }}
              aria-label={t('agent.bots.cards.secret.inputAria', { label: card.label })}
              placeholder={t('agent.bots.cards.secret.inputPlaceholder')}
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-xs text-ink outline-none transition focus:border-primary disabled:opacity-60"
            />
            <button
              type="button"
              disabled={saving || !secretInput.trim()}
              onClick={() => void handleSaveSecret()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <Lock size={12} aria-hidden="true" />
              )}
              <span>
                {saving
                  ? t('agent.bots.cards.secret.savingBtn')
                  : t('agent.bots.cards.secret.saveBtn')}
              </span>
            </button>
          </div>

          <p className="text-xs text-ink-3">{t('agent.bots.cards.secret.neverSentHint')}</p>

          {safePreview ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-mono text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>{t('agent.bots.cards.secret.savedLabel', { preview: safePreview })}</span>
              </span>
              {onSendReply && !notified ? (
                <button
                  type="button"
                  onClick={handleNotifyStored}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-emerald-500/35 bg-surface-4 px-2.5 text-xs font-medium text-ink transition hover:border-emerald-500/60 active:scale-[0.98]"
                >
                  <Send size={11} aria-hidden="true" />
                  <span>{t('agent.bots.cards.secret.notifyBtn')}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <div
          aria-disabled="true"
          className="flex items-start gap-2 rounded-xl border border-dashed border-line bg-surface-2/70 px-3 py-2.5 text-xs text-ink-3"
        >
          <Lock size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{t('agent.bots.cards.secret.webOnlyHint')}</span>
        </div>
      )}
    </section>
  );
}

function InlineVetoCardView({
  card,
  accountScope,
  botId,
}: {
  card: BotInlineVetoCard;
  accountScope: string;
  botId: string;
}) {
  const t = useT();
  const trustScope = useBotTrust((s) => s.accountScope);
  const vetoActions = useBotTrust((s) => s.vetoActions);

  const liveRecord = useMemo(
    () =>
      trustScope === accountScope
        ? vetoActions.find(
            (rec) => rec.id === card.vetoActionId && rec.accountScope === accountScope,
          )
        : undefined,
    [trustScope, accountScope, vetoActions, card.vetoActionId],
  );

  const effectiveStatus: VetoActionStatus | 'unknown' = liveRecord
    ? liveRecord.status
    : typeof card.expiresAt === 'number'
      ? 'pending'
      : 'unknown';
  const effectiveExpiresAt = liveRecord?.expiresAt ?? card.expiresAt;
  const isPending = effectiveStatus === 'pending';
  const isReady = effectiveStatus === 'ready_to_execute';
  const isResolved =
    effectiveStatus === 'executed' ||
    effectiveStatus === 'vetoed' ||
    effectiveStatus === 'failed';
  const isIrreversible = Boolean(
    card.isIrreversible || (liveRecord && IRREVERSIBLE_VETO_KINDS.has(liveRecord.kind)),
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmingIrreversible, setConfirmingIrreversible] = useState(false);
  const [vetoPickerOpen, setVetoPickerOpen] = useState(false);
  const [vetoNote, setVetoNote] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const actionSeqRef = useRef(0);
  const refreshedKeyRef = useRef<string | null>(null);
  const scopeRef = useRef(accountScope);
  scopeRef.current = accountScope;

  useEffect(() => {
    actionSeqRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setConfirmingIrreversible(false);
    setVetoPickerOpen(false);
    setVetoNote('');
  }, [accountScope, botId]);

  useEffect(() => {
    const refreshKey = `${accountScope}:${card.vetoActionId}`;
    if (liveRecord) {
      refreshedKeyRef.current = refreshKey;
      return;
    }
    if (refreshedKeyRef.current === refreshKey) return;
    refreshedKeyRef.current = refreshKey;
    void useBotTrust.getState().refreshVetoActions(accountScope).catch(() => undefined);
  }, [accountScope, card.vetoActionId, liveRecord]);

  const shouldTick =
    isPending && typeof effectiveExpiresAt === 'number' && effectiveExpiresAt > nowMs;

  // Mount live 1s countdown timer ONLY while pending with remaining time.
  useEffect(() => {
    if (!shouldTick) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [shouldTick, effectiveExpiresAt]);

  useEffect(() => {
    if (isResolved || !liveRecord) {
      setConfirmingIrreversible(false);
      setVetoPickerOpen(false);
    }
  }, [isResolved, liveRecord]);

  const buildDecisionItem = (): DecisionItem => ({
    id: `veto:${card.vetoActionId}`,
    dedupeKey: `veto:${card.vetoActionId}`,
    sourceKind: 'veto',
    category: isIrreversible ? 'irreversible_call' : 'veto_countdown',
    isIrreversible,
    riskLevel: isIrreversible ? 'high' : 'low',
    riskReasonCode: isIrreversible ? 'external_push_or_reply' : 'worktree_auto_fix',
    botId: liveRecord?.botId || botId,
    botName: '',
    botEmoji: '🤖',
    botTrustBadge: 'L3',
    title: liveRecord?.title || card.title,
    summary: liveRecord?.summary || card.summary || '',
    recommendationCode: isIrreversible ? 'approve_execute' : 'run_now',
    evidenceLine: card.riskLine || '',
    vetoActionId: card.vetoActionId,
    vetoKind: liveRecord?.kind,
    vetoStatus: isReady ? 'ready_to_execute' : 'pending',
    expiresAt: effectiveExpiresAt,
    createdAt: liveRecord?.createdAt ?? Date.now(),
    seen: true,
  });

  const handleRunNow = async (confirmedIrreversible: boolean) => {
    if (!liveRecord || isResolved || busyRef.current) return;
    if (isIrreversible && !confirmedIrreversible) {
      setVetoPickerOpen(false);
      setConfirmingIrreversible(true);
      return;
    }

    const expectedScope = scopeRef.current;
    const seq = ++actionSeqRef.current;
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await approveDecisionItem({
        accountScope: expectedScope,
        item: buildDecisionItem(),
        confirmIrreversible: confirmedIrreversible,
      });
      if (actionSeqRef.current !== seq || scopeRef.current !== expectedScope) return;
      if (res.ok) {
        setConfirmingIrreversible(false);
        setVetoPickerOpen(false);
        toast.success(t('agent.bots.cards.veto.approvedToast'));
      } else if (res.reason === 'irreversible_confirmation_required') {
        setConfirmingIrreversible(true);
      } else {
        toast.error(t('agent.bots.cards.veto.actionFailedToast'));
      }
    } catch {
      if (actionSeqRef.current !== seq || scopeRef.current !== expectedScope) return;
      toast.error(t('agent.bots.cards.veto.actionFailedToast'));
    } finally {
      if (actionSeqRef.current === seq) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const handleVetoWithTag = async (reasonTag: VetoReasonTag) => {
    if (!liveRecord || isResolved || isReady || busyRef.current) return;
    if (vetoNote && containsAnySecret(vetoNote)) {
      toast.error(t('agent.bots.cards.toastReplySecret'));
      return;
    }

    const expectedScope = scopeRef.current;
    const seq = ++actionSeqRef.current;
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await vetoDecisionItemWithReason({
        accountScope: expectedScope,
        item: buildDecisionItem(),
        reasonTag,
        note: vetoNote.trim() || null,
      });
      if (actionSeqRef.current !== seq || scopeRef.current !== expectedScope) return;
      if (res.ok) {
        setVetoPickerOpen(false);
        setVetoNote('');
        toast.success(
          t('agent.bots.cards.veto.vetoedToast', { reason: t(REASON_LABEL_KEYS[reasonTag]) }),
        );
      } else {
        toast.error(t('agent.bots.cards.veto.actionFailedToast'));
      }
    } catch {
      if (actionSeqRef.current !== seq || scopeRef.current !== expectedScope) return;
      toast.error(t('agent.bots.cards.veto.actionFailedToast'));
    } finally {
      if (actionSeqRef.current === seq) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const countdownLabel =
    isPending && typeof effectiveExpiresAt === 'number'
      ? formatVetoCountdown(effectiveExpiresAt, nowMs).label
      : null;

  const statusPill = (() => {
    if (effectiveStatus === 'executed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 size={11} aria-hidden="true" />
          {t('agent.bots.cards.veto.statusExecuted')}
        </span>
      );
    }
    if (effectiveStatus === 'vetoed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-semibold text-ink-2">
          <Ban size={11} aria-hidden="true" />
          {t('agent.bots.cards.veto.statusVetoed')}
        </span>
      );
    }
    if (effectiveStatus === 'failed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-2xs font-semibold text-rose-600 dark:text-rose-400">
          <XCircle size={11} aria-hidden="true" />
          {t('agent.bots.cards.veto.statusFailed')}
        </span>
      );
    }
    if (isReady) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold text-warning">
          <Clock size={11} aria-hidden="true" />
          {t('agent.bots.cards.veto.statusReady')}
        </span>
      );
    }
    if (countdownLabel) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 font-mono text-2xs font-semibold text-warning">
          <Clock size={11} aria-hidden="true" />
          {t('agent.bots.cards.veto.statusPending', { countdown: countdownLabel })}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
        <Clock size={11} aria-hidden="true" />
        {t('agent.bots.cards.veto.statusUnknown')}
      </span>
    );
  })();

  const displayTitle = liveRecord?.title || card.title;
  const displaySummary = liveRecord?.summary || card.summary;

  return (
    <section
      data-testid="bot-card-veto"
      className={`space-y-2.5 rounded-2xl border p-3.5 shadow-raise ${
        isIrreversible && !isResolved
          ? 'border-rose-500/35 bg-surface-4'
          : 'border-line bg-surface-4'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold text-warning">
            <ShieldAlert size={11} aria-hidden="true" />
            {t('agent.bots.cards.veto.badge')}
          </span>
          {isIrreversible ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-2xs font-semibold text-rose-600 dark:text-rose-400">
              {t('agent.bots.cards.veto.irreversibleBadge')}
            </span>
          ) : null}
        </div>
        {statusPill}
      </div>

      <div className="space-y-1">
        <h4 className="text-xs font-semibold text-ink">{displayTitle}</h4>
        {displaySummary ? (
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink-2">{displaySummary}</p>
        ) : null}
        {card.riskLine ? (
          <p className="flex items-start gap-1.5 text-xs text-ink-3">
            <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <span>{card.riskLine}</span>
          </p>
        ) : null}
      </div>

      {!isResolved ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || !liveRecord}
              title={!liveRecord ? t('agent.bots.cards.veto.syncingDisabledTitle') : undefined}
              onClick={() => void handleRunNow(false)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <Zap size={12} aria-hidden="true" />
              )}
              <span>{t('agent.bots.cards.veto.runNowBtn')}</span>
            </button>
            <button
              type="button"
              disabled={busy || !liveRecord || isReady}
              title={
                !liveRecord
                  ? t('agent.bots.cards.veto.syncingDisabledTitle')
                  : isReady
                    ? t('agent.bots.cards.veto.readyDisabledTitle')
                    : undefined
              }
              aria-expanded={vetoPickerOpen}
              onClick={() => {
                setConfirmingIrreversible(false);
                setVetoPickerOpen((prev) => !prev);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-danger/40 hover:text-danger active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Ban size={12} aria-hidden="true" />
              <span>{t('agent.bots.cards.veto.vetoBtn')}</span>
            </button>
          </div>

          {confirmingIrreversible ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400"
            >
              <span className="min-w-0 flex-1">
                {t('agent.bots.cards.veto.irreversiblePrompt')}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmingIrreversible(false)}
                  className="h-7 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 hover:text-ink"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRunNow(true)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-danger px-2.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {busy ? <Loader2 size={11} className="animate-spin" aria-hidden="true" /> : null}
                  <span>{t('agent.bots.cards.veto.confirmRunBtn')}</span>
                </button>
              </div>
            </div>
          ) : null}

          {vetoPickerOpen && !isReady ? (
            <div className="space-y-2 rounded-xl border border-line-soft bg-surface-2/80 p-2.5">
              <p className="text-xs text-ink-3">{t('agent.bots.cards.veto.vetoPrompt')}</p>
              <input
                type="text"
                disabled={busy}
                value={vetoNote}
                onChange={(event) => setVetoNote(event.target.value)}
                aria-label={t('agent.bots.cards.veto.noteAria')}
                placeholder={t('agent.bots.cards.veto.notePlaceholder')}
                className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink outline-none transition focus:border-primary disabled:opacity-60"
              />
              <div className="flex flex-wrap gap-1.5">
                {VETO_REASON_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleVetoWithTag(tag)}
                    className="rounded-full border border-line bg-surface-4 px-2.5 py-1 text-2xs font-medium text-ink-2 transition hover:border-danger/45 hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                  >
                    {t(REASON_LABEL_KEYS[tag])}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function DeliveryCardView({
  card,
  accountScope,
  botId,
}: {
  card: BotDeliveryCard;
  accountScope: string;
  botId: string;
}) {
  const t = useT();
  const [trailOpen, setTrailOpen] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const rollbackRef = useRef(false);
  const rollbackSeqRef = useRef(0);
  const scopeRef = useRef(accountScope);
  scopeRef.current = accountScope;

  useEffect(() => {
    rollbackSeqRef.current += 1;
    rollbackRef.current = false;
    setRollingBack(false);
  }, [accountScope, botId]);

  const verdictMeta = VERDICT_META[card.verdict];
  const safeLink =
    card.linkUrl && isSafeSuggestionLinkUrl(card.linkUrl) ? card.linkUrl : undefined;

  const handleRollback = async () => {
    if (!card.canRollback || rollbackRef.current) return;
    const expectedScope = scopeRef.current;
    const seq = ++rollbackSeqRef.current;
    rollbackRef.current = true;
    setRollingBack(true);
    try {
      const item: ShippedOutcomeItem = {
        id: card.id,
        title: card.title,
        summary: card.summary,
        completedAt: Date.now(),
        botId,
        ...(card.diffFiles !== undefined ? { diffFiles: card.diffFiles } : {}),
        ...(card.diffAdded !== undefined ? { diffAdded: card.diffAdded } : {}),
        ...(card.diffRemoved !== undefined ? { diffRemoved: card.diffRemoved } : {}),
        ...(card.reviewerLabel ? { reviewerLabel: card.reviewerLabel } : {}),
        canRollback: true,
        source: 'work_card_done',
      };
      const res = await requestShippedRollback({
        accountScope: expectedScope,
        botId,
        item,
      });
      if (rollbackSeqRef.current !== seq || scopeRef.current !== expectedScope) return;
      if (res.ok) {
        toast.success(t('agent.bots.cards.delivery.rollbackQueuedToast'));
      } else {
        toast.error(t('agent.bots.cards.delivery.rollbackFailedToast'));
      }
    } catch {
      if (rollbackSeqRef.current !== seq || scopeRef.current !== expectedScope) return;
      toast.error(t('agent.bots.cards.delivery.rollbackFailedToast'));
    } finally {
      if (rollbackSeqRef.current === seq) {
        rollbackRef.current = false;
        setRollingBack(false);
      }
    }
  };

  return (
    <section
      data-testid="bot-card-delivery"
      className="space-y-2.5 rounded-2xl border border-line bg-surface-4 p-3.5 shadow-raise"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-semibold ${verdictMeta.badgeClass}`}>
            {card.verdict === 'verified' ? (
              <CheckCircle2 size={11} aria-hidden="true" />
            ) : card.verdict === 'partial' ? (
              <AlertTriangle size={11} aria-hidden="true" />
            ) : (
              <XCircle size={11} aria-hidden="true" />
            )}
            {t(verdictMeta.key)}
          </span>
          <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
            {t('agent.bots.cards.delivery.badge')}
          </span>
          {card.reviewerLabel ? (
            <span className="rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
              {t('agent.bots.cards.delivery.reviewedBy', { reviewer: card.reviewerLabel })}
            </span>
          ) : null}
        </div>
        {card.diffFiles !== undefined ? (
          <span className="font-mono text-xs text-ink-3">
            {t('agent.bots.cards.delivery.diffSummary', {
              files: card.diffFiles,
              added: card.diffAdded ?? 0,
              removed: card.diffRemoved ?? 0,
            })}
          </span>
        ) : null}
      </div>

      <div className="space-y-1">
        <h4 className="text-xs font-semibold text-ink">{card.title}</h4>
        <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink-2">{card.summary}</p>
      </div>

      {card.attentionFlags.length > 0 ? (
        <div className="space-y-1 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <div className="flex items-center gap-1 font-semibold">
            <AlertTriangle size={12} aria-hidden="true" />
            <span>{t('agent.bots.cards.delivery.attentionTitle')}</span>
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-ink-2">
            {card.attentionFlags.map((flag, idx) => (
              <li key={`${idx}-${flag}`}>{flag}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {card.trailRows.length > 0 && trailOpen ? (
        <div className="overflow-x-auto rounded-xl border border-line-soft bg-surface-2/70">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line-soft text-ink-3">
                <th className="px-2.5 py-1.5 font-medium">
                  {t('agent.bots.cards.delivery.trailColPhase')}
                </th>
                <th className="px-2.5 py-1.5 font-medium">
                  {t('agent.bots.cards.delivery.trailColDecision')}
                </th>
                <th className="px-2.5 py-1.5 font-medium">
                  {t('agent.bots.cards.delivery.trailColEvidence')}
                </th>
                <th className="px-2.5 py-1.5 font-medium">
                  {t('agent.bots.cards.delivery.trailColResult')}
                </th>
              </tr>
            </thead>
            <tbody>
              {card.trailRows.map((row, idx) => (
                <tr key={`${idx}-${row.phase}`} className="border-t border-line-soft first:border-t-0">
                  <td className="px-2.5 py-1.5 font-medium text-ink">{row.phase}</td>
                  <td className="px-2.5 py-1.5 text-ink-2">{row.decision}</td>
                  <td className="px-2.5 py-1.5 font-mono text-ink-3">{row.evidence}</td>
                  <td className="px-2.5 py-1.5 text-ink-2">{row.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {safeLink || card.trailRows.length > 0 || card.canRollback ? (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {card.trailRows.length > 0 ? (
            <button
              type="button"
              aria-expanded={trailOpen}
              onClick={() => setTrailOpen((prev) => !prev)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink"
            >
              {trailOpen ? (
                <ChevronUp size={12} aria-hidden="true" />
              ) : (
                <ChevronDown size={12} aria-hidden="true" />
              )}
              <span>
                {trailOpen
                  ? t('agent.bots.cards.delivery.trailHideBtn')
                  : t('agent.bots.cards.delivery.trailShowBtn', {
                      count: card.trailRows.length,
                    })}
              </span>
            </button>
          ) : null}
          {safeLink ? (
            <a
              href={safeLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium text-primary transition hover:border-primary/40 hover:bg-primary-light/50"
            >
              <ExternalLink size={11} aria-hidden="true" />
              <span>{t('agent.bots.cards.delivery.openLinkBtn')}</span>
            </a>
          ) : null}
          {card.canRollback ? (
            <button
              type="button"
              disabled={rollingBack}
              onClick={() => void handleRollback()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-danger/30 bg-danger/10 px-2.5 text-xs font-medium text-danger transition hover:bg-danger/20 active:scale-[0.98] disabled:opacity-50"
            >
              {rollingBack ? (
                <Loader2 size={11} className="animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw size={11} aria-hidden="true" />
              )}
              <span>{t('agent.bots.cards.delivery.rollbackBtn')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function BotStructuredMessageCards({
  cards,
  rejectedSecretCount = 0,
  accountScope,
  botId,
  onSendReply,
  onDraftReply,
}: BotStructuredMessageCardsProps) {
  const t = useT();
  const ctx = useContext(BotCardReplyContext);
  const effectiveScope = resolveEffectiveScope(accountScope ?? ctx.accountScope);
  const effectiveBotId = resolveEffectiveBotId(botId ?? ctx.botId);
  const resolvedSendReply = onSendReply ?? ctx.onSendReply;
  const resolvedDraftReply = onDraftReply ?? ctx.onDraftReply;

  if (cards.length === 0 && rejectedSecretCount <= 0) return null;

  return (
    <>
      {rejectedSecretCount > 0 ? (
        <p
          role="status"
          className="mt-2 flex items-center gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning"
        >
          <ShieldAlert size={12} className="shrink-0" aria-hidden="true" />
          <span>
            {t('agent.bots.cards.secretRejectedNotice', {
              count: rejectedSecretCount,
            })}
          </span>
        </p>
      ) : null}
      {cards.length > 0 ? (
        <div
          data-testid="bot-structured-cards"
          role="region"
          aria-label={t('agent.bots.cards.groupAria')}
          className="mt-2.5 space-y-2.5"
        >
          {cards.map((card, index) => {
            const key = `${card.kind}:${card.id}:${index}`;
            switch (card.kind) {
              case 'interview':
                return (
                  <InterviewCardView
                    key={key}
                    card={card}
                    accountScope={effectiveScope}
                    onSendReply={resolvedSendReply}
                  />
                );
              case 'confirm':
                return (
                  <ConfirmCardView
                    key={key}
                    card={card}
                    accountScope={effectiveScope}
                    onSendReply={resolvedSendReply}
                    onDraftReply={resolvedDraftReply}
                  />
                );
              case 'secret_request':
                return (
                  <SecretRequestCardView
                    key={key}
                    card={card}
                    accountScope={effectiveScope}
                    botId={effectiveBotId}
                    onSendReply={resolvedSendReply}
                  />
                );
              case 'veto':
                return (
                  <InlineVetoCardView
                    key={key}
                    card={card}
                    accountScope={effectiveScope}
                    botId={effectiveBotId}
                  />
                );
              case 'delivery':
                return (
                  <DeliveryCardView
                    key={key}
                    card={card}
                    accountScope={effectiveScope}
                    botId={effectiveBotId}
                  />
                );
            }
          })}
        </div>
      ) : null}
    </>
  );
}

export function BotAssistantMessageBody({
  text,
  streaming,
  renderProse,
  extracted: preExtracted,
  accountScope,
  botId,
  onSendReply,
  onDraftReply,
}: BotAssistantMessageBodyProps) {
  const ctx = useContext(BotCardReplyContext);
  const resolvedSendReply = onSendReply ?? ctx.onSendReply;

  const extracted = useMemo(
    () =>
      preExtracted !== undefined
        ? preExtracted
        : streaming || !text.includes('```')
          ? null
          : extractStructuredCardsFromMessage(text),
    [preExtracted, streaming, text],
  );

  const rawProseAfterCards = extracted ? extracted.proseText : text;

  const intelligent = useMemo(
    () =>
      streaming || !rawProseAfterCards.includes('```')
        ? null
        : extractIntelligentUiFromMessage(rawProseAfterCards, { allowWidgets: true }),
    [streaming, rawProseAfterCards],
  );

  const totalRejectedSecrets =
    (extracted?.rejectedSecretCount ?? 0) + (intelligent?.rejectedSecretCount ?? 0);
  const hasStructuredCards = Boolean(
    (extracted && extracted.cards.length > 0) || totalRejectedSecrets > 0,
  );
  const hasIntelligentUi = Boolean(
    intelligent && (intelligent.uiSpecs.length > 0 || intelligent.widgets.length > 0),
  );
  const proseText = intelligent
    ? intelligent.proseText
    : hasStructuredCards
      ? extracted!.proseText
      : extracted && extracted.proseText.trim()
        ? extracted.proseText
        : text;

  return (
    <>
      {(!hasStructuredCards && !hasIntelligentUi) || proseText.trim() ? renderProse(proseText) : null}
      {intelligent?.uiSpecs.map((spec, idx) => (
        <IntelligentUiView
          key={`iui:${spec.id}:${idx}`}
          spec={spec}
          surface="butler"
          onSendReply={resolvedSendReply}
        />
      ))}
      {intelligent?.widgets.map((widget, idx) => (
        <IntelligentWidgetFrame
          key={`iwidget:${widget.id}:${idx}`}
          widget={widget}
          onSendReply={resolvedSendReply}
        />
      ))}
      {hasStructuredCards ? (
        <BotStructuredMessageCards
          cards={extracted?.cards ?? []}
          rejectedSecretCount={totalRejectedSecrets}
          accountScope={accountScope}
          botId={botId}
          onSendReply={onSendReply}
          onDraftReply={onDraftReply}
        />
      ) : null}
    </>
  );
}

export default BotStructuredMessageCards;
