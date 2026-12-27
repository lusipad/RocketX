import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  History,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { renderMarkdownDoc } from '../lib/markdown';
import { useAuth } from '../stores/auth';
import { useCodexWorkspace } from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import { useWorkDocs } from '../stores/workDocs';

/**
 * Lightweight Local Markdown Docs (SSOT Knowledge Base):
 * Runbooks, architecture specs, SOPs, and promoted rules.
 * Backed by SQLite `work_docs` + `work_doc_revisions` with OCC optimistic locking & 1-click rollback.
 */
export default function DocsPage({ embedded = false }: { embedded?: boolean }) {
  const userName = useAuth((s) => s.user?.name || s.user?.username || '我');
  const docs = useWorkDocs((s) => s.docs);
  const revisionsByDocId = useWorkDocs((s) => s.revisionsByDocId);
  const hydrate = useWorkDocs((s) => s.hydrate);
  const upsertDoc = useWorkDocs((s) => s.upsertDoc);
  const deleteDoc = useWorkDocs((s) => s.deleteDoc);
  const loadRevisions = useWorkDocs((s) => s.loadRevisions);
  const rollbackDoc = useWorkDocs((s) => s.rollbackDoc);

  const setFloatingChatOpen = useUI((s) => s.setFloatingChatOpen);
  const setComposerDraft = useCodexWorkspace((s) => s.setComposerDraft);

  const [query, setQuery] = useState('');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [showHistory, setShowHistory] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [projectDraft, setProjectDraft] = useState('');
  const [contentDraft, setContentDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(
      (d) =>
        d.title.toLowerCase().includes(q)
        || (d.projectKey ?? '').toLowerCase().includes(q)
        || d.content.toLowerCase().includes(q),
    );
  }, [docs, query]);

  const selectedDoc = useMemo(
    () => docs.find((d) => d.id === selectedDocId) ?? filteredDocs[0] ?? null,
    [docs, selectedDocId, filteredDocs],
  );

  useEffect(() => {
    if (!selectedDoc) {
      setTitleDraft('');
      setProjectDraft('');
      setContentDraft('');
      return;
    }
    setTitleDraft(selectedDoc.title);
    setProjectDraft(selectedDoc.projectKey ?? '');
    setContentDraft(selectedDoc.content);
  }, [selectedDoc?.id, selectedDoc?.revision]);

  useEffect(() => {
    if (showHistory && selectedDoc) {
      void loadRevisions(selectedDoc.id);
    }
  }, [showHistory, selectedDoc?.id, loadRevisions]);

  const handleCreateNew = async () => {
    try {
      const created = await upsertDoc({
        title: `未命名文档 ${docs.length + 1}`,
        content: '# 概述\n\n在此记录项目规范、Runbook 或给数字员工复用的长期上下文。\n',
        updatedBy: userName,
        summary: '新建文档',
      });
      setSelectedDocId(created.id);
      setMode('edit');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新建文档失败');
    }
  };

  const handleSave = async () => {
    if (!selectedDoc || saving) return;
    setSaving(true);
    try {
      await upsertDoc({
        id: selectedDoc.id,
        title: titleDraft.trim() || selectedDoc.title,
        projectKey: projectDraft.trim() || null,
        content: contentDraft,
        expectedRevision: selectedDoc.revision,
        updatedBy: userName,
      });
      toast.info('已保存并生成新版本快照');
      if (showHistory) void loadRevisions(selectedDoc.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleAnnotateToChief = () => {
    if (!selectedDoc) return;
    const selection = window.getSelection()?.toString().trim();
    const snippet = selection || selectedDoc.content.slice(0, 400);
    setComposerDraft(
      `请审阅知识文档《${selectedDoc.title}》（v${selectedDoc.revision}）中的以下内容，并提出修订建议（如需修改请先给我 Diff 确认）：\n\n> ${snippet.replace(/\n/g, '\n> ')}`,
    );
    setFloatingChatOpen(true);
  };

  const revisions = selectedDoc ? revisionsByDocId[selectedDoc.id] ?? [] : [];

  return (
    <div className={`flex h-full min-h-0 flex-1 overflow-hidden bg-surface-4 ${embedded ? '' : ''}`}>
      {/* Left Doc Tree */}
      <aside className="flex w-[240px] shrink-0 flex-col border-r border-line-soft bg-surface-3/30">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-3.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <BookOpen size={13} />
            知识文档
          </span>
          <button
            type="button"
            onClick={() => void handleCreateNew()}
            title="新建文档"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="p-2">
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2 text-ink-4" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文档…"
              className="h-7 w-full rounded-md border border-line-soft bg-surface-4 pr-2 pl-6 text-xs text-ink outline-none"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3 text-xs">
          {filteredDocs.map((doc) => {
            const active = selectedDoc?.id === doc.id;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => setSelectedDocId(doc.id)}
                className={`flex w-full flex-col rounded-md px-2.5 py-2 text-left transition-colors ${
                  active ? 'bg-fill-active font-medium text-ink' : 'text-ink-2 hover:bg-fill-hover'
                }`}
              >
                <span className="truncate">{doc.title}</span>
                <span className="flex items-center justify-between text-xs text-ink-4">
                  <span className="truncate">{doc.projectKey || '通用'}</span>
                  <span className="font-mono">v{doc.revision}</span>
                </span>
              </button>
            );
          })}
          {filteredDocs.length === 0 && (
            <div className="px-2 py-8 text-center text-xs text-ink-4">
              暂无知识文档，点击右上角 + 新建。
            </div>
          )}
        </div>
      </aside>

      {/* Main Editor / Reader */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {selectedDoc ? (
          <>
            <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line-soft px-5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-ink">{selectedDoc.title}</span>
                <span className="rounded bg-fill-2 px-1.5 py-0.5 font-mono text-xs text-ink-3">
                  v{selectedDoc.revision}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleAnnotateToChief}
                  title="将选中段落或文档发给总管家批注/审阅"
                  className="inline-flex items-center gap-1 rounded-md border border-line-soft px-2 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink"
                >
                  <MessageSquarePlus size={12} />
                  <span>@总管家批注</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowHistory((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                    showHistory ? 'bg-fill-active font-medium text-ink' : 'text-ink-3 hover:bg-fill-hover hover:text-ink'
                  }`}
                >
                  <History size={12} />
                  <span>历史</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode((m) => (m === 'edit' ? 'preview' : 'edit'))}
                  className="rounded-md border border-line-soft px-2 py-1 text-xs text-ink-2 hover:bg-fill-hover hover:text-ink"
                >
                  {mode === 'edit' ? '预览' : '编辑'}
                </button>
                {mode === 'edit' && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-1 rounded-md bg-ink px-2.5 py-1 text-xs font-medium text-surface-1 hover:opacity-90 disabled:opacity-50"
                  >
                    <Save size={11} />
                    <span>保存</span>
                  </button>
                )}
                <button
                  type="button"
                  title="删除文档"
                  onClick={() => {
                    void deleteDoc(selectedDoc.id).then(() => {
                      setSelectedDocId(null);
                      toast.info('已删除文档');
                    });
                  }}
                  className="rounded p-1 text-ink-4 hover:text-danger"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </header>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6 select-text">
                <div className="mx-auto max-w-[720px] space-y-4">
                  {mode === 'edit' ? (
                    <>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={titleDraft}
                          onChange={(e) => setTitleDraft(e.target.value)}
                          placeholder="文档标题…"
                          className="min-w-0 flex-1 rounded-lg border border-line bg-surface-3 px-3 py-2 text-base font-semibold text-ink outline-none focus:border-primary"
                        />
                        <input
                          type="text"
                          value={projectDraft}
                          onChange={(e) => setProjectDraft(e.target.value)}
                          placeholder="所属项目（可选）"
                          className="w-36 rounded-lg border border-line bg-surface-3 px-2.5 py-2 text-xs text-ink outline-none"
                        />
                      </div>
                      <textarea
                        rows={18}
                        value={contentDraft}
                        onChange={(e) => setContentDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            void handleSave();
                          }
                        }}
                        className="w-full resize-y rounded-xl border border-line bg-surface-3 p-4 font-mono text-xs leading-relaxed text-ink outline-none focus:border-primary"
                      />
                    </>
                  ) : (
                    <article className="space-y-4 text-xs leading-relaxed text-ink">
                      <h1 className="text-xl font-semibold tracking-tight text-ink">{selectedDoc.title}</h1>
                      <div className="text-xs text-ink-4">
                        {selectedDoc.projectKey || '通用文档'} · 最近更新：{selectedDoc.updatedBy} · v{selectedDoc.revision}
                      </div>
                      <div className="border-t border-line-soft pt-4">
                        {renderMarkdownDoc(selectedDoc.content)}
                      </div>
                    </article>
                  )}
                </div>
              </div>

              {showHistory && (
                <aside className="w-[248px] shrink-0 overflow-y-auto border-l border-line-soft bg-surface-3/40 p-3 text-xs">
                  <div className="mb-2 font-medium text-ink">版本历史（{revisions.length}）</div>
                  <div className="space-y-1.5">
                    {revisions.map((rev) => {
                      const isCurrent = rev.revision === selectedDoc.revision;
                      return (
                        <div key={rev.id} className="space-y-1 rounded-lg border border-line-soft bg-surface-4 p-2.5 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-medium text-ink">v{rev.revision}</span>
                            <span className="text-ink-4">
                              {new Date(rev.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <div className="text-ink-3">{rev.summary}</div>
                          {!isCurrent && (
                            <button
                              type="button"
                              onClick={() =>
                                void rollbackDoc(selectedDoc.id, rev.revision, userName).then(() =>
                                  toast.info(`已回滚至 v${rev.revision}`),
                                )
                              }
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              <RotateCcw size={11} />
                              回滚到此版本
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </aside>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-xs text-ink-3">
            <BookOpen size={24} className="opacity-40" />
            <span>选择左侧文档，或新建一篇 Runbook / 架构规范文档</span>
            <button
              type="button"
              onClick={() => void handleCreateNew()}
              className="rounded-md bg-ink px-3 py-1.5 font-medium text-surface-1 hover:opacity-90"
            >
              + 新建知识文档
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
