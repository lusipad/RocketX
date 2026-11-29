import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2,
  RotateCcw,
  Save,
  ShieldAlert,
} from 'lucide-react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/client';
import {
  DEFAULT_SOUL_MARKDOWN,
  isBlockedByReaddGuard,
  memoryContentFingerprint,
  parseMemoryMarkdown,
  pruneExpiredTombstones,
  renderMemoryMarkdown,
  type MemoryTombstoneRecord,
} from '../lib/butlerMemoryMarkdown';
import {
  detectExternalTools,
  openInExternalTool,
  readButlerMemoryMarkdown,
  undoButlerMemoryMarkdown,
  writeButlerMemoryMarkdown,
  type ButlerMemoryMarkdownSnapshot,
} from '../platform/desktopCommands';
import { useButlerMemory, validateMemoryNoSecrets } from '../stores/butlerMemory';
import { toast } from '../stores/toast';

const TOMBSTONE_STORAGE_PREFIX = 'rcx-memory-tombstones-v1';

function loadTombstones(scope: string): MemoryTombstoneRecord[] {
  try {
    const raw = localStorage.getItem(`${TOMBSTONE_STORAGE_PREFIX}:${scope || 'local'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? pruneExpiredTombstones(parsed as MemoryTombstoneRecord[]) : [];
  } catch {
    return [];
  }
}

export function recordMemoryTombstone(scope: string, title: string, content: string): void {
  try {
    const existing = loadTombstones(scope);
    const fp = memoryContentFingerprint(title, content);
    const next = pruneExpiredTombstones([
      ...existing.filter((item) => item.fingerprint !== fp),
      { fingerprint: fp, title, deletedAt: Date.now() },
    ]);
    localStorage.setItem(`${TOMBSTONE_STORAGE_PREFIX}:${scope || 'local'}`, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export default function ButlerMemoryMarkdownPanel({
  accountScope,
}: {
  accountScope: string;
}) {
  const t = useT();
  const memories = useButlerMemory((s) => s.memories);
  const upsertMemory = useButlerMemory((s) => s.upsertMemory);
  const setMarkdownVaultSnapshot = useButlerMemory((s) => s.setMarkdownVaultSnapshot);

  const [expanded, setExpanded] = useState(false);
  const [activeDoc, setActiveDoc] = useState<'soul' | 'memory'>('memory');
  const [snapshot, setSnapshot] = useState<ButlerMemoryMarkdownSnapshot | null>(null);
  const [soulText, setSoulText] = useState(DEFAULT_SOUL_MARKDOWN);
  const [memoryText, setMemoryText] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [secretWarning, setSecretWarning] = useState<string | null>(null);

  const refreshFiles = useCallback(async () => {
    if (!isTauriRuntime()) {
      const cached = useButlerMemory.getState().getMarkdownVault(accountScope);
      const nextSoul = cached?.soulContent?.trim() ? cached.soulContent : DEFAULT_SOUL_MARKDOWN;
      const nextMemory = cached?.memoryContent?.trim() ? cached.memoryContent : renderMemoryMarkdown(memories);
      setSoulText(nextSoul);
      setMemoryText(nextMemory);
      setMarkdownVaultSnapshot(accountScope, nextSoul, nextMemory);
      return;
    }
    setLoading(true);
    try {
      const snap = await readButlerMemoryMarkdown(accountScope);
      setSnapshot(snap);
      setSoulText(snap.soulContent.trim() ? snap.soulContent : DEFAULT_SOUL_MARKDOWN);
      setMemoryText(snap.memoryContent.trim() ? snap.memoryContent : renderMemoryMarkdown(memories));
      setMarkdownVaultSnapshot(accountScope, snap.soulContent, snap.memoryContent);
    } catch (err) {
      toast.error(err);
    } finally {
      setLoading(false);
    }
  }, [accountScope, memories, setMarkdownVaultSnapshot]);

  useEffect(() => {
    if (!expanded) return;
    void refreshFiles();
  }, [expanded, refreshFiles]);

  const handleSaveFiles = async () => {
    const soulCheck = validateMemoryNoSecrets(soulText);
    if (!soulCheck.ok) {
      setSecretWarning(soulCheck.reason ?? '检测到敏感凭据，已阻止写入');
      return;
    }
    const memCheck = validateMemoryNoSecrets(memoryText);
    if (!memCheck.ok) {
      setSecretWarning(memCheck.reason ?? '检测到敏感凭据，已阻止写入');
      return;
    }
    setSecretWarning(null);
    if (!isTauriRuntime()) {
      setMarkdownVaultSnapshot(accountScope, soulText, memoryText);
      toast.success(t('agent.memoryMd.savedToast'));
      return;
    }
    setSaving(true);
    try {
      const updated = await writeButlerMemoryMarkdown({
        accountScope,
        soulContent: soulText,
        memoryContent: memoryText,
        reason: 'manual_edit',
      });
      setSnapshot(updated);
      setMarkdownVaultSnapshot(accountScope, updated.soulContent, updated.memoryContent);
      toast.success(t('agent.memoryMd.savedToast'));
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const handleSyncFromDb = async () => {
    const rendered = renderMemoryMarkdown(memories);
    setMemoryText(rendered);
    if (!isTauriRuntime()) {
      setMarkdownVaultSnapshot(accountScope, soulText, rendered);
      return;
    }
    setSaving(true);
    try {
      const updated = await writeButlerMemoryMarkdown({
        accountScope,
        soulContent: soulText,
        memoryContent: rendered,
        reason: 'sync_from_db',
      });
      setSnapshot(updated);
      setMarkdownVaultSnapshot(accountScope, updated.soulContent, updated.memoryContent);
      toast.success(t('agent.memoryMd.savedToast'));
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const handleImportToDb = async () => {
    const memCheck = validateMemoryNoSecrets(memoryText);
    if (!memCheck.ok) {
      setSecretWarning(memCheck.reason ?? '检测到敏感凭据，已阻止导入');
      return;
    }
    setSecretWarning(null);
    const parsed = parseMemoryMarkdown(memoryText);
    const tombstones = loadTombstones(accountScope);
    const existingFingerprints = new Set(
      memories.map((m) => memoryContentFingerprint(m.title, m.content)),
    );

    let imported = 0;
    let blocked = 0;
    setSaving(true);
    try {
      for (const item of parsed) {
        const fp = memoryContentFingerprint(item.title, item.content);
        if (existingFingerprints.has(fp)) {
          blocked += 1;
          continue;
        }
        if (isBlockedByReaddGuard(item.title, item.content, tombstones)) {
          blocked += 1;
          continue;
        }
        await upsertMemory({
          category: item.category,
          title: item.title,
          content: item.content,
          pinned: item.protectedOwnerRule,
          sourceKind: 'manual',
          sourceRef: 'MEMORY.md',
          enabled: true,
        });
        existingFingerprints.add(fp);
        imported += 1;
      }
      toast.success(t('agent.memoryMd.importedToast', { imported, blocked }));
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const handleUndo = async () => {
    if (!isTauriRuntime()) return;
    setSaving(true);
    try {
      const restored = await undoButlerMemoryMarkdown(accountScope);
      setSnapshot(restored);
      setSoulText(restored.soulContent.trim() ? restored.soulContent : DEFAULT_SOUL_MARKDOWN);
      setMemoryText(restored.memoryContent);
      setMarkdownVaultSnapshot(accountScope, restored.soulContent, restored.memoryContent);
      toast.success(t('agent.memoryMd.undoneToast'));
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenFolder = async () => {
    if (!snapshot?.dirPath || !isTauriRuntime()) return;
    try {
      const tools = await detectExternalTools();
      const editor = tools.find((tool) => tool.available && (tool.id === 'cursor' || tool.id === 'vscode'))
        ?? { id: 'file_explorer' };
      await openInExternalTool({
        toolId: editor.id,
        workspaceRoot: snapshot.dirPath,
        filePath: activeDoc === 'soul' ? snapshot.soulPath : snapshot.memoryPath,
      });
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <section className="rcx-machined-card space-y-3 rounded-2xl border border-line bg-surface-4 p-4 shadow-raise">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-w-0 flex-1 text-left"
        >
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-ink">
            {expanded ? <ChevronDown size={14} className="text-ink-3" aria-hidden="true" /> : <ChevronRight size={14} className="text-ink-3" aria-hidden="true" />}
            <FileText size={14} className="text-ink-2" aria-hidden="true" />
            <span>{t('agent.memoryMd.panelTitle')}</span>
          </h3>
          <p className="mt-0.5 text-xs text-ink-3">{t('agent.memoryMd.panelSubtitle')}</p>
        </button>
        <div className="flex flex-wrap items-center gap-1">
          <div className="inline-flex rounded-lg border border-line-soft bg-surface-2 p-0.5">
            <button
              type="button"
              onClick={() => {
                setActiveDoc('memory');
                setExpanded(true);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                expanded && activeDoc === 'memory' ? 'bg-surface-4 text-ink shadow-raise' : 'text-ink-3 hover:text-ink'
              }`}
            >
              MEMORY.md
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveDoc('soul');
                setExpanded(true);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                expanded && activeDoc === 'soul' ? 'bg-surface-4 text-ink shadow-raise' : 'text-ink-3 hover:text-ink'
              }`}
            >
              SOUL.md
            </button>
          </div>
          {expanded && snapshot?.dirPath ? (
            <button
              type="button"
              onClick={() => void handleOpenFolder()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink"
            >
              <ExternalLink size={12} />
              <span>{t('agent.memoryMd.openFolderBtn')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <>
          {secretWarning ? (
            <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
              <ShieldAlert size={13} className="shrink-0" />
              <span>{secretWarning}</span>
            </div>
          ) : null}

          <textarea
            value={activeDoc === 'soul' ? soulText : memoryText}
            onChange={(e) => {
              setSecretWarning(null);
              if (activeDoc === 'soul') setSoulText(e.target.value);
              else setMemoryText(e.target.value);
            }}
            rows={9}
            disabled={loading}
            spellCheck={false}
            className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-ink outline-none transition focus:border-primary"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSyncFromDb()}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
              >
                <ArrowDownToLine size={12} />
                <span>{t('agent.memoryMd.syncFromDbBtn')}</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleImportToDb()}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
              >
                <ArrowUpFromLine size={12} />
                <span>{t('agent.memoryMd.importToDbBtn')}</span>
              </button>
              {snapshot && snapshot.undoCount > 0 ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleUndo()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface-2 px-2.5 text-xs text-ink-2 transition hover:border-line-hover hover:text-ink disabled:opacity-50"
                >
                  <RotateCcw size={12} />
                  <span>{t('agent.memoryMd.undoBtn', { count: snapshot.undoCount })}</span>
                </button>
              ) : null}
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveFiles()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-medium text-surface-1 shadow-raise transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
            >
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              <span>{t('agent.memoryMd.saveFilesBtn')}</span>
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
