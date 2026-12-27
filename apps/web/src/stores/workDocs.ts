import { create } from 'zustand';
import { isTauri } from '../lib/http';
import {
  deleteNativeWorkDoc,
  listNativeWorkDocRevisions,
  listNativeWorkDocs,
  rollbackNativeWorkDoc,
  upsertNativeWorkDoc,
  type NativeWorkDocRecord,
  type NativeWorkDocRevisionRecord,
} from '../platform/desktopCommands';

const DOCS_KEY = 'rcx-work-docs-v1';
const REVS_KEY = 'rcx-work-doc-revs-v1';

function loadFallback<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function saveFallback<T>(key: string, rows: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(rows));
  } catch {
    // ignore
  }
}

interface WorkDocsState {
  docs: NativeWorkDocRecord[];
  revisionsByDocId: Record<string, NativeWorkDocRevisionRecord[]>;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  upsertDoc: (input: {
    id?: string | null;
    projectKey?: string | null;
    parentId?: string | null;
    title: string;
    content: string;
    expectedRevision?: number | null;
    updatedBy?: string;
    summary?: string;
  }) => Promise<NativeWorkDocRecord>;
  deleteDoc: (id: string) => Promise<void>;
  loadRevisions: (docId: string) => Promise<NativeWorkDocRevisionRecord[]>;
  rollbackDoc: (docId: string, targetRevision: number, updatedBy?: string) => Promise<NativeWorkDocRecord>;
}

export const useWorkDocs = create<WorkDocsState>((set, get) => ({
  docs: isTauri ? [] : loadFallback<NativeWorkDocRecord>(DOCS_KEY),
  revisionsByDocId: {},
  hydrated: !isTauri,

  hydrate: async () => {
    if (!isTauri) {
      set({ docs: loadFallback<NativeWorkDocRecord>(DOCS_KEY), hydrated: true });
      return;
    }
    try {
      const rows = await listNativeWorkDocs();
      set({ docs: rows, hydrated: true });
    } catch {
      set({ hydrated: true });
    }
  },

  upsertDoc: async (input) => {
    const title = input.title.trim();
    if (!title) throw new Error('文档标题不能为空');
    if (isTauri) {
      const saved = await upsertNativeWorkDoc({ ...input, title });
      set((s) => ({
        docs: [saved, ...s.docs.filter((d) => d.id !== saved.id)],
      }));
      return saved;
    }
    const now = Date.now();
    const existing = input.id ? get().docs.find((d) => d.id === input.id) : undefined;
    if (existing && input.expectedRevision != null && existing.revision !== input.expectedRevision) {
      throw new Error(`文档版本冲突（当前 v${existing.revision}，提交基线 v${input.expectedRevision}）`);
    }
    const nextRevision = existing ? existing.revision + 1 : 1;
    const saved: NativeWorkDocRecord = {
      id: existing?.id ?? input.id ?? `doc-${crypto.randomUUID().slice(0, 8)}`,
      projectKey: input.projectKey !== undefined ? input.projectKey : (existing?.projectKey ?? null),
      parentId: input.parentId !== undefined ? input.parentId : (existing?.parentId ?? null),
      title,
      content: input.content,
      revision: nextRevision,
      updatedBy: input.updatedBy ?? '用户',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const nextDocs = [saved, ...get().docs.filter((d) => d.id !== saved.id)];
    saveFallback(DOCS_KEY, nextDocs);

    const allRevs = loadFallback<NativeWorkDocRevisionRecord>(REVS_KEY);
    const revRec: NativeWorkDocRevisionRecord = {
      id: `drev-${crypto.randomUUID().slice(0, 8)}`,
      docId: saved.id,
      revision: nextRevision,
      content: saved.content,
      summary: input.summary?.trim() || `v${nextRevision} 保存`,
      createdAt: now,
    };
    const nextRevs = [revRec, ...allRevs].slice(0, 200);
    saveFallback(REVS_KEY, nextRevs);

    set((s) => ({
      docs: nextDocs,
      revisionsByDocId: {
        ...s.revisionsByDocId,
        [saved.id]: nextRevs.filter((r) => r.docId === saved.id),
      },
    }));
    return saved;
  },

  deleteDoc: async (id) => {
    if (isTauri) await deleteNativeWorkDoc(id);
    const next = get().docs.filter((d) => d.id !== id);
    if (!isTauri) saveFallback(DOCS_KEY, next);
    set({ docs: next });
  },

  loadRevisions: async (docId) => {
    if (isTauri) {
      const revs = await listNativeWorkDocRevisions(docId);
      set((s) => ({
        revisionsByDocId: { ...s.revisionsByDocId, [docId]: revs },
      }));
      return revs;
    }
    const revs = loadFallback<NativeWorkDocRevisionRecord>(REVS_KEY)
      .filter((r) => r.docId === docId)
      .sort((a, b) => b.revision - a.revision);
    set((s) => ({
      revisionsByDocId: { ...s.revisionsByDocId, [docId]: revs },
    }));
    return revs;
  },

  rollbackDoc: async (docId, targetRevision, updatedBy = '用户') => {
    if (isTauri) {
      const saved = await rollbackNativeWorkDoc(docId, targetRevision, updatedBy);
      const revs = await listNativeWorkDocRevisions(docId);
      set((s) => ({
        docs: [saved, ...s.docs.filter((d) => d.id !== saved.id)],
        revisionsByDocId: { ...s.revisionsByDocId, [docId]: revs },
      }));
      return saved;
    }
    const revs = await get().loadRevisions(docId);
    const target = revs.find((r) => r.revision === targetRevision);
    if (!target) throw new Error(`未找到历史版本 v${targetRevision}`);
    const current = get().docs.find((d) => d.id === docId);
    if (!current) throw new Error('文档不存在');
    return get().upsertDoc({
      id: docId,
      projectKey: current.projectKey,
      parentId: current.parentId,
      title: current.title,
      content: target.content,
      updatedBy,
      summary: `回滚至 v${targetRevision}`,
    });
  },
}));
