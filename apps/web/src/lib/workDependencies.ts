/**
 * Pure DP1 dependency graph & sub-issue DAG utilities.
 * ZERO imports from stores/, agent/, or Tauri runtime APIs.
 */

import type {
  NativeWorkCard,
  NativeWorkDependencyRecord,
} from '../platform/desktopCommands';

export function wouldCreateDependencyCycle(
  edges: readonly Pick<NativeWorkDependencyRecord, 'todoId' | 'dependsOnId'>[],
  todoId: string,
  dependsOnId: string,
): boolean {
  if (!todoId || !dependsOnId || todoId === dependsOnId) return true;
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.todoId) ?? [];
    list.push(e.dependsOnId);
    adj.set(e.todoId, list);
  }
  const stack = [dependsOnId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === todoId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adj.get(curr) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

export function getCardBlockedByIds(
  card: NativeWorkCard,
  edges: readonly Pick<NativeWorkDependencyRecord, 'todoId' | 'dependsOnId'>[],
): string[] {
  const set = new Set<string>(card.state.dependsOn ?? []);
  for (const e of edges) {
    if (e.todoId === card.id) set.add(e.dependsOnId);
  }
  return [...set];
}

export function getCardBlockingIds(
  cardId: string,
  cards: readonly NativeWorkCard[],
  edges: readonly Pick<NativeWorkDependencyRecord, 'todoId' | 'dependsOnId'>[],
): string[] {
  const set = new Set<string>();
  for (const e of edges) {
    if (e.dependsOnId === cardId) set.add(e.todoId);
  }
  for (const c of cards) {
    if (c.state.dependsOn?.includes(cardId)) set.add(c.id);
  }
  return [...set];
}

export function isCardDone(card: NativeWorkCard | undefined): boolean {
  if (!card) return false;
  return Boolean(card.done || card.state.stage === 'done');
}

export function isCardUnblocked(
  card: NativeWorkCard,
  cardsById: ReadonlyMap<string, NativeWorkCard>,
  edges: readonly Pick<NativeWorkDependencyRecord, 'todoId' | 'dependsOnId'>[],
): boolean {
  const blockerIds = getCardBlockedByIds(card, edges);
  if (blockerIds.length === 0) return true;
  return blockerIds.every((id) => isCardDone(cardsById.get(id)));
}

export function getSubtasksOf(
  parentTodoId: string,
  cards: readonly NativeWorkCard[],
): NativeWorkCard[] {
  return cards
    .filter((c) => c.state.parentTodoId === parentTodoId && c.state.waitState !== 'canceled')
    .sort((a, b) => (a.state.subtaskPhase ?? 1) - (b.state.subtaskPhase ?? 1) || a.createdAt - b.createdAt);
}

export function evaluateSubtasksProgress(
  parentTodoId: string,
  cards: readonly NativeWorkCard[],
): {
  total: number;
  done: number;
  allDone: boolean;
  completedPhases: number[];
  nextPendingPhase: number | null;
} {
  const subs = getSubtasksOf(parentTodoId, cards);
  const total = subs.length;
  const done = subs.filter((c) => isCardDone(c)).length;
  const byPhase = new Map<number, NativeWorkCard[]>();
  for (const s of subs) {
    const phase = s.state.subtaskPhase ?? 1;
    const list = byPhase.get(phase) ?? [];
    list.push(s);
    byPhase.set(phase, list);
  }
  const phases = [...byPhase.keys()].sort((a, b) => a - b);
  const completedPhases: number[] = [];
  let nextPendingPhase: number | null = null;
  for (const ph of phases) {
    const list = byPhase.get(ph)!;
    if (list.every((c) => isCardDone(c))) {
      completedPhases.push(ph);
    } else if (nextPendingPhase === null) {
      nextPendingPhase = ph;
    }
  }
  return {
    total,
    done,
    allDone: total > 0 && done === total,
    completedPhases,
    nextPendingPhase,
  };
}
