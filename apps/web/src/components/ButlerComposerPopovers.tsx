import { Hand, CornerDownLeft, FileCode2, Loader2, Mic, Settings, SlidersHorizontal, Sparkles, Terminal } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useT } from '../i18n';
import { detectComposerTrigger, rankSlashCommands, type ActiveComposerToken, type RankedSlashOption } from '../lib/composerCommands';
import { isTauriRuntime } from '../lib/client';
import { listWorkspaceFiles } from '../platform/desktopCommands';
import { useAgentComposerDrafts } from '../stores/agentComposerDrafts';
import { buildSkillExecutionPrompt, useButlerSkills } from '../stores/butlerSkills';
import { useCodexWorkspace, type CodexFollowUpMode } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { ComposerMenu, type ComposerChoice } from './ButlerConversationCards';
import LocalVoiceControls from './LocalVoiceControls';

interface PickerProps {
  id?: string;
  open: boolean;
  activeIndex: number;
  onHighlight?: (index: number) => void;
}

// Scroll the list itself, never the surrounding transcript or workbench.
function usePickerScroll(open: boolean, activeIndex: number, count: number) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!open || !box || !item) return;
    const bounds = box.getBoundingClientRect();
    const option = item.getBoundingClientRect();
    const top = bounds.top + (box.firstElementChild?.clientHeight ?? 0);
    if (option.bottom > bounds.bottom) box.scrollTop += option.bottom - bounds.bottom;
    else if (option.top < top) box.scrollTop -= top - option.top;
  }, [activeIndex, count, open]);
  return list;
}

export interface ButlerComposerFilePopoverProps extends PickerProps {
  loading: boolean;
  files: string[];
  onSelect: (filePath: string) => void;
}

export function ButlerComposerFilePopover({
  id,
  open,
  loading,
  files,
  activeIndex,
  onHighlight,
  onSelect,
}: ButlerComposerFilePopoverProps) {
  const t = useT();
  const list = usePickerScroll(open, activeIndex, files.length);
  if (!open) return null;

  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-busy={loading}
      aria-label={t('agent.composer.filePickerAria')}
      className="conversation-picker mb-2 max-h-56 overflow-y-auto rounded-xl border border-line bg-surface-3 p-1.5 shadow-card"
    >
      <div className="sticky top-0 flex items-center justify-between bg-surface-3 px-2 py-1 text-xs text-ink-3">
        <span>{t('agent.composer.filePickerHeading')}</span>
        {loading ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" /> : null}
      </div>
      {files.length === 0 && !loading ? (
        <p className="px-2 py-2 text-xs text-ink-3">{t('agent.composer.filePickerEmpty')}</p>
      ) : (
        files.map((filePath, idx) => (
          <button
            key={filePath}
            id={id ? `${id}-${idx}` : undefined}
            title={filePath}
            tabIndex={id ? -1 : undefined}
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            onMouseMove={() => onHighlight?.(idx)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelect(filePath)}
            className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
              idx === activeIndex
                ? 'bg-fill-1 text-ink'
                : 'text-ink-2 hover:bg-fill-hover'
            }`}
          >
            <FileCode2 size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono">{filePath}</span>
            {idx === activeIndex && <CornerDownLeft size={14} aria-hidden="true" className="shrink-0 text-ink-3" />}
          </button>
        ))
      )}
    </div>
  );
}

export interface ButlerComposerSlashPopoverProps extends PickerProps {
  commands: RankedSlashOption[];
  onSelect: (command: RankedSlashOption) => void;
}

export function ButlerComposerSlashPopover({
  id,
  open,
  commands,
  activeIndex,
  onHighlight,
  onSelect,
}: ButlerComposerSlashPopoverProps) {
  const t = useT();
  const list = usePickerScroll(open, activeIndex, commands.length);
  if (!open || commands.length === 0) return null;

  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label={t('agent.composer.slashPickerAria')}
      className="conversation-picker mb-2 max-h-56 overflow-y-auto rounded-xl border border-line bg-surface-3 p-1.5 shadow-card"
    >
      <div className="sticky top-0 flex justify-between bg-surface-3 px-2 py-1 text-xs text-ink-3">
        {t('agent.composer.slashPickerHeading')}
        <kbd aria-hidden="true" className="font-sans text-2xs">↑ ↓　Tab　Esc</kbd>
      </div>
      {commands.map((item, idx) => (
        <button
          key={item.id}
          id={id ? `${id}-${idx}` : undefined}
          title={item.description}
          tabIndex={-1}
          type="button"
          role="option"
          aria-selected={idx === activeIndex}
          onMouseMove={() => onHighlight?.(idx)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(item)}
          className={`flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-xs transition ${
            idx === activeIndex
              ? 'bg-fill-1 text-ink'
              : 'text-ink-2 hover:bg-fill-hover'
          }`}
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            {item.kind === 'skill' ? (
              <Sparkles size={13} className="shrink-0 text-primary" aria-hidden="true" />
            ) : (
              <Terminal size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
            )}
            <span className="max-w-[18em] truncate font-mono font-medium text-ink">/{item.command}</span>
            <span className="truncate text-ink-2">{item.title}</span>
            {item.kind === 'skill' && item.category ? (
              <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
                {item.category}{typeof item.runCount === 'number' && item.runCount > 0 ? ` · ${item.runCount}` : ''}
              </span>
            ) : null}
          </span>
          <span className="ml-auto hidden max-w-[45%] truncate text-xs text-ink-3 sm:inline">{item.description}</span>
          {idx === activeIndex && <CornerDownLeft size={14} aria-hidden="true" className="shrink-0 text-ink-3" />}
        </button>
      ))}
    </div>
  );
}

export function useConversationMenu() {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: Event) => {
      const menu = ref.current;
      if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, []);
  return ref;
}

// Keep nested setting menus navigable without stealing keys from the editor or
// the terminal. Escape dismisses the innermost menu and returns to its trigger.
export function navigateConversationMenu(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement;
  const menu = target.closest<HTMLDetailsElement>('details[open]') ?? target.closest('details');
  if (!menu || !event.currentTarget.contains(menu)) return;
  if (event.key === 'Escape') {
    if (!menu.open) return;
    event.preventDefault();
    event.stopPropagation();
    menu.open = false;
    menu.querySelector('summary')?.focus();
    return;
  }
  if (menu.classList.contains('work-first-composer-voice')) return;
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  if (!menu.open && (target.getAttribute('aria-disabled') === 'true' || !event.key.startsWith('Arrow'))) return;
  event.preventDefault();
  menu.open = true;
  const trigger = menu.querySelector('summary');
  const items = [...menu.querySelectorAll<HTMLElement>('button:enabled, details > summary')]
    .filter(item => item !== trigger && item.getClientRects().length > 0);
  if (!items.length) return;
  const index = items.indexOf(target);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    event.key === 'ArrowDown' ? (index + 1) % items.length :
      index <= 0 ? items.length - 1 : index - 1;
  items[next]?.focus();
}

export function insertComposerTrigger(
  trigger: '@' | '/',
  editor: HTMLTextAreaElement | null,
  input: string,
  setInput: (text: string) => void,
  setComposerToken: (token: ActiveComposerToken | null) => void,
) {
  if (!editor || editor.disabled) return;
  const cursor = editor.selectionEnd ?? input.length;
  const token = detectComposerTrigger(input, cursor);
  if (token?.kind === (trigger === '@' ? 'file' : 'slash')) {
    setComposerToken(token);
    editor.focus();
    return;
  }
  const before = input.slice(0, cursor);
  const separator = trigger === '/' ? (before && !before.endsWith('\n') ? '\n' : '') : (/\S$/.test(before) ? ' ' : '');
  const next = before + separator + trigger + input.slice(cursor);
  const caret = cursor + separator.length + 1;
  setInput(next);
  setComposerToken(detectComposerTrigger(next, caret));
  requestAnimationFrame(() => {
    editor.focus();
    editor.setSelectionRange(caret, caret);
  });
}

export function useComposerPicker(workspaceRoot: string) {
  const t = useT();
  const desktopRuntime = isTauriRuntime();
  const [composerToken, setComposerToken] = useState<ActiveComposerToken | null>(null);
  const [pickerFiles, setPickerFiles] = useState<string[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerIndex, setPickerIndex] = useState(0);

  useEffect(() => {
    if (composerToken?.kind !== 'file' || !desktopRuntime || !workspaceRoot?.trim()) {
      setPickerFiles([]);
      setPickerLoading(false);
      return;
    }
    let cancelled = false;
    setPickerFiles([]);
    setPickerIndex(0);
    setPickerLoading(true);
    void listWorkspaceFiles(workspaceRoot, composerToken.query, 40)
      .then((list) => {
        if (!cancelled) {
          setPickerFiles(list);
          setPickerIndex(0);
        }
      })
      .catch(() => {
        if (!cancelled) setPickerFiles([]);
      })
      .finally(() => {
        if (!cancelled) setPickerLoading(false);
      });
    return () => { cancelled = true; };
  }, [composerToken, desktopRuntime, workspaceRoot]);

  const butlerSkills = useButlerSkills((state) => state.skills);
  const hydrateSkills = useButlerSkills((state) => state.hydrate);
  useEffect(() => {
    void hydrateSkills();
  }, [hydrateSkills]);

  const rankedSlashCommands = useMemo<RankedSlashOption[]>(
    () => (composerToken?.kind === 'slash'
      ? rankSlashCommands(
          composerToken.query,
          t,
          butlerSkills
            .filter((item) => item.enabled)
            .map((item) => ({
              id: item.id,
              slug: item.slug,
              name: item.name,
              description: item.description,
              promptTemplate: buildSkillExecutionPrompt(item),
              category: item.category,
              runCount: item.runCount,
            })),
        )
      : []),
    [butlerSkills, composerToken, t],
  );
  const pickerCount = composerToken?.kind === 'file' ? pickerFiles.length : rankedSlashCommands.length;
  const pickerOpen = composerToken?.kind === 'file' || (composerToken?.kind === 'slash' && pickerCount > 0);

  useEffect(() => {
    if (composerToken?.kind === 'slash') {
      setPickerIndex(0);
    }
  }, [composerToken?.kind, composerToken?.query]);

  return {
    composerToken, setComposerToken, pickerFiles, pickerLoading, pickerIndex, setPickerIndex,
    rankedSlashCommands, pickerCount, pickerOpen,
  };
}

interface ComposerOptionsProps {
  start: boolean;
  composerKey: string;
  canCompose: boolean;
  running: boolean;
  voiceEnabled: boolean;
  modelLabel: string;
  effortLabel: string;
  permissionLabel: string;
  modelChoices: ComposerChoice[];
  effortChoices: ComposerChoice[];
  permissionChoices: ComposerChoice[];
  followUpChoices: ComposerChoice[];
}

export function ButlerComposerOptions({
  start, composerKey, canCompose, running, voiceEnabled,
  modelLabel, effortLabel, permissionLabel, modelChoices, effortChoices, permissionChoices, followUpChoices,
}: ComposerOptionsProps) {
  const t = useT();
  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  const settingsRef = useConversationMenu();
  const messages = useCodexWorkspace((state) => state.messages);
  const selectedModel = useCodexWorkspace((state) => state.selectedModel);
  const selectedEffort = useCodexWorkspace((state) => state.selectedEffort);
  const permissionPreset = useCodexWorkspace((state) => state.permissionPreset);
  const followUpMode = useCodexWorkspace((state) => state.followUpMode);
  const setModel = useCodexWorkspace((state) => state.setModel);
  const setEffort = useCodexWorkspace((state) => state.setEffort);
  const setPermissionPreset = useCodexWorkspace((state) => state.setPermissionPreset);
  const setFollowUpMode = useCodexWorkspace((state) => state.setFollowUpMode);

  return (
    <div
      className="conversation-options" data-start={start || undefined}
      onFocusCapture={(event) => {
        // Pointer and keyboard users should only see one set of choices. Keep
        // voice enabled while the user edits their transcript in the textarea.
        for (const menu of event.currentTarget.querySelectorAll<HTMLDetailsElement>('details[open]')) {
          if (!menu.contains(event.target)) menu.open = false;
        }
      }}
      onClick={(event) => {
        const item = (event.target as HTMLElement).closest('[role^="menuitem"]');
        item?.closest('details')?.querySelector('summary')?.focus();
      }}
    >
      {start && (
        <div className="conversation-permission">
          <Hand size={15} aria-hidden="true" />
          <ComposerMenu ariaLabel={t('butler.conversation.permissionAria')}
            label={permissionLabel} value={permissionPreset} choices={permissionChoices} disabled={!canCompose}
            onChange={(preset) => void setPermissionPreset(preset as 'ask' | 'auto' | 'full').catch((reason) => toast.error(reason))} />
        </div>
      )}
      <ComposerMenu
        ariaLabel={t('butler.conversation.modelAria')}
        label={modelLabel}
        value={selectedModel}
        choices={modelChoices}
        disabled={!canCompose}
        onChange={(model) => void setModel(model).catch((reason) => toast.error(reason))}
        footerAction={{
          label: t('butler.conversation.configureModelAndKey'),
          icon: <Settings size={13} aria-hidden="true" />,
          onClick: () => useUI.getState().setModule('settings'),
        }}
      />
      {start && effortChoices.length > 0 && (
        <ComposerMenu ariaLabel={t('butler.conversation.reasoningAria')}
          label={effortChoices.find(item => item.id === selectedEffort)?.label || effortLabel}
          value={selectedEffort ?? ''} choices={effortChoices} disabled={!canCompose}
          onChange={(effort) => void setEffort(effort || null).catch((reason) => toast.error(reason))} />
      )}
      {!start && <details className="work-first-composer-settings" ref={settingsRef}>
        <summary
          title={t('butler.conversation.chatSettings')}
          aria-label={t('butler.conversation.chatSettings')}
          aria-disabled={!canCompose}
          onClick={(event) => {
            if (!canCompose) event.preventDefault();
          }}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          <span>{t('butler.conversation.chatSettings')}</span>
        </summary>
        <div className="work-first-composer-settings-content">
          {effortChoices.length > 0 ? (
            <div className="conversation-setting">
              <span>{t('butler.conversation.reasoningAria')}</span>
              <ComposerMenu
                ariaLabel={t('butler.conversation.reasoningAria')}
                label={effortLabel}
                value={selectedEffort ?? ''}
                choices={effortChoices}
                disabled={!canCompose}
                onChange={(effort) => void setEffort(effort || null).catch((reason) => toast.error(reason))}
              />
            </div>
          ) : null}
          <div className="conversation-setting">
            <span>{t('butler.conversation.permissionAria')}</span>
            <ComposerMenu
              ariaLabel={t('butler.conversation.permissionAria')}
              label={permissionLabel}
              value={permissionPreset}
              choices={permissionChoices}
              disabled={!canCompose}
              onChange={(preset) => void setPermissionPreset(preset as 'ask' | 'auto' | 'full').catch((reason) => toast.error(reason))}
            />
          </div>
        </div>
      </details>}
      <details
        className="work-first-composer-voice"
        onToggle={(event) => {
          if (!canCompose) {
            event.currentTarget.open = false;
            return;
          }
          setVoicePanelOpen(event.currentTarget.open);
        }}
      >
        <summary
          title={t('butler.conversation.voice')}
          aria-label={t('butler.conversation.voice')}
          aria-disabled={!canCompose}
          onClick={(event) => {
            if (!canCompose) event.preventDefault();
          }}
        >
          <Mic size={16} aria-hidden="true" />
        </summary>
        <div>
          {voicePanelOpen && <LocalVoiceControls
            targetKey={composerKey}
            disabled={!canCompose || !voiceEnabled}
            replyText={[...messages].reverse().find((message) => message.role === 'assistant' && !message.pending)?.text ?? ''}
            onTranscript={(text) => {
              const current = useAgentComposerDrafts.getState().drafts[composerKey]?.text ?? '';
              useAgentComposerDrafts.getState().edit(composerKey, { text: [current, text].filter(Boolean).join('\n') });
            }}
          />}
        </div>
      </details>
      {running ? (
        <ComposerMenu
          ariaLabel={t('butler.conversation.followUpModeAria')}
          label={t(followUpMode === 'steer' ? 'butler.conversation.followUp.steerLabel' : 'butler.conversation.followUp.queueLabel')}
          value={followUpMode}
          choices={followUpChoices}
          onChange={(mode) => setFollowUpMode(mode as CodexFollowUpMode)}
        />
      ) : null}
    </div>
  );
}
