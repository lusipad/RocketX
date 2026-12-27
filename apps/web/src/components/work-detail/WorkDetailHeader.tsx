import { useEffect, useState } from 'react';
import { renderMarkdownDoc } from '../../lib/markdown';
import type { NativeWorkCard } from '../../platform/desktopCommands';

export type LegacyPortalTab = 'briefing' | 'sessions' | 'evidence' | 'timeline' | 'report' | 'settings';

export interface WorkDetailTopBarProps {
  card: NativeWorkCard;
  onClose: () => void;
  onOpenDiff?: () => void;
  onOpenTerminal?: () => void;
  onSpawnWorktree?: () => void;
  onOpenLegacyTab?: (tab: LegacyPortalTab) => void;
}

export function WorkDetailTopBar({
  card,
  onClose,
  onOpenDiff,
  onOpenTerminal,
  onSpawnWorktree,
  onOpenLegacyTab,
}: WorkDetailTopBarProps) {
  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-5 text-xs">
      <div className="flex min-w-0 items-center gap-2 text-ink-3">
        <button
          type="button"
          onClick={onClose}
          className="transition-colors hover:text-ink"
        >
          工作
        </button>
        <span>/</span>
        <span className="truncate font-mono text-ink">{card.id.slice(0, 12)}</span>
      </div>
      <div className="flex shrink-0 items-center gap-3 text-ink-3">
        {onOpenDiff && (
          <button type="button" onClick={onOpenDiff} className="transition-colors hover:text-ink">
            查看 Diff
          </button>
        )}
        {onOpenTerminal && (
          <button type="button" onClick={onOpenTerminal} className="transition-colors hover:text-ink">
            终端
          </button>
        )}
        {onSpawnWorktree && (
          <button type="button" onClick={onSpawnWorktree} className="transition-colors hover:text-ink">
            Worktree
          </button>
        )}
        {onOpenLegacyTab && (
          <button
            type="button"
            onClick={() => onOpenLegacyTab('settings')}
            className="rounded-md border border-line-soft px-2 py-0.5 text-ink-2 transition-colors hover:border-line hover:bg-fill-hover hover:text-ink"
          >
            高级视图
          </button>
        )}
      </div>
    </header>
  );
}

export interface WorkDetailHeaderProps {
  card: NativeWorkCard;
  onSaveTitle: (title: string) => Promise<void>;
  onSaveGoal: (goal: string) => Promise<void>;
}

export function WorkDetailHeader({
  card,
  onSaveTitle,
  onSaveGoal,
}: WorkDetailHeaderProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(card.title);
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState(card.state.goal || card.note || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTitleDraft(card.title);
    setEditingTitle(false);
  }, [card.id, card.title]);

  useEffect(() => {
    setGoalDraft(card.state.goal || card.note || '');
    setEditingGoal(false);
  }, [card.id, card.state.goal, card.note]);

  const commitTitle = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === card.title) {
      setTitleDraft(card.title);
      setEditingTitle(false);
      return;
    }
    setSaving(true);
    try {
      await onSaveTitle(trimmed);
      setEditingTitle(false);
    } finally {
      setSaving(false);
    }
  };

  const commitGoal = async () => {
    const trimmed = goalDraft.trim();
    const current = (card.state.goal || card.note || '').trim();
    if (trimmed === current) {
      setEditingGoal(false);
      return;
    }
    setSaving(true);
    try {
      await onSaveGoal(trimmed);
      setEditingGoal(false);
    } finally {
      setSaving(false);
    }
  };

  const bodyText = (card.state.goal || card.note || '').trim();

  return (
    <div className="space-y-2.5">
      {editingTitle ? (
        <input
          autoFocus
          type="text"
          disabled={saving}
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => void commitTitle()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commitTitle();
            } else if (e.key === 'Escape') {
              setTitleDraft(card.title);
              setEditingTitle(false);
            }
          }}
          className="w-full rounded-lg border border-primary/50 bg-surface-3 px-2.5 py-1 text-lg font-semibold tracking-tight text-ink outline-none"
        />
      ) : (
        <h1
          role="button"
          tabIndex={0}
          title="点击编辑标题"
          onClick={() => setEditingTitle(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setEditingTitle(true);
          }}
          className="-mx-1.5 cursor-text rounded-lg px-1.5 py-0.5 text-lg font-semibold tracking-tight text-ink transition-colors hover:bg-fill-hover"
        >
          {card.title}
        </h1>
      )}

      {editingGoal ? (
        <div className="space-y-2 rounded-xl border border-line bg-surface-3 p-3">
          <textarea
            autoFocus
            rows={4}
            disabled={saving}
            value={goalDraft}
            onChange={(e) => setGoalDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void commitGoal();
              } else if (e.key === 'Escape') {
                setGoalDraft(bodyText);
                setEditingGoal(false);
              }
            }}
            placeholder="补充任务目标、背景上下文或验收说明（支持 Markdown）…"
            className="w-full resize-y bg-transparent text-xs leading-relaxed text-ink outline-none placeholder:text-ink-4"
          />
          <div className="flex items-center justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => {
                setGoalDraft(bodyText);
                setEditingGoal(false);
              }}
              className="rounded-md px-2.5 py-1 text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void commitGoal()}
              className="rounded-md bg-ink px-3 py-1 font-medium text-surface-1 hover:opacity-90 disabled:opacity-40"
            >
              保存
            </button>
          </div>
        </div>
      ) : bodyText ? (
        <div
          role="button"
          tabIndex={0}
          title="点击编辑目标与描述"
          onClick={() => setEditingGoal(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setEditingGoal(true);
          }}
          className="-mx-2 cursor-text rounded-lg px-2 py-1.5 text-xs leading-relaxed text-ink-2 transition-colors hover:bg-fill-hover"
        >
          {renderMarkdownDoc(bodyText)}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setEditingGoal(true)}
          className="text-xs text-ink-4 transition-colors hover:text-ink-2"
        >
          + 添加目标与描述（支持 Markdown）
        </button>
      )}
    </div>
  );
}
