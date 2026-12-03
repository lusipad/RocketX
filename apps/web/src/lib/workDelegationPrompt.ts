import type { NativeWorkCard } from '../platform/desktopCommands';

export interface WorkCardDelegateRef {
  id: string;
  title: string;
  project: string;
  stage: string;
  priority: number;
  waitState: string;
  due?: string | null;
  missingCriteria?: string[];
  remoteSummary?: string | null;
}

const PRIORITY_LABEL: Record<number, string> = {
  1: 'P1',
  2: 'P2',
  3: 'P3',
  4: 'P4',
};

/**
 * Builds a structured delegation instruction scoped strictly to the user-selected
 * Work Cards, preserving their live priority, wait state, due date, and missing
 * acceptance criteria so Butler updates its watch scope accordingly.
 */
export function buildMultiCardDelegationPrompt(
  refs: readonly WorkCardDelegateRef[],
  instruction: string,
): string {
  const cleanInstruction = instruction.trim();
  if (refs.length === 0) return cleanInstruction;

  const lines = refs.map((ref, idx) => {
    const prio = PRIORITY_LABEL[ref.priority] ?? `P${ref.priority}`;
    const meta = [
      `id=${ref.id}`,
      ref.project,
      prio,
      `stage=${ref.stage}`,
      ref.waitState && ref.waitState !== 'none' ? `wait=${ref.waitState}` : '',
      ref.due ? `due=${ref.due}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const gap =
      ref.missingCriteria && ref.missingCriteria.length > 0
        ? ` | 尚缺验收：${ref.missingCriteria.join('、')}`
        : '';
    const remote = ref.remoteSummary ? ` | 动态：${ref.remoteSummary}` : '';
    return `${idx + 1}. 【${ref.title}】（${meta}）${gap}${remote}`;
  });

  return [
    '以下指令仅针对用户从工作面板显式选中的工作卡（请按卡片当前优先级、暂停状态与截止日期更新关注范围，不要波及未选中的卡片）：',
    ...lines,
    '',
    `用户交代：${cleanInstruction || '请汇总这些工作卡的最新事实、风险与下一步建议。'}`,
  ].join('\n');
}

/**
 * Computes the active watch focus list from committed Work Cards in the panel:
 * paused, canceled, and completed cards leave active watch focus; remaining cards
 * are ranked by priority (P1 -> P4), nearest due date, and most recent update.
 */
export function filterActiveWatchFocusCards(
  cards: readonly NativeWorkCard[],
): NativeWorkCard[] {
  return cards
    .filter(
      (card) =>
        !card.done &&
        card.state.stage !== 'done' &&
        card.state.waitState !== 'paused' &&
        card.state.waitState !== 'canceled',
    )
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
      if (a.due && !b.due) return -1;
      if (!a.due && b.due) return 1;
      return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
    });
}
