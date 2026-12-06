import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useT, type MessageKey } from '../i18n';
import { containsAnySecret } from '../lib/botLookAround';
import {
  buildMakeBotUiScaffold,
  buildWebhookEndpointUrl,
  DEFAULT_BOT_UI_PORT,
  MAX_WEBHOOK_FIELDS,
  MAX_WEBHOOK_NAME_CHARS,
  MAX_WEBHOOK_PROMPT_CHARS,
  parseAllowedFieldsInput,
  slugifyWebhookName,
  validateWebhookCreateInput,
  type WebhookCreateValidationReason,
} from '../lib/botWebhooks';
import { isTauriRuntime } from '../lib/http';
import {
  useBotWebhooks,
  type BotWebhookBindMode,
  type BotWebhookRecord,
} from '../stores/botWebhooks';
import { toast } from '../stores/toast';

export interface HarnessWebhookSectionProps {
  accountScope: string;
  botId: string;
  botName: string;
}

interface VolatileOnceKey {
  webhookId: string;
  name: string;
  key: string;
  endpointUrl: string | null;
}

type ConfirmActionState = {
  webhookId: string;
  kind: 'rotate' | 'delete';
};

type ScaffoldTabId = 'serverMjs' | 'indexHtml' | 'envExample';

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_ALLOWED_FIELDS_INPUT = 'action, note';
const MAX_WEBHOOK_SLUG_CHARS = 48;
const COPIED_RESET_MS = 1800;
const MASKED_ONCE_KEY = '••••••••••••';
const REDACTED_DISPLAY = '[redacted]';
const ROCKETX_WEBHOOK_KEY_RE = /\brkx_wh_[A-Za-z0-9_-]{16,}\b/i;

const EMPTY_WEBHOOKS: readonly BotWebhookRecord[] = [];

const KNOWN_VALIDATION_ERRORS: ReadonlySet<string> = new Set([
  'empty_name',
  'invalid_slug',
  'invalid_field',
  'too_many_fields',
  'contains_secret',
  'too_long',
  'duplicate_slug',
  'max_webhooks_reached',
]);

const SCAFFOLD_TABS: ReadonlyArray<{ id: ScaffoldTabId; label: string }> = [
  { id: 'serverMjs', label: 'server.mjs' },
  { id: 'indexHtml', label: 'index.html' },
  { id: 'envExample', label: '.env.example' },
];

function safeDisplayText(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  if (containsAnySecret(raw) || ROCKETX_WEBHOOK_KEY_RE.test(raw)) {
    return REDACTED_DISPLAY;
  }
  return raw;
}

function formatTimestamp(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function splitRawAllowedFieldTokens(raw: string): string[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  return raw
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function mapValidationReasonKey(reason: WebhookCreateValidationReason): MessageKey {
  switch (reason) {
    case 'empty_name':
      return 'agent.harness.localTrigger.toastEmptyName';
    case 'invalid_slug':
      return 'agent.harness.localTrigger.toastInvalidSlug';
    case 'invalid_field':
      return 'agent.harness.localTrigger.toastInvalidField';
    case 'too_many_fields':
      return 'agent.harness.localTrigger.toastTooManyFields';
    case 'contains_secret':
      return 'agent.harness.localTrigger.toastSecretRejected';
    case 'too_long':
      return 'agent.harness.localTrigger.toastTooLong';
  }
}

function mapCreateErrorKey(err: unknown): MessageKey {
  const code = err instanceof Error ? err.message.trim() : '';
  switch (code) {
    case 'empty_name':
      return 'agent.harness.localTrigger.toastEmptyName';
    case 'invalid_slug':
      return 'agent.harness.localTrigger.toastInvalidSlug';
    case 'invalid_field':
      return 'agent.harness.localTrigger.toastInvalidField';
    case 'too_many_fields':
      return 'agent.harness.localTrigger.toastTooManyFields';
    case 'contains_secret':
      return 'agent.harness.localTrigger.toastSecretRejected';
    case 'too_long':
      return 'agent.harness.localTrigger.toastTooLong';
    case 'duplicate_slug':
      return 'agent.harness.localTrigger.toastDuplicateSlug';
    case 'max_webhooks_reached':
      return 'agent.harness.localTrigger.toastMaxReached';
    default:
      return 'agent.harness.localTrigger.toastCreateFailed';
  }
}

export function HarnessWebhookSection({
  accountScope,
  botId,
  botName,
}: HarnessWebhookSectionProps) {
  const t = useT();
  const desktopRuntime = isTauriRuntime();
  const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
  const normalizedBotId = botId.trim();
  const displayBotName = safeDisplayText(botName.trim());

  const storeScope = useBotWebhooks((s) => s.accountScope);
  const storeHydrated = useBotWebhooks((s) => s.hydrated);
  const serverStatus = useBotWebhooks((s) => s.serverStatus);
  const webhooks = useBotWebhooks((s) => s.webhooks);
  const loading = useBotWebhooks((s) => s.loading);
  const hydrate = useBotWebhooks((s) => s.hydrate);
  const refreshServerStatus = useBotWebhooks((s) => s.refreshServerStatus);
  const configureServer = useBotWebhooks((s) => s.configureServer);
  const refreshWebhooks = useBotWebhooks((s) => s.refreshWebhooks);
  const createWebhook = useBotWebhooks((s) => s.createWebhook);
  const setWebhookEnabled = useBotWebhooks((s) => s.setWebhookEnabled);
  const rotateWebhookKey = useBotWebhooks((s) => s.rotateWebhookKey);
  const deleteWebhook = useBotWebhooks((s) => s.deleteWebhook);
  const probeWebhook = useBotWebhooks((s) => s.probeWebhook);

  const [loadFailed, setLoadFailed] = useState(false);
  const [bindModeDraft, setBindModeDraft] = useState<BotWebhookBindMode>(serverStatus.bindMode);
  const [configuringServer, setConfiguringServer] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [allowedFieldsInput, setAllowedFieldsInput] = useState(DEFAULT_ALLOWED_FIELDS_INPUT);
  const [promptTemplate, setPromptTemplate] = useState('');
  const [creating, setCreating] = useState(false);

  // Volatile one-time sender key: lives ONLY in React component state.
  // Never persisted to storage or placed in DOM data-* / title attributes.
  const [onceKey, setOnceKey] = useState<VolatileOnceKey | null>(null);
  const [onceKeyVisible, setOnceKeyVisible] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState | null>(null);
  const [scaffoldOpenId, setScaffoldOpenId] = useState<string | null>(null);
  const [scaffoldTab, setScaffoldTab] = useState<ScaffoldTabId>('serverMjs');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const scopeRef = useRef(normalizedScope);
  const botIdRef = useRef(normalizedBotId);
  const tRef = useRef(t);
  const lastSyncedBindModeRef = useRef<BotWebhookBindMode>(serverStatus.bindMode);
  scopeRef.current = normalizedScope;
  botIdRef.current = normalizedBotId;
  tRef.current = t;

  const loadSeqRef = useRef(0);
  const serverSeqRef = useRef(0);
  const createSeqRef = useRef(0);
  const toggleSeqRef = useRef(0);
  const probeSeqRef = useRef(0);
  const rotateSeqRef = useRef(0);
  const deleteSeqRef = useRef(0);
  const copySeqRef = useRef(0);

  const loadingRef = useRef(false);
  const configuringServerRef = useRef(false);
  const creatingRef = useRef(false);
  const togglingRef = useRef(false);
  const probingRef = useRef(false);
  const rotatingRef = useRef(false);
  const deletingRef = useRef(false);
  const copyingRef = useRef(false);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  const isContextCurrent = useCallback(
    (targetScope: string, targetBotId: string): boolean =>
      mountedRef.current &&
      scopeRef.current === targetScope &&
      botIdRef.current === targetBotId,
    [],
  );

  // Keep visibility mask reset whenever volatile sender key is cleared.
  useEffect(() => {
    if (onceKey === null) {
      setOnceKeyVisible(false);
    }
  }, [onceKey]);

  // Sync bindMode draft only when authoritative serverStatus.bindMode changes.
  useEffect(() => {
    if (lastSyncedBindModeRef.current !== serverStatus.bindMode) {
      lastSyncedBindModeRef.current = serverStatus.bindMode;
      setBindModeDraft(serverStatus.bindMode);
    }
  }, [serverStatus.bindMode]);

  const runDesktopRefresh = useCallback(
    async (targetScope: string, targetBotId: string) => {
      if (!isTauriRuntime() || loadingRef.current) return;
      loadingRef.current = true;
      const seq = ++loadSeqRef.current;
      setLoadFailed(false);
      try {
        const [status] = await Promise.all([
          refreshServerStatus(),
          targetBotId ? refreshWebhooks(targetScope, targetBotId) : Promise.resolve([]),
        ]);
        if (!isContextCurrent(targetScope, targetBotId) || loadSeqRef.current !== seq) return;
        lastSyncedBindModeRef.current = status.bindMode;
        setBindModeDraft(status.bindMode);
        const state = useBotWebhooks.getState();
        const hasRemoteError =
          Boolean(state.error) && !KNOWN_VALIDATION_ERRORS.has(state.error ?? '');
        setLoadFailed(hasRemoteError);
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && loadSeqRef.current === seq) {
          setLoadFailed(true);
        }
      } finally {
        if (loadSeqRef.current === seq) {
          loadingRef.current = false;
        }
      }
    },
    [isContextCurrent, refreshServerStatus, refreshWebhooks],
  );

  // Wipe volatile sender key & invalidate all in-flight sequences on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      serverSeqRef.current += 1;
      createSeqRef.current += 1;
      toggleSeqRef.current += 1;
      probeSeqRef.current += 1;
      rotateSeqRef.current += 1;
      deleteSeqRef.current += 1;
      copySeqRef.current += 1;
      loadingRef.current = false;
      configuringServerRef.current = false;
      creatingRef.current = false;
      togglingRef.current = false;
      probingRef.current = false;
      rotatingRef.current = false;
      deletingRef.current = false;
      copyingRef.current = false;
      clearCopiedTimer();
      setOnceKey(null);
      setOnceKeyVisible(false);
    };
  }, [clearCopiedTimer]);

  // Reset scope/bot-bound drafts, wipe volatile onceKey, and hydrate/refresh cleanly.
  // Intentionally decoupled from `t` via `tRef` so locale switch never wipes drafts or onceKey.
  useEffect(() => {
    loadSeqRef.current += 1;
    serverSeqRef.current += 1;
    createSeqRef.current += 1;
    toggleSeqRef.current += 1;
    probeSeqRef.current += 1;
    rotateSeqRef.current += 1;
    deleteSeqRef.current += 1;
    copySeqRef.current += 1;

    loadingRef.current = false;
    configuringServerRef.current = false;
    creatingRef.current = false;
    togglingRef.current = false;
    probingRef.current = false;
    rotatingRef.current = false;
    deletingRef.current = false;
    copyingRef.current = false;
    clearCopiedTimer();

    setLoadFailed(false);
    setConfiguringServer(false);
    setFormOpen(false);
    setName('');
    setSlug('');
    setSlugTouched(false);
    setAllowedFieldsInput(DEFAULT_ALLOWED_FIELDS_INPUT);
    setPromptTemplate('');
    setCreating(false);
    setOnceKey(null);
    setOnceKeyVisible(false);
    setTogglingId(null);
    setProbingId(null);
    setRotatingId(null);
    setDeletingId(null);
    setConfirmAction(null);
    setScaffoldOpenId(null);
    setScaffoldTab('serverMjs');
    setCopiedId(null);

    hydrate(normalizedScope);
    if (isTauriRuntime()) {
      void runDesktopRefresh(normalizedScope, normalizedBotId);
    }

    return () => {
      loadSeqRef.current += 1;
      serverSeqRef.current += 1;
      createSeqRef.current += 1;
      toggleSeqRef.current += 1;
      probeSeqRef.current += 1;
      rotateSeqRef.current += 1;
      deleteSeqRef.current += 1;
      copySeqRef.current += 1;
      loadingRef.current = false;
      configuringServerRef.current = false;
      creatingRef.current = false;
      togglingRef.current = false;
      probingRef.current = false;
      rotatingRef.current = false;
      deletingRef.current = false;
      copyingRef.current = false;
      clearCopiedTimer();
      setOnceKey(null);
      setOnceKeyVisible(false);
    };
  }, [normalizedScope, normalizedBotId, hydrate, runDesktopRefresh, clearCopiedTimer]);

  const storeMatchesScope = storeHydrated && storeScope === normalizedScope;

  const botWebhooks = useMemo(() => {
    if (!storeMatchesScope || !normalizedBotId) return EMPTY_WEBHOOKS;
    const filtered = webhooks.filter(
      (rec) => rec.accountScope === normalizedScope && rec.botId === normalizedBotId,
    );
    return filtered.length > 0 ? filtered : EMPTY_WEBHOOKS;
  }, [storeMatchesScope, normalizedScope, normalizedBotId, webhooks]);

  const parsedFieldsPreview = useMemo(
    () => parseAllowedFieldsInput(allowedFieldsInput),
    [allowedFieldsInput],
  );

  const safeBaseUrl = useMemo(() => {
    if (!serverStatus.running || !serverStatus.baseUrl) return null;
    const safe = safeDisplayText(serverStatus.baseUrl);
    return safe && safe !== REDACTED_DISPLAY ? safe : null;
  }, [serverStatus.running, serverStatus.baseUrl]);

  const effectiveBindMode: BotWebhookBindMode = serverStatus.running
    ? serverStatus.bindMode
    : bindModeDraft;

  const copyToClipboard = useCallback(
    async (
      targetId: string,
      text: string,
      successKey: MessageKey,
      options?: { blockIfSecret?: boolean },
    ) => {
      if (copyingRef.current) return;
      if (
        options?.blockIfSecret &&
        (ROCKETX_WEBHOOK_KEY_RE.test(text) || (onceKey !== null && text.includes(onceKey.key)))
      ) {
        toast.error(null, tRef.current('agent.harness.localTrigger.toastCopyBlocked'));
        return;
      }
      if (
        typeof navigator === 'undefined' ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== 'function'
      ) {
        toast.error(null, tRef.current('agent.harness.localTrigger.toastCopyFailed'));
        return;
      }

      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      copyingRef.current = true;
      const seq = ++copySeqRef.current;
      try {
        await navigator.clipboard.writeText(text);
        if (!isContextCurrent(targetScope, targetBotId) || copySeqRef.current !== seq) return;
        setCopiedId(targetId);
        clearCopiedTimer();
        copiedTimerRef.current = setTimeout(() => {
          if (mountedRef.current && copySeqRef.current === seq) {
            setCopiedId(null);
          }
          copiedTimerRef.current = null;
        }, COPIED_RESET_MS);
        toast.success(tRef.current(successKey));
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && copySeqRef.current === seq) {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastCopyFailed'));
        }
      } finally {
        if (copySeqRef.current === seq) {
          copyingRef.current = false;
        }
      }
    },
    [normalizedScope, normalizedBotId, onceKey, isContextCurrent, clearCopiedTimer],
  );

  const handleToggleServer = useCallback(async () => {
    if (!isTauriRuntime() || configuringServerRef.current) return;
    const targetScope = normalizedScope;
    const targetBotId = normalizedBotId;
    const nextEnabled = !serverStatus.running;
    const targetBindMode = effectiveBindMode;
    configuringServerRef.current = true;
    const seq = ++serverSeqRef.current;
    setConfiguringServer(true);
    try {
      const updated = await configureServer({
        enabled: nextEnabled,
        bindMode: targetBindMode,
      });
      if (!isContextCurrent(targetScope, targetBotId) || serverSeqRef.current !== seq) return;
      lastSyncedBindModeRef.current = updated.bindMode;
      setBindModeDraft(updated.bindMode);
      toast.success(
        tRef.current(
          updated.running
            ? 'agent.harness.localTrigger.toastServerStarted'
            : 'agent.harness.localTrigger.toastServerStopped',
        ),
      );
    } catch {
      if (isContextCurrent(targetScope, targetBotId) && serverSeqRef.current === seq) {
        toast.error(null, tRef.current('agent.harness.localTrigger.toastServerFailed'));
      }
    } finally {
      if (serverSeqRef.current === seq) {
        configuringServerRef.current = false;
        if (mountedRef.current) {
          setConfiguringServer(false);
        }
      }
    }
  }, [
    normalizedScope,
    normalizedBotId,
    serverStatus.running,
    effectiveBindMode,
    configureServer,
    isContextCurrent,
  ]);

  const handleSelectBindMode = useCallback(
    async (nextMode: BotWebhookBindMode) => {
      if (nextMode !== 'loopback' && nextMode !== 'lan') return;
      setBindModeDraft(nextMode);
      if (!isTauriRuntime() || !serverStatus.running || nextMode === serverStatus.bindMode) {
        return;
      }
      if (configuringServerRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      const previousMode = serverStatus.bindMode;
      configuringServerRef.current = true;
      const seq = ++serverSeqRef.current;
      setConfiguringServer(true);
      try {
        const updated = await configureServer({
          enabled: true,
          bindMode: nextMode,
        });
        if (!isContextCurrent(targetScope, targetBotId) || serverSeqRef.current !== seq) return;
        lastSyncedBindModeRef.current = updated.bindMode;
        setBindModeDraft(updated.bindMode);
        toast.success(tRef.current('agent.harness.localTrigger.toastServerUpdated'));
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && serverSeqRef.current === seq) {
          setBindModeDraft(previousMode);
          toast.error(null, tRef.current('agent.harness.localTrigger.toastServerFailed'));
        }
      } finally {
        if (serverSeqRef.current === seq) {
          configuringServerRef.current = false;
          if (mountedRef.current) {
            setConfiguringServer(false);
          }
        }
      }
    },
    [
      normalizedScope,
      normalizedBotId,
      serverStatus.running,
      serverStatus.bindMode,
      configureServer,
      isContextCurrent,
    ],
  );

  const handleNameChange = useCallback(
    (nextName: string) => {
      setName(nextName);
      if (!slugTouched) {
        setSlug(nextName.trim() ? slugifyWebhookName(nextName) : '');
      }
    },
    [slugTouched],
  );

  const handleSlugChange = useCallback((nextSlug: string) => {
    setSlugTouched(true);
    setSlug(nextSlug);
  }, []);

  const handleSubmitCreate = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!normalizedBotId || creatingRef.current) return;

      if (containsAnySecret(allowedFieldsInput) || ROCKETX_WEBHOOK_KEY_RE.test(allowedFieldsInput)) {
        toast.error(null, tRef.current('agent.harness.localTrigger.toastSecretRejected'));
        return;
      }

      const rawFieldTokens = splitRawAllowedFieldTokens(allowedFieldsInput);
      const rawValidation = validateWebhookCreateInput({
        name,
        slug,
        promptTemplate,
        allowedFields: rawFieldTokens,
      });
      if (!rawValidation.ok) {
        toast.error(null, tRef.current(mapValidationReasonKey(rawValidation.reason)));
        return;
      }

      const parsedFields = parseAllowedFieldsInput(allowedFieldsInput);
      const validated = validateWebhookCreateInput({
        name: rawValidation.value.name,
        slug: rawValidation.value.slug,
        promptTemplate: rawValidation.value.promptTemplate,
        allowedFields: parsedFields,
      });
      if (!validated.ok) {
        toast.error(null, tRef.current(mapValidationReasonKey(validated.reason)));
        return;
      }

      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      creatingRef.current = true;
      const seq = ++createSeqRef.current;
      setCreating(true);
      try {
        const result = await createWebhook(targetScope, {
          botId: targetBotId,
          name: validated.value.name,
          slug: validated.value.slug,
          promptTemplate: validated.value.promptTemplate,
          allowedFields: validated.value.allowedFields,
        });
        if (!isContextCurrent(targetScope, targetBotId) || createSeqRef.current !== seq) {
          return;
        }
        const resolvedEndpoint =
          result.endpointUrl ??
          buildWebhookEndpointUrl(useBotWebhooks.getState().serverStatus.baseUrl, result.record.id);
        setOnceKey({
          webhookId: result.record.id,
          name: result.record.name,
          key: result.senderKeyOnce,
          endpointUrl: resolvedEndpoint,
        });
        setOnceKeyVisible(false);
        setName('');
        setSlug('');
        setSlugTouched(false);
        setAllowedFieldsInput(DEFAULT_ALLOWED_FIELDS_INPUT);
        setPromptTemplate('');
        setFormOpen(false);
        toast.success(tRef.current('agent.harness.localTrigger.toastCreated'));
        if (isTauriRuntime()) {
          void refreshServerStatus().catch(() => undefined);
        }
      } catch (err) {
        if (isContextCurrent(targetScope, targetBotId) && createSeqRef.current === seq) {
          toast.error(null, tRef.current(mapCreateErrorKey(err)));
        }
      } finally {
        if (createSeqRef.current === seq) {
          creatingRef.current = false;
          if (mountedRef.current) {
            setCreating(false);
          }
        }
      }
    },
    [
      normalizedScope,
      normalizedBotId,
      name,
      slug,
      promptTemplate,
      allowedFieldsInput,
      createWebhook,
      refreshServerStatus,
      isContextCurrent,
    ],
  );

  const handleToggleEnabled = useCallback(
    async (rec: BotWebhookRecord) => {
      if (!normalizedBotId || togglingRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      const nextEnabled = !rec.enabled;
      togglingRef.current = true;
      const seq = ++toggleSeqRef.current;
      setTogglingId(rec.id);
      try {
        const updated = await setWebhookEnabled(targetScope, rec.id, nextEnabled);
        if (!isContextCurrent(targetScope, targetBotId) || toggleSeqRef.current !== seq) return;
        toast.success(
          tRef.current(
            updated.enabled
              ? 'agent.harness.localTrigger.toastEnabled'
              : 'agent.harness.localTrigger.toastPaused',
          ),
        );
        if (isTauriRuntime()) {
          void refreshServerStatus().catch(() => undefined);
        }
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && toggleSeqRef.current === seq) {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastToggleFailed'));
        }
      } finally {
        if (toggleSeqRef.current === seq) {
          togglingRef.current = false;
          if (mountedRef.current) {
            setTogglingId(null);
          }
        }
      }
    },
    [normalizedScope, normalizedBotId, setWebhookEnabled, refreshServerStatus, isContextCurrent],
  );

  const handleProbe = useCallback(
    async (rec: BotWebhookRecord) => {
      if (!normalizedBotId || probingRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      probingRef.current = true;
      const seq = ++probeSeqRef.current;
      setProbingId(rec.id);
      try {
        const res = await probeWebhook(targetScope, rec.id);
        if (!isContextCurrent(targetScope, targetBotId) || probeSeqRef.current !== seq) return;
        if (res.ok) {
          toast.success(tRef.current('agent.harness.localTrigger.toastProbeOk'));
        } else if (res.message === 'webhook_disabled') {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastProbeDisabled'));
        } else {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastProbeFailed'));
        }
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && probeSeqRef.current === seq) {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastProbeFailed'));
        }
      } finally {
        if (probeSeqRef.current === seq) {
          probingRef.current = false;
          if (mountedRef.current) {
            setProbingId(null);
          }
        }
      }
    },
    [normalizedScope, normalizedBotId, probeWebhook, isContextCurrent],
  );

  const handleConfirmRotate = useCallback(
    async (rec: BotWebhookRecord) => {
      if (!normalizedBotId || rotatingRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      rotatingRef.current = true;
      const seq = ++rotateSeqRef.current;
      setRotatingId(rec.id);
      try {
        const rotated = await rotateWebhookKey(targetScope, rec.id);
        if (!isContextCurrent(targetScope, targetBotId) || rotateSeqRef.current !== seq) {
          return;
        }
        const resolvedEndpoint = buildWebhookEndpointUrl(
          useBotWebhooks.getState().serverStatus.baseUrl,
          rotated.record.id,
        );
        setOnceKey({
          webhookId: rotated.record.id,
          name: rotated.record.name,
          key: rotated.senderKeyOnce,
          endpointUrl: resolvedEndpoint,
        });
        setOnceKeyVisible(false);
        setConfirmAction(null);
        toast.success(tRef.current('agent.harness.localTrigger.toastRotated'));
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && rotateSeqRef.current === seq) {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastRotateFailed'));
        }
      } finally {
        if (rotateSeqRef.current === seq) {
          rotatingRef.current = false;
          if (mountedRef.current) {
            setRotatingId(null);
          }
        }
      }
    },
    [normalizedScope, normalizedBotId, rotateWebhookKey, isContextCurrent],
  );

  const handleConfirmDelete = useCallback(
    async (rec: BotWebhookRecord) => {
      if (!normalizedBotId || deletingRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      deletingRef.current = true;
      const seq = ++deleteSeqRef.current;
      setDeletingId(rec.id);
      try {
        const deleted = await deleteWebhook(targetScope, rec.id);
        if (!isContextCurrent(targetScope, targetBotId) || deleteSeqRef.current !== seq) return;
        if (deleted) {
          setOnceKey((prev) => (prev?.webhookId === rec.id ? null : prev));
          setScaffoldOpenId((prev) => (prev === rec.id ? null : prev));
          setConfirmAction(null);
          toast.success(tRef.current('agent.harness.localTrigger.toastDeleted'));
          if (isTauriRuntime()) {
            void refreshServerStatus().catch(() => undefined);
          }
        } else {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastDeleteFailed'));
        }
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && deleteSeqRef.current === seq) {
          toast.error(null, tRef.current('agent.harness.localTrigger.toastDeleteFailed'));
        }
      } finally {
        if (deleteSeqRef.current === seq) {
          deletingRef.current = false;
          if (mountedRef.current) {
            setDeletingId(null);
          }
        }
      }
    },
    [normalizedScope, normalizedBotId, deleteWebhook, refreshServerStatus, isContextCurrent],
  );

  const handleClearOnceKey = useCallback(() => {
    setOnceKey(null);
    setOnceKeyVisible(false);
  }, []);

  const handleToggleScaffold = useCallback((webhookId: string) => {
    setScaffoldOpenId((prev) => {
      if (prev === webhookId) return null;
      setScaffoldTab('serverMjs');
      return webhookId;
    });
  }, []);

  const activeScaffoldRecord = useMemo(() => {
    if (!scaffoldOpenId) return null;
    return botWebhooks.find((item) => item.id === scaffoldOpenId) ?? null;
  }, [scaffoldOpenId, botWebhooks]);

  const activeScaffold = useMemo(() => {
    if (!activeScaffoldRecord) return null;
    const endpointUrl =
      buildWebhookEndpointUrl(serverStatus.baseUrl, activeScaffoldRecord.id) ?? '';
    return buildMakeBotUiScaffold({
      name: activeScaffoldRecord.name,
      slug: activeScaffoldRecord.slug,
      endpointUrl,
      allowedFields: activeScaffoldRecord.allowedFields,
      port: DEFAULT_BOT_UI_PORT,
    });
  }, [activeScaffoldRecord, serverStatus.baseUrl]);

  return (
    <div
      data-testid="harness-webhook-section"
      className="rounded-xl border border-line bg-surface-3 p-4 sm:p-5"
    >
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Radio size={14} className="shrink-0 text-ink-3" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-ink">
              {t('agent.harness.localTrigger.title')}
            </h2>
            {displayBotName ? (
              <span className="inline-flex max-w-[180px] truncate items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
                {displayBotName}
              </span>
            ) : null}
            {botWebhooks.length > 0 ? (
              <span className="inline-flex items-center rounded-full bg-primary-light px-2 py-0.5 text-2xs font-semibold tabular-nums text-primary">
                {t('agent.harness.localTrigger.countBadge', { count: botWebhooks.length })}
              </span>
            ) : null}
          </div>
          <p className="text-xs leading-5 text-ink-3">
            {t('agent.harness.localTrigger.desc')}
          </p>
        </div>

        <button
          type="button"
          disabled={!normalizedBotId}
          aria-expanded={formOpen}
          onClick={() => setFormOpen((prev) => !prev)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
        >
          {formOpen ? (
            <X size={12} aria-hidden="true" />
          ) : (
            <Plus size={12} aria-hidden="true" />
          )}
          <span>
            {formOpen
              ? t('agent.harness.localTrigger.btnNewClose')
              : t('agent.harness.localTrigger.btnNew')}
          </span>
        </button>
      </div>

      {/* Listener Status Strip */}
      <div
        role="region"
        aria-label={t('agent.harness.localTrigger.listenerAria')}
        className="mb-3 space-y-2 rounded-lg border border-line bg-surface-2/80 p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-2xs font-medium ${
                desktopRuntime && serverStatus.running
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-fill-2 text-ink-2'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  desktopRuntime && serverStatus.running ? 'bg-emerald-500' : 'bg-ink-3'
                }`}
                aria-hidden="true"
              />
              {desktopRuntime && serverStatus.running
                ? t('agent.harness.localTrigger.listenerRunning')
                : t('agent.harness.localTrigger.listenerStopped')}
            </span>

            <label className="inline-flex items-center gap-1.5 text-xs text-ink-2">
              <span className="shrink-0 text-ink-3">
                {t('agent.harness.localTrigger.bindModeLabel')}
              </span>
              <select
                value={effectiveBindMode}
                disabled={configuringServer}
                aria-label={t('agent.harness.localTrigger.bindModeAria')}
                onChange={(e) =>
                  void handleSelectBindMode(e.target.value as BotWebhookBindMode)
                }
                className="h-7 rounded-md border border-line bg-surface-4 px-2 text-xs text-ink focus:border-primary focus:outline-none disabled:opacity-50"
              >
                <option value="loopback">
                  {t('agent.harness.localTrigger.bindLoopback')}
                </option>
                <option value="lan">{t('agent.harness.localTrigger.bindLan')}</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            disabled={!desktopRuntime || configuringServer}
            aria-pressed={desktopRuntime && serverStatus.running}
            title={
              desktopRuntime
                ? undefined
                : t('agent.harness.localTrigger.desktopOnlyBtnTitle')
            }
            onClick={() => void handleToggleServer()}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition disabled:opacity-50 ${
              desktopRuntime && serverStatus.running
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300'
                : 'border-line bg-surface-4 text-ink-2 hover:bg-fill-hover hover:text-ink'
            }`}
          >
            {configuringServer ? (
              <Loader2
                size={12}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <Power size={12} aria-hidden="true" />
            )}
            <span>
              {configuringServer
                ? t('agent.harness.localTrigger.listenerBusyBtn')
                : desktopRuntime && serverStatus.running
                  ? t('agent.harness.localTrigger.listenerStopBtn')
                  : t('agent.harness.localTrigger.listenerStartBtn')}
            </span>
          </button>
        </div>

        {desktopRuntime && safeBaseUrl ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-2">
            <span className="text-xs text-ink-3">
              {t('agent.harness.localTrigger.baseUrlLabel')}
            </span>
            <code className="max-w-full break-all rounded-md border border-line bg-surface-4 px-2 py-0.5 font-mono text-xs text-ink">
              {safeBaseUrl}
            </code>
            <button
              type="button"
              onClick={() =>
                void copyToClipboard(
                  'base-url',
                  safeBaseUrl,
                  'agent.harness.localTrigger.toastUrlCopied',
                )
              }
              className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
            >
              {copiedId === 'base-url' ? (
                <Check
                  size={11}
                  className="text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
              ) : (
                <Copy size={11} aria-hidden="true" />
              )}
              <span>
                {copiedId === 'base-url'
                  ? t('agent.harness.localTrigger.btnCopied')
                  : t('agent.harness.localTrigger.btnCopyBaseUrl')}
              </span>
            </button>
          </div>
        ) : null}

        {effectiveBindMode === 'lan' ? (
          <p className="flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/[0.08] px-2.5 py-2 text-xs leading-5 text-amber-700 dark:text-amber-300">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{t('agent.harness.localTrigger.lanWarning')}</span>
          </p>
        ) : null}

        {!desktopRuntime ? (
          <p className="flex items-start gap-1.5 rounded-md border border-line bg-surface-3/70 px-2.5 py-2 text-xs leading-5 text-ink-2">
            <Info size={13} className="mt-0.5 shrink-0 text-ink-3" aria-hidden="true" />
            <span>{t('agent.harness.localTrigger.webPreviewNotice')}</span>
          </p>
        ) : null}
      </div>

      {/* Desktop Refresh Error Retry Bar */}
      {desktopRuntime && loadFailed ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle size={13} aria-hidden="true" />
            {t('agent.harness.localTrigger.loadFailed')}
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runDesktopRefresh(normalizedScope, normalizedBotId)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-500/35 bg-surface-4 px-2 text-xs font-medium text-ink transition hover:bg-fill-hover disabled:opacity-50"
          >
            <RefreshCw size={11} aria-hidden="true" />
            <span>{t('agent.harness.localTrigger.btnRetry')}</span>
          </button>
        </div>
      ) : null}

      {/* Volatile One-Time Sender Key Banner */}
      {onceKey ? (
        <div
          data-testid="harness-webhook-once-key"
          role="status"
          aria-live="polite"
          className="mb-3 space-y-2.5 rounded-lg border border-amber-500/40 bg-amber-500/[0.09] p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <KeyRound
                size={14}
                className="shrink-0 text-amber-700 dark:text-amber-300"
                aria-hidden="true"
              />
              <span className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                {t('agent.harness.localTrigger.onceKeyTitle')}
              </span>
              <span className="inline-flex max-w-[180px] truncate items-center rounded-full bg-surface-4/80 px-2 py-0.5 text-2xs font-medium text-ink">
                {safeDisplayText(onceKey.name)}
              </span>
            </div>
          </div>

          <p className="text-xs leading-5 text-ink-2">
            {t('agent.harness.localTrigger.onceKeyDesc')}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-[160px] flex-1 break-all rounded-md border border-amber-500/30 bg-surface-4 px-2.5 py-1.5 font-mono text-xs text-ink select-all">
              {onceKeyVisible ? onceKey.key : MASKED_ONCE_KEY}
            </code>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={onceKeyVisible}
                onClick={() => setOnceKeyVisible((prev) => !prev)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink"
              >
                {onceKeyVisible ? (
                  <EyeOff size={12} aria-hidden="true" />
                ) : (
                  <Eye size={12} aria-hidden="true" />
                )}
                <span>
                  {onceKeyVisible
                    ? t('agent.harness.localTrigger.onceKeyHide')
                    : t('agent.harness.localTrigger.onceKeyShow')}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(
                    'once-key',
                    onceKey.key,
                    'agent.harness.localTrigger.toastKeyCopied',
                  )
                }
                className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover"
              >
                {copiedId === 'once-key' ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                <span>
                  {copiedId === 'once-key'
                    ? t('agent.harness.localTrigger.btnCopied')
                    : t('agent.harness.localTrigger.onceKeyCopy')}
                </span>
              </button>

              <button
                type="button"
                onClick={handleClearOnceKey}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/40 bg-surface-4 px-2.5 text-xs font-medium text-ink transition hover:bg-fill-hover"
              >
                <X size={12} aria-hidden="true" />
                <span>{t('agent.harness.localTrigger.onceKeyClear')}</span>
              </button>
            </div>
          </div>

          {onceKey.endpointUrl ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-amber-500/20 pt-2">
              <span className="text-xs text-ink-3">
                {t('agent.harness.localTrigger.onceKeyEndpointLabel')}
              </span>
              <code className="max-w-full break-all rounded-md border border-line bg-surface-4 px-2 py-0.5 font-mono text-xs text-ink">
                {onceKey.endpointUrl}
              </code>
              <button
                type="button"
                onClick={() => {
                  if (!onceKey.endpointUrl) return;
                  void copyToClipboard(
                    'once-endpoint',
                    onceKey.endpointUrl,
                    'agent.harness.localTrigger.toastUrlCopied',
                  );
                }}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
              >
                {copiedId === 'once-endpoint' ? (
                  <Check
                    size={11}
                    className="text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy size={11} aria-hidden="true" />
                )}
                <span>
                  {copiedId === 'once-endpoint'
                    ? t('agent.harness.localTrigger.btnCopied')
                    : t('agent.harness.localTrigger.btnCopyEndpoint')}
                </span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Collapsible Create Trigger Form */}
      {formOpen && normalizedBotId ? (
        <form
          aria-label={t('agent.harness.localTrigger.formAria')}
          onSubmit={(e) => void handleSubmitCreate(e)}
          className="mb-3 space-y-2.5 rounded-lg border border-line bg-surface-2/80 p-3.5"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">
                {t('agent.harness.localTrigger.fieldName')}
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                maxLength={MAX_WEBHOOK_NAME_CHARS}
                disabled={creating}
                autoComplete="off"
                placeholder={t('agent.harness.localTrigger.fieldNamePlaceholder')}
                className="h-8 w-full rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none disabled:opacity-50"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">
                {t('agent.harness.localTrigger.fieldSlug')}
              </span>
              <input
                type="text"
                value={slug}
                onChange={(e) => handleSlugChange(e.target.value)}
                maxLength={MAX_WEBHOOK_SLUG_CHARS}
                disabled={creating}
                autoComplete="off"
                placeholder={t('agent.harness.localTrigger.fieldSlugPlaceholder')}
                className="h-8 w-full rounded-md border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none disabled:opacity-50"
              />
              <span className="block text-xs text-ink-3">
                {t('agent.harness.localTrigger.fieldSlugHint')}
              </span>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink">
              {t('agent.harness.localTrigger.fieldAllowed')}
            </span>
            <input
              type="text"
              value={allowedFieldsInput}
              onChange={(e) => setAllowedFieldsInput(e.target.value)}
              disabled={creating}
              autoComplete="off"
              placeholder={t('agent.harness.localTrigger.fieldAllowedPlaceholder')}
              className="h-8 w-full rounded-md border border-line bg-surface-4 px-2.5 font-mono text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none disabled:opacity-50"
            />
            <span className="block text-xs text-ink-3 tabular-nums">
              {t('agent.harness.localTrigger.fieldAllowedHint', {
                max: MAX_WEBHOOK_FIELDS,
                count: parsedFieldsPreview.length,
              })}
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink">
              {t('agent.harness.localTrigger.fieldPrompt')}
            </span>
            <textarea
              rows={3}
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              maxLength={MAX_WEBHOOK_PROMPT_CHARS}
              disabled={creating}
              placeholder={t('agent.harness.localTrigger.fieldPromptPlaceholder')}
              className="w-full resize-y rounded-md border border-line bg-surface-4 px-2.5 py-2 text-xs leading-5 text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none disabled:opacity-50"
            />
          </label>

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={creating}
              onClick={() => setFormOpen(false)}
              className="inline-flex h-7 items-center rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              {t('agent.harness.localTrigger.btnCancel')}
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
            >
              {creating ? (
                <Loader2
                  size={12}
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              <span>
                {creating
                  ? t('agent.harness.localTrigger.btnSubmitting')
                  : t('agent.harness.localTrigger.btnSubmit')}
              </span>
            </button>
          </div>
        </form>
      ) : null}

      {/* Trigger List */}
      {!normalizedBotId ? (
        <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
          {t('agent.harness.localTrigger.noBot')}
        </p>
      ) : botWebhooks.length === 0 && loading ? (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2/60 px-3.5 py-3 text-xs text-ink-3">
          <Loader2
            size={13}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span>{t('agent.harness.localTrigger.loading')}</span>
        </div>
      ) : botWebhooks.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
          {t('agent.harness.localTrigger.empty')}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {botWebhooks.map((rec) => {
            const safeName = safeDisplayText(rec.name);
            const safePreview = safeDisplayText(rec.maskedKeyPreview);
            const endpointUrl = buildWebhookEndpointUrl(serverStatus.baseUrl, rec.id);
            const isToggling = togglingId === rec.id;
            const isProbing = probingId === rec.id;
            const isRotating = rotatingId === rec.id;
            const isDeleting = deletingId === rec.id;
            const isConfirmRotate =
              confirmAction?.webhookId === rec.id && confirmAction.kind === 'rotate';
            const isConfirmDelete =
              confirmAction?.webhookId === rec.id && confirmAction.kind === 'delete';
            const isScaffoldOpen = scaffoldOpenId === rec.id;
            const cardBusy = isToggling || isProbing || isRotating || isDeleting;
            const copyUrlKey = `endpoint-${rec.id}`;
            const copyFileKey = `scaffold-${rec.id}-${scaffoldTab}`;
            const activeCode =
              isScaffoldOpen && activeScaffold ? activeScaffold[scaffoldTab] : '';

            return (
              <article
                key={rec.id}
                data-testid="harness-webhook-card"
                className="space-y-2.5 rounded-lg border border-line bg-surface-2/70 p-3.5"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-ink">
                        {safeName}
                      </span>
                      <span className="inline-flex items-center rounded-full bg-fill-2 px-2 py-0.5 font-mono text-2xs font-medium text-ink-2">
                        /{rec.slug}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium ${
                          rec.enabled
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-fill-2 text-ink-3'
                        }`}
                      >
                        {rec.enabled
                          ? t('agent.harness.localTrigger.statusEnabled')
                          : t('agent.harness.localTrigger.statusPaused')}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-3 tabular-nums">
                      <span className="font-mono">
                        {t('agent.harness.localTrigger.metaKeyPreview', {
                          preview: safePreview,
                        })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t('agent.harness.localTrigger.metaCount', {
                          count: rec.triggerCount,
                        })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t('agent.harness.localTrigger.metaLastTriggered', {
                          time: formatTimestamp(rec.lastTriggeredAt),
                        })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t('agent.harness.localTrigger.metaLastProbed', {
                          time: formatTimestamp(rec.lastProbedAt),
                        })}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={cardBusy}
                    aria-pressed={rec.enabled}
                    onClick={() => void handleToggleEnabled(rec)}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition disabled:opacity-50 ${
                      rec.enabled
                        ? 'border-line bg-surface-4 text-ink-2 hover:bg-fill-hover hover:text-ink'
                        : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300'
                    }`}
                  >
                    {isToggling ? (
                      <Loader2
                        size={12}
                        className="animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : (
                      <Power size={12} aria-hidden="true" />
                    )}
                    <span>
                      {rec.enabled
                        ? t('agent.harness.localTrigger.btnPause')
                        : t('agent.harness.localTrigger.btnEnable')}
                    </span>
                  </button>
                </div>

                {/* Endpoint URL Row */}
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-line-soft bg-surface-3/70 px-2.5 py-1.5">
                  <span className="shrink-0 text-xs text-ink-3">
                    {t('agent.harness.localTrigger.endpointLabel')}
                  </span>
                  {endpointUrl ? (
                    <>
                      <code className="min-w-0 flex-1 break-all font-mono text-xs text-ink">
                        {endpointUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() =>
                          void copyToClipboard(
                            copyUrlKey,
                            endpointUrl,
                            'agent.harness.localTrigger.toastUrlCopied',
                          )
                        }
                        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
                      >
                        {copiedId === copyUrlKey ? (
                          <Check
                            size={11}
                            className="text-emerald-600 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                        ) : (
                          <Copy size={11} aria-hidden="true" />
                        )}
                        <span>
                          {copiedId === copyUrlKey
                            ? t('agent.harness.localTrigger.btnCopied')
                            : t('agent.harness.localTrigger.btnCopyEndpoint')}
                        </span>
                      </button>
                    </>
                  ) : (
                    <span className="text-xs text-ink-3">
                      {t('agent.harness.localTrigger.endpointPausedHint')}
                    </span>
                  )}
                </div>

                {/* Allowed Fields Chips */}
                {rec.allowedFields.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-3">
                      {t('agent.harness.localTrigger.allowedLabel')}
                    </span>
                    {rec.allowedFields.map((field) => (
                      <code
                        key={field}
                        className="rounded-md border border-line bg-surface-4 px-1.5 py-0.5 font-mono text-xs text-ink-2"
                      >
                        {field}
                      </code>
                    ))}
                  </div>
                ) : null}

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    disabled={cardBusy}
                    onClick={() => void handleProbe(rec)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                  >
                    {isProbing ? (
                      <Loader2
                        size={12}
                        className="animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : (
                      <Activity size={12} aria-hidden="true" />
                    )}
                    <span>
                      {isProbing
                        ? t('agent.harness.localTrigger.btnProbing')
                        : t('agent.harness.localTrigger.btnProbe')}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={cardBusy}
                    onClick={() =>
                      setConfirmAction((prev) =>
                        prev?.webhookId === rec.id && prev.kind === 'rotate'
                          ? null
                          : { webhookId: rec.id, kind: 'rotate' },
                      )
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    <span>
                      {isRotating
                        ? t('agent.harness.localTrigger.btnRotating')
                        : t('agent.harness.localTrigger.btnRotate')}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-expanded={isScaffoldOpen}
                    onClick={() => handleToggleScaffold(rec.id)}
                    className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition ${
                      isScaffoldOpen
                        ? 'border-primary/40 bg-primary-light text-primary'
                        : 'border-line bg-surface-4 text-ink-2 hover:bg-fill-hover hover:text-ink'
                    }`}
                  >
                    <Code2 size={12} aria-hidden="true" />
                    <span>
                      {isScaffoldOpen
                        ? t('agent.harness.localTrigger.btnScaffoldClose')
                        : t('agent.harness.localTrigger.btnScaffold')}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={cardBusy}
                    onClick={() =>
                      setConfirmAction((prev) =>
                        prev?.webhookId === rec.id && prev.kind === 'delete'
                          ? null
                          : { webhookId: rec.id, kind: 'delete' },
                      )
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface-4 px-2.5 text-xs font-medium text-rose-600 transition hover:border-rose-500/35 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-400"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>
                      {isDeleting
                        ? t('agent.harness.localTrigger.btnDeleting')
                        : t('agent.harness.localTrigger.btnDelete')}
                    </span>
                  </button>
                </div>

                {/* Inline 2-Step Confirm: Rotate Key */}
                {isConfirmRotate ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    <span>{t('agent.harness.localTrigger.confirmRotatePrompt')}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isRotating}
                        onClick={() => setConfirmAction(null)}
                        className="inline-flex h-6 items-center rounded-md border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                      >
                        {t('agent.harness.localTrigger.btnCancel')}
                      </button>
                      <button
                        type="button"
                        disabled={isRotating}
                        onClick={() => void handleConfirmRotate(rec)}
                        className="inline-flex h-6 items-center gap-1 rounded-md bg-amber-600 px-2.5 text-xs font-medium text-white transition hover:bg-amber-700 disabled:opacity-50"
                      >
                        {isRotating ? (
                          <Loader2
                            size={11}
                            className="animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                        ) : null}
                        <span>{t('agent.harness.localTrigger.confirmRotateBtn')}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Inline 2-Step Confirm: Delete */}
                {isConfirmDelete ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-500/35 bg-rose-500/[0.07] px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    <span>
                      {t('agent.harness.localTrigger.confirmDeletePrompt', {
                        name: safeName,
                      })}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => setConfirmAction(null)}
                        className="inline-flex h-6 items-center rounded-md border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                      >
                        {t('agent.harness.localTrigger.btnCancel')}
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void handleConfirmDelete(rec)}
                        className="inline-flex h-6 items-center gap-1 rounded-md bg-rose-600 px-2.5 text-xs font-medium text-white transition hover:bg-rose-700 disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2
                            size={11}
                            className="animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                        ) : null}
                        <span>{t('agent.harness.localTrigger.confirmDeleteBtn')}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Inline Zero-Secret Remote Control Page Scaffold (`make-bot-ui`) */}
                {isScaffoldOpen && activeScaffold ? (
                  <div className="space-y-2.5 rounded-lg border border-line bg-surface-3 p-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink">
                          {t('agent.harness.localTrigger.scaffoldTitle')}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void copyToClipboard(
                              copyFileKey,
                              activeCode,
                              'agent.harness.localTrigger.toastFileCopied',
                              { blockIfSecret: true },
                            )
                          }
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-4 px-2 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink"
                        >
                          {copiedId === copyFileKey ? (
                            <Check
                              size={11}
                              className="text-emerald-600 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <Copy size={11} aria-hidden="true" />
                          )}
                          <span>
                            {copiedId === copyFileKey
                              ? t('agent.harness.localTrigger.btnCopied')
                              : t('agent.harness.localTrigger.scaffoldCopyBtn')}
                          </span>
                        </button>
                      </div>
                      <p className="text-xs leading-5 text-ink-3">
                        {t('agent.harness.localTrigger.scaffoldSafetyNote')}
                      </p>
                    </div>

                    <div
                      role="tablist"
                      aria-label={t('agent.harness.localTrigger.scaffoldTabsAria')}
                      className="flex flex-wrap items-center gap-1 border-b border-line pb-2"
                    >
                      {SCAFFOLD_TABS.map((tab) => {
                        const selected = scaffoldTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={selected}
                            onClick={() => setScaffoldTab(tab.id)}
                            className={`inline-flex h-7 items-center rounded-md px-2.5 font-mono text-xs font-medium transition ${
                              selected
                                ? 'bg-primary text-white'
                                : 'border border-line bg-surface-4 text-ink-2 hover:bg-fill-hover hover:text-ink'
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    <pre
                      role="tabpanel"
                      className="max-h-72 overflow-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-xs leading-5 text-ink"
                    >
                      <code>{activeCode}</code>
                    </pre>

                    <div className="space-y-1 rounded-md border border-line-soft bg-surface-2/70 p-2.5">
                      <p className="text-xs font-medium text-ink">
                        {t('agent.harness.localTrigger.scaffoldStepsTitle')}
                      </p>
                      <ol className="list-decimal space-y-1 pl-4 text-xs leading-5 text-ink-2">
                        <li>{t('agent.harness.localTrigger.scaffoldStep1')}</li>
                        <li>
                          {t('agent.harness.localTrigger.scaffoldStep2', {
                            port: DEFAULT_BOT_UI_PORT,
                          })}
                        </li>
                        <li>
                          {t('agent.harness.localTrigger.scaffoldStep3', {
                            port: DEFAULT_BOT_UI_PORT,
                            slug: rec.slug,
                          })}
                        </li>
                        <li>
                          {t('agent.harness.localTrigger.scaffoldStep4', {
                            port: DEFAULT_BOT_UI_PORT,
                          })}
                        </li>
                      </ol>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default HarnessWebhookSection;
