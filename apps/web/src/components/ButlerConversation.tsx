import {
  ArrowDown,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  AtSign,
  BookmarkPlus,
  Bot,
  Brain,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  GitCompare,
  ListTree,
  ListChecks,
  Loader2,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Slash,
  Square,
  SquareKanban,
  Terminal,
  X,
} from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { openCodexNewThread } from '../agent/codexTransfer';
import { useI18n, useT, type MessageKey, type TranslateFn } from '../i18n';
import {
  codexArtifactFromLink,
  codexArtifactsFromMarkdown,
  type CodexArtifact,
} from '../lib/codexArtifacts';
import { isTauriRuntime } from '../lib/client';
import { PI_CONFIGURED_STORAGE_KEY } from '../lib/runtimeMode';
import { openDesktopDialog } from '../platform/desktopDialog';
import { revealDesktopPath } from '../platform/desktopOpener';
import { renderMarkdownDoc, StableStreamingMarkdown, type MarkdownLinkRenderer } from '../lib/markdown';
import { createGitCheckpoint, diffWorkspaceGit } from '../platform/desktopCommands';
import { useStickToBottom } from '../lib/stickToBottom';
import { resolvePortalWorkContext } from '../lib/workContext';
import { buildMultiCardDelegationPrompt } from '../lib/workDelegationPrompt';
import { useCodexStreamingView } from '../lib/useCodexStreamingText';
import { appendCodexImages, type CodexImageInput } from '../lib/codexImages';
import {
  applyComposerReplacement,
  detectComposerTrigger,
  type RankedSlashOption,
} from '../lib/composerCommands';
import { useAgentComposerDraft, useAgentComposerDrafts, type AgentComposerRequest } from '../stores/agentComposerDrafts';
import {
  useCodexWorkspace,
  type CodexFollowUpMode,
  type CodexWorkspaceMessage,
} from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkPanelView } from '../stores/workPanelView';
import ShareToRoomButton from './ShareToRoomButton';
import PullAiToChatButton from './PullAiToChatButton';
import {
  formatChatMessagesForButlerPrompt,
  hasChatToButlerDrag,
  readChatToButlerDrag,
} from '../lib/butlerChatBridge';
import { useWorkLedger } from '../stores/workLedger';
import { useButlerSkills } from '../stores/butlerSkills';
import { useAuth } from '../stores/auth';
import { useBotProfiles } from '../stores/botProfiles';
import { ChiefSpeaker, useThreadChief } from './useChiefIdentity';
import PartnerAvatar from './PartnerAvatar';
import { useButlerCognition } from '../stores/butlerCognition';
import { resolveButlerAccountScope, useButlerMemory, type ButlerMemoryEntry } from '../stores/butlerMemory';
import { readPartnerShelf, usePartnerShelf } from '../stores/partners';
import { canUsePreferences } from '../agent/partnerPrompt';
import { createWorkAccountGuard } from '../agent/workAccountGuard';
import KetchupConversationBanner from './KetchupConversationBanner';
import { BotAssistantMessageBody, BotCardReplyContext } from './BotStructuredMessageCards';
import { extractStructuredCardsFromMessage } from '../lib/botStructuredCards';
import { parseDelegationEvent, type ParsedDelegationEvent } from '../agent/chiefOfStaff';
import {
  extractMemoryCandidates,
  parseRecalledMemoryBlock,
  recallForPrompt,
  type MemoryCandidate,
} from '../agent/memoryAutoRecall';
import { ButlerComposerContext, ComposerInsert, conversationProject } from './ButlerComposerContext';
import ButlerConversationHistory from './ButlerConversationHistory';
import {
  Activity,
  ApprovalCard,
  DelegationTreeCard,
  InputCard,
  type ComposerChoice,
} from './ButlerConversationCards';
import { ButlerMemoryNotices } from './ButlerConversationNotices';
import ButlerWorkPortalDock, { type PortalTab } from './ButlerWorkPortalDock';
import { CodexArtifactLink } from './CodexArtifactPanel';
import WorkDiffDrawer from './WorkDiffDrawer';
import ButlerTerminalDrawer, {
  type ButlerTerminalHandoffState,
  type PtyCommandSpec,
} from './ButlerTerminalDrawer';
import ButlerSplitStage from './ButlerSplitStage';
import { findLeafByPaneKind, type PaneKind } from '../lib/splitLayout';
import { useSplitWorkbench } from '../stores/splitWorkbench';
import { ExternalContinuationBanner, ExternalOpenMenu } from './ExternalContinuationBar';
import {
  ButlerComposerFilePopover, ButlerComposerSlashPopover, ButlerComposerOptions,
  insertComposerTrigger, navigateConversationMenu, useComposerPicker, useConversationMenu,
} from './ButlerComposerPopovers';
import PiQuickOnboardingCard from './PiQuickOnboardingCard';
import AgentComposerFeedback from './AgentComposerFeedback';
import CodexImagePicker, {
  CodexGeneratedImages,
  CodexImageAttachments,
  CodexImagePreviews,
  pasteCodexImages,
} from './CodexImagePicker';

function ConversationMessage({
  entry, renderLink, progressive = false, streaming = false,
}: {
  entry: CodexWorkspaceMessage; renderLink: MarkdownLinkRenderer; progressive?: boolean; streaming?: boolean;
}) {
  const t = useT();
  const workspaceRoot = useCodexWorkspace((state) => state.workspaceRoot);
  const selectedModel = useCodexWorkspace((state) => state.selectedModel);
  const isAssistant = entry.role === 'assistant';
  const chief = useContext(ChiefSpeaker);
  const [skillSaveOpen, setSkillSaveOpen] = useState(false);
  const [skillNameDraft, setSkillNameDraft] = useState('');
  const [savingSkill, setSavingSkill] = useState(false);
  const [copiedReply, setCopiedReply] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const copyReply = async () => {
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopiedReply(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedReply(false), 1500);
    } catch {
      toast.error(t('chat.common.copyFailed'));
    }
  };

  const parsedUser = useMemo(() => {
    if (isAssistant || !entry.text) {
      return { cleanText: entry.text, recalledCount: 0, recalledLines: [] as string[], isPlanMode: false };
    }
    const recall = parseRecalledMemoryBlock(entry.text);
    const planPrefix = t('agent.composer.planModePrefix');
    let display = recall.cleanText;
    let isPlanMode = false;
    if (planPrefix && display.startsWith(planPrefix)) {
      isPlanMode = true;
      display = display.slice(planPrefix.length).replace(/^\s+/, '');
    }
    return {
      cleanText: display || entry.text,
      recalledCount: recall.recalledCount,
      recalledLines: recall.recalledLines,
      isPlanMode,
    };
  }, [entry.text, isAssistant, t]);

  const handleSaveAsSkill = async () => {
    const cleanName = skillNameDraft.trim();
    if (!cleanName || !entry.text.trim()) return;
    setSavingSkill(true);
    try {
      await useButlerSkills.getState().upsertSkill({
        name: cleanName,
        description: cleanName,
        category: 'general',
        instructionsMd: entry.text.trim(),
        workspaceRoot: workspaceRoot?.trim() || null,
      });
      setSkillSaveOpen(false);
      setSkillNameDraft('');
      toast.success(t('butler.skills.savedFromMessageToast', { name: cleanName }));
    } catch (error) {
      toast.error(error, t('butler.skills.saveFailed'));
    } finally {
      setSavingSkill(false);
    }
  };

  const extractedCards = useMemo(
    () => (isAssistant && !streaming && !entry.pending && entry.text.includes('```') ? extractStructuredCardsFromMessage(entry.text) : null),
    [entry.pending, entry.text, isAssistant, streaming],
  );
  const hasStructuredCards = Boolean(extractedCards && (extractedCards.cards.length > 0 || extractedCards.rejectedSecretCount > 0));
  const hasUserMeta = !isAssistant && (parsedUser.isPlanMode || parsedUser.recalledCount > 0);
  const modelTag = selectedModel
    ? selectedModel.replace(/^(deepseek|anthropic|openai|google|ollama)\//i, '')
    : '';

  return (
    <article data-speaker={entry.role} className={`codex-native-message${streaming ? ' is-streaming' : ''}`}>
      <div
        className={
          isAssistant || hasUserMeta
            ? 'codex-native-speaker flex flex-wrap items-center gap-2 mb-1.5 text-xs font-medium text-ink-2'
            : 'sr-only'
        }
      >
        {isAssistant ? (
          <>
            {chief ? <PartnerAvatar {...chief} size={22} /> : <span className="flex h-5 w-5 items-center justify-center rounded-md border border-line-strong bg-surface-4 text-ink shadow-raise">
              <Bot size={12} aria-hidden="true" />
            </span>}
            <span className="font-semibold text-ink">{chief?.name ?? 'Pi'}</span>
            {modelTag ? (
              <span className="font-mono text-xs font-normal text-ink-3">{modelTag}</span>
            ) : null}
          </>
        ) : (
          <>
            <span className="sr-only">{t('butler.speaker.you')}</span>
            {parsedUser.isPlanMode ? (
              <span className="rounded-full bg-primary/15 px-2 py-0.5 text-2xs font-medium text-primary">
                {t('agent.composer.planModeActiveBadge')}
              </span>
            ) : null}
            {parsedUser.recalledCount > 0 ? (
              <span
                title={parsedUser.recalledLines.join('\n')}
                className="inline-flex items-center gap-1 rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-3"
              >
                <Brain size={10} aria-hidden="true" />
                {t('butler.memoryRecall.userMessageBadge', { count: parsedUser.recalledCount })}
              </span>
            ) : null}
          </>
        )}
      </div>
      <div className="butler-conversation-markdown">
        {entry.text
          ? isAssistant
            ? !hasStructuredCards
              ? progressive
                ? <StableStreamingMarkdown text={entry.text} renderLink={renderLink} />
                : renderMarkdownDoc(entry.text, undefined, renderLink)
              : <BotAssistantMessageBody text={entry.text} streaming={false} extracted={extractedCards} renderProse={(prose) => renderMarkdownDoc(prose, undefined, renderLink)} />
            : parsedUser.cleanText
          : null}
        <CodexImageAttachments attachments={entry.attachments} />
        <CodexGeneratedImages images={entry.generatedImages} />
      </div>
      {isAssistant && !streaming && entry.text.trim() ? (
        <div className="codex-native-message-actions mt-2.5 flex flex-wrap items-center gap-1">
          {!skillSaveOpen ? (
            <>
              <button
                type="button"
                onClick={() => void copyReply()}
                aria-live="polite"
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
              >
                {copiedReply ? <Check size={14} className="text-success" /> : <Copy size={14} />}
                <span>{t(copiedReply ? 'common.copied' : 'common.copy')}</span>
              </button>
              <ShareToRoomButton
                compact
                payload={{
                  kind: 'reply',
                  messageId: entry.id,
                  text: entry.text,
                  workspaceRoot: workspaceRoot?.trim() || undefined,
                }}
              />
              <PullAiToChatButton
                compact
                source="butler"
                agentKind="pi_butler"
                agentId="pi_butler"
                agentName={t('chat.aiParticipant.piButlerName')}
                threadId={useCodexWorkspace.getState().activeThreadId ?? undefined}
                workspaceRoot={workspaceRoot?.trim() || undefined}
                summary={entry.text.slice(0, 240)}
              />
              <button
                type="button"
                onClick={() => {
                  setSkillNameDraft('');
                  setSkillSaveOpen(true);
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
              >
                <BookmarkPlus size={14} />
                <span>{t('butler.skills.saveFromMessage')}</span>
              </button>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-3 p-1.5 text-xs">
              <input
                type="text"
                autoFocus
                value={skillNameDraft}
                onChange={(e) => setSkillNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === 'Enter' && !savingSkill) {
                    e.preventDefault();
                    void handleSaveAsSkill();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setSkillSaveOpen(false);
                  }
                }}
                placeholder={t('butler.skills.saveFromMessagePlaceholder')}
                className="h-6 w-44 rounded border border-line bg-surface-2 px-2 text-xs text-ink outline-none focus:border-primary"
              />
              <button
                type="button"
                disabled={savingSkill || !skillNameDraft.trim()}
                onClick={() => void handleSaveAsSkill()}
                className="inline-flex h-6 items-center gap-1 rounded bg-primary px-2 text-xs font-medium text-white disabled:opacity-50"
              >
                <Check size={11} />
                <span>{t('common.save')}</span>
              </button>
              <button
                type="button"
                onClick={() => setSkillSaveOpen(false)}
                className="h-6 rounded px-1.5 text-xs text-ink-3 hover:text-ink"
              >
                {t('common.cancel')}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </article>
  );
}

interface ComposerChoiceDescriptor {
  id: string;
  labelKey: MessageKey;
  descriptionKey: MessageKey;
}

const PERMISSION_CHOICE_DESCRIPTORS: readonly ComposerChoiceDescriptor[] = [
  { id: 'ask', labelKey: 'butler.conversation.permission.askLabel', descriptionKey: 'butler.conversation.permission.askDesc' },
  { id: 'auto', labelKey: 'butler.conversation.permission.autoLabel', descriptionKey: 'butler.conversation.permission.autoDesc' },
  { id: 'full', labelKey: 'butler.conversation.permission.fullLabel', descriptionKey: 'butler.conversation.permission.fullDesc' },
];

const FOLLOW_UP_CHOICE_DESCRIPTORS: readonly ComposerChoiceDescriptor[] = [
  { id: 'steer', labelKey: 'butler.conversation.followUp.steerLabel', descriptionKey: 'butler.conversation.followUp.steerDesc' },
  { id: 'queue', labelKey: 'butler.conversation.followUp.queueLabel', descriptionKey: 'butler.conversation.followUp.queueDesc' },
];

const EFFORT_LABEL_KEYS: Record<string, MessageKey> = {
  low: 'butler.conversation.effort.low',
  medium: 'butler.conversation.effort.medium',
  high: 'butler.conversation.effort.high',
  xhigh: 'butler.conversation.effort.xhigh',
  minimal: 'butler.conversation.effort.minimal',
  ultra: 'butler.conversation.effort.ultra',
  none: 'butler.conversation.effort.off',
  off: 'butler.conversation.effort.off',
};

function effortLabel(effort: string, t: TranslateFn): string {
  const key = EFFORT_LABEL_KEYS[effort.toLowerCase()];
  return key ? t(key) : effort;
}

const MODERN_MODEL_SPECS: Record<string, { name: string; tagKey?: MessageKey }> = {
  'deepseek-v4-flash': { name: 'DeepSeek V4 Flash' },
  'deepseek/deepseek-v4-flash': { name: 'DeepSeek V4 Flash' },
  'deepseek-v4-pro': { name: 'DeepSeek V4 Pro', tagKey: 'butler.conversation.modelTag.reasoning' },
  'deepseek/deepseek-v4-pro': { name: 'DeepSeek V4 Pro', tagKey: 'butler.conversation.modelTag.reasoning' },
  'deepseek-reasoner': { name: 'DeepSeek R1', tagKey: 'butler.conversation.modelTag.deepReasoning' },
  'deepseek/deepseek-reasoner': { name: 'DeepSeek R1', tagKey: 'butler.conversation.modelTag.deepReasoning' },
  'deepseek-r1': { name: 'DeepSeek R1', tagKey: 'butler.conversation.modelTag.deepReasoning' },
  'deepseek-chat': { name: 'DeepSeek V3' },
  'deepseek/deepseek-chat': { name: 'DeepSeek V3' },
  'claude-sonnet-5.5': { name: 'Claude Sonnet 5.5' },
  'anthropic/claude-sonnet-5.5': { name: 'Claude Sonnet 5.5' },
  'claude-opus-5.5': { name: 'Claude Opus 5.5' },
  'anthropic/claude-opus-5.5': { name: 'Claude Opus 5.5' },
  'claude-haiku-5.5': { name: 'Claude Haiku 5.5' },
  'anthropic/claude-haiku-5.5': { name: 'Claude Haiku 5.5' },
  'claude-3-7-sonnet-20250219': { name: 'Claude 3.7 Sonnet' },
  'anthropic/claude-3-7-sonnet-20250219': { name: 'Claude 3.7 Sonnet' },
  'claude-3-5-sonnet-20241022': { name: 'Claude 3.5 Sonnet' },
  'gpt-6.1-sol': { name: 'GPT-6.1 Sol', tagKey: 'butler.conversation.modelTag.engineeringCode' },
  'openai/gpt-6.1-sol': { name: 'GPT-6.1 Sol', tagKey: 'butler.conversation.modelTag.engineeringCode' },
  'gpt-6-astra': { name: 'GPT-6 Astra', tagKey: 'butler.conversation.modelTag.multiAgent' },
  'openai/gpt-6-astra': { name: 'GPT-6 Astra', tagKey: 'butler.conversation.modelTag.multiAgent' },
  'gpt-6-luna': { name: 'GPT-6 Luna', tagKey: 'butler.conversation.modelTag.fast' },
  'openai/gpt-6-luna': { name: 'GPT-6 Luna', tagKey: 'butler.conversation.modelTag.fast' },
  'o3-mini': { name: 'o3-mini', tagKey: 'butler.conversation.modelTag.fastReasoning' },
  'openai/o3-mini': { name: 'o3-mini', tagKey: 'butler.conversation.modelTag.fastReasoning' },
  'gemini-4-argon': { name: 'Gemini 4 Argon' },
  'google/gemini-4-argon': { name: 'Gemini 4 Argon' },
  'gemini-3.8-flash': { name: 'Gemini 3.8 Flash' },
  'google/gemini-3.8-flash': { name: 'Gemini 3.8 Flash' },
  'gemini-2.5-pro': { name: 'Gemini 2.5 Pro' },
  'google/gemini-2.5-pro': { name: 'Gemini 2.5 Pro' },
  'qwen3-coder': { name: 'Qwen 3 Coder', tagKey: 'butler.conversation.modelTag.localCoding' },
  'ollama/qwen3-coder': { name: 'Qwen 3 Coder', tagKey: 'butler.conversation.modelTag.localCoding' },
  'qwen3:8b': { name: 'Qwen 3 8B' },
  'qwen3.8-27b': { name: 'Qwen 3.8 27B' },
  'deepseek-r1:8b': { name: 'DeepSeek R1 8B' },
};

function formatModelLabel(id: string, t: TranslateFn, defaultName?: string): string {
  const stripped = id.replace(/^(deepseek|anthropic|openai|google|ollama)\//i, '');
  const spec = MODERN_MODEL_SPECS[id] ?? MODERN_MODEL_SPECS[stripped];
  if (spec) return spec.tagKey ? `${spec.name} (${t(spec.tagKey)})` : spec.name;
  if (defaultName && defaultName !== id) return defaultName;
  return stripped;
}

export default function ButlerConversation({ embedded = false, floating = false, workBrief }: { embedded?: boolean; floating?: boolean; workBrief?: React.ReactNode }) {
  const { t, tp } = useI18n();
  const workspaceRoot = useCodexWorkspace((state) => state.workspaceRoot);
  const scope = useCodexWorkspace((state) => state.scope);
  const aiRuntimeProvider = useUI((state) => state.aiRuntimeProvider);
  const isPi = aiRuntimeProvider === 'pi';
  const engineName = 'Pi';
  const defaultWorkspaceRoot = useCodexWorkspace((state) => state.defaultWorkspaceRoot);
  const butlerWorkspaceRoot = useCodexWorkspace((state) => state.butlerWorkspaceRoot);
  const status = useCodexWorkspace((state) => state.status);
  const error = useCodexWorkspace((state) => state.error);
  const threads = useCodexWorkspace((state) => state.threads);
  const activeThreadId = useCodexWorkspace((state) => state.activeThreadId);
  const messages = useCodexWorkspace((state) => state.messages);
  const { streamingText, events } = useCodexStreamingView();
  const requests = useCodexWorkspace((state) => state.pendingRequests);
  const queuedMessages = useCodexWorkspace((state) => state.queuedMessages);
  const composerDraft = useCodexWorkspace((state) => state.composerDraft);
  const composerWorkRefs = useWorkPanelView((state) => state.composerWorkRefs);
  const removeComposerWorkRef = useWorkPanelView((state) => state.removeComposerWorkRef);
  const clearComposerWorkRefs = useWorkPanelView((state) => state.clearComposerWorkRefs);
  const models = useCodexWorkspace((state) => state.models);
  const selectedModel = useCodexWorkspace((state) => state.selectedModel);
  const selectedEffort = useCodexWorkspace((state) => state.selectedEffort);
  const permissionPreset = useCodexWorkspace((state) => state.permissionPreset);
  const followUpMode = useCodexWorkspace((state) => state.followUpMode);
  const setWorkspaceRoot = useCodexWorkspace((state) => state.setWorkspaceRoot);
  const connect = useCodexWorkspace((state) => state.connect);
  const reconnectRuntime = useCodexWorkspace((state) => state.reconnectRuntime);
  const refreshFromCodex = useCodexWorkspace((state) => state.refreshFromCodex);
  const handoffToCodex = useCodexWorkspace((state) => state.handoffToCodex);
  const send = useCodexWorkspace((state) => state.send);
  const interrupt = useCodexWorkspace((state) => state.interrupt);
  const clearComposerDraft = useCodexWorkspace((state) => state.clearComposerDraft);
  const composerTarget = { kind: 'butler' as const, scope, workspaceRoot, recipientId: activeThreadId ?? null };
  const { key: composerKey, draft } = useAgentComposerDraft(composerTarget);
  const input = draft.text;
  const images = draft.images;
  const imageReadKeysRef = useRef(new Set<string>());
  const [imageReadKeys, setImageReadKeys] = useState(new Set<string>());
  const readingImages = imageReadKeys.has(composerKey);
  const setReadingImages = (reading: boolean) => {
    if (reading) imageReadKeysRef.current.add(composerKey);
    else imageReadKeysRef.current.delete(composerKey);
    setImageReadKeys(new Set(imageReadKeysRef.current));
  };
  const setInput = useCallback((text: string) => useAgentComposerDrafts.getState().edit(composerKey, { text }), [composerKey]);
  const setImages = useCallback((nextImages: CodexImageInput[]) => useAgentComposerDrafts.getState().edit(composerKey, { images: nextImages }), [composerKey]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedArtifact, setSelectedArtifact] = useState<CodexArtifact | null>(null);
  const [artifactThreadId, setArtifactThreadId] = useState<string | null>(null);
  const [portalOpen, setPortalOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [ptyCommandSpec, setPtyCommandSpec] = useState<PtyCommandSpec | null>(null);
  const splitDockMode = useSplitWorkbench((state) => state.activeDockMode);
  const setSplitDockMode = useSplitWorkbench((state) => state.setActiveDockMode);
  const terminalHandoffRef = useRef<ButlerTerminalHandoffState | null>(null);
  const [externalWriterLocked, setExternalWriterLocked] = useState(false);
  const [planMode, setPlanMode] = useState(false);
  const memoryPaused = useButlerMemory((state) => state.memoryPaused);
  const botAccountScope = useAuth(() => resolveButlerAccountScope());
  const activeBotId = useBotProfiles((state) => state.activeBotId);
  const chief = useThreadChief(botAccountScope, activeThreadId);
  const isChief = chief !== null;
  const [recalledMemories, setRecalledMemories] = useState<ButlerMemoryEntry[]>([]);
  const [recalledExpanded, setRecalledExpanded] = useState(false);
  const [memoryCandidate, setMemoryCandidate] = useState<MemoryCandidate | null>(null);
  const { selected: partnerId } = usePartnerShelf(botAccountScope);
  const {
    composerToken, setComposerToken, pickerFiles, pickerLoading, pickerIndex, setPickerIndex,
    rankedSlashCommands, pickerCount, pickerOpen,
  } = useComposerPicker(workspaceRoot);
  const pickerId = useId();
  const [isDropTarget, setDropTarget] = useState(false);
  const [diffSummary, setDiffSummary] = useState<{ workspace: string; branch: string | null; additions: number; deletions: number; files: number } | null>(null);
  const [portalTab, setPortalTab] = useState<PortalTab>('workcard');
  const setButlerView = useUI((state) => state.setButlerView);
  const butlerSidebarCollapsed = useUI((state) => state.butlerSidebarCollapsed);
  const toggleButlerSidebarCollapsed = useUI((state) => state.toggleButlerSidebarCollapsed);
  const ledgerCards = useWorkLedger((state) => state.cards);
  const ledgerSessions = useWorkLedger((state) => state.sessions);
  const ledgerLinks = useWorkLedger((state) => state.links);

  const linkedCard = useMemo(() => {
    return resolvePortalWorkContext({
      cards: ledgerCards, sessions: ledgerSessions, acpSessions: [], activeThreadId,
      activeWorkspaceRoot: workspaceRoot, currentRuntime: 'pi', selectedCardId: null,
    }).card;
  }, [activeThreadId, ledgerSessions, ledgerCards, workspaceRoot]);

  const linkedBranch = useMemo(() => {
    if (!linkedCard) return null;
    return ledgerLinks.find((l) => l.todoId === linkedCard.id && l.kind === 'git_branch')?.externalId ?? null;
  }, [linkedCard, ledgerLinks]);
  const [refreshingFromCodex, setRefreshingFromCodex] = useState(false);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const historyPanelRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const moreMenuRef = useConversationMenu();
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const [showJump, setShowJump] = useState(false);
  const autoOpenedArtifactMessageRef = useRef<string>();
  const activeThread = threads.find((thread) => thread.id === activeThreadId);
  const activeModel = models.find((model) =>
    model.model === selectedModel
    || model.id === selectedModel
    || (selectedModel && model.model.endsWith(`/${selectedModel}`))
    || (selectedModel && selectedModel.endsWith(`/${model.model}`))
  );
  const running = status === 'running' || status === 'waiting-input';
  const latestActivity = events.at(-1);
  const completedMessage = !running && messages.at(-1)?.role === 'assistant'
    ? messages.at(-1)
    : undefined;
  const visibleMessages = completedMessage ? messages.slice(0, -1) : messages;
  const activeAssistantMessage: CodexWorkspaceMessage | undefined = streamingText
    ? { id: 'active-assistant', role: 'assistant', text: streamingText, pending: true }
    : completedMessage;
  const activityStatus = running
    ? t('butler.conversation.status.working')
    : status === 'interrupted' || error === 'Pi 本轮已中断' || error === 'Codex 本轮已中断' || error === t('butler.conversation.interruptedTitle')
      ? t('butler.conversation.status.interrupted')
      : events.some((event) => event.status === 'failed')
        ? t('butler.conversation.status.incomplete')
        : t('butler.conversation.status.completed');
  const desktopRuntime = isTauriRuntime();
  const splitWorkspaceKey = workspaceRoot?.trim() || '__default__';
  const splitTerminalDocked = terminalOpen && Boolean(workspaceRoot) && desktopRuntime && splitDockMode === 'split';
  const splitDiffDocked = diffOpen && Boolean(workspaceRoot) && splitDockMode === 'split';
  const splitStageActive = splitTerminalDocked || splitDiffDocked;
  const primeTerminalHandoff = useCallback(() => {
    if (!terminalOpen) return;
    terminalHandoffRef.current = { tabs: [], activeTabId: null, handledCommandId: ptyCommandSpec?.id ?? null };
  }, [ptyCommandSpec?.id, terminalOpen]);
  const closeSplitKind = useCallback((kind: 'terminal' | 'diff') => {
    const leaf = findLeafByPaneKind(useSplitWorkbench.getState().getLayout(splitWorkspaceKey), kind);
    const existing = leaf?.tabs.find((tab) => tab.kind === kind);
    if (existing) useSplitWorkbench.getState().closePane(splitWorkspaceKey, existing.id);
  }, [splitWorkspaceKey]);
  const toggleSplitDock = useCallback((pane: 'terminal' | 'diff', nextMode: 'overlay' | 'split') => {
    primeTerminalHandoff();
    if (nextMode === 'overlay') {
      setSplitDockMode('overlay');
      return;
    }
    const store = useSplitWorkbench.getState();
    const terminalTab = { id: 'tab-terminal', kind: 'terminal' as const, title: t('agent.splitWorkbench.pane.terminal'), closable: true };
    const diffTab = { id: 'diff', kind: 'diff' as const, title: t('agent.splitWorkbench.pane.diff'), closable: true };
    if (pane === 'diff') {
      if (terminalOpen && desktopRuntime) store.dockPane(splitWorkspaceKey, terminalTab);
      store.dockPane(splitWorkspaceKey, diffTab);
      if (!terminalOpen || !desktopRuntime) closeSplitKind('terminal');
    } else {
      if (diffOpen) store.dockPane(splitWorkspaceKey, diffTab);
      store.dockPane(splitWorkspaceKey, terminalTab);
      if (!diffOpen) closeSplitKind('diff');
    }
  }, [closeSplitKind, desktopRuntime, diffOpen, primeTerminalHandoff, setSplitDockMode, splitWorkspaceKey, t, terminalOpen]);
  const closeTerminalPane = useCallback(() => {
    terminalHandoffRef.current = null;
    setTerminalOpen(false);
    closeSplitKind('terminal');
  }, [closeSplitKind]);
  const closeDiffPane = useCallback(() => {
    setDiffOpen(false);
    closeSplitKind('diff');
  }, [closeSplitKind]);
  const handleCloseSplitTab = useCallback((tabId: string, kind: PaneKind) => {
    useSplitWorkbench.getState().closePane(splitWorkspaceKey, tabId);
    if (kind === 'terminal') {
      terminalHandoffRef.current = null;
      setTerminalOpen(false);
    } else if (kind === 'diff') {
      setDiffOpen(false);
    }
  }, [splitWorkspaceKey]);
  useEffect(() => {
    if (!splitStageActive) return;
    const store = useSplitWorkbench.getState();
    if (splitTerminalDocked && !findLeafByPaneKind(store.getLayout(splitWorkspaceKey), 'terminal')) {
      store.dockPane(splitWorkspaceKey, { id: 'tab-terminal', kind: 'terminal', title: t('agent.splitWorkbench.pane.terminal'), closable: true });
    }
    if (splitDiffDocked && !findLeafByPaneKind(useSplitWorkbench.getState().getLayout(splitWorkspaceKey), 'diff')) {
      store.dockPane(splitWorkspaceKey, { id: 'diff', kind: 'diff', title: t('agent.splitWorkbench.pane.diff'), closable: true });
    }
    if (!splitTerminalDocked) closeSplitKind('terminal');
    if (!splitDiffDocked) closeSplitKind('diff');
  }, [closeSplitKind, splitDiffDocked, splitStageActive, splitTerminalDocked, splitWorkspaceKey, t]);
  let hasSavedPiConfig = false;
  try { hasSavedPiConfig = localStorage.getItem(PI_CONFIGURED_STORAGE_KEY) === '1'; } catch { /* Storage may be unavailable. */ }
  const canCompose = desktopRuntime
    && Boolean(workspaceRoot)
    && !externalWriterLocked
    && !['idle', 'connecting', 'interrupted', 'external', 'unavailable'].includes(status);
  const showWelcome = desktopRuntime && Boolean(workspaceRoot) && !running && messages.length === 0
    && !['idle', 'connecting', 'unavailable', 'external', 'interrupted'].includes(status);
  const centerComposer = (showWelcome || !desktopRuntime) && !terminalOpen;
  const refreshLabel = status === 'external' ? t('butler.conversation.continueInRocketX') : t('butler.conversation.syncSession');
  const composerPlaceholder = status === 'external'
    ? t('butler.conversation.placeholderExternal')
    : running
      ? t(followUpMode === 'steer' ? 'butler.conversation.placeholderSteer' : 'butler.conversation.placeholderQueue')
      : activeThreadId ? t('butler.conversation.placeholderFollowUp') : t('butler.conversation.startPrompt');
  const title = activeThread?.name?.trim() || activeThread?.preview.trim() || t('butler.conversation.newChat');
  const modelChoices = useMemo<ComposerChoice[]>(() => models.map((model) => ({
    id: model.model,
    label: formatModelLabel(model.model, t, model.displayName),
    description: model.description,
  })), [models, t]);
  const effortChoices = useMemo<ComposerChoice[]>(() => (
    activeModel?.supportedReasoningEfforts.map((effort) => ({
      id: effort.reasoningEffort,
      label: effortLabel(effort.reasoningEffort, t),
      description: effort.description,
    })) ?? []
  ), [activeModel, t]);
  const permissionChoices = useMemo<ComposerChoice[]>(() => PERMISSION_CHOICE_DESCRIPTORS.map((choice) => ({
    id: choice.id,
    label: t(choice.labelKey),
    description: t(choice.descriptionKey),
  })), [t]);
  const followUpChoices = useMemo<ComposerChoice[]>(() => FOLLOW_UP_CHOICE_DESCRIPTORS.map((choice) => ({
    id: choice.id,
    label: t(choice.labelKey),
    description: t(choice.descriptionKey),
  })), [t]);
  const permissionLabel = permissionChoices.find((choice) => choice.id === permissionPreset)?.label ?? t('butler.conversation.permissionFallback');

  const renderArtifactLink = useCallback<MarkdownLinkRenderer>((label, href) => {
    const artifact = codexArtifactFromLink(label, href, workspaceRoot);
    return artifact
      ? <CodexArtifactLink artifact={artifact} label={label} onOpen={(art) => {
          setSelectedArtifact(art);
          setArtifactThreadId(activeThreadId ?? null);
          setPortalTab('artifact');
          setPortalOpen(true);
        }} />
      : undefined;
  }, [activeThreadId, workspaceRoot]);

  useEffect(() => {
    setComposerToken(null);
    setDropTarget(false);
  }, [composerKey, canCompose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && (event.key === 'p' || event.key === 'P')) {
        event.preventDefault();
        setDiffOpen(false);
        setPortalOpen((current) => !current);
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key === 'd' || event.key === 'D') && workspaceRoot) {
        event.preventDefault();
        setPortalOpen(false);
        setDiffOpen((current) => !current);
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key === 'j' || event.key === 'J') && workspaceRoot && desktopRuntime) {
        event.preventDefault();
        setTerminalOpen((current) => !current);
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'n' || event.key === 'N') && workspaceRoot && desktopRuntime) {
        event.preventDefault();
        void openCodexNewThread('', workspaceRoot).catch(() => undefined);
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'w' || event.key === 'W') && workspaceRoot && desktopRuntime) {
        event.preventDefault();
        setPortalOpen(false);
        setDiffOpen(true);
      } else if ((event.ctrlKey || event.metaKey) && (event.key === 'b' || event.key === 'B')) {
        event.preventDefault();
        toggleButlerSidebarCollapsed();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [desktopRuntime, toggleButlerSidebarCollapsed, workspaceRoot]);

  const refreshDiffSummary = useCallback(async () => {
    if (!isTauriRuntime() || !workspaceRoot?.trim()) {
      setDiffSummary(null);
      return;
    }
    try {
      const snap = await diffWorkspaceGit(workspaceRoot, null);
      if (useCodexWorkspace.getState().workspaceRoot !== workspaceRoot) return;
      setDiffSummary({
        workspace: workspaceRoot, branch: snap.branch,
        additions: snap.totalAdditions,
        deletions: snap.totalDeletions,
        files: snap.files.length,
      });
    } catch {
      if (useCodexWorkspace.getState().workspaceRoot === workspaceRoot) setDiffSummary(null);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    if (!running) {
      void refreshDiffSummary();
    }
  }, [refreshDiffSummary, running, activeThreadId]);

  const closeHistory = useCallback((): void => {
    setHistoryOpen(false);
    requestAnimationFrame(() => historyButtonRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!historyOpen) return;
    requestAnimationFrame(() => historyCloseRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeHistory();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = historyPanelRef.current;
      if (!panel) return;
      const focusable = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), summary')]
        .filter((item) => item.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [closeHistory, historyOpen]);

  useEffect(() => {
    if (!composerDraft) return;
    setInput(composerDraft);
    clearComposerDraft();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [clearComposerDraft, composerDraft, setInput]);

  useEffect(() => {
    setSelectedArtifact(null);
    setArtifactThreadId(null);
    autoOpenedArtifactMessageRef.current = undefined;
  }, [activeThreadId, scope, workspaceRoot]);

  useEffect(() => {
    const latest = [...messages].reverse().find((entry) => entry.role === 'assistant' && entry.text);
    if (!latest || autoOpenedArtifactMessageRef.current === latest.id) return;
    autoOpenedArtifactMessageRef.current = latest.id;
    const artifacts = codexArtifactsFromMarkdown(latest.text, workspaceRoot);
    if (artifacts.length > 0) {
      setSelectedArtifact(artifacts.at(-1) ?? null);
      setArtifactThreadId(activeThreadId ?? null);
    }
  }, [activeThreadId, messages, workspaceRoot]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = '0px';
    textarea.style.height = `${Math.min(180, Math.max(24, textarea.scrollHeight))}px`;
  }, [images, input]);

  const { scrollRef, onScroll, stickToBottom } = useStickToBottom([
    messages,
    streamingText,
    events,
    requests,
    queuedMessages,
  ], composerKey);

  // Observe the end of the transcript, so scrolling never updates React state
  // for each pixel and the existing per-thread reading position stays intact.
  const hasTranscript = desktopRuntime && Boolean(workspaceRoot) && (messages.length > 0 || running || status === 'external' || status === 'interrupted');
  useEffect(() => {
    const end = transcriptEndRef.current;
    if (!end || !hasTranscript) {
      setShowJump(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setShowJump(!entry.isIntersecting), {
      root: scrollRef.current, rootMargin: '0px 0px 64px',
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [hasTranscript, scrollRef]);

  const jumpToLatest = () => {
    const transcript = scrollRef.current;
    if (!transcript) return;
    stickToBottom.current = true;
    transcript.scrollTop = transcript.scrollHeight;
    onScroll();
    textareaRef.current?.focus({ preventScroll: true });
  };

  const chooseWorkspace = async (): Promise<void> => {
    if (!isTauriRuntime()) throw new Error(t('butler.conversation.desktopOnlyChooseWorkspace'));
    const before = useCodexWorkspace.getState();
    const path = await openDesktopDialog({ directory: true, multiple: false, title: t('butler.chooseWorkspaceTitle') });
    const now = useCodexWorkspace.getState();
    if (typeof path !== 'string' || before.scope !== now.scope || before.workspaceRoot !== now.workspaceRoot || before.activeThreadId !== now.activeThreadId) return;
    await setWorkspaceRoot(path);
    const next = useCodexWorkspace.getState();
    if (next.scope === before.scope && next.workspaceRoot === path) await connect();
  };

  const privateChat = !linkedCard || linkedCard.state.visibility === 'private';
  useEffect(() => {
    setMemoryCandidate(null);
    setRecalledMemories([]);
    setRecalledExpanded(false);
  }, [botAccountScope, activeBotId, partnerId, composerKey, privateChat, memoryPaused]);

  function sameConversation(threadId: string | null) {
    const current = useCodexWorkspace.getState();
    return current.scope === scope && current.workspaceRoot === workspaceRoot
      && (current.activeThreadId ?? null) === threadId && useBotProfiles.getState().activeBotId === activeBotId
      && readPartnerShelf(botAccountScope).selected === partnerId;
  }

  const dispatchRequest = async (draftRequest: AgentComposerRequest, originalText?: string): Promise<void> => {
    const cleanText = parseRecalledMemoryBlock(draftRequest.text).cleanText;
    const request = privateChat && canUsePreferences(botAccountScope) ? draftRequest : { ...draftRequest, text: cleanText };
    let requestKey = composerKey;
    let recipient = request.target.recipientId;
    const guard = createWorkAccountGuard(botAccountScope);
    let submitted = false;
    stickToBottom.current = true;
    useButlerCognition.getState().recordUserActivity(Date.now(), 'butler');
    try {
      guard.assertCurrent();
      await send(request.text, request.images, request.options.mode, {
        threadId: request.target.recipientId ?? undefined,
        workspaceRoot: request.target.workspaceRoot,
        scope: request.target.scope,
        privateChat,
        onSubmitted: () => { submitted = true; },
        onThreadCreated: (threadId) => {
          recipient = threadId;
          requestKey = useAgentComposerDrafts.getState().bindRecipient(requestKey, request.id, threadId);
        },
      });
      useAgentComposerDrafts.getState().finish(requestKey, request.id);
      if (privateChat && guard.isCurrent() && sameConversation(recipient) && canUsePreferences(botAccountScope)) {
        const candidates = extractMemoryCandidates(
          originalText ?? cleanText,
          '',
          useButlerMemory.getState().memories,
        );
        const saved = partnerId && isChief && readPartnerShelf(botAccountScope).preferences[partnerId];
        setMemoryCandidate(candidates.find(c => !saved || !saved.split('\n').includes(c.content)) ?? null);
      }
    } catch (reason) {
      useAgentComposerDrafts.getState().finish(requestKey, request.id, reason, submitted);
    }
  };

  const submit = async (text = input, modeOverride?: CodexFollowUpMode): Promise<void> => {
    if (!canCompose || imageReadKeysRef.current.has(composerKey)) return;
    const activeWorkRefs = useWorkPanelView.getState().composerWorkRefs;
    const textWithRefs = activeWorkRefs.length > 0
      ? buildMultiCardDelegationPrompt(activeWorkRefs, text)
      : text;
    const prefix = t('agent.composer.planModePrefix');
    const plannedText = planMode && textWithRefs.trim() && !textWithRefs.includes(prefix)
      ? `${prefix}\n\n${textWithRefs}`
      : textWithRefs;
    const guard = createWorkAccountGuard(botAccountScope);
    const recall = privateChat ? await recallForPrompt(plannedText, workspaceRoot) : { memories: [], promptBlock: '' };
    if (!guard.isCurrent() || !sameConversation(composerTarget.recipientId)) return;
    setRecalledMemories(recall.memories);
    setRecalledExpanded(false);
    const finalText = recall.promptBlock
      ? `${recall.promptBlock}\n\n${plannedText}`
      : plannedText;
    const request = useAgentComposerDrafts.getState().begin(composerTarget, { mode: modeOverride }, finalText);
    if (request) {
      if (activeWorkRefs.length > 0) clearComposerWorkRefs();
      setComposerToken(null);
      await dispatchRequest(request, text);
    }
  };

  const applyFileSelection = (filePath: string) => {
    if (!composerToken || composerToken.kind !== 'file') return;
    const { nextText, nextCursor } = applyComposerReplacement(input, composerToken, `@${filePath}`);
    setInput(nextText);
    setComposerToken(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const applySlashSelection = (option: RankedSlashOption) => {
    if (!composerToken || composerToken.kind !== 'slash') return;
    setComposerToken(null);
    if (option.kind === 'action') {
      const stripped = `${input.slice(0, composerToken.start)}${input.slice(composerToken.end)}`.trim();
      setInput(stripped);
      if (option.id === 'plan') {
        setPlanMode((prev) => !prev);
      } else if (option.id === 'pulse') {
        void useButlerCognition.getState().runAmbientTurn('manual').then((res) => {
          toast.info(res.ran ? t('butler.cognition.pulseDoneToast') : t('butler.cognition.pulseSkippedToast'));
        }).catch((err) => toast.error(err, t('butler.cognition.pulseFailed')));
      } else if (option.id === 'dream') {
        void useButlerCognition.getState().runDreamNow(Date.now(), 'manual').then((entry) => {
          toast.success(t('butler.cognition.dreamDone', {
            merged: entry.memoriesConsolidated,
            skills: entry.skillsEvolved,
          }));
        }).catch((err) => toast.error(err, t('butler.cognition.dreamFailed')));
      } else if (option.id === 'diff' && workspaceRoot && desktopRuntime) {
        setPortalOpen(false);
        setDiffOpen(true);
      } else if (option.id === 'terminal' && workspaceRoot && desktopRuntime) {
        setTerminalOpen((prev) => !prev);
      } else if (option.id === 'checkpoint' && workspaceRoot && desktopRuntime) {
        void createGitCheckpoint(workspaceRoot, t('agent.diff.manualCheckpointLabel', {
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        }), activeThreadId ?? 'manual').then((cp) => {
          toast.success(t('agent.diff.toast.checkpointSaved', { label: cp.label }));
          void refreshDiffSummary();
        }).catch((err) => toast.error(err, t('agent.diff.actionFailed')));
      } else if (option.id === 'worktree' && workspaceRoot && desktopRuntime) {
        setPortalOpen(false);
        setDiffOpen(true);
      } else if (option.id === 'clear') {
        setInput('');
        setImages([]);
      }
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    if (option.kind === 'skill') {
      const skillId = option.id.replace(/^skill:/, '');
      void useButlerSkills.getState().recordSkillRun(skillId).catch(() => {});
    }
    const { nextText, nextCursor } = applyComposerReplacement(input, composerToken, option.template ?? `/${option.command}`);
    setInput(nextText);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const retryRequest = (failed: AgentComposerRequest): void => {
    const request = useAgentComposerDrafts.getState().begin(composerTarget, undefined, undefined, failed.id);
    if (request) void dispatchRequest(request);
  };

  const openInCodex = async (): Promise<void> => {
    try {
      if (isPi && workspaceRoot) {
        await revealDesktopPath(workspaceRoot);
        return;
      }
      if (activeThreadId) {
        const result = await handoffToCodex();
        if (result === 'unavailable') {
          await refreshFromCodex().catch(() => undefined);
          throw new Error(t('butler.codexNoResponse'));
        }
        return;
      }
      const result = workspaceRoot ? await openCodexNewThread('', workspaceRoot) : 'unavailable';
      if (result === 'unavailable') throw new Error(t('butler.codexNoResponse'));
    } catch (reason) {
      toast.error(reason, t(isPi ? 'butler.conversation.openWorkspaceFailed' : 'butler.conversation.openCodexFailed'));
    }
  };

  const refreshCodexThread = async (): Promise<void> => {
    if (refreshingFromCodex) return;
    setRefreshingFromCodex(true);
    try {
      const previousThreadId = activeThreadId;
      const added = await refreshFromCodex();
      const current = useCodexWorkspace.getState();
      if (current.status === 'external') {
        toast.info(t('butler.conversation.refreshExternalToast'));
      } else if (previousThreadId && current.activeThreadId !== previousThreadId) {
        toast.success(added > 0
          ? tp(added, 'butler.conversation.refreshBranchedWithCountOne', 'butler.conversation.refreshBranchedWithCountOther')
          : t('butler.conversation.refreshBranched'));
        requestAnimationFrame(() => textareaRef.current?.focus());
      } else {
        toast.success(added > 0
          ? tp(added, 'butler.conversation.refreshSyncedWithCountOne', 'butler.conversation.refreshSyncedWithCountOther')
          : t('butler.conversation.refreshSynced'));
        requestAnimationFrame(() => textareaRef.current?.focus());
      }
    } catch (reason) {
      toast.error(reason, t('butler.conversation.refreshFailed'));
    } finally {
      setRefreshingFromCodex(false);
    }
  };

  const suggestions = useMemo(() => [
    {
      Icon: ListTree,
      title: t('agent.ketchup.launch.clarify'),
      description: t('butler.conversation.suggestion.clarifyDesc'),
      prompt: t('butler.conversation.suggestion.clarifyPrompt'),
    },
    {
      Icon: GitCompare,
      title: t('agent.ketchup.launch.changes'),
      description: t('butler.conversation.suggestion.changesDesc'),
      prompt: t('butler.conversation.suggestion.changesPrompt'),
    },
    {
      Icon: FileText,
      title: t('agent.ketchup.launch.notes'),
      description: t('butler.conversation.suggestion.notesDesc'),
      prompt: t('butler.conversation.suggestion.notesPrompt'),
    },
  ], [t]);

  const renderTerminalDrawer = (docked: boolean) => (
    <ButlerTerminalDrawer
      workspaceRoot={workspaceRoot}
      open={terminalOpen}
      docked={docked}
      handoffTabsRef={terminalHandoffRef}
      onToggleDock={() => toggleSplitDock('terminal', docked ? 'overlay' : 'split')}
      initialCommand={ptyCommandSpec}
      onQuoteSelection={(selected) => {
        const block = '```\n' + selected + '\n```';
        setInput(input.trimEnd() ? `${input.trimEnd()}\n\n${block}\n` : `${block}\n`);
        requestAnimationFrame(() => textareaRef.current?.focus());
      }}
      onResumeInChat={(handoff) => {
        if (!isPi && activeThreadId) {
          void refreshCodexThread();
        }
        if (handoff.recentOutput.trim()) {
          const header = handoff.command
            ? `已从终端（${handoff.command}）切回对话，以下是近期终端输出上下文：`
            : '已从内置终端切回对话，以下是近期终端输出上下文：';
          const block = `${header}\n\`\`\`\n${handoff.recentOutput.trim()}\n\`\`\`\n`;
          setInput(input.trimEnd() ? `${input.trimEnd()}\n\n${block}` : block);
        }
        requestAnimationFrame(() => textareaRef.current?.focus());
      }}
      onClose={closeTerminalPane}
    />
  );

  const renderDiffDrawer = (docked: boolean) => (
    <WorkDiffDrawer
      workspaceRoot={workspaceRoot}
      open={diffOpen}
      docked={docked}
      onToggleDock={() => toggleSplitDock('diff', docked ? 'overlay' : 'split')}
      onClose={closeDiffPane}
      defaultBranchName={linkedBranch ?? undefined}
      onWorkspaceChanged={() => void refreshDiffSummary()}
      onOpenWorktree={(worktreePath) => {
        void setWorkspaceRoot(worktreePath).then(() => connect()).catch((reason) => toast.error(reason));
      }}
      onSendReviewToAgent={(promptText) => {
        setInput(input.trimEnd() ? `${input.trimEnd()}\n\n${promptText}` : promptText);
        requestAnimationFrame(() => textareaRef.current?.focus());
      }}
    />
  );

  const handleCardDraft = (draftText: string) => { setInput(draftText); requestAnimationFrame(() => textareaRef.current?.focus()); };
  const handleCardReply = (replyText: string): boolean => { if (canCompose) { void submit(replyText); return true; } handleCardDraft(replyText); return false; };

  return (
    <div className={`butler-conversation-layout codex-native-workspace${floating || butlerSidebarCollapsed ? ' sidebar-collapsed' : ''}${!floating && portalOpen && (!diffOpen || splitDiffDocked) ? ' has-portal' : ''} ${embedded ? 'bg-transparent' : 'bg-surface'}`}>
      {!floating && !butlerSidebarCollapsed ? <ButlerConversationHistory /> : null}
      {!floating && historyOpen ? (
        <div className="butler-conversation-mobile-drawer">
          <button type="button" tabIndex={-1} aria-label={t('butler.page.closeTaskListAria')} className="butler-conversation-mobile-backdrop" onClick={closeHistory} />
          <div ref={historyPanelRef} role="dialog" aria-modal="true" aria-label={t('butler.page.taskList')} className="butler-conversation-mobile-panel">
            <button ref={historyCloseRef} type="button" aria-label={t('butler.page.closeTaskListAria')} className="butler-conversation-mobile-close" onClick={closeHistory}>
              <X size={17} aria-hidden="true" />
            </button>
            <div className="h-full">
              <ButlerConversationHistory onNavigate={closeHistory} />
            </div>
          </div>
        </div>
      ) : null}

      <ButlerSplitStage
        workspaceKey={splitWorkspaceKey}
        dockMode={!floating && splitStageActive ? 'split' : 'overlay'}
        onUndock={(activeTab) => toggleSplitDock(activeTab?.kind === 'diff' ? 'diff' : 'terminal', 'overlay')}
        onCloseSecondary={() => {
          if (splitDiffDocked) closeDiffPane();
          if (splitTerminalDocked) closeTerminalPane();
        }}
        onCloseTab={handleCloseSplitTab}
        renderPane={(tab) => {
          if (tab.kind === 'terminal') return splitTerminalDocked ? renderTerminalDrawer(true) : null;
          if (tab.kind === 'diff') return splitDiffDocked ? renderDiffDrawer(true) : null;
          return null;
        }}
        primary={
      <section className="butler-conversation-pane flex-1 min-h-0" aria-label={t('butler.conversation.paneAria')}>
        {!floating && <header className="butler-conversation-header work-first-conversation-header rcx-glass-header" style={splitStageActive ? { height: 'max-content', minHeight: 52, flexWrap: 'wrap', rowGap: 6, columnGap: 8, paddingInline: 12, paddingBlock: 6 } : undefined}>
          <div className="flex items-center gap-2 min-w-0">
            <button
              ref={historyButtonRef}
              type="button"
              aria-label={t('butler.page.openTaskListAria')}
              title={t('butler.page.openTaskListAria')}
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(true)}
              className="butler-conversation-mobile-switcher"
            >
              <PanelLeft size={15} aria-hidden="true" />
              <span>{t('butler.conversation.tasksMobileLabel')}</span>
            </button>
            {butlerSidebarCollapsed ? (
              <button
                type="button"
                onClick={toggleButlerSidebarCollapsed}
                title={t('butler.sidebar.expandTitle')}
                aria-label={t('butler.sidebar.expandAria')}
                className="hidden lg:flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink"
              >
                <PanelLeft size={16} />
              </button>
            ) : null}
            <h2 title={title} className="text-sm font-medium text-ink truncate">{title}</h2>
            {linkedCard ? (
              <button
                type="button"
                onClick={() => {
                  setPortalTab('workcard');
                  setPortalOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary hover:bg-primary/20 transition-colors shrink-0"
                title={t('butler.conversation.linkedWorkTitle')}
              >
                <span>{t('butler.conversation.linkedWork')}</span>
              </button>
            ) : null}
          </div>
          <div className={`butler-conversation-header-actions${splitStageActive ? ' flex-wrap gap-1' : ''}`}>
            {workspaceRoot && desktopRuntime ? (
              <>
                <div className="conversation-tools">
                  <button
                    type="button"
                    aria-pressed={terminalOpen}
                    aria-label={t('agent.terminal.buttonLabel')}
                    aria-keyshortcuts="Control+J Meta+J"
                    title={t('agent.terminal.buttonTitle')}
                    onClick={() => setTerminalOpen((current) => !current)}
                    className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 text-xs transition ${
                      terminalOpen
                        ? 'bg-surface-4 font-medium text-ink shadow-raise ring-1 ring-line'
                        : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
                    }`}
                  >
                    <Terminal size={16} aria-hidden="true" />
                    <span>{t('agent.terminal.buttonLabel')}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={diffOpen}
                    aria-label={t('agent.diff.buttonLabel')}
                    aria-keyshortcuts="Control+D Meta+D"
                    title={t('agent.diff.buttonTitle')}
                    onClick={() => {
                      setDiffOpen((current) => {
                        const next = !current;
                        if (next) setPortalOpen(false);
                        return next;
                      });
                    }}
                    className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 text-xs transition ${
                      diffOpen
                        ? 'bg-surface-4 font-medium text-ink shadow-raise ring-1 ring-line'
                        : 'text-ink-2 hover:bg-fill-hover hover:text-ink'
                    }`}
                  >
                    <GitCompare size={16} aria-hidden="true" />
                    <span>{t('agent.diff.buttonLabel')}</span>
                    {diffSummary?.workspace === workspaceRoot && diffSummary.files > 0 ? (
                      <span className="ml-0.5 font-mono text-xs">
                        <span className="text-success">+{diffSummary.additions}</span>
                        /
                        <span className="text-danger">-{diffSummary.deletions}</span>
                      </span>
                    ) : null}
                  </button>
                </div>
                <ExternalOpenMenu
                  workspaceRoot={workspaceRoot}
                  provider={isPi ? 'pi' : 'codex'}
                  sessionId={activeThreadId ?? null}
                  onOpenInPty={() => {
                    if (activeThreadId) {
                      setPtyCommandSpec({
                        id: `resume-${Date.now()}`,
                        label: isPi ? 'Pi CLI' : 'Codex CLI',
                        command: isPi ? 'pi' : 'codex',
                        args: isPi ? ['--session', activeThreadId] : ['resume', activeThreadId],
                      });
                    }
                    setTerminalOpen(true);
                  }}
                  onOpenInCodexApp={!isPi ? () => void openInCodex() : undefined}
                  codexAppLabel={t(status === 'external' ? 'butler.conversation.handedToCodex' : 'butler.conversation.openInCodex')}
                />
                {!splitStageActive ? <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-line" /> : null}
              </>
            ) : null}
            <button type="button" className="codex-native-open-app conversation-board" aria-label={t('butler.conversation.workBoard')} title={t('butler.conversation.workBoard')} onClick={() => setButlerView('kanban')}><SquareKanban size={16} aria-hidden="true" /><span>{t('butler.conversation.workBoard')}</span></button>
            {!splitStageActive ? <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-line" /> : null}
            {activeThreadId && status === 'external' ? (
              <button
                type="button"
                aria-label={refreshLabel}
                title={t(running ? 'butler.conversation.refreshDisabledTitle' : 'butler.conversation.refreshTitle')}
                disabled={!desktopRuntime || running || refreshingFromCodex}
                onClick={() => void refreshCodexThread()}
                className="codex-native-refresh"
              >
                {refreshingFromCodex
                  ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  : <RefreshCw size={14} aria-hidden="true" />}
                {refreshingFromCodex ? t('butler.conversation.refreshing') : refreshLabel}
              </button>
            ) : null}
            <details className="work-first-conversation-actions" ref={moreMenuRef} onKeyDown={navigateConversationMenu}>
              <summary aria-label={t('butler.conversation.moreActionsAria')} title={t('butler.conversation.moreActionsAria')}><MoreHorizontal size={17} aria-hidden="true" /></summary>
              <div onClick={(event) => {
                if ((event.target as Element).closest('button:enabled') && moreMenuRef.current) {
                  moreMenuRef.current.open = false;
                  moreMenuRef.current.querySelector('summary')?.focus();
                }
              }}>
              {workspaceRoot ? <p title={workspaceRoot}>{workspaceRoot === defaultWorkspaceRoot || workspaceRoot === butlerWorkspaceRoot ? t('butler.workspace.butlerSession') : workspaceRoot.split(/[\\/]/).filter(Boolean).at(-1)}</p> : null}
              {linkedBranch ? <p title={linkedBranch}><GitBranch size={12} aria-hidden="true" />{linkedBranch}</p> : null}
              {activeThreadId && status !== 'external' ? (
                <button
                  type="button"
                  disabled={!desktopRuntime || running || refreshingFromCodex}
                  onClick={() => void refreshCodexThread()}
                  className="codex-native-open-app"
                >
                  <RefreshCw size={14} aria-hidden="true" />{refreshLabel}
                </button>
              ) : null}
            <button
              type="button"
              disabled={!desktopRuntime || running || status === 'connecting' || (!isPi && status === 'external')}
              onClick={() => void openInCodex()}
              className="codex-native-open-app"
            >
              <ArrowUpRight size={14} aria-hidden="true" />
              {isPi ? t('butler.conversation.openFolder') : t(status === 'external' ? 'butler.conversation.handedToCodex' : 'butler.conversation.openInCodex')}
            </button>
              </div>
            </details>
            <button
              type="button"
              aria-label={t(portalOpen ? 'butler.conversation.collapsePortalAria' : 'butler.conversation.openPortalAria')}
              title={t(portalOpen ? 'butler.conversation.collapsePortalAria' : 'butler.conversation.openPortalAria')}
              aria-keyshortcuts="Alt+P"
              aria-pressed={portalOpen}
              onClick={() => setPortalOpen((current) => !current)}
              className="codex-native-open-app"
            >
              <PanelRight size={16} aria-hidden="true" />
              <span>{t('butler.conversation.detailsAndResults')}</span>
            </button>
          </div>
        </header>}

        <div className="conversation-inbox">
          {workBrief}
          <KetchupConversationBanner accountScope={botAccountScope} />
        </div>
        <div className="conversation-canvas" data-start={centerComposer || undefined} data-web={!desktopRuntime || undefined}>
        <main ref={scrollRef} onScroll={onScroll} className="codex-native-transcript">
          {!desktopRuntime ? (
            <div className="codex-native-landing">
              {chief ? <PartnerAvatar {...chief} size={52} /> : <span><Bot size={26} aria-hidden="true" /></span>}
              <h1>{t('butler.conversation.webLandingTitle')}</h1>
              <p>{t('butler.conversation.webLandingDesc')}</p>
              <button type="button" onClick={() => setButlerView('kanban')}>
                {t('agent.workPanel.inspect.uncommittedOpenCardAction')}<ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </div>
          ) : !workspaceRoot ? (
            <div className="codex-native-landing">
              <span><FolderOpen size={24} aria-hidden="true" /></span>
              <h1>{t('butler.conversation.chooseWorkspaceTitle')}</h1>
              <p>{t('butler.conversation.chooseWorkspaceDesc')}</p>
              <button type="button" onClick={() => void chooseWorkspace().catch((reason) => toast.error(reason, t('butler.conversation.openWorkspaceToastError')))}>
                <FolderOpen size={15} aria-hidden="true" />
                {t('butler.conversation.chooseFolder')}
              </button>
            </div>
          ) : status === 'idle' && messages.length === 0 ? (
            <div className="codex-native-landing">
              <h1>{t('butler.conversation.idleTitle', { engineName })}</h1>
              <p>{t('butler.conversation.idleDesc')}</p>
              <button type="button" onClick={() => void connect().catch((reason) => toast.error(reason, t('butler.conversation.connectFailed')))}>{t('butler.conversation.connectExecutor')}</button>
            </div>
          ) : status === 'connecting' && messages.length === 0 ? (
            <div className="codex-native-landing">
              <Loader2 size={24} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <h1>{t('butler.conversation.connectingTitle', { engineName })}</h1>
              <p>{t('butler.conversation.connectingDesc')}</p>
              <button type="button" onClick={() => void reconnectRuntime().catch((reason) => toast.error(reason, t('butler.conversation.reconnectFailed')))}>{t('butler.conversation.reconnect')}</button>
            </div>
          ) : status === 'unavailable' && messages.length === 0 ? (
            <div className="mx-auto flex w-full max-w-xl flex-col py-4 pb-8">
              <div className="w-full space-y-4">
                <section className="space-y-3 rounded-xl border border-line bg-surface-4 p-4">
                  <h1 className="font-semibold text-ink">{t('butler.conversation.unavailableTitle', { engineName })}</h1>
                  <p role="alert" className="whitespace-pre-wrap break-words text-sm text-ink-2">{error || t('butler.conversation.unavailableDesc')}</p>
                  <button type="button" className="rounded-lg bg-primary px-3 py-2 text-sm text-white" onClick={() => void reconnectRuntime().catch((reason) => toast.error(reason, t('butler.conversation.reconnectFailed')))}>{t('butler.conversation.retrySavedConfig')}</button>
                </section>
                {hasSavedPiConfig ? <details className="rounded-xl border border-line p-3">
                  <summary className="cursor-pointer text-sm text-ink-2">{t('butler.conversation.editModelConfig')}</summary>
                  <div className="mt-3"><PiQuickOnboardingCard /></div>
                </details> : <PiQuickOnboardingCard />}
              </div>
            </div>
          ) : showWelcome ? (
            <div className="codex-native-landing work-first-welcome">
              <h1>{workspaceRoot === defaultWorkspaceRoot || workspaceRoot === butlerWorkspaceRoot
                ? t('butler.conversation.welcomeHeading')
                : t('butler.conversation.projectHeading', { project: conversationProject(workspaceRoot) })}</h1>
            </div>
          ) : (
            <BotCardReplyContext.Provider value={{ accountScope: botAccountScope, botId: activeBotId, onSendReply: handleCardReply, onDraftReply: handleCardDraft }}>
            <ChiefSpeaker.Provider value={chief}>
            <div className="codex-native-transcript-inner space-y-4 py-6">
              {status === 'connecting' || status === 'idle' || status === 'unavailable' ? (
                <div role={status === 'unavailable' ? 'alert' : 'status'} className="rounded-lg border border-line bg-surface-2 p-3 text-xs text-ink-2">
                  {t(status === 'connecting' ? 'butler.conversation.bannerConnecting' : 'butler.conversation.bannerDisconnected')}
                  {status !== 'connecting' ? <button type="button" className="ml-2 text-primary hover:underline" onClick={() => void connect().catch((reason) => toast.error(reason, t('butler.conversation.reconnectFailed')))}>{t('butler.conversation.reconnectExecutor')}</button> : null}
                </div>
              ) : null}
              {status === 'interrupted' ? (
                <section className="codex-native-interruption" role="alert" aria-label={t('butler.conversation.interruptedAria')}>
                  <div>
                    <h2>{t('butler.conversation.interruptedTitle')}</h2>
                    <p>{error || t('butler.conversation.interruptedDesc')}</p>
                  </div>
                  <button
                    type="button"
                    disabled={refreshingFromCodex}
                    onClick={() => void refreshCodexThread()}
                  >
                    {refreshingFromCodex
                      ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      : <RefreshCw size={14} aria-hidden="true" />}
                    {refreshingFromCodex ? t('butler.conversation.refreshing') : refreshLabel}
                  </button>
                </section>
              ) : null}
              {status === 'external' ? (
                <section className="codex-native-interruption is-external" aria-label={t('butler.conversation.externalAria')}>
                  <div>
                    <h2>{t('butler.conversation.externalTitle')}</h2>
                    <p>{t('butler.conversation.externalDesc')}</p>
                  </div>
                  <button
                    type="button"
                    disabled={refreshingFromCodex}
                    onClick={() => void refreshCodexThread()}
                  >
                    {refreshingFromCodex
                      ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      : <RefreshCw size={14} aria-hidden="true" />}
                    {refreshingFromCodex ? t('butler.conversation.refreshing') : refreshLabel}
                  </button>
                </section>
              ) : null}
              {visibleMessages.map((entry) => <ConversationMessage key={entry.id} entry={entry} renderLink={renderArtifactLink} />)}

              {events
                .map((event) => parseDelegationEvent(event))
                .filter((item): item is ParsedDelegationEvent => item !== null)
                .map((delegation) => (
                  <DelegationTreeCard key={`del-${delegation.eventId}`} delegation={delegation} />
                ))}

              {running && !events.length && !streamingText && !requests.length ? (
                <div className="conversation-progress" role="status">
                  <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {activityStatus}
                </div>
              ) : null}
              {events.length > 0 ? (
                <details className="codex-native-activities" aria-label={t('butler.conversation.activityAria')}>
                  <summary>
                    {running && <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                    <span>{activityStatus}</span>
                    <small className="codex-native-activity-latest">{latestActivity?.title}</small>
                    <small className="codex-native-activity-count">{tp(events.length, 'butler.conversation.activityCountOne', 'butler.conversation.activityCountOther')}</small>
                    <ChevronDown size={13} aria-hidden="true" />
                  </summary>
                  <div>
                    {events.map((event) => <Activity key={event.id} event={event} />)}
                  </div>
                </details>
              ) : null}

              {requests.map((request) => request.kind === 'approval'
                ? <ApprovalCard key={request.id} request={request} />
                : <InputCard key={request.id} request={request} />)}

              {activeAssistantMessage ? (
                <ConversationMessage key="active-assistant" entry={activeAssistantMessage} renderLink={renderArtifactLink} progressive streaming={Boolean(streamingText)} />
              ) : null}

              {queuedMessages.length > 0 ? (
                <div className="codex-native-queue">
                  <strong>{t('butler.conversation.queuedCount', { count: queuedMessages.length })}</strong>
                  {queuedMessages.map((entry) => (
                    <span key={entry.id}>{entry.text || tp(entry.images.length, 'butler.conversation.imageCountOne', 'butler.conversation.imageCountOther')}</span>
                  ))}
                </div>
              ) : null}
              {error && status !== 'interrupted'
                ? <div className="codex-native-inline-error" role="alert">{error}</div>
                : null}
              <div ref={transcriptEndRef} aria-hidden="true" />
            </div>
            </ChiefSpeaker.Provider>
            </BotCardReplyContext.Provider>
          )}
        </main>

        {terminalOpen && !splitTerminalDocked && workspaceRoot && desktopRuntime ? renderTerminalDrawer(false) : null}
        <footer className="butler-conversation-footer codex-native-footer">
          {showJump && !pickerOpen && (
            <button type="button" className="conversation-jump" onClick={jumpToLatest}
              title={t('chat.messageList.scrollToBottom')} aria-label={t('chat.messageList.scrollToBottom')}>
              <ArrowDown size={17} aria-hidden="true" />
            </button>
          )}
          {workspaceRoot && desktopRuntime ? (
            <ExternalContinuationBanner
              workspaceRoot={workspaceRoot}
              provider={isPi ? 'pi' : 'codex'}
              sessionId={activeThreadId ?? null}
              knownMessageIds={messages.map((m) => m.id)}
              forceExternalMode={!isPi && status === 'external'}
              onTakeOver={!isPi && activeThreadId ? () => refreshCodexThread() : undefined}
              onComposerLockChange={(locked) => setExternalWriterLocked(locked)}
            />
          ) : null}
          <div
            className="codex-native-composer work-first-composer"
            data-drop={isDropTarget || undefined}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(false);
            }}
            onDragOver={(event) => {
              if (!canCompose) return;
              if (hasChatToButlerDrag(event.dataTransfer) || event.dataTransfer.types.includes('Files')) {
                event.preventDefault();
                setDropTarget(true);
              }
            }}
            onDrop={(event) => {
              setDropTarget(false);
              if (!canCompose) return;
              const chatPayload = readChatToButlerDrag(event.dataTransfer);
              if (chatPayload) {
                event.preventDefault();
                const quote = formatChatMessagesForButlerPrompt(chatPayload);
                setInput(input.trimEnd() ? `${input.trimEnd()}\n\n${quote}` : quote);
                return;
              }
              const dropped = Array.from(event.dataTransfer.files);
              if (!dropped.length) return;
              event.preventDefault();
              const imgFiles = dropped.filter((f) => f.type.startsWith('image/'));
              const otherFiles = dropped.filter((f) => !f.type.startsWith('image/'));
              if (imgFiles.length > 0 && !imageReadKeysRef.current.has(composerKey)) {
                setReadingImages(true);
                void appendCodexImages(images, imgFiles)
                  .then((nextImages) => setImages(nextImages))
                  .catch((err) => toast.error(err))
                  .finally(() => setReadingImages(false));
              }
              if (otherFiles.length > 0) {
                const refs = otherFiles.map((f) => `@${f.name}`).join(' ');
                setInput(input.trimEnd() ? `${input.trimEnd()} ${refs} ` : `${refs} `);
              }
            }}
          >
            <div className="work-first-composer-target" id="butler-composer-target" data-compact={!planMode && !linkedCard || undefined}>
              {chief ? <PartnerAvatar {...chief} size={18} /> : <Bot size={13} aria-hidden="true" />}
              <span className="max-w-[10em] truncate">{chief?.name ?? t('butler.conversation.sendToButler')}</span>
              <span aria-hidden="true">·</span>
              <strong>{activeThreadId ? linkedCard?.title || title : t('butler.conversation.newTaskTitle')}</strong>
              {planMode ? (
                <span className="ml-2 rounded-full bg-primary/15 px-2 py-0.5 text-2xs font-medium text-primary">
                  {t('agent.composer.planModeActiveBadge')}
                </span>
              ) : null}
            </div>
            <ButlerComposerFilePopover
              id={pickerId}
              open={composerToken?.kind === 'file'}
              loading={pickerLoading}
              files={pickerFiles}
              activeIndex={pickerIndex}
              onHighlight={setPickerIndex}
              onSelect={applyFileSelection}
            />
            <ButlerComposerSlashPopover
              id={pickerId}
              open={composerToken?.kind === 'slash'}
              commands={rankedSlashCommands}
              activeIndex={pickerIndex}
              onHighlight={setPickerIndex}
              onSelect={applySlashSelection}
            />
            <div className="conversation-attachments">
              <ButlerMemoryNotices
                accountScope={botAccountScope}
                partnerId={isChief && privateChat ? partnerId : null}
                recalledMemories={recalledMemories}
                setRecalledMemories={setRecalledMemories}
                recalledExpanded={recalledExpanded}
                onToggleRecalledExpanded={() => setRecalledExpanded((prev) => !prev)}
                memoryPaused={memoryPaused}
                memoryCandidate={memoryCandidate}
                onDismissCandidate={() => setMemoryCandidate(null)}
                workspaceRoot={workspaceRoot}
              />
              <AgentComposerFeedback draft={draft} onRetry={retryRequest} />
              {readingImages ? <p role="status" className="text-xs text-ink-3">{t('butler.conversation.readingImagesNotice')}</p> : null}
              {status === 'external' ? (
                <div id="codex-external-composer-notice" className="codex-native-composer-notice" role="status">
                  <CircleAlert size={14} aria-hidden="true" />
                  <span>{t('butler.conversation.externalComposerNotice')}</span>
                </div>
              ) : null}
              <fieldset disabled={readingImages} className="m-0 border-0 p-0"><CodexImagePreviews images={images} onChange={setImages} /></fieldset>
              {composerWorkRefs.length > 0 && (
                <div
                  aria-label={t('agent.workPanel.delegateBar.regionAria')}
                  className="flex flex-wrap items-center gap-1.5 px-1 pb-1.5"
                >
                  {composerWorkRefs.map((ref) => (
                    <span
                      key={ref.id}
                      data-testid="composer-work-ref-chip"
                      className="inline-flex max-w-[220px] items-center gap-1 rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-xs text-ink"
                    >
                      <span className="truncate font-medium">{ref.title}</span>
                      <button
                        type="button"
                        onClick={() => removeComposerWorkRef(ref.id)}
                        aria-label={t('agent.workPanel.delegateBar.removeChipAria', { title: ref.title })}
                        className="rounded-full p-0.5 text-ink-3 transition hover:bg-fill-hover hover:text-ink"
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={clearComposerWorkRefs}
                    className="ml-auto text-xs text-ink-3 hover:text-ink"
                  >
                    {t('agent.workPanel.delegateBar.clearBtn')}
                  </button>
                </div>
              )}
            </div>
            <textarea
              ref={textareaRef}
              aria-autocomplete="list"
              aria-controls={pickerOpen ? pickerId : undefined}
              aria-activedescendant={pickerOpen && pickerIndex < pickerCount ? `${pickerId}-${pickerIndex}` : undefined}
              onBlur={() => setComposerToken(null)}
              onSelect={(event) => {
                if (composerToken && (event.currentTarget.selectionStart !== composerToken.end || event.currentTarget.selectionEnd !== composerToken.end)) {
                  setComposerToken(null);
                }
              }}
              data-work-composer="pi"
              data-work-session-id={activeThreadId ?? ''}
              value={input}
              onChange={(event) => {
                const value = event.target.value;
                const pos = event.target.selectionStart ?? value.length;
                setInput(value);
                setComposerToken(detectComposerTrigger(value, pos));
              }}
              onPaste={(event) => {
                if (imageReadKeysRef.current.has(composerKey) && event.clipboardData.files.length > 0) {
                  event.preventDefault();
                  return;
                }
                void pasteCodexImages(event, images, setImages, setReadingImages);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (composerToken) {
                  const listLen = pickerCount;
                  if (event.key === 'ArrowDown' && listLen > 0) {
                    event.preventDefault();
                    setPickerIndex((i) => (i + 1) % listLen);
                    return;
                  }
                  if (event.key === 'ArrowUp' && listLen > 0) {
                    event.preventDefault();
                    setPickerIndex((i) => (i - 1 + listLen) % listLen);
                    return;
                  }
                  if (event.key === 'Enter' && !event.shiftKey && composerToken.kind === 'file' && pickerLoading) {
                    event.preventDefault();
                    return;
                  }
                  if ((event.key === 'Enter' || event.key === 'Tab') && listLen > 0 && !event.shiftKey) {
                    event.preventDefault();
                    if (composerToken.kind === 'file' && pickerFiles[pickerIndex]) {
                      applyFileSelection(pickerFiles[pickerIndex]);
                    } else if (composerToken.kind === 'slash' && rankedSlashCommands[pickerIndex]) {
                      applySlashSelection(rankedSlashCommands[pickerIndex]);
                    }
                    return;
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setComposerToken(null);
                    return;
                  }
                }
                if (event.key === 'Escape' && running) {
                  event.preventDefault();
                  void interrupt();
                  return;
                }
                if (event.key !== 'Enter') return;
                if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
                  event.preventDefault();
                  const opposite = followUpMode === 'steer' ? 'queue' : 'steer';
                  void submit(input, opposite);
                  return;
                }
                if (event.shiftKey) return;
                event.preventDefault();
                void submit();
              }}
              disabled={!canCompose}
              aria-label={t('butler.conversation.inputAria')}
              aria-describedby={`butler-composer-target${status === 'external' ? ' codex-external-composer-notice' : ''}`}
              placeholder={
                composerWorkRefs.length > 0
                  ? t('agent.workPanel.delegateBar.composerPlaceholderWithRefs', {
                      count: composerWorkRefs.length,
                    })
                  : composerPlaceholder
              }
              rows={1}
            />
            <div className="codex-native-composer-bar" onKeyDown={navigateConversationMenu}>
              <ComposerInsert>
                <CodexImagePicker key={composerKey} images={images} onChange={setImages} disabled={!canCompose || readingImages} onReadingChange={setReadingImages} />
                <button
                  type="button" className="codex-native-tool-button" title={t('agent.composer.filePickerHeading')}
                  disabled={!canCompose || !draft.loaded} onClick={() => insertComposerTrigger('@', textareaRef.current, input, setInput, setComposerToken)}
                  aria-label={t('agent.composer.filePickerAria')}
                >
                  <AtSign size={16} aria-hidden="true" />
                </button>
                <button
                  type="button" className="codex-native-tool-button" title={t('agent.composer.slashPickerHeading')}
                  disabled={!canCompose || !draft.loaded} onClick={() => insertComposerTrigger('/', textareaRef.current, input, setInput, setComposerToken)}
                  aria-label={t('agent.composer.slashPickerAria')}
                >
                  <Slash size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={t('agent.composer.planModeLabel')}
                  aria-pressed={planMode}
                  title={t('agent.composer.planModeTitle')}
                  disabled={!canCompose}
                  onClick={() => setPlanMode((prev) => !prev)}
                  className={`inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border px-2 text-xs transition active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 ${
                    planMode
                      ? 'border-primary/35 bg-primary/12 font-medium text-primary shadow-raise'
                      : 'border-transparent bg-transparent text-ink-3 hover:bg-fill-hover hover:text-ink'
                  }`}
                >
                  <ListChecks size={16} aria-hidden="true" />
                  <span>{t('agent.composer.planModeLabel')}</span>
                </button>
              </ComposerInsert>
              <ButlerComposerOptions start={centerComposer}
                composerKey={composerKey} canCompose={canCompose} running={running}
                voiceEnabled={draft.loaded && !readingImages}
                modelLabel={formatModelLabel(selectedModel, t, activeModel?.displayName ?? (selectedModel || t('butler.conversation.modelAria')))}
                effortLabel={selectedEffort ? t('butler.conversation.thinkingWithValue', { value: effortLabel(selectedEffort, t) }) : t('butler.conversation.thinking')}
                permissionLabel={permissionLabel}
                modelChoices={modelChoices} effortChoices={effortChoices}
                permissionChoices={permissionChoices} followUpChoices={followUpChoices}
              />
              <div className="conversation-submit">
                {running ? (
                  <button type="button" aria-label={t('butler.conversation.stopTaskAria')} className="codex-native-stop" onClick={() => void interrupt()}>
                    <Square size={13} fill="currentColor" aria-hidden="true" />
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={t(running ? 'butler.conversation.sendFollowUpAria' : 'butler.conversation.sendAria')}
                  title={t(running ? 'butler.conversation.sendFollowUpTitle' : 'butler.conversation.sendTitle')}
                  disabled={!canCompose || !draft.loaded || readingImages || Boolean(draft.pending) || (!input.trim() && images.length === 0 && composerWorkRefs.length === 0)}
                  onClick={() => void submit()}
                >
                  {draft.pending
                    ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    : <ArrowUp size={19} strokeWidth={2.25} aria-hidden="true" />}
                </button>
              </div>
            </div>
          </div>
          {centerComposer && workspaceRoot && desktopRuntime && (
            <ButlerComposerContext workspace={workspaceRoot}
              branch={diffSummary?.workspace === workspaceRoot ? diffSummary.branch : null}
              canSwitch={canCompose && !readingImages && !draft.pending}
              onChoose={chooseWorkspace} onDiff={() => { setPortalOpen(false); setDiffOpen(true); }} />
          )}
        </footer>
        {showWelcome && (
          <div className="codex-native-suggestions work-first-suggestions">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion.title}
                type="button"
                disabled={!canCompose || !draft.loaded || Boolean(draft.pending)}
                aria-description={suggestion.description}
                title={suggestion.prompt}
                onClick={() => {
                  setInput(input.trim() ? `${input}\n${suggestion.prompt}` : suggestion.prompt);
                  textareaRef.current?.focus();
                }}
              >
                <suggestion.Icon size={17} aria-hidden="true" />
                <span>{suggestion.title}</span>
                <ArrowUpLeft size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        </div>
      </section>
        }
      />
      {diffOpen && !splitDiffDocked && workspaceRoot ? (
        <div className="fixed inset-0 z-40 flex justify-end">
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={closeDiffPane}
            className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
          />
          <div className="relative z-10 flex h-full w-full max-w-[760px]">
            {renderDiffDrawer(false)}
          </div>
        </div>
      ) : null}
      {portalOpen && (!diffOpen || splitDiffDocked) ? (
        <ButlerWorkPortalDock
          onClose={() => {
            setPortalOpen(false);
            setSelectedArtifact(null);
          }}
          activeArtifact={selectedArtifact}
          activeThreadId={activeThreadId ?? null}
          artifactThreadId={artifactThreadId}
          activeWorkspaceRoot={workspaceRoot}
          currentRuntime="pi"
          onCloseArtifact={() => setSelectedArtifact(null)}
          events={events}
          initialTab={portalTab}
          onTabChange={setPortalTab}
        />
      ) : null}
    </div>
  );
}
