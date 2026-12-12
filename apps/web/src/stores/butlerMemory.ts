import { create } from 'zustand';
import { t } from '../i18n';
import { LOCAL_ACCOUNT_OWNER } from '../lib/accountScope';
import { formatSoulAndMemoryPreamble } from '../lib/butlerMemoryMarkdown';
import { getServerBase, isTauriRuntime } from '../lib/client';
import { captureButlerAccountGeneration } from '../platform/butlerAccountReady';
import {
  butlerAssistantDigestDelete,
  butlerAssistantDigestList,
  butlerAssistantDigestSave,
  butlerMemoryClearScope,
  butlerMemoryDelete,
  butlerMemoryList,
  butlerMemoryMarkRecalled,
  butlerMemoryUpsert,
  readButlerMemoryMarkdown,
  type ButlerAssistantDigest,
  type ButlerAssistantDigestInput,
  type ButlerAssistantDigestKind,
  type ButlerMemoryCategory,
  type ButlerMemoryEntry,
  type ButlerMemorySourceKind,
  type ButlerMemoryUpsertInput,
} from '../platform/desktopCommands';
import { useAuth } from './auth';

const MEMORY_STORAGE_PREFIX = 'rcx-butler-memory-v1';
const PAUSED_STORAGE_PREFIX = 'rcx-butler-memory-paused-v1';

interface SecretPatternRule {
  label: string;
  regex: RegExp;
}

const SECRET_PATTERN_RULES: SecretPatternRule[] = [
  { label: 'Private Key', regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i },
  { label: 'API Secret Key (sk-)', regex: /\bsk-(?:proj-|ant-api\d*-)?[A-Za-z0-9_-]{16,}\b/ },
  { label: 'GitHub Token (ghp_/gho_/github_pat_)', regex: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'Slack Token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { label: 'Bearer Token', regex: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i },
  {
    get label() { return t('agent.memory.secretPlaintext'); },
    regex: /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|private[_-]?key|pat|password)\s*[:=]\s*['"]?[A-Za-z0-9._~+/-]{12,}['"]?/i,
  },
];

export interface SecretValidationResult {
  ok: boolean;
  matchedLabel?: string;
  reason?: string;
}

/**
 * 校验文本中是否包含 API Key、PAT、Bearer Token 或私钥等敏感凭据，防止写入长期记忆。
 */
export function validateMemoryNoSecrets(text: string): SecretValidationResult {
  if (!text) return { ok: true };
  for (const rule of SECRET_PATTERN_RULES) {
    if (rule.regex.test(text)) {
      return {
        ok: false,
        matchedLabel: rule.label,
        reason: t('agent.memory.secretDetected', { label: rule.label }),
      };
    }
  }
  return { ok: true };
}

export function resolveButlerAccountScope(): string {
  try {
    const user = useAuth.getState().user;
    if (!user?._id || user._id === 'local-user') {
      return LOCAL_ACCOUNT_OWNER;
    }
    const base = getServerBase() || 'same-origin';
    return `${user._id}@${base}`;
  } catch {
    return LOCAL_ACCOUNT_OWNER;
  }
}

function normalizeWorkspacePath(path: string | null | undefined): string {
  if (!path) return '';
  return path.trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

interface PersistedMemoryFallback {
  memories: ButlerMemoryEntry[];
  digests: ButlerAssistantDigest[];
}

function storageKeyForScope(scope: string): string {
  return `${MEMORY_STORAGE_PREFIX}:${scope || LOCAL_ACCOUNT_OWNER}`;
}

function pausedKeyForScope(scope: string): string {
  return `${PAUSED_STORAGE_PREFIX}:${scope || LOCAL_ACCOUNT_OWNER}`;
}

function loadPausedFlag(scope: string): boolean {
  try {
    return localStorage.getItem(pausedKeyForScope(scope)) === '1';
  } catch {
    return false;
  }
}

function savePausedFlag(scope: string, paused: boolean): void {
  try {
    if (paused) {
      localStorage.setItem(pausedKeyForScope(scope), '1');
    } else {
      localStorage.removeItem(pausedKeyForScope(scope));
    }
  } catch {
    /* ignore storage unavailable */
  }
}

function loadFallbackStore(scope: string): PersistedMemoryFallback {
  try {
    const raw = localStorage.getItem(storageKeyForScope(scope));
    if (!raw) return { memories: [], digests: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedMemoryFallback>;
    return {
      memories: Array.isArray(parsed.memories) ? parsed.memories : [],
      digests: Array.isArray(parsed.digests) ? parsed.digests : [],
    };
  } catch {
    return { memories: [], digests: [] };
  }
}

function saveFallbackStore(scope: string, data: PersistedMemoryFallback): void {
  try {
    localStorage.setItem(storageKeyForScope(scope), JSON.stringify(data));
  } catch {
    /* ignore storage quota */
  }
}

const han = /\p{Script=Han}/u;
const wordSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;
const filler = /^(?:请问|帮我|一下|这个|那个|怎样|这样|什么|怎么|如何|需要|确认|可以|能否|是否|应该|一下子|我们|你们|他们|我的|还有|告诉|哪些|哪个|之前|之后|今天|明天|现在|时候|有关|相关)$/u;

function tokenizeQuery(query: string): string[] {
  const text = query.toLowerCase();
  const words = wordSegmenter && han.test(text)
    ? Array.from(wordSegmenter.segment(text), (word) => word.isWordLike ? word.segment : '')
    : text.split(/[\s,，。；;:/\\|()\[\]{}"'<>？！?!]+/);
  return [...new Set(words.filter((word) => word.length >= 2 && !filler.test(word)))];
}

function isSelectedMemoryScope(scope: string): boolean {
  const auth = useAuth.getState();
  // The vault can be read by explicit scope during bootstrap, before a principal exists.
  return (!auth.user && !auth.localMode && auth.status === 'boot') || scope === resolveButlerAccountScope();
}

export interface ButlerMarkdownVaultEntry {
  soulContent: string;
  memoryContent: string;
  loadedAt: number;
}

export interface MemoryRecallPromptOptions {
  soulMarkdown?: string | null;
  memoryMarkdown?: string | null;
  accountScope?: string;
  includeCachedVault?: boolean;
}

/**
 * Builds the live `SOUL.md` + `MEMORY.md` reference-note preamble using the DP1
 * injection-hardened formatter from `lib/butlerMemoryMarkdown`.
 */
export function buildButlerSoulMemoryPreamble(
  soulMarkdown?: string | null,
  memoryMarkdown?: string | null,
): string {
  return formatSoulAndMemoryPreamble(soulMarkdown ?? '', memoryMarkdown ?? '');
}

/**
 * Builds the active scope's cached `SOUL.md` + `MEMORY.md` preamble when memory
 * injection is not paused and the vault cache has non-empty content.
 */
export function getActiveButlerSoulMemoryPreamble(scope?: string): string {
  try {
    const state = useButlerMemory.getState();
    const activeScope = state.accountScope || resolveButlerAccountScope();
    const targetScope = scope?.trim() || activeScope;
    if (targetScope !== activeScope || targetScope !== resolveButlerAccountScope() || state.memoryPaused) return '';
    const cached = state.getMarkdownVault(activeScope);
    if (!cached) return '';
    return buildButlerSoulMemoryPreamble(cached.soulContent, cached.memoryContent);
  } catch {
    return '';
  }
}

export function formatMemoryRecallPromptBlock(
  entries: readonly ButlerMemoryEntry[],
  options?: MemoryRecallPromptOptions,
): string {
  const current = useButlerMemory.getState();
  const scope = options?.accountScope?.trim() || current.accountScope;
  if (current.memoryPaused || current.accountScope !== scope || !isSelectedMemoryScope(scope)) return '';
  const cachedVault = options?.includeCachedVault === false ? null : current.getMarkdownVault(scope);
  const resolvedSoul = options?.soulMarkdown === undefined ? cachedVault?.soulContent : options.soulMarkdown;
  const resolvedMemory = options?.memoryMarkdown === undefined ? cachedVault?.memoryContent : options.memoryMarkdown;
  const preamble = buildButlerSoulMemoryPreamble(resolvedSoul, resolvedMemory);
  const currentEntries = entries.filter((entry) =>
    (!entry.accountScope || entry.accountScope === scope) && isMemoryCurrent(entry));
  const memoryBlock = currentEntries.length === 0
    ? ''
    : [
        '<rocketx_long_term_memory>',
        t('agent.memory.promptIntro1'),
        t('agent.memory.promptIntro2'),
        ...currentEntries.map((entry) => {
          const scopeTag = entry.workspaceRoot ? t('agent.memory.scopeWorkspace', { path: entry.workspaceRoot }) : t('agent.memory.scopeGlobal');
          const source = `${entry.sourceKind}${entry.sourceRef ? ` / ${entry.sourceRef}` : ''}`;
          return t('agent.memory.promptEntry', { category: entry.category, scopeTag, title: entry.title, content: entry.content, source });
        }),
        '</rocketx_long_term_memory>',
      ].join('\n');

  if (preamble && memoryBlock) {
    return `${preamble}\n\n${memoryBlock}`;
  }
  return preamble || memoryBlock;
}

export function isMemoryCurrent(entry: ButlerMemoryEntry, now = Date.now()): boolean {
  return entry.enabled && !entry.supersededBy && (entry.expiresAt == null || entry.expiresAt > now);
}

export function isMemoryInWorkspace(entry: ButlerMemoryEntry, workspaceRoot?: string | null): boolean {
  const entryWs = normalizeWorkspacePath(entry.workspaceRoot);
  return !entryWs || entryWs === normalizeWorkspacePath(workspaceRoot);
}

export type MemoryUpsertPayload = Omit<ButlerMemoryUpsertInput, 'accountScope'> & {
  accountScope?: string;
};

export type AssistantDigestSavePayload = Omit<ButlerAssistantDigestInput, 'accountScope'> & {
  accountScope?: string;
};

export interface ButlerMemoryState {
  accountScope: string;
  memories: ButlerMemoryEntry[];
  digests: ButlerAssistantDigest[];
  markdownVaultByScope: Record<string, ButlerMarkdownVaultEntry>;
  memoryPaused: boolean;
  hydrated: boolean;
  loading: boolean;
  lastError: string | null;

  setAccountScope: (accountScope: string) => void;
  setMemoryPaused: (paused: boolean) => void;
  hydrateMarkdownVault: (scope?: string) => Promise<ButlerMarkdownVaultEntry | null>;
  setMarkdownVaultSnapshot: (scope: string, soulContent: string, memoryContent: string) => void;
  getMarkdownVault: (scope?: string) => ButlerMarkdownVaultEntry | null;
  hydrate: (options?: { accountScope?: string }) => Promise<void>;
  upsertMemory: (input: MemoryUpsertPayload) => Promise<ButlerMemoryEntry>;
  correctMemory: (id: string, correction: Partial<Pick<MemoryUpsertPayload, 'title' | 'content' | 'category' | 'tags' | 'workspaceRoot' | 'pinned'>>) => Promise<ButlerMemoryEntry>;
  expireMemory: (id: string) => Promise<ButlerMemoryEntry>;
  deleteMemory: (id: string) => Promise<boolean>;
  togglePin: (id: string) => Promise<ButlerMemoryEntry>;
  toggleEnabled: (id: string) => Promise<ButlerMemoryEntry>;
  clearScope: (accountScope?: string) => Promise<number>;
  saveDigest: (input: AssistantDigestSavePayload) => Promise<ButlerAssistantDigest>;
  deleteDigest: (id: string) => Promise<boolean>;
  recallRelevantMemories: (options: {
    query?: string;
    workspaceRoot?: string | null;
    category?: ButlerMemoryCategory;
    limit?: number;
  }) => Promise<ButlerMemoryEntry[]>;
}

const initialScope = resolveButlerAccountScope();
const initialFallback = loadFallbackStore(initialScope);

export const useButlerMemory = create<ButlerMemoryState>((set, get) => ({
  accountScope: initialScope,
  memories: initialFallback.memories,
  digests: initialFallback.digests,
  markdownVaultByScope: {},
  memoryPaused: loadPausedFlag(initialScope),
  hydrated: !isTauriRuntime(),
  loading: false,
  lastError: null,

  setAccountScope: (accountScope) => {
    const scope = accountScope.trim() || LOCAL_ACCOUNT_OWNER;
    const paused = loadPausedFlag(scope);
    if (!isTauriRuntime()) {
      const fallback = loadFallbackStore(scope);
      set({
        accountScope: scope,
        memories: fallback.memories,
        digests: fallback.digests,
        memoryPaused: paused,
        hydrated: true,
        lastError: null,
      });
      return;
    }
    set({ accountScope: scope, memories: [], digests: [], memoryPaused: paused, hydrated: false, lastError: null });
  },

  setMemoryPaused: (paused) => {
    const scope = get().accountScope;
    savePausedFlag(scope, paused);
    set({ memoryPaused: paused });
  },

  hydrateMarkdownVault: async (scope) => {
    const activeScope = get().accountScope || resolveButlerAccountScope();
    const targetScope = scope?.trim() || activeScope;
    if (targetScope !== activeScope) {
      return null;
    }
    if (!isTauriRuntime()) {
      return get().markdownVaultByScope[targetScope] ?? null;
    }
    try {
      const snap = await readButlerMemoryMarkdown(targetScope);
      if (get().accountScope !== targetScope) return null;
      const entry: ButlerMarkdownVaultEntry = {
        soulContent: snap.soulContent ?? '',
        memoryContent: snap.memoryContent ?? '',
        loadedAt: snap.lastUpdatedAt || Date.now(),
      };
      set((state) => ({
        markdownVaultByScope: {
          ...state.markdownVaultByScope,
          [targetScope]: entry,
        },
      }));
      return entry;
    } catch {
      return get().markdownVaultByScope[targetScope] ?? null;
    }
  },

  setMarkdownVaultSnapshot: (scope, soulContent, memoryContent) => {
    const targetScope = scope.trim() || get().accountScope || resolveButlerAccountScope();
    const entry: ButlerMarkdownVaultEntry = {
      soulContent: soulContent ?? '',
      memoryContent: memoryContent ?? '',
      loadedAt: Date.now(),
    };
    set((state) => ({
      markdownVaultByScope: {
        ...state.markdownVaultByScope,
        [targetScope]: entry,
      },
    }));
  },

  getMarkdownVault: (scope) => {
    const targetScope = scope?.trim() || get().accountScope || resolveButlerAccountScope();
    return get().markdownVaultByScope[targetScope] ?? null;
  },

  hydrate: async (options) => {
    const scope = options?.accountScope?.trim() || get().accountScope || resolveButlerAccountScope();
    const paused = loadPausedFlag(scope);
    if (!isTauriRuntime()) {
      const fallback = loadFallbackStore(scope);
      set({
        accountScope: scope,
        memories: fallback.memories,
        digests: fallback.digests,
        memoryPaused: paused,
        hydrated: true,
        loading: false,
        lastError: null,
      });
      return;
    }
    set({ accountScope: scope, memoryPaused: paused, loading: true, lastError: null });
    try {
      const [memories, digests, markdownSnap] = await Promise.all([
        butlerMemoryList({ accountScope: scope }),
        butlerAssistantDigestList({ accountScope: scope, limit: 100 }),
        readButlerMemoryMarkdown(scope).catch(() => null),
      ]);
      if (get().accountScope !== scope) return;
      set((state) => ({
        accountScope: scope,
        memories,
        digests,
        ...(markdownSnap
          ? {
              markdownVaultByScope: {
                ...state.markdownVaultByScope,
                [scope]: {
                  soulContent: markdownSnap.soulContent ?? '',
                  memoryContent: markdownSnap.memoryContent ?? '',
                  loadedAt: markdownSnap.lastUpdatedAt || Date.now(),
                },
              },
            }
          : {}),
        hydrated: true,
        loading: false,
        lastError: null,
      }));
    } catch (error) {
      if (get().accountScope !== scope) return;
      const message = error instanceof Error ? error.message : String(error);
      const fallback = loadFallbackStore(scope);
      set({
        accountScope: scope,
        memories: fallback.memories,
        digests: fallback.digests,
        hydrated: true,
        loading: false,
        lastError: message,
      });
    }
  },

  upsertMemory: async (input) => {
    const scope = input.accountScope?.trim() || get().accountScope || resolveButlerAccountScope();
    if (scope !== get().accountScope) throw new Error(t('agent.memory.crossAccountWrite'));
    const existingMemory = input.id ? get().memories.find((m) => m.id === input.id) : undefined;
    if (existingMemory?.supersededBy) throw new Error(t('agent.memory.superseded'));
    const superseded = input.supersedesId ? get().memories.find((m) => m.id === input.supersedesId && m.accountScope === scope) : undefined;
    if (input.supersedesId && (!superseded || superseded.supersededBy)) throw new Error(t('agent.memory.targetMissingOrSuperseded'));
    const titleCheck = validateMemoryNoSecrets(input.title);
    if (!titleCheck.ok) {
      throw new Error(titleCheck.reason);
    }
    const contentCheck = validateMemoryNoSecrets(input.content);
    if (!contentCheck.ok) {
      throw new Error(contentCheck.reason);
    }
    for (const tag of input.tags ?? []) {
      const tagCheck = validateMemoryNoSecrets(tag);
      if (!tagCheck.ok) {
        throw new Error(tagCheck.reason);
      }
    }

    const fullInput: ButlerMemoryUpsertInput = {
      ...input,
      accountScope: scope,
      title: input.title.trim(),
      content: input.content.trim(),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      workspaceRoot: input.workspaceRoot?.trim() || null,
      sourceRef: input.sourceRef?.trim() || null,
      pinned: input.pinned ?? false,
      confidence: input.sourceKind === 'workflow_report' && !existingMemory ? Math.min(input.confidence ?? 0.5, 0.5) : (input.confidence ?? 0.85),
      enabled: input.sourceKind === 'workflow_report' && !existingMemory ? false : (input.enabled ?? true),
      expiresAt: input.expiresAt === undefined ? existingMemory?.expiresAt ?? null : input.expiresAt,
    };

    if (!fullInput.title || !fullInput.content) {
      throw new Error(t('agent.memory.emptyTitleOrContent'));
    }

    if (isTauriRuntime()) {
      const saved = await butlerMemoryUpsert(fullInput);
      if (get().accountScope !== scope) return saved;
      set((state) => {
        const exists = state.memories.some((m) => m.id === saved.id);
        const memories = exists
          ? state.memories.map((m) => (m.id === saved.id ? saved : m))
          : [saved, ...state.memories];
        return { memories: memories.map((m) => m.id === input.supersedesId ? { ...m, enabled: false, supersededBy: saved.id } : m), lastError: null };
      });
      return saved;
    }

    const now = Date.now();
    const current = get();
    const existing = fullInput.id
      ? current.memories.find((m) => m.id === fullInput.id && m.accountScope === scope)
      : undefined;

    const entry: ButlerMemoryEntry = {
      id: existing?.id ?? fullInput.id ?? crypto.randomUUID(),
      accountScope: scope,
      category: fullInput.category,
      title: fullInput.title,
      content: fullInput.content,
      tags: fullInput.tags ?? [],
      workspaceRoot: fullInput.workspaceRoot ?? null,
      sourceKind: fullInput.sourceKind,
      sourceRef: fullInput.sourceRef ?? null,
      pinned: Boolean(fullInput.pinned),
      confidence: fullInput.confidence ?? 0.85,
      enabled: fullInput.enabled ?? true,
      recallCount: existing?.recallCount ?? 0,
      lastRecalledAt: existing?.lastRecalledAt ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      supersededBy: existing?.supersededBy ?? null,
      expiresAt: fullInput.expiresAt ?? null,
    };

    const updatedMemories = existing
      ? current.memories.map((m) => (m.id === entry.id ? entry : m))
      : [entry, ...current.memories];
    const nextMemories = updatedMemories.map((m) => m.id === input.supersedesId ? { ...m, enabled: false, supersededBy: entry.id, updatedAt: now } : m);
    set({ memories: nextMemories, lastError: null });
    saveFallbackStore(scope, { memories: nextMemories, digests: current.digests });
    return entry;
  },

  correctMemory: async (id, correction) => {
    const existing = get().memories.find((m) => m.id === id && m.accountScope === get().accountScope);
    if (!existing || existing.supersededBy) throw new Error(t('agent.memory.targetMissingOrSuperseded'));
    return get().upsertMemory({ ...existing, ...correction, id: undefined, supersedesId: existing.id, sourceKind: 'manual', sourceRef: existing.sourceRef ?? `${existing.sourceKind}:${existing.id}`, enabled: true, confidence: 1, expiresAt: null });
  },

  expireMemory: async (id) => {
    const existing = get().memories.find((m) => m.id === id && m.accountScope === get().accountScope);
    if (!existing) throw new Error(t('agent.memory.notFound'));
    return get().upsertMemory({ ...existing, expiresAt: Date.now(), enabled: false });
  },

  deleteMemory: async (id) => {
    const scope = get().accountScope;
    const assertGeneration = captureButlerAccountGeneration();
    if (isTauriRuntime()) {
      const removed = await butlerMemoryDelete(id, scope);
      assertGeneration();
      if (get().accountScope !== scope) throw new Error(t('agent.memory.accountSwitchedDelete'));
      if (removed) {
        set((state) => ({
          memories: state.memories.filter((m) => m.id !== id),
          lastError: null,
        }));
      }
      return removed;
    }
    const current = get();
    const nextMemories = current.memories.filter((m) => m.id !== id);
    const removed = nextMemories.length !== current.memories.length;
    if (removed) {
      set({ memories: nextMemories, lastError: null });
      saveFallbackStore(current.accountScope, {
        memories: nextMemories,
        digests: current.digests,
      });
    }
    return removed;
  },

  togglePin: async (id) => {
    const existing = get().memories.find((m) => m.id === id);
    if (!existing) {
      throw new Error(t('agent.memory.notFound'));
    }
    return get().upsertMemory({
      id: existing.id,
      accountScope: existing.accountScope,
      category: existing.category,
      title: existing.title,
      content: existing.content,
      tags: existing.tags,
      workspaceRoot: existing.workspaceRoot,
      sourceKind: existing.sourceKind,
      sourceRef: existing.sourceRef,
      pinned: !existing.pinned,
      confidence: existing.confidence,
      enabled: existing.enabled,
    });
  },

  toggleEnabled: async (id) => {
    const existing = get().memories.find((m) => m.id === id);
    if (!existing) {
      throw new Error(t('agent.memory.notFound'));
    }
    return get().upsertMemory({
      id: existing.id,
      accountScope: existing.accountScope,
      category: existing.category,
      title: existing.title,
      content: existing.content,
      tags: existing.tags,
      workspaceRoot: existing.workspaceRoot,
      sourceKind: existing.sourceKind,
      sourceRef: existing.sourceRef,
      pinned: existing.pinned,
      confidence: existing.confidence,
      enabled: !existing.enabled,
    });
  },

  clearScope: async (accountScope) => {
    const scope = accountScope?.trim() || get().accountScope;
    if (scope !== get().accountScope) throw new Error(t('agent.memory.crossAccountClear'));
    const assertGeneration = captureButlerAccountGeneration();
    if (isTauriRuntime()) {
      const count = await butlerMemoryClearScope(scope);
      assertGeneration();
      if (get().accountScope !== scope) throw new Error(t('agent.memory.accountSwitchedClear'));
      if (scope === get().accountScope) {
        set({ memories: [], lastError: null });
      }
      return count;
    }
    const current = get();
    if (scope === current.accountScope) {
      const count = current.memories.length;
      set({ memories: [], lastError: null });
      saveFallbackStore(scope, { memories: [], digests: current.digests });
      return count;
    }
    const stored = loadFallbackStore(scope);
    saveFallbackStore(scope, { memories: [], digests: stored.digests });
    return stored.memories.length;
  },

  saveDigest: async (input) => {
    const scope = input.accountScope?.trim() || get().accountScope || resolveButlerAccountScope();
    if (scope !== get().accountScope) throw new Error(t('agent.memory.crossAccountDigest'));
    const assertGeneration = captureButlerAccountGeneration();
    const fullInput: ButlerAssistantDigestInput = {
      ...input,
      accountScope: scope,
      metricsJson: input.metricsJson ?? '{}',
      actionItemsJson: input.actionItemsJson ?? '[]',
      relatedTodoId: input.relatedTodoId ?? null,
      relatedSessionId: input.relatedSessionId ?? null,
    };

    if (isTauriRuntime()) {
      const saved = await butlerAssistantDigestSave(fullInput);
      assertGeneration();
      if (get().accountScope !== scope) throw new Error(t('agent.memory.accountSwitchedDigestSave'));
      set((state) => {
        const exists = state.digests.some((d) => d.id === saved.id);
        const digests = exists
          ? state.digests.map((d) => (d.id === saved.id ? saved : d))
          : [saved, ...state.digests];
        return { digests, lastError: null };
      });
      return saved;
    }

    const now = Date.now();
    const current = get();
    const existing = fullInput.id
      ? current.digests.find((d) => d.id === fullInput.id && d.accountScope === scope)
      : undefined;

    const digest: ButlerAssistantDigest = {
      id: existing?.id ?? fullInput.id ?? crypto.randomUUID(),
      accountScope: scope,
      kind: fullInput.kind,
      dateKey: fullInput.dateKey,
      title: fullInput.title,
      summaryMd: fullInput.summaryMd,
      metricsJson: fullInput.metricsJson ?? '{}',
      actionItemsJson: fullInput.actionItemsJson ?? '[]',
      relatedTodoId: fullInput.relatedTodoId ?? null,
      relatedSessionId: fullInput.relatedSessionId ?? null,
      createdAt: existing?.createdAt ?? now,
    };

    const nextDigests = existing
      ? current.digests.map((d) => (d.id === digest.id ? digest : d))
      : [digest, ...current.digests];
    set({ digests: nextDigests, lastError: null });
    saveFallbackStore(scope, { memories: current.memories, digests: nextDigests });
    return digest;
  },

  deleteDigest: async (id) => {
    const scope = get().accountScope;
    const assertGeneration = captureButlerAccountGeneration();
    if (isTauriRuntime()) {
      const removed = await butlerAssistantDigestDelete(id, scope);
      assertGeneration();
      if (get().accountScope !== scope) throw new Error(t('agent.memory.accountSwitchedDigestDelete'));
      if (removed) {
        set((state) => ({
          digests: state.digests.filter((d) => d.id !== id),
          lastError: null,
        }));
      }
      return removed;
    }
    const current = get();
    const nextDigests = current.digests.filter((d) => d.id !== id);
    const removed = nextDigests.length !== current.digests.length;
    if (removed) {
      set({ digests: nextDigests, lastError: null });
      saveFallbackStore(current.accountScope, {
        memories: current.memories,
        digests: nextDigests,
      });
    }
    return removed;
  },

  recallRelevantMemories: async (options) => {
    const state = get();
    if (state.memoryPaused || !isSelectedMemoryScope(state.accountScope)) return [];

    const scope = state.accountScope;
    const assertGeneration = captureButlerAccountGeneration();
    const limit = Math.max(1, Math.min(20, options.limit ?? 6));
    const normalizedWs = normalizeWorkspacePath(options.workspaceRoot);
    const tokens = tokenizeQuery(options.query ?? '');
    const chinese = han.test(options.query ?? '');

    const candidates = state.memories.filter((entry) => {
      if (entry.accountScope !== scope) return false;
      if (!isMemoryCurrent(entry) || !isMemoryInWorkspace(entry, options.workspaceRoot)) return false;
      if (options.category && entry.category !== options.category) return false;
      return true;
    });

    const scored = candidates
      .map((entry) => {
        let score = entry.confidence * 10;
        if (entry.pinned) score += 50;
        const entryWs = normalizeWorkspacePath(entry.workspaceRoot);
        if (normalizedWs && entryWs === normalizedWs) score += 30;
        else if (!entryWs) score += 8;

        if (tokens.length > 0 || chinese) {
          const haystack = `${entry.title} ${entry.content} ${entry.tags.join(' ')}`.toLowerCase();
          let tokenHits = 0;
          for (const token of tokens) {
            if (haystack.includes(token)) tokenHits += 1;
          }
          if (!tokenHits && !entry.pinned && (chinese || !entryWs)) return { entry, score: 0 };
          score += tokenHits * 15;
        }
        return { entry, score };
      })
      .filter((item) => item.score > 0 || item.entry.pinned)
      .sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt)
      .slice(0, limit)
      .map((item) => item.entry);

    if (scored.length === 0) return [];

    const recalledIds = scored.map((item) => item.id);
    const idSet = new Set(recalledIds);
    const now = Date.now();

    set((current) => {
      const nextMemories = current.memories.map((entry) =>
        entry.accountScope === scope && idSet.has(entry.id)
          ? { ...entry, recallCount: entry.recallCount + 1, lastRecalledAt: now }
          : entry,
      );
      if (!isTauriRuntime()) {
        saveFallbackStore(current.accountScope, {
          memories: nextMemories,
          digests: current.digests,
        });
      }
      return { memories: nextMemories };
    });

    if (!isSelectedMemoryScope(scope) || get().accountScope !== scope || get().memoryPaused) return [];
    if (isTauriRuntime()) {
      await butlerMemoryMarkRecalled(recalledIds, scope).catch(() => undefined);
    }

    try {
      assertGeneration();
    } catch {
      return [];
    }
    if (!isSelectedMemoryScope(scope) || get().accountScope !== scope || get().memoryPaused) return [];
    const latest = new Map(get().memories.filter((entry) => entry.accountScope === scope && idSet.has(entry.id))
      .map((entry) => [entry.id, entry]));
    return recalledIds.map((id) => latest.get(id)).filter((entry): entry is ButlerMemoryEntry =>
      !!entry && isMemoryCurrent(entry) && isMemoryInWorkspace(entry, options.workspaceRoot));
  },
}));

export type {
  ButlerAssistantDigest,
  ButlerAssistantDigestInput,
  ButlerAssistantDigestKind,
  ButlerMemoryCategory,
  ButlerMemoryEntry,
  ButlerMemorySourceKind,
};
