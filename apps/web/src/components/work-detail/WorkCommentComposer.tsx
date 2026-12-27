import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { SquadDefinition } from '../../lib/squads';
import type { PlannedRunTrigger, TriggerCandidateAgent } from '../../lib/workTriggers';

interface MentionOption {
  id: string;
  label: string;
  insertToken: string;
  subtitle: string;
  kind: 'agent' | 'squad';
}

export interface WorkCommentComposerProps {
  cardId: string;
  composerRef: RefObject<HTMLTextAreaElement>;
  composerText: string;
  onChangeText: (next: string) => void;
  noteMode: boolean;
  onChangeNoteMode: (next: boolean) => void;
  steerMode: boolean;
  onChangeSteerMode: (next: boolean) => void;
  hasActiveRunningRun: boolean;
  candidateAgents: TriggerCandidateAgent[];
  squads: SquadDefinition[];
  plannedTriggers: PlannedRunTrigger[];
  uncheckedIds: Set<string>;
  onToggleTriggerCheck: (agentId: string) => void;
  submitting: boolean;
  onSend: () => Promise<void>;
}

const DRAFT_STORAGE_PREFIX = 'rcx-work-draft:';

export function loadWorkCommentDraft(cardId: string): string {
  try {
    return localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${cardId}`) ?? '';
  } catch {
    return '';
  }
}

export function saveWorkCommentDraft(cardId: string, value: string): void {
  try {
    if (!value.trim()) {
      localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${cardId}`);
    } else {
      localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${cardId}`, value);
    }
  } catch {
    // ignore quota errors
  }
}

function detectActiveMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = before.length - query.length - 1;
  return { start, query };
}

export default function WorkCommentComposer({
  cardId,
  composerRef,
  composerText,
  onChangeText,
  noteMode,
  onChangeNoteMode,
  steerMode,
  onChangeSteerMode,
  hasActiveRunningRun,
  candidateAgents,
  squads,
  plannedTriggers,
  uncheckedIds,
  onToggleTriggerCheck,
  submitting,
  onSend,
}: WorkCommentComposerProps) {
  const [mentionAnchor, setMentionAnchor] = useState<{ start: number; query: string } | null>(null);
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);
  const hydratedCardRef = useRef<string | null>(null);

  // Hydrate persisted draft when switching cards
  useEffect(() => {
    if (hydratedCardRef.current === cardId) return;
    hydratedCardRef.current = cardId;
    const saved = loadWorkCommentDraft(cardId);
    onChangeText(saved);
    setMentionAnchor(null);
  }, [cardId, onChangeText]);

  // Persist draft per card
  useEffect(() => {
    if (hydratedCardRef.current !== cardId) return;
    saveWorkCommentDraft(cardId, composerText);
  }, [cardId, composerText]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    const items: MentionOption[] = [
      ...candidateAgents.map((ag) => ({
        id: ag.id,
        label: ag.name,
        insertToken: ag.name,
        subtitle: ag.paused ? '已暂停' : (ag.runtimeLabel || '数字员工'),
        kind: 'agent' as const,
      })),
      ...squads.map((sq) => ({
        id: sq.id,
        label: sq.name,
        insertToken: sq.name,
        subtitle: `小队 · ${sq.memberBotIds.length} 人`,
        kind: 'squad' as const,
      })),
    ];
    if (!mentionAnchor) return [];
    const q = mentionAnchor.query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q)
        || item.id.toLowerCase().includes(q),
    );
  }, [candidateAgents, squads, mentionAnchor]);

  useEffect(() => {
    setActiveMentionIndex(0);
  }, [mentionAnchor?.query, mentionOptions.length]);

  const applyMention = (option: MentionOption) => {
    const el = composerRef.current;
    const caret = el?.selectionStart ?? composerText.length;
    onChangeNoteMode(false);
    if (mentionAnchor) {
      const prefix = composerText.slice(0, mentionAnchor.start);
      const suffix = composerText.slice(caret);
      const inserted = `@${option.insertToken} `;
      const next = `${prefix}${inserted}${suffix}`;
      onChangeText(next);
      setMentionAnchor(null);
      requestAnimationFrame(() => {
        if (!composerRef.current) return;
        const pos = prefix.length + inserted.length;
        composerRef.current.focus();
        composerRef.current.setSelectionRange(pos, pos);
      });
      return;
    }
    const token = `@${option.insertToken} `;
    onChangeText(composerText.includes(token.trim()) ? composerText : `${composerText ? `${composerText} ` : ''}${token}`);
    setMentionAnchor(null);
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  const openMentionPicker = () => {
    onChangeNoteMode(false);
    const el = composerRef.current;
    const caret = el?.selectionStart ?? composerText.length;
    const needsSpace = caret > 0 && !/\s$/u.test(composerText.slice(0, caret));
    const inserted = needsSpace ? ' @' : '@';
    const next = `${composerText.slice(0, caret)}${inserted}${composerText.slice(caret)}`;
    const nextCaret = caret + inserted.length;
    onChangeText(next);
    setMentionAnchor({ start: nextCaret - 1, query: '' });
    requestAnimationFrame(() => {
      if (!composerRef.current) return;
      composerRef.current.focus();
      composerRef.current.setSelectionRange(nextCaret, nextCaret);
    });
  };

  return (
    <div className="relative shrink-0 px-8 pt-2 pb-4">
      <div className="relative mx-auto max-w-[660px]">
        {/* Keyboard-navigable @mention popup */}
        {mentionAnchor && mentionOptions.length > 0 && (
          <div
            role="listbox"
            aria-label="提及数字员工或小队"
            className="absolute right-0 bottom-full left-0 z-30 mb-1.5 max-h-52 overflow-y-auto rounded-xl border border-line bg-surface-2 p-1 shadow-raise"
          >
            {mentionOptions.map((opt, idx) => (
              <button
                key={`${opt.kind}-${opt.id}`}
                type="button"
                role="option"
                aria-selected={idx === activeMentionIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyMention(opt);
                }}
                onMouseEnter={() => setActiveMentionIndex(idx)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                  idx === activeMentionIndex ? 'bg-fill-hover text-ink' : 'text-ink-2 hover:bg-fill-hover'
                }`}
              >
                <span className="truncate font-medium">
                  @{opt.label}
                </span>
                <span className="shrink-0 text-xs text-ink-3">{opt.subtitle}</span>
              </button>
            ))}
          </div>
        )}

        <div className="overflow-hidden rounded-xl border border-line bg-surface-4">
          <textarea
            ref={composerRef}
            rows={2}
            value={composerText}
            onChange={(e) => {
              const next = e.target.value;
              onChangeText(next);
              const caret = e.target.selectionStart ?? next.length;
              setMentionAnchor(detectActiveMentionQuery(next, caret));
            }}
            onKeyDown={(e) => {
              if (mentionAnchor && mentionOptions.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveMentionIndex((i) => (i + 1) % mentionOptions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveMentionIndex((i) => (i - 1 + mentionOptions.length) % mentionOptions.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  const chosen = mentionOptions[activeMentionIndex];
                  if (chosen) applyMention(chosen);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMentionAnchor(null);
                  return;
                }
              }
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void onSend();
              }
            }}
            placeholder={
              noteMode
                ? '写一条静默备注（不唤醒任何 Agent，0 Token）…'
                : steerMode
                  ? '向正在运行的 Agent 发送实时纠偏指令（不中断当前 Run）…'
                  : '回复、输入 @ 提及任意 Agent 或小队，或 Ctrl+Enter 发送…'
            }
            className="w-full resize-none bg-transparent px-3.5 pt-3 pb-1.5 text-xs text-ink outline-none placeholder:text-ink-4"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft bg-surface-3 px-3.5 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-ink-3">
              {noteMode || /^\/note(?:\s|$)/iu.test(composerText.trim()) ? (
                <span>静默备注 · 0 Token</span>
              ) : plannedTriggers.length === 0 ? (
                <span>待开始状态 · 仅留记录（0 Token）</span>
              ) : (
                <>
                  <span>将唤醒</span>
                  {plannedTriggers.map((tr) => {
                    const checked = !uncheckedIds.has(tr.agentId);
                    return (
                      <label
                        key={tr.agentId}
                        className={`inline-flex cursor-pointer items-center gap-1 ${
                          checked ? 'text-ink' : 'line-through opacity-45'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleTriggerCheck(tr.agentId)}
                          className="accent-primary"
                        />
                        <span>{tr.agentName}</span>
                        <span className="text-ink-4">({tr.reason})</span>
                      </label>
                    );
                  })}
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2.5">
              <button
                type="button"
                onClick={openMentionPicker}
                className="text-ink-3 transition-colors hover:text-ink"
              >
                @提及
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangeNoteMode(!noteMode);
                  onChangeSteerMode(false);
                }}
                className={noteMode ? 'font-medium text-ink' : 'text-ink-3 hover:text-ink'}
              >
                /note
              </button>
              {hasActiveRunningRun && (
                <button
                  type="button"
                  onClick={() => {
                    onChangeSteerMode(!steerMode);
                    onChangeNoteMode(false);
                  }}
                  className={steerMode ? 'font-medium text-primary' : 'text-ink-3 hover:text-ink'}
                >
                  Steer
                </button>
              )}
              <button
                type="button"
                disabled={!composerText.trim() || submitting}
                onClick={() => void onSend()}
                className="rounded-md bg-ink px-2.5 py-1 font-medium text-surface-1 hover:opacity-90 disabled:opacity-40"
              >
                发送
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
