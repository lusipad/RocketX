import { useMemo, useState } from 'react';
import { renderMarkdownDoc } from '../../lib/markdown';
import type { AgentQuestionPayload, NativeWorkCommentRecord } from '../../platform/desktopCommands';

const OTHER_SENTINEL = '__other__';

export interface WorkQuestionCardProps {
  comment: NativeWorkCommentRecord;
  payload: AgentQuestionPayload;
  shortTime: string;
  onSubmit: (
    comment: NativeWorkCommentRecord,
    payload: AgentQuestionPayload,
    answers: Record<string, string[]>,
  ) => Promise<void>;
  onDismiss: (comment: NativeWorkCommentRecord) => Promise<void>;
}

interface ParsedPersistedAnswer {
  dismissed: boolean;
  selectedByQuestion: Record<string, string[]>;
  otherTextByQuestion: Record<string, string>;
}

function parsePersistedAnswer(
  raw: string | null,
  payload: AgentQuestionPayload,
): ParsedPersistedAnswer {
  if (!raw) return { dismissed: false, selectedByQuestion: {}, otherTextByQuestion: {} };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.__dismissed__ === true) {
      return { dismissed: true, selectedByQuestion: {}, otherTextByQuestion: {} };
    }
    const selectedByQuestion: Record<string, string[]> = {};
    const otherTextByQuestion: Record<string, string> = {};
    for (const q of payload.questions) {
      const vals = parsed[q.id];
      if (!Array.isArray(vals)) continue;
      const optionIds = new Set(q.options.map((o) => o.id));
      const selected: string[] = [];
      for (const item of vals) {
        if (typeof item !== 'string') continue;
        if (optionIds.has(item)) {
          selected.push(item);
        } else {
          selected.push(OTHER_SENTINEL);
          otherTextByQuestion[q.id] = item.replace(/^其他[:：]\s*/u, '');
        }
      }
      selectedByQuestion[q.id] = selected;
    }
    return { dismissed: false, selectedByQuestion, otherTextByQuestion };
  } catch {
    return { dismissed: false, selectedByQuestion: {}, otherTextByQuestion: {} };
  }
}

export default function WorkQuestionCard({
  comment,
  payload,
  shortTime,
  onSubmit,
  onDismiss,
}: WorkQuestionCardProps) {
  const answered = Boolean(comment.answeredAt);
  const persisted = useMemo(
    () => parsePersistedAnswer(comment.answerJson, payload),
    [comment.answerJson, payload],
  );

  const [draft, setDraft] = useState<Record<string, string[]>>({});
  const [otherDraft, setOtherDraft] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const effectiveSelected = answered ? persisted.selectedByQuestion : draft;
  const effectiveOtherText = answered ? persisted.otherTextByQuestion : otherDraft;

  const toggleOption = (qId: string, optId: string, multiple: boolean) => {
    if (answered) return;
    setDraft((prev) => {
      const cur = prev[qId] ?? [];
      const next = multiple
        ? (cur.includes(optId) ? cur.filter((x) => x !== optId) : [...cur, optId])
        : [optId];
      return { ...prev, [qId]: next };
    });
  };

  const handleConfirm = async () => {
    if (submitting) return;
    const resolved: Record<string, string[]> = {};
    for (const q of payload.questions) {
      const sel = draft[q.id] ?? [];
      const mapped: string[] = [];
      for (const id of sel) {
        if (id === OTHER_SENTINEL) {
          const custom = (otherDraft[q.id] ?? '').trim();
          if (custom) mapped.push(`其他：${custom}`);
        } else {
          mapped.push(id);
        }
      }
      if (mapped.length > 0) resolved[q.id] = mapped;
    }
    setSubmitting(true);
    try {
      await onSubmit(comment, payload, resolved);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onDismiss(comment);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-line-soft bg-surface-3 p-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink">
          {payload.questions[0]?.title || '需要你拍板'}
        </span>
        <span className="shrink-0 text-ink-3">
          {comment.authorName} · {shortTime}
        </span>
      </div>

      {payload.text?.trim() && (
        <div className="leading-relaxed text-ink-2">
          {renderMarkdownDoc(payload.text.trim())}
        </div>
      )}

      {payload.questions.map((q) => {
        const selectedIds = effectiveSelected[q.id] ?? [];
        const otherSelected = selectedIds.includes(OTHER_SENTINEL);
        return (
          <div key={q.id} className="space-y-1.5">
            {payload.questions.length > 1 && (
              <div className="font-medium text-ink">
                {q.title}
                {q.type === 'multiple' ? <span className="ml-1 text-xs font-normal text-ink-3">（可多选）</span> : null}
              </div>
            )}
            {q.description?.trim() && (
              <div className="text-xs leading-relaxed text-ink-3">{q.description.trim()}</div>
            )}
            {q.options.map((opt) => {
              const selected = selectedIds.includes(opt.id);
              return (
                <label
                  key={opt.id}
                  className={`flex items-start gap-2 rounded-lg px-2.5 py-1.5 transition-colors ${
                    answered ? 'cursor-default' : 'cursor-pointer'
                  } ${
                    selected ? 'border border-line bg-surface-4' : answered ? '' : 'hover:bg-fill-hover'
                  }`}
                >
                  <input
                    type={q.type === 'multiple' ? 'checkbox' : 'radio'}
                    name={`q-${comment.id}-${q.id}`}
                    checked={selected}
                    disabled={answered}
                    onChange={() => toggleOption(q.id, opt.id, q.type === 'multiple')}
                    className="mt-0.5 accent-primary"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="text-ink">
                      {opt.label}
                      {opt.recommended ? <span className="ml-1 text-primary">（推荐）</span> : null}
                    </span>
                    {opt.description?.trim() ? (
                      <span className="mt-0.5 block text-xs text-ink-3">{opt.description.trim()}</span>
                    ) : null}
                  </span>
                </label>
              );
            })}

            {q.allowOther && (
              <div
                className={`rounded-lg px-2.5 py-1.5 transition-colors ${
                  otherSelected ? 'border border-line bg-surface-4' : answered ? '' : 'hover:bg-fill-hover'
                }`}
              >
                <label className={`flex items-center gap-2 ${answered ? 'cursor-default' : 'cursor-pointer'}`}>
                  <input
                    type={q.type === 'multiple' ? 'checkbox' : 'radio'}
                    name={`q-${comment.id}-${q.id}`}
                    checked={otherSelected}
                    disabled={answered}
                    onChange={() => toggleOption(q.id, OTHER_SENTINEL, q.type === 'multiple')}
                    className="accent-primary"
                  />
                  <span className="text-ink">其他（自定义回复）</span>
                </label>
                {otherSelected && (
                  <input
                    type="text"
                    disabled={answered}
                    value={effectiveOtherText[q.id] ?? ''}
                    onChange={(e) =>
                      setOtherDraft((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    placeholder="输入你的补充方案或指令…"
                    className="mt-1.5 w-full rounded-md border border-line-soft bg-surface-3 px-2.5 py-1 text-xs text-ink outline-none focus:border-primary/60 disabled:opacity-75"
                  />
                )}
              </div>
            )}
          </div>
        );
      })}

      <div className="flex items-center justify-between gap-2 pt-0.5">
        {answered ? (
          persisted.dismissed ? (
            <span className="text-ink-3">已由 {comment.answeredBy || '用户'} 暂不回答（未唤醒 Agent）</span>
          ) : (
            <span className="text-success">
              已由 {comment.answeredBy || '用户'} 提交并回流给 {comment.authorName}
            </span>
          )
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConfirm()}
              className="rounded-md bg-ink px-3 py-1 font-medium text-surface-1 hover:opacity-90 disabled:opacity-40"
            >
              确认选择
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleDismiss()}
              className="rounded-md px-2.5 py-1 text-ink-3 transition-colors hover:bg-fill-hover hover:text-ink disabled:opacity-40"
            >
              暂不回答
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
