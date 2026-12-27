import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Eye,
  FileText,
  Folder,
  Hand,
  Hash,
  KeyRound,
  Loader2,
  Lock,
  Package,
  PauseCircle,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { triggerBotOnboardingLookAround } from '../agent/botLookAroundRuntime';
import { startBotSession } from '../agent/botOrchestrationRuntime';
import { useT, type MessageKey } from '../i18n';
import {
  BOT_MCP_SERVER_NAME,
  BOT_MCP_TOOL_NAMES,
  buildFallbackBotBridgeConfig,
  formatExternalMcpClientConfigJson,
  type BotBridgeLaunchConfig,
} from '../lib/botBridgeContract';
import {
  BUILTIN_BOT_TEMPLATES,
  BUILTIN_BUTLER_BOT_ID,
  detectBotSecretPattern,
  isDefaultBuiltinBotName,
  isDefaultBuiltinBotPurpose,
  validateBotPackageV1,
  type BotEngineKind,
  type BotPermissionMode,
  type BotProfileRecord,
  type BuiltinBotTemplateId,
} from '../lib/botProfiles';
import { BOT_ACTION_MODES } from '../lib/ketchupFeed';
import { isStockChiefEmoji, useChiefIdentity } from './useChiefIdentity';
import { usePartnerShelf } from '../stores/partners';
import PartnerAvatar from './PartnerAvatar';
import { isTauri, isTauriRuntime } from '../lib/http';
import {
  deleteButlerBotSecret,
  getButlerBotBridgeConfig,
  listButlerBotSecrets,
  type BotSecretMetadata,
} from '../platform/desktopCommands';
import { useBotProfiles } from '../stores/botProfiles';
import { useChat } from '../stores/chat';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkLedger } from '../stores/workLedger';
import BotTrustVetoPanel from './BotTrustVetoPanel';

export interface BotStudioAcpAgentOption {
  id: string;
  name: string;
  preset?: string;
  enabled: boolean;
}

export interface BotStudioDrawerProps {
  open: boolean;
  accountScope: string;
  initialBotId?: string;
  availableAcpAgents?: BotStudioAcpAgentOption[];
  onClose: () => void;
}

type StudioTab = 'profile' | 'home' | 'package' | 'trust' | 'activity';

interface ProfileDraft {
  name: string;
  purpose: string;
  avatarEmoji: string;
  avatarColor: string;
  engineKind: BotEngineKind;
  engineAgentId: string;
  modelOverride: string;
  permissionMode: BotPermissionMode;
  paused: boolean;
  roomBindingsText: string;
  mcpServersText: string;
  linkedWorkspacesText: string;
}

const EMOJI_PRESETS: readonly string[] = [
  '🎩',
  '🔍',
  '🚀',
  '🛡️',
  '🗞️',
  '🤖',
  '⚡',
  '🧠',
  '🛠️',
  '📡',
  '📋',
  '🧭',
];

const COLOR_SWATCHES: readonly string[] = [
  '#6366f1',
  '#3368f0',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
];

const TEMPLATE_NAME_KEYS: Record<BuiltinBotTemplateId, MessageKey> = {
  'butler-chief': 'agent.bots.templates.dailyAssistant.name',
  'pr-reviewer': 'agent.bots.templates.prReviewer.name',
  'release-captain': 'agent.bots.templates.releaseCaptain.name',
  'room-oncall': 'agent.bots.templates.roomOncall.name',
  'daily-brief': 'agent.bots.templates.dailyBrief.name',
};

const TEMPLATE_PURPOSE_KEYS: Record<BuiltinBotTemplateId, MessageKey> = {
  'butler-chief': 'agent.bots.templates.butlerChief.purpose',
  'pr-reviewer': 'agent.bots.templates.prReviewer.purpose',
  'release-captain': 'agent.bots.templates.releaseCaptain.purpose',
  'room-oncall': 'agent.bots.templates.roomOncall.purpose',
  'daily-brief': 'agent.bots.templates.dailyBrief.purpose',
};

const ENGINE_OPTIONS: readonly {
  kind: BotEngineKind;
  labelKey: MessageKey;
  descKey: MessageKey;
}[] = [
  {
    kind: 'pi_butler',
    labelKey: 'agent.bots.engine.piButler',
    descKey: 'agent.bots.engine.piButlerDesc',
  },
  {
    kind: 'codex',
    labelKey: 'agent.bots.engine.codex',
    descKey: 'agent.bots.engine.codexDesc',
  },
  {
    kind: 'acp',
    labelKey: 'agent.bots.engine.acp',
    descKey: 'agent.bots.engine.acpDesc',
  },
];

const PERMISSION_OPTIONS = [
  { mode: 'readonly', icon: Eye, ...BOT_ACTION_MODES.L1 },
  { mode: 'confirm', icon: Hand, ...BOT_ACTION_MODES.L2 },
  { mode: 'autonomous', icon: ShieldAlert, ...BOT_ACTION_MODES.L4 },
] as const;

function createProfileDraft(
  bot: BotProfileRecord,
  displayName: string,
  displayPurpose: string,
): ProfileDraft {
  return {
    name: displayName,
    purpose: displayPurpose,
    avatarEmoji: bot.avatarEmoji,
    avatarColor: bot.avatarColor,
    engineKind: bot.engineKind,
    engineAgentId: bot.engineAgentId ?? '',
    modelOverride: bot.modelOverride ?? '',
    permissionMode: bot.permissionMode,
    paused: bot.paused,
    roomBindingsText: bot.roomBindings.join(', '),
    mcpServersText: bot.mcpServers.join(', '),
    linkedWorkspacesText: bot.linkedWorkspaces.join('\n'),
  };
}

function parseTagList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,，]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const SAFE_SECRET_MASK_RE = /^[•*●]{3,16}[A-Za-z0-9]{0,4}$/;
const MAX_ROOM_STATION_ROWS = 80;

function formatSafeSecretMask(raw: string | undefined): string {
  if (typeof raw !== 'string') return '••••';
  const trimmed = raw.trim();
  return SAFE_SECRET_MASK_RE.test(trimmed) ? trimmed : '••••';
}

function normalizeScopeKey(accountScope: string): string {
  return accountScope.trim() || DEFAULT_LOCAL_SCOPE;
}

function botScopeKey(accountScope: string, botId: string): string {
  return `${normalizeScopeKey(accountScope)}:${botId}`;
}

export function BotStudioDrawer({
  open,
  accountScope,
  initialBotId,
  availableAcpAgents = [],
  onClose,
}: BotStudioDrawerProps) {
  const t = useT();
  const normalizedScope = normalizeScopeKey(accountScope);
  const chief = useChiefIdentity(normalizedScope);
  const { selected: selectedPartner } = usePartnerShelf(normalizedScope);

  // Keep the editable Bot profile separate from the partner shown in the roster.
  const resolveDisplayName = useCallback(
    (bot: Pick<BotProfileRecord, 'isBuiltin' | 'name'>) =>
      bot.isBuiltin && isDefaultBuiltinBotName(bot.name)
        ? t('agent.bots.templates.butlerChief.name')
        : bot.name,
    [t],
  );

  const resolveDisplayPurpose = useCallback(
    (bot: Pick<BotProfileRecord, 'isBuiltin' | 'purpose'>) =>
      bot.isBuiltin && isDefaultBuiltinBotPurpose(bot.purpose)
        ? t('agent.bots.templates.butlerChief.purpose')
        : bot.purpose,
    [t],
  );

  const storeAccountScope = useBotProfiles((s) => s.accountScope);
  const bots = useBotProfiles((s) => s.bots);
  const activeBotId = useBotProfiles((s) => s.activeBotId);
  const homeByBotId = useBotProfiles((s) => s.homeByBotId);
  const saving = useBotProfiles((s) => s.saving);
  const hydrateBots = useBotProfiles((s) => s.hydrateBots);
  const selectBot = useBotProfiles((s) => s.selectBot);
  const createBotFromTemplate = useBotProfiles((s) => s.createBotFromTemplate);
  const updateBot = useBotProfiles((s) => s.updateBot);
  const deleteBot = useBotProfiles((s) => s.deleteBot);
  const loadBotHome = useBotProfiles((s) => s.loadBotHome);
  const saveBotHome = useBotProfiles((s) => s.saveBotHome);
  const undoBotHome = useBotProfiles((s) => s.undoBotHome);
  const exportPackage = useBotProfiles((s) => s.exportPackage);
  const importPackage = useBotProfiles((s) => s.importPackage);
  const subscriptions = useChat((s) => s.subscriptions);
  const rooms = useChat((s) => s.rooms);

  const [roomSearch, setRoomSearch] = useState('');
  const [togglingRoomId, setTogglingRoomId] = useState<string | null>(null);
  const roomToggleBusyRef = useRef(false);
  const roomToggleSeqRef = useRef(0);

  // Masked secrets metadata (desktop-only protected credential file; never holds plaintext)
  const [secrets, setSecrets] = useState<BotSecretMetadata[]>([]);
  const [secretsLoading, setSecretsLoading] = useState(false);
  const [secretsError, setSecretsError] = useState<string | null>(null);
  const [deletingSecretKey, setDeletingSecretKey] = useState<string | null>(null);
  const secretsLoadSeqRef = useRef(0);
  const secretsTargetKeyRef = useRef<string | null>(null);
  const deletingSecretRef = useRef<string | null>(null);
  const deleteSecretSeqRef = useRef(0);

  const [selectedBotId, setSelectedBotId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<StudioTab>('profile');
  const permissionOptions = useRef<HTMLDivElement>(null);
  const [trustTabVisited, setTrustTabVisited] = useState(false);
  const [creatingTemplateId, setCreatingTemplateId] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);

  // Profile tab draft state (preserved across save errors & session launches, keyed by scope + botId)
  const [profileDraft, setProfileDraftState] = useState<ProfileDraft | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const profileSyncRef = useRef<{ scopeKey: string; updatedAt: number } | null>(null);
  const profileDirtyRef = useRef(false);

  const setProfileDraft = useCallback(
    (
      next:
        | ProfileDraft
        | null
        | ((prev: ProfileDraft | null) => ProfileDraft | null),
    ) => {
      if (typeof next === 'function') {
        profileDirtyRef.current = true;
      }
      setProfileDraftState(next);
    },
    [],
  );

  // Engine Bridge (MCP / CLI) state (keyed by scope + botId; never wipes profile drafts)
  const [bridgeConfig, setBridgeConfig] = useState<BotBridgeLaunchConfig | null>(null);
  const [bridgeLoading, setBridgeLoading] = useState(false);
  const [copiedMcpConfig, setCopiedMcpConfig] = useState(false);
  const [launchingSession, setLaunchingSession] = useState(false);
  const [bridgeLaunchNotice, setBridgeLaunchNotice] = useState<string | null>(null);
  const [bridgeLaunchError, setBridgeLaunchError] = useState<string | null>(null);
  const bridgeLoadSeqRef = useRef(0);
  const bridgeTargetKeyRef = useRef<string | null>(null);
  const copiedMcpTimerRef = useRef<number | null>(null);

  // Home tab draft state (preserved across save errors & background loads, keyed by scope + botId)
  const [soulDraft, setSoulDraft] = useState('');
  const [memoryDraft, setMemoryDraft] = useState('');
  const [homeDirty, setHomeDirty] = useState(false);
  const [homeLoading, setHomeLoading] = useState(false);
  const [homeError, setHomeError] = useState<string | null>(null);
  const homeDirtyRef = useRef(false);
  const homeDraftKeyRef = useRef<string | null>(null);
  const homeLoadAttemptedKeyRef = useRef<string | null>(null);
  const homeLoadSeqRef = useRef(0);

  const setHomeDirtySync = useCallback((dirty: boolean) => {
    homeDirtyRef.current = dirty;
    setHomeDirty(dirty);
  }, []);

  // Package tab state (import draft preserved across errors)
  const [exportedJson, setExportedJson] = useState('');
  const [exporting, setExporting] = useState(false);
  const [copiedExport, setCopiedExport] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [importNameOverride, setImportNameOverride] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const importTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const wasOpenRef = useRef(false);
  const lastInitialBotIdRef = useRef<string | undefined>(undefined);
  const lastScopeRef = useRef<string>(normalizedScope);
  const appliedInitialForOpenRef = useRef(false);

  const scopeMatchesStore = storeAccountScope === normalizedScope;

  const scopedBots = useMemo(
    () => (scopeMatchesStore ? bots : []),
    [scopeMatchesStore, bots],
  );

  const selectedBot = useMemo(
    () => scopedBots.find((bot) => bot.id === selectedBotId) ?? null,
    [scopedBots, selectedBotId],
  );

  const currentHomeSnapshot =
    selectedBot && scopeMatchesStore ? homeByBotId[selectedBot.id] ?? null : null;

  const enabledAcpAgents = useMemo(
    () => availableAcpAgents.filter((agent) => agent.enabled),
    [availableAcpAgents],
  );

  const hasCustomBoundAcpAgent = useMemo(
    () =>
      Boolean(
        profileDraft?.engineAgentId &&
          !availableAcpAgents.some((agent) => agent.id === profileDraft.engineAgentId),
      ),
    [availableAcpAgents, profileDraft?.engineAgentId],
  );

  const parsedRoomTags = useMemo(
    () => (profileDraft ? parseTagList(profileDraft.roomBindingsText) : []),
    [profileDraft],
  );
  const parsedMcpTags = useMemo(
    () => (profileDraft ? parseTagList(profileDraft.mcpServersText) : []),
    [profileDraft],
  );
  const parsedWorkspaceTags = useMemo(
    () => (profileDraft ? parseTagList(profileDraft.linkedWorkspacesText) : []),
    [profileDraft],
  );

  const boundRoomIdSet = useMemo(
    () => new Set(selectedBot?.roomBindings ?? []),
    [selectedBot?.roomBindings],
  );

  const bindableRooms = useMemo(() => {
    const list: Array<{ rid: string; label: string; isPrivate: boolean; bound: boolean }> = [];
    for (const sub of Object.values(subscriptions)) {
      if (!sub || (sub.t !== 'c' && sub.t !== 'p')) continue;
      if (sub.open === false) continue;
      if (rooms[sub.rid]?.archived) continue;
      const label = (sub.fname || sub.name || sub.rid).trim();
      if (!label) continue;
      list.push({
        rid: sub.rid,
        label,
        isPrivate: sub.t === 'p',
        bound: boundRoomIdSet.has(sub.rid),
      });
    }
    list.sort((a, b) => {
      if (a.bound !== b.bound) return a.bound ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    return list;
  }, [subscriptions, rooms, boundRoomIdSet]);

  const filteredBindableRooms = useMemo(() => {
    const query = roomSearch.trim().toLowerCase();
    const matched = query
      ? bindableRooms.filter(
          (room) =>
            room.label.toLowerCase().includes(query) ||
            room.rid.toLowerCase().includes(query),
        )
      : bindableRooms;
    return matched.slice(0, MAX_ROOM_STATION_ROWS);
  }, [bindableRooms, roomSearch]);

  const roomLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const sub of Object.values(subscriptions)) {
      if (!sub) continue;
      const label = (sub.fname || sub.name || '').trim();
      if (label) map.set(sub.rid, label);
    }
    return map;
  }, [subscriptions]);

  // Hydrate bots when opening drawer or switching accountScope
  useEffect(() => {
    if (!open) return;
    void hydrateBots(accountScope).catch(() => undefined);
  }, [open, accountScope, hydrateBots]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Synchronize selected bot on drawer open, scope change, initialBotId change, or deleted selection
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      appliedInitialForOpenRef.current = false;
      profileSyncRef.current = null;
      profileDirtyRef.current = false;
      bridgeLoadSeqRef.current += 1;
      bridgeTargetKeyRef.current = null;
      setBridgeConfig(null);
      setBridgeLoading(false);
      setCopiedMcpConfig(false);
      setLaunchingSession(false);
      setBridgeLaunchNotice(null);
      setBridgeLaunchError(null);
      setRoomSearch('');
      setTogglingRoomId(null);
      roomToggleSeqRef.current += 1;
      roomToggleBusyRef.current = false;
      secretsLoadSeqRef.current += 1;
      secretsTargetKeyRef.current = null;
      deleteSecretSeqRef.current += 1;
      deletingSecretRef.current = null;
      setSecrets([]);
      setSecretsLoading(false);
      setSecretsError(null);
      setDeletingSecretKey(null);
      homeLoadSeqRef.current += 1;
      homeDraftKeyRef.current = null;
      homeLoadAttemptedKeyRef.current = null;
      setHomeDirtySync(false);
      setHomeLoading(false);
      setHomeError(null);
      setTrustTabVisited(false);
      return;
    }

    const justOpened = !wasOpenRef.current;
    const initialPropChanged = lastInitialBotIdRef.current !== initialBotId;
    const scopeChanged = lastScopeRef.current !== normalizedScope;
    wasOpenRef.current = true;
    lastInitialBotIdRef.current = initialBotId;
    lastScopeRef.current = normalizedScope;

    if (justOpened || scopeChanged) {
      if (justOpened) {
        setActiveTab('profile');
      }
      setTemplateError(null);
      setProfileError(null);
      setConfirmingDelete(false);
      setExportedJson('');
      setExportError(null);
      setCopiedExport(false);
      setImportError(null);
      setCopiedMcpConfig(false);
      setBridgeLaunchNotice(null);
      setBridgeLaunchError(null);
    }

    if (scopeChanged) {
      profileSyncRef.current = null;
      profileDirtyRef.current = false;
      setProfileDraft(null);
      bridgeLoadSeqRef.current += 1;
      bridgeTargetKeyRef.current = null;
      setBridgeConfig(null);
      setBridgeLoading(false);
      setLaunchingSession(false);
      setRoomSearch('');
      setTogglingRoomId(null);
      roomToggleSeqRef.current += 1;
      roomToggleBusyRef.current = false;
      secretsLoadSeqRef.current += 1;
      secretsTargetKeyRef.current = null;
      deleteSecretSeqRef.current += 1;
      deletingSecretRef.current = null;
      setSecrets([]);
      setSecretsLoading(false);
      setSecretsError(null);
      setDeletingSecretKey(null);
      homeLoadSeqRef.current += 1;
      homeDraftKeyRef.current = null;
      homeLoadAttemptedKeyRef.current = null;
      setSoulDraft('');
      setMemoryDraft('');
      setHomeDirtySync(false);
      setHomeLoading(false);
      setHomeError(null);
      setTrustTabVisited(false);
    }

    if (justOpened || initialPropChanged || scopeChanged) {
      appliedInitialForOpenRef.current = false;
    }

    if (scopedBots.length === 0) return;

    if (!appliedInitialForOpenRef.current) {
      const target =
        (initialBotId && scopedBots.some((bot) => bot.id === initialBotId) ? initialBotId : null)
        ?? (scopedBots.some((bot) => bot.id === activeBotId) ? activeBotId : null)
        ?? scopedBots[0].id;
      appliedInitialForOpenRef.current = true;
      setSelectedBotId(target);
      return;
    }

    if (!selectedBotId || !scopedBots.some((bot) => bot.id === selectedBotId)) {
      const fallback =
        (scopedBots.some((bot) => bot.id === activeBotId) ? activeBotId : null)
        ?? scopedBots[0].id;
      setSelectedBotId(fallback);
    }
  }, [open, normalizedScope, initialBotId, scopedBots, activeBotId, selectedBotId, setHomeDirtySync, setProfileDraft]);

  // Sync profile form draft when switching bots/scope or after persisted update
  useEffect(() => {
    if (!open) return;
    if (!selectedBot) {
      profileSyncRef.current = null;
      profileDirtyRef.current = false;
      setProfileDraft(null);
      setProfileError(null);
      setConfirmingDelete(false);
      setExportedJson('');
      setExportError(null);
      setCopiedExport(false);
      return;
    }
    const scopeKey = botScopeKey(normalizedScope, selectedBot.id);
    const lastSync = profileSyncRef.current;
    if (lastSync && lastSync.scopeKey === scopeKey) {
      if (lastSync.updatedAt === selectedBot.updatedAt) {
        return;
      }
      // Preserve unsaved form edits when background metadata updates (e.g., Launch Bot Session
      // binding activeChatThreadId / activeAcpSessionKey).
      profileSyncRef.current = { scopeKey, updatedAt: selectedBot.updatedAt };
      if (!profileDirtyRef.current) {
        setProfileDraft(
          createProfileDraft(
            selectedBot,
            resolveDisplayName(selectedBot),
            resolveDisplayPurpose(selectedBot),
          ),
        );
      }
      return;
    }
    profileDirtyRef.current = false;
    profileSyncRef.current = { scopeKey, updatedAt: selectedBot.updatedAt };
    setProfileDraft(
      createProfileDraft(
        selectedBot,
        resolveDisplayName(selectedBot),
        resolveDisplayPurpose(selectedBot),
      ),
    );
    setProfileError(null);
    setConfirmingDelete(false);
    setExportedJson('');
    setExportError(null);
    setCopiedExport(false);
  }, [open, normalizedScope, selectedBot, resolveDisplayName, resolveDisplayPurpose, setProfileDraft]);

  const selectedBotIdForBridge = selectedBot?.id ?? '';

  // Load Bot Bridge (MCP / CLI) launch config for the selected Bot
  useEffect(() => {
    if (!open || !selectedBotIdForBridge) {
      bridgeTargetKeyRef.current = null;
      setBridgeConfig(null);
      setBridgeLoading(false);
      setBridgeLaunchNotice(null);
      setBridgeLaunchError(null);
      setCopiedMcpConfig(false);
      return;
    }

    const targetKey = botScopeKey(normalizedScope, selectedBotIdForBridge);
    const switchedTarget = bridgeTargetKeyRef.current !== targetKey;
    if (switchedTarget) {
      bridgeTargetKeyRef.current = targetKey;
      if (copiedMcpTimerRef.current !== null) {
        window.clearTimeout(copiedMcpTimerRef.current);
        copiedMcpTimerRef.current = null;
      }
      setBridgeLaunchNotice(null);
      setBridgeLaunchError(null);
      setCopiedMcpConfig(false);
      setLaunchingSession(false);
    }

    const fallback = buildFallbackBotBridgeConfig(normalizedScope, selectedBotIdForBridge);
    if (!isTauri && !isTauriRuntime()) {
      setBridgeConfig(fallback);
      setBridgeLoading(false);
      return;
    }

    const seq = ++bridgeLoadSeqRef.current;
    setBridgeLoading(true);
    void getButlerBotBridgeConfig(accountScope, selectedBotIdForBridge)
      .then((loaded) => {
        if (bridgeLoadSeqRef.current !== seq) return;
        setBridgeConfig(loaded);
      })
      .catch(() => {
        if (bridgeLoadSeqRef.current !== seq) return;
        setBridgeConfig(fallback);
      })
      .finally(() => {
        if (bridgeLoadSeqRef.current === seq) {
          setBridgeLoading(false);
        }
      });
  }, [open, accountScope, normalizedScope, selectedBotIdForBridge]);

  const desktopRuntime = isTauri || isTauriRuntime();

  const fetchSelectedBotSecrets = useCallback(
    async (requestScope: string, botId: string) => {
      if (!desktopRuntime || !botId) {
        setSecrets([]);
        setSecretsLoading(false);
        setSecretsError(null);
        return;
      }
      const targetKey = botScopeKey(requestScope, botId);
      const seq = ++secretsLoadSeqRef.current;
      secretsTargetKeyRef.current = targetKey;
      setSecretsLoading(true);
      setSecretsError(null);
      try {
        const items = await listButlerBotSecrets(requestScope, botId);
        if (secretsLoadSeqRef.current !== seq || secretsTargetKeyRef.current !== targetKey) return;
        setSecrets(items);
      } catch {
        if (secretsLoadSeqRef.current !== seq || secretsTargetKeyRef.current !== targetKey) return;
        setSecrets([]);
        setSecretsError(t('agent.bots.secrets.loadFailed'));
      } finally {
        if (secretsLoadSeqRef.current === seq) {
          setSecretsLoading(false);
        }
      }
    },
    [desktopRuntime, t],
  );

  // Load masked secret metadata for the selected Bot (scope-fenced; never touches plaintext)
  useEffect(() => {
    if (!open || !selectedBotIdForBridge) {
      secretsLoadSeqRef.current += 1;
      secretsTargetKeyRef.current = null;
      deleteSecretSeqRef.current += 1;
      deletingSecretRef.current = null;
      setSecrets([]);
      setSecretsLoading(false);
      setSecretsError(null);
      setDeletingSecretKey(null);
      return;
    }
    const targetKey = botScopeKey(normalizedScope, selectedBotIdForBridge);
    if (secretsTargetKeyRef.current !== targetKey) {
      deleteSecretSeqRef.current += 1;
      setSecrets([]);
      setSecretsError(null);
      setDeletingSecretKey(null);
      deletingSecretRef.current = null;
    }
    void fetchSelectedBotSecrets(accountScope, selectedBotIdForBridge);
  }, [open, accountScope, normalizedScope, selectedBotIdForBridge, fetchSelectedBotSecrets]);

  useEffect(
    () => () => {
      if (copiedMcpTimerRef.current !== null) {
        window.clearTimeout(copiedMcpTimerRef.current);
      }
    },
    [],
  );

  const fetchSelectedBotHome = useCallback(
    async (
      botId: string,
      requestScope: string,
      options: { explicitReload: boolean },
    ) => {
      const targetKey = botScopeKey(requestScope, botId);
      const seq = ++homeLoadSeqRef.current;
      setHomeLoading(true);
      setHomeError(null);
      try {
        const snapshot = await loadBotHome(requestScope, botId);
        if (homeLoadSeqRef.current !== seq) return;
        const isSameDraftTarget = homeDraftKeyRef.current === targetKey;
        // Preserve unsaved user drafts during background load; only explicit Reload
        // or a clean (non-dirty) target overwrites SOUL.md / MEMORY.md drafts.
        if (options.explicitReload || !isSameDraftTarget || !homeDirtyRef.current) {
          homeDraftKeyRef.current = targetKey;
          setSoulDraft(snapshot.soulContent);
          setMemoryDraft(snapshot.memoryContent);
          setHomeDirtySync(false);
        }
      } catch (error) {
        if (homeLoadSeqRef.current !== seq) return;
        setHomeError(t('agent.bots.home.loadFailed', { error: errorMessageOf(error) }));
      } finally {
        if (homeLoadSeqRef.current === seq) {
          setHomeLoading(false);
        }
      }
    },
    [loadBotHome, setHomeDirtySync, t],
  );

  const selectedBotIdForHome = selectedBot?.id ?? '';

  // Load Home files when opening Home or Trust tab (MEMORY.md feeds recurrent correction scan)
  useEffect(() => {
    if (!open || (activeTab !== 'home' && activeTab !== 'trust') || !selectedBotIdForHome) return;
    const targetKey = botScopeKey(normalizedScope, selectedBotIdForHome);
    const switchedTarget = homeDraftKeyRef.current !== targetKey;
    const needsInitialAttempt = homeLoadAttemptedKeyRef.current !== targetKey;

    if (!switchedTarget && !needsInitialAttempt) {
      return;
    }

    if (switchedTarget) {
      const storeState = useBotProfiles.getState();
      const cached =
        storeState.accountScope === normalizedScope
          ? storeState.homeByBotId[selectedBotIdForHome]
          : undefined;
      homeDraftKeyRef.current = targetKey;
      setSoulDraft(cached?.soulContent ?? '');
      setMemoryDraft(cached?.memoryContent ?? '');
      setHomeDirtySync(false);
      setHomeError(null);
    }

    homeLoadAttemptedKeyRef.current = targetKey;
    void fetchSelectedBotHome(selectedBotIdForHome, normalizedScope, { explicitReload: false });
  }, [open, activeTab, normalizedScope, selectedBotIdForHome, fetchSelectedBotHome, setHomeDirtySync]);

  if (!open) return null;

  const handleSelectRosterBot = (botId: string) => {
    setSelectedBotId(botId);
    selectBot(botId);
    setConfirmingDelete(false);
    setProfileError(null);
    setHomeError(null);
    setExportError(null);
    setRoomSearch('');
    roomToggleSeqRef.current += 1;
    roomToggleBusyRef.current = false;
    setTogglingRoomId(null);
  };

  const handleCreateFromTemplate = async (templateId: BuiltinBotTemplateId) => {
    setCreatingTemplateId(templateId);
    setTemplateError(null);
    try {
      const created = await createBotFromTemplate(accountScope, templateId, {
        name: t(TEMPLATE_NAME_KEYS[templateId]),
        purpose: t(TEMPLATE_PURPOSE_KEYS[templateId]),
      });
      setSelectedBotId(created.id);
      setActiveTab('profile');
      toast.success(t('agent.bots.createdToast', { name: resolveDisplayName(created) }));
      void triggerBotOnboardingLookAround(accountScope, created.id).catch(() => undefined);
    } catch (error) {
      setTemplateError(t('agent.bots.createFailed', { error: errorMessageOf(error) }));
    } finally {
      setCreatingTemplateId(null);
    }
  };

  const handleOpenImportTab = () => {
    setActiveTab('package');
    window.setTimeout(() => {
      importTextareaRef.current?.focus();
    }, 30);
  };

  const handleSaveProfile = async () => {
    if (!selectedBot || !profileDraft) return;
    const trimmedName = profileDraft.name.trim();
    if (!trimmedName) {
      setProfileError(t('agent.bots.nameRequiredError'));
      return;
    }

    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    setProfileError(null);
    try {
      const updated = await updateBot(accountScope, {
        botId: selectedBot.id,
        name: trimmedName,
        purpose: profileDraft.purpose.trim(),
        avatarEmoji: profileDraft.avatarEmoji.trim() || selectedBot.avatarEmoji,
        avatarColor: profileDraft.avatarColor.trim() || selectedBot.avatarColor,
        engineKind: profileDraft.engineKind,
        engineAgentId:
          profileDraft.engineKind === 'acp' ? profileDraft.engineAgentId.trim() : '',
        modelOverride: profileDraft.modelOverride.trim() || null,
        permissionMode: profileDraft.permissionMode,
        paused: profileDraft.paused,
        roomBindings: parseTagList(profileDraft.roomBindingsText),
        mcpServers: parseTagList(profileDraft.mcpServersText),
        linkedWorkspaces: parseTagList(profileDraft.linkedWorkspacesText),
      });
      if (profileSyncRef.current?.scopeKey === targetKey) {
        profileDirtyRef.current = false;
        profileSyncRef.current = {
          scopeKey: targetKey,
          updatedAt: updated.updatedAt,
        };
        setProfileDraft(
          createProfileDraft(
            updated,
            resolveDisplayName(updated),
            resolveDisplayPurpose(updated),
          ),
        );
      }
      toast.success(t('agent.bots.profileSavedToast', { name: resolveDisplayName(updated) }));
    } catch (error) {
      // Preserve form draft intact on error
      if (profileSyncRef.current?.scopeKey === targetKey) {
        setProfileError(t('agent.bots.profileSaveFailed', { error: errorMessageOf(error) }));
      }
    }
  };

  const handleCopyBridgeMcpJson = async () => {
    if (!selectedBot) return;
    const effectiveConfig =
      bridgeConfig ?? buildFallbackBotBridgeConfig(normalizedScope, selectedBot.id);
    const jsonSnippet = formatExternalMcpClientConfigJson(effectiveConfig);
    setBridgeLaunchError(null);
    try {
      await navigator.clipboard.writeText(jsonSnippet);
      setCopiedMcpConfig(true);
      toast.success(t('agent.bots.bridge.copiedMcpJsonToast'));
      if (copiedMcpTimerRef.current !== null) {
        window.clearTimeout(copiedMcpTimerRef.current);
      }
      copiedMcpTimerRef.current = window.setTimeout(() => {
        setCopiedMcpConfig(false);
        copiedMcpTimerRef.current = null;
      }, 2000);
    } catch {
      const msg = t('agent.bots.bridge.copyMcpJsonFailed');
      setBridgeLaunchError(msg);
      toast.error(msg);
    }
  };

  const handleLaunchBotSession = async () => {
    if (!selectedBot || selectedBot.paused) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    setLaunchingSession(true);
    setBridgeLaunchNotice(null);
    setBridgeLaunchError(null);
    try {
      const launched = await startBotSession({
        accountScope,
        botId: selectedBot.id,
      });
      if (bridgeTargetKeyRef.current !== targetKey) return;
      const notice =
        launched.targetKind === 'acp_session'
          ? t('agent.bots.bridge.launchedAcpStatus', { session: launched.sessionRef })
          : t('agent.bots.bridge.launchedThreadStatus', { session: launched.sessionRef });
      setBridgeLaunchNotice(notice);
      toast.success(notice);
    } catch (error) {
      // Preserve profile form drafts intact on launch error
      if (bridgeTargetKeyRef.current === targetKey) {
        setBridgeLaunchError(
          t('agent.bots.bridge.launchFailed', { error: errorMessageOf(error) }),
        );
      }
    } finally {
      if (bridgeTargetKeyRef.current === targetKey) {
        setLaunchingSession(false);
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!selectedBot || selectedBot.isBuiltin) return;
    setProfileError(null);
    try {
      const botName = resolveDisplayName(selectedBot);
      await deleteBot(accountScope, selectedBot.id);
      setConfirmingDelete(false);
      toast.success(t('agent.bots.deletedToast', { name: botName }));
    } catch (error) {
      setProfileError(t('agent.bots.deleteFailed', { error: errorMessageOf(error) }));
    }
  };

  const handleSaveHome = async () => {
    if (!selectedBot) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    const soulSecret = detectBotSecretPattern(soulDraft);
    if (soulSecret.matched) {
      setHomeError(
        t('agent.bots.home.secretBlocked', { label: soulSecret.label ?? 'Secret' }),
      );
      return;
    }
    const memorySecret = detectBotSecretPattern(memoryDraft);
    if (memorySecret.matched) {
      setHomeError(
        t('agent.bots.home.secretBlocked', { label: memorySecret.label ?? 'Secret' }),
      );
      return;
    }

    setHomeError(null);
    try {
      const updated = await saveBotHome(accountScope, {
        botId: selectedBot.id,
        soulContent: soulDraft,
        memoryContent: memoryDraft,
        reason: 'studio_edit',
      });
      if (homeDraftKeyRef.current === targetKey) {
        homeLoadAttemptedKeyRef.current = targetKey;
        setSoulDraft(updated.soulContent);
        setMemoryDraft(updated.memoryContent);
        setHomeDirtySync(false);
      }
      toast.success(t('agent.bots.home.savedToast'));
    } catch (error) {
      // Preserve SOUL.md and MEMORY.md drafts intact on error
      setHomeError(t('agent.bots.home.saveFailed', { error: errorMessageOf(error) }));
    }
  };

  const handleUndoHome = async () => {
    if (!selectedBot) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    setHomeError(null);
    try {
      const restored = await undoBotHome(accountScope, selectedBot.id);
      if (homeDraftKeyRef.current === targetKey) {
        homeLoadAttemptedKeyRef.current = targetKey;
        setSoulDraft(restored.soulContent);
        setMemoryDraft(restored.memoryContent);
        setHomeDirtySync(false);
      }
      toast.success(t('agent.bots.home.undoneToast'));
    } catch (error) {
      setHomeError(t('agent.bots.home.undoFailed', { error: errorMessageOf(error) }));
    }
  };

  const handleExportPackage = async () => {
    if (!selectedBot) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    setExporting(true);
    setExportError(null);
    setCopiedExport(false);
    try {
      const pkg = await exportPackage(accountScope, selectedBot.id);
      if (profileSyncRef.current?.scopeKey === targetKey) {
        setExportedJson(JSON.stringify(pkg, null, 2));
      }
    } catch (error) {
      if (profileSyncRef.current?.scopeKey === targetKey) {
        setExportError(t('agent.bots.pkg.exportFailed', { error: errorMessageOf(error) }));
      }
    } finally {
      setExporting(false);
    }
  };

  const handleCopyExportedJson = async () => {
    if (!exportedJson) return;
    try {
      await navigator.clipboard.writeText(exportedJson);
      setCopiedExport(true);
      toast.success(t('agent.bots.pkg.copiedToast'));
      window.setTimeout(() => setCopiedExport(false), 2000);
    } catch {
      toast.error(t('agent.bots.pkg.copyFailed'));
    }
  };

  const handleImportPackage = async () => {
    const rawText = importJsonText.trim();
    if (!rawText) {
      setImportError(t('agent.bots.pkg.importEmptyError'));
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      setImportError(t('agent.bots.pkg.importInvalidJson', { error: errorMessageOf(error) }));
      return;
    }

    const trimmedOverride = importNameOverride.trim();
    if (trimmedOverride) {
      const overrideSecret = detectBotSecretPattern(trimmedOverride);
      if (overrideSecret.matched) {
        setImportError(
          t('agent.bots.pkg.importSecretBlocked', { label: overrideSecret.label ?? 'Secret' }),
        );
        return;
      }
    }

    const checked = validateBotPackageV1(parsed);
    if (!checked.ok) {
      setImportError(
        t('agent.bots.pkg.importValidationFailed', { details: checked.errors.join(' · ') }),
      );
      return;
    }

    setImporting(true);
    setImportError(null);
    try {
      const imported = await importPackage(
        accountScope,
        checked.value,
        trimmedOverride || null,
      );
      setImportJsonText('');
      setImportNameOverride('');
      setSelectedBotId(imported.id);
      setActiveTab('profile');
      toast.success(t('agent.bots.pkg.importedToast', { name: imported.name }));
      void triggerBotOnboardingLookAround(accountScope, imported.id).catch(() => undefined);
    } catch (error) {
      // Preserve import textarea and custom name on error
      setImportError(
        t('agent.bots.pkg.importValidationFailed', { details: errorMessageOf(error) }),
      );
    } finally {
      setImporting(false);
    }
  };

  const handleToggleRoomStation = async (rid: string, roomLabel: string) => {
    if (!selectedBot || roomToggleBusyRef.current) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    const current = selectedBot.roomBindings ?? [];
    const alreadyBound = current.includes(rid);
    const nextBindings = alreadyBound
      ? current.filter((item) => item !== rid)
      : [...current, rid];

    const seq = ++roomToggleSeqRef.current;
    roomToggleBusyRef.current = true;
    setTogglingRoomId(rid);
    setProfileError(null);
    try {
      const updated = await updateBot(accountScope, {
        botId: selectedBot.id,
        roomBindings: nextBindings,
      });
      if (roomToggleSeqRef.current !== seq) return;
      if (profileSyncRef.current?.scopeKey === targetKey) {
        profileSyncRef.current = {
          scopeKey: targetKey,
          updatedAt: updated.updatedAt,
        };
        if (profileDirtyRef.current) {
          setProfileDraftState((prev) => {
            if (!prev) return prev;
            const prevList = parseTagList(prev.roomBindingsText);
            const syncedList = alreadyBound
              ? prevList.filter((item) => item !== rid)
              : prevList.includes(rid)
                ? prevList
                : [...prevList, rid];
            return { ...prev, roomBindingsText: syncedList.join(', ') };
          });
        } else {
          setProfileDraft(
            createProfileDraft(
              updated,
              resolveDisplayName(updated),
              resolveDisplayPurpose(updated),
            ),
          );
        }
      }
      toast.success(
        t(
          alreadyBound
            ? 'agent.bots.roomStation.unboundToast'
            : 'agent.bots.roomStation.boundToast',
          { room: roomLabel },
        ),
      );
    } catch {
      if (roomToggleSeqRef.current === seq && profileSyncRef.current?.scopeKey === targetKey) {
        toast.error(t('agent.bots.roomStation.updateFailedToast'));
      }
    } finally {
      if (roomToggleSeqRef.current === seq) {
        roomToggleBusyRef.current = false;
        setTogglingRoomId(null);
      }
    }
  };

  const handleDeleteSecret = async (connector: string, field: string) => {
    if (!selectedBot || !desktopRuntime || deletingSecretRef.current !== null) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    const rowKey = `${connector}.${field}`;
    const seq = ++deleteSecretSeqRef.current;
    deletingSecretRef.current = rowKey;
    setDeletingSecretKey(rowKey);
    setSecretsError(null);
    try {
      await deleteButlerBotSecret({
        accountScope,
        botId: selectedBot.id,
        connector,
        field,
      });
      if (deleteSecretSeqRef.current !== seq || secretsTargetKeyRef.current !== targetKey) return;
      setSecrets((prev) =>
        prev.filter((item) => !(item.connector === connector && item.field === field)),
      );
      toast.success(t('agent.bots.secrets.deletedToast', { connector, field }));
    } catch {
      if (deleteSecretSeqRef.current !== seq || secretsTargetKeyRef.current !== targetKey) return;
      toast.error(t('agent.bots.secrets.deleteFailedToast'));
    } finally {
      if (deleteSecretSeqRef.current === seq) {
        deletingSecretRef.current = null;
        setDeletingSecretKey(null);
      }
    }
  };

  const handleApplyTrustPermissionMode = async (mode: BotPermissionMode) => {
    if (!selectedBot) return;
    const targetKey = botScopeKey(normalizedScope, selectedBot.id);
    const updated = await updateBot(accountScope, {
      botId: selectedBot.id,
      permissionMode: mode,
    });
    if (profileSyncRef.current?.scopeKey === targetKey) {
      profileSyncRef.current = {
        scopeKey: targetKey,
        updatedAt: updated.updatedAt,
      };
      if (profileDirtyRef.current) {
        // Keep unsaved profile edits intact while syncing the persisted permissionMode
        setProfileDraftState((prev) =>
          prev ? { ...prev, permissionMode: updated.permissionMode } : prev,
        );
      } else {
        setProfileDraft(
          createProfileDraft(
            updated,
            resolveDisplayName(updated),
            resolveDisplayPurpose(updated),
          ),
        );
      }
    }
  };

  const selectedScopeKey = selectedBot ? botScopeKey(normalizedScope, selectedBot.id) : '';
  const hasPartner = selectedBot?.id === BUILTIN_BUTLER_BOT_ID && Boolean(selectedPartner);
  const selectedBotMemoryContent =
    selectedBot && homeDraftKeyRef.current === selectedScopeKey
      ? memoryDraft
      : (currentHomeSnapshot?.memoryContent ?? '');

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={onClose}
        className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t('agent.bots.studioTitle')}
        className="relative z-10 flex h-full w-full max-w-[920px] flex-col border-l border-line-strong bg-surface-2 shadow-pop"
      >
        {/* Top Header */}
        <header className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line bg-surface-3 px-4 py-2">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-ink">
              {t('agent.bots.studioTitle')}
            </h2>
            <p className="text-xs leading-relaxed text-ink-2">
              {t('agent.bots.studioSubtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-3 transition hover:bg-fill-hover hover:text-ink"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        {/* Two-column Body */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Column: Roster + Template Picker + Import Trigger */}
          <div className="flex max-h-[22vh] shrink-0 flex-col border-b border-line bg-surface-1/70 md:max-h-none md:w-72 md:border-b-0 md:border-r">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
              {/* Bot Roster */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-semibold text-ink-2">
                    {t('agent.bots.rosterListTitle', { count: scopedBots.length })}
                  </span>
                </div>

                <div className="space-y-1">
                  {scopedBots.map((bot) => {
                    const isSelected = bot.id === selectedBot?.id;
                    const isActive = bot.id === activeBotId;
                    const isChief = bot.id === BUILTIN_BUTLER_BOT_ID;
                    const displayName = isChief ? chief.name : bot.name;
                    const displayPurpose = resolveDisplayPurpose(bot);
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        onClick={() => handleSelectRosterBot(bot.id)}
                        aria-current={isSelected ? 'true' : undefined}
                        className={`flex w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                          isSelected
                            ? 'border-primary/45 bg-surface-4 shadow-raise ring-1 ring-primary/15'
                            : 'border-transparent bg-surface-2/60 hover:border-line hover:bg-surface-4/80'
                        }`}
                      >
                        <div className="relative mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-3 text-sm">
                          {isChief ? <PartnerAvatar {...chief} size={26} /> : <span aria-hidden="true">{bot.avatarEmoji}</span>}
                          <span
                            className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface-4"
                            style={{ backgroundColor: bot.avatarColor || '#6366f1' }}
                            aria-hidden="true"
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="truncate text-xs font-semibold text-ink">
                              {displayName}
                            </span>
                            {bot.isBuiltin ? (
                              <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-2xs font-medium text-primary">
                                {t('agent.bots.builtinBadge')}
                              </span>
                            ) : null}
                            {isActive ? (
                              <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-2xs font-medium text-success">
                                {t('agent.bots.activeBadge')}
                              </span>
                            ) : null}
                            {bot.paused ? (
                              <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
                                {t('agent.bots.pausedBadge')}
                              </span>
                            ) : null}
                          </div>
                          {displayPurpose ? (
                            <p className="mt-0.5 line-clamp-1 text-xs text-ink-3">
                              {displayPurpose}
                            </p>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* New Bot Template Picker */}
              <section className="space-y-2 border-t border-line pt-3">
                <div className="flex items-center gap-1.5 px-1">
                  <Sparkles size={13} className="text-primary" aria-hidden="true" />
                  <span className="text-xs font-semibold text-ink-2">
                    {t('agent.bots.newFromTemplateTitle')}
                  </span>
                </div>

                {templateError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger"
                  >
                    <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{templateError}</span>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  {BUILTIN_BOT_TEMPLATES.map((tpl) => {
                    const isCreating = creatingTemplateId === tpl.id;
                    return (
                      <div
                        key={tpl.id}
                        className="rounded-xl border border-line bg-surface-4/90 p-2.5 shadow-raise"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: tpl.avatarColor }}
                              aria-hidden="true"
                            />
                            <span className="text-xs" aria-hidden="true">
                              {tpl.id === 'butler-chief' ? <PartnerAvatar avatar="robot" variant={chief.variant} size={18} /> : tpl.avatarEmoji}
                            </span>
                            <span className="truncate text-xs font-semibold text-ink">
                              {t(TEMPLATE_NAME_KEYS[tpl.id])}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={creatingTemplateId !== null || saving}
                            onClick={() => void handleCreateFromTemplate(tpl.id)}
                            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-line bg-surface-2 px-2 text-xs font-medium text-ink-2 transition hover:border-primary/40 hover:text-primary active:scale-[0.97] disabled:opacity-50"
                          >
                            {isCreating ? (
                              <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <Plus size={11} aria-hidden="true" />
                            )}
                            <span>
                              {isCreating
                                ? t('agent.bots.creatingTemplateBtn')
                                : t('agent.bots.createFromTemplateBtn')}
                            </span>
                          </button>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-3">
                          {t(TEMPLATE_PURPOSE_KEYS[tpl.id])}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>

            {/* Left Column Footer: Import Trigger */}
            <div className="shrink-0 border-t border-line bg-surface-2/80 p-3">
              <button
                type="button"
                onClick={handleOpenImportTab}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-surface-4 px-3 text-xs font-medium text-ink-2 shadow-raise transition hover:border-primary/40 hover:text-primary active:scale-[0.98]"
              >
                <Upload size={13} aria-hidden="true" />
                <span>{t('agent.bots.importPackageTrigger')}</span>
              </button>
            </div>
          </div>

          {/* Right Column: Selected Bot 4-Tab Studio */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-2">
            {!selectedBot || !profileDraft ? (
              <div className="flex flex-1 items-center justify-center p-8 text-center text-xs text-ink-3">
                {t('agent.bots.selectBotPrompt')}
              </div>
            ) : (
              <>
                {/* Bot Banner + Tab Strip */}
                <div className="shrink-0 border-b border-line bg-surface-3/80 px-5 pt-3 pb-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-4 text-base shadow-raise">
                        {selectedBot.id === BUILTIN_BUTLER_BOT_ID
                          ? <PartnerAvatar {...chief} size={34} />
                          : <span aria-hidden="true">{selectedBot.avatarEmoji}</span>}
                        <span
                          className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface-4"
                          style={{ backgroundColor: selectedBot.avatarColor || '#6366f1' }}
                          aria-hidden="true"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h3 className="truncate text-sm font-semibold text-ink">
                            {selectedBot.id === BUILTIN_BUTLER_BOT_ID ? chief.name : selectedBot.name}
                          </h3>
                          {selectedBot.paused ? (
                            <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">
                              {t('agent.bots.pausedBadge')}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-ink-3">
                          {selectedBot.id === BUILTIN_BUTLER_BOT_ID
                            ? t(selectedPartner ? 'agent.bots.currentPartner' : 'agent.bots.defaultAssistant')
                            : selectedBot.slug}
                        </p>
                      </div>
                    </div>

                    <div
                      role="tablist"
                      aria-label={t('agent.bots.tabsAria')}
                      className="inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-0.5"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'profile'}
                        onClick={() => setActiveTab('profile')}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                          activeTab === 'profile'
                            ? 'bg-ink text-surface-1 shadow-raise'
                            : 'text-ink-2 hover:text-ink'
                        }`}
                      >
                        <SlidersHorizontal size={12} aria-hidden="true" />
                        <span>{t('agent.bots.tab.profile')}</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'home'}
                        onClick={() => setActiveTab('home')}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                          activeTab === 'home'
                            ? 'bg-ink text-surface-1 shadow-raise'
                            : 'text-ink-2 hover:text-ink'
                        }`}
                      >
                        <FileText size={12} aria-hidden="true" />
                        <span>{t('agent.bots.tab.home')}</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'package'}
                        onClick={() => setActiveTab('package')}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                          activeTab === 'package'
                            ? 'bg-ink text-surface-1 shadow-raise'
                            : 'text-ink-2 hover:text-ink'
                        }`}
                      >
                        <Package size={12} aria-hidden="true" />
                        <span>{t('agent.bots.tab.package')}</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'trust'}
                        onClick={() => {
                          setTrustTabVisited(true);
                          setActiveTab('trust');
                        }}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                          activeTab === 'trust'
                            ? 'bg-ink text-surface-1 shadow-raise'
                            : 'text-ink-2 hover:text-ink'
                        }`}
                      >
                        <ShieldCheck size={12} aria-hidden="true" />
                        <span>{t('agent.bots.tab.trust')}</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'activity'}
                        onClick={() => setActiveTab('activity')}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                          activeTab === 'activity'
                            ? 'bg-ink text-surface-1 shadow-raise'
                            : 'text-ink-2 hover:text-ink'
                        }`}
                      >
                        <Sparkles size={12} aria-hidden="true" />
                        <span>执行历史</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Tab 1: Profile & Engine */}
                {activeTab === 'profile' ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
                      {profileError ? (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2.5 text-xs text-danger"
                        >
                          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 break-words">{profileError}</span>
                        </div>
                      ) : null}

                      {/* Identity */}
                      <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                        <div className="grid gap-3 sm:grid-cols-3">
                          <label className="block text-xs font-medium text-ink-2 sm:col-span-2">
                            <span>{t(hasPartner ? 'agent.bots.field.defaultName' : 'agent.bots.field.name')}</span>
                            <input
                              type="text"
                              value={profileDraft.name}
                              onChange={(event) => {
                                setProfileError(null);
                                setProfileDraft((prev) =>
                                  prev ? { ...prev, name: event.target.value } : prev,
                                );
                              }}
                              placeholder={t('agent.bots.field.namePlaceholder')}
                              className="mt-1 h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-sm text-ink outline-none transition focus:border-primary"
                            />
                          </label>

                          <div className="block text-xs font-medium text-ink-2">
                            <span>{t('agent.bots.field.slug')}</span>
                            <div className="mt-1 flex h-9 items-center rounded-lg border border-line-soft bg-surface-2/70 px-3 font-mono text-xs text-ink-3">
                              <span className="truncate">{selectedBot.slug}</span>
                            </div>
                          </div>
                        </div>

                        <label className="block text-xs font-medium text-ink-2">
                          <span>{t('agent.bots.field.purpose')}</span>
                          <textarea
                            rows={2}
                            value={profileDraft.purpose}
                            onChange={(event) => {
                              setProfileError(null);
                              setProfileDraft((prev) =>
                                prev ? { ...prev, purpose: event.target.value } : prev,
                              );
                            }}
                            placeholder={t('agent.bots.field.purposePlaceholder')}
                            className="mt-1 w-full resize-y rounded-lg border border-line bg-surface-2 p-2.5 text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
                          />
                        </label>

                        {/* Emoji Picker + Custom */}
                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-ink-2">
                            {t(hasPartner ? 'agent.bots.field.defaultAvatar' : 'agent.bots.field.avatarEmoji')}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {EMOJI_PRESETS.map((emoji) => {
                              const stock = selectedBot.id === BUILTIN_BUTLER_BOT_ID && isStockChiefEmoji(emoji);
                              if (stock && emoji === '🧭') return null;
                              const selected = stock ? isStockChiefEmoji(profileDraft.avatarEmoji) : profileDraft.avatarEmoji === emoji;
                              return (
                                <button
                                  key={emoji}
                                  type="button"
                                  aria-label={stock ? t('agent.bots.templates.butlerChief.name') : undefined}
                                  aria-pressed={selected}
                                  onClick={() =>
                                    setProfileDraft((prev) =>
                                      prev ? { ...prev, avatarEmoji: emoji } : prev,
                                    )
                                  }
                                  className={`flex h-8 w-8 items-center justify-center rounded-lg border text-sm transition ${
                                    selected
                                      ? 'border-primary bg-primary-light shadow-raise'
                                      : 'border-line bg-surface-2 hover:border-line-hover hover:bg-surface-hover'
                                  }`}
                                >
                                  {stock ? <PartnerAvatar avatar="robot" variant={chief.variant} size={26} /> : emoji}
                                </button>
                              );
                            })}
                            <input
                              type="text"
                              maxLength={16}
                              aria-label={t('agent.bots.field.avatarEmojiCustom')}
                              placeholder={t('agent.bots.field.avatarEmojiCustom')}
                              value={selectedBot.id === BUILTIN_BUTLER_BOT_ID && isStockChiefEmoji(profileDraft.avatarEmoji)
                                ? '' : profileDraft.avatarEmoji}
                              onChange={(event) =>
                                setProfileDraft((prev) =>
                                  prev ? { ...prev, avatarEmoji: event.target.value } : prev,
                                )
                              }
                              className="h-8 w-28 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
                            />
                          </div>
                        </div>

                        {/* Color Swatches */}
                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-ink-2">
                            {t('agent.bots.field.avatarColor')}
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            {COLOR_SWATCHES.map((color) => {
                              const selected =
                                profileDraft.avatarColor.toLowerCase() === color.toLowerCase();
                              return (
                                <button
                                  key={color}
                                  type="button"
                                  aria-label={t('agent.bots.field.avatarColorAria', { color })}
                                  aria-pressed={selected}
                                  onClick={() =>
                                    setProfileDraft((prev) =>
                                      prev ? { ...prev, avatarColor: color } : prev,
                                    )
                                  }
                                  className={`flex h-7 w-7 items-center justify-center rounded-full border-2 transition ${
                                    selected
                                      ? 'scale-105 border-ink shadow-raise'
                                      : 'border-transparent hover:scale-105'
                                  }`}
                                  style={{ backgroundColor: color }}
                                >
                                  {selected ? (
                                    <Check size={12} className="text-white" aria-hidden="true" />
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </section>

                      {/* Engine & Permission */}
                      <section className="space-y-4 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                        <div className="space-y-2">
                          <span className="block text-xs font-semibold text-ink">
                            {t('agent.bots.field.engineKind')}
                          </span>
                          <div className="grid gap-2 sm:grid-cols-3">
                            {ENGINE_OPTIONS.map((opt) => {
                              const selected = profileDraft.engineKind === opt.kind;
                              return (
                                <button
                                  key={opt.kind}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() =>
                                    setProfileDraft((prev) =>
                                      prev ? { ...prev, engineKind: opt.kind } : prev,
                                    )
                                  }
                                  className={`rounded-xl border p-2.5 text-left transition ${
                                    selected
                                      ? 'border-primary/50 bg-primary-light/60 shadow-raise'
                                      : 'border-line bg-surface-2/70 hover:border-line-hover hover:bg-surface-hover'
                                  }`}
                                >
                                  <div className="text-xs font-semibold text-ink">
                                    {t(opt.labelKey)}
                                  </div>
                                  <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                                    {t(opt.descKey)}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {profileDraft.engineKind === 'acp' ? (
                          <div className="space-y-1.5 rounded-xl border border-line-soft bg-surface-2/70 p-3">
                            <label className="block text-xs font-medium text-ink-2">
                              <span>{t('agent.bots.field.engineAgent')}</span>
                              <select
                                value={profileDraft.engineAgentId}
                                onChange={(event) =>
                                  setProfileDraft((prev) =>
                                    prev ? { ...prev, engineAgentId: event.target.value } : prev,
                                  )
                                }
                                className="mt-1 h-9 w-full rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
                              >
                                <option value="">{t('agent.bots.field.engineAgentNone')}</option>
                                {hasCustomBoundAcpAgent ? (
                                  <option value={profileDraft.engineAgentId}>
                                    {profileDraft.engineAgentId}
                                  </option>
                                ) : null}
                                {availableAcpAgents.map((agent) => (
                                  <option key={agent.id} value={agent.id}>
                                    {agent.name}
                                    {agent.preset ? ` (${agent.preset})` : ''}
                                    {!agent.enabled
                                      ? t('agent.bots.field.engineAgentDisabledTag')
                                      : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {enabledAcpAgents.length === 0 ? (
                              <p className="text-xs text-ink-3">
                                {t('agent.bots.field.engineAgentEmpty')}
                              </p>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="space-y-2">
                          <div ref={permissionOptions} role="group" aria-label={t('agent.bots.field.permissionMode')} className="space-y-1 rounded-2xl border border-line bg-surface-4 p-1.5">
                            <div className="px-3 pb-1 pt-2 text-xs font-medium text-ink-3">{t('agent.bots.field.permissionMode')}</div>
                            {PERMISSION_OPTIONS.map(({ mode, label, hint, icon: Icon }) => {
                              const selected = profileDraft.permissionMode === mode;
                              const automatic = mode === 'autonomous';
                              return (
                                <button
                                  key={mode}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => setProfileDraft(prev => prev ? { ...prev, permissionMode: mode } : prev)}
                                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-fill-hover aria-pressed:bg-fill-2 ${automatic ? 'text-orange-700 dark:text-orange-400' : 'text-ink'}`}
                                >
                                  <Icon size={18} className="shrink-0" aria-hidden="true" />
                                  <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-semibold">{t(label)}</span>
                                    <span className={`mt-0.5 block text-xs leading-relaxed ${automatic ? '' : 'text-ink-2'}`}>{t(hint)}</span>
                                  </span>
                                  {selected && <Check size={18} className="shrink-0" aria-hidden="true" />}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Paused Toggle */}
                        <div className="flex items-center justify-between gap-3 rounded-xl border border-line-soft bg-surface-2/70 px-3 py-2.5">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                              <PauseCircle
                                size={13}
                                className={profileDraft.paused ? 'text-warning' : 'text-ink-3'}
                                aria-hidden="true"
                              />
                              <span>{t('agent.bots.field.paused')}</span>
                            </div>
                            <p className="mt-0.5 text-xs text-ink-3">
                              {t('agent.bots.field.pausedHint')}
                            </p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={profileDraft.paused}
                            aria-label={t('agent.bots.field.paused')}
                            onClick={() =>
                              setProfileDraft((prev) =>
                                prev ? { ...prev, paused: !prev.paused } : prev,
                              )
                            }
                            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                              profileDraft.paused
                                ? 'border-warning bg-warning'
                                : 'border-line bg-fill-3'
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 rounded-full bg-white shadow-raise transition-transform ${
                                profileDraft.paused ? 'translate-x-5' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>
                      </section>

                      {/* Model Override */}
                      <section className="space-y-2 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                        <label className="block space-y-1.5">
                          <span className="text-xs font-semibold text-ink">模型覆盖（Model Override，可选）</span>
                          <input
                            type="text"
                            list="rcx-bot-model-suggestions"
                            value={profileDraft.modelOverride}
                            onChange={(e) => {
                              profileDirtyRef.current = true;
                              setProfileDraft((prev) =>
                                prev ? { ...prev, modelOverride: e.target.value } : prev,
                              );
                            }}
                            placeholder="留空则跟随当前运行时默认模型（如 claude-sonnet-4-5 / gpt-5.3-codex / gemini-2.5-pro）"
                            className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-xs text-ink outline-none focus:border-primary"
                          />
                          <datalist id="rcx-bot-model-suggestions">
                            <option value="gpt-5.3-codex" />
                            <option value="claude-sonnet-4-5" />
                            <option value="claude-opus-4-6" />
                            <option value="gemini-2.5-pro" />
                            <option value="deepseek-r1" />
                          </datalist>
                        </label>
                      </section>

                      {/* Engine Bridge (MCP / CLI) */}
                      <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Plug size={13} className="shrink-0 text-primary" aria-hidden="true" />
                              <h4 className="text-xs font-semibold text-ink">
                                {t('agent.bots.bridge.title')}
                              </h4>
                              <span className="rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 font-mono text-2xs font-medium text-primary">
                                {bridgeConfig?.serverName || BOT_MCP_SERVER_NAME}
                              </span>
                              <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
                                {t('agent.bots.bridge.toolsCountBadge', {
                                  count: bridgeConfig?.toolNames.length ?? BOT_MCP_TOOL_NAMES.length,
                                })}
                              </span>
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-ink-3">
                              {bridgeLoading
                                ? t('agent.bots.bridge.loadingConfig')
                                : t('agent.bots.bridge.desc')}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={bridgeLoading}
                            onClick={() => void handleCopyBridgeMcpJson()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink active:scale-[0.98] disabled:opacity-50"
                          >
                            {copiedMcpConfig ? (
                              <Check size={12} className="text-success" aria-hidden="true" />
                            ) : (
                              <Copy size={12} aria-hidden="true" />
                            )}
                            <span>
                              {copiedMcpConfig
                                ? t('common.copied')
                                : t('agent.bots.bridge.copyMcpJsonBtn')}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={selectedBot.paused || launchingSession || saving}
                            onClick={() => void handleLaunchBotSession()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {launchingSession ? (
                              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <Play size={12} aria-hidden="true" />
                            )}
                            <span>
                              {launchingSession
                                ? t('agent.bots.bridge.launchingSessionBtn')
                                : t('agent.bots.bridge.launchSessionBtn')}
                            </span>
                          </button>
                        </div>

                        {selectedBot.paused ? (
                          <p className="text-xs text-ink-3">
                            {t('agent.bots.bridge.launchPausedHint')}
                          </p>
                        ) : null}

                        {bridgeLaunchNotice ? (
                          <div
                            role="status"
                            className="flex items-start gap-2 rounded-xl border border-success/35 bg-success/10 px-3 py-2 text-xs text-success"
                          >
                            <Check size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 break-all">{bridgeLaunchNotice}</span>
                          </div>
                        ) : null}

                        {bridgeLaunchError ? (
                          <div
                            role="alert"
                            className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger"
                          >
                            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 break-words">{bridgeLaunchError}</span>
                          </div>
                        ) : null}
                      </section>

                      {/* Bindings & Scopes */}
                      <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                        {/* Channel-as-Role Quick Picker */}
                        <div
                          data-testid="bot-room-station-picker"
                          className="space-y-2 rounded-xl border border-line-soft bg-surface-2/60 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <Hash size={13} className="shrink-0 text-primary" aria-hidden="true" />
                              <span className="text-xs font-semibold text-ink">
                                {t('agent.bots.roomStation.title')}
                              </span>
                            </div>
                            <span className="rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary">
                              {t('agent.bots.roomStation.boundCountBadge', {
                                count: selectedBot.roomBindings.length,
                              })}
                            </span>
                          </div>
                          <p className="text-xs leading-relaxed text-ink-3">
                            {t('agent.bots.roomStation.desc')}
                          </p>

                          {bindableRooms.length > 0 ? (
                            <>
                              {bindableRooms.length > 6 ? (
                                <input
                                  type="text"
                                  value={roomSearch}
                                  onChange={(event) => setRoomSearch(event.target.value)}
                                  aria-label={t('agent.bots.roomStation.searchAria')}
                                  placeholder={t('agent.bots.roomStation.searchPlaceholder')}
                                  className="h-8 w-full rounded-lg border border-line bg-surface-4 px-2.5 text-xs text-ink outline-none transition focus:border-primary"
                                />
                              ) : null}
                              {filteredBindableRooms.length > 0 ? (
                                <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                                  {filteredBindableRooms.map((room) => {
                                    const isToggling = togglingRoomId === room.rid;
                                    return (
                                      <button
                                        key={room.rid}
                                        type="button"
                                        role="checkbox"
                                        aria-checked={room.bound}
                                        disabled={togglingRoomId !== null || saving}
                                        onClick={() =>
                                          void handleToggleRoomStation(room.rid, room.label)
                                        }
                                        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                                          room.bound
                                            ? 'border-primary/45 bg-primary-light/60 text-ink'
                                            : 'border-line bg-surface-4/80 text-ink-2 hover:border-line-hover hover:bg-surface-hover'
                                        } disabled:opacity-60`}
                                      >
                                        <span className="flex min-w-0 items-center gap-2">
                                          <span
                                            aria-hidden="true"
                                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                              room.bound
                                                ? 'border-primary bg-primary text-white'
                                                : 'border-line-strong bg-surface-2'
                                            }`}
                                          >
                                            {isToggling ? (
                                              <Loader2 size={10} className="animate-spin" />
                                            ) : room.bound ? (
                                              <Check size={10} />
                                            ) : null}
                                          </span>
                                          {room.isPrivate ? (
                                            <Lock
                                              size={11}
                                              className="shrink-0 text-ink-3"
                                              aria-hidden="true"
                                            />
                                          ) : (
                                            <Hash
                                              size={11}
                                              className="shrink-0 text-ink-3"
                                              aria-hidden="true"
                                            />
                                          )}
                                          <span className="truncate font-medium">{room.label}</span>
                                        </span>
                                        <span className="shrink-0 rounded-full border border-line bg-surface-2 px-1.5 py-0.5 text-2xs text-ink-3">
                                          {t(
                                            room.isPrivate
                                              ? 'agent.bots.roomStation.channelKindPrivate'
                                              : 'agent.bots.roomStation.channelKindPublic',
                                          )}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : (
                                <p className="py-2 text-center text-xs text-ink-3">
                                  {t('agent.bots.roomStation.noMatches')}
                                </p>
                              )}
                            </>
                          ) : (
                            <p className="rounded-lg border border-dashed border-line bg-surface-4/50 px-2.5 py-2 text-xs text-ink-3">
                              {t('agent.bots.roomStation.emptyRooms')}
                            </p>
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-ink-2">
                            <span>{t('agent.bots.field.roomBindings')}</span>
                            <input
                              type="text"
                              value={profileDraft.roomBindingsText}
                              onChange={(event) =>
                                setProfileDraft((prev) =>
                                  prev ? { ...prev, roomBindingsText: event.target.value } : prev,
                                )
                              }
                              placeholder={t('agent.bots.field.roomBindingsPlaceholder')}
                              className="mt-1 h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-xs text-ink outline-none transition focus:border-primary"
                            />
                          </label>
                          {parsedRoomTags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {parsedRoomTags.map((tag) => {
                                const knownLabel = roomLabelById.get(tag);
                                return (
                                  <span
                                    key={tag}
                                    title={knownLabel ? tag : undefined}
                                    className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs text-ink-2"
                                  >
                                    {knownLabel ? `#${knownLabel}` : tag}
                                  </span>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-ink-2">
                            <span>{t('agent.bots.field.mcpServers')}</span>
                            <input
                              type="text"
                              value={profileDraft.mcpServersText}
                              onChange={(event) =>
                                setProfileDraft((prev) =>
                                  prev ? { ...prev, mcpServersText: event.target.value } : prev,
                                )
                              }
                              placeholder={t('agent.bots.field.mcpServersPlaceholder')}
                              className="mt-1 h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-xs text-ink outline-none transition focus:border-primary"
                            />
                          </label>
                          {parsedMcpTags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {parsedMcpTags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs text-primary"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-ink-2">
                            <span>{t('agent.bots.field.linkedWorkspaces')}</span>
                            <textarea
                              rows={2}
                              value={profileDraft.linkedWorkspacesText}
                              onChange={(event) =>
                                setProfileDraft((prev) =>
                                  prev
                                    ? { ...prev, linkedWorkspacesText: event.target.value }
                                    : prev,
                                )
                              }
                              placeholder={t('agent.bots.field.linkedWorkspacesPlaceholder')}
                              className="mt-1 w-full resize-y rounded-lg border border-line bg-surface-2 p-2.5 font-mono text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
                            />
                          </label>
                          {parsedWorkspaceTags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {parsedWorkspaceTags.map((tag) => (
                                <span
                                  key={tag}
                                  className="max-w-full truncate rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-2"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          ) : null}
                          <p className="text-xs text-ink-3">
                            {t('agent.bots.field.tagListHint')}
                          </p>
                        </div>
                      </section>

                      {/* Saved Masked Secrets Metadata (Desktop Vault) */}
                      <section
                        data-testid="bot-studio-secrets-card"
                        className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <KeyRound size={13} className="shrink-0 text-warning" aria-hidden="true" />
                              <h4 className="text-xs font-semibold text-ink">
                                {t('agent.bots.secrets.title')}
                              </h4>
                              {desktopRuntime ? (
                                <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
                                  {t('agent.bots.secrets.countBadge', { count: secrets.length })}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                              {t('agent.bots.secrets.desc')}
                            </p>
                          </div>
                          {desktopRuntime ? (
                            <button
                              type="button"
                              disabled={secretsLoading}
                              aria-label={t('agent.bots.secrets.refreshAria')}
                              onClick={() =>
                                void fetchSelectedBotSecrets(accountScope, selectedBot.id)
                              }
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 text-ink-3 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
                            >
                              <RefreshCw
                                size={12}
                                className={secretsLoading ? 'animate-spin' : undefined}
                                aria-hidden="true"
                              />
                            </button>
                          ) : null}
                        </div>

                        {!desktopRuntime ? (
                          <p className="rounded-xl border border-dashed border-line bg-surface-2/60 px-3 py-2.5 text-xs text-ink-3">
                            {t('agent.bots.secrets.webOnlyHint')}
                          </p>
                        ) : secretsError ? (
                          <div
                            role="alert"
                            className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger"
                          >
                            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span>{secretsError}</span>
                          </div>
                        ) : secretsLoading && secrets.length === 0 ? (
                          <div className="flex items-center gap-2 rounded-xl border border-line-soft bg-surface-2/60 px-3 py-3 text-xs text-ink-3">
                            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                            <span>{t('agent.bots.secrets.loading')}</span>
                          </div>
                        ) : secrets.length === 0 ? (
                          <p className="rounded-xl border border-dashed border-line bg-surface-2/60 px-3 py-3 text-center text-xs text-ink-3">
                            {t('agent.bots.secrets.empty')}
                          </p>
                        ) : (
                          <ul className="space-y-1.5">
                            {secrets.map((secret) => {
                              const rowKey = `${secret.connector}.${secret.field}`;
                              const isDeleting = deletingSecretKey === rowKey;
                              return (
                                <li
                                  key={rowKey}
                                  className="flex items-center justify-between gap-2 rounded-xl border border-line-soft bg-surface-2/70 px-3 py-2 text-xs"
                                >
                                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono">
                                    <span className="font-medium text-ink">{secret.connector}</span>
                                    <span className="text-ink-4" aria-hidden="true">·</span>
                                    <span className="text-ink-2">{secret.field}</span>
                                    <span className="text-ink-4" aria-hidden="true">·</span>
                                    <span className="rounded-full border border-line bg-surface-4 px-2 py-0.5 text-2xs text-ink-3">
                                      {formatSafeSecretMask(secret.maskedPreview)}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={deletingSecretKey !== null}
                                    aria-label={t('agent.bots.secrets.deleteAria', {
                                      connector: secret.connector,
                                      field: secret.field,
                                    })}
                                    onClick={() =>
                                      void handleDeleteSecret(secret.connector, secret.field)
                                    }
                                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2 text-xs font-medium text-ink-2 transition hover:border-danger/40 hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                                  >
                                    {isDeleting ? (
                                      <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                                    ) : (
                                      <Trash2 size={11} aria-hidden="true" />
                                    )}
                                    <span>{t('agent.bots.secrets.deleteBtn')}</span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </section>

                      {/* Delete Confirmation Callout */}
                      {confirmingDelete && !selectedBot.isBuiltin ? (
                        <div
                          role="alert"
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger"
                        >
                          <span className="min-w-0 flex-1">
                            {t('agent.bots.deleteConfirmHint')}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => setConfirmingDelete(false)}
                              className="h-7 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:text-ink"
                            >
                              {t('common.cancel')}
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleConfirmDelete()}
                              className="inline-flex h-7 items-center gap-1 rounded-lg bg-danger px-2.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-50"
                            >
                              {saving ? (
                                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Trash2 size={12} aria-hidden="true" />
                              )}
                              <span>{t('agent.bots.confirmDeleteBtn')}</span>
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {/* Profile Footer */}
                    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-surface-3 px-5 py-3">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {selectedBot.isBuiltin ? (
                          <>
                            <button
                              type="button"
                              disabled
                              className="inline-flex h-8 shrink-0 cursor-not-allowed items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs text-ink-4 opacity-70"
                            >
                              <Trash2 size={12} aria-hidden="true" />
                              <span>{t('agent.bots.deleteBtn')}</span>
                            </button>
                            <span className="min-w-0 text-xs text-ink-3">
                              {t('agent.bots.deleteBuiltinHint')}
                            </span>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => setConfirmingDelete((prev) => !prev)}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-3 text-xs font-medium text-danger transition hover:bg-danger/20 active:scale-[0.98] disabled:opacity-50"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            <span>{t('agent.bots.deleteBtn')}</span>
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveProfile()}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-ink px-4 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                      >
                        {saving ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Save size={12} aria-hidden="true" />
                        )}
                        <span>
                          {saving ? t('agent.bots.savingBtn') : t('agent.bots.saveProfileBtn')}
                        </span>
                      </button>
                    </footer>
                  </div>
                ) : null}

                {/* Tab 2: Home (SOUL.md & MEMORY.md) */}
                {activeTab === 'home' ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
                      {homeError ? (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2.5 text-xs text-danger"
                        >
                          <ShieldAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 break-words">{homeError}</span>
                        </div>
                      ) : null}

                      {/* Home Directory & Topic / Skill Chips */}
                      <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
                              <Folder size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
                              <span>{t('agent.bots.home.dirLabel')}</span>
                            </div>
                            <div className="mt-1 break-all rounded-lg border border-line-soft bg-surface-2 px-2.5 py-1.5 font-mono text-xs text-ink-2">
                              {currentHomeSnapshot?.homeDir || selectedBot.homeDir}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={homeLoading || saving}
                            onClick={() => {
                              homeLoadAttemptedKeyRef.current = botScopeKey(
                                normalizedScope,
                                selectedBot.id,
                              );
                              void fetchSelectedBotHome(selectedBot.id, normalizedScope, {
                                explicitReload: true,
                              });
                            }}
                            className="mt-5 inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
                          >
                            <RefreshCw
                              size={12}
                              className={homeLoading ? 'animate-spin' : undefined}
                              aria-hidden="true"
                            />
                            <span>{t('agent.bots.home.retryBtn')}</span>
                          </button>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <span className="block text-xs font-medium text-ink-3">
                              {t('agent.bots.home.topicFilesLabel')}
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {currentHomeSnapshot && currentHomeSnapshot.topicFiles.length > 0 ? (
                                currentHomeSnapshot.topicFiles.map((file) => (
                                  <span
                                    key={file}
                                    className="rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs text-ink-2"
                                  >
                                    {file}
                                  </span>
                                ))
                              ) : (
                                <span className="text-xs text-ink-4">
                                  {t('agent.bots.home.noneBadge')}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <span className="block text-xs font-medium text-ink-3">
                              {t('agent.bots.home.skillsLabel')}
                            </span>
                            <p className="text-xs leading-relaxed text-ink-2">{t('agent.bots.home.skillsHint')}</p>
                            <div className="flex flex-wrap gap-1">
                              {currentHomeSnapshot && currentHomeSnapshot.skillNames.length > 0 ? (
                                currentHomeSnapshot.skillNames.map((skill) => (
                                  <span
                                    key={skill}
                                    className="rounded-full border border-primary/25 bg-primary-light px-2 py-0.5 text-2xs font-medium text-primary"
                                  >
                                    {skill}
                                  </span>
                                ))
                              ) : (
                                <span className="text-xs text-ink-4">
                                  {t('agent.bots.home.noneBadge')}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </section>

                      {homeLoading && !currentHomeSnapshot ? (
                        <div className="flex items-center justify-center gap-2 rounded-2xl border border-line bg-surface-4 p-8 text-xs text-ink-3">
                          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          <span>{t('agent.bots.home.loading')}</span>
                        </div>
                      ) : (
                        <>
                          {/* SOUL.md Editor */}
                          <section className="space-y-2 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor="bot-studio-soul-editor"
                                className="text-xs font-semibold text-ink"
                              >
                                {t('agent.bots.home.soulLabel')}
                              </label>
                              {homeDirty ? (
                                <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">
                                  {t('agent.bots.home.unsavedBadge')}
                                </span>
                              ) : null}
                            </div>
                            <textarea
                              id="bot-studio-soul-editor"
                              rows={8}
                              spellCheck={false}
                              value={soulDraft}
                              onChange={(event) => {
                                homeDraftKeyRef.current = botScopeKey(
                                  normalizedScope,
                                  selectedBot.id,
                                );
                                setHomeError(null);
                                setHomeDirtySync(true);
                                setSoulDraft(event.target.value);
                              }}
                              placeholder={t('agent.bots.home.soulPlaceholder')}
                              className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
                            />
                          </section>

                          {/* MEMORY.md Editor */}
                          <section className="space-y-2 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                            <label
                              htmlFor="bot-studio-memory-editor"
                              className="block text-xs font-semibold text-ink"
                            >
                              {t('agent.bots.home.memoryLabel')}
                            </label>
                            <p className="text-xs text-ink-3">
                              {t('agent.bots.home.memoryHint')}
                            </p>
                            <textarea
                              id="bot-studio-memory-editor"
                              rows={8}
                              spellCheck={false}
                              value={memoryDraft}
                              onChange={(event) => {
                                homeDraftKeyRef.current = botScopeKey(
                                  normalizedScope,
                                  selectedBot.id,
                                );
                                setHomeError(null);
                                setHomeDirtySync(true);
                                setMemoryDraft(event.target.value);
                              }}
                              placeholder={t('agent.bots.home.memoryPlaceholder')}
                              className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
                            />
                          </section>
                        </>
                      )}
                    </div>

                    {/* Home Footer */}
                    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-surface-3 px-5 py-3">
                      <div>
                        {currentHomeSnapshot && currentHomeSnapshot.undoCount > 0 ? (
                          <button
                            type="button"
                            disabled={saving || homeLoading}
                            onClick={() => void handleUndoHome()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-4 px-3 text-xs font-medium text-ink-2 shadow-raise transition hover:border-line-hover hover:text-ink active:scale-[0.98] disabled:opacity-50"
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>
                              {t('agent.bots.home.undoBtn', {
                                count: currentHomeSnapshot.undoCount,
                              })}
                            </span>
                          </button>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        disabled={saving || homeLoading}
                        onClick={() => void handleSaveHome()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-4 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                      >
                        {saving ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Save size={12} aria-hidden="true" />
                        )}
                        <span>
                          {saving ? t('agent.bots.savingBtn') : t('agent.bots.home.saveBtn')}
                        </span>
                      </button>
                    </footer>
                  </div>
                ) : null}

                {/* Tab 3: Package Export / Import */}
                {activeTab === 'package' ? (
                  <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
                    {/* Export Card */}
                    <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <h4 className="text-xs font-semibold text-ink">
                            {t('agent.bots.pkg.exportTitle')}
                          </h4>
                          <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                            {t('agent.bots.pkg.exportDesc')}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={exporting}
                            onClick={() => void handleExportPackage()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                          >
                            {exporting ? (
                              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <Download size={12} aria-hidden="true" />
                            )}
                            <span>
                              {exporting
                                ? t('agent.bots.pkg.exportingBtn')
                                : t('agent.bots.pkg.exportBtn')}
                            </span>
                          </button>

                          {exportedJson ? (
                            <button
                              type="button"
                              onClick={() => void handleCopyExportedJson()}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-xs font-medium text-ink-2 transition hover:border-line-hover hover:text-ink active:scale-[0.98]"
                            >
                              {copiedExport ? (
                                <Check size={12} className="text-success" aria-hidden="true" />
                              ) : (
                                <Copy size={12} aria-hidden="true" />
                              )}
                              <span>
                                {copiedExport
                                  ? t('common.copied')
                                  : t('agent.bots.pkg.copyJsonBtn')}
                              </span>
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {exportError ? (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger"
                        >
                          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 break-words">{exportError}</span>
                        </div>
                      ) : null}

                      {exportedJson ? (
                        <textarea
                          readOnly
                          rows={8}
                          spellCheck={false}
                          value={exportedJson}
                          aria-label={t('agent.bots.pkg.exportTitle')}
                          className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-ink outline-none"
                        />
                      ) : (
                        <div className="rounded-xl border border-dashed border-line bg-surface-2/60 px-4 py-6 text-center text-xs text-ink-3">
                          {t('agent.bots.pkg.exportEmptyHint', {
                            name: resolveDisplayName(selectedBot),
                          })}
                        </div>
                      )}
                    </section>

                    {/* Import Card */}
                    <section className="space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
                      <div>
                        <h4 className="text-xs font-semibold text-ink">
                          {t('agent.bots.pkg.importTitle')}
                        </h4>
                        <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                          {t('agent.bots.pkg.importDesc')}
                        </p>
                      </div>

                      {importError ? (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2.5 text-xs text-danger"
                        >
                          <ShieldAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 break-words">{importError}</span>
                        </div>
                      ) : null}

                      <label className="block text-xs font-medium text-ink-2">
                        <span>{t('agent.bots.pkg.importNameLabel')}</span>
                        <input
                          type="text"
                          value={importNameOverride}
                          onChange={(event) => {
                            setImportError(null);
                            setImportNameOverride(event.target.value);
                          }}
                          placeholder={t('agent.bots.pkg.importNamePlaceholder')}
                          className="mt-1 h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-xs text-ink outline-none transition focus:border-primary"
                        />
                      </label>

                      <label className="block text-xs font-medium text-ink-2">
                        <span>{t('agent.bots.pkg.importJsonLabel')}</span>
                        <textarea
                          ref={importTextareaRef}
                          rows={7}
                          spellCheck={false}
                          value={importJsonText}
                          onChange={(event) => {
                            setImportError(null);
                            setImportJsonText(event.target.value);
                          }}
                          placeholder={t('agent.bots.pkg.importJsonPlaceholder')}
                          className="mt-1 w-full resize-y rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
                        />
                      </label>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={importing || saving}
                          onClick={() => void handleImportPackage()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-medium text-white shadow-raise transition hover:bg-primary-hover active:scale-[0.98] disabled:opacity-50"
                        >
                          {importing ? (
                            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <Upload size={12} aria-hidden="true" />
                          )}
                          <span>
                            {importing
                              ? t('agent.bots.pkg.importingBtn')
                              : t('agent.bots.pkg.importBtn')}
                          </span>
                        </button>
                      </div>
                    </section>
                  </div>
                ) : null}

                {/* Tab 4: Trust Ladder, Background Guard & Veto Window (lazy-mounted & hidden across tab switches to preserve drafts) */}
                {trustTabVisited || activeTab === 'trust' ? (
                  <div
                    className={
                      activeTab === 'trust'
                        ? 'min-h-0 flex-1 overflow-y-auto p-5'
                        : 'hidden'
                    }
                  >
                    <BotTrustVetoPanel
                      active={activeTab === 'trust'}
                      accountScope={accountScope}
                      bot={selectedBot}
                      memoryContent={selectedBotMemoryContent}
                      availableAcpAgents={availableAcpAgents}
                      onApplyPermissionMode={handleApplyTrustPermissionMode}
                      onEditPermissions={() => {
                        setActiveTab('profile');
                        requestAnimationFrame(() => {
                          permissionOptions.current?.scrollIntoView({ block: 'center' });
                          permissionOptions.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
                        });
                      }}
                    />
                  </div>
                ) : null}

                {/* Tab 5: Real Work Run Activity History */}
                {activeTab === 'activity' ? (() => {
                  const ledgerRuns = useWorkLedger
                    .getState()
                    .runs.filter((r) => r.agentId === selectedBot.id)
                    .sort((a, b) => b.startedAt - a.startedAt)
                    .slice(0, 40);
                  const cardMap = new Map(useWorkLedger.getState().cards.map((c) => [c.id, c]));
                  return (
                    <div className="min-h-0 flex-1 overflow-y-auto p-5 text-xs">
                      <div className="mb-3 flex items-center justify-between text-ink-3">
                        <span>{resolveDisplayName(selectedBot)} 的近期任务执行记录（{ledgerRuns.length}）</span>
                        <span>点击可跳转对应工作卡</span>
                      </div>
                      {ledgerRuns.length === 0 ? (
                        <div className="rounded-xl border border-line-soft bg-surface-3/40 py-10 text-center text-ink-4">
                          暂无由该数字员工执行的任务记录。
                        </div>
                      ) : (
                        <div className="divide-y divide-line-soft rounded-xl border border-line-soft bg-surface-4">
                          {ledgerRuns.map((run) => {
                            const card = cardMap.get(run.todoId);
                            const durSec = Math.max(1, Math.floor(((run.endedAt ?? Date.now()) - run.startedAt) / 1000));
                            return (
                              <button
                                key={run.id}
                                type="button"
                                onClick={() => {
                                  useUI.getState().openWorkPanel(run.todoId);
                                  onClose();
                                }}
                                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-fill-hover"
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span
                                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                        run.status === 'running'
                                          ? 'animate-pulse bg-primary'
                                          : run.status === 'failed' || run.status === 'blocked'
                                            ? 'bg-danger'
                                            : run.status === 'canceled'
                                              ? 'bg-ink-4'
                                              : 'bg-success'
                                      }`}
                                    />
                                    <span className="truncate font-medium text-ink">
                                      {card?.title || run.todoId}
                                    </span>
                                    {run.errorCode && (
                                      <span className="rounded bg-danger/10 px-1.5 py-0.5 font-mono text-xs text-danger">
                                        {run.errorCode}
                                      </span>
                                    )}
                                  </div>
                                  {run.summary && (
                                    <div className="truncate pl-3.5 text-xs text-ink-3">{run.summary}</div>
                                  )}
                                </div>
                                <div className="shrink-0 text-right font-mono text-xs text-ink-4">
                                  <div>{durSec}s{run.tokenCount ? ` · ${(run.tokenCount / 1000).toFixed(1)}k tok` : ''}</div>
                                  <div>{run.cacheHitPct != null ? `Cache ${run.cacheHitPct}%` : run.status}</div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })() : null}
              </>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

export default BotStudioDrawer;
