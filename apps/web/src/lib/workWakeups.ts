/**
 * Pure DP1 continuous-work Wakeup evaluator & deduplicating joiner.
 * Supports scheduled wakeups and event/condition wakeups (`blockers_done`, `children_done`, `stage_change`, `pr_checks`).
 * ZERO imports from stores/, agent/, or Tauri runtime APIs.
 */

import type {
  NativeWorkCard,
  NativeWorkDependencyRecord,
  NativeWorkWakeupRecord,
} from '../platform/desktopCommands';
import {
  evaluateSubtasksProgress,
  isCardUnblocked,
} from './workDependencies';

export interface WakeupEvalContext {
  nowMs: number;
  cards: readonly NativeWorkCard[];
  dependencies: readonly Pick<NativeWorkDependencyRecord, 'todoId' | 'dependsOnId'>[];
}

export interface DueWakeupMatch {
  wakeup: NativeWorkWakeupRecord;
  reason: string;
}

export function isWakeupExhausted(w: NativeWorkWakeupRecord): boolean {
  return w.maxFires > 0 && w.fireCount >= w.maxFires;
}

export function evaluateDueWakeups(
  wakeups: readonly NativeWorkWakeupRecord[],
  ctx: WakeupEvalContext,
): DueWakeupMatch[] {
  const cardsById = new Map(ctx.cards.map((c) => [c.id, c]));
  const due: DueWakeupMatch[] = [];

  for (const w of wakeups) {
    if (!w.enabled || isWakeupExhausted(w)) continue;
    const card = cardsById.get(w.todoId);
    if (!card || card.done || card.state.stage === 'done' || card.state.waitState === 'canceled') {
      continue;
    }

    if (w.kind === 'schedule') {
      const targetAt = w.nextFireAt ?? w.fireAt;
      if (targetAt != null && targetAt <= ctx.nowMs) {
        due.push({ wakeup: w, reason: '定时唤醒到期' });
      }
      continue;
    }

    if (w.kind === 'blockers_done') {
      if (isCardUnblocked(card, cardsById, ctx.dependencies)) {
        due.push({ wakeup: w, reason: '所有前置阻塞依赖已完成' });
      }
      continue;
    }

    if (w.kind === 'children_done') {
      const progress = evaluateSubtasksProgress(card.id, ctx.cards);
      if (progress.allDone) {
        due.push({ wakeup: w, reason: `全部 ${progress.total} 个子任务已完成合流` });
      }
      continue;
    }

    if (w.kind === 'stage_change' && w.conditionJson) {
      try {
        const cond = JSON.parse(w.conditionJson) as { targetStage?: string };
        if (cond.targetStage && card.state.stage === cond.targetStage) {
          due.push({ wakeup: w, reason: `任务已进入阶段「${cond.targetStage}」` });
        }
      } catch {
        // ignore malformed condition
      }
    }
  }

  return due;
}

export interface JoinedWakeupBatch {
  todoId: string;
  targetAgentId: string | null;
  wakeupIds: string[];
  mergedInstruction: string;
  reasons: string[];
}

/**
 * Joins multiple due wakeups targeting the same `(todoId, targetAgentId)`
 * into a single deduplicated instruction batch (prevents redundant runs).
 */
export function joinWaitingWakeups(matches: readonly DueWakeupMatch[]): JoinedWakeupBatch[] {
  const byKey = new Map<string, DueWakeupMatch[]>();
  for (const m of matches) {
    const key = `${m.wakeup.todoId}::${m.wakeup.targetAgentId ?? ''}`;
    const list = byKey.get(key) ?? [];
    list.push(m);
    byKey.set(key, list);
  }

  const batches: JoinedWakeupBatch[] = [];
  for (const list of byKey.values()) {
    const first = list[0].wakeup;
    const reasons = Array.from(new Set(list.map((m) => m.reason)));
    const instructions = list
      .map((m) => m.wakeup.instruction.trim())
      .filter(Boolean);
    const mergedInstruction =
      instructions.length <= 1
        ? (instructions[0] || `触发自动唤醒（${reasons.join('；')}），请检查当前上下文并继续推进。`)
        : [
            `以下 ${instructions.length} 条唤醒条件已同时就绪（${reasons.join('；')}），请合并处理：`,
            ...instructions.map((text, idx) => `${idx + 1}. ${text}`),
          ].join('\n');
    batches.push({
      todoId: first.todoId,
      targetAgentId: first.targetAgentId,
      wakeupIds: list.map((m) => m.wakeup.id),
      mergedInstruction,
      reasons,
    });
  }
  return batches;
}

export function formatWakeupKindLabel(kind: NativeWorkWakeupRecord['kind']): string {
  switch (kind) {
    case 'schedule':
      return '定时唤醒';
    case 'blockers_done':
      return '前置依赖清空';
    case 'children_done':
      return '子任务全部合流';
    case 'stage_change':
      return '进入指定阶段';
    case 'pr_checks':
      return 'PR / CI 状态变更';
  }
}
