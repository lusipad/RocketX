/**
 * Pure DP1 domain module for Work Run queuing, per-card serialization,
 * `(todoId, agentId)` coalesce merging, and session-reset FreshFallbackPrompt policy.
 *
 * ZERO runtime imports from stores/, agent/, kernel/, lan/, or Tauri APIs.
 */

export interface QueuedWorkRunRequest<T = unknown> {
  todoId: string;
  agentId: string;
  commentId?: string | null;
  instruction: string;
  reason?: string;
  payload: T;
  enqueuedAt: number;
}

export interface CoalescedWorkRunBatch<T = unknown> {
  todoId: string;
  agentId: string;
  instructions: string[];
  commentIds: string[];
  primary: QueuedWorkRunRequest<T>;
  coalescedCount: number;
}

/**
 * Pure in-memory serial queue + `(todoId, agentId)` coalescer.
 * Guarantees at most one active run per `todoId` at a time and merges multiple
 * waiting requests for the same `(todoId, agentId)` into a single batch prompt.
 */
export class WorkRunCoordinatorQueue<T = unknown> {
  private readonly activeCards = new Set<string>();
  private readonly waitingByCard = new Map<string, CoalescedWorkRunBatch<T>[]>();

  isCardActive(todoId: string): boolean {
    return this.activeCards.has(todoId);
  }

  pendingCount(todoId: string): number {
    return this.waitingByCard.get(todoId)?.length ?? 0;
  }

  /**
   * Attempts to acquire the execution slot for `req.todoId`.
   * - If the card is idle, acquires immediately and returns `{ status: 'run_now', batch }`.
   * - If the card is busy and a waiting batch for `(todoId, agentId)` already exists,
   *   merges `req` into that waiting batch and returns `{ status: 'coalesced', batch }`.
   * - Otherwise appends a new waiting batch for after the current run completes.
   */
  acquireOrEnqueue(req: QueuedWorkRunRequest<T>): {
    status: 'run_now' | 'queued' | 'coalesced';
    batch: CoalescedWorkRunBatch<T>;
  } {
    if (!this.activeCards.has(req.todoId)) {
      this.activeCards.add(req.todoId);
      return {
        status: 'run_now',
        batch: {
          todoId: req.todoId,
          agentId: req.agentId,
          instructions: [req.instruction],
          commentIds: req.commentId ? [req.commentId] : [],
          primary: req,
          coalescedCount: 1,
        },
      };
    }

    const queue = this.waitingByCard.get(req.todoId) ?? [];
    const existing = queue.find((b) => b.agentId === req.agentId);
    if (existing) {
      if (req.instruction.trim()) existing.instructions.push(req.instruction);
      if (req.commentId && !existing.commentIds.includes(req.commentId)) {
        existing.commentIds.push(req.commentId);
      }
      existing.coalescedCount += 1;
      return { status: 'coalesced', batch: existing };
    }

    const batch: CoalescedWorkRunBatch<T> = {
      todoId: req.todoId,
      agentId: req.agentId,
      instructions: [req.instruction],
      commentIds: req.commentId ? [req.commentId] : [],
      primary: req,
      coalescedCount: 1,
    };
    queue.push(batch);
    this.waitingByCard.set(req.todoId, queue);
    return { status: 'queued', batch };
  }

  /**
   * Releases `todoId` and pops the next queued batch (if any) keeping the card locked.
   */
  releaseAndPopNext(todoId: string): CoalescedWorkRunBatch<T> | null {
    const queue = this.waitingByCard.get(todoId);
    if (queue && queue.length > 0) {
      const next = queue.shift()!;
      if (queue.length === 0) this.waitingByCard.delete(todoId);
      return next;
    }
    this.activeCards.delete(todoId);
    return null;
  }

  clearForTests(): void {
    this.activeCards.clear();
    this.waitingByCard.clear();
  }
}

/**
 * Merges multiple coalesced instructions for the same `(todoId, agentId)` into one prompt.
 */
export function mergeCoalescedInstructions(instructions: readonly string[]): string {
  const cleaned = instructions.map((item) => item.trim()).filter(Boolean);
  if (cleaned.length <= 1) return cleaned[0] ?? '';
  return [
    `以下是在等待期间合并的 ${cleaned.length} 条连续指令，请统一处理：`,
    ...cleaned.map((text, idx) => `${idx + 1}. ${text}`),
  ].join('\n');
}

/**
 * Builds a self-contained fallback prompt used when resuming a prior thread/session
 * fails mid-run (e.g. thread rollout evicted), preventing silent amnesia on a fresh thread.
 */
export function buildFreshFallbackPrompt(params: {
  cardTitle: string;
  goal?: string | null;
  recentComments?: readonly { authorName: string; body: string }[];
  turnPrompt: string;
}): string {
  const lines: string[] = [
    '[会话续跑回退提示：原会话线程不可用，已为你开启干净新线程。以下是任务背景与近期动态摘要，请无缝承接：]',
    `任务标题：${params.cardTitle}`,
  ];
  if (params.goal?.trim()) {
    lines.push(`任务目标：${params.goal.trim()}`);
  }
  const tail = (params.recentComments ?? []).slice(-4);
  if (tail.length > 0) {
    lines.push('近期时间线摘要：');
    for (const item of tail) {
      const snippet = item.body.replace(/\s+/g, ' ').trim().slice(0, 180);
      if (snippet) lines.push(`- ${item.authorName}：${snippet}`);
    }
  }
  lines.push('', params.turnPrompt);
  return lines.join('\n');
}

/**
 * Computes prompt-cache hit percentage from token counts.
 */
export function computeCacheHitPct(inputTokens: number, cacheReadTokens: number): number | null {
  const totalInput = Math.max(0, inputTokens) + Math.max(0, cacheReadTokens);
  if (totalInput <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((Math.max(0, cacheReadTokens) / totalInput) * 100)));
}
