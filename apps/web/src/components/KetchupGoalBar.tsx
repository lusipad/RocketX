import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  CheckCheck,
  ChevronDown,
  FileText,
  GitCompare,
  ListTree,
  Loader2,
  MessageCircleQuestion,
  FolderKanban,
  Hand,
  Laptop,
  Plus,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { dispatchPotetoGoal } from '../agent/ketchupActions';
import { useT, type MessageKey } from '../i18n';
import { containsAnySecret } from '../lib/botLookAround';
import {
  BUILTIN_BUTLER_BOT_ID,
  type BotProfileRecord,
} from '../lib/botProfiles';
import {
  GOAL_LAUNCH_MODES,
  POTETO_GOAL_MAX_CHARS,
  POTETO_PREDICATE_MAX_CHARS,
  type GoalLaunchMode,
} from '../lib/ketchupFeed';
import { toast } from '../stores/toast';
import { useChiefIdentity } from './useChiefIdentity';
import { isTauriRuntime } from '../lib/http';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { useUI } from '../stores/ui';
import './launch.css';

// The composer is keyed by account. Keep unfinished work only in this window.
const drafts = new Map<string, { goal: string; predicate: string; mode: GoalLaunchMode }>();

function openModelSettings() {
  useUI.getState().setModule('settings', 'ai');
}

export interface KetchupGoalBarProps {
  empty: boolean;
  accountScope: string;
  visibleBots: readonly BotProfileRecord[];
  activeBotId: string;
  onSelectBot?: (botId: string) => void;
}

const MODE_LABEL_KEYS: Record<GoalLaunchMode, MessageKey> = {
  autonomous: 'agent.ketchup.mode.autonomous',
  interview: 'agent.ketchup.mode.interview',
  confirm: 'agent.ketchup.mode.confirm',
};

function ModeIcon({ mode }: { mode: GoalLaunchMode }) {
  if (mode === 'autonomous') return <Zap size={12} aria-hidden="true" />;
  if (mode === 'interview') return <MessageCircleQuestion size={12} aria-hidden="true" />;
  return <CheckCheck size={12} aria-hidden="true" />;
}

const STARTERS = [
  { icon: ListTree, label: 'agent.ketchup.launch.clarify', prompt: 'butler.conversation.suggestion.clarifyPrompt' },
  { icon: GitCompare, label: 'agent.ketchup.launch.changes', prompt: 'butler.conversation.suggestion.changesPrompt' },
  { icon: FileText, label: 'agent.ketchup.launch.notes', prompt: 'butler.conversation.suggestion.notesPrompt' },
] as const;

function isImeComposing(event: KeyboardEvent<HTMLElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function KetchupGoalBar({
  empty,
  accountScope,
  visibleBots,
  activeBotId,
  onSelectBot,
}: KetchupGoalBarProps) {
  const t = useT();
  const chief = useChiefIdentity(accountScope);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const optionsRef = useRef<HTMLButtonElement>(null);
  const optionsId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [goal, setGoal] = useState(() => drafts.get(accountScope)?.goal ?? '');
  const [predicate, setPredicate] = useState(() => drafts.get(accountScope)?.predicate ?? '');
  const [needsSetup, setNeedsSetup] = useState(false);
  const provider = useUI(s => s.aiRuntimeProvider);
  const models = useCodexWorkspace(s => s.models);
  const selectedModel = useCodexWorkspace(s => s.selectedModel);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [mode, setMode] = useState<GoalLaunchMode>(() => drafts.get(accountScope)?.mode ?? 'autonomous');
  const [localBotId, setLocalBotId] = useState(activeBotId);
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  const scopeRef = useRef(accountScope);
  scopeRef.current = accountScope;
  const submittingRef = useRef(false);
  const submitSeqRef = useRef(0);

  useEffect(() => {
    if (goal || predicate) drafts.set(accountScope, { goal, predicate, mode });
    else drafts.delete(accountScope);
  }, [accountScope, goal, predicate, mode]);

  useEffect(() => {
    const focus = () => inputRef.current?.focus();
    window.addEventListener('rocketx:focus-goal', focus);
    return () => window.removeEventListener('rocketx:focus-goal', focus);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    submitSeqRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
  }, [accountScope]);

  useEffect(() => {
    setLocalBotId(activeBotId);
  }, [activeBotId]);

  const effectiveBotId = visibleBots.some((bot) => bot.id === localBotId)
    ? localBotId
    : visibleBots.some((bot) => bot.id === activeBotId)
      ? activeBotId
      : (visibleBots[0]?.id ?? BUILTIN_BUTLER_BOT_ID);

  const bot = visibleBots.find(b => b.id === effectiveBotId);
  const canLaunch = isTauriRuntime() && (provider === 'pi' || bot?.engineKind === 'acp');
  const canChooseModel = canLaunch && !bot?.modelOverride && bot?.engineKind !== 'acp' && models.length > 0;

  const insertTextFile = async (file: File) => {
    const error = () => toast.error(t('agent.ketchup.launch.fileError'));
    if (file.size > POTETO_GOAL_MAX_CHARS * 4) return error();
    try {
      const content = await file.text();
      const editor = inputRef.current;
      if (!editor || submittingRef.current) return;
      const next = [editor.value, content].filter(Boolean).join('\n');
      if (!content.trim() || /[\u0000\uFFFD]/.test(content) || next.length > POTETO_GOAL_MAX_CHARS) return error();
      setGoal(next);
      editor.focus();
    } catch {
      if (mountedRef.current) error();
    }
  };

  const handleBotChange = (nextBotId: string) => {
    setLocalBotId(nextBotId);
    onSelectBot?.(nextBotId);
  };

  const handleSubmit = async () => {
    if (submittingRef.current || submitting) return;
    if (!goal.trim()) {
      toast.info(t('agent.ketchup.toastGoalEmpty'));
      return;
    }

    if (!canLaunch) {
      setNeedsSetup(true);
      return;
    }

    const requestScope = scopeRef.current;
    const submittedDraft = drafts.get(requestScope);
    const seq = ++submitSeqRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await dispatchPotetoGoal({
        accountScope: requestScope,
        botId: effectiveBotId,
        goal,
        predicate: predicate.trim() || null,
        mode,
      });
      if (result.ok && drafts.get(requestScope) === submittedDraft) drafts.delete(requestScope);
      if (!mountedRef.current || scopeRef.current !== requestScope) return;

      if (result.ok) {
        setGoal('');
        setPredicate('');
        toast.success(t('agent.ketchup.toastGoalSent'));
        return;
      }

      if (result.reason === 'contains_secret') {
        toast.show({ kind: 'error', message: t('agent.ketchup.toastGoalSecret') });
      } else if (result.reason === 'session_busy') {
        toast.info(t('agent.ketchup.busyGoal'));
      } else if (result.reason === 'empty_goal') {
        toast.info(t('agent.ketchup.toastGoalEmpty'));
      } else {
        const safeError =
          result.error && !containsAnySecret(result.error)
            ? result.error
            : t('agent.ketchup.toastActionFailed');
        toast.show({ kind: 'error', message: safeError });
      }
    } catch {
      if (mountedRef.current && scopeRef.current === requestScope) {
        toast.show({ kind: 'error', message: t('agent.ketchup.toastActionFailed') });
      }
    } finally {
      if (submitSeqRef.current === seq) {
        submittingRef.current = false;
        if (mountedRef.current && scopeRef.current === requestScope) {
          setSubmitting(false);
        }
      }
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
    event.preventDefault();
    void handleSubmit();
  };

  return (
    <div
      data-testid="ketchup-goal-bar"
      className={`launch-bar ${empty ? 'launch-empty' : 'launch-brief'}`}
      onKeyDown={(event) => {
        if (!optionsOpen || event.key !== 'Escape' || isImeComposing(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOptionsOpen(false);
        optionsRef.current?.focus();
      }}
    >
      <div className="launch-stack">
        <div className="launch-editor">
          <textarea
            ref={inputRef}
            rows={2}
            data-testid="ketchup-goal-input"
            value={goal}
            maxLength={POTETO_GOAL_MAX_CHARS}
            disabled={submitting}
            onChange={(event) => {
              setGoal(event.target.value);
              if (!event.target.value) setNeedsSetup(false);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={t('agent.ketchup.goalPlaceholder')}
            aria-label={t('agent.ketchup.goalPlaceholder')}
          />
          <div className="launch-tools">
            <input ref={fileRef} type="file" hidden accept="text/plain,text/markdown,.md,.txt,.csv,.json,.log"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void insertTextFile(file);
              }} />
            <button type="button" title={t('agent.ketchup.launch.file')} aria-label={t('agent.ketchup.launch.file')}
              disabled={submitting} onClick={() => fileRef.current?.click()}>
              <Plus size={19} aria-hidden="true" />
            </button>
            <button
              ref={optionsRef}
              type="button"
              title={t('agent.ketchup.goalOptions')}
              aria-expanded={optionsOpen}
              aria-controls={optionsId}
              aria-label={`${t('agent.ketchup.goalOptions')} · ${t(MODE_LABEL_KEYS[mode])}`}
              onClick={() => setOptionsOpen(open => !open)}
              className="launch-mode"
            >
              <Hand size={15} aria-hidden="true" />
              <span>{t(MODE_LABEL_KEYS[mode])}</span>
              {predicate.trim() && <span className="size-1.5 rounded-full bg-primary" />}
              <ChevronDown size={12} aria-hidden="true" />
            </button>
            <div className="flex-1" />
            {visibleBots.length > 1 && (
              <label className="launch-select">
                <select
                  value={effectiveBotId}
                  disabled={submitting}
                  aria-label={t('agent.ketchup.goalBotAria')}
                  onChange={event => handleBotChange(event.target.value)}
                >
                  {visibleBots.map(candidate => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.id === BUILTIN_BUTLER_BOT_ID ? chief.name : candidate.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={12} aria-hidden="true" />
              </label>
            )}
            {canChooseModel ? (
              <label className="launch-select">
                <Zap size={14} aria-hidden="true" />
                <select
                  value={selectedModel}
                  disabled={submitting}
                  aria-label={t('agent.ketchup.launch.model')}
                  onChange={event => void useCodexWorkspace.getState().setModel(event.target.value)
                    .catch(() => toast.error(t('agent.ketchup.toastActionFailed')))}
                >
                  {!models.some(model => model.model === selectedModel) && (
                    <option value={selectedModel} disabled>{selectedModel || t('butler.conversation.modelAria')}</option>
                  )}
                  {models.map(model => (
                    <option key={model.id} value={model.model}>{model.displayName || model.model}</option>
                  ))}
                </select>
                <ChevronDown size={12} aria-hidden="true" />
              </label>
            ) : (
              <button type="button" className="launch-model" title={t('agent.ketchup.launch.model')}
                aria-label={t('agent.ketchup.launch.model')} onClick={openModelSettings}>
                <Zap size={15} aria-hidden="true" />
                <span>{bot?.modelOverride || t('agent.ketchup.launch.model')}</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="launch-send"
              data-testid="ketchup-goal-submit"
              title={`${t('agent.ketchup.goalSubmitBtn')} · Enter`}
              aria-keyshortcuts="Enter"
              aria-label={t('agent.ketchup.goalSubmitBtn')}
              disabled={submitting || !goal.trim()}
              onClick={() => void handleSubmit()}
            >
              {submitting ? (
                <Loader2 size={17} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <ArrowUp size={18} strokeWidth={2.2} aria-hidden="true" />
              )}
            </button>
          </div>
          {goal.length >= POTETO_GOAL_MAX_CHARS * 0.9 && (
            <div className="px-4 pb-2 text-right text-xs text-ink-2 tabular-nums">{goal.length}/{POTETO_GOAL_MAX_CHARS}</div>
          )}
          {needsSetup && !canLaunch && (
            <div role="status" className="flex flex-wrap items-center gap-2 px-4 pb-3 text-xs text-ink-2">
              {t(isTauriRuntime() ? 'agent.ketchup.launch.setup' : 'agent.ketchup.launch.browser')}
              <button type="button" className="text-ink underline underline-offset-2" onClick={openModelSettings}>
                {t('butler.roomPanel.aiSettings')}
              </button>
            </div>
          )}

          <div id={optionsId} className={`${optionsOpen ? 'flex' : 'hidden'} mx-3 flex-wrap items-center justify-between gap-2 border-t border-line-soft py-3`}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div
                role="radiogroup"
                aria-label={t('agent.ketchup.goalOptions')}
                className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-xl bg-fill-2 p-1"
              >
                {GOAL_LAUNCH_MODES.map(itemMode => (
                  <label key={itemMode} className="relative">
                    <input
                      type="radio"
                      name={optionsId}
                      value={itemMode}
                      checked={mode === itemMode}
                      disabled={submitting}
                      onChange={() => setMode(itemMode)}
                      className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                    />
                    <span className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs font-medium text-ink-2 transition-colors peer-checked:bg-surface-4 peer-checked:text-ink peer-checked:shadow-raise peer-hover:text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-primary peer-disabled:opacity-50">
                      <ModeIcon mode={itemMode} />
                      {t(MODE_LABEL_KEYS[itemMode])}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <input
              type="text"
              data-testid="ketchup-predicate-input"
              value={predicate}
              maxLength={POTETO_PREDICATE_MAX_CHARS}
              disabled={submitting}
              onChange={(event) => setPredicate(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={t('agent.ketchup.predicatePlaceholder')}
              aria-label={t('agent.ketchup.predicatePlaceholder')}
              className="h-7 min-w-0 flex-[1_1_180px] rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 placeholder:text-ink-3 transition focus:border-primary/60 focus:text-ink focus:outline-none sm:max-w-[260px]"
            />
          </div>
        </div>
        {empty && (
          <div className="launch-context">
            <button type="button" onClick={() => useUI.getState().setButlerView('kanban')}>
              <FolderKanban size={15} aria-hidden="true" />{t('agent.ketchup.launch.board')}
            </button>
            <button type="button" onClick={() => useUI.getState().setButlerView('guide')}>
              <Laptop size={16} aria-hidden="true" />{t('agent.ketchup.launch.guide')}
            </button>
            <button type="button" onClick={() => useUI.getState().openButlerHarness()}>
              <ShieldCheck size={15} aria-hidden="true" />{t('agent.ketchup.launch.rules')}
            </button>
          </div>
        )}
      </div>
      {empty && (
        <div className="launch-suggestions" style={{ visibility: goal || submitting ? 'hidden' : 'visible' }}>
          {STARTERS.map(({ icon: Icon, label, prompt }) => (
            <button
              key={label}
              type="button"
              title={t(prompt)}
              onClick={() => {
                setGoal(t(prompt));
                inputRef.current?.focus();
              }}
            >
              <Icon size={16} aria-hidden="true" />
              {t(label)}
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default KetchupGoalBar;
